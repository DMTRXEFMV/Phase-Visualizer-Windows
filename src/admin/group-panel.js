/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Layer groups and A/B traversal.

   When a scene expands to ten layers, applying individual faders is useless;
   You want to reduce the "background layers" and "front layers" together. group
   its name is kept in the layer itself, fader is here.

   Groups "A" and "B" special: fader between them classic VJ crossover
   and uses equal power curve — transition in linear mixture
   In the middle, the total brightness decreases and the image becomes dimmer. */
(function () {
  const P = () => window.SVPanel;
  const SP = () => window.SVScenePanels;

  // Collect band names mentioned in the scene
  function usedGroups(cfg) {
    const out = [];
    for (const l of (Array.isArray(cfg.layers) ? cfg.layers : [])) {
      const g = l && l.group;
      if (g && out.indexOf(g) < 0) out.push(g);
    }
    for (const g of Object.keys(cfg.layerGroups || {})) if (out.indexOf(g) < 0) out.push(g);
    return out.sort();
  }

  function panel() {
    const el = P().el;
    const cfg = P().cfg();
    cfg.layerGroups = cfg.layerGroups || {};
    cfg.crossfade = cfg.crossfade || window.SV.defaultConfig().crossfade;
    const rerender = () => P().apply();
    const nodes = [];

    // ------------------------------------------------------- A/B fader
    const x = cfg.crossfade;
    const hasA = (cfg.layers || []).some((l) => l && l.group === 'A');
    const hasB = (cfg.layers || []).some((l) => l && l.group === 'B');

    nodes.push(SP().miniToggle('A/B Crossfade Enabled', () => x.enabled !== false, (v) => { x.enabled = v; }, rerender));
    if (x.enabled !== false) {
      const val = el('span', { class: 'xf-val', text: label(x.value) });
      const slider = el('input', {
        type: 'range', min: 0, max: 1, step: 0.005, value: x.value == null ? 0 : x.value,
        class: 'xf-slider',
        oninput: (e) => {
          x.value = parseFloat(e.target.value);
          val.textContent = label(x.value);
          P().push(false);
        },
      });
      nodes.push(el('div', { class: 'ctrl xf-box' }, [
        el('div', { class: 'row' }, [
          el('span', { class: 'xf-tag' + (hasA ? '' : ' dim'), text: 'A' }),
          val,
          el('span', { class: 'xf-tag' + (hasB ? '' : ' dim'), text: 'B' }),
        ]),
        slider,
        el('div', { class: 'row' }, [
          el('button', { class: 'btn ghost tiny', type: 'button', icon: 'chevron-left', text: 'A', onclick: () => { x.value = 0; rerender(); } }),
          el('button', { class: 'btn ghost tiny', type: 'button', text: 'Mid', onclick: () => { x.value = 0.5; rerender(); } }),
          el('button', { class: 'btn ghost tiny', type: 'button', text: 'B', onclick: () => { x.value = 1; rerender(); } }, [el('span', { class: 'svi-after', icon: 'chevron-right' })]),
        ]),
      ]));
      if (!hasA && !hasB) {
        nodes.push(el('div', { class: 'studio-note dim-hint', text: 'The fader trades off layers assigned to the "A" and "B" groups. Put A or B in the Group & Fader section of a layer card.' }));
      }
    }

    // ------------------------------------------------------- group faders
    const groups = usedGroups(cfg);
    if (!groups.length) {
      nodes.push(el('div', { class: 'studio-note', text: 'No groups yet. Type a group name in the Group & Fader section of a layer card.' }));
      return el('div', { class: 'grp-panel' }, nodes);
    }

    for (const name of groups) {
      const g = cfg.layerGroups[name] || (cfg.layerGroups[name] = { opacity: 1, muted: false });
      const count = (cfg.layers || []).filter((l) => l && l.group === name).length;
      nodes.push(el('div', { class: 'grp-item' }, [
        el('div', { class: 'row' }, [
          el('span', { class: 'item-title', translate: 'no', text: name }),
          el('span', { class: 'grp-count', text: count + ' layer' }),
          el('button', {
            class: 'btn ghost tiny' + (g.muted ? ' on mute' : ''),
            type: 'button', text: 'M', title: 'Mute group',
            onclick: () => { g.muted = !g.muted; rerender(); },
          }),
        ]),
        SP().miniSlider('Fader', () => (g.opacity == null ? 1 : g.opacity), (v) => { g.opacity = v; }, {
          min: 0, max: 1, step: 0.005, percent: true,
        }),
      ]));
    }

    nodes.push(el('div', { class: 'studio-note dim-hint', text: 'The group fader multiplies layer opacity; the layer keeps its own setting.' }));
    return el('div', { class: 'grp-panel' }, nodes);
  }

  function label(v) {
    const k = Math.round((v == null ? 0 : v) * 100);
    return k === 0 ? 'A' : k === 100 ? 'B' : k + '%';
  }

  window.SVGroupPanel = { panel };
})();
