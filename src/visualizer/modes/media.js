/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Media layer: the webcam or video file enters the scene as a layer.

   It manages its own <video> element, draws the frame into the given 2D context, and adjusts it according to the audio.
   Applies zoom/transparency pulse, mirror, kaleidoscope, color shift. same
   The <video> element can also be connected to the shader engine as sv_media (iChannel3).

   Video files are read via the sv-media:// special protocol: page file://
   It doesn't matter whether it's http:// or http://, CSP is content to allow a single resource. */
(function () {
  /* getUserMedia rejection often fell only on the console. name known
     Errors go to the panel as plain sentences. */
  function cameraFaultText(err) {
    const name = (err && err.name) || '';
    const msg = err && err.message ? String(err.message) : (err ? String(err) : '');
    if (name === 'NotReadableError' || name === 'TrackStartError'
      || /could not start video source|device in use|in use|busy/i.test(msg)) {
      return 'This camera is in use by another application.';
    }
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      return 'Camera permission was denied. Allow it in system settings.';
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') {
      return 'The selected camera was not found. Choose another camera from the list.';
    }
    if (name === 'AbortError') return 'The camera start was interrupted. Try again.';
    if (!msg) return 'The camera could not be opened.';
    return 'Could not open the camera: ' + msg;
  }

  /* Video file error. The application downloads video by software by default.
     decodes (see src/main/video-decode.js); Chromium supports HEVC/H.265 only
     Those videos give "unsupported source" because they are played with the hardware.
     Let the user see the cause and remedy, not the raw Chromium message. */
  function videoFaultText(err) {
    const code = err && typeof err.code === 'number' ? err.code : 0;
    const name = (err && err.name) || '';
    if (code === 4 || name === 'NotSupportedError') {
      return 'This video format cannot be played. If it is HEVC/H.265, turn on Settings → Application → Hardware Video Decoding and restart the app.';
    }
    const msg = err && err.message ? String(err.message) : String(err || '');
    return 'Could not open the video: ' + msg;
  }

  // Splits text into lines that fit within the given width (at the word limit)
  function wrapText(ctx, text, maxW) {
    const words = String(text).split(/\s+/).filter(Boolean);
    const lines = [];
    let cur = '';
    for (const w of words) {
      const next = cur ? cur + ' ' + w : w;
      if (cur && ctx.measureText(next).width > maxW) { lines.push(cur); cur = w; } else cur = next;
    }
    if (cur) lines.push(cur);
    return lines.length ? lines : [''];
  }

  function localMediaSrc(file) {
    const value = typeof file === 'string' ? file : '';
    return /^(?:sv-media:\/\/local\/|blob:|data:video\/)/i.test(value) ? value : '';
  }

  const mediaReports = new Map();

  function noteMediaStatus(st) {
    if (!st || !st.slot) return;
    mediaReports.set(st.slot, {
      source: st.source || 'webcam',
      deviceId: st.deviceId || '',
      error: st.error || '',
      ready: !!st.ready,
    });
    if (!window.SVPanel || typeof window.SVPanel.rerender !== 'function') return;
    if (window.__svMediaPoke) return;
    window.__svMediaPoke = true;
    const fire = () => {
      window.__svMediaPoke = false;
      try { window.SVPanel.rerender(); } catch { /* panel closed */ }
    };
    if (typeof queueMicrotask === 'function') queueMicrotask(fire);
    else setTimeout(fire, 0);
  }

  /* No warning if a report is ready on the same device: exit if preview opened
     window's "busy" error is our own flow. */
  function mediaWarning(deviceId) {
    const id = deviceId || '';
    let err = '';
    let ready = false;
    for (const st of mediaReports.values()) {
      if (st.source === 'file') continue;
      if ((st.deviceId || '') !== id) continue;
      if (st.ready) ready = true;
      else if (st.error) err = st.error;
    }
    return ready ? '' : err;
  }

  class MediaLayer {
    constructor() {
      this.video = document.createElement('video');
      this.video.muted = true;
      this.video.playsInline = true;
      this.video.autoplay = true;
      /* anonymous condition: otherwise the canvas and sv_media texture will be stained.
         Without scheme corsEnabled Electron 43 rejects this request. */
      this.video.crossOrigin = 'anonymous';
      this.stream = null;
      this.key = '';
      this.ready = false;
      this.error = null;
      this._source = 'webcam';
      this._deviceId = '';
      this.scratch = null;
      this.sctx = null;
    }

    // (Re)installs the resource when the configuration changes. For the same source
    // Calling again is cheap: it does nothing if the key hasn't changed.
    apply(m) {
      const cfg = m || {};
      const key = [cfg.enabled ? '1' : '0', cfg.source, cfg.deviceId || '', cfg.deviceLabel || '', cfg.file || '', cfg.loop ? 1 : 0].join('|');
      if (key === this.key) return;
      this.key = key;
      this._source = cfg.source === 'file' ? 'file' : 'webcam';
      this._deviceId = this._source === 'file' ? (cfg.file || '') : (cfg.deviceId || '');
      this.stop();
      if (!cfg.enabled) return;

      this.video.loop = cfg.loop !== false;
      if (cfg.source === 'file') {
        if (!cfg.file) return;
        this.video.srcObject = null;
        /* Error during playback (corrupt file, indecipherable format)
           It comes after play(); if not rested the panel would remain "ready". */
        this.video.onerror = () => { this._fail(key, this.video.error); };
        this.video.src = this._sourceUrl(cfg.file);
        this.video.play().then(() => {
          if (this.key !== key) return;
          this.ready = true;
          this.error = null;
          this._publish();
        }).catch((e) => { this._fail(key, e); });
      } else {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
          this.error = 'Camera access is not available in this environment.';
          this._publish();
          return;
        }
        const constraints = { audio: false, video: cfg.deviceId ? { deviceId: { exact: cfg.deviceId } } : true };
        navigator.mediaDevices
          .getUserMedia(constraints)
          .then((stream) => {
            if (this.key !== key) {
              if (stream) stream.getTracks().forEach((t) => t.stop());
              return false;
            }
            this.stream = stream;
            this.video.src = '';
            this.video.srcObject = stream;
            return this.video.play().then(() => true);
          })
          .then((ok) => {
            if (!ok || this.key !== key) return;
            this.ready = true;
            this.error = null;
            this._publish();
          })
          .catch((e) => { this._fail(key, e); });
      }
    }


    /* The publication page does not call getUserMedia. The frame comes from the application window. */


    /* Both the preview and output windows may have opened the same camera.
       One of them sends the square; the other tries possession at short intervals. */



    _fail(key, err) {
      if (this.key !== key) return;
      this.ready = false;
      this.error = this._source === 'file' ? videoFaultText(err) : cameraFaultText(err);
      this._publish();
    }

    _publish() {
      const who = (typeof window.SV_DISPLAY_ID !== 'undefined' && window.SV_DISPLAY_ID != null)
        ? ('out:' + window.SV_DISPLAY_ID) : 'preview';
      const payload = {
        type: 'media-status',
        slot: who + '|' + (this._source || 'webcam') + '|' + (this._deviceId || ''),
        source: this._source || 'webcam',
        deviceId: this._deviceId || '',
        error: this.error || '',
        ready: !!this.ready,
      };
      if (typeof window.SVMediaStatus === 'function') window.SVMediaStatus(payload);
      try {
        if (window.api && typeof window.api.sendMessage === 'function') window.api.sendMessage(payload);
      } catch { /* This channel does not exist in the management window */ }

    }

    /* The same configuration opens in two different environments.

       The desktop window loads the page via file:// and displays the video.
       Reads from the sv-media:// private protocol. If the OBS browser source is the page
       receives from the broadcast server via http://; There is something called special protocol
       There is no, the server's /media-file path serves the file. */
    _sourceUrl(file) { return localMediaSrc(file); }

    stop() {
      this.ready = false;
      this.error = null;
      if (this.stream) {
        this.stream.getTracks().forEach((t) => t.stop());
        this.stream = null;
      }
      try {
        this.video.onerror = null;
        this.video.pause();
        this.video.srcObject = null;
        this.video.removeAttribute('src');
        this.video.load();
      } catch { /* the item is already clean */ }
      this._publish();
    }

    hasFrame() {
      return this.video.readyState >= 2 && this.video.videoWidth > 0;
    }

    /* The Shader sv_media canvas can also instantiate the video element.
       In the broadcast layer, the source is the canvas of the frame sent by the application. */
    drawable() {
      return this.video;
    }

    // Draws the square to the target context
    draw(ctx, audio, cfg, W, H, t) {
      const m = cfg.media || {};
      if (!m.enabled) return;
      if (!this.hasFrame()) {
        /* The error message is only in the preview of the admin panel. exit,
           floating window and broadcast page goes to the audience: when there is no camera
           "Selected camera not found" and 55% dimming in projection
           it seemed. The layer remains empty on exit. Live recording preview
           saves its surface; There will be no scratches on the panel while recording is in progress. */
        const R = typeof window !== 'undefined' ? window.SVRecordPanel : null;
        const recording = !!(R && typeof R.isRecording === 'function' && R.isRecording());
        const operator = typeof window !== 'undefined' && !!window.SVPanel && !recording;
        if (operator && this.error && ctx && ctx.fillText) {
          ctx.save();
          ctx.fillStyle = 'rgba(0,0,0,0.55)';
          ctx.fillRect(0, 0, W, H);
          ctx.fillStyle = '#ffb4b4';
          ctx.font = Math.max(16, Math.round(Math.min(W, H) * 0.045)) + 'px sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          const shown = (typeof window !== 'undefined' && window.SVI18n && typeof window.SVI18n.t === 'function')
            ? window.SVI18n.t(this.error) : this.error;
          /* Long message (e.g. HEVC solution) out of canvas in one line
             was carrying; It is divided into rows according to width. */
          const size = Math.max(16, Math.round(Math.min(W, H) * 0.045));
          const lines = wrapText(ctx, String(shown), W * 0.86);
          const y0 = H / 2 - ((lines.length - 1) * size * 1.3) / 2;
          lines.forEach((ln, i) => ctx.fillText(ln, W / 2, y0 + i * size * 1.3));
          ctx.restore();
        }
        return;
      }

      const pic = this.drawable();
      const vw = pic.videoWidth || pic.width;
      const vh = pic.videoHeight || pic.height;
      const zoom = 1 + (audio ? audio.bass : 0) * (m.audioZoom || 0);
      let alpha = m.opacity == null ? 1 : m.opacity;
      if (m.audioOpacity) alpha = Math.max(0, Math.min(1, alpha * (1 - m.audioOpacity) + alpha * m.audioOpacity * (audio ? audio.bass : 0) * 2));

      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
      ctx.globalCompositeOperation =
        m.blend === 'screen' ? 'screen' : m.blend === 'add' ? 'lighter' : m.blend === 'multiply' ? 'multiply' : 'source-over';

      const filters = [];
      if (m.hue) filters.push(`hue-rotate(${Math.round(m.hue * 360)}deg)`);
      if (m.saturate != null && m.saturate !== 1) filters.push(`saturate(${m.saturate})`);
      if (filters.length) ctx.filter = filters.join(' ');

      const slices = Math.max(0, Math.min(12, m.kaleido | 0));
      if (slices >= 3) this._drawKaleido(ctx, pic, W, H, vw, vh, slices, zoom, t);
      else this._drawFit(ctx, pic, W, H, vw, vh, m.fit, zoom, !!m.mirror);

      ctx.restore();
    }

    _drawFit(ctx, pic, W, H, vw, vh, fit, zoom, mirror) {
      let dw;
      let dh;
      if (fit === 'stretch') {
        dw = W; dh = H;
      } else {
        const scale = fit === 'contain' ? Math.min(W / vw, H / vh) : Math.max(W / vw, H / vh);
        dw = vw * scale;
        dh = vh * scale;
      }
      dw *= zoom;
      dh *= zoom;
      const dx = (W - dw) / 2;
      const dy = (H - dh) / 2;
      if (mirror) {
        ctx.translate(W, 0);
        ctx.scale(-1, 1);
      }
      ctx.drawImage(pic, dx, dy, dw, dh);
    }

    // Kaleidoscope: a slice of the source is mirrored N times around the center
    _drawKaleido(ctx, pic, W, H, vw, vh, slices, zoom, t) {
      const cx = W / 2;
      const cy = H / 2;
      const R = Math.hypot(W, H) * 0.6;
      const wedge = (Math.PI * 2) / slices;
      const scale = (Math.max(W, H) / Math.min(vw, vh)) * zoom * 0.9;
      const dw = vw * scale;
      const dh = vh * scale;

      ctx.translate(cx, cy);
      ctx.rotate(t * 0.08);
      for (let i = 0; i < slices; i++) {
        ctx.save();
        ctx.rotate(i * wedge);
        if (i % 2 === 1) ctx.scale(1, -1);
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.arc(0, 0, R, -wedge / 2, wedge / 2);
        ctx.closePath();
        ctx.clip();
        ctx.drawImage(pic, -dw * 0.5, -dh * 0.5, dw, dh);
        ctx.restore();
      }
    }

    dispose() {
      this.stop();
      this.key = '';
    }
  }

  window.SVMedia = MediaLayer;
  window.SVMediaFault = cameraFaultText;
  window.SVVideoFault = videoFaultText;
  window.SVMediaWrap = wrapText;
  window.SVMediaStatus = noteMediaStatus;
  window.SVMediaWarning = mediaWarning;
  window.SVLocalMediaSrc = localMediaSrc;
})();
