/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* MILKDROP THUMBALL ARTIST (#575). Secret window; main process business
   sending: { key, source, textureDir, textureRev, recipe }.

   SAME JOB, SAME BYTES EVERY TIME:
     - Each job is on a NEW engine instance. `dispose` leaves the context; previous
       job feedback buffer, flash limiter, audio smoothing —
       None of them are moving. The bumper starts from black.
     - `Math.random` is seeded from the key of the job (the engine runs every frame
       pulling for `rand_frame`); The seed of the preset is also from the key.
     - Audio sample audio (`demo-audio.js`), bound to frame index — MilkDrop rendering
       the same sound given by the measurement (`scripts/milkdrop-render-rate.js`).
     - Waiting for compilation (`SVMilkdropSync`).
     - If the texture is desired, it is waited immediately after the desired frame (exported).
       as in transponder). If time expires, the job FAILS: the display would be
       It would stay at the current disk speed.
     - Each frame must be drawn in a LIVE context and preset. Context
       If it cannot be received, the engine draws a backup image; if it is lost, it returns the last frame.
       leaving; both would be stored permanently with the context key —
       a GPU reset would place the wrong thumbnail forever.
       The engine's frame count (`frameNo`) only counts on the frame actually drawn.
       is increasing. */
(function () {
  window.SVMilkdropSync = true;
  const bridge = window.thumbs;
  const DEMO = window.SVDemoAudio;
  const canvas = document.getElementById('c');
  const out = document.createElement('canvas');

  function seedRandom(key) {
    let x = (parseInt(String(key || '').slice(0, 8), 16) >>> 0) || 1;
    Math.random = function () {
      x = (x * 1103515245 + 12345) % 2147483648;
      return x / 2147483648;
    };
  }

  /* Audio of measurement, frame by frame: track starts at 1st second; bass/mid/treble and
     The synthetic spectrum is also the same as in the measurement (reading 'spectrum = 1' waves). */
  function audioAt(i, fps) {
    const t = i / fps;
    const beat = Math.pow(Math.max(0, 1 - ((t * 2) % 1) * 2.2), 2);
    const end = Math.floor((1 + t) * DEMO.SR);
    const time = new Uint8Array(2048);
    const timeL = new Uint8Array(2048);
    const timeR = new Uint8Array(2048);
    DEMO.fill(end, time, timeL, timeR);
    const freq = new Float32Array(512);
    for (let q = 0; q < 512; q++) {
      const fu = q / 512;
      freq[q] = Math.max(0, Math.min(1, (1 - fu) * (0.35 + 0.5 * beat) + 0.15 * Math.abs(Math.sin(fu * 22 + t * 2.1))));
    }
    return {
      bass: 0.45 + 0.45 * beat,
      mid: 0.35 + 0.25 * Math.abs(Math.sin(t * 0.7)),
      treble: 0.25 + 0.2 * Math.abs(Math.sin(t * 1.3)),
      timeBytes: time, timeL, timeR, stereo: true, freq,
    };
  }

  function settle(mode, ms) {
    let timer = null;
    const late = new Promise((r) => { timer = setTimeout(() => r(false), ms); });
    return Promise.race([mode.whenTexturesSettled().then(() => true), late]).then((ok) => {
      clearTimeout(timer);
      return ok;
    });
  }

  async function run(job) {
    const R = job.recipe;
    canvas.width = R.renderW;
    canvas.height = R.renderH;
    seedRandom(job.key);
    /* gmegabuf and regs are common among presets (also in MilkDrop); small
       The pictures are drawn consecutively on the same page. A picture that is not reset
       It would depend on what was left behind by what was drawn before it - the key is the same,
       the image is different. */
    window.SVMilkdrop.resetGlobals();
    const mode = new window.SVModes.milkdrop(canvas);
    const cfg = {
      milkdrop: {
        presetId: 'thumb:' + job.key, source: job.source, blendTime: 0,
        textureDir: job.textureDir || '', accurate: true,
      },
      milkdropLibrary: { textureRev: +job.textureRev || 0 },
      visualizer: { sensitivity: 1 },
    };
    try {
      for (let i = 0; i < R.frames; i++) {
        mode.draw(audioAt(i, R.fps), cfg, i / R.fps, 1 / R.fps);
        // Wait for any texture or texture list requested by this frame.
        while (mode.texturesPending()) {
          if (!(await settle(mode, R.textureWaitMs))) return { ok: false, error: 'TEXTURE_TIMEOUT' };
        }
      }
      const gl = mode.gl;
      if (!gl || (gl.isContextLost && gl.isContextLost()) || mode._lost || mode.recoveries ||
          !mode.preset || mode.frameNo !== R.frames) {
        return { ok: false, error: 'NO_CONTEXT' };
      }
      out.width = R.thumbW;
      out.height = R.thumbH;
      const c = out.getContext('2d');
      c.imageSmoothingEnabled = true;
      c.imageSmoothingQuality = 'high';
      c.drawImage(canvas, 0, 0, R.thumbW, R.thumbH);
      const blob = await new Promise((res) => out.toBlob(res, 'image/webp', R.quality));
      if (!blob) return { ok: false, error: 'ENCODE' };
      return { ok: true, bytes: new Uint8Array(await blob.arrayBuffer()) };
    } finally {
      mode.dispose();
    }
  }

  bridge.onJob((job) => {
    run(job).then((r) => bridge.done(job.key, r), (e) => bridge.done(job.key, { ok: false, error: String((e && e.message) || e) }));
  });
  bridge.ready();
})();
