/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Registration panel.

   The recording is taken from the LIVE PREVIEW on the panel. From the visualizer window
   It would seem better to take it, but that window is a separate process; your canvas there
   There is no cheap way to move the stream here. Preview the same stack of layers,
   running the same modulation, same effects chain, and same transitions —
   that is, the recorded image is the same scene as on the screen, only the resolution
   is the resolution of the preview surface.

   When recording, the preview comes down to a single surface: MediaRecorder displays the flow of a canvas.
   It does not capture the CSS composite layer by layer. */
(function () {
  const P = () => window.SVPanel;
  const SP = () => window.SVScenePanels;

  let rec = null;
  let timer = 0;
  let status = '';
  let busy = false;
  /* Writing file (record or snapshot; save window open
     may). The panel resets 'busy' when the recording is finished; when this flag is up
     does not reset. In the past, when the panel was redrawn while the save window was open
     The Snapshot button opens, a second window can be opened. */
  let saving = false;

  const FORMAT_LABELS = [['mp4', 'MP4 (H.264)'], ['webm', 'WebM'], ['gif', 'GIF']];

  const RES_LABELS = [
    ['1920x1080', '1920 × 1080 (Full HD)'],
    ['1280x720', '1280 × 720 (HD)'],
    ['2560x1440', '2560 × 1440 (2K)'],
    ['3840x2160', '3840 × 2160 (4K)'],
    ['1080x1920', '1080 × 1920 (Portrait)'],
    ['1080x1080', '1080 × 1080 (Square)'],
    ['0x0', 'Preview size'],
  ];

  /* Capture canvas.

     The recording and snapshot were taken directly from the preview surface. two
     was causing problems: when the preview resized along with the panel
     the size of the captured canvas changes and the captureStream stream is interrupted
     (recording ends before you can see the frame), also the output is as small as the preview
     was staying. The scene is now copied to a separate fixed-size canvas:
     The size does not change throughout the recording and the resolution is user-selected.
     is value. Aspect ratio is preserved; The remaining area remains black. */
  let capCanvas = null;
  let capCtx = null;
  let pumpRaf = 0;

  function capSize(r, src) {
    const w = Math.round(r.captureWidth == null ? 1920 : r.captureWidth);
    const h = Math.round(r.captureHeight == null ? 1080 : r.captureHeight);
    if (w > 0 && h > 0) return { w, h };
    return { w: Math.max(2, src.width), h: Math.max(2, src.height) };
  }

  function ensureCapture(src, r) {
    const { w, h } = capSize(r, src);
    if (!capCanvas) {
      capCanvas = document.createElement('canvas');
      capCtx = capCanvas.getContext('2d');
    }
    // The size changes ONLY while outside the recording; never while streaming
    if (capCanvas.width !== w || capCanvas.height !== h) {
      capCanvas.width = w;
      capCanvas.height = h;
    }
    return capCanvas;
  }

  // Print on the capture canvas without distorting the source aspect ratio
  function blit(src) {
    if (!capCtx || !src || !src.width || !src.height) return;
    const W = capCanvas.width;
    const H = capCanvas.height;
    const k = Math.min(W / src.width, H / src.height);
    const w = src.width * k;
    const h = src.height * k;
    capCtx.fillStyle = '#000';
    capCtx.fillRect(0, 0, W, H);
    try { capCtx.drawImage(src, (W - w) / 2, (H - h) / 2, w, h); } catch { /* the surface is not ready yet */ }
  }

  function startPump(src) {
    stopPump();
    const step = () => {
      const prev = window.SVPreview;
      const stack = prev && prev.stack && prev.stack();
      blit((stack && stack.surface()) || src);
      pumpRaf = requestAnimationFrame(step);
    };
    step();
  }

  function stopPump() {
    if (pumpRaf) cancelAnimationFrame(pumpRaf);
    pumpRaf = 0;
  }

  function engine() {
    if (!rec && window.SVRecorder) rec = new window.SVRecorder.Recorder();
    return rec;
  }

  /* Canvas to save: the only visible surface of the preview.

     It is necessary to wait with the surface SCRATCHED. setForceSingle(true) only
     expresses intention; merge canvas only on the next drawing frame
     dollar. When you start capturing immediately, MediaRecorder cannot see any frames,
     ffmpeg also said "streams received no packets" and left empty files.
     Since stack.surface() is fully populated on the first single-surface drawing
     That is the condition to be expected. */
  function awaitSurface() {
    const prev = window.SVPreview;
    const stack = prev && prev.stack && prev.stack();
    if (!stack) return Promise.resolve(null);
    // The paused preview doesn't draw at all; maintained for registration
    if (prev.isPaused && prev.isPaused() && prev.setPaused) prev.setPaused(false);
    stack.setForceSingle(true);
    stack._ensureComp();
    const deadline = performance.now() + 1500;
    return new Promise((resolve) => {
      const look = () => {
        const cv = stack.surface();
        if (cv && cv.width > 0 && cv.height > 0) { resolve(cv); return; }
        if (performance.now() > deadline) { resolve(null); return; }
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
  }

  function release() {
    const prev = window.SVPreview;
    const stack = prev && prev.stack && prev.stack();
    if (stack) stack.setForceSingle(false);
  }

  function panel() {
    const el = P().el;
    const cfg = P().cfg();
    const r = cfg.recording || (cfg.recording = window.SV.defaultConfig().recording);
    const R = engine();
    const nodes = [];

    const recording = !!(R && R.recording);
    if (!recording && !saving) {
      busy = false;
    }
    const timeLbl = el('span', { class: 'rec-time', text: recording ? fmt(R.elapsed) : '00:00' });

    nodes.push(el('div', { class: 'row rec-row' }, [
      el('button', {
        class: 'btn ' + (recording ? 'danger' : 'primary'),
        type: 'button',
        icon: busy ? '' : (recording ? 'stop' : 'record'), text: busy ? 'Saving…' : (recording ? 'Stop' : 'Start Recording'),
        disabled: (busy || saving) && !recording,
        onclick: () => (recording ? stop() : start(cfg)),
      }),
      el('button', {
        class: 'btn ghost', type: 'button', icon: 'camera', text: 'Snapshot',
        disabled: busy || saving || recording,
        onclick: () => snap(cfg),
      }),
      timeLbl,
    ]));

    if (recording) {
      // The time display refreshes itself; the panel is not redrawn
      if (timer) clearInterval(timer);
      timer = setInterval(() => {
        if (!timeLbl.isConnected) { clearInterval(timer); timer = 0; return; }
        if (!R.recording) { clearInterval(timer); timer = 0; P().rerender(); return; }
        R.tick();
        timeLbl.textContent = fmt(R.elapsed);
      }, 200);
    }

    if (status) {
      const [si, stx] = Array.isArray(status) ? status : ['', status];
      nodes.push(el('div', { class: 'studio-note rec-status', icon: si, text: stx }));
    }

    nodes.push(SP().miniSelect('Format', FORMAT_LABELS, () => r.format || 'mp4', (v) => { r.format = v; }, () => P().apply()));
    nodes.push(SP().miniSelect('Resolution', RES_LABELS,
      () => (r.captureWidth == null ? 1920 : r.captureWidth) + 'x' + (r.captureHeight == null ? 1080 : r.captureHeight),
      (v) => {
        const p = String(v).split('x');
        r.captureWidth = Number(p[0]) || 0;
        r.captureHeight = Number(p[1]) || 0;
      }, () => P().apply()));
    nodes.push(SP().miniSlider('Frame Rate', () => r.fps || 60, (v) => { r.fps = Math.round(v); }, {
      min: 15, max: 120, step: 1, fmt: (v) => Math.round(v) + ' fps',
    }));
    nodes.push(SP().miniSlider('Time Limit', () => r.limit || 0, (v) => { r.limit = Math.round(v); }, {
      min: 0, max: 300, step: 5, fmt: (v) => (v > 0 ? Math.round(v) + ' s' : 'unlimited'),
    }));

    if ((r.format || 'mp4') !== 'gif') {
      nodes.push(SP().miniSlider('Bit Rate', () => (r.bitrate || 16000000) / 1e6, (v) => { r.bitrate = Math.round(v * 1e6); }, {
        min: 2, max: 60, step: 1, fmt: (v) => Math.round(v) + ' Mbps',
      }));
    } else {
      nodes.push(SP().miniSlider('GIF Frame Rate', () => r.gifFps || 15, (v) => { r.gifFps = Math.round(v); }, {
        min: 5, max: 30, step: 1, fmt: (v) => Math.round(v) + ' fps',
      }));
      nodes.push(SP().miniSlider('GIF Width', () => r.gifWidth || 640, (v) => { r.gifWidth = Math.round(v); }, {
        min: 160, max: 1280, step: 20, fmt: (v) => Math.round(v) + ' px',
      }));
      nodes.push(el('div', { class: 'studio-note dim-hint', text: 'The GIF is made in two passes: a palette is derived from the scene, then the encode uses it. A single pass bands visibly.' }));
    }

    nodes.push(SP().miniSlider('Snapshot Scale', () => r.snapshotScale || 1, (v) => { r.snapshotScale = v; }, {
      min: 1, max: 4, step: 0.5, fmt: (v) => (+v).toFixed(1) + '×',
    }));

    nodes.push(el('div', {
      class: 'studio-note dim-hint',
      text: 'Recording is taken from the live preview in the panel and captures what is on screen together with the audio of that moment — modulation, transitions and effects included. The scene is drawn onto a fixed canvas at the chosen resolution with its aspect ratio preserved. The source is the preview, so scaling up adds no detail; to render a whole audio file at genuine high resolution, use the Video Export card.',
    }));

    return el('div', { class: 'rec-panel' }, nodes);
  }

  function fmt(sec) {
    const s = Math.floor(sec || 0);
    return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
  }

  async function start(cfg) {
    if (saving) return { ok: false, error: 'The previous file is still being saved.' }; // previous file is still being written
    const R = engine();
    if (!R) { status = 'No recording engine.'; P().rerender(); return; }
    status = 'Preparing surface…';
    P().rerender();
    const src = await awaitSurface();
    if (!src) { status = 'The preview surface is not ready; try again in a moment.'; P().rerender(); return; }
    const r = cfg.recording || {};
    // Copy to fixed size canvas and get the STREAM from it
    const cv = ensureCapture(src, r);
    startPump(src);
    const res = R.start(cv, {
      fps: r.fps,
      bitrate: r.bitrate,
      limit: r.limit,
      onStop: (blob) => finish(blob, cfg),
    });
    if (!res.ok) {
      stopPump();
      release();
      status = 'Could not start recording: ' + res.error;
    } else {
      status = '';
    }
    P().rerender();
  }

  function stop() {
    const R = engine();
    if (R) R.stop();
    busy = true;
    status = 'Writing file…';
    P().rerender();
  }

  // The time limit may also stop recording itself; flags are set up here too
  async function finish(blob, cfg) {
    saving = true;
    busy = true;
    try {
      await writeRecording(blob, cfg);
    } finally {
      saving = false;
      busy = false;
      P().rerender();
    }
  }

  async function writeRecording(blob, cfg) {
    stopPump();
    release();
    /* The save window will NOT open for an empty save.

        If no frame is produced, an empty container goes to ffmpeg and the user
        after selecting the name an encoder like "streams received no packets"
        was encountering an error. The error is stated at the source and in understandable language. */
    /* In very short recording the encoder cannot write even a single frame and ffmpeg
       It says "streams received no packets" and leaves an empty file. user
       instead of comparing with this error after selecting filename here
       stopping: The WebM header alone is about a few hundred bytes. */
    if (!blob || blob.size < 2048) {
      busy = false;
      status = ['warning', 'Recording too short: could not write a frame (' + (blob ? blob.size : 0) +
        ' bytes). Record at least one second.'];
      P().rerender();
      return;
    }
    try {
      const buf = await blob.arrayBuffer();
      const r = cfg.recording || {};
      const out = await window.api.saveRecording(new Uint8Array(buf), {
        format: r.format || 'mp4',
        gifFps: r.gifFps,
        gifWidth: r.gifWidth,
      });
      busy = false;
      if (out && out.ok) {
        status = ['check', 'Kaydedildi: ' + out.path];
        P().toast('Recording complete.');
      } else if (out && out.canceled) {
        status = 'Saving cancelled.';
      } else {
        status = ['warning', (out && out.error) || 'could not be written'];
      }
    } catch (e) {
      busy = false;
      status = ['warning', String(e.message || e)];
    }
    P().rerender();
  }

  /* The snapshot takes the surface that the preview ALREADY drew.

     Here the scene was redrawn and the audio was set to SVPreview.lastAudio or
     window.SVAudioCore was provided — neither of which ever existed in this project.
     So the drawing is done with audio === undefined every time and the modes are
     Most of them were throwing errors immediately because they were reading audio.bass. One of the redrawing
     It was no use: what is wanted is the frame that appears on the screen. */
  async function snap(cfg) {
    if (saving || busy) return; // double click or while typing record
    saving = true;
    try {
      await takeSnapshot(cfg);
    } finally {
      saving = false;
      busy = false;
      P().rerender();
    }
  }

  async function takeSnapshot(cfg) {
    const r = cfg.recording || {};
    status = 'Preparing surface…';
    P().rerender();
    const src = await awaitSurface();
    if (!src) { status = 'The preview surface is not ready.'; P().rerender(); return; }
    // The snapshot is also taken at the selected resolution, not the preview size
    const cv = ensureCapture(src, r);
    blit(src);

    busy = true;
    status = 'Recording video…';
    P().rerender();

    try {
      const url = window.SVRecorder.snapshot(cv, r.snapshotScale || 1);
      release();
      if (!url) { status = 'The image could not be captured.'; busy = false; P().rerender(); return; }
      const saver = (window.api && window.api.saveSnapshot) || (window.api && window.api.saveRecording);
      if (!saver) { status = 'Recording API is not ready.'; busy = false; P().rerender(); return; }
      const out = await (window.api.saveSnapshot ? window.api.saveSnapshot(url) : window.api.saveRecording(url, { isSnapshot: true }));
      busy = false;
      if (out && out.ok) {
        status = ['check', 'Image saved: ' + out.path];
        P().toast('Snapshot saved.');
      } else if (out && out.canceled) {
        status = '';
      } else {
        status = ['warning', (out && out.error) || 'could not be written'];
      }
    } catch (e) {
      busy = false;
      release();
      status = ['warning', e && e.message ? e.message : String(e)];
    }
    P().rerender();
  }

  // Is recording in progress: preview surface goes to recording (media error text is hidden)
  window.SVRecordPanel = { panel: panel, start: start, stop: stop, isRecording: () => pumpRaf !== 0 };
})();
