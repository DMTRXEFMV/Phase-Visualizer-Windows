/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* ONE list of visualizer and background modes (#638).
 *
 * WHY
 * The mod list was manually stored in seven separate places: the panel's type selector, the layer
 * type list, Auto VJ, shortcut loop, phone remote, scene
 * producer and scene summary. Most of these when a new mode is added
 * had not been updated; shortcut loop and phone remote control more than fifteen
 * it didn't show the mode at all, the scene summary wrote the new modes with their IDs.
 * Now all are derived from this list; a new mode is a line here.
 *
 * FIELDS
 * id engine's registration name (window.SVModes / window.SVBackgrounds)
 * label interface name (Turkish; English in i18n.js)
 * title in group panel selector
 * reading frequency band: the number of bars and the frequency range are significant
 * gap bar-like geometry: spacing is meaningful
 * wave draws wave by wave: line thickness and amplitude are meaningful
 *thick amplitude/fill setting makes sense
 * color2 uses secondary color
 * If cycle is false, automatic circulation (Automatic VJ, shortcut, scene generator)
 * does not include: blanking, non-visualizing, or additional
 * modes dependent on a source to be selected
 * engine with its own tuning card (MilkDrop, 3D geometry, feedback);
 * the stage manufacturer does not choose these randomly
 * If layer is false, it is not in the layer type list ('none').
 * settings background own settings: [key, label, min, max, step,
 * percent]. The value is in the path background.<id>.<key>; default
 * in defaults.js, same as engine's mset() backup (preserved by testing) */
(function () {
  const V = (id, label, group, f) => Object.assign({ id, label, group }, f || {});

  const VISUALIZERS = [
    V('none', 'Off', 'Basic', { cycle: false, layer: false }),
    V('bars', 'Bars', 'Basic', { bands: true, gap: true }),
    V('centerBars', 'Center', 'Basic', { bands: true, gap: true }),
    V('blocks', 'Blocks', 'Basic', { bands: true, gap: true }),
    V('dots', 'Dot Matrix', 'Basic', { bands: true, gap: true }),
    V('skyline', 'City Skyline', 'Basic', { bands: true, gap: true }),

    V('wave', 'Wave', 'Waveform', { wave: true, thick: true, color2: true }),
    V('ribbon', 'Ribbon', 'Waveform', { wave: true, thick: true, color2: true }),
    V('wave3d', '3D Wave', 'Waveform', { wave: true, thick: true, color2: true }),
    V('lissajous', 'Lissajous', 'Waveform', { wave: true, thick: true }),
    V('strings', 'Strings', 'Waveform', { bands: true, gap: true, wave: true, thick: true }),
    V('terrain', 'Terrain', 'Waveform', { bands: true, wave: true, color2: true }),
    V('ridges', 'Ridgelines', 'Waveform', { bands: true, wave: true, thick: true, color2: true }),
    V('djwave', 'DJ Waveform', 'Waveform', { thick: true, color2: true }),

    V('circular', 'Circle', 'Radial', { bands: true, gap: true }),
    V('radialWave', 'Radial Wave', 'Radial', { wave: true, thick: true, color2: true }),
    V('starburst', 'Starburst', 'Radial', { bands: true, gap: true }),
    V('arcs', 'Arcs', 'Radial', { bands: true, gap: true }),
    V('pinwheel', 'Pinwheel', 'Radial', { bands: true }),
    V('mandala', 'Mandala', 'Radial', { bands: true, wave: true, color2: true }),
    V('kaleido', 'Kaleidoscope', 'Radial', { bands: true, gap: true }),
    V('vortex', 'Vortex', 'Radial', { bands: true, wave: true }),
    V('helix', 'Helix', 'Radial', { bands: true, wave: true, thick: true, color2: true }),
    V('tunnel', 'Tunnel', 'Radial', { bands: true, color2: true }),
    V('orb', 'Orb', 'Radial', { bands: true, wave: true, color2: true }),
    V('radar', 'Radar Chart', 'Radial', { bands: true, wave: true, thick: true, color2: true }),

    V('particles', 'Particle', 'Particles & Events'),
    V('fireworks', 'Fireworks', 'Particles & Events', { wave: true }),
    V('lightning', 'Lightning', 'Particles & Events', { wave: true }),
    V('bubbles', 'Bubbles', 'Particles & Events', { wave: true, thick: true }),
    V('metaball', 'Liquid Drop', 'Particles & Events', { bands: true, gap: true, thick: true }),
    V('ripplegrid', 'Ripple Grid', 'Particles & Events', { gap: true, thick: true }),
    V('spectrogram', 'Spectrogram', 'Particles & Events', { bands: true }),
    V('confetti', 'Confetti', 'Particles & Events', { color2: true }),
    V('beatpads', 'Beat Pads', 'Particles & Events', { bands: true, gap: true, color2: true }),
    V('bounce', 'Bouncing Balls', 'Particles & Events', { bands: true, gap: true, color2: true }),
    V('stereotrails', 'Stereo Trails', 'Particles & Events', { bands: true, wave: true, thick: true, color2: true }),

    V('flowfield', 'Flow Field', 'Generative Systems'),
    V('flock', 'Flock', 'Generative Systems'),
    V('voronoi', 'Voronoi', 'Generative Systems'),
    V('truchet', 'Truchet', 'Generative Systems'),
    V('moire', 'Moiré', 'Generative Systems'),
    V('interference', 'Wave Interference', 'Generative Systems'),
    V('ropes', 'Ropes', 'Generative Systems'),
    V('galaxy', 'Galaxy', 'Generative Systems'),
    V('dna', 'DNA Helix', 'Generative Systems'),
    V('isocity', 'Isometric City', 'Generative Systems'),
    V('attractorfield', 'Attractor Field', 'Generative Systems'),
    V('pendulum', 'Pendulum Wave', 'Generative Systems', { bands: true, wave: true, thick: true, color2: true }),
    V('cardioid', 'Cardioid', 'Generative Systems', { wave: true, color2: true }),

    V('text', 'Text / Lyrics', 'Text', { cycle: false }),
    V('nowplaying', 'Now Playing', 'Text', { cycle: false }),

    V('scope', 'Oscilloscope (XY)', 'Metering'),
    V('goniometer', 'Goniometer', 'Metering'),
    V('chromawheel', 'Chroma Wheel', 'Metering'),
    V('vumeter', 'VU Meter', 'Metering', { color2: true }),
    V('levelmeter', 'Level Meter (PPM)', 'Metering', { color2: true }),

    V('geometry', '3D Geometry', 'Advanced Engines', { engine: true }),
    V('milkdrop', 'MilkDrop', 'Advanced Engines', { engine: true }),
    V('feedback', 'Feedback', 'Advanced Engines', { engine: true }),
    V('custom', 'Studio', 'Advanced Engines', { cycle: false, engine: true }),
  ];

  /* 'gradient', 'solid' and 'custom' not in SVBackgrounds: gradient own
     engine (SVModes.gradient), does not require solid color drawing, Studio is a
     selects preset. */
  const BACKGROUNDS = [
    V('gradient', 'Fluid Gradient', 'Fluid'),
    V('ink', 'Ink', 'Fluid', { settings: [
      ['blobs', 'Drop Count', 1, 12, 1],
      ['viscosity', 'Fluidity', 0.2, 3, 0.05],
      ['swirl', 'Twist', 0, 3, 0.05],
      ['spread', 'Spread', 0.3, 2.5, 0.05],
      ['opacity', 'Opacity', 0.2, 1.5, 0.02],
      ['bassPush', 'Bass Push', 0, 4, 0.05],
    ] }),
    V('nebula', 'Nebula', 'Fluid', { settings: [
      ['clouds', 'Cloud Count', 2, 14, 1],
      ['size', 'Cloud Size', 0.3, 2.5, 0.05],
      ['softness', 'Edge Softness', 0.3, 2.5, 0.05],
      ['drift', 'Drift', 0, 3, 0.05],
      ['density', 'Density', 0.1, 1, 0.02, true],
      ['bassPush', 'Bass Push', 0, 4, 0.05],
    ] }),
    V('waves', 'Wave Layers', 'Fluid', { settings: [
      ['layers', 'Layer Count', 1, 14, 1],
      ['amplitude', 'Crest Height', 0.2, 3, 0.05],
      ['frequency', 'Wave Frequency', 0.2, 3, 0.05],
      ['spread', 'Layer Spacing', 0.3, 2, 0.05],
      ['opacity', 'Opacity', 0.2, 1.5, 0.02],
      ['bassPush', 'Bass Push', 0, 4, 0.05],
    ] }),
    V('aurora', 'Northern Lights', 'Fluid', { settings: [
      ['bands', 'Curtain Count', 1, 12, 1],
      ['amplitude', 'Undulation', 0.2, 3, 0.05],
      ['thickness', 'Curtain Thickness', 0.2, 3, 0.05],
      ['softness', 'Edge Softness', 0.4, 3, 0.05],
      ['height', 'Vertical Position', 0.1, 0.9, 0.01, true],
      ['bassPush', 'Bass Push', 0, 4, 0.05],
    ] }),

    V('lavalamp', 'Lava Lamp', 'Fluid', { settings: [
      ['blobs', 'Drop Count', 3, 12, 1],
      ['size', 'Blob Size', 0.4, 2.5, 0.05],
      ['flow', 'Flow Speed', 0, 3, 0.05],
      ['glowAmt', 'Glow', 0, 2, 0.05],
      ['bassPush', 'Bass Push', 0, 4, 0.05],
    ] }),
    V('underwater', 'Underwater', 'Fluid', { settings: [
      ['rays', 'Light Shafts', 0, 8, 1],
      ['bubbles', 'Bubble Count', 0, 200, 1],
      ['sway', 'Wobble', 0, 3, 0.05],
      ['depth', 'Depth', 0, 1, 0.02, true],
      ['bassPush', 'Bass Push', 0, 4, 0.05],
    ] }),
    V('grid', 'Retro Grid', 'Geometric', { settings: [
      ['horizon', 'Horizon Height', 0.15, 0.85, 0.01, true],
      ['rows', 'Horizontal Lines', 4, 60, 1],
      ['cols', 'Vertical Lines', 4, 80, 1],
      ['lineWidth', 'Line Width', 0.2, 4, 0.05],
      ['horizonGlow', 'Horizon Glow', 0, 2, 0.02],
      ['skyIntensity', 'Sky Intensity', 0, 1.5, 0.02],
      ['spectrumBars', 'Spectrum Response', 0, 3, 0.05],
      ['bassPush', 'Bass Push', 0, 6, 0.1],
    ] }),
    V('hexgrid', 'Honeycomb Grid', 'Geometric', { settings: [
      ['size', 'Cell Size', 0.4, 3, 0.05],
      ['gap', 'Cell Spacing', 0, 0.5, 0.01, true],
      ['spectrum', 'Spectrum Response', 0, 3, 0.05],
      ['wave', 'Centre Wave', 0, 2, 0.05],
      ['speed', 'Speed', 0.1, 3, 0.05],
      ['bassPush', 'Bass Push', 0, 4, 0.05],
    ] }),
    V('mosaic', 'Mosaic', 'Geometric', { settings: [
      ['cells', 'Cell Count', 6, 60, 1],
      ['jitter', 'Irregularity', 0, 1, 0.02, true],
      ['borders', 'Border Width', 0, 1, 0.02, true],
      ['response', 'Spectrum Response', 0, 3, 0.05],
      ['speed', 'Speed', 0.1, 3, 0.05],
      ['bassPush', 'Bass Push', 0, 4, 0.05],
    ] }),
    V('corridor', 'Corridor', 'Geometric', { settings: [
      ['rings', 'Ring Count', 6, 60, 1],
      ['speed', 'Travel Speed', 0.1, 4, 0.05],
      ['sides', 'Sides (0 = circle)', 0, 12, 1],
      ['twist', 'Twist', 0, 2, 0.05],
      ['lineWidth', 'Line Width', 0.2, 4, 0.05],
      ['bassPush', 'Bass Push', 0, 4, 0.05],
    ] }),
    V('spiral', 'Spiral', 'Geometric', { settings: [
      ['arms', 'Arm Count', 1, 12, 1],
      ['turns', 'Turns', 1, 10, 0.1],
      ['thickness', 'Thickness', 0.2, 3, 0.05],
      ['speed', 'Speed', 0.1, 3, 0.05],
      ['taper', 'Taper', 0, 1, 0.02, true],
      ['bassPush', 'Bass Push', 0, 4, 0.05],
    ] }),
    V('rings', 'Pulse Rings', 'Geometric', { settings: [
      ['rate', 'Ring Rate', 0.2, 10, 0.1],
      ['speed', 'Expansion Speed', 0.2, 4, 0.05],
      ['thickness', 'Thickness', 0.2, 4, 0.05],
      ['beatSpawn', 'Ring on Beat', 0, 3, 0.05],
      ['fade', 'Decay', 0.2, 3, 0.05],
    ] }),
    V('network', 'Network', 'Geometric', { settings: [
      ['nodes', 'Node Count', 8, 220, 2],
      ['linkDist', 'Link Distance', 0.04, 0.5, 0.01],
      ['nodeSize', 'Node Size', 0.2, 4, 0.05],
      ['lineWidth', 'Line Width', 0.2, 4, 0.05],
      ['speed', 'Movement Speed', 0.1, 4, 0.05],
      ['bassPush', 'Bass Push', 0, 4, 0.05],
    ] }),

    V('lowpoly', 'Low Poly', 'Geometric', { settings: [
      ['cells', 'Cell Count', 6, 40, 1],
      ['jitter', 'Irregularity', 0, 1, 0.02, true],
      ['shimmer', 'Shimmer', 0, 3, 0.05],
      ['relief', 'Surface Relief', 0, 2, 0.05],
      ['bassPush', 'Bass Push', 0, 4, 0.05],
    ] }),
    V('halftone', 'Halftone', 'Geometric', { settings: [
      ['cells', 'Dot Density', 12, 70, 1],
      ['angle', 'Grid Angle', 0, 1.57, 0.01],
      ['contrast', 'Contrast', 0.3, 3, 0.05],
      ['response', 'Spectrum Response', 0, 3, 0.05],
      ['bassPush', 'Bass Push', 0, 4, 0.05],
    ] }),
    V('cubes', 'Isometric Cubes', 'Geometric', { settings: [
      ['size', 'Cube Size', 0.4, 2.5, 0.05],
      ['wave', 'Wave', 0, 2, 0.05],
      ['pop', 'Kabarma', 0, 2, 0.05],
      ['bassPush', 'Bass Push', 0, 4, 0.05],
    ] }),
    V('starfield', 'Starfield', 'Atmosphere', { settings: [
      ['count', 'Star Count', 40, 1200, 10],
      ['size', 'Star Size', 0.3, 3, 0.05],
      ['trail', 'Motion Trail', 0, 3, 0.05],
      ['depth', 'Depth', 0.4, 2.5, 0.05],
      ['twinkle', 'Twinkle', 0, 1, 0.02, true],
      ['bassPush', 'Bass Push', 0, 6, 0.1],
    ] }),
    V('snow', 'Snow / Embers', 'Atmosphere', { settings: [
      ['count', 'Particle Count', 20, 900, 10],
      ['size', 'Size', 0.3, 3, 0.05],
      ['fall', 'Fall Speed', 0, 3, 0.05],
      ['sway', 'Wobble', 0, 3, 0.05],
      ['depth', 'Depth', 0.4, 2.5, 0.05],
      ['bassPush', 'Bass Push', 0, 4, 0.05],
    ] }),
    V('bokeh', 'Light Particles', 'Atmosphere', { settings: [
      ['count', 'Light Count', 4, 160, 1],
      ['size', 'Size', 0.2, 3, 0.05],
      ['sizeVar', 'Size Variation', 0, 2, 0.05],
      ['drift', 'Float', 0, 3, 0.05],
      ['pulse', 'Bass Pulse', 0, 2, 0.02],
      ['opacity', 'Opacity', 0.2, 2, 0.02],
    ] }),
    V('rain', 'Digital Rain', 'Atmosphere', { settings: [
      ['columns', 'Column Count', 10, 240, 2],
      ['speed', 'Fall Speed', 0.2, 4, 0.05],
      ['trail', 'Trail Length', 0.1, 3, 0.05],
      ['density', 'Density', 0.1, 1, 0.02, true],
      ['thickness', 'Thickness', 0.2, 3, 0.05],
      ['bassPush', 'Bass Push', 0, 4, 0.05],
    ] }),
    V('city', 'City', 'Atmosphere', { settings: [
      ['buildings', 'Building Count', 8, 80, 1],
      ['height', 'Building Height', 0.3, 2, 0.05],
      ['windows', 'Window Density', 0, 2, 0.05],
      ['skyGlow', 'Sky Glow', 0, 2, 0.02],
      ['parallax', 'Layer Parallax', 0, 3, 0.05],
      ['bassPush', 'Bass Push', 0, 4, 0.05],
    ] }),

    V('clouds', 'Clouds', 'Atmosphere', { settings: [
      ['scale', 'Pattern Scale', 0.3, 3, 0.05],
      ['cover', 'Cloud Cover', 0, 1, 0.02, true],
      ['drift', 'Drift', 0, 3, 0.05],
      ['softness', 'Edge Softness', 0.2, 2, 0.05],
      ['bassPush', 'Bass Push', 0, 4, 0.05],
    ] }),
    V('spotlights', 'Stage Lights', 'Atmosphere', { settings: [
      ['beams', 'Beam Count', 2, 10, 1],
      ['spread', 'Beam Width', 0.2, 2, 0.05],
      ['sweep', 'Sweep', 0, 2, 0.05],
      ['haze', 'Mist', 0, 1, 0.02, true],
      ['bassPush', 'Bass Push', 0, 4, 0.05],
    ] }),
    V('fireflies', 'Fireflies', 'Atmosphere', { settings: [
      ['count', 'Firefly Count', 0, 200, 1],
      ['size', 'Size', 0.4, 3, 0.05],
      ['drift', 'Float', 0, 3, 0.05],
      ['sync', 'Beat Sync', 0, 1, 0.02, true],
      ['bassPush', 'Bass Push', 0, 4, 0.05],
    ] }),
    V('storm', 'Storm', 'Atmosphere', { settings: [
      ['cover', 'Cloud Cover', 0, 1, 0.02, true],
      ['rain', 'Rain', 0, 2, 0.05],
      ['flash', 'Lightning Brightness', 0, 2, 0.05],
      ['bassPush', 'Bass Push', 0, 4, 0.05],
    ] }),
    V('liquid', 'Liquid Metal', 'Generative Grounds', { settings: [
      ['bands', 'Band Count', 2, 16, 1],
      ['warp', 'Warp', 0.3, 3, 0.05],
      ['sharp', 'Sharpness', 0, 1, 0.02, true],
    ] }),
    V('plasma', 'Plasma', 'Generative Grounds', { settings: [
      ['scale', 'Pattern Scale', 0.3, 3, 0.05],
      ['swirl', 'Vortex', 0, 3, 0.05],
    ] }),
    V('caustics', 'Caustics', 'Generative Grounds', { settings: [
      ['scale', 'Pattern Scale', 0.3, 3, 0.05],
      ['sharp', 'Sharpness', 0, 2, 0.05],
    ] }),
    V('ribbons', 'Ribbons', 'Generative Grounds', { settings: [
      ['count', 'Ribbon Count', 2, 16, 1],
      ['width', 'Ribbon Width', 0.3, 3, 0.05],
      ['wave', 'Undulation', 0, 3, 0.05],
    ] }),
    V('contours', 'Contours', 'Generative Grounds', { settings: [
      ['lines', 'Line Count', 6, 60, 1],
      ['scale', 'Pattern Scale', 0.3, 3, 0.05],
      ['drift', 'Drift', 0, 3, 0.05],
    ] }),
    V('wavefield', 'Wave Field', 'Generative Grounds', { settings: [
      ['depth', 'Row Count', 6, 60, 1],
      ['amp', 'Amplitude', 0.2, 3, 0.05],
      ['spacing', 'Line Gap', 0.6, 1.4, 0.02],
    ] }),
    V('embers', 'Embers', 'Generative Grounds', { settings: [
      ['drift', 'Rise Speed', 0, 3, 0.05],
      ['size', 'Size', 0.3, 3, 0.05],
      ['glowAmt', 'Glow', 0.2, 3, 0.05],
    ] }),
    V('sand', 'Sand', 'Generative Grounds', { settings: [
      ['flow', 'Flow Speed', 0, 3, 0.05],
      ['layers', 'Layer Count', 2, 10, 1],
      ['grain', 'Grain Size', 0.4, 3, 0.05],
    ] }),
    V('stained', 'Stained Glass', 'Generative Grounds', { settings: [
      ['count', 'Pane Count', 12, 120, 1],
      ['lead', 'Lead Lines', 0, 1.2, 0.02],
      ['glowAmt', 'Glow', 0, 3, 0.05],
    ] }),
    V('circuit', 'Circuit Board', 'Generative Grounds', { settings: [
      ['count', 'Trace Count', 8, 90, 1],
      ['pulse', 'Signal Size', 0.2, 3, 0.05],
      ['thickness', 'Trace Width', 0.3, 3, 0.05],
    ] }),
    V('prism', 'Prism', 'Generative Grounds', { settings: [
      ['slices', 'Slice Count', 3, 36, 1],
      ['depth', 'Depth', 0.2, 1.5, 0.05],
      ['spin', 'Spin Speed', 0, 3, 0.05],
    ] }),
    V('globe', 'Globe Mesh', 'Generative Grounds', { settings: [
      ['tilt', 'Tilt', -1.2, 1.2, 0.02],
      ['links', 'Links', 0, 2, 0.05],
      ['size', 'Point Size', 0.3, 3, 0.05],
    ] }),
    V('wireframe', 'Wire Tunnel', 'Generative Grounds', { settings: [
      ['rings', 'Ring Count', 6, 40, 1],
      ['sides', 'Sides', 3, 24, 1],
      ['speed', 'Speed', 0.1, 3, 0.05],
    ] }),
    V('hexpulse', 'Hex Pulse', 'Generative Grounds', { settings: [
      ['size', 'Cell Size', 0.4, 3, 0.05],
      ['gap', 'Cell Spacing', 0.8, 2, 0.02],
      ['wave', 'Wave Frequency', 0.2, 3, 0.05],
    ] }),

    V('mirror', 'Mirror Pattern', 'Generative Grounds', { settings: [
      ['segments', 'Slice Count', 3, 16, 1],
      ['scale', 'Pattern Scale', 0.3, 3, 0.05],
      ['swirl', 'Vortex', 0, 3, 0.05],
      ['bassPush', 'Bass Push', 0, 4, 0.05],
    ] }),
    V('solid', 'Solid Color', 'Other'),
    V('custom', 'Studio', 'Other', { cycle: false }),
  ];

  const listOf = (kind) => (kind === 'background' ? BACKGROUNDS : VISUALIZERS);

  function get(kind, id) {
    return listOf(kind).find((m) => m.id === id) || null;
  }
  function label(kind, id) {
    const m = get(kind, id);
    return m ? m.label : String(id || '');
  }
  function ids(kind, flag) {
    return listOf(kind).filter((m) => !flag || m[flag]).map((m) => m.id);
  }
  function is(kind, id, flag) {
    const m = get(kind, id);
    return !!(m && m[flag]);
  }
  // Auto-roamers (Auto VJ, shortcut loop)
  function cycleIds(kind) {
    return listOf(kind).filter((m) => m.cycle !== false).map((m) => m.id);
  }
  // Grouped type selector of the panel: { value, label } between { group } headings.
  function options(kind) {
    const out = [];
    let g = null;
    for (const m of listOf(kind)) {
      if (m.group !== g) { g = m.group; out.push({ group: g }); }
      out.push({ value: m.id, label: m.label });
    }
    return out;
  }
  // Layer type list: [id, name] pairs
  function layerPairs(kind) {
    return listOf(kind).filter((m) => m.layer !== false).map((m) => [m.id, m.label]);
  }

  // Background's own settings (or empty list)
  function settingsOf(kind, id) {
    const m = get(kind, id);
    return (m && m.settings) || [];
  }

  const api = { VISUALIZERS, BACKGROUNDS, get, label, ids, is, cycleIds, options, layerPairs, settingsOf };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.SVModeCatalog = api;
})();
