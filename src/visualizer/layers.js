/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Layer composite engine.

   The scene is no longer a fixed stack (background → visualizer → logo), but
   is an ordered list of LAYERS. Each layer has its own source, blend mode,
   has transparency, transformation, and its own setting overrides — so it's the same
   Two "bars" layers of different colors on the scene or on top of a shader
   It may be a superimposed circle.

   There are two composite paths, both read the SAME layer list:

   • Live windows (visualizer, panel preview, OBS layer)
     draws the layer into its own <canvas> and does the blending with CSS mix-blend-mode
     Leaves it to the BROWSER'S GPU compositor. It's much easier than doing a hand drawImage.
     cheaper; Transformation and transparency also come for free.

   • Same as offline exporter because it has to write on a single canvas
     manually combines layers with globalCompositeOperation. Canvas 2D
     Since the blend names are exactly the same as CSS, the two ways will display the same image.
     produces.

   Backward compatibility: if cfg.layers is empty, the list consists of old areas (background /
   media / images / visualizer / logo) are SYNTHESIS. v2.0 settings, scenes
   and preset packages give the same frame without any changes. */
(function () {
  // Common set of CSS mix-blend-mode and canvas globalCompositeOperation
  const BLEND_MODES = [
    'normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten',
    'color-dodge', 'color-burn', 'hard-light', 'soft-light',
    'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity',
  ];
  // 'add' is not in CSS; 'lighter' in canvas. Closest to 'screen' on live road
  // is paired with its visual counterpart (both illuminate).
  const CSS_BLEND = (b) => (b === 'add' ? 'screen' : BLEND_MODES.indexOf(b) >= 0 ? b : 'normal');
  const CANVAS_BLEND = (b) => (b === 'add' ? 'lighter' : BLEND_MODES.indexOf(b) >= 0 ? b : 'source-over');

  const KINDS = ['background', 'visualizer', 'media', 'sprites', 'logo', 'nowplaying'];

  /* A surface whose context is lost is most commonly reconstructed within this interval (#594). */
  const REVIVE_MS = 2000;

  let layerIdSeq = 0;
  function newLayerId() {
    // Layers added at the same milliseconds should not overlap (see presets.js newId)
    layerIdSeq = (layerIdSeq + 1) % 0x7fffffff;
    return 'ly_' + Date.now().toString(36) + '_' + layerIdSeq.toString(36) + Math.floor(Math.random() * 0xffff).toString(36);
  }

  const LAYER_DEFAULTS = {
    id: null,
    name: '',
    enabled: true,
    kind: 'visualizer',
    type: 'bars', // background/visualizer mode name
    presetId: null, // Studio preset when type === 'custom'
    blend: 'normal',
    opacity: 1,
    transform: { scale: 1, rotate: 0, x: 0, y: 0, flipX: false, flipY: false },
    // Audio-dependent modulation: drives the transparency/scale of the selected band layer
    audio: { band: 'bass', opacity: 0, scale: 0, rotate: 0 },
    // Layer-specific setting overrides (overlays global configuration)
    settings: {},

    /* Solo / mute / lock.

       All three solve different problems and all three provide the expected results in a composer.
       behaviors: solo leaves a layer alone (without deleting others),
       hides the silent layer without losing its settings, while the lock
       prevents editing. */
    solo: false,
    muted: false,
    locked: false,

    // Layer group name. Layers in the same group are managed with a single fader.
    group: '',

    /* Mask. Determines which area of ​​the layer is visible.
         type: 'none' | 'rect' | 'ellipse' | 'linear' | 'radial' | 'layer'
         invert: inverts the mask
         feather: edge softness (0..1)
         from: ID of the layer to be used as mask when type === 'layer' */
    mask: { type: 'none', x: 0.5, y: 0.5, w: 0.6, h: 0.6, angle: 0, feather: 0.1, invert: false, from: '' },

    // Special effects chain to layer (separate from compound chain)
    postfx: [],
  };

  function normalizeLayer(l) {
    const out = Object.assign({}, LAYER_DEFAULTS, l || {});
    out.transform = Object.assign({}, LAYER_DEFAULTS.transform, (l && l.transform) || {});
    out.audio = Object.assign({}, LAYER_DEFAULTS.audio, (l && l.audio) || {});
    out.mask = Object.assign({}, LAYER_DEFAULTS.mask, (l && l.mask) || {});
    out.postfx = Array.isArray(l && l.postfx) ? l.postfx : [];
    out.settings = (l && l.settings) || {};
    if (KINDS.indexOf(out.kind) < 0) out.kind = 'visualizer';
    if (out.kind === 'nowplaying') out.type = 'nowplaying';
    if (!out.id) out.id = newLayerId();
    return out;
  }

  /* Text layer factory.

     Text is not a kind, it is a subtype of the visualizer type. Add layers
     text/lyric/as sequence only produces kind buttons
     Artist name could not be added outside the template. Panel this helper
     uses; Same resource contract as textLayer() in templates
     produces (settings.text.enabled + source/field). */
  function makeTextLayer(spec) {
    const s = spec || {};
    const source = s.source || 'static';
    const align = s.align || (source === 'now' ? 'left' : 'center');
    const text = {
      enabled: true,
      source,
      content: s.content != null ? s.content : (source === 'static' ? 'CAYADEV' : ''),
      size: s.size == null ? (source === 'static' ? 0.09 : source === 'lyrics' ? 0.07 : 0.06) : s.size,
      align,
      x: s.x == null ? (align === 'left' ? 0.2 : 0.5) : s.x,
      y: s.y == null ? (source === 'static' ? 0.5 : source === 'lyrics' ? 0.82 : 0.78) : s.y,
      weight: s.weight == null ? (source === 'now' ? 800 : 700) : s.weight,
      animation: s.animation || 'fade',
      audioScale: s.audioScale == null ? (source === 'now' ? 0 : 0.12) : s.audioScale,
    };
    if (source === 'now') {
      text.field = s.field || 'both';
      text.nowSource = s.nowSource || 'system';
      text.nowPlaying = { title: '', artist: '' };
      text.showArtwork = s.showArtwork !== false;
      /* Placeholder (e.g. "ARTIST NAME") does not count as manually entered track information:
         It remains empty so that the output draws it in the interface language (modes/text.js). */
      if (s.placeholder) text.placeholder = true;
      else if (text.field === 'title') text.nowPlaying.title = text.content;
      else if (text.field === 'artist') text.nowPlaying.artist = text.content;
    }
    if (source === 'lyrics') {
      text.lyricsSource = '';
      text.lyricsName = '';
      text.karaoke = true;
      text.lyricsFollow = false;
      text.lyricsMatch = 'exact';
    }
    return normalizeLayer({
      name: s.name || 'Text',
      kind: 'visualizer',
      type: 'text',
      settings: { text },
    });
  }

  /* Now Playing layer factory — first-class kind (alongside media/logo).
     Reuses SVModes.nowplaying cover/title rendering + settings.nowplaying. */
  function makeNowPlayingLayer(spec) {
    const s = spec || {};
    const np = Object.assign({
      enabled: true,
      source: s.source || 'system',
      coverOverlay: s.coverOverlay != null ? !!s.coverOverlay : false,
    }, s.nowplaying || {});
    return normalizeLayer({
      name: s.name || 'Now Playing',
      kind: 'nowplaying',
      type: 'nowplaying',
      settings: { nowplaying: np },
    });
  }

  /* Generates layer list from old (layerless) configuration.
     The sequence is exactly the same as the z-index stack in v2.0:
       background → (media background) → sprite background → visualizer →
       sprite front → (media front) → logo */
  function synthesize(cfg) {
    const out = [];
    const bgType = cfg.background && cfg.background.type;
    if (bgType && bgType !== 'transparent') {
      out.push(normalizeLayer({
        id: 'ly_bg', name: 'Background', kind: 'background',
        type: bgType, presetId: cfg.custom && cfg.custom.backgroundId,
        settings: { background: JSON.parse(JSON.stringify(cfg.background || {})) },
      }));
    }
    const media = cfg.media || {};
    if (media.enabled && media.layer !== 'front') {
      out.push(normalizeLayer({
        id: 'ly_media', name: 'Media', kind: 'media', blend: media.blend || 'normal',
        settings: { media: JSON.parse(JSON.stringify(media)) },
      }));
    }
    if (cfg.images && cfg.images.enabled) {
      out.push(normalizeLayer({
        id: 'ly_spr_back', name: 'Visual Objects (back)', kind: 'sprites', type: 'back',
        settings: { images: JSON.parse(JSON.stringify(cfg.images)) },
      }));
    }
    const visType = cfg.visualizer && cfg.visualizer.type;
    if (visType && visType !== 'none') {
      out.push(normalizeLayer({
        id: 'ly_vis', name: 'Visualizer', kind: 'visualizer',
        type: visType, presetId: cfg.custom && cfg.custom.visualizerId,
        settings: { visualizer: JSON.parse(JSON.stringify(cfg.visualizer || {})) },
      }));
    }
    if (cfg.images && cfg.images.enabled) {
      out.push(normalizeLayer({
        id: 'ly_spr_front', name: 'Visual Objects (front)', kind: 'sprites', type: 'front',
        settings: { images: JSON.parse(JSON.stringify(cfg.images)) },
      }));
    }
    if (media.enabled && media.layer === 'front') {
      out.push(normalizeLayer({
        id: 'ly_media', name: 'Media', kind: 'media', blend: media.blend || 'normal',
        settings: { media: JSON.parse(JSON.stringify(media)) },
      }));
    }
    if (cfg.text && cfg.text.enabled && visType !== 'text') {
      out.push(normalizeLayer({
        id: 'ly_text', name: 'Text', kind: 'visualizer', type: 'text',
        settings: { text: JSON.parse(JSON.stringify(cfg.text || {})) },
      }));
    }
    if (cfg.logo && cfg.logo.enabled && (cfg.logo.src || cfg.logo.libraryId || (cfg.logo.source || 'auto') !== 'manual')) {
      out.push(normalizeLayer({
        id: 'ly_logo', name: 'Logo', kind: 'logo',
        settings: { logo: JSON.parse(JSON.stringify(cfg.logo || {})) },
      }));
    }
    return out;
  }

  /* Is the layer stack open?

     When off, the layer list STOPS but is not used: the scene remains Background and
     It is synthesized from visualizer cards. So closing the layers
     It doesn't mean deleting them, when you open them back, the same order comes back.

     Old behavior if there is no flag: if there is a full list, it is considered open. This is
     It allows pre-v3.0.0 settings files to be opened without disturbing the scene. */
  /* Pool key. Same file or same camera share single stream;
     different deviceId means two getUserMedia. */
  function mediaSourceKey(m) {
    if (!m) return 'cam|';
    if (m.source === 'file') return 'file|' + (m.loop === false ? '0|' : '1|') + (m.file || '');
    return 'cam|' + (m.deviceId || '');
  }

  function stackOn(cfg) {
    const s = cfg && cfg.layerStack;
    if (s && typeof s.enabled === 'boolean') return s.enabled;
    return !!(cfg && Array.isArray(cfg.layers) && cfg.layers.length);
  }

  /* TRANSPARENT MODE — “transparent background”.

     There are two separate transparencies, and they both want the same thing: layers
     Do not paint anything behind it.
       - `background.type === 'transparent'`: transparent templates; background
         The layer is never installed.
       - `background.transparent`: "Transparent Background"; The window is born transparent.
         Broadcast layer (OBS) and Spout/Syphon use the SAME flag.
       - `settings.background.transparent` of a background layer in the layer stack
         The flag is also sufficient: since the root card is hidden while the stack is open, the setting
         It opens from the layer.
     Remains black while dimming — turning off a transparent dimming screen
     It would show the desktop instead. */
  /* A zero size canvas has nothing to add to the composition, whereas `drawImage`
     He rejects it with exception. The discarded layer canvas decreases to zero (#621) and
     While the window is not yet sized, the created canvas is also zero; both
     should not interrupt the frame. Measured in practice: all modes in order
     occasionally, in transit, in a drawing scan. */
  function drawable(c) {
    return !!(c && c.width > 0 && c.height > 0);
  }

  function seeThrough(cfg) {
    const bg = cfg && cfg.background;
    if (!bg) return false;
    if (bg.type === 'transparent') return true;
    if (cfg.isBlackout === true) return false;
    if (bg.transparent) return true;
    if (stackOn(cfg) && Array.isArray(cfg.layers)) {
      for (let i = 0; i < cfg.layers.length; i++) {
        const l = cfg.layers[i];
        if (l && l.kind === 'background' && l.enabled !== false && !l.muted
            && l.settings && l.settings.background && l.settings.background.transparent) {
          return true;
        }
      }
    }
    return false;
  }

  /* Make the dark areas of this background layer transparent?
     With the stack open, the layer's own flag is set to the root in the classic path. */
  function layerWantsKey(layer, cfg) {
    if (!layer || layer.kind !== 'background') return false;
    if (cfg && cfg.isBlackout === true) return false;
    const s = layer.settings && layer.settings.background;
    if (s && typeof s.transparent === 'boolean') return !!s.transparent;
    return !!(cfg && cfg.background && cfg.background.transparent);
  }

  /* The background of the page (body).

     It should not be painted in transparent mode. Painting on desktop: `.sv-transparent body`
     rule, but the visualizer was writing color INLINE to the body (plain
     color or black) and inline style breaks every rule. If the window is transparent
     even the back was not visible in any version, and every setting change
     was rewriting. */
  function pageBackground(cfg) {
    if (seeThrough(cfg)) return 'transparent';
    const bg = (cfg && cfg.background) || {};
    return bg.type === 'solid' ? (bg.solidColor || '#000') : '#000';
  }

  /* THE DARK AREAS OF THE BACKGROUND EFFECT ARE TRANSPARENT.

     A background effect (liquid metal, nebula...) when transparent background is on
     It was painting every pixel of the window, the desktop was not visible at all. anymore
     Dark parts of the effect become transparent:
         visibility = brightness / threshold (clipped to 0..1)
     The top of the threshold is fully visible, the black is completely transparent; pure black even at threshold 0
     remains transparent (lower limit 1/255).

     Brightness is the AVERAGE of three channels: the filter is an SVG color matrix and linear
     must be (largest channel cannot be received); Rec.709 weights are
     would make saturated blue almost invisible (0.07). */
  const KEY_DEFAULT = 0.2;
  const KEY_MIN = 1 / 255;
  function keyThreshold(cfg) {
    const v = Number(cfg && cfg.background && cfg.background.transparentKey);
    return Math.max(KEY_MIN, Math.min(1, isFinite(v) ? v : KEY_DEFAULT));
  }

  // feColorMatrix values: color ditto, alpha = (r + g + b) / (3 * threshold)
  function keyMatrix(cfg) {
    const w = +(1 / (3 * keyThreshold(cfg))).toFixed(6);
    return '1 0 0 0 0 0 1 0 0 0 0 0 1 0 0 ' + w + ' ' + w + ' ' + w + ' 0 0';
  }

  /* Manages the layer stack switch and dependent classic root domains.
     When layers are turned on (enabled = true):
       1. If there is no layer list yet, it is synthesized from the existing classic settings.
       2. If classic fields (visualizer, logo, images, media, text) are active
          is backed up and disabled (passive). So in the background
          There is no conflict and unnecessary rendering/resource consumption.
     When layers are turned off (enabled = false):
       Classic domains are restored to their previous active state. */
  function snapshotClassic(cfg) {
    const curVis = cfg.visualizer && cfg.visualizer.type;
    return {
      /* A selection in 'none': one without a visualizer (background only)
         The scene would return with 'bars' as the stack opened and closed. */
      visualizerType: curVis || 'none',
      logoEnabled: !!(cfg.logo && cfg.logo.enabled),
      imagesEnabled: !!(cfg.images && cfg.images.enabled),
      mediaEnabled: !!(cfg.media && cfg.media.enabled),
      textEnabled: !!(cfg.text && cfg.text.enabled),
    };
  }

  function restoreClassic(cfg, b) {
    if (!b) return;
    if (cfg.visualizer && b.visualizerType) cfg.visualizer.type = b.visualizerType;
    if (cfg.logo && b.logoEnabled !== undefined) cfg.logo.enabled = !!b.logoEnabled;
    if (cfg.images && b.imagesEnabled !== undefined) cfg.images.enabled = !!b.imagesEnabled;
    if (cfg.media && b.mediaEnabled !== undefined) cfg.media.enabled = !!b.mediaEnabled;
    if (cfg.text && b.textEnabled !== undefined) cfg.text.enabled = !!b.textEnabled;
  }

  function clearClassicOverlays(cfg) {
    if (cfg.visualizer) cfg.visualizer.type = 'none';
    if (cfg.logo) cfg.logo.enabled = false;
    if (cfg.images) cfg.images.enabled = false;
    if (cfg.media) cfg.media.enabled = false;
    if (cfg.text) cfg.text.enabled = false;
  }

  function setStackEnabled(cfg, enabled) {
    if (!cfg) return;
    cfg.layerStack = cfg.layerStack || {};
    const on = !!enabled;
    if (on) {
      /* If already open, classic fields are cleared ('none'); again
         backing up would delete the actual classic scene. The empty list is synthesized again:
         The "Switch to Layers" button appears in this exact state (open, list empty). */
      const already = cfg.layerStack.enabled === true;
      if (!Array.isArray(cfg.layers) || !cfg.layers.length) {
        cfg.layers = synthesize(cfg);
      }
      if (already) return;
      /* Fresh snapshot every time the stack is turned on — do not ratchet
         previous backup flags to true. Overlay modes added as layers while
         the stack is on must not leak into classic roots on the way back. */
      cfg.layerStack.classicBackup = snapshotClassic(cfg);
      clearClassicOverlays(cfg);
      cfg.layerStack.enabled = true;
    } else {
      cfg.layerStack.enabled = false;
      const b = cfg.layerStack.classicBackup;
      if (b) {
        restoreClassic(cfg, b);
      } else {
        /* No snapshot (legacy / template): keep the scene lit via the
           visualizer type from the layer list, but do NOT promote logo /
           text / images / media layers into classic toggles — those stay
           at whatever the classic roots already are (usually off). */
        const list = Array.isArray(cfg.layers) ? cfg.layers : [];
        const vis = list.find((l) => l && l.kind === 'visualizer'
          && l.type !== 'text' && l.type !== 'nowplaying');
        /* kind nowplaying is a dedicated overlay, not a classic visualizer type. */
        if (cfg.visualizer && cfg.visualizer.type === 'none') {
          cfg.visualizer.type = vis ? vis.type : 'bars';
        }
      }
    }
  }

  /* Live visualizer.
     When the stack is open resolve() only looks at cfg.layers. Studio and MCP
     When you type cfg.visualizer.type, the list, output and preview are on the old layer.
     was staying; The correction can be made by closing and reopening the panel or restarting the application.
     It came when I started it. Same change to the first visualizer layer
     is also typed and the layer opens immediately. When the stack is closed and the list is empty
     The classical field is enough; synthesis draws it. */
  const OVERLAY_VIS = { text: 1, nowplaying: 1 };
  function liveVisualizerLayers(cfg) {
    const list = cfg && Array.isArray(cfg.layers) ? cfg.layers : [];
    return list.filter((l) => l && l.kind === 'visualizer' && !OVERLAY_VIS[l.type]);
  }
  function adoptVisualizer(cfg, spec) {
    if (!cfg) return null;
    const s = spec || {};
    const type = s.type ? String(s.type) : ((cfg.visualizer && cfg.visualizer.type) || 'bars');
    const hasPreset = Object.prototype.hasOwnProperty.call(s, 'presetId');
    const presetId = hasPreset ? s.presetId : (cfg.custom && cfg.custom.visualizerId) || null;
    cfg.visualizer = Object.assign({}, cfg.visualizer, { type: type });
    if (type === 'custom') {
      cfg.custom = Object.assign({}, cfg.custom);
      if (presetId) cfg.custom.visualizerId = presetId;
    }
    const hadLayers = Array.isArray(cfg.layers) && cfg.layers.length > 0;
    if (!stackOn(cfg) && !hadLayers) return null;
    if (!stackOn(cfg)) setStackEnabled(cfg, true);
    if (!Array.isArray(cfg.layers)) cfg.layers = [];
    let layer = liveVisualizerLayers(cfg)[0];
    if (!layer) {
      layer = normalizeLayer({
        name: 'Visualizer',
        kind: 'visualizer',
        type: type,
        presetId: type === 'custom' ? (presetId || null) : null,
        enabled: true,
        settings: s.visualizer ? { visualizer: JSON.parse(JSON.stringify(s.visualizer)) } : {},
      });
      cfg.layers.push(layer);
      return layer;
    }
    layer.type = type;
    if (type === 'custom') layer.presetId = presetId || layer.presetId || null;
    else if (hasPreset) layer.presetId = presetId;
    layer.enabled = true;
    layer.muted = false;
    if (s.visualizer) {
      layer.settings = layer.settings || {};
      const prev = layer.settings.visualizer || {};
      layer.settings.visualizer = Object.assign({}, prev, JSON.parse(JSON.stringify(s.visualizer)), { type: type });
    } else if (layer.settings && layer.settings.visualizer) {
      layer.settings.visualizer.type = type;
    }
    return layer;
  }
  /* Showing the layer is not writing the flag. resolve() with stack closed
     does not use the list; The key is turned on, the silence is lifted, the layer is drawn. */
  function revealLayer(cfg, layer) {
    if (!cfg || !layer) return;
    if (!stackOn(cfg)) setStackEnabled(cfg, true);
    layer.enabled = true;
    layer.muted = false;
  }

  /* ON THE GENERAL CONTROLS STACK.

     When the stack is open, the layers' own settings draw the screen and the stack is first displayed.
     When opened, the synthesized layers carry an EXACT copy of the classic section.
     MIDI/OSC slider, phone control, modulation and timeline
     was written to the general path like `visualizer.barCount`: the value is
     remained under it, nothing changed on the screen. In isolated copy
     measured: in classic mode the number of bars became 160→30, 160 left in the stack; mode
     and the background buttons didn't change anything in the stack either.

     Rule: a generic path goes to the first live layer of that type (Studio and
     MCP's choice of visualizer was already like this with adoptVisualizer).
     If the layer does not have its own value in that field, the global value is already in layerConfig.
     flowing; The road remains as it is. Type (`type`) is not here,
     Varies with adoptVisualizer / adoptBackground. */
  const SECTION_KIND = { visualizer: 'visualizer', background: 'background', logo: 'logo', media: 'media' };
  // The first layer that appears first (open, unmuted); Or is it the first of its kind?
  function firstLayerIndex(cfg, section) {
    const kind = SECTION_KIND[section];
    const list = cfg && Array.isArray(cfg.layers) ? cfg.layers : [];
    let first = -1;
    for (let i = 0; i < list.length; i++) {
      const l = list[i];
      if (!l || l.kind !== kind) continue;
      if (kind === 'visualizer' && OVERLAY_VIS[l.type]) continue;
      if (l.enabled !== false && !l.muted) return i;
      if (first < 0) first = i;
    }
    return first;
  }
  function pathValue(obj, keys) {
    let cur = obj;
    for (const k of keys) {
      if (cur == null || typeof cur !== 'object') return undefined;
      cur = cur[k];
    }
    return cur;
  }
  /* The on-screen equivalent of the general path: when the stack is closed or when the layer is
     when he does not have that value, otherwise
     `layers.<i>.settings.<section>.<subpath>`. */
  function effectivePath(cfg, path) {
    if (typeof path !== 'string' || !stackOn(cfg)) return path;
    const keys = path.split('.');
    const section = keys[0];
    if (!SECTION_KIND[section] || keys.length < 2 || keys[1] === 'type') return path;
    const i = firstLayerIndex(cfg, section);
    if (i < 0) return path;
    const own = cfg.layers[i].settings && cfg.layers[i].settings[section];
    if (!own || pathValue(own, keys.slice(1)) === undefined) return path;
    return 'layers.' + i + '.settings.' + path;
  }
  /* It also writes the value written to the general area to the layer on the screen (in place). General
     The writer who calls the field; here is a copy of the lone layer. */
  /* Only unattended automation calls (Automatic VJ palette, dynamic
     theme). It does not write to the locked layer: the user has pinned it. operator's
     own controls (fader, next visualizer) do not pass through this path. */
  function setEffective(cfg, path, value) {
    const eff = effectivePath(cfg, path);
    if (eff === path) return false;
    const keys = eff.split('.');
    const layer = keys[0] === 'layers' ? cfg.layers[Number(keys[1])] : null;
    if (layer && layer.locked) return false;
    let cur = cfg;
    for (let i = 0; i < keys.length - 1; i++) cur = cur[keys[i]];
    cur[keys[keys.length - 1]] = value;
    return true;
  }

  /* The type that appears on the screen. Knowing the classic `visualizer.type` with the stack open
     'none'; If an action that moves to the next mode reads it, it goes to the top of the list.
     was jumping. */
  function currentType(cfg, section) {
    if (stackOn(cfg)) {
      const i = firstLayerIndex(cfg, section);
      return i >= 0 ? cfg.layers[i].type : null;
    }
    return (cfg && cfg[section] && cfg[section].type) || null;
  }
  /* Background counterpart of adoptVisualizer. With one difference: when the stack is closed
     Only the classical field is written, the stack is not opened. */
  function adoptBackground(cfg, spec) {
    if (!cfg) return null;
    const s = spec || {};
    const type = s.type ? String(s.type) : ((cfg.background && cfg.background.type) || 'gradient');
    const hasPreset = Object.prototype.hasOwnProperty.call(s, 'presetId');
    const presetId = hasPreset ? s.presetId : (cfg.custom && cfg.custom.backgroundId) || null;
    cfg.background = Object.assign({}, cfg.background, { type: type });
    if (type === 'custom') {
      cfg.custom = Object.assign({}, cfg.custom);
      if (presetId) cfg.custom.backgroundId = presetId;
    }
    if (!stackOn(cfg)) return null;
    if (!Array.isArray(cfg.layers)) cfg.layers = [];
    const i = firstLayerIndex(cfg, 'background');
    let layer = i >= 0 ? cfg.layers[i] : null;
    if (!layer) {
      layer = normalizeLayer({
        name: 'Background',
        kind: 'background',
        type: type,
        presetId: type === 'custom' ? (presetId || null) : null,
        enabled: true,
        settings: s.background ? { background: JSON.parse(JSON.stringify(s.background)) } : {},
      });
      cfg.layers.unshift(layer); // arkaplan en altta
      return layer;
    }
    layer.type = type;
    if (type === 'custom') layer.presetId = presetId || layer.presetId || null;
    else if (hasPreset) layer.presetId = presetId;
    layer.enabled = true;
    layer.muted = false;
    if (s.background) {
      layer.settings = layer.settings || {};
      const prev = layer.settings.background || {};
      layer.settings.background = Object.assign({}, prev, JSON.parse(JSON.stringify(s.background)), { type: type });
    } else if (layer.settings && layer.settings.background) {
      layer.settings.background.type = type;
    }
    return layer;
  }
  function syncStackState(cfg) {
    if (!cfg || !cfg.layerStack || !cfg.layerStack.enabled) return;
    const curVis = cfg.visualizer && cfg.visualizer.type;
    const curLogo = !!(cfg.logo && cfg.logo.enabled);
    const curImgs = !!(cfg.images && cfg.images.enabled);
    const curMedia = !!(cfg.media && cfg.media.enabled);
    const curText = !!(cfg.text && cfg.text.enabled);

    const hasActive = (curVis && curVis !== 'none') || curLogo || curImgs || curMedia || curText;
    if (!hasActive) return;
    /* Classic roots briefly became active while the stack is on (template
       apply, import). Refresh the snapshot from those roots, then clear
       them again so the stack remains the only driver. */
    cfg.layerStack.classicBackup = snapshotClassic(cfg);
    clearClassicOverlays(cfg);
  }

  // Active layer list: o if user defined, otherwise synthesis
  function resolve(cfg) {
    const list = stackOn(cfg) && cfg && Array.isArray(cfg.layers) ? cfg.layers : [];
    const used = list.length ? list.map(normalizeLayer) : synthesize(cfg);
    /* If there is a solo, only the solo layers are drawn. Solo by a composer,
       It's a reversible way of saying "turn off others"; layers one by one
       It's there so you don't have to turn it off and on again later. */
    const soloed = used.filter((l) => l.solo);
    const visible = soloed.length ? soloed : used;
    return visible.filter((l) => l.enabled !== false && !l.muted);
  }

  /* Group multiplier: the layer opacity is multiplied by the fader of the group it belongs to.
     Groups are stored by name in the configuration under cfg.layerGroups. */
  function groupGain(cfg, layer) {
    if (!layer || !layer.group) return 1;
    let gain = 1;
    const groups = (cfg && cfg.layerGroups) || {};
    const g = groups[layer.group];
    if (g) {
      if (g.muted) return 0;
      gain = g.opacity == null ? 1 : Math.max(0, Math.min(1, g.opacity));
    }
    /* A/B crossover.

       Groups named "A" and "B" are special: the fader between them is classic VJ
       is the crossover. Equal power curve used — in linear mixing
       In the middle, the overall brightness drops and the image fades out in the middle of the transition.
       visible; The root-cosine pair prevents this. */
    const x = cfg && cfg.crossfade;
    if (x && x.enabled !== false && (layer.group === 'A' || layer.group === 'B')) {
      const v = Math.max(0, Math.min(1, x.value == null ? 0.5 : x.value));
      gain *= layer.group === 'A' ? Math.cos(v * Math.PI / 2) : Math.sin(v * Math.PI / 2);
    }
    return gain;
  }

  /* The configuration the layer sees: the layer's own configuration on top of global settings
     overrides abound. So the two "bars" layers are different colors and bars.
     It can stand on the same stage with its number.

     CALLED FOR EVERY FRAME, EVERY LAYER (#621). here used to be
     There was `deepMerge(cfg, over)` and it did every part of the layer that it didn't touch.
     It was copying via JSON: saved scenes, the MilkDrop library's
     score/tag recordings, Studio presets. Measured: An actual 842 KB
     This is 87% of the CPU time of the visualizer window in the settings file
     It was a copy and the window was drawing 33 fps on a 74 Hz screen. As I record the scene,
     As the library grew, each frame became more expensive — "it gets worse over time."
     source of complaint. The classical (layerless) way also paid off: synthesized
     There is setting of background and visualizer layers.

     Now the sections crushed by the lone layer are combined; the rest
     Shared with `cfg` itself. The values are the same (see Fig.
     tests/layers-config-cost.test.js); The layer without settings is already part of `cfg`.
     he was seeing himself. */
  function overlay(cfg, over) {
    const out = Object.assign({}, cfg);
    for (const k of Object.keys(over)) {
      out[k] = window.SV.deepMerge(cfg ? cfg[k] : undefined, over[k]);
    }
    return out;
  }

  /* Defaults are read only as a backup for the missing partition; every
     There is no need to copy the entire default configuration in the call. */
  let DEF_CACHE = null;
  function defaultsOnce() {
    if (!DEF_CACHE && window.SV && window.SV.defaultConfig) DEF_CACHE = window.SV.defaultConfig();
    return DEF_CACHE;
  }

  function layerConfig(cfg, layer) {
    const over = layer.settings;
    const hasOverrides = over && Object.keys(over).length;
    const base = hasOverrides ? overlay(cfg, over) : cfg;
    const def = defaultsOnce();

    if (layer.kind === 'background') {
      const defBg = def ? def.background : {};
      const baseBg = (cfg && cfg.background) || defBg;
      const bgSettings = (layer.settings && layer.settings.background) || {};
      const mergedBg = window.SV.deepMerge(baseBg, bgSettings);
      /* The live theme palette below crushes the old gradient of the layer while the mode is the theme.
         If the color's mode and solid color are on the layer itself, it stays there; scene
         The value is inherited only if the layer has not selected it. */
      if (cfg && cfg.background) {
        if (bgSettings.colorMode == null && cfg.background.colorMode != null) mergedBg.colorMode = cfg.background.colorMode;
        if (bgSettings.solidColor == null && cfg.background.solidColor != null) mergedBg.solidColor = cfg.background.solidColor;
      }
      if (mergedBg.gradient) {
        const mode = mergedBg.colorMode || 'theme';
        if (mode === 'theme') {
          const live = (cfg && cfg.background && cfg.background.gradient && cfg.background.gradient.colors)
            || (baseBg.gradient && baseBg.gradient.colors);
          if (live && live.length) mergedBg.gradient.colors = live.slice();
        } else if (window.SV && typeof window.SV.resolveBackgroundColors === 'function') {
          mergedBg.gradient.colors = window.SV.resolveBackgroundColors({ background: mergedBg });
        } else {
          const paletteColors = (cfg && cfg.background && cfg.background.gradient && cfg.background.gradient.colors)
            || (baseBg.gradient && baseBg.gradient.colors);
          mergedBg.gradient.colors = (bgSettings.gradient && bgSettings.gradient.colors) || paletteColors;
        }
      }
      mergedBg.type = layer.type || (cfg && cfg.background && cfg.background.type) || 'solid';
      return Object.assign({}, base, {
        background: mergedBg,
        custom: Object.assign({}, base.custom, { backgroundId: layer.presetId || (base.custom && base.custom.backgroundId) }),
      });
    }

    if (layer.kind === 'nowplaying') {
      const npSettings = (layer.settings && layer.settings.nowplaying) || {};
      const defNp = (cfg && cfg.nowplaying) || (def ? def.nowplaying : {});
      const baseVis = (cfg && cfg.visualizer) || (def ? def.visualizer : {}) || {};
      const visSettings = (layer.settings && layer.settings.visualizer) || {};
      const vis = Object.assign({}, baseVis, { type: 'nowplaying' });
      if (visSettings.glow != null) vis.glow = visSettings.glow;
      if (visSettings.colorMode != null) vis.colorMode = visSettings.colorMode;
      else if (npSettings.colorMode != null) vis.colorMode = npSettings.colorMode;
      if (visSettings.rainbow != null) vis.rainbow = visSettings.rainbow;
      else if (npSettings.colorMode != null) vis.rainbow = npSettings.colorMode === 'rainbow';
      return Object.assign({}, base, {
        visualizer: vis,
        nowplaying: Object.assign({}, defNp, base.nowplaying, npSettings, { enabled: layer.enabled !== false, _layerId: stackOn(cfg) ? layer.id : null }),
      });
    }

    if (layer.kind === 'visualizer') {
      const defVis = def ? def.visualizer : {};
      const baseVis = (cfg && cfg.visualizer) || defVis;
      const visSettings = (layer.settings && layer.settings.visualizer) || {};
      const mergedVis = window.SV.deepMerge(baseVis, visSettings);
      mergedVis.type = layer.type || (cfg && cfg.visualizer && cfg.visualizer.type) || 'bars';
      const res = Object.assign({}, base, {
        visualizer: mergedVis,
        custom: Object.assign({}, base.custom, { visualizerId: layer.presetId || (base.custom && base.custom.visualizerId) }),
      });
      if (layer.type === 'text') {
        const textSettings = (layer.settings && layer.settings.text) || {};
        const defText = (cfg && cfg.text) || (def ? def.text : {});
        res.text = Object.assign({}, defText, base.text, textSettings, { enabled: layer.enabled !== false });
        if (textSettings.colorMode) {
          mergedVis.colorMode = textSettings.colorMode;
          mergedVis.rainbow = textSettings.colorMode === 'rainbow';
        }
      }
      if (layer.type === 'nowplaying') {
        const npSettings = (layer.settings && layer.settings.nowplaying) || {};
        const defNp = (cfg && cfg.nowplaying) || (def ? def.nowplaying : {});
        res.nowplaying = Object.assign({}, defNp, base.nowplaying, npSettings, { enabled: layer.enabled !== false, _layerId: stackOn(cfg) ? layer.id : null });
        if (visSettings.colorMode == null && npSettings.colorMode) {
          mergedVis.colorMode = npSettings.colorMode;
          mergedVis.rainbow = npSettings.colorMode === 'rainbow';
        }
      }
      return res;
    }

    if (layer.kind === 'media') {
      const defMedia = (cfg && cfg.media) || (def ? def.media : {});
      const mediaSettings = (layer.settings && layer.settings.media) || {};
      return Object.assign({}, base, {
        media: Object.assign({}, defMedia, base.media, mediaSettings, { enabled: layer.enabled !== false }),
      });
    }

    return base;
  }

  /* Stage signature.

     Switching occurs not every time the configuration changes, but when the SCENE changes
     must be triggered. Start a transition while the user drags a slider
     It would render the panel unusable. The signature only identifies the scene.
     It is generated from the fields that determine: mode and background type, Studio preset
     IDs, structure of the layer list, palette and 3D formula. sliders
     does not change the signature. */
  function sceneSignature(cfg) {
    if (!cfg) return '';
    const v = cfg.visualizer || {};
    const b = cfg.background || {};
    const c = cfg.custom || {};
    const g = cfg.geometry || {};
    const layers = Array.isArray(cfg.layers)
      ? cfg.layers.map((l) => (l.kind || '') + '.' + (l.type || '') + '.' + (l.presetId || '') + '.' + (l.enabled !== false ? '1' : '0')).join(',')
      : '';
    const grad = ((b.gradient && b.gradient.colors) || []).join(',');
    const stackState = stackOn(cfg) ? 'stack' : 'classic';
    const black = (cfg.isBlackout === true || (cfg.isBlackout !== false && (
      cfg.background &&
      (cfg.background.type === 'transparent' || (cfg.background.type === 'solid' && cfg.background.solidColor === '#000000')) &&
      cfg.visualizer && cfg.visualizer.type === 'none' &&
      (!cfg.layers || cfg.layers.every((l) => !l.enabled))
    ))) ? 'blackout' : '';
    return [v.type, b.type, c.visualizerId, c.backgroundId, g.family, g.formula, layers, grad, stackState, black].join('|');
  }

  function bandValue(audio, band) {
    if (!audio) return 0;
    if (band === 'mid') return audio.mid;
    if (band === 'treble') return audio.treble;
    if (band === 'level') return audio.level;
    return audio.bass;
  }

  /* Determines the active image source for the Logo / Image layer.
     - 'manual': Only the user selected image (lg.src).
     - 'track': Only the image of the song playing (if available).
     - 'auto' (default): If the lyrics/playing track system is on and there is song artwork
       song artwork is used; If the song is not playing, the system is turned off, or the song picture
       Otherwise, the logo/custom image (lg.src) chosen by the user is used. */
  function resolveLogoSrc(lg, cfg) {
    if (!lg) return null;
    const mode = lg.source || 'auto';
    /* macOS/Linux cannot read album art. auto and track there special picture
       should show; otherwise, the playing track cover replaces the logo. */
    const winOk = !(typeof window !== 'undefined' && window.SV_PLATFORM && window.SV_PLATFORM.isWindows === false);
    if (mode === 'manual' || !winOk) return logoFileSrc(lg);

    const live = (typeof window !== 'undefined' && window.SVNowLive && window.SVNowLive.state && window.SVNowLive.state.has)
      ? window.SVNowLive.state : null;

    let lyricsOrTextActive = false;
    let showArtworkAllowed = true;
    let trackArtwork = (live && live.artwork) || null;

    if (cfg) {
      if (cfg.text && cfg.text.enabled !== false && (cfg.text.source === 'now' || cfg.text.source === 'lyrics')) {
        lyricsOrTextActive = true;
        if (cfg.text.showArtwork === false) showArtworkAllowed = false;
        if (!trackArtwork && cfg.text.nowPlaying && cfg.text.nowPlaying.artwork) {
          trackArtwork = cfg.text.nowPlaying.artwork;
        }
      }
      if (cfg.visualizer && (cfg.visualizer.type === 'text' || cfg.visualizer.type === 'nowplaying')) {
        lyricsOrTextActive = true;
      }
      if (Array.isArray(cfg.layers)) {
        for (const l of cfg.layers) {
          if (!l || l.enabled === false) continue;
          if (l.type === 'text') {
            const t = (l.settings && l.settings.text) || cfg.text;
            if (t && t.enabled !== false && (t.source === 'now' || t.source === 'lyrics')) {
              lyricsOrTextActive = true;
              if (t.showArtwork === false) showArtworkAllowed = false;
              if (!trackArtwork && t.nowPlaying && t.nowPlaying.artwork) {
                trackArtwork = t.nowPlaying.artwork;
              }
            }
          } else if (l.type === 'nowplaying' || l.kind === 'nowplaying') {
            lyricsOrTextActive = true;
            const np = (l.settings && l.settings.nowplaying) || cfg.nowplaying;
            if (np && np.showArtwork === false) showArtworkAllowed = false;
          }
        }
      }
      if (!trackArtwork && cfg.nowplaying && cfg.nowplaying.enabled && cfg.nowplaying.manual && cfg.nowplaying.manual.artwork) {
        trackArtwork = cfg.nowplaying.manual.artwork;
      }
    }

    if (mode === 'track') {
      return showArtworkAllowed && trackArtwork ? trackArtwork : null;
    }
    // 'auto'
    if (lyricsOrTextActive && showArtworkAllowed && trackArtwork) {
      return trackArtwork;
    }
    return logoFileSrc(lg);
  }

  function logoFileSrc(lg) {
    if (typeof window !== 'undefined' && window.SVGif && window.SVGif.logoFileSrc) {
      return window.SVGif.logoFileSrc(lg);
    }
    if (!lg) return null;
    if (typeof window !== 'undefined' && window.SVLogoRuntime && window.SVLogoRuntime.displaySrc) {
      const ready = window.SVLogoRuntime.displaySrc(lg);
      if (ready) return ready;
      if (lg.libraryId) return null;
    }
    if (lg.src) return lg.src;
    if (lg.libraryId) return 'sv-logo://lib/' + encodeURIComponent(lg.libraryId);
    return null;
  }

  // ==========================================================================
  // layer stack
  // ==========================================================================
  class LayerStack {
    /* container: element (live path) to which layer canvases will be added.
       For offline use (exporter), the container is not provided; canvases
       It is not added to the document, only merged with drawTo(). */
    constructor(container, opts) {
      this.container = container || null;
      this.opts = opts || {};
      this.entries = []; // { layer, canvas, ctx, mode, key }
      /* K1 admin signal: true while any gradient entry is on the silent
         2D solid path after WebGL ctor failure. */
      this._gradientWebGLFallback = false;
      this.width = 2;
      this.height = 2;
      this.sprites = null; // shared sprite engine
      this.media = null; // single media (classic card) with stack closed
      /* With the stack open each camera/file is its own player. same source
         If given to two layers, a single stream is shared; different cameras
         remains open at the same time. */
      this._mediaPool = null;
      this._mediaByLayer = null;
      this._ownsMedia = false;
      this._mediaHold = null;
      this.logoEl = this.opts.logoEl || null;
      if (this.logoEl) this.logoEl.style.display = 'none';
      this._imageCache = {};
      this.signature = '';
      // Post-processing chain (if any, the scene is combined into a single surface and given to the GPU)
      this.postfx = null;
      this.compCanvas = null;
      this.compCtx = null;
      this._fxMode = false;
      this._surface = null;
      // With projection mapping turned on, the scene should land on a single surface: bending
      // applied to the merged image, not layer by layer
      this._mapping = false;
      this._forceSingle = false;
      // Scene transition state (see beginTransition)
      this.trans = null;
      this.lastSig = '';
      if (this.container) this.container.style.isolation = 'isolate';
    }

    _getImage(src) {
      if (!src) return null;
      if (this._imageCache[src]) return this._imageCache[src];
      const img = new Image();
      img.onload = () => {
        if (typeof window !== 'undefined' && window.SVPreview && typeof window.SVPreview.drawOnce === 'function') {
          window.SVPreview.drawOnce();
        }
      };
      img.src = src;
      this._imageCache[src] = img;
      const keys = Object.keys(this._imageCache);
      if (keys.length > 30) delete this._imageCache[keys[0]];
      return img;
    }

    /* Build the effects chain. Empty chain = CSS composite path (cheapest).
       Full chain = merge to single surface + GPU passes. */
    setPostFX(chain) {
      const list = Array.isArray(chain) ? chain.filter((f) => f && f.enabled !== false) : [];
      if (!list.length) {
        if (this.postfx) this.postfx.setChain([]);
        return;
      }
      if (!this.postfx && window.SVPostFX) this.postfx = new window.SVPostFX.PostFX();
      if (this.postfx) this.postfx.setChain(list);
    }

    _ensureComp() {
      if (this.compCanvas) return;
      this.compCanvas = document.createElement('canvas');
      this.compCtx = this.compCanvas.getContext('2d');
    }

    /* Determine the visible surface.

       Normally each layer draws on its own canvas and the browser does the blending.
       The composer does it — the cheapest way. Landing on a single surface in two cases
       required: when effects chain is full (GPU passes applied to single texture)
       and while the scene transition is in progress (two scenes are combined). both the same
       uses the mechanism; No need for separate code paths. */
    _setSurface(canvas) {
      const prev = this._surface;
      this._surface = canvas || null;
      this._fxMode = !!canvas;
      if (!this.container) return;
      /* Visibility synchronous on every call: when setConfig adds new canvas
         layer canvas + combined surface together even if _surface remains the same
         would stop (double drawing). */
      for (const e of this.entries) {
        if (e.canvas) e.canvas.style.display = canvas ? 'none' : 'block';
      }
      if (prev === canvas) return;
      if (prev && prev !== canvas && prev.parentNode) prev.parentNode.removeChild(prev);
      if (canvas) {
        canvas.style.position = 'absolute';
        canvas.style.inset = '0';
        canvas.style.width = '100%';
        canvas.style.height = '100%';
        canvas.style.display = 'block';
        canvas.style.zIndex = '999';
        if (!canvas.parentNode) this.container.appendChild(canvas);
      }
      if (this.logoEl) {
        this.logoEl.style.display = 'none';
      }
    }

    _logoDrawable(lg, src, audio, t) {
      const animated = (typeof window !== 'undefined' && window.SVGif)
        ? window.SVGif.isAnimatedLogo(lg, src)
        : false;
      if (animated && typeof window !== 'undefined' && window.SVGifPlayer) {
        const entry = window.SVGifPlayer.get(src);
        if (entry && entry.status === 'ready' && entry.frames && entry.frames.length) {
          const av = bandValue(audio, (lg && lg.audioBand) || 'bass');
          const speed = lg && lg.speed > 0 ? lg.speed : 1;
          const mul = 1 + Math.min(1, (lg && lg.audioSpeed) || 0) * av * 1.5;
          const ms = (t || 0) * 1000 * speed * mul;
          const idx = window.SVGifPlayer.frameAt(entry, ms, (lg && lg.loop) || 'loop', !!(lg && lg.reverse));
          const bmp = entry.frames[idx];
          if (bmp) return { source: bmp, width: entry.width || bmp.width, height: entry.height || bmp.height };
        }
      }
      return null;
    }

    _paintLogo(ctx, drawable, lg, audio, W, H) {
      const minDim = Math.min(W, H);
      const av = bandValue(audio, (lg && lg.audioBand) || 'bass');
      const level = audio ? audio.level : 0;
      const scale = Math.max(0.02, Math.min(1.5, lg.scale == null ? 0.22 : lg.scale));
      const pulse = 1 + av * (lg.pulse == null ? 0.3 : lg.pulse);
      const size = minDim * scale * pulse;
      const aspect = (drawable.height || 1) / (drawable.width || 1);
      const w = size;
      const h = w * aspect;
      const x = (lg.x == null ? 0.5 : lg.x) * W;
      const y = (lg.y == null ? 0.5 : lg.y) * H;
      let opacity = Math.max(0, Math.min(1, lg.opacity == null ? 1 : lg.opacity));
      if (lg.audioOpacity > 0) {
        opacity *= (1 - lg.audioOpacity) + lg.audioOpacity * Math.min(1, level * 1.5);
      }
      const bright = (lg.brightness > 0 ? lg.brightness : 1)
        + Math.min(1, lg.audioBrightness || 0) * av * 0.8
        + Math.min(1, lg.beatFlash || 0) * Math.max(0, av - 0.6) * 2;
      const hue = (lg.hue || 0) + Math.min(1, lg.audioHue || 0) * av;
      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, opacity));
      if (lg.blend === 'add') ctx.globalCompositeOperation = 'lighter';
      else if (lg.blend === 'screen') ctx.globalCompositeOperation = 'screen';
      ctx.imageSmoothingEnabled = lg.smooth !== false;
      const filters = [];
      if (bright !== 1) filters.push('brightness(' + bright.toFixed(3) + ')');
      if (hue) filters.push('hue-rotate(' + Math.round(hue * 360) + 'deg)');
      if (lg.saturate != null && lg.saturate !== 1) filters.push('saturate(' + lg.saturate + ')');
      if (filters.length) ctx.filter = filters.join(' ');
      const cr = Math.max(0, Math.min(0.5, lg.cornerRadius == null ? 0 : lg.cornerRadius));
      const rad = cr > 0.0001 ? cr * Math.min(w, h) : 0;
      const glowBlur = (lg.glow && lg.glow > 0) ? lg.glow * 40 * (minDim / 1080) : 0;
      /* White shadowBlur removes the frame like a curtain. The glare is printed as a lighter halo outside the opaque edge. */
      if (window.SVRoundImage && window.SVRoundImage.drawImage) {
        window.SVRoundImage.drawImage(ctx, drawable.source, x - w / 2, y - h / 2, w, h, {
          radiusPx: rad,
          glowBlur,
          glowAmount: lg.glow,
          edgeBloom: true,
          owner: this,
        });
      } else {
        /* If there is no SVRoundImage, white shadowBlur will still print the curtain; Skip the glare. */
        if (rad > 0) {
          ctx.beginPath();
          if (ctx.roundRect) ctx.roundRect(x - w / 2, y - h / 2, w, h, rad);
          else ctx.rect(x - w / 2, y - h / 2, w, h);
          ctx.clip();
        }
        ctx.drawImage(drawable.source, x - w / 2, y - h / 2, w, h);
      }
      ctx.restore();
    }

    // Draws the logo on the compositing surface (in effects mode and export,
    // for the logo to also go through the effects)
    _drawLogoToCanvas(ctx, cfg, audio, t) {
      if (stackOn(cfg)) return;
      const l = cfg && cfg.logo;
      if (!l || !l.enabled) return;
      const effectiveSrc = resolveLogoSrc(l, cfg);
      if (!effectiveSrc) {
        this._lastLogoImg = null;
        this._lastLogoSrc = '';
        return;
      }
      const gif = this._logoDrawable(l, effectiveSrc, audio, t);
      if (gif) {
        this._paintLogo(ctx, gif, l, audio, this.width, this.height);
        return;
      }
      /* GIF_LIB_NO_IMG_FALLBACK */
      if (typeof window !== 'undefined' && window.SVGif && window.SVGif.isAnimatedLogo(l, effectiveSrc)) {
        return;
      }
      let img = (this.logoEl && this.logoEl.naturalWidth && this.logoEl.src === effectiveSrc)
        ? this.logoEl
        : this._getImage(effectiveSrc);
      if (!img || !img.naturalWidth) {
        if (this._lastLogoSrc === effectiveSrc && this._lastLogoImg && this._lastLogoImg.naturalWidth) {
          img = this._lastLogoImg;
        } else {
          return;
        }
      } else {
        this._lastLogoImg = img;
        this._lastLogoSrc = effectiveSrc;
      }
      this._paintLogo(ctx, { source: img, width: img.naturalWidth, height: img.naturalHeight }, l, audio, this.width, this.height);
    }

    setSprites(s) { this.sprites = s; }
    setMedia(m) { this.media = m; }

    /* The player the layer will use in drawing. Classical singular if there is no pool
       drops to the instance (when the stack is down or the exporter has not installed the repository). */
    mediaOf(layer) {
      const id = layer && layer.id;
      const key = id && this._mediaByLayer && this._mediaByLayer.get(id);
      const inst = key && this._mediaPool && this._mediaPool.get(key);
      return inst || this.media;
    }

    /* Shaders' single sv_media input: first open media layer from the bottom.
       The layers' own image is separated by mediaOf. */
    shaderVideo() {
      if (this._mediaByLayer && this._mediaByLayer.size && this._mediaPool) {
        const key = this._mediaByLayer.values().next().value;
        const inst = key && this._mediaPool.get(key);
        if (inst && inst.drawable) return inst.drawable();
        if (inst && inst.video) return inst.video;
      }
      if (this.media && this.media.drawable) return this.media.drawable();
      return this.media && this.media.video ? this.media.video : null;
    }

    /* It pools the resources of open media layers. new camera
       it is not written to replace the old one; unused stream is closed. */
    syncMedia(cfg) {
      this._ownsMedia = true;
      if (!this._mediaPool) this._mediaPool = new Map();
      const byLayer = new Map();
      const wanted = new Map();
      if (stackOn(cfg) && cfg && Array.isArray(cfg.layers)) {
        const defMedia = cfg.media || {};
        cfg.layers.forEach((l, i) => {
          if (!l || l.kind !== 'media' || l.enabled === false) return;
          const mediaSettings = (l.settings && l.settings.media) || {};
          const m = Object.assign({}, defMedia, mediaSettings, { enabled: true });
          const key = mediaSourceKey(m);
          wanted.set(key, m);
          byLayer.set(l.id || ('media-' + i), key);
        });
      }
      for (const [key, m] of wanted) {
        let inst = this._mediaPool.get(key);
        if (!inst && typeof window !== 'undefined' && window.SVMedia) {
          inst = new window.SVMedia();
          this._mediaPool.set(key, inst);
        }
        if (inst) inst.apply(m);
      }
      this._mediaByLayer = byLayer;
      this._dropMedia(new Set(wanted.keys()));
      return this.shaderVideo();
    }

    _dropMedia(keep) {
      if (!this._mediaPool) return;
      for (const [key, inst] of [...this._mediaPool]) {
        if (keep.has(key)) continue;
        this._mediaPool.delete(key);
        this._retireMedia(inst);
      }
    }

    /* The outgoing scene in the transition may still be drawing the same player.
       Cutting it off immediately darkens the old frame; It is released when the transition is completed. */
    _retireMedia(inst) {
      const outgoing = this.trans && this.trans.stack && this.trans.stack._mediaPool;
      if (outgoing) {
        for (const v of outgoing.values()) {
          if (v === inst) {
            if (!this._mediaHold) this._mediaHold = [];
            this._mediaHold.push(inst);
            return;
          }
        }
      }
      try { inst.dispose(); } catch { /* stream is already closed */ }
    }

    _flushHeldMedia() {
      const hold = this._mediaHold || [];
      this._mediaHold = [];
      for (const inst of hold) {
        let live = false;
        if (this._mediaPool) {
          for (const v of this._mediaPool.values()) if (v === inst) live = true;
        }
        if (!live) {
          try { inst.dispose(); } catch { /* stream is already closed */ }
        }
      }
    }

    // ID of the layer: if it changes the mod instance will be reinstalled
    _key(l) {
      return [l.id, l.kind, l.type, l.presetId || ''].join('|');
    }

    _makeCanvas() {
      const c = document.createElement('canvas');
      c.width = this.width;
      c.height = this.height;
      c.style.position = 'absolute';
      c.style.inset = '0';
      c.style.width = '100%';
      c.style.height = '100%';
      c.style.display = 'block';
      return c;
    }

    /* SURFACE WITH CONTEXT LOST (#594).

       All WebGL contexts are deleted when the driver is reset or the GPU process crashes.
       suddenly it goes away. MilkDrop restores itself (#572); gradient
       did not install backgrounds, 3D geometry, shader modes and effect chains
       and the app would stay black until I reopened it. none of these
       carries no feedback or accumulated status: a new one with the same settings
       It is enough to set an example.

       A lost context does not come back on its own — this is the case with surfaces
       It does not reverse — that is, the question gives the same answer in every frame. again
       arming every two seconds per surface: if the GPU process is not yet up
       The new context would also immediately disappear and a canvas would open up with each frame. */
    _lostNow(obj, key, holder) {
      if (!obj || typeof obj.contextLost !== 'function' || !obj.contextLost()) return false;
      const h = holder || this;
      const k = key || '_revivedAt';
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (h[k] && now - h[k] < REVIVE_MS) return false;
      h[k] = now;
      return true;
    }

    /* Rebuilds the layer IN PLACE: the new canvas replaces the old one in the DOM
       and enters with its inline style (z-order, blend mode, transparency);
       the input object remains the same because the migration and proxy records are attached to it
       connected. */
    _revive(e, cfg) {
      const fresh = this._create(e.layer, e.key, cfg);
      const old = e.canvas;
      if (old && fresh.canvas) {
        if (old.parentNode) old.parentNode.insertBefore(fresh.canvas, old);
        fresh.canvas.style.cssText = old.style.cssText;
        fresh.canvas.className = old.className;
      }
      this._disposeEntry(e);
      for (const k of ['canvas', 'ctx', 'mode', 'gl', 'solid', 'webglFallback']) e[k] = fresh[k];
      this._syncGradientWebGLFallback();
      this._sizeEntry(e);
      this.revived = (this.revived || 0) + 1;
    }

    _disposeEntry(e) {
      // The proxy's canvas is the canvas of a living layer; touching it would erase it
      if (e.proxyOf) return;
      if (e.mode && e.mode.dispose) {
        try { e.mode.dispose(); } catch { /* the engine has already shut down */ }
      }
      if (e.canvas && e.canvas.parentNode) e.canvas.parentNode.removeChild(e.canvas);
      /* Leaving the canvas's cache waiting for the garbage collector (#621):
         A full screen canvas per scene/Automatic VJ replacement layer
         (8MB at 1080p) and the browser can only load them to the next larger size.
         He was taking it back at collection. Zero size releases memory immediately. */
      if (e.canvas && typeof e.canvas.width === 'number') {
        try { e.canvas.width = 0; e.canvas.height = 0; } catch { /* closed context */ }
      }
    }

    /* Apply configuration. Only the mode instance of the CHANGED layers is reloaded.
       is established; Recreate WebGL context in each frame while dragging
       It would be both expensive and visually splashy. */
    setConfig(cfg) {
      /* If the scene has changed and toggle is on, move existing layers to outgoing stack
         transfer. This should be BEFORE the following reinstall — after
         the old layers would have been laid down long ago. */
      const scnSig = sceneSignature(cfg);
      const T = window.SVTransition;
      const spec = cfg && cfg.transition;

      const isBlackoutNow = cfg.isBlackout === true || (cfg.isBlackout !== false && cfg &&
        (
          (cfg.background && cfg.background.type === 'solid' && cfg.background.solidColor === '#000000') ||
          (cfg.background && cfg.background.type === 'transparent')
        ) &&
        cfg.visualizer && cfg.visualizer.type === 'none' &&
        (!cfg.layers || cfg.layers.every((l) => !l.enabled)));

      const wasBlackout = !!(this.prevCfg && (
        this.prevCfg.isBlackout === true || (this.prevCfg.isBlackout !== false && (
          this.prevCfg.background && (
            (this.prevCfg.background.type === 'solid' && this.prevCfg.background.solidColor === '#000000') ||
            (this.prevCfg.background.type === 'transparent')
          ) &&
          this.prevCfg.visualizer && this.prevCfg.visualizer.type === 'none' &&
          (!this.prevCfg.layers || this.prevCfg.layers.every((l) => !l.enabled))
        ))
      ));

      const bothBlackout = isBlackoutNow && wasBlackout;
      const isBlackoutTrans = isBlackoutNow !== wasBlackout;
      const transType = isBlackoutTrans ? (spec && spec.blackoutType || 'crossfade') : (spec && spec.type || 'crossfade');
      const transDur = isBlackoutTrans
        ? (spec && spec.blackoutDuration != null ? spec.blackoutDuration : 0.4)
        : (T ? T.durationSeconds(cfg, this.bpm || (spec && spec.bpm || 0)) : 0.7);

      /* Blackout has its own animation type and duration; public pass switch
         It should also work when turned off. Otherwise, the “Fade Out Animation” setting
         It is silently ignored and the panic button interrupts. */
      const transOn = isBlackoutTrans || (spec && spec.enabled !== false);
      /* The layers of the arrival scene are resolved BEFORE the transition: which layer
         You have to know that the transition stops in both scenes (beginTransition). */
      const wanted = resolve(cfg);
      const wantedKeys = new Set(wanted.map((l) => this._key(l)));
      if (T && spec && transOn && !bothBlackout && transType && transType !== 'cut' && transDur > 0 &&
          this.lastSig && scnSig !== this.lastSig && this.prevCfg) {
        this.beginTransition(this.prevCfg, {
          type: transType,
          duration: transDur,
          opts: isBlackoutTrans
            ? Object.assign({}, spec.params || {}, { isBlackout: true, blackoutDirection: isBlackoutNow ? 'out' : 'in' })
            : (spec.params || {}),
          ease: isBlackoutTrans ? 'smooth' : (spec.ease || 'smooth'),
        }, wantedKeys);
      }
      this.lastSig = scnSig;
      this.prevCfg = cfg;
      /* Heat library logos to blob — causing drawing freeze with sv-logo://. */
      if (typeof window !== 'undefined' && window.SVLogoRuntime && window.SVLogoRuntime.warm) {
        const ids = new Set();
        if (cfg && cfg.logo && cfg.logo.libraryId) ids.add(cfg.logo.libraryId);
        (cfg && cfg.layers || []).forEach((l) => {
          const lg = l && l.settings && l.settings.logo;
          if (lg && lg.libraryId) ids.add(lg.libraryId);
        });
        ids.forEach((id) => window.SVLogoRuntime.warm(id));
      }

      const sig = wanted.map((l) => this._key(l)).join(';');
      const oldEntries = this.entries;
      const next = [];

      for (const layer of wanted) {
        const key = this._key(layer);
        const reuse = oldEntries.find((e) => e.key === key && !e.taken);
        if (reuse) {
          reuse.taken = true;
          reuse.layer = layer;
          next.push(reuse);
          continue;
        }
        next.push(this._create(layer, key, cfg));
      }

      for (const e of oldEntries) if (!e.taken) this._disposeEntry(e);
      for (const e of next) e.taken = false;
      this.entries = next;
      this.signature = sig;

      // z-order: list order
      if (this.container) {
        this.entries.forEach((e, i) => {
          if (!e.canvas) return;
          e.canvas.style.zIndex = String(i + 1);
          if (this._fxMode) e.canvas.style.display = 'none';
          if (!e.canvas.parentNode) this.container.appendChild(e.canvas);
        });
        if (this.logoEl) {
          // The logo is drawn by the LayerStack canvas; DOM element is kept private
          this.logoEl.style.display = 'none';
        }
      }
      this._applyStatic();
      this._syncGradientWebGLFallback();
    }

    /* Informational only: admin shows a non-blocking notice when the K1
       silent 2D solid path is active. Never throws / never dialogs. */
    _syncGradientWebGLFallback() {
      const active = this.entries.some((e) => !!(e && e.webglFallback));
      if (this._gradientWebGLFallback === active) return;
      this._gradientWebGLFallback = active;
      try {
        if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
          window.dispatchEvent(new CustomEvent('sv-gradient-webgl-fallback', { detail: { active } }));
        }
      } catch { /* DOM-less / test host */ }
    }

    hasGradientWebGLFallback() {
      return !!this._gradientWebGLFallback;
    }

    _create(layer, key, cfg) {
      const e = { layer, key, canvas: null, ctx: null, mode: null };
      e.canvas = this._makeCanvas();
      /* Background canvas marked: dark areas on a transparent background become transparent
         only it (visualizer.css, `.sv-bgkey`). */
      if (layer.kind === 'background') e.canvas.classList.add('sv-bg');
      if (this.container) this.container.appendChild(e.canvas);

      if (layer.kind === 'logo') {
        e.ctx = e.canvas.getContext('2d');
        this._sizeEntry(e);
        return e;
      }

      const lcfg = layerConfig(cfg, layer);
      if (layer.kind === 'background') {
        if (layer.type === 'gradient') {
          // WebGL gradient drives its own canvas. If there is no WebGL (blocklist)
          // kurucu firlatir: e.gl=true + e.ctx=null birakmamali — fillStyle
          // Avoid repeated TypeErrors; fall back to a flat 2D color.
          try {
            e.mode = new window.SVModes.gradient(e.canvas);
            e.gl = true;
            e.webglFallback = false;
          } catch {
            e.mode = null;
            e.gl = false;
            e.ctx = e.canvas.getContext('2d');
            e.solid = true;
            /* Silent K1 path: solid 2D fill. Flag drives admin info notice. */
            e.webglFallback = true;
          }
        } else if (window.SVBackgrounds && window.SVBackgrounds[layer.type]) {
          e.mode = new window.SVBackgrounds[layer.type]();
          e.ctx = e.canvas.getContext('2d');
        } else {
          e.ctx = e.canvas.getContext('2d');
          e.solid = true; // 'solid' or unknown type: solid color
        }
      } else if (layer.kind === 'visualizer' || layer.kind === 'nowplaying') {
        const modeType = layer.kind === 'nowplaying' ? 'nowplaying' : layer.type;
        if (window.SVModes[modeType]) e.mode = new window.SVModes[modeType](e.canvas);
        e.ctx = e.canvas.getContext('2d');
      } else {
        e.ctx = e.canvas.getContext('2d');
      }
      this._sizeEntry(e);
      return e;
    }

    _sizeEntry(e) {
      if (!e.canvas) return;
      if (e.gl && e.mode && e.mode.resize) {
        e.canvas.style.width = '100%';
        e.canvas.style.height = '100%';
        e.mode.resize(this.width, this.height);
        return;
      }
      if (e.canvas.width !== this.width || e.canvas.height !== this.height) {
        e.canvas.width = this.width;
        e.canvas.height = this.height;
        if (e.mode && e.mode.resize) e.mode.resize();
      }
    }

    resize(w, h) {
      this.width = Math.max(2, w | 0);
      this.height = Math.max(2, h | 0);
      for (const e of this.entries) this._sizeEntry(e);
    }

    // NON-audio dependent style (mix mode) — only when configuration changes
    _applyStatic() {
      if (!this.container) return;
      const cfg = this.prevCfg;
      for (const e of this.entries) {
        if (!e.canvas) continue;
        e.canvas.style.mixBlendMode = CSS_BLEND(e.layer.blend);
        if (e.layer.kind === 'background') {
          e.canvas.classList.toggle('sv-bgkey', !!(this.keyFilter && layerWantsKey(e.layer, cfg)));
        }
      }
    }

    // Transformation and transparency of the layer in that frame
    /* The layer object at the time of drawing.

       The copy captured during setConfig() is static; opacity, blending and
       transform fields by modulation matrix frame by frame
       Since it can be changed, the fresh object in the configuration is used in the drawing.
       Normalization is repeated on the unchanged layer thanks to the identity cache.
       it doesn't work. */
    _live(e, cfg) {
      if (!stackOn(cfg)) {
        if (e.layer && e.layer.id === 'ly_vis' && cfg && cfg.visualizer) {
          e.layer.settings = e.layer.settings || {};
          e.layer.settings.visualizer = cfg.visualizer;
          if (cfg.visualizer.type && cfg.visualizer.type !== 'none') {
            e.layer.type = cfg.visualizer.type;
          }
        } else if (e.layer && e.layer.id === 'ly_bg' && cfg && cfg.background) {
          e.layer.settings = e.layer.settings || {};
          e.layer.settings.background = cfg.background;
          if (cfg.background.type) {
            e.layer.type = cfg.background.type;
          }
        }
        return e.layer;
      }
      const list = cfg && Array.isArray(cfg.layers) ? cfg.layers : null;
      if (!list || !list.length) return e.layer;
      let src = null;
      for (let i = 0; i < list.length; i++) {
        if (list[i] && list[i].id === e.layer.id) { src = list[i]; break; }
      }
      if (!src) return e.layer;
      if (e._liveSrc === src && e._liveCache) {
        if (src.transform) Object.assign(e._liveCache.transform, src.transform);
        if (src.audio) Object.assign(e._liveCache.audio, src.audio);
        if (src.mask) Object.assign(e._liveCache.mask, src.mask);
        if (src.opacity !== undefined) e._liveCache.opacity = src.opacity;
        if (src.settings) e._liveCache.settings = src.settings;
        if (src.enabled !== undefined) e._liveCache.enabled = src.enabled;
        return e._liveCache;
      }
      e._liveSrc = src;
      e._liveCache = normalizeLayer(src);
      return e._liveCache;
    }

    _dynamics(layer, audio, cfg) {
      const t = layer.transform;
      const a = layer.audio;
      const band = bandValue(audio, a.band);
      /* Opacity curve: determines the feel of the fader. A linear fader
         does not behave visually linearly—since perception is approximately quadratic
         The exponential option gives a real feeling of throttling. */
      let base = Math.max(0, Math.min(1, layer.opacity));
      if (layer.opacityCurve === 'exp') base = base * base;
      else if (layer.opacityCurve === 'log') base = Math.sqrt(base);
      base *= groupGain(cfg, layer);
      const opacity = Math.max(0, Math.min(1, base * (1 + (a.opacity || 0) * (band * 2 - 1))));
      const scale = t.scale * (1 + (a.scale || 0) * band);
      const rotate = t.rotate + (a.rotate || 0) * band * 180;
      return { opacity, scale, rotate, x: t.x, y: t.y, flipX: t.flipX, flipY: t.flipY };
    }

    _hasTransform(d) {
      return d.scale !== 1 || d.rotate !== 0 || d.x !== 0 || d.y !== 0 || d.flipX || d.flipY;
    }

    /* COVERED LAYERS ARE NOT DRAWED (#560, item 8).

       When MilkDrop is selected in layerless mode, the background is set again and
       was drawn in the square; Because MilkDrop covers the entire canvas opaquely
       It wasn't visible at all. Measured (1920x1080, frame rate unlimited): 2D aurora
       background ~0.43 ms per frame at WebGL gradient noise level; canvas
       hiding also takes the share of the combiner.

       A layer only covers what's underneath if everything is correct:
       says that square covers the canvas opaquely (`covers()`), mix
       normal, full opacity, no transforms, masks, and layer effects;
       If it's a visualizer, the sound is ready — if not, its canvas is cleared in this frame.
       Those below the row he rotates are skipped; -1 none.

       If the lights are sampling color from the background (`palette()`, last 1.5 sec)
       background layers continue to be drawn: the sampled canvas would freeze. */
    _coverFloor(audio, cfg) {
      for (let i = this.entries.length - 1; i > 0; i--) {
        const e = this.entries[i];
        if (e.proxyOf || !e.mode || typeof e.mode.covers !== 'function') continue;
        const l = this._live(e, cfg);
        if (l.enabled === false || (l.blend || 'normal') !== 'normal') continue;
        if (l.mask && l.mask.type && l.mask.type !== 'none') continue;
        if (Array.isArray(l.postfx) && l.postfx.some((f) => f && f.enabled !== false)) continue;
        if (l.kind === 'visualizer' && !(audio && audio.ready)) continue;
        const d = this._dynamics(l, audio, cfg);
        if (d.opacity < 1 || this._hasTransform(d)) continue;
        if (e.mode.covers()) return i;
      }
      return -1;
    }

    _covered(e, i, floor) {
      if (i >= floor) return false;
      return !(e.layer.kind === 'background' && this._paletteAt > 0 && performance.now() - this._paletteAt < 1500);
    }

    /* Filter to apply to background layers on a transparent background
       ('url(#sv-bg-key)') or null. Solo visualizer window
       gives — the filter is defined on that page; preview and exporter
       It doesn't work, nothing changes in them. */
    setKeyFilter(f) {
      this.keyFilter = f || null;
    }

    // The mapping phase requires a single surface; the visualizer reports that
    setMapping(on) {
      this._mapping = !!on;
    }

    /* Recording also requires a single surface: MediaRecorder takes the flow of a single canvas,
       It cannot capture layer by layer CSS composite. */
    setForceSingle(on) {
      this._forceSingle = !!on;
    }

    // Single visible surface (mapping phase uses this as source)
    surface() {
      return this._surface || null;
    }

    /* Start scene transition.

       Instead of a frozen photo of the scene, you can see the LAYERS as they are.
       we set up a second stack that takes over: the old stage is also alive during the transition
       remains. The freeze frame was clearly noticeable in a half-second pass.

       Inherited canvases are removed from the DOM; outgoing stack works without container
       It only draws with drawTo(). */
    /* CONTINUOUS LAYERS ARE NOT REBORN IN PASSAGE.

       The migration transfers the layers of the old scene to the outgoing stack and
       He was setting up the entire scene FROM SCRATCH. For most mods it doesn't matter;
       Disruption for MilkDrop: it's a simulation — feedback trace, running
       preset, automatic switching counter. When reinstalled, the preset is reset from the beginning.
       starts, the track is erased, automatic switching returns to the manually selected preset.
       was spinning. Dynamic color theme palette with every part change
       It changes and the palette is in the stage signature; So dynamic theme is an open one
       For the user, this happened to EVERY PIECE — whereas MilkDrop didn't show those colors at all.
       He doesn't read.

       If the mod says `keepAcrossTransitions` and also in the layer arrival scene
       If it `keep`, the sample REMAINS in the destination stack. One to the outgoing pile
       PROXY goes: no mode, it shows the same canvas. before arrival stack
       is drawn, that is, the proxy adds the newly drawn canvas to the composition in the same frame.
       adds; both compositions have the same image and the layer is seamless
       As it flows, those around it transition. When the transition is over, the deputy is appointed
       The canvas is not touched. If the layer is not in the arrival scene, it continues as before.
       It goes to the pile and fades out. */
    beginTransition(oldCfg, spec, keep) {
      if (this.trans) this.endTransition();
      const out = new LayerStack(null, this.opts);
      const kept = [];
      out.entries = (this.entries || []).map((e) => {
        if (keep && keep.has(e.key) && e.mode && e.mode.keepAcrossTransitions) {
          kept.push(e);
          return { layer: e.layer, key: e.key, canvas: e.canvas, ctx: e.ctx, mode: null, proxyOf: e };
        }
        return e;
      });
      out.width = this.width;
      out.height = this.height;
      out.sprites = this.sprites;
      out.media = this.media;
      out._ownsMedia = false;
      out._mediaPool = this._mediaPool ? new Map(this._mediaPool) : null;
      out._mediaByLayer = this._mediaByLayer ? new Map(this._mediaByLayer) : null;
      // Let the background of the outgoing scene become transparent with the same filter throughout the transition.
      out.keyFilter = this.keyFilter;
      for (const e of out.entries) {
        if (!e.proxyOf && e.canvas && e.canvas.parentNode) e.canvas.parentNode.removeChild(e.canvas);
      }
      this.entries = kept;
      this.trans = {
        stack: out,
        cfg: oldCfg,
        elapsed: 0,
        dur: Math.max(0.02, spec.duration),
        type: spec.type,
        opts: spec.opts || {},
        ease: spec.ease || 'smooth',
      };
    }

    endTransition() {
      if (!this.trans) return;
      const out = this.trans.stack;
      for (const e of out.entries) if (!e.proxyOf) out._disposeEntry(e);
      out.entries = [];
      this.trans = null;
      this._flushHeldMedia();
    }

    // Returns the progress of this frame if the transition is in progress, otherwise null
    _tickTransition(dt) {
      const tr = this.trans;
      if (!tr) return null;
      tr.elapsed += Math.max(0, dt || 0);
      const raw = Math.min(1, tr.elapsed / tr.dur);
      if (raw >= 1) { this.endTransition(); return null; }
      const T = window.SVTransition;
      return { p: T ? T.easeOf(tr.ease)(raw) : raw, tr };
    }

    _ensureTrans() {
      if (!this.transOut) {
        this.transOut = document.createElement('canvas');
        this.transOutCtx = this.transOut.getContext('2d');
        this.transSurface = document.createElement('canvas');
        this.transCtx = this.transSurface.getContext('2d');
        this.compositor = new window.SVTransition.Compositor();
      }
      for (const c of [this.transOut, this.transSurface]) {
        if (c.width !== this.width || c.height !== this.height) {
          c.width = this.width;
          c.height = this.height;
        }
      }
    }

    draw(audio, cfg, t, dt) {
      const tick = this._tickTransition(dt);
      const isBlackout = cfg.isBlackout === true || (cfg.isBlackout !== false && cfg &&
        (
          (cfg.background && cfg.background.type === 'solid' && cfg.background.solidColor === '#000000') ||
          (cfg.background && cfg.background.type === 'transparent')
        ) &&
        cfg.visualizer && cfg.visualizer.type === 'none' &&
        (!cfg.layers || cfg.layers.every((l) => !l.enabled)));
      /* Effect chain draws final image: whole if context is lost (#594)
         The stage would go dark. A new instance is installed with the same chain. */
      if (this.postfx && this._lostNow(this.postfx, '_fxRevivedAt')) {
        const chain = this.postfx.chain;
        try { this.postfx.dispose(); } catch { /* the context is already gone */ }
        this.postfx = new window.SVPostFX.PostFX();
        this.postfx.setChain(chain);
        this.revived = (this.revived || 0) + 1;
      }
      const fxOn = !!(this.postfx && this.postfx.hasWork());
      const single = fxOn || !!tick || this._mapping || this._forceSingle || isBlackout;

      if (single) {
        this._ensureComp();
        if (this.compCanvas.width !== this.width || this.compCanvas.height !== this.height) {
          this.compCanvas.width = this.width;
          this.compCanvas.height = this.height;
        }
        this.drawTo(this.compCtx, audio, cfg, t, dt, (ctx) => this._drawLogoToCanvas(ctx, cfg, audio, t));

        let src = this.compCanvas;
        if (tick) {
          const tr = tick.tr;
          this._ensureTrans();
          tr.stack.width = this.width;
          tr.stack.height = this.height;
          for (const e of tr.stack.entries) {
            if (e.canvas && (e.canvas.width !== this.width || e.canvas.height !== this.height)) {
              e.canvas.width = this.width;
              e.canvas.height = this.height;
              if (e.mode && e.mode.resize) e.mode.resize();
            }
          }
          tr.stack.drawTo(this.transOutCtx, audio, tr.cfg, t, dt,
            (ctx) => tr.stack._drawLogoToCanvas(ctx, tr.cfg, audio, t));
          this.compositor.compose(this.transCtx, this.transOut, this.compCanvas,
            this.width, this.height, tr.type, tick.p, tr.opts);
          src = this.transSurface;
        }

        if (fxOn) {
          this.postfx.resize(this.width, this.height);
          this.postfx.render(src, audio, t, dt, seeThrough(cfg));
          this._setSurface(this.postfx.canvas);
        } else if (tick) {
          this._setSurface(this.transSurface);
        } else {
          // We landed on one surface only for mapping or recording
          this._setSurface(this.compCanvas);
        }
        return;
      }

      this._setSurface(null);
      if (this.logoEl) this.logoEl.style.display = 'none';

      const floor = this._coverFloor(audio, cfg);
      for (let i = 0; i < this.entries.length; i++) {
        const e = this.entries[i];
        /* The covered canvas is also hidden: the unifier also uses it in every frame.
           was blending. When it is opened, it is redrawn in the same frame. */
        const hide = this._covered(e, i, floor);
        if (e.canvas && e.canvas.style && !!e._coverHidden !== hide) {
          e.canvas.style.visibility = hide ? 'hidden' : '';
          e._coverHidden = hide;
        }
        if (hide) continue;
        const l = this._live(e, cfg);
        this._drawEntry(e, audio, cfg, t, dt, l);

        if (this.container && e.canvas) {
          const d = this._dynamics(l, audio, cfg);
          e.canvas.style.opacity = d.opacity === 1 ? '' : d.opacity.toFixed(3);
          e.canvas.style.transform = this._hasTransform(d)
            ? `translate(${d.x * 100}%, ${d.y * 100}%) rotate(${d.rotate}deg) scale(${d.flipX ? -d.scale : d.scale}, ${d.flipY ? -d.scale : d.scale})`
            : '';
          if (l.kind === 'background') {
            e.canvas.classList.toggle('sv-bgkey', !!(this.keyFilter && layerWantsKey(l, cfg)));
          }
        }
      }
    }

    /* Applies the mask to the layer's own canvas.

       Masking is done IN THE LAYER, not in the composite stage: so the mask
       does not move with the transformation of the layer (remains fixed on the screen)
       and works independently of the blend mode. Alternatively, composite the mask
       but then a separate intermediate for each layer
       surface required. */
    _applyMask(e, l) {
      const m = l.mask;
      if (!m || !m.type || m.type === 'none' || !e.ctx) return;
      const W = this.width;
      const H = this.height;
      const ctx = e.ctx;
      const feather = Math.max(0.001, m.feather == null ? 0.1 : m.feather);
      ctx.save();
      ctx.globalCompositeOperation = m.invert ? 'destination-out' : 'destination-in';
      const cx = (m.x == null ? 0.5 : m.x) * W;
      const cy = (m.y == null ? 0.5 : m.y) * H;
      const w = (m.w == null ? 0.6 : m.w) * W;
      const h = (m.h == null ? 0.6 : m.h) * H;

      if (m.type === 'rect') {
        const fx = feather * Math.min(w, h);
        const g = ctx.createLinearGradient(cx - w / 2, 0, cx - w / 2 + fx, 0);
        // In a rectangular mask, softening comes from four edges; cheapest way
        // using shadow instead of erasing individual edges
        ctx.shadowColor = '#fff';
        ctx.shadowBlur = fx;
        ctx.fillStyle = '#fff';
        ctx.fillRect(cx - w / 2 + fx / 2, cy - h / 2 + fx / 2, Math.max(1, w - fx), Math.max(1, h - fx));
        ctx.shadowBlur = 0;
        void g;
      } else if (m.type === 'ellipse') {
        const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(w, h) / 2);
        g.addColorStop(Math.max(0, 1 - feather), 'rgba(255,255,255,1)');
        g.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = g;
        ctx.save();
        ctx.translate(cx, cy);
        ctx.scale(1, h / Math.max(1, w));
        ctx.translate(-cx, -cy);
        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(w, h) / 2, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      } else if (m.type === 'linear') {
        const a = (m.angle || 0) * Math.PI * 2;
        const dx = Math.cos(a) * W;
        const dy = Math.sin(a) * H;
        const g = ctx.createLinearGradient(cx - dx / 2, cy - dy / 2, cx + dx / 2, cy + dy / 2);
        g.addColorStop(0, 'rgba(255,255,255,1)');
        g.addColorStop(Math.min(1, feather * 2), 'rgba(255,255,255,1)');
        g.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, W, H);
      } else if (m.type === 'radial') {
        const r = Math.max(w, h) / 2;
        const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
        g.addColorStop(Math.max(0, 1 - feather), 'rgba(255,255,255,1)');
        g.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, W, H);
      } else if (m.type === 'layer' && m.from) {
        // The shine of another layer becomes the mask
        const src = this.entries.find((x) => x.layer.id === m.from);
        if (src && drawable(src.canvas)) ctx.drawImage(src.canvas, 0, 0, W, H);
      }
      ctx.restore();
    }

    /* Draws the layer, then adds its mask and its effects chain, if any.
       implements.

       The drawing body is in a separate method because there are multiple early `return` in it.
       there is; wrapping the mask instead of adding it after each one separately
       It's both short and unforgettable when a new layer type is added. */
    _drawEntry(e, audio, cfg, t, dt, live) {
      /* The surrogate is not drawn: the arrival stack has already drawn its canvas in this frame.
         The mask and layer effects are also not applied — if they were, the old scene would be
         The effect would overlay the live canvas for the SECOND time. */
      if (e.proxyOf) return;
      const l = live || e.layer;
      if (e.mode && this._lostNow(e.mode, null, e)) this._revive(e, cfg);
      /* ERROR OF ONE LAYER DOES NOT DECREASE THE SQUARE. An exception thrown in the sketch
         was coming out of the loop: the layers above, the effects chain, and the lights
         It is not drawn at all in the frame, and because it is repeated in every frame, the scene
         appeared frozen or half-formed (the widgets were undefined in the theme color
         (exploding in every frame with a name). The error is written once per type;
         If it had been swallowed silently, the next mistake like this would never have been seen. */
      try {
        this._drawEntryRaw(e, audio, cfg, t, dt, l);
      } catch (err) {
        const key = (l && l.kind) + ':' + (l && l.type);
        const seen = this._drawErrors || (this._drawErrors = new Set());
        if (!seen.has(key)) {
          seen.add(key);
          console.error('[layers] ' + key + ' could not be drawn:', err);
        }
        return;
      }
      this._applyMask(e, l);
      /* LAYER EFFECT IS ALWAYS IN TRANSPARENT MODE (#590). Layer on top of the ones below
         riding; The effect chain writes the alpha of each pixel as 1 in opaque mode and
         the empty areas of the layer turned into a black cover — a single layer
         a given effect, if the scene is not transparent, it
         was closing. In transparent mode, the matte comes from the layer's own alpha;
         The light that spreads into the empty space of the effect that spreads like a glow also hits the cover.
         agrees. The general chain is there because it is the final version of the scene.
         `seeThrough(cfg)` is the correct question; not here. */
      this._applyLayerFX(e, l, audio, t, dt, true);
    }

    /* Special effects chain to layer.

       A single shared PostFX instance is used sequentially: per layer
       opening a separate WebGL context means ten contexts in a ten-layer scene
       would be, and browsers limit the number of concurrent contexts. */
    _applyLayerFX(e, l, audio, t, dt, see) {
      const chain = Array.isArray(l.postfx) ? l.postfx.filter((f) => f && f.enabled !== false) : [];
      if (!chain.length || !e.canvas || !window.SVPostFX) return;
      if (this.layerFx && this._lostNow(this.layerFx, '_layerFxRevivedAt')) {
        try { this.layerFx.dispose(); } catch { /* the context is already gone */ }
        this.layerFx = null;
        this.revived = (this.revived || 0) + 1;
      }
      if (!this.layerFx) this.layerFx = new window.SVPostFX.PostFX();
      const fx = this.layerFx;
      fx.setChain(chain);
      if (!fx.hasWork()) return;
      fx.resize(this.width, this.height);
      if (!fx.render(e.canvas, audio, t, dt, !!see)) return;
      const ctx = e.ctx || (e.canvas.getContext ? e.canvas.getContext('2d') : null);
      if (!ctx || !drawable(fx.canvas)) return;
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalCompositeOperation = 'copy';
      ctx.globalAlpha = 1;
      ctx.drawImage(fx.canvas, 0, 0, this.width, this.height);
      ctx.restore();
    }

    // Draws the layer on its own canvas (both ways use this)
    _drawEntryRaw(e, audio, cfg, t, dt, live) {
      const l = live || e.layer;
      const lcfg = layerConfig(cfg, l);
      const W = this.width;
      const H = this.height;

      if (l.kind === 'background') {
        if (e.gl && e.mode) { e.mode.draw(audio, lcfg, t); return; }
        if (e.mode) { e.mode.draw(e.ctx, audio, lcfg, t, W, H, dt); return; }
        /* WebGL fallback / solid: If there is no ctx, do not touch fillStyle. */
        if (!e.ctx) return;
        /* Solid color on transparent background CANNOT be painted; If we painted the window
           its transparency was useless, the desktop underneath was invisible. */
        if (lcfg.background && lcfg.background.transparent) {
          e.ctx.clearRect(0, 0, W, H);
          return;
        }
        // solid color
        e.ctx.fillStyle = (lcfg.background && lcfg.background.solidColor) || '#000000';
        e.ctx.fillRect(0, 0, W, H);
        return;
      }

      if (l.kind === 'visualizer' || l.kind === 'nowplaying') {
        if (!e.mode) { if (e.ctx) e.ctx.clearRect(0, 0, W, H); return; }
        if (!audio) { if (e.ctx) e.ctx.clearRect(0, 0, W, H); return; }
        /* Draw before the sound frame arrives: MilkDrop/Studio WebGL installation first
           in draw. audio.ready true in ingestFrame only; in a device-free environment
           clear+return did not open GL at all. AudioEngine with zero buffers
           bass; When it comes to the real frame, the same path continues the live signal. */
        e.mode.draw(audio, lcfg, t, dt);
        return;
      }

      if (l.kind === 'media') {
        e.ctx.clearRect(0, 0, W, H);
        const inst = this.mediaOf(l);
        if (inst) inst.draw(e.ctx, audio, lcfg, W, H, t);
        return;
      }

      if (l.kind === 'sprites') {
        e.ctx.clearRect(0, 0, W, H);
        if (l.enabled === false) return;
        if (!e.sprites && window.SVSprites) e.sprites = new window.SVSprites();
        const spr = e.sprites || this.sprites;
        if (spr && audio && audio.ready) {
          const sImgs = (l.settings && l.settings.images) || (cfg && cfg.images);
          const items = (sImgs && sImgs.items) || [];
          if (items.length) {
            const mapped = items.map((it) => Object.assign({}, it, { layer: l.type }));
            spr.setItems(mapped);
            spr.draw(e.ctx, audio, t, W, H, l.type);
          } else if (this.sprites && this.sprites.hasLayer(l.type)) {
            this.sprites.draw(e.ctx, audio, t, W, H, l.type);
          }
        }
        return;
      }

      if (l.kind === 'logo') {
        e.ctx.clearRect(0, 0, W, H);
        if (l.enabled === false) return;
        const lg = (l.settings && l.settings.logo) || (cfg && cfg.logo);
        if (!lg) return;
        if (l.settings && l.settings.logo && l.settings.logo.enabled === false) return;
        const effectiveSrc = resolveLogoSrc(lg, cfg);
        if (!effectiveSrc) {
          e._lastImg = null;
          e._lastImgSrc = '';
          return;
        }
        const gif = this._logoDrawable(lg, effectiveSrc, audio, t);
        if (gif) {
          this._paintLogo(e.ctx, gif, lg, audio, W, H);
          return;
        }
        if (typeof window !== 'undefined' && window.SVGif && window.SVGif.isAnimatedLogo(lg, effectiveSrc)) {
          return;
        }
        let img = (this.logoEl && this.logoEl.naturalWidth && this.logoEl.src === effectiveSrc)
          ? this.logoEl
          : this._getImage(effectiveSrc);
        if (!img || !img.naturalWidth) {
          if (e._lastImgSrc === effectiveSrc && e._lastImg && e._lastImg.naturalWidth) {
            img = e._lastImg;
          } else {
            return;
          }
        } else {
          e._lastImg = img;
          e._lastImgSrc = effectiveSrc;
        }
        this._paintLogo(e.ctx, { source: img, width: img.naturalWidth, height: img.naturalHeight }, lg, audio, W, H);
        return;
      }
    }

    /* Offline merge (exporter). Layers into a single target canvas
       Printed with the same blend names as CSS. */
    drawTo(ctx, audio, cfg, t, dt, drawLogo) {
      const W = this.width;
      const H = this.height;
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      ctx.clearRect(0, 0, W, H);
      /* If there was no layer to draw, the surface would remain TRANSPARENT. Don't darken it up
         produces: all layers are closed, the arrival scene of the transition becomes transparent
         and the crossover does nothing in sight—when time expires, the scene
         suddenly it gets dark. The background of the composition is black; transparent mode (broadcast
         layer or transparent background) are the only exceptions. */
      if (!this.entries.length && !seeThrough(cfg)) {
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, W, H);
      }
      ctx.restore();

      const floor = this._coverFloor(audio, cfg);
      for (let i = 0; i < this.entries.length; i++) {
        const e = this.entries[i];
        if (this._covered(e, i, floor)) continue;
        const l = this._live(e, cfg);
        this._drawEntry(e, audio, cfg, t, dt, l);
        if (!drawable(e.canvas)) continue;

        const d = this._dynamics(l, audio, cfg);
        ctx.save();
        ctx.globalCompositeOperation = CANVAS_BLEND(l.blend);
        ctx.globalAlpha = d.opacity;
        /* Layer canvases in single surface path (effect chain, scene transition)
           hidden, the CSS filter does not reach them: the dark areas of the background are here,
           it becomes transparent as you draw — same filter, same image. */
        if (this.keyFilter && layerWantsKey(l, cfg)) ctx.filter = this.keyFilter;
        if (this._hasTransform(d)) {
          ctx.translate(W / 2 + d.x * W, H / 2 + d.y * H);
          ctx.rotate((d.rotate * Math.PI) / 180);
          ctx.scale(d.flipX ? -d.scale : d.scale, d.flipY ? -d.scale : d.scale);
          ctx.drawImage(e.canvas, -W / 2, -H / 2, W, H);
        } else {
          ctx.drawImage(e.canvas, 0, 0, W, H);
        }
        ctx.restore();
      }
    }

    /* Offline compositing + scene transition.

       The exporter calls this: drawTo() does the raw concatenation, where
       If there is a pass, it gets on it. The transition progress is calculated from dt and
       Since dt = 1/fps in the exporter, the result is determined frame by frame. */
    composeTo(ctx, audio, cfg, t, dt, drawLogo) {
      const tick = this._tickTransition(dt);
      if (!tick) { this.drawTo(ctx, audio, cfg, t, dt, drawLogo); return; }
      const tr = tick.tr;
      this._ensureComp();
      if (this.compCanvas.width !== this.width || this.compCanvas.height !== this.height) {
        this.compCanvas.width = this.width;
        this.compCanvas.height = this.height;
      }
      this.drawTo(this.compCtx, audio, cfg, t, dt, drawLogo);
      this._ensureTrans();
      tr.stack.width = this.width;
      tr.stack.height = this.height;
      tr.stack.drawTo(this.transOutCtx, audio, tr.cfg, t, dt, drawLogo);
      this.compositor.compose(ctx, this.transOut, this.compCanvas,
        this.width, this.height, tr.type, tick.p, tr.opts);
    }

    // Bind media image to shader based layers (sv_media/iChannel3)
    bindMedia(videoEl) {
      for (const e of this.entries) {
        if (e.mode && e.mode.host && e.mode.host.setMedia) e.mode.host.setMedia(videoEl);
      }
    }

    // Dynamic Lighting requests background color: bottommost background layer reports
    palette(cfg) {
      // Continue drawing even if the sampled background is covered (_covered)
      this._paletteAt = performance.now();
      for (const e of this.entries) {
        if (e.layer.kind !== 'background') continue;
        if (e.gl && e.mode && typeof e.mode.sampleColors === 'function') return e.mode.sampleColors(48);
        if (e.mode && typeof e.mode.palette === 'function') return e.mode.palette(layerConfig(cfg, e.layer));
      }
      return [];
    }

    /* `monitor` variable of MilkDrop preset — AUTHOR TOOL.

       The preset language is a 'monitor' variable that can be written per frame.
       defines it, and that's its only job: the error the author puts into his own equation
       sorting probe. It's not a render input, so unless it's read, it's
       the lines are dead. There are 4,489 presets (43.4%) in the corpus.

       It stays on the stack because the engine knows the value, but the panel tells the engine
       cannot access; Same pattern as `palette()`. First MilkDrop layer
       wins: if there was more than one, it would be unclear which one was being watched,
       and in practice there is only one in the pile. */
    milkdropMonitor() {
      for (const e of this.entries) {
        if (e.mode && typeof e.mode.monitorValue === 'function') {
          const v = e.mode.monitorValue();
          if (v !== null) return v;
        }
      }
      return null;
    }

    /* MilkDrop preset drawn at that moment. SET automatic switching selection
       (see milkdrop-cycle.js), that is, the panel only depends on the configuration.
       He cannot know what is on the screen by looking at it. Same as `milkdropMonitor`
       pattern and overlaps the same ~30 Hz message. null = no MilkDrop on stack;
       `id: null` = MilkDrop exists but draws the preset in the setting. */
    milkdropPreset() {
      for (const e of this.entries) {
        if (e.mode && typeof e.mode.livePreset === 'function') return e.mode.livePreset();
      }
      return null;
    }

    /* Colors of the currently drawn MilkDrop image, from left to right (#589).
       The lights take these instead of the background palette. If there is no MilkDrop in the stack
       empty array: falls on the colors of the calling background. */
    milkdropColors(n) {
      for (const e of this.entries) {
        if (e.mode && typeof e.mode.sampleColors === 'function') return e.mode.sampleColors(n);
      }
      return [];
    }

    /* Textures being loaded (#586). Lone exporter asks: a
       It waits before drawing the next frame, so tap on which frame
       It depends on the frame order, not the speed of the disk it is placed on. in transition
       The layers of the outgoing scene are also counted. */
    _assetModes() {
      const out = [];
      const add = (list) => {
        for (const e of list || []) {
          if (e.mode && typeof e.mode.texturesPending === 'function') out.push(e.mode);
        }
      };
      add(this.entries);
      if (this.trans && this.trans.stack) add(this.trans.stack.entries);
      return out;
    }

    assetsPending() {
      let n = 0;
      for (const m of this._assetModes()) n += m.texturesPending();
      return n;
    }

    whenAssetsSettled() {
      return Promise.all(this._assetModes().map((m) => m.whenTexturesSettled()));
    }

    dispose() {
      for (const e of this.entries) this._disposeEntry(e);
      this.entries = [];
      if (this.postfx) { this.postfx.dispose(); this.postfx = null; }
      if (this._ownsMedia) {
        this._dropMedia(new Set());
        this._flushHeldMedia();
      }
    }
  }

  function isGradientWebGLFallback() {
    try {
      if (typeof window !== 'undefined' && window.SVPreview && typeof window.SVPreview.stack === 'function') {
        const st = window.SVPreview.stack();
        if (st && typeof st.hasGradientWebGLFallback === 'function') return !!st.hasGradientWebGLFallback();
      }
    } catch { /* preview not ready */ }
    return false;
  }

  const api = {
    LayerStack,
    isGradientWebGLFallback,
    BLEND_MODES,
    KINDS,
    normalizeLayer,
    makeTextLayer,
    makeNowPlayingLayer,
    newLayerId,
    synthesize,
    resolve,
    stackOn,
    setStackEnabled,
    adoptVisualizer,
    revealLayer,
    effectivePath,
    setEffective,
    currentType,
    firstLayerIndex,
    adoptBackground,
    syncStackState,
    layerConfig,
    sceneSignature,
    groupGain,
    LAYER_DEFAULTS,
    resolveLogoSrc,
    logoFileSrc,
    seeThrough,
    layerWantsKey,
    pageBackground,
    keyThreshold,
    keyMatrix,
  };
  /* Pure utilities (layer resolution, sequence, group gain) tested in Node
     It is also exported so that it can be processed; LayerStack class canvas
     It is not used in tests because it requires */
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.SVLayers = api;
})();
