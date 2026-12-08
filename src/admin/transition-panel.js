/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Scene transition panel.

   Transition only works when SCENE changes: mode, background, Studio preset,
   when the palette or layer structure changes. Dragging a slider toggle
   does not initialize — if it did, the panel would become unusable.

   Everything the panel offers can be turned off: the stage with the top switch off
   The change is instantaneous as before. */
(function () {
  const P = () => window.SVPanel;
  const SP = () => window.SVScenePanels;

  const EASE_LABELS = [
    ['linear', 'Linear'],
    ['smooth', 'Eased'],
    ['easeIn', 'Ease In'],
    ['easeOut', 'Ease Out'],
    ['easeInOut', 'Ease In-Out'],
    ['snap', 'Snap'],
  ];

  const UNIT_LABELS = [['seconds', 'Seconds'], ['beats', 'Beats']];

  function panel() {
    const el = P().el;
    const cfg = P().cfg();
    const tr = cfg.transition || (cfg.transition = window.SV.defaultConfig().transition);
    const T = window.SVTransition;
    const rerender = () => P().apply();
    const nodes = [];
    nodes.push(el('div', {class:'studio-note phase-transition-help',text:'A scene is the image composed of the background, visualizations and other layers. A transition blends this image when you choose a scene, effect or colour theme, or change the layer structure. Changing songs alone does not trigger it. The controls below set its style and duration.'}));

    nodes.push(SP().miniToggle('Transitions Enabled', () => tr.enabled !== false, (v) => { tr.enabled = v; }, rerender));

    if (tr.enabled === false) {
      nodes.push(el('div', { class: 'studio-note dim-hint', text: 'Transitions are off: scene changes happen instantly.' }));
      return el('div', { class: 'tr-panel' }, nodes);
    }

    if (!T) {
      nodes.push(el('div', { class: 'studio-note', text: 'The transition engine could not be loaded.' }));
      return el('div', { class: 'tr-panel' }, nodes);
    }

    // ------------------------------------------------------------- type
    const opts = T.TRANSITION_IDS.map((id) => ({ value: id, label: T.TRANSITIONS[id].label }));
    nodes.push(P().segment('Type', 'transition.type', opts, { rebuild: true }));

    // --------------------------------------------------------------- duration/curve
    nodes.push(SP().miniSelect('Duration Unit', UNIT_LABELS, () => tr.unit || 'seconds', (v) => { tr.unit = v; }, rerender));
    if (tr.unit === 'beats') {
      nodes.push(SP().miniSlider('Duration', () => (tr.duration == null ? 2 : tr.duration), (v) => { tr.duration = v; }, {
        min: 0.25, max: 16, step: 0.25, fmt: (v) => (+v).toFixed(2) + ' beats',
      }));
      nodes.push(el('div', { class: 'studio-note dim-hint', text: 'A duration in beats is read from the tempo engine, so the transition lands with the music.' }));
    } else {
      nodes.push(SP().miniSlider('Duration', () => (tr.duration == null ? 0.7 : tr.duration), (v) => { tr.duration = v; }, {
        min: 0.05, max: 5, step: 0.05, fmt: (v) => (+v).toFixed(2) + ' s',
      }));
    }
    nodes.push(SP().miniSelect('Easing', EASE_LABELS, () => tr.ease || 'smooth', (v) => { tr.ease = v; }));

    // ------------------------------------------------- type-specific parameters
    const def = T.TRANSITIONS[tr.type];
    if (def && def.params && def.params.length) {
      tr.params = tr.params || {};
      const kids = [];
      for (const p of def.params) {
        if (tr.params[p.name] == null) tr.params[p.name] = p.default;
        if (p.step >= 1 && p.max - p.min <= 1) {
          // Bistable parameters (e.g. "vertical") are more read as switches
          kids.push(SP().miniToggle(p.label, () => !!tr.params[p.name], (v) => { tr.params[p.name] = v ? 1 : 0; }));
        } else {
          kids.push(SP().miniSlider(p.label, () => tr.params[p.name], (v) => { tr.params[p.name] = v; }, {
            min: p.min, max: p.max, step: p.step,
            fmt: (v) => (p.step >= 1 ? String(Math.round(v)) : (+v).toFixed(2)),
          }));
        }
      }
      nodes.push(el('div', { class: 'tr-params' }, kids));
    }

    // ------------------------------------------------------------------ blackout transition
    const BLACKOUT_OPTS = [
      ['crossfade', 'Crossfade (Smooth Blackout)'],
      ['cut', 'Instant Cut (No Animation)'],
      ['dissolve', 'Dissolve'],
    ];
    nodes.push(el('div', { class: 'studio-subheading', text: 'Blackout Transition' }));
    nodes.push(SP().miniSelect('Blackout Animation', BLACKOUT_OPTS, () => tr.blackoutType || 'crossfade', (v) => { tr.blackoutType = v; }, rerender));
    if ((tr.blackoutType || 'crossfade') !== 'cut') {
      nodes.push(SP().miniSlider('Blackout Duration', () => (tr.blackoutDuration == null ? 0.4 : tr.blackoutDuration), (v) => { tr.blackoutDuration = v; }, {
        min: 0.05, max: 2, step: 0.05, fmt: (v) => (+v).toFixed(2) + ' s',
      }));
    }

    // ------------------------------------------------------------- deneme
    nodes.push(el('div', { class: 'row' }, [
      el('button', {
        class: 'btn', type: 'button', icon: 'play', text: 'Preview Transition',
        title: 'Plays the transition once by swapping the scene with itself',
        onclick: () => {
          /* Layer to trigger transition without actually changing the scene
             we say directly to the stack. User selected settings
             This is the fastest way to see; It works without breaking the scene. */
          const prev = window.SVPreview;
          const stack = prev && prev.stack && prev.stack();
          if (!stack) { P().toast('The preview is not ready.'); return; }
          const cfg = P().cfg();
          stack.beginTransition(window.SV.clone(cfg), {
            type: tr.type,
            duration: window.SVTransition.durationSeconds(cfg, stack.bpm || 0),
            opts: tr.params || {},
            ease: tr.ease,
          });
          stack.setConfig(cfg);
        },
      }),
    ]));

    nodes.push(el('div', {
      class: 'studio-note dim-hint',
      text: 'A transition only runs when the scene changes (mode, background, preset, palette or layer structure). Moving a slider does not start one.',
    }));

    return el('div', { class: 'tr-panel' }, nodes);
  }

  window.SVTransitionPanel = { panel };
})();
