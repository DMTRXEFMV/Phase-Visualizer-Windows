/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Visualizer window controller.

   The scene is no longer a fixed stack of canvases, but an ordered one driven by layers.js.
   It is the LAYER list (see explanation at the beginning of that file). The work here is square
   rate limiting, audio meter notification, and configuration's layer stack
   It consists of transferring. */
(function () {
  /* Spout/Syphon capture window (?svCapture=1): composer transparent
     is born; The page should not be black when first painted, otherwise the texture will remain opaque.
     The real scene comes with applyConfig — if opaque is desired then fill in black. */
  if (typeof location !== 'undefined' && /(?:\?|&)svCapture=1(?:&|$)/.test(location.search)) {
    document.documentElement.classList.add('sv-transparent');
    document.documentElement.style.background = 'transparent';
    if (document.body) document.body.style.background = 'transparent';
  }

  const stage = document.getElementById('stage');
  const logoImg = document.getElementById('logo');
  const hint = document.getElementById('hint');
  const errBox = document.getElementById('error');

  /* Floating window: move/size/corner/close because it is born frameless
     The bar is drawn only when --sv-floating. Full-screen windows are not affected. */
  if (typeof window !== 'undefined' && window.SV_FLOATING) {
    document.documentElement.classList.add('sv-floating');
    const bar = document.createElement('div');
    bar.id = 'sv-float-bar';
    const grip = document.createElement('div');
    grip.className = 'sv-float-grip';
    // Icons are from the icon set (#665); text if the set is not loaded
    const ico = (name, alt) => (window.SVIcons ? window.SVIcons.el(name) : document.createTextNode(alt));
    grip.appendChild(ico('grip', '::'));
    function chip(label, fn, icon, title) {
      const b = document.createElement('button');
      b.type = 'button';
      if (title) b.title = title;
      b.className = 'sv-float-chip';
      if (icon) b.appendChild(ico(icon, label)); else b.textContent = label;
      b.addEventListener('click', (e) => { e.preventDefault(); try { fn(); } catch { /* Ignore cleanup failure. */ } });
      return b;
    }
    const sizes = document.createElement('div');
    sizes.className = 'sv-float-group';
    ['S', 'M', 'L'].forEach((k) => sizes.appendChild(chip(k, () => window.api.floatingSize(k.toLowerCase()))));
    const corners = document.createElement('div');
    corners.className = 'sv-float-group';
    [['tl', 'Top-left corner'], ['tr', 'Top-right corner'], ['bl', 'Bottom-left corner'], ['br', 'Bottom-right corner']].forEach((p) => {
      corners.appendChild(chip(p[0], () => window.api.floatingSnap(p[0]), 'corner-' + p[0], p[1]));
    });
    const close = document.createElement('button');
    close.className = 'sv-float-close';
    close.type = 'button';
    close.title = 'Close';
    close.appendChild(ico('x', 'x'));
    close.addEventListener('click', () => { try { window.api.floatingClose(); } catch { /* Ignore cleanup failure. */ } });
    bar.appendChild(grip);
    bar.appendChild(sizes);
    bar.appendChild(corners);
    bar.appendChild(close);
    (document.body || document.documentElement).appendChild(bar);
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { try { window.api.floatingClose(); } catch { /* Ignore cleanup failure. */ } }
    });
  }



  /* Full-screen visualizer: Should be draggable when windowed with F11.
     In frameless window -webkit-app-region: drag condition; The lock is windowed only. */
  if (typeof window !== 'undefined' && !window.SV_FLOATING && window.api && window.api.onWindowChrome) {
    const bar = document.createElement('div');
    bar.id = 'sv-win-bar';
    const grip = document.createElement('div');
    grip.className = 'sv-win-grip';
    const ico = (name, alt) => (window.SVIcons ? window.SVIcons.el(name) : document.createTextNode(alt));
    grip.appendChild(ico('grip', '::'));
    const label = document.createElement('span');
    label.textContent = 'Reorder';
    grip.appendChild(label);
    const lockBtn = document.createElement('button');
    lockBtn.type = 'button';
    lockBtn.className = 'sv-win-lock';
    lockBtn.title = 'Lock position and size';
    const setLockUi = (locked) => {
      lockBtn.classList.toggle('on', !!locked);
      document.documentElement.classList.toggle('sv-geo-locked', !!locked);
      lockBtn.textContent = '';
      lockBtn.appendChild(ico(locked ? 'lock' : 'unlock', locked ? 'Locked' : 'On'));
      const t = document.createElement('span');
      /* Kapaliyken eylem: Kilitle; acikken eylem: Kilidi ac */
      t.textContent = locked ? 'Unlock' : 'Lock';
      lockBtn.appendChild(t);
    };
    let locked = false;
    lockBtn.addEventListener('click', (e) => {
      e.preventDefault();
      locked = !locked;
      setLockUi(locked);
      try { window.api.setGeometryLock(locked); } catch { /* Ignore cleanup failure. */ }
    });
    setLockUi(false);
    bar.appendChild(grip);
    bar.appendChild(lockBtn);
    const mount = () => (document.body || document.documentElement).appendChild(bar);
    if (document.body) mount(); else document.addEventListener('DOMContentLoaded', mount);

    window.api.onWindowChrome((st) => {
      const show = !!(st && st.show);
      const was = document.documentElement.classList.contains('sv-windowed');
      document.documentElement.classList.toggle('sv-windowed', show);
      if (!show) {
        /* Fullscreen / PiP / no F11 yet: the stick is definitely hidden. */
        document.documentElement.classList.remove('sv-win-show');
      }
      if (typeof st.locked === 'boolean') {
        locked = st.locked;
        setLockUi(locked);
      }
      /* Flash only when switching to windowed; config/PiP setting is not repeated. */
      if (show && !was) {
        document.documentElement.classList.add('sv-win-show');
        setTimeout(() => document.documentElement.classList.remove('sv-win-show'), 1800);
      }
    });
    try {
      window.api.getGeometryLock().then((v) => { locked = !!v; setLockUi(locked); }).catch(() => {});
    } catch { /* Ignore cleanup failure. */ }
  }

  let cfg = window.SV.defaultConfig();
  const audio = new window.SVAudio();
  const sprites = new window.SVSprites(); // additional visual objects/particles
  const media = new window.SVMedia(); // webcam/video layer
  let mediaOn = false;

  // Modulation matrix: calculates the resources per frame and adjusts the configuration
  // produces a modulated COPY; stored settings do not change.
  const modulator = new window.SVModulation.Modulator();

  /* Show time. The panel only sends anchors when the status changes; here
     time is calculated from that anchor by the implicit formula, so all screens are the same
     displays frame by frame and no IPC is required per frame. */
  let showAnchor = window.SVShowClock ? window.SVShowClock.idle() : null;
  /* Uncompromised automation targets are declared once. In every frame
     typing would choke the console; Not writing at all means "automation is not working"
     It would turn into an error that was reported but the cause was not visible. */
  const warnedTargets = Object.create(null);

  /* Self-test hook. Automation has truly reached the drawing cycle
     to measure: unit testing shows that the model is correct, which is
     that the model DEPENDS on the application. Secondly, by forgetting to tie
     is lost silently. */
  window.SVShowDebug = { time: 0, applied: 0, missing: 0, frames: 0 };

  /* Projection mapping uses the definition of this window's screen.
     It doesn't come into play at all in identity transformation — the cost of closed mapping
     must be zero. */
  let mapper = new window.SVMapper.Mapper();
  let mapRevivedAt = 0;
  const displayId = window.SV_DISPLAY_ID;
  let mapCanvas = null;

  function outputDef(c) {
    const m = c && c.mapping;
    if (!m || m.enabled === false) return null;
    const outs = m.outputs || {};
    const own = (displayId != null && outs[displayId]) || outs.default || null;
    if (!own || window.SVWarp.isIdentity(own)) return null;
    return own;
  }

  const stack = new window.SVLayers.LayerStack(stage, { logoEl: logoImg });
  stack.setSprites(sprites);
  stack.setMedia(media);

  let raf = 0;
  let lastDraw = 0;
  let lastRaf = 0;
  let frameAcc = 0; // accumulation counter for frame rate cap
  let dpr = window.devicePixelRatio || 1;
  let meterT = 0;
  /* Does not overlap drum beat meter message (#437). Local capture frame
     His shot goes in the main process. This path is for file playback: capture
     If the frame is fresh, the same shot should not be taken twice. */



  /* 16 logarithmic bands, without ballistics of the visual bar engine. table
     sees the sound, not the softening of the drawing. */

  // --------------------------------------------------------------------------
  // Sizing
  // --------------------------------------------------------------------------
  /* Kurtosis correction of this screen. Same pattern as mapping: screen
     If there is a specific definition for its ID, otherwise it is 'default' (for all). */
  function aspectDef(c) {
    return window.SVAspect.resolve(c && c.aspect, displayId);
  }

  function resize() {
    dpr = window.devicePixelRatio || 1;
    const w = window.innerWidth;
    const h = window.innerHeight;
    // Background resolution scale applies to the entire layer stack
    const rs = clamp(cfg.power.renderScale, 0.4, 1);
    const fw = Math.round(w * dpr * rs);
    const fh = Math.round(h * dpr * rs);

    /* Kurtosis correction does NOT stretch the image; changes the SHAPE of the canvas.
       The scene is drawn on a canvas in the actual physical proportion of the panel; canvas CSS
       Since it is stretched to 100%, the browser does the compression. that's why
       Neither clipping nor banding occurs.

       What's critical is its application to the LAYER STACK: background,
       The visualizer, logo, text, and visual objects are all the same logical
       Since they are drawn in space, they can all be corrected with a single setting. Images are single
       This is exactly the situation that only needs to be pre-stressed and thus eliminated.
       gets up. */
    const r = window.SVAspect.renderSize(fw, fh, aspectDef(cfg));
    stack.resize(r.w, r.h);
    layoutCalib(r);
    layoutLogo();
  }

  // --------------------------------------------------------------------------
  // Calibration pattern
  //
  // It is often not possible to measure the panel; But whether a circle is round or not
  // It can be seen that it is not. The pattern is drawn on the SAME logical canvas as the scene and
  // undergoes the same compression — so the circle appears round on the screen
  // The current correction is correct. All the user has to do is move the slider
  // oynatmak.
  // --------------------------------------------------------------------------
  let calibCanvas = null;

  function layoutCalib(r) {
    const def = aspectDef(cfg);
    const pattern = def.pattern || 'none';
    if (pattern === 'none') {
      if (calibCanvas && calibCanvas.parentNode) calibCanvas.parentNode.removeChild(calibCanvas);
      calibCanvas = null;
      return;
    }
    if (!calibCanvas) {
      calibCanvas = document.createElement('canvas');
      calibCanvas.style.position = 'absolute';
      calibCanvas.style.inset = '0';
      calibCanvas.style.width = '100%';
      calibCanvas.style.height = '100%';
      calibCanvas.style.pointerEvents = 'none';
      /* Mapping canvas at 1000; The pattern should be above that too. kurtosis
         set before surface mapping — after pattern mapping
         If it had passed, it would not have been possible to understand which distortion came from which. */
      calibCanvas.style.zIndex = '1001';
      stage.appendChild(calibCanvas);
    }
    if (calibCanvas.width !== r.w) calibCanvas.width = r.w;
    if (calibCanvas.height !== r.h) calibCanvas.height = r.h;
    drawCalib(calibCanvas, pattern);
  }

  function drawCalib(canvas, pattern) {
    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;
    const unit = Math.min(w, h);
    ctx.clearRect(0, 0, w, h);
    ctx.lineWidth = Math.max(2, Math.round(unit * 0.004));
    ctx.strokeStyle = '#00ff66';
    ctx.globalAlpha = 0.95;

    if (pattern === 'grid') {
      /* Grid: a single circle describes the center only, while a grid
         Indicates whether keystoning is the same everywhere on the screen —
         If not, the problem is not the kurtosis but the lens or surface geometry and
         The solution is projection mapping. */
      const step = unit / 8;
      ctx.beginPath();
      for (let x = w / 2; x < w; x += step) { ctx.moveTo(x, 0); ctx.lineTo(x, h); }
      for (let x = w / 2 - step; x > 0; x -= step) { ctx.moveTo(x, 0); ctx.lineTo(x, h); }
      for (let y = h / 2; y < h; y += step) { ctx.moveTo(0, y); ctx.lineTo(w, y); }
      for (let y = h / 2 - step; y > 0; y -= step) { ctx.moveTo(0, y); ctx.lineTo(w, y); }
      ctx.stroke();
      // Is the square of the grid square: a reference circle in the middle
      ctx.beginPath();
      ctx.arc(w / 2, h / 2, step * 2, 0, Math.PI * 2);
      ctx.stroke();
      return;
    }

    const size = unit * 0.6;
    ctx.beginPath();
    if (pattern === 'square') {
      ctx.rect((w - size) / 2, (h - size) / 2, size, size);
    } else {
      ctx.arc(w / 2, h / 2, size / 2, 0, Math.PI * 2);
    }
    ctx.stroke();

    /* Plus sign: it can be hard to tell "is it round" with the eye, but with both arms
       It is easier to see whether it looks equal in length. */
    ctx.beginPath();
    ctx.moveTo(w / 2 - size / 2, h / 2);
    ctx.lineTo(w / 2 + size / 2, h / 2);
    ctx.moveTo(w / 2, h / 2 - size / 2);
    ctx.lineTo(w / 2, h / 2 + size / 2);
    ctx.stroke();
  }

  // --------------------------------------------------------------------------
  // Sahne
  // --------------------------------------------------------------------------
  function applyScene() {
    stack.setConfig(cfg);
    stack.setPostFX(cfg.postfx);
    /* Body background: in transparent mode (broadcast layer or "Transparent Background")
       not painted. See SVLayers.pageBackground — inline color class
       The desktop window was not becoming transparent at all because it broke the rule. */
    const pageBg = window.SVLayers.pageBackground(cfg);
    document.body.style.background = pageBg;
    document.documentElement.style.background = pageBg;
    stack.bindMedia(mediaOn && stack.shaderVideo ? stack.shaderVideo() : null);
  }

  /* Mapping phase.

     It takes the visible surface produced by the stack of layers, bends it and creates its own canvas.
     puts it on stage. While the stack is in the CSS composite path (no single surface) to single surface
     It is necessary to get off; We want this from the pile. */
  function applyMapping(c) {
    const out = outputDef(c);
    if (!out) {
      if (mapCanvas && mapCanvas.parentNode) mapCanvas.parentNode.removeChild(mapCanvas);
      mapCanvas = null;
      stack.setMapping(false);
      return;
    }
    stack.setMapping(true);
    const src = stack.surface();
    if (!src) return;
    /* If the context of the mapping is lost (#594) a new instance is installed:
       The old canvas leaves the stage and the new one is replaced in the first drawing below.
       enters. Up to every two seconds — if the GPU process has not yet been terminated, a new
       The context also disappears immediately. */
    if (mapper.contextLost && mapper.contextLost() && performance.now() - mapRevivedAt > 2000) {
      mapRevivedAt = performance.now();
      const old = mapper.canvas;
      try { mapper.dispose(); } catch { /* the context is already gone */ }
      if (old && old.parentNode) old.parentNode.removeChild(old);
      mapper = new window.SVMapper.Mapper();
      mapCanvas = null;
    }
    mapper.resize(src.width, src.height);
    if (!mapper.render(src, out, window.SVLayers.seeThrough(c))) return;
    if (mapCanvas !== mapper.canvas) {
      mapCanvas = mapper.canvas;
      mapCanvas.style.position = 'absolute';
      mapCanvas.style.inset = '0';
      mapCanvas.style.width = '100%';
      mapCanvas.style.height = '100%';
      mapCanvas.style.zIndex = '1000';
      if (!mapCanvas.parentNode) stage.appendChild(mapCanvas);
    }
  }

  function applyMedia() {
    const isStack = window.SVLayers && window.SVLayers.stackOn(cfg);
    const hasMediaLayer = isStack && Array.isArray(cfg.layers)
      && cfg.layers.some((l) => l && l.kind === 'media' && l.enabled !== false);
    if (hasMediaLayer) {
      /* Close classic single player. If left on, the first camera will appear twice.
         is requested and the device of the second layer is not turned on at all. */
      mediaOn = true;
      media.apply({ enabled: false });
      stack.syncMedia(cfg);
      return;
    }
    if (stack.syncMedia) stack.syncMedia(cfg);
    mediaOn = !isStack && !!(cfg.media && cfg.media.enabled);
    media.apply(Object.assign({}, cfg.media, { enabled: mediaOn }));
  }

  // --------------------------------------------------------------------------
  // Logo
  // --------------------------------------------------------------------------
  function applyLogo() {
    const l = cfg.logo;
    if (l && l.enabled && l.src) {
      if (logoImg.src !== l.src) logoImg.src = l.src;
    }
    logoImg.style.display = 'none';
  }

  function layoutLogo() {
    // Logo placement and scaling is handled by the LayerStack canvas layer
    if (logoImg) logoImg.style.display = 'none';
  }

  // --------------------------------------------------------------------------
  // rendering cycle
  // --------------------------------------------------------------------------
  function frame(now) {
    raf = requestAnimationFrame(frame);

    // Frame rate limiting.
    // requestAnimationFrame is locked to the refresh rate of the screen; "so many ms
    // passed" comparison is not an exact divisor of the limit refresh rate
    // falls well below target (60 limit => 37.5 FPS on a 75 Hz screen).
    // An increasing counter is used instead: the long-term average is exactly
    // it settles at the desired frame rate (drawn at 4 out of 5 ticks for 60 at 75 Hz).
    const cap = cfg.power.fpsCap;
    const rafDt = lastRaf ? now - lastRaf : 16.7;
    lastRaf = now;
    if (cap > 0) {
      const interval = 1000 / cap;
      frameAcc += Math.min(rafDt, interval * 2); // limit bounce after bounce
      if (frameAcc < interval) return;
      frameAcc -= interval;
      if (frameAcc > interval) frameAcc = interval; // Prevent frame backlog.
    } else {
      frameAcc = 0;
    }

    const dt = lastDraw ? Math.min(0.05, (now - lastDraw) / 1000) : 0.016;
    lastDraw = now;
    const t = now / 1000;

    audio.update(dt);

    /* Pause in silence (power saving).

       No pausing while a scene transition is in progress: drawing transition progress
       carries the square. Fading is most commonly used when the music stops and
       The pause disabled the panic button at that exact moment. */
    const silent = cfg.power.pauseOnSilence && audio.level < 0.008 && audio.bass < 0.01 && !stack.trans;
    if (!silent) {
      /* SEQUENCE-AWARE: the timeline automation writes the BASE first,
         then the live modulation overlays it. A drawn curve
         determines the value, an LFO assigned to it also moves around that value.
         oscillates — this is the expected behavior in audio software. reverse row
         It would make the drawn curve invisible.
         Write copy-write: the user's registered setting remains untouched. */
      let base = cfg;
      if (cfg.timeline && cfg.timeline.enabled && window.SVTimeline && window.SVShowClock) {
        const showT = window.SVShowClock.resolve(showAnchor, Date.now());
        const auto = window.SVTimeline.applyAutomation(cfg, cfg.timeline, showT);
        base = auto.cfg;
        window.SVShowDebug.time = showT;
        window.SVShowDebug.applied = auto.applied;
        window.SVShowDebug.missing = auto.missing ? auto.missing.length : 0;
        window.SVShowDebug.frames++;
        if (auto.missing) {
          for (const path of auto.missing) {
            if (warnedTargets[path]) continue;
            warnedTargets[path] = 1;
            console.warn('[timeline] Automation target is absent from configuration: ' + path);
          }
        }
      }
      modulator.update(base, audio, t, dt);
      const mcfg = modulator.apply(base, dt);
      // Effect chain objects are modulated because they are captured with setChain()
      // Accessing the parameters can only be achieved by resetting the chain.
      if (modulator.touches('postfx')) stack.setPostFX(mcfg.postfx);
      stack.draw(audio, mcfg, t, dt);
      applyMapping(mcfg);
    }

    // The logo is drawn by the LayerStack canvas layer; DOM element remains hidden
    if (logoImg && logoImg.style.display !== 'none') {
      logoImg.style.display = 'none';
    }

    // Show hint if there is no sound
    if (audio.ready && now - audio.lastFrameTs > 1500) {
      hint.style.display = 'block';
      hint.textContent = 'No audio — select an output device in the admin panel';
    } else if (hint.style.display === 'block' && audio.ready && now - audio.lastFrameTs < 600) {
      hint.style.display = 'none';
    }

    // report level indicator and LED spectrum to main process (~30 Hz)
    if (now - meterT > 32) {
      meterT = now;
      // palette() uses gl.readPixels in the gradient layer and GPU rendering
      // keeps the line waiting synchronously. Only Dynamic Lighting really
      // It is called when you want the background colors.
      /* If the source is `milkdrop` (#589) the palette is MilkDrop's current
         from the image: whichever light output is on — Dynamic Lighting, OpenRGB
         or Art-Net — for him. If there is no MilkDrop in the stack, it will be placed in the background.
         is falling, don't let the light go out. */
      /* The preset that the page is currently drawing is also stored for diagnosis (#585):
         Here you can read whether the screen shows the same preset or not. */
      const mdPreset = stack.milkdropPreset();
      window.SVMdLive = mdPreset;
      window.api.sendAudioMeter({
        level: audio.level,
        bass: audio.bass,
        mid: audio.mid,
        treble: audio.treble,
        time: now / 1000,
        ready: audio.ready,
        /* `monitor` variable of the MilkDrop preset. A new IPC channel
           instead of opening it gets this ~30 Hz message: value writer tool, square
           No accuracy is required per se, and additional channels mean additional maintenance. */
        mdMonitor: stack.milkdropMonitor(),
        /* MilkDrop preset drawn at that moment. Set automatic transition selection
           does not write; panel what's on the screen, preview and other screens
           He learns what to watch from here. */
        mdPreset,
      });
    }
  }

  // --------------------------------------------------------------------------
  // Apply configuration (audio capture is managed in MAIN PROCESS)
  // --------------------------------------------------------------------------
  function applyConfig(newCfg) {
    cfg = window.SV.deepMerge(window.SV.defaultConfig(), newCfg);

    if (!window.SVLayers || !window.SVLayers.stackOn(cfg)) {
      sprites.setItems(cfg.images && cfg.images.enabled ? cfg.images.items : []);
    }
    applyMedia();
    applyScene();
    applyLogo();
    document.body.style.cursor = (window.SV_FLOATING || !cfg.power.hideCursor) ? 'default' : 'none';
    /* The groundwork of the page must also be lifted; Even if the window is born transparent, the body is black
       The desktop behind him will not be visible as long as he paints. */
    document.documentElement.classList.toggle('sv-transparent',
      window.SVLayers.seeThrough(cfg));
    applyBackgroundKey(cfg);

    audio.applyConfig(cfg.audio);
    applyMaster();
    resize();
  }

  /* The main opacity is a black veil above the stage. Destroys 1 tulle.
     Black tulle on transparent background (OBS layer, desktop top window)
     would darken the desktop: there the page itself becomes transparent. */
  function applyMaster() {
    const veil = document.getElementById('masterVeil');
    if (!veil) return;
    const m = cfg && Number.isFinite(Number(cfg.master)) ? Number(cfg.master) : 1;
    const o = Math.max(0, Math.min(1, m));
    const see = !!(window.SVLayers && window.SVLayers.seeThrough(cfg));
    veil.style.opacity = see ? '0' : String(1 - o);
    document.body.style.opacity = see && o < 1 ? String(o) : '';
  }

  /* On a transparent background, the dark areas of the background effect become transparent.
     The filter is a single SVG color matrix (threshold: SVLayers.keyMatrix). CSS composite
     with CSS (visualizer.css, `.sv-bgkey`) to the background canvas in the path
     the same when drawing in the surface path (effect chain, scene transition)
     It is applied through a filter; The two paths give the same image. */
  let keyMatrixEl = null;
  function applyBackgroundKey(c) {
    const L = window.SVLayers;
    const on = L.seeThrough(c);
    if (on && !keyMatrixEl) {
      const NS = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(NS, 'svg');
      svg.setAttribute('width', '0');
      svg.setAttribute('height', '0');
      svg.setAttribute('aria-hidden', 'true');
      svg.style.position = 'absolute';
      const filter = document.createElementNS(NS, 'filter');
      filter.setAttribute('id', 'sv-bg-key');
      filter.setAttribute('color-interpolation-filters', 'sRGB');
      keyMatrixEl = document.createElementNS(NS, 'feColorMatrix');
      keyMatrixEl.setAttribute('type', 'matrix');
      filter.appendChild(keyMatrixEl);
      svg.appendChild(filter);
      document.body.appendChild(svg);
    }
    if (keyMatrixEl) keyMatrixEl.setAttribute('values', L.keyMatrix(c));
    document.documentElement.classList.toggle('sv-bgkey', on);
    stack.setKeyFilter(on ? 'url(#sv-bg-key)' : null);
  }

  // --------------------------------------------------------------------------
  // assistants
  // --------------------------------------------------------------------------
  function clamp(v, a, b) {
    return Math.max(a, Math.min(b, v));
  }
  function showError(msg) {
    errBox.textContent = msg;
    errBox.style.display = 'block';
    /* It is also written to the console: user reason for opening DevTools in the broadcast layer
       searching there. In v3.1.3 the bug was only in a hidden box. */
    console.error('[visualizer] ' + msg);
  }

  // --------------------------------------------------------------------------
  // start
  // --------------------------------------------------------------------------
  async function init() {
    if (!window.api) {
      showError('Could not start: window bridge is unavailable');
      return;
    }
    // Studio presets (user's own shaders) are kept in the main process.
    // The listener is set up BEFORE the list: if the recording arrives at that time, the broadcast will not be dropped
    // and don't let the output stay in the old shader until it's restarted.
    let presetsReady = false;
    const earlyDeltas = [];
    let presetGen = 0;
    let presetCatchBusy = false;
    const onPresetDelta = (d) => {
      const S = window.SVPresets;
      const ups = (d && Array.isArray(d.upsert)) ? d.upsert : [];
      const studio = ups.some((p) => p && p.kind !== 'milkdrop') ||
        (d && Array.isArray(d.remove) ? d.remove : []).some((id) => { const p = S.get(id); return !!p && p.kind !== 'milkdrop'; });
      let patched = false;
      if (typeof cfg !== 'undefined' && cfg && cfg.milkdrop) {
        for (let i = 0; i < ups.length; i++) {
          const p = ups[i];
          if (p && p.kind === 'milkdrop' && p.id === cfg.milkdrop.presetId && typeof p.source === 'string' && p.source !== cfg.milkdrop.source) {
            cfg.milkdrop = Object.assign({}, cfg.milkdrop, { source: p.source, name: p.name || cfg.milkdrop.name });
            patched = true;
            break;
          }
        }
      }
      S.applyDelta(d);
      if (studio) {
        stack.dispose();
        applyScene();
      } else if (patched && typeof applyConfig === 'function') {
        applyConfig(cfg);
      }
    };
    async function catchPresets() {
      if (!window.api.presetsSince || presetCatchBusy) return;
      presetCatchBusy = true;
      try {
        const page = await window.api.presetsSince(presetGen);
        if (!page) return;
        const nextGen = Number(page.gen) || 0;
        if (page.reset || page.bulk) {
          presetGen = nextGen;
          window.SVPresets.setUser(await window.api.getPresets());
          stack.dispose();
          applyScene();
          return;
        }
        presetGen = nextGen;
        const up = page.upsert || [];
        const rm = page.remove || [];
        if (!up.length && !rm.length) return;
        onPresetDelta({ upsert: up, remove: rm, gen: nextGen });
      } catch { /* If the main process is closed, the next round will try */ }
      finally { presetCatchBusy = false; }
    }
    if (window.api && window.api.onPresetsDelta) {
      window.api.onPresetsDelta((d) => {
        if (d && d.gen) presetGen = Math.max(presetGen, Number(d.gen) || 0);
        if (!presetsReady) { earlyDeltas.push(d); return; }
        onPresetDelta(d);
      });
    }
    let headGen = 0;
    try {
      if (window.api.presetsHead) {
        const head = await window.api.presetsHead();
        headGen = head && Number(head.gen) || 0;
      }
    } catch { headGen = 0; }
    try {
      window.SVPresets.setUser(await window.api.getPresets());
    } catch { /* If there is no preset, continue with the built-ins */ }
    presetsReady = true;
    let maxEarly = 0;
    for (let i = 0; i < earlyDeltas.length; i++) {
      const d = earlyDeltas[i];
      if (d && d.gen) maxEarly = Math.max(maxEarly, Number(d.gen) || 0);
      onPresetDelta(d);
    }
    try {
      if (window.api.presetsSince) {
        const page = await window.api.presetsSince(headGen);
        if (page) {
          presetGen = Math.max(maxEarly, Number(page.gen) || 0);
          if (page.reset || page.bulk) {
            try { window.SVPresets.setUser(await window.api.getPresets()); } catch { /* List unavailable. */ }
            stack.dispose();
            applyScene();
          } else if ((page.upsert && page.upsert.length) || (page.remove && page.remove.length)) {
            onPresetDelta({ upsert: page.upsert || [], remove: page.remove || [], gen: page.gen });
          }
        }
      }
    } catch { /* If there is no capture, just broadcast */ }
    presetGen = Math.max(presetGen, maxEarly);
    /* Backup polling; same spacing and visibility condition as in the panel. Main
       The process already shows the difference after the MCP request and the file watcher.
       is publishing. Preset each visualizer window every 400 ms
       It was re-reading the folder in the main process (#695). */
    window.addEventListener('focus', () => { catchPresets(); });
    window.api.onPresets((list) => {
      window.SVPresets.setUser(list);
      // If the selected preset has been edited, the engine's resource will be refreshed.
      stack.dispose();
      applyScene();
    });

    const saved = await window.api.requestConfig();
    if (saved) cfg = window.SV.deepMerge(window.SV.defaultConfig(), saved);
    /* The final raw configuration from the main process. While dragging a panel slider
       It only sends the changed top-level keys (config-patch); this is the patch
       is placed on top of the copy. The patch will not be applied until full configuration arrives. */
    let rawCfg = saved || null;

    applyConfig(cfg);

    // Get audio frames from main process
    window.api.onNativeAudio((frame) => audio.ingestFrame(frame));
    window.api.onConfig((c) => { rawCfg = c; applyConfig(c); });
    if (window.api.onConfigPatch) {
      window.api.onConfigPatch((p) => {
        if (!rawCfg || !p || typeof p !== 'object') return;
        rawCfg = Object.assign({}, rawCfg, p);
        applyConfig(rawCfg);
      });
    }
    if (window.api.onShowClock) window.api.onShowClock((a) => { showAnchor = a; });
    if (window.SVLyricsClock && window.SVLyricsClock.install) window.SVLyricsClock.install(window.api);
    /* LEADER'S MILKDROP CHOICE (#585). Main process if this page is not the leader
       sends the leader's selection here and the engine reads it instead of its own counter.
       shows — same preset, same seed on every screen. timestamp
       With the time of this page: when the message is interrupted, the monitoring drops in 1.5 seconds. */
    if (window.api.onMdFollow) {
      window.api.onMdFollow((p) => {
        window.SVMdFollow = p ? Object.assign({ at: performance.now() }, p) : null;
      });
    }
    /* MILKDROP SPRITES (#577): parent process start/delete commands
       sends it to the engine; The page puts it in the queue sequentially. the window itself
       keys (K + two digits...) send the command to the main process — web
       There is no call at the exit, the keys there do nothing. */
    if (window.SVMilkdropSprites) {
      window.SVMilkdropSprites.listen(window.api);
      if (window.api.milkdropSprite) spriteKeys();
    }
    /* Playing piece anchor. Not every frame arrives — source location only occasionally
       updates — calculates the value in between layers with SVNowPlaying.
       If the music is playing before the window opens, the first example is before this line
       He might be gone. Preload stores the last sample; There's also a mother here
       We want the current status of the process and if there is a live message in the meantime
       We don't crush it. */
    if (window.SVLateEvent) {
      await window.SVLateEvent.catchUp(window.SVNowLive, window.api);
    } else if (window.api.onNowPlaying) {
      window.api.onNowPlaying((st) => { window.SVNowLive.state = st; });
    }
    if (window.SVLyricsSync && window.SVLyricsSync.installLibrary) {
      window.SVLyricsSync.installLibrary(window.api);
    }
    window.addEventListener('resize', resize);

    raf = requestAnimationFrame(frame);
  }

  /* MilkDrop's sprite keys (shared/milkdrop-sprites.js `spriteKey`).
     A quick tip in the top right when the mode is open: ▶ initialization, ■ deletion, entered
     households. Resting during capture phase: floating ESC while in mode
     It should not close the window, it should exit the mode. */
  function spriteKeys() {
    const S = window.SVMilkdropSprites;
    let st = { mode: '', digits: '' };
    let hint = null;
    let hideAt = 0;
    const show = () => {
      if (!hint) {
        hint = document.createElement('div');
        hint.className = 'sv-md-keys';
        hint.style.cssText = 'position:fixed;top:12px;right:14px;z-index:100000;pointer-events:none;' +
          'font:600 15px system-ui,sans-serif;color:#fff;background:rgba(0,0,0,.55);padding:4px 10px;border-radius:6px;';
        (document.body || document.documentElement).appendChild(hint);
      }
      const label = st.mode ? 'Sprite ' + (st.digits + '__').slice(0, 2) : '';
      if (window.SVIcons) window.SVIcons.set(hint, st.mode ? (st.mode === 'kill' ? 'stop' : 'play') : '', label);
      else hint.textContent = label;
      hint.style.display = st.mode ? 'block' : 'none';
      hideAt = performance.now() + 4000;
    };
    // Kip shuts down if left without buttons for four seconds
    setInterval(() => {
      if (st.mode && performance.now() > hideAt) { st = { mode: '', digits: '' }; show(); }
    }, 500);
    window.addEventListener('keydown', (e) => {
      if (e.repeat) return;
      const r = S.spriteKey(st, { key: e.key, shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey });
      st = r.st;
      if (r.used) {
        e.preventDefault();
        e.stopImmediatePropagation();
        show();
      }
      if (r.cmd) Promise.resolve(window.api.milkdropSprite(r.cmd)).catch(() => {});
    }, true);
  }

  /* The only external access point to the layer stack — in the preview of the panel
     Same pattern as `SVPreview.stack()`. Self test (#572) WebGL context
     He deliberately lost the frames in the layer he found and the frames came back.
     measuring; There is no other way to access the drawing engine. */
  window.SVStage = { stack: () => stack };

  init().catch((e) => showError('Could not start: ' + (e && e.message ? e.message : e)));
})();
