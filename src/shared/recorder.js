/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Live recording — captures whatever is on screen.

   The offline exporter processes the scene from scratch, frame by frame, deterministically.
   redraws as; correct way to process an entire audio file
   it is. The job here is different: you can see what is visible RIGHT NOW, as it is, with a single click.
   save Another way to capture a scene setting when you like it
   none — offline export cannot reproduce current live audio input.

   MediaRecorder captures the flow of the canvas directly, meaning the recording is based on what appears on the screen.
   It's exactly the same: modulation, transitions, effects and mapping included.

   WebM is produced; Converting to MP4 and GIF is done by ffmpeg in the main process.
   The browser cannot encode MP4, but ffmpeg is already in the package. */
(function () {
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

  // Choose the best encoder your browser supports
  function pickMime() {
    const wanted = [
      'video/webm;codecs=vp9',
      'video/webm;codecs=vp8',
      'video/webm',
    ];
    if (typeof MediaRecorder === 'undefined') return null;
    for (const m of wanted) {
      try { if (MediaRecorder.isTypeSupported(m)) return m; } catch (e) { /* ignore */ }
    }
    return null;
  }

  class Recorder {
    constructor() {
      this.rec = null;
      this.chunks = [];
      this.startedAt = 0;
      this.limit = 0;
      this.onStop = null;
      this.error = '';
    }

    get recording() { return !!this.rec; }
    get elapsed() { return this.rec ? (performance.now() - this.startedAt) / 1000 : 0; }

    /* canvas: kaydedilecek tuval
       opts: { fps, bitrate, limit (sn), onStop(blob, mime) } */
    start(canvas, opts) {
      const o = opts || {};
      this.error = '';
      if (this.rec) return { ok: false, error: 'zaten kaydediyor' };
      if (!canvas || !canvas.captureStream) {
        this.error = 'Canvas stream is not supported';
        return { ok: false, error: this.error };
      }
      const mime = pickMime();
      if (!mime) {
        this.error = 'MediaRecorder is unavailable';
        return { ok: false, error: this.error };
      }
      let stream;
      try {
        stream = canvas.captureStream(clamp(o.fps || 60, 5, 120));
      } catch (e) {
        this.error = String(e.message || e);
        return { ok: false, error: this.error };
      }
      try {
        this.rec = new MediaRecorder(stream, {
          mimeType: mime,
          videoBitsPerSecond: clamp(o.bitrate || 16000000, 1000000, 80000000),
        });
      } catch (e) {
        this.rec = null;
        this.error = String(e.message || e);
        return { ok: false, error: this.error };
      }
      this.chunks = [];
      this.mime = mime;
      this.onStop = o.onStop || null;
      this.limit = o.limit || 0;
      this.startedAt = performance.now();

      this.rec.ondataavailable = (e) => { if (e.data && e.data.size) this.chunks.push(e.data); };
      this.rec.onstop = () => {
        const blob = new Blob(this.chunks, { type: mime });
        this.chunks = [];
        this.rec = null;
        if (this.onStop) this.onStop(blob, mime);
      };
      // Collect piece by piece: better than keeping one big buffer in a long recording
      this.rec.start(500);
      return { ok: true, mime };
    }

    // It stops automatically if the time limit is up
    tick() {
      if (this.rec && this.limit > 0 && this.elapsed >= this.limit) this.stop();
    }

    stop() {
      if (!this.rec) return false;
      try { this.rec.stop(); } catch (e) { this.rec = null; }
      return true;
    }
  }

  /* Snapshot. Converts canvas to PNG; If the scale factor is given first
     enlarged (for print/share size, not for fine detail). */
  function snapshot(canvas, scale) {
    if (!canvas) return null;
    const k = clamp(scale || 1, 1, 4);
    if (k === 1) return canvas.toDataURL('image/png');
    const c = document.createElement('canvas');
    c.width = Math.round(canvas.width * k);
    c.height = Math.round(canvas.height * k);
    const x = c.getContext('2d');
    x.imageSmoothingEnabled = true;
    x.imageSmoothingQuality = 'high';
    x.drawImage(canvas, 0, 0, c.width, c.height);
    return c.toDataURL('image/png');
  }

  /* Export aspect ratio presets. Post the same scene to YouTube, Reels and
     That's the only difference between sending it to a square post; every time
     resolution is selected instead of typing. */
  const ASPECTS = [
    { id: '16:9', label: '16:9 (YouTube)', w: 1920, h: 1080 },
    { id: '9:16', label: '9:16 (Reels / Shorts)', w: 1080, h: 1920 },
    { id: '1:1', label: '1:1 (Kare)', w: 1080, h: 1080 },
    { id: '4:5', label: '4:5 (Post)', w: 1080, h: 1350 },
    { id: '21:9', label: '21:9 (Sinemaskop)', w: 2560, h: 1080 },
    { id: '4:3', label: '4:3 (Klasik)', w: 1440, h: 1080 },
  ];

  const api = { Recorder, snapshot, pickMime, ASPECTS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.SVRecorder = api;
})();
