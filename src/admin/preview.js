/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Live preview in admin panel.

   A small version of the SAME layer engine (layers.js) as the visualizer window.
   operates on stage; Thus, the image seen on the panel and the image sent to the screen/broadcast are
   There is no second render path between them.

   The sound source can be of two types:
     • Real — native-audio frames from the main process (with capture enabled)
     • Demo — sample signal (similar to music) produced if the actual frame is not displayed
   This way the preview stays live even when the visualizer is closed. */
(function () {
  const REAL_FRAME_TIMEOUT = 700; // ms - if no frame is received during this period, drop to demo signal
  const PREVIEW_FPS = 45; // panel's own frame limit (CPU/GPU friendly)
  const BINS = 1024;
  const TIME_LEN = 2048;

  let stage, layerHost, logoImg;
  let cfg = window.SV.defaultConfig();
  let audio = null;
  let sprites = null;
  let media = null;
  let stack = null;
  // Modulation matrix — preview is the same as the visualizer window
  // must see the modulated configuration or the panel will lie
  const modulator = new window.SVModulation.Modulator();

  let raf = 0;
  let lastDraw = 0;
  let lastRaf = 0;
  let frameAcc = 0; // accumulation counter for frame rate cap
  let lastRealFrame = 0;
  let paused = false;
  let started = false;
  let liveSource = false;
  let onSourceChange = null;
  let lastSpriteSig = null;
  let lastW = 0;
  let lastH = 0;

  const synthFreq = new Uint8Array(BINS);
  const synthTime = new Uint8Array(TIME_LEN);
  const synthLeft = new Uint8Array(TIME_LEN);
  const synthRight = new Uint8Array(TIME_LEN);
  const synthFrame = {
    freq: synthFreq, time: synthTime, left: synthLeft, right: synthRight, sampleRate: 48000,
  };

  // --------------------------------------------------------------------------
  // Demo signal — around 120 BPM, bass kick + lively mid/treble content
  // --------------------------------------------------------------------------
  function buildSyntheticFrame(t) {
    const beatPhase = (t * 2) % 1; // 2 beats per second
    const kick = Math.pow(1 - beatPhase, 3.2); // sharp descent
    const halfPhase = (t * 4) % 1;
    const hat = Math.pow(1 - halfPhase, 9) * 0.55;
    const swell = 0.5 + 0.5 * Math.sin(t * 0.55);

    for (let i = 0; i < BINS; i++) {
      const n = i / BINS;
      // Realistic spectrum curve: bass is heavy, treble is weak
      let v = Math.pow(1 - n, 2.6) * 0.85;
      v += kick * Math.pow(1 - n * 7, 6) * 0.9; // bass beat (0..140 Hz)
      v += hat * Math.pow(n, 1.4) * 0.5; // hi-hat shine
      // wandering melodic peaks
      v += 0.30 * swell * Math.exp(-Math.pow((n - (0.13 + 0.05 * Math.sin(t * 0.9))) * 26, 2));
      v += 0.22 * Math.exp(-Math.pow((n - (0.26 + 0.07 * Math.sin(t * 0.63 + 2))) * 30, 2));
      v += 0.14 * Math.exp(-Math.pow((n - (0.44 + 0.06 * Math.sin(t * 1.27 + 1))) * 34, 2));
      v *= 0.86 + 0.14 * Math.sin(i * 12.9898 + t * 3.1); // Subtle texture.
      synthFreq[i] = Math.max(0, Math.min(255, v * 255)) | 0;
    }

    /* TIME DATA and two channels From src/shared/demo-audio.js: MilkDrop render
       the same sound that its metering gives to each frame. MilkDrop's bands and
       waves read this sequence, not the spectrum above, and create their own FFT.
       calculating. The old three low sines here (3, 7 and 17 in 2048 examples)
       cycle, ~70-398 Hz) only quantization noise in the mid and treble band
       lowering: `mid` between 0.64-1.38, `treb` between 0.66-1.30 at 45 FPS
       was staying; 0.38-10.5 and 0.25-11.4 in this audio. The spectrum curve did not change,
       His beat and hi-hat are on the same grid with this sound. Channels separate: goniometer
       It also draws an area in the demo. */
    const D = window.SVDemoAudio;
    D.fill(Math.floor(t * D.SR), synthTime, synthLeft, synthRight);
    return synthFrame;
  }

  // --------------------------------------------------------------------------
  // Sizing — relative to scene box (not window)
  // --------------------------------------------------------------------------
  function resize(force) {
    if (!stage || !stack) return;
    const rect = stage.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    // Re-allocate canvases if size has not changed (important when dragging a slider)
    if (!force && w === lastW && h === lastH) {
      layoutLogo(w, h);
      return;
    }
    lastW = w;
    lastH = h;
    // Limit dpr to 2 because preview is small
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    stack.resize(Math.round(w * dpr), Math.round(h * dpr));
    layoutLogo(w, h);
  }

  // --------------------------------------------------------------------------
  // Sprite ve medya
  // --------------------------------------------------------------------------
  // Particle constants are reproduced only when these fields change; other
  // parameters (speed, transparency, sparkle…) are read live directly via cfg.
  function spriteSignature() {
    const items = (cfg.images && cfg.images.items) || [];
    return items.map((i) => [i.id, i.src ? i.src.length : 0, i.count, i.sizeVar, i.seed].join(':')).join('|');
  }

  function applyImages() {
    const isStack = window.SVLayers && window.SVLayers.stackOn(cfg);
    if (isStack) return;
    const on = !!(cfg.images && cfg.images.enabled);
    const items = on ? cfg.images.items || [] : [];
    const sig = on ? spriteSignature() : '';
    if (sig !== lastSpriteSig) {
      lastSpriteSig = sig;
      sprites.setItems(items);
    } else {
      // The structure is the same: refresh live read config reference only
      const withSrc = items.filter((c) => c && c.src);
      sprites.items.forEach((it, i) => {
        if (withSrc[i]) it.cfg = withSrc[i];
      });
    }
  }

  function applyMedia() {
    if (!media || !stack) return;
    const isStack = window.SVLayers && window.SVLayers.stackOn(cfg);
    const hasMediaLayer = isStack && Array.isArray(cfg.layers)
      && cfg.layers.some((l) => l && l.kind === 'media' && l.enabled !== false);
    if (hasMediaLayer) {
      media.apply({ enabled: false });
      stack.syncMedia(cfg);
      return;
    }
    if (stack.syncMedia) stack.syncMedia(cfg);
    const mediaOn = !isStack && !!(cfg.media && cfg.media.enabled);
    media.apply(Object.assign({}, cfg.media, { enabled: mediaOn }));
  }

  // --------------------------------------------------------------------------
  // Logo
  // --------------------------------------------------------------------------
  function applyLogo() {
    if (!logoImg) return;
    const l = cfg.logo;
    if (l && l.enabled && l.src) {
      if (logoImg.src !== l.src) logoImg.src = l.src;
    }
    logoImg.style.display = 'none';
  }

  function layoutLogo(w, h) {
    // Logo placement and scaling is managed by the LayerStack canvas
    if (logoImg) logoImg.style.display = 'none';
  }

  /* PREVIEW WHEN YOU LEAD (#585). Visualizer window and
     Previews MilkDrop's selection when Spout/Syphon is absent; web exit
     The selection goes to the main process to follow it — immediately when it changes, if not
     every half second. While previewing a window (measures message
     fresh) leader o window; There is nothing to post here. */
  let mdLiveKey = '';
  let mdLiveAt = 0;
  function reportMdLive(now) {
    if (!window.api || !window.api.sendMdLive) return;
    const F = window.SVMdFollow;
    if (F && now - F.at < 1500) return;
    const mp = stack.milkdropPreset();
    if (!mp) return;
    const key = [mp.id, mp.base, mp.cut, mp.blend, mp.seed].join('|');
    if (key === mdLiveKey && now - mdLiveAt < 500) return;
    mdLiveKey = key;
    mdLiveAt = now;
    window.api.sendMdLive(mp);
  }

  // --------------------------------------------------------------------------
  function renderFrame(now, dt, t) {
    if (!stack || !audio) return;
    const live = now - lastRealFrame < REAL_FRAME_TIMEOUT;
    if (live !== liveSource) {
      liveSource = live;
      if (onSourceChange) onSourceChange(live);
    }
    if (!live) {
      audio.ingestFrame(buildSyntheticFrame(t));
    }

    let base = cfg;
    if (cfg.timeline && cfg.timeline.enabled && window.SVTimeline && window.SVShowClock) {
      let showAnchor = null;
      if (window.SVTimelinePanel && typeof window.SVTimelinePanel.anchor === 'function') {
        showAnchor = window.SVTimelinePanel.anchor();
      }
      if (!showAnchor && window.SVTimelinePanel && typeof window.SVTimelinePanel.transport === 'function') {
        const tr = window.SVTimelinePanel.transport();
        if (tr && window.SVShowClock) {
          showAnchor = window.SVShowClock.anchorFrom(tr, Date.now(), tr.tl && tr.tl.loop);
        }
      }
      if (!showAnchor) {
        showAnchor = window.SVShowClock.idle();
      }
      const showT = window.SVShowClock.resolve(showAnchor, Date.now());
      const auto = window.SVTimeline.applyAutomation(cfg, cfg.timeline, showT);
      base = auto.cfg;
    }

    audio.update(dt);
    if (!live && audio.analysis) {
      audio.analysis.reset();
      audio.analysis.silent = true;
    }
    modulator.update(base, audio, t, dt);
    const mcfg = modulator.apply(base, dt);
    if (modulator.touches('postfx')) stack.setPostFX(mcfg.postfx);
    stack.draw(audio, mcfg, t, dt);
    reportMdLive(now);

    // the logo is drawn by the LayerStack canvas; DOM element remains hidden
    if (logoImg && logoImg.style.display !== 'none') {
      logoImg.style.display = 'none';
    }
  }

  /* Single frame in paused preview: show the new cover or setting.
     If the loop is running it already draws the next frame; draw here
     The slider was doubling the frame as I dragged it. */
  function drawOnce() {
    if (raf && !paused && !document.hidden) return;
    const now = performance.now();
    renderFrame(now, 0.016, now / 1000);
  }

  function frame(now) {
    raf = requestAnimationFrame(frame);
    if (paused || document.hidden) return;

    // Same cumulative constraint as in visualizer: "has this many ms passed"
    // comparison, if the limit is not an exact divisor of the display's refresh rate, the target
    // drops much below (45 limit => 37.5 FPS on a 75 Hz screen).
    const interval = 1000 / PREVIEW_FPS;
    const rafDt = lastRaf ? now - lastRaf : 16.7;
    lastRaf = now;
    frameAcc += Math.min(rafDt, interval * 2);
    if (frameAcc < interval) return;
    frameAcc -= interval;
    if (frameAcc > interval) frameAcc = interval;

    const dt = lastDraw ? Math.min(0.05, (now - lastDraw) / 1000) : 0.016;
    lastDraw = now;
    const t = now / 1000;
    renderFrame(now, dt, t);
  }

  // --------------------------------------------------------------------------
  // Genel API
  // --------------------------------------------------------------------------
  function init(opts) {
    if (started) return true;
    stage = document.getElementById('previewStage');
    layerHost = document.getElementById('pvStage');
    logoImg = document.getElementById('pvLogo');
    if (!stage || !layerHost) return false;

    window.SVNowLive = window.SVNowLive || { state: null };
    if (window.api && window.api.onNowPlaying) {
      window.api.onNowPlaying((st) => {
        window.SVNowLive.state = st;
        drawOnce();
      });
    }
    if (window.api && window.api.nowPlayingCurrent) {
      window.api.nowPlayingCurrent().then((st) => {
        if (st) {
          window.SVNowLive.state = st;
          drawOnce();
        }
      }).catch(() => {});
    }
    /* MilkDrop sprite commands (#577): an engine in previewing sprites
       shows with screens. */
    if (window.SVMilkdropSprites && window.api) window.SVMilkdropSprites.listen(window.api);

    audio = new window.SVAudio();
    sprites = new window.SVSprites();
    media = new window.SVMedia();
    stack = new window.PhaseLayerPreview.Stack(layerHost, { logoEl: logoImg });
    stack.setSprites(sprites);
    stack.setMedia(media);
    onSourceChange = (opts && opts.onSourceChange) || null;

    // Drawing can be done from the first frame even with the demo signal
    audio.ingestFrame(buildSyntheticFrame(0));

    setConfig(cfg);

    if (window.ResizeObserver) new ResizeObserver(() => resize()).observe(stage);
    window.addEventListener('resize', () => resize());

    started = true;
    raf = requestAnimationFrame(frame);
    return true;
  }

  /* The Studio recording carries the same layer key; setConfig legacy engine
     reuses and the preview remains blank until restarted.
     The output window dumps the stack in presets-delta. Same job here. */
  function notePresets() {
    if (!stack) return;
    try { stack.dispose(); } catch { /* the engine has already shut down */ }
    setConfig(cfg);
  }

  function setConfig(next) {
    cfg = window.SV.deepMerge(window.SV.defaultConfig(), next);
    if (!stack) return;
    applyImages();
    applyMedia();
    stack.setConfig(cfg);
    stack.setPostFX(cfg.postfx);
    /* Mods are newly installed with setConfig; sv_media link after that.
       Each camera in the stack is drawn on its own layer. Shader input at the bottom
       is the image of the first open media layer. */
    const isStack = window.SVLayers && window.SVLayers.stackOn(cfg);
    const hasMediaLayer = isStack && Array.isArray(cfg.layers)
      && cfg.layers.some((l) => l && l.kind === 'media' && l.enabled !== false);
    const mediaOn = hasMediaLayer || (!isStack && !!(cfg.media && cfg.media.enabled));
    stack.bindMedia(mediaOn && stack.shaderVideo ? stack.shaderVideo() : null);
    applyLogo();
    // In the preview, audio settings are applied exactly (so that the sensitivity/softening effect is visible)
    audio.applyConfig(cfg.audio);
    resize(true);
    drawOnce();
  }

  function ingest(f) {
    if (!audio || !f || !f.freq) return;
    lastRealFrame = performance.now();
    audio.ingestFrame(f);
  }

  function setPaused(v) {
    paused = !!v;
    window.PhaseLayerPreview.paused(paused);
    if (stage) stage.classList.toggle('paused', paused);
  }

  // Level indicators can be fed from here while real audio is flowing (visualizer
  // (because 'audio-meter' does not come from the main process when it is closed)
  function getLevels() {
    if (!audio) return null;
    return { level: audio.level, bass: audio.bass, mid: audio.mid, treble: audio.treble };
  }

  window.SVPreview = {
    init,
    setConfig,
    drawOnce,
    notePresets,
    // The panel reads live modulation indicators from here
    modulator: () => modulator,
    // Studio preview uses the same audio engine: two separate analyzes in the panel
    // Running it would be both wasteful and mean two different images.
    audioEngine: () => audio,
    stack: () => stack,
    ingest,
    setPaused,
    getLevels,
    isPaused: () => paused,
    isLive: () => liveSource,
  };
})();
