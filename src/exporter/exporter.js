/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* * Offline (deterministic) video rendering engine.
 * DOES NOT record screen/audio: decodes the selected audio file, for each video frame
 * Calculates FFT exactly (same scale as loopback-helper.js) and with visualizer
 * Draws the SAME effects (WebGL gradient + 2D front layer + logo) frame by frame.
 * Raw RGBA frames are streamed to the main process; ffmpeg encodes lossless video there. */
(function () {
  /* MilkDrop presets are compiled here BY WAITING (#573). live
     The new preset appears on the screens when it is compiled in the background and ready; it
     moment depends on the speed of compilation. In which frame a preset is placed during export?
     It doesn't seem like this: the same job should yield the same video. */
  window.SVMilkdropSync = true;

  // ---- Exactly the same constants/scale as loopback-helper.js ----
  const FFT_SIZE = 2048;
  const BINS = FFT_SIZE / 2; // 1024
  const MIN_DB = -90;
  const MAX_DB = -18;

  const hann = new Float32Array(FFT_SIZE);
  for (let i = 0; i < FFT_SIZE; i++) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1)));
  }
  const re = new Float32Array(FFT_SIZE);
  const im = new Float32Array(FFT_SIZE);

  // loopback-helper.js'teki radix-2 FFT (birebir)
  function fft() {
    const n = FFT_SIZE;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        const tr = re[i]; re[i] = re[j]; re[j] = tr;
        const ti = im[i]; im[i] = im[j]; im[j] = ti;
      }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = (-2 * Math.PI) / len;
      const wr = Math.cos(ang), wi = Math.sin(ang);
      const half = len >> 1;
      for (let i = 0; i < n; i += len) {
        let cr = 1, ci = 0;
        for (let k = 0; k < half; k++) {
          const a = i + k, b = a + half;
          const vr = re[b] * cr - im[b] * ci;
          const vi = re[b] * ci + im[b] * cr;
          re[b] = re[a] - vr; im[b] = im[a] - vi;
          re[a] += vr; im[a] += vi;
          const ncr = cr * wr - ci * wi;
          ci = cr * wi + ci * wr;
          cr = ncr;
        }
      }
    }
  }

  // ---- Durum ----
  const stageEl = document.getElementById('stage');
  const comp = document.getElementById('comp');
  /* WillReadFrequently as readback is done with getImageData in each frame
     open. This flag drops Chromium to the SOFTWARE rasterizer and border
     smoothing/gradient dithering outputs slightly differently from GPU.

     So the scene is not drawn directly here: the layers are their own normal (GPU)
     drawn on their canvas and copied here — the live window is exactly
     it does this. This will ensure that the exported video matches what is seen on the screen.
     (Measurement: 'npm start -- --smoke --smoke-raster' between two rasterizers
     shows the difference numerically.) */
  const compCtx = comp.getContext('2d', { willReadFrequently: true });

  const audio = new window.SVAudio();
  let cfg = null;
  let stack = null;
  // Modulation matrix. Resources are offline as they are fed from the frame clock
  // render remains deterministic (same job -> same video bit by bit).
  const modulator = new window.SVModulation.Modulator();
  let postfx = null;
  let sprites = null;
  let logo = null;

  /* Resolved channels (#566). In a single channel file, they are the SAME sequence. mono
     mix is no longer copied to a separate array: per window with the old one
     It is calculated from the same expression, so the analysis sees the same numbers. */
  let pcmL = null;
  let pcmR = null;
  let totalSamples = 0;
  let sampleRate = 48000;
  let width = 1920;
  let height = 1080;
  let fps = 60;
  let totalFrames = 1;

  const ring = new Float32Array(FFT_SIZE);
  const ringL = new Float32Array(FFT_SIZE);
  const ringR = new Float32Array(FFT_SIZE);
  const freqBytes = new Uint8Array(BINS);
  const timeBytes = new Uint8Array(FFT_SIZE);
  const leftBytes = new Uint8Array(FFT_SIZE);
  const rightBytes = new Uint8Array(FFT_SIZE);

  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

  // Analyze at a specific sample location (window of 2048 samples ending with sampleEnd).
  // Output: freqBytes (0..255, dB scaled) + timeBytes (128 center) + left and
  // right channel bytes — same as loopback.
  function analyzeAt(sampleEnd) {
    const start = sampleEnd - FFT_SIZE;
    const mono = pcmL === pcmR;
    for (let i = 0; i < FFT_SIZE; i++) {
      const idx = start + i;
      const inside = idx >= 0 && idx < totalSamples;
      const l = inside ? pcmL[idx] : 0;
      const r = inside ? pcmR[idx] : 0;
      ring[i] = mono ? l : (l + r) * 0.5;
      ringL[i] = l;
      ringR[i] = r;
    }
    for (let i = 0; i < FFT_SIZE; i++) {
      re[i] = ring[i] * hann[i];
      im[i] = 0;
    }
    fft();
    const range = MAX_DB - MIN_DB;
    for (let i = 0; i < BINS; i++) {
      const mag = Math.sqrt(re[i] * re[i] + im[i] * im[i]) / (FFT_SIZE / 4);
      let db = 20 * Math.log10(mag + 1e-9);
      let v = (db - MIN_DB) / range;
      v = v < 0 ? 0 : v > 1 ? 1 : v;
      freqBytes[i] = (v * 255) | 0;
    }
    const toByte = (s) => {
      s = s < -1 ? -1 : s > 1 ? 1 : s;
      return (128 + s * 127) | 0;
    };
    for (let i = 0; i < FFT_SIZE; i++) {
      timeBytes[i] = toByte(ring[i]);
      leftBytes[i] = toByte(ringL[i]);
      rightBytes[i] = toByte(ringR[i]);
    }
  }

  // Decode audio file to PCM (lossless decoding). 48000 Hz fixed — with live pipeline
  // for the same thousandHz (48000/2048). The first two channels are kept (same as loopback);
  // average of two per mono mix window.
  async function decodeAudio(arrayBuffer) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    const ac = new Ctx({ sampleRate: 48000 });
    const buf = await ac.decodeAudioData(arrayBuffer);
    try { ac.close(); } catch (e) {}
    sampleRate = buf.sampleRate;
    const n = buf.length;
    const ch = buf.numberOfChannels;
    pcmL = buf.getChannelData(0);
    pcmR = ch <= 1 ? pcmL : buf.getChannelData(1);
    totalSamples = n;
    return buf.duration;
  }

  function waitImage(src) {
    return new Promise((resolve) => {
      if (!src) return resolve();
      const img = new Image();
      const done = () => resolve();
      img.onload = done;
      img.onerror = done;
      img.src = src;
      if (img.complete) done();
    });
  }

  /* playing off: location is frame clock, wall clock does not scroll the video. */
  function publishExportTrack(t) {
    const tag = window.SVExportTrack;
    if (!tag) return;
    const dur = sampleRate > 0 ? totalSamples / sampleRate : 0;
    window.SVNowLive = window.SVNowLive || {};
    window.SVNowLive.state = {
      has: !!(tag.title || tag.artist || tag.album || tag.artwork),
      playing: false,
      title: tag.title || '',
      artist: tag.artist || '',
      album: tag.album || '',
      artwork: tag.artwork || '',
      position: Math.max(0, t),
      duration: dur,
      updated: 0,
      received: 0,
    };
  }

  function loadLogo(src) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = src;
    });
  }

  async function setup(job) {
    const os = job.platform || 'win32';
    window.SV_PLATFORM = {
      os: os,
      isWindows: os === 'win32',
      isMac: os === 'darwin',
      isLinux: os === 'linux',
    };
    cfg = window.SV.deepMerge(window.SV.defaultConfig(), job.cfg || {});
    // Studio presets come into play; mods must be registered BEFORE installing
    if (window.SVPresets && Array.isArray(job.presets)) window.SVPresets.setUser(job.presets);
    // Export always draws full resolution
    cfg.power = Object.assign({}, cfg.power, { renderScale: 1 });
    width = job.width;
    height = job.height;
    fps = job.fps;

    comp.width = width;
    comp.height = height;

    /* Stack of layers. The SAME class is used as live windows; the only difference is
       Here, the canvases are not added to the document but merged into a single merging surface.
       is to print (drawTo). Thus, when exported, it differs from what is on the screen.
       It is not possible to create a scene. */
    // Additional visual objects/particles (images are loaded before frame 0)
    if (cfg.images && cfg.images.enabled && Array.isArray(cfg.images.items) && cfg.images.items.length) {
      sprites = new window.SVSprites();
      sprites.setItems(cfg.images.items);
      await sprites.whenReady();
    }

    stack = new window.SVLayers.LayerStack(stageEl, {});
    if (sprites) stack.setSprites(sprites);
    stack.resize(width, height);
    stack.setConfig(cfg);
    // The post-processing chain is also applied on export; effects on screen
    // It works in the same order and with the same parameters.
    if (Array.isArray(cfg.postfx) && cfg.postfx.length && window.SVPostFX) {
      postfx = new window.SVPostFX.PostFX();
      postfx.setChain(cfg.postfx);
      postfx.resize(width, height);
      if (!postfx.hasWork()) postfx = null;
    }

    audio.applyConfig(cfg.audio);

    /* The name and cover of the selected file. promise when tracking is off, uploaded
       remains on file; The library only comes up if Track Playing is on. */
    window.SVExportTrack = job.track || null;
    if (Array.isArray(job.lyricsLibrary)) {
      window.SVLyricsLib = window.SVLyricsLib || { items: [], sig: '' };
      window.SVLyricsLib.items = job.lyricsLibrary;
    }
    publishExportTrack(0);
    if (job.track && job.track.artwork) await waitImage(job.track.artwork);

    if (cfg.logo.enabled && cfg.logo.src) {
      logo = await loadLogo(cfg.logo.src);
    }
  }

  function drawLogo() {
    if (!logo || !cfg.logo.enabled) return;
    const l = cfg.logo;
    const minDim = Math.min(width, height);
    const size = minDim * clamp(l.scale, 0.03, 0.9);
    const pulse = 1 + audio.bass * l.pulse;
    const w = size * pulse;
    const ratio = logo.naturalHeight && logo.naturalWidth ? logo.naturalHeight / logo.naturalWidth : 1;
    const h = w * ratio;
    const cx = l.x * width;
    const cy = l.y * height;
    compCtx.save();
    compCtx.globalAlpha = clamp(l.opacity, 0, 1);
    if (l.glow > 0) {
      compCtx.shadowColor = 'rgba(255,255,255,0.6)';
      compCtx.shadowBlur = l.glow * 40 * (minDim / 1080);
    }
    compCtx.drawImage(logo, cx - w / 2, cy - h / 2, w, h);
    compCtx.restore();
  }

  // Draw the single frame and return the RGBA bytes of the compositing surface.
  function renderFrame(i) {
    const t = i / fps;
    const dt = 1 / fps;
    publishExportTrack(t);
    const sampleEnd = Math.round(t * sampleRate);

    analyzeAt(sampleEnd);
    audio.ingestFrame({ freq: freqBytes, time: timeBytes, left: leftBytes, right: rightBytes, sampleRate });
    audio.update(dt);

    /* Timesheet automation. Showclock (showclock.js) HERE
       NOT USED: it relies on the wall clock and does the same job twice.
       When you run it, it produces different frames. Time in offline processing
       comes only from SQUARE INDEX — regression network of export
       The feature of being depends on this. */
    let base = cfg;
    if (cfg.timeline && cfg.timeline.enabled && window.SVTimeline) {
      base = window.SVTimeline.applyAutomation(cfg, cfg.timeline, t).cfg;
    }

    // Modulation: as the sources are fed from the frame clock (t = frames/fps)
    // When the same job is run twice, it gives the same result bit by bit.
    modulator.update(base, audio, t, dt);
    const mcfg = modulator.apply(base, dt);
    if (postfx && modulator.touches('postfx')) postfx.setChain(mcfg.postfx || []);

    // All layers on a single merging surface (including the logo, in its own row)
    stack.composeTo(compCtx, audio, mcfg, t, dt, drawLogo);

    if (postfx) {
      // The effects chain runs on the GPU; To read the result back
      // We write on the joining surface.
      postfx.render(comp, audio, t, dt);
      compCtx.setTransform(1, 0, 0, 1, 0, 0);
      compCtx.globalCompositeOperation = 'copy';
      compCtx.globalAlpha = 1;
      compCtx.drawImage(postfx.canvas, 0, 0, width, height);
      compCtx.globalCompositeOperation = 'source-over';
    }

    const master = Number.isFinite(Number(cfg.master)) ? Math.max(0, Math.min(1, Number(cfg.master))) : 1;
    if (master < 1) {
      compCtx.globalCompositeOperation = 'source-over';
      compCtx.globalAlpha = 1 - master;
      compCtx.fillStyle = '#000000';
      compCtx.fillRect(0, 0, width, height);
      compCtx.globalAlpha = 1;
    }

    return compCtx.getImageData(0, 0, width, height).data; // Uint8ClampedArray RGBA
  }

  /* MilkDrop textures (#586) are coming from disk ASYNCHRONOUSLY. live window
     It does not wait, but it is necessary to wait here: otherwise, tap on which square
     It depends on the current speed of the disc it is placed on and the same job can be done twice with different videos.
     gives. The texture in flight is expected after each frame — the texture is added every time
     It is placed IMMEDIATELY after the desired frame during operation.

     The time limit is an insurance: if a request is never returned, the export will continue forever.
     Don't wait until. If time expires, the job CLEARLY stops — continue without waiting
     To do so would have been to quietly write a different video. */
  const ASSET_WAIT_MS = 20000;
  const ASSET_LATE = 'A MilkDrop texture did not load within 20 seconds. The export was stopped because the video would not come out the same on every run.';
  async function settleAssets() {
    if (!stack || typeof stack.assetsPending !== 'function' || !stack.assetsPending()) return true;
    let timer = null;
    const late = new Promise((r) => { timer = setTimeout(() => r(false), ASSET_WAIT_MS); });
    const ok = await Promise.race([stack.whenAssetsSettled().then(() => true), late]);
    clearTimeout(timer);
    return ok;
  }

  async function run(job) {
    const duration = await decodeAudio(job.audioBuffer);
    await setup(job);
    totalFrames = Math.max(1, Math.ceil(duration * fps));
    window.exp.ready(totalFrames);

    // Exactly one unacknowledged frame matches the IPC capability. FFmpeg still
    // encodes its buffered input concurrently; renderer memory remains bounded.
    const progStep = Math.max(1, Math.round(fps / 4));
    let cancelled = false;

    for (let i = 0; i < totalFrames && !cancelled; i++) {
      const started = performance.now();
      const data = renderFrame(i);
      const res = await window.exp.sendFrame(data, i);
      if (res && res.cancel) { cancelled = true; break; }
      // Keep even trivial scenes inside the 240 requests/s capability budget.
      const remaining = 1000 / 200 - (performance.now() - started);
      if (remaining > 0) await new Promise(resolve => setTimeout(resolve, Math.ceil(remaining)));
      if (i % progStep === 0) window.exp.progress(i + 1, totalFrames);
      if (!(await settleAssets())) {
        window.exp.error(ASSET_LATE);
        return;
      }
    }

    if (cancelled) {
      window.exp.cancelled();
      return;
    }
    window.exp.progress(totalFrames, totalFrames);
    window.exp.finish();
  }

  window.exp.onJob((job) => {
    let ab = job.audioBuffer;
    // Normalize a Node Buffer/Uint8Array to its exact ArrayBuffer slice.
    if (ab && ab.buffer && ab.byteLength != null && !(ab instanceof ArrayBuffer)) {
      ab = ab.buffer.slice(ab.byteOffset, ab.byteOffset + ab.byteLength);
    }
    job.audioBuffer = ab;
    run(job).catch((e) => window.exp.error(String((e && e.stack) || e)));
  });
})();
