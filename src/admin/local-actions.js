/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
// Phase: local scene/clip actions only; no MIDI, OSC, discovery or transport.
(function () {
  const P = () => window.SVPanel;
  const TARGETS = [
    { path: 'audio.sensitivity', label: 'Audio · Sensitivity', min: 0.2, max: 4 },
    { path: 'audio.smoothing', label: 'Audio · Smoothing', min: 0, max: 0.95 },
    { path: 'audio.bassBoost', label: 'Audio · Bass Boost', min: 1, max: 4 },
    { path: 'visualizer.sensitivity', label: 'Visualizer · Sensitivity', min: 0.3, max: 3 },
    { path: 'visualizer.glow', label: 'Visualizer · Glow', min: 0, max: 1 },
    { path: 'visualizer.barCount', label: 'Visualizer · Bar Count', min: 16, max: 160, int: true },
    { path: 'visualizer.gap', label: 'Visualizer · Bar Gap', min: 0, max: 0.8 },
    { path: 'visualizer.lineWidth', label: 'Visualizer · Line Width', min: 1, max: 12 },
    { path: 'visualizer.thickness', label: 'Visualizer · Amplitude', min: 0.1, max: 1 },
    { path: 'visualizer.trailHeight', label: 'Visualizer · Height', min: 0.4, max: 3 },
    { path: 'background.gradient.speed', label: 'Background · Flow Speed', min: 0, max: 2 },
    { path: 'background.gradient.audioReactivity', label: 'Background · Audio Reactivity', min: 0, max: 2 },
    { path: 'background.gradient.brightness', label: 'Background · Brightness', min: 0.4, max: 1.6 },
    { path: 'background.gradient.audioHue', label: 'Background · Hue Shift', min: 0, max: 1 },
    { path: 'background.gradient.vignette', label: 'Background · Vignette', min: 0, max: 1 },
    { path: 'logo.opacity', label: 'Logo · Opacity', min: 0, max: 1 },
    { path: 'logo.scale', label: 'Logo · Size', min: 0.05, max: 0.6 },
    { path: 'feedback.zoom', label: 'Feedback · Zoom', min: 0.94, max: 1.08 },
    { path: 'feedback.decay', label: 'Feedback · Decay', min: 0.7, max: 0.999 },
    { path: 'feedback.warp', label: 'Feedback · Warp', min: 0, max: 2 },
    { path: 'feedback.rotate', label: 'Feedback · Rotation', min: -1, max: 1 },
    { path: 'media.opacity', label: 'Media · Opacity', min: 0, max: 1 },
    { path: 'media.kaleido', label: 'Media · Kaleidoscope', min: 0, max: 12, int: true },
    /* MilkDrop (#570): parameter ranges match the panel sliders. */
    { path: 'milkdrop.blendTime', label: 'MilkDrop · Preset Transition', min: 0, max: 5 },
    { path: 'milkdrop.autoNext', label: 'MilkDrop · Auto Advance', min: 0, max: 120, int: true },
    { path: 'milkdrop.autoNextRand', label: 'MilkDrop · Random Spread', min: 0, max: 30, int: true },
    { path: 'milkdrop.hardCutThreshold', label: 'MilkDrop · Hard Cut Threshold', min: 1, max: 6 },
    /* Mesh density and internal resolution use the same discrete values as the panel. Bucket continuous controller input to avoid rebuilding meshes or framebuffers for every intermediate value. */
    { path: 'milkdrop.mesh', label: 'MilkDrop · Mesh Density', steps: [24, 32, 48, 64, 96, 128] },
    { path: 'milkdrop.renderScale', label: 'MilkDrop · Internal Resolution', steps: [0.75, 1, 1.5, 2] },
    { action: 'nextVisualizer', label: 'Action · Next Visualizer' },
    { action: 'prevVisualizer', label: 'Action · Previous Visualizer' },
    { action: 'nextBackground', label: 'Action · Next Background' },
    { action: 'nextScene', label: 'Action · Next Scene' },
    { action: 'nextPalette', label: 'Action · Next Color Preset' },
    { action: 'blackout', label: 'Action · Blackout (toggle)' },
    { action: 'tlPlay', label: 'Timeline · Play' },
    { action: 'tlPause', label: 'Timeline · Pause' },
    { action: 'tlStop', label: 'Timeline · Stop and Rewind' },
    { action: 'tlNextMarker', label: 'Timeline · Next Marker' },
    { action: 'tlPrevMarker', label: 'Timeline · Previous Marker' },
    { action: 'deckStopAll', label: 'Deck · Stop All' },
    /* MilkDrop actions use the same act path as milkdrop-panel.js, preserving history, weighted ratings and lock behaviour. */
    { action: 'mdNext', label: 'MilkDrop · Next Preset' },
    { action: 'mdPrev', label: 'MilkDrop · Previous Preset' },
    { action: 'mdRandom', label: 'MilkDrop · Random Preset' },
    { action: 'mdCut', label: 'MilkDrop · Cut Now (no blend)' },
    { action: 'mdLock', label: 'MilkDrop · Lock (toggle)' },
    { action: 'mdRateUp', label: 'MilkDrop · Rating Up' },
    { action: 'mdRateDown', label: 'MilkDrop · Rating Down' },
    // Toggle the currently displayed preset in favourites (#576).
    { action: 'mdFavorite', label: 'MilkDrop · Favourite (on/off)' },
    /* Sprites (#577): spriteTargets adds launch targets from each INI sprite; the three removal actions are fixed. */
    { action: 'mdSpriteNewest', label: 'MilkDrop · Sprite: Remove Newest' },
    { action: 'mdSpriteOldest', label: 'MilkDrop · Sprite: Remove Oldest' },
    { action: 'mdSpriteAll', label: 'MilkDrop · Sprite: Remove All' },
  ];

  const MC = () => window.SVModeCatalog;
  const VIS_CYCLE = MC().cycleIds('visualizer');
  const BG_CYCLE = MC().cycleIds('background');
  const T = (s) => window.SVI18n && window.SVI18n.t ? window.SVI18n.t(s) : s;
  function deckTargets() {
    const out = [];
    const cfg = P() && P().cfg();
    const cd = cfg && cfg.clipdeck;
    if (!cd || !cd.enabled || !window.SVClipDeck) return out;
    const list = Array.isArray(cd.decks) ? cd.decks : [];
    for (const spec of list) {
      const deck = window.SVClipDeck.makeDeck(spec);
      const named = new Set();
      for (const slot of window.SVClipDeck.slotList(deck)) {
        out.push({
          action: 'deckSlot:' + deck.id + ':' + slot.row + ':' + slot.col,
          label: 'Deste · ' + (slot.name || slot.ref || T('Slot')) + ' (' + (slot.row + 1) + '×' + (slot.col + 1) + ')',
        });
        if (!named.has(slot.row)) {
          named.add(slot.row);
          out.push({
            action: 'deckRow:' + deck.id + ':' + slot.row,
            label: 'Deste · ' + T('Row') + ' ' + (deck.rowNames[slot.row] || slot.row + 1),
          });
        }
      }
    }
    return out;
  }

  function spriteTargets() {
    const mp = window.SVMilkdropPanel;
    return mp && mp.spriteTargets ? mp.spriteTargets() : [];
  }

  function allTargets() {
    return TARGETS.concat(deckTargets(), spriteTargets());
  }

  function stackLive(cfg) {
    const L = window.SVLayers;
    return !!(L && L.stackOn && L.currentType && L.stackOn(cfg));
  }

  function runAction(action, cfg) {
    if (action === 'nextVisualizer' || action === 'prevVisualizer') {
      const stack = stackLive(cfg);
      const cur = stack ? window.SVLayers.currentType(cfg, 'visualizer') : cfg.visualizer.type;
      const i = VIS_CYCLE.indexOf(cur);
      const d = action === 'nextVisualizer' ? 1 : -1;
      const next = VIS_CYCLE[(i + d + VIS_CYCLE.length) % VIS_CYCLE.length];
      if (stack) window.SVLayers.adoptVisualizer(cfg, { type: next });
      else cfg.visualizer.type = next;
    } else if (action === 'nextBackground') {
      const stack = stackLive(cfg);
      const cur = stack ? window.SVLayers.currentType(cfg, 'background') : cfg.background.type;
      const i = BG_CYCLE.indexOf(cur);
      const next = BG_CYCLE[(i + 1) % BG_CYCLE.length];
      if (stack) window.SVLayers.adoptBackground(cfg, { type: next });
      else cfg.background.type = next;
    } else if (action === 'nextScene') {
      const list = cfg.scenes || [];
      if (!list.length) return false;
      const idx = (runAction._scene = ((runAction._scene || 0) + 1) % list.length);
      /* Use the same scene application path as the panel. Preserve transparent background and blackout; copying scene fields separately used to rebuild a transparent output as opaque. */
      if (P() && P().applyScene && list[idx].id) {
        P().applyScene(list[idx].id);
        return true;
      }
      const data = list[idx].data || {};
      const bg = cfg.background || {};
      const keep = { transparent: !!bg.transparent, transparentKey: bg.transparentKey, coverTaskbar: bg.coverTaskbar };
      const SCENE_KEYS = ['background', 'visualizer', 'layers', 'layerStack', 'layerGroups', 'crossfade', 'geometry', 'postfx', 'logo', 'images', 'media', 'text', 'modulation', 'transition', 'custom', 'milkdrop', 'feedback'];
      for (const key of SCENE_KEYS) {
        if (data[key] !== undefined) cfg[key] = JSON.parse(JSON.stringify(data[key]));
      }
      if (cfg.background) {
        cfg.background.transparent = keep.transparent;
        if (keep.transparentKey != null) cfg.background.transparentKey = keep.transparentKey;
        if (keep.coverTaskbar != null) cfg.background.coverTaskbar = !!keep.coverTaskbar;
      }
    } else if (action === 'nextPalette') {
      const list = (window.SV.GRADIENT_PRESETS || []).concat(cfg.userPresets || []);
      if (!list.length) return;
      const idx = (runAction._pal = ((runAction._pal || 0) + 1) % list.length);
      cfg.background.gradient.colors = list[idx].colors.slice();
    } else if (action === 'blackout') {
      if (P().toggleBlackout) {
        P().toggleBlackout();
      }
    } else if (action.indexOf('tl') === 0) {
      runTimeline(action);
    } else if (action.indexOf('deck') === 0) {
      runDeck(action, cfg);
    } else if (action.indexOf('md') === 0) {
      const mp = window.SVMilkdropPanel;
      if (mp && mp.act) mp.act(action.slice(2));
    }
  }

  function runTimeline(action) {
    const tp = window.SVTimelinePanel;
    if (!tp || !tp.transport) return;
    const tr = tp.transport();
    if (action === 'tlPlay') tp.play();
    else if (action === 'tlPause') tp.pause();
    else if (action === 'tlStop') tp.stop();
    else if (action === 'tlNextMarker') {
      const m = window.SVTimeline.markerAfter(tr.tl, tr.time);
      if (m) tp.seek(m.t);
    } else if (action === 'tlPrevMarker') {
      const m = window.SVTimeline.markerBefore(tr.tl, tr.time);
      tp.seek(m ? m.t : 0);
    }
  }

  function runDeck(action, cfg) {
    const dp = window.SVClipDeckPanel;
    if (!dp || !dp.engine || !cfg.clipdeck || !cfg.clipdeck.enabled) return;
    const e = dp.engine();
    const tp = window.SVTimelinePanel;
    const now = tp && tp.transport ? tp.transport().time : 0;
    const tempo = tp && tp.transport ? tp.transport().tl.tempo : window.SVTimeline.makeTempoMap([{ t: 0, bpm: 120 }]);
    if (action === 'deckStopAll') { e.stopAll(); return; }
    const parts = action.split(':');
    if (parts[0] === 'deckSlot' && parts.length === 4) {
      e.launch(parts[1], Number(parts[2]), Number(parts[3]), now, tempo);
    } else if (parts[0] === 'deckRow' && parts.length === 3) {
      e.launchRow(parts[1], Number(parts[2]), now, tempo);
    }
    if (tp) tp.start();
  }

  window.SVLocalActions = { allTargets, runAction };
})();
