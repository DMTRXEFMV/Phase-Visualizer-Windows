/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Modulation matrix panel.

   Three parts:
     Macros — eight nameable buttons; each multiple
                     can continue routing at the same time
     Generators — LFOs, envelope followers, random generator
     Redirects— source → destination links with live value indicator

   The target list is generated LIVE from configuration: add an effect to the effect chain
   its parameters when added, when the formula changes in 3D geometry
   The formula's own parameters appear immediately as targets. a fixed list
   keeping it, the engine would inevitably wear out as it grew. */
(function () {
  const P = () => window.SVPanel;
  const SP = () => window.SVScenePanels;

  // ==========================================================================
  // Target catalog — collects numeric leaves in the configuration
  // ==========================================================================

  /* Numerical fields under these roots can be targets. Configuration
     Instead of scanning the whole thing, we're being selective: "display ID" or "port
     Fields that are numeric but meaningless to modulate, such as "number", complete the list.
     it would pollute. */
  const ROOTS = [
    { path: 'visualizer', label: 'Visualizer', skip: ['barCount', 'minFreq', 'maxFreq'] },
    { path: 'background', label: 'Background', skip: [] },
    { path: 'geometry', label: '3D Geometry', skip: ['attractorPoints'] },
    { path: 'logo', label: 'Logo', skip: [] },
    { path: 'images', label: 'Visual Objects', skip: ['count'] },
    { path: 'audio', label: 'Audio', skip: [] },
    { path: 'lighting', label: 'Lighting', skip: [] },
  ];

  // Human-readable names of frequently used fields. One not on the list
  // The field appears with its raw key—the panel is not corrupted when a new field is added.
  const FIELD_LABELS = {
    glow: 'Glow', opacity: 'Opacity', thickness: 'Thickness', gap: 'Gap',
    sensitivity: 'Sensitivity', lineWidth: 'Line Width', trailHeight: 'Height', smoothing: 'Smoothing',
    speed: 'Speed', bright: 'Brightness', react: 'Reaction', scale: 'Scale', rotate: 'Rotation',
    spin: 'Spin Speed', tilt: 'Tilt', zoom: 'Zoom', deform: 'Deformation',
    alpha: 'Opacity', pointSize: 'Point Size', resolution: 'Resolution',
    cameraAudio: 'Bass → Camera', pulse: 'Pulse', x: 'Horizontal', y: 'Vertical',
    bassBoost: 'Bass Boost', strength: 'Intensity', amount: 'Amount', size: 'Size',
    attractorStep: 'Integration Step', hueShift: 'Hue Shift', saturation: 'Saturation',
  };
  const fieldLabel = (k) => FIELD_LABELS[k] || k;

  // Collect numeric leaves of an object (up to two levels deep)
  function collect(obj, base, out, group, skip, depth) {
    if (!obj || typeof obj !== 'object' || depth > 2) return;
    for (const k of Object.keys(obj)) {
      if (skip && skip.indexOf(k) >= 0) continue;
      const v = obj[k];
      const path = base + '.' + k;
      if (typeof v === 'number' && isFinite(v)) {
        out.push({ path, label: fieldLabel(k), group });
      } else if (v && typeof v === 'object' && !Array.isArray(v)) {
        collect(v, path, out, group, skip, depth + 1);
      }
    }
  }

  function targetCatalog(cfg) {
    const out = [];
    for (const r of ROOTS) {
      collect(cfg[r.path], r.path, out, r.label, r.skip, 1);
    }
    // Effect chain: each effect owns its parameters.
    const fx = Array.isArray(cfg.postfx) ? cfg.postfx : [];
    const defs = (window.SVPostFX && window.SVPostFX.EFFECTS) || {};
    fx.forEach((f, i) => {
      const def = defs[f.type];
      if (!def) return;
      out.push({ path: 'postfx.' + i + '.opacity', label: 'Blend', group: (i + 1) + '. ' + def.label });
      for (const p of def.params || []) {
        out.push({
          path: 'postfx.' + i + '.params.' + p.name,
          label: p.label || p.name,
          group: (i + 1) + '. ' + def.label,
          min: p.min, max: p.max,
        });
      }
    });
    // Layers: opacity and transformation
    const layers = Array.isArray(cfg.layers) ? cfg.layers : [];
    layers.forEach((l, i) => {
      const g = 'Layer ' + (i + 1) + (l.name ? ' · ' + l.name : '');
      out.push({ path: 'layers.' + i + '.opacity', label: 'Opacity', group: g, min: 0, max: 1 });
      out.push({ path: 'layers.' + i + '.transform.scale', label: 'Scale', group: g, min: 0.2, max: 3 });
      out.push({ path: 'layers.' + i + '.transform.rotate', label: 'Rotation', group: g, min: -180, max: 180 });
      out.push({ path: 'layers.' + i + '.transform.x', label: 'Horizontal', group: g, min: -1, max: 1 });
      out.push({ path: 'layers.' + i + '.transform.y', label: 'Vertical', group: g, min: -1, max: 1 });
    });
    return out;
  }

  // Reasonable slider range of the target: from there if it is in the catalog, otherwise it is available
  // derived from value
  function rangeFor(cat, path, current) {
    const hit = cat.find((c) => c.path === path);
    if (hit && hit.min != null && hit.max != null) return [hit.min, hit.max];
    const v = typeof current === 'number' ? current : 1;
    if (v >= 0 && v <= 1) return [0, 1];
    const span = Math.max(1, Math.abs(v) * 2);
    return [v - span, v + span];
  }

  // ==========================================================================
  // Panel
  // ==========================================================================
  const SHAPE_LABELS = [
    ['sine', 'Sine'], ['triangle', 'Triangle'], ['sawUp', 'Saw ↑'], ['sawDown', 'Saw ↓'],
    ['square', 'Square'], ['pulse', 'Pulse'], ['stepRandom', 'Random (stepped)'],
    ['smoothRandom', 'Random (smooth)'],
  ];
  const CURVE_LABELS = [
    ['linear', 'Linear'], ['exp', 'Exponential'], ['exp3', 'Exponential (strong)'], ['log', 'Logarithmic'],
    ['scurve', 'S-Curve'], ['ease', 'Eased'], ['abs', 'Absolute'],
  ];
  const MODE_LABELS = [['set', 'Set Value'], ['add', 'Add'], ['mul', 'Multiply']];
  const BAND_LABELS = [['bass', 'Bass'], ['mid', 'Mid'], ['treble', 'Treble'], ['level', 'Overall']];

  let meterTimer = 0;
  const meters = []; // { el, source }

  function newRoute(cfg) {
    return {
      id: 'md_' + Math.random().toString(36).slice(2, 8),
      enabled: true,
      source: 'bass',
      target: '',
      min: 0, max: 1,
      mode: 'set',
      curve: 'linear',
      amount: 1,
      smooth: 0,
      steps: 0,
      invert: false,
    };
  }

  function panel() {
    const el = P().el;
    const cfg = P().cfg();
    const m = cfg.modulation || (cfg.modulation = window.SV.defaultConfig().modulation);
    const rerender = () => P().apply();
    const nodes = [];
    meters.length = 0;

    nodes.push(SP().miniToggle('Modulation Enabled', () => m.enabled !== false, (v) => { m.enabled = v; }));

    // ---------------------------------------------------------------- makro
    const macroBox = el('div', { class: 'mod-macros' });
    for (let i = 0; i < 8; i++) {
      const mc = m.macros[i] || (m.macros[i] = { name: '', value: 0 });
      const nameIn = el('input', {
        class: 'p-in tiny', type: 'text', value: mc.name || '',
        // It is translated because it is placeholder interface text; the name of the user
        // It is the data it writes and it remains as it is.
        placeholder: 'Macro ' + (i + 1),
        oninput: (e) => { mc.name = e.target.value; P().push(false); },
      });
      const val = el('span', { class: 'val', text: Math.round((mc.value || 0) * 100) + '%' });
      const slider = el('input', {
        type: 'range', min: 0, max: 1, step: 0.01, value: mc.value || 0,
        oninput: (e) => {
          mc.value = parseFloat(e.target.value);
          val.textContent = Math.round(mc.value * 100) + '%';
          P().push(false);
        },
      });
      macroBox.appendChild(el('div', { class: 'mod-macro' }, [
        el('div', { class: 'row' }, [nameIn, val]), slider,
      ]));
    }
    nodes.push(el('div', { class: 'ctrl' }, [
      el('label', { class: 'lbl', text: 'Macros' }), macroBox,
      el('div', { class: 'studio-note dim-hint', text: 'Connect a macro to multiple routes: a single knob drives the entire scene.' }),
    ]));

    // ----------------------------------------------------------------- LFO
    nodes.push(SP().foldable('LFOs (4)', () => {
      const kids = [];
      for (let i = 0; i < 4; i++) {
        const l = m.lfos[i] || (m.lfos[i] = {});
        kids.push(el('div', { class: 'mod-gen' }, [
          el('div', { class: 'item-head' }, [el('span', { class: 'item-title', text: 'LFO ' + (i + 1) })]),
          SP().miniSelect('Wave', SHAPE_LABELS, () => l.shape || 'sine', (v) => { l.shape = v; }),
          SP().miniToggle('Sync to Tempo', () => !!l.sync, (v) => { l.sync = v; }, rerender),
          l.sync
            ? SP().miniSelect('Division', window.SVModulation.DIVISIONS.map((d) => [d.id, d.id]), () => l.division || '1/1', (v) => { l.division = v; })
            : SP().miniSlider('Rate (Hz)', () => (l.rate == null ? 0.5 : l.rate), (v) => { l.rate = v; }, { min: 0.01, max: 8, step: 0.01, fmt: (v) => (+v).toFixed(2) + ' Hz' }),
          SP().miniSlider('Phase', () => l.phase || 0, (v) => { l.phase = v; }, { min: 0, max: 1, step: 0.01 }),
          l.shape === 'pulse'
            ? SP().miniSlider('Pulse Width', () => (l.width == null ? 0.25 : l.width), (v) => { l.width = v; }, { min: 0.05, max: 0.95, step: 0.01, percent: true })
            : null,
          SP().miniToggle('Bipolar (-1..1)', () => !!l.bipolar, (v) => { l.bipolar = v; }),
        ].filter(Boolean)));
      }
      return kids;
    }));

    // --------------------------------------------------------------- zarf
    nodes.push(SP().foldable('Envelope Followers (2)', () => {
      const kids = [];
      for (let i = 0; i < 2; i++) {
        const e = m.envelopes[i] || (m.envelopes[i] = {});
        kids.push(el('div', { class: 'mod-gen' }, [
          el('div', { class: 'item-head' }, [el('span', { class: 'item-title', text: 'Envelope ' + (i + 1) })]),
          SP().miniSelect('Source Band', BAND_LABELS, () => e.band || 'bass', (v) => { e.band = v; }),
          SP().miniSlider('Attack', () => (e.attack == null ? 0.02 : e.attack), (v) => { e.attack = v; }, { min: 0.001, max: 1, step: 0.001, fmt: (v) => Math.round(v * 1000) + ' ms' }),
          SP().miniSlider('Release', () => (e.release == null ? 0.3 : e.release), (v) => { e.release = v; }, { min: 0.01, max: 3, step: 0.01, fmt: (v) => Math.round(v * 1000) + ' ms' }),
        ]));
      }
      const r = m.random || (m.random = {});
      kids.push(el('div', { class: 'mod-gen' }, [
        el('div', { class: 'item-head' }, [el('span', { class: 'item-title', text: 'Random Generator' })]),
        SP().miniToggle('Sync to Tempo', () => !!r.sync, (v) => { r.sync = v; }, rerender),
        r.sync
          ? SP().miniSelect('Division', window.SVModulation.DIVISIONS.map((d) => [d.id, d.id]), () => r.division || '1/1', (v) => { r.division = v; })
          : SP().miniSlider('Rate (Hz)', () => (r.rate == null ? 1 : r.rate), (v) => { r.rate = v; }, { min: 0.05, max: 12, step: 0.05, fmt: (v) => (+v).toFixed(2) + ' Hz' }),
      ]));
      return kids;
    }));

    // --------------------------------------------------------------- directions
    const routes = Array.isArray(m.routes) ? m.routes : (m.routes = []);
    const cat = targetCatalog(cfg);
    const sources = window.SVModulation.catalog(cfg);

    const list = el('div', { class: 'mod-routes' });
    routes.forEach((r, i) => {
      const enableBox = el('input', {
        type: 'checkbox',
        onchange: (e) => { r.enabled = e.target.checked; rerender(); },
      });
      enableBox.checked = r.enabled !== false;

      const meter = el('span', { class: 'mod-meter' }, [el('i')]);
      meters.push({ el: meter.firstChild, source: r.source });

      const srcOpts = [];
      let lastGroup = null;
      for (const s of sources) {
        if (s.group !== lastGroup) { srcOpts.push([null, s.group]); lastGroup = s.group; }
        srcOpts.push([s.id, s.label]);
      }

      const tgtSel = P().el('select', {
        class: 'p-in',
        onchange: (e) => {
          r.target = e.target.value;
          const cur = window.SVModulation.getIn(cfg, r.target);
          const [lo, hi] = rangeFor(cat, r.target, cur);
          r.min = lo; r.max = hi;
          rerender();
        },
      });
      const trTgt = (s) => (window.SVI18n && window.SVI18n.t ? window.SVI18n.t(s) : s);
      tgtSel.appendChild(P().el('option', { value: '', text: '— pick a target —' }));
      let tGroup = null;
      let optGroup = null;
      for (const c of cat) {
        if (c.group !== tGroup) {
          tGroup = c.group;
          optGroup = P().el('optgroup');
          optGroup.label = trTgt(c.group);
          tgtSel.appendChild(optGroup);
        }
        const o = P().el('option', { value: c.path, text: trTgt(c.label) });
        if (c.path === r.target) o.selected = true;
        optGroup.appendChild(o);
      }

      const title = (sources.find((s) => s.id === r.source) || {}).label || r.source;
      const kids = [
        SP().itemHeader(routes, i, (i + 1) + '. ' + title, rerender,
          el('label', { class: 'switch small' }, [enableBox, el('span', { class: 'track' })])),
        P().row('Live', meter),
        (() => {
          const sel = P().el('select', {
            class: 'p-in',
            onchange: (e) => { r.source = e.target.value; rerender(); },
          });
          let g = null;
          let og = null;
          for (const [v, t] of srcOpts) {
            if (v === null) { og = P().el('optgroup'); og.label = trTgt(t); sel.appendChild(og); g = t; continue; }
            const o = P().el('option', { value: v, text: trTgt(t) });
            if (v === r.source) o.selected = true;
            (og || sel).appendChild(o);
          }
          return P().row('Source', sel);
        })(),
        P().row('Target', tgtSel),
        SP().miniSelect('Mode', MODE_LABELS, () => r.mode || 'set', (v) => { r.mode = v; }),
        SP().miniSelect('Curve', CURVE_LABELS, () => r.curve || 'linear', (v) => { r.curve = v; }),
        SP().miniSlider('Amount', () => (r.amount == null ? 1 : r.amount), (v) => { r.amount = v; }, { min: 0, max: 1, step: 0.01, percent: true }),
        SP().miniSlider('Min', () => (r.min == null ? 0 : r.min), (v) => { r.min = v; }, { min: -180, max: 180, step: 0.01, fmt: (v) => (+v).toFixed(2) }),
        SP().miniSlider('Max', () => (r.max == null ? 1 : r.max), (v) => { r.max = v; }, { min: -180, max: 180, step: 0.01, fmt: (v) => (+v).toFixed(2) }),
        SP().miniSlider('Smoothing', () => r.smooth || 0, (v) => { r.smooth = v; }, { min: 0, max: 2, step: 0.01, fmt: (v) => (v > 0 ? Math.round(v * 1000) + ' ms' : 'none') }),
        SP().miniSlider('Steps', () => r.steps || 0, (v) => { r.steps = Math.round(v); }, { min: 0, max: 16, step: 1, fmt: (v) => (v > 1 ? Math.round(v) : 'continuous') }),
        SP().miniToggle('Invert', () => !!r.invert, (v) => { r.invert = v; }),
      ];
      list.appendChild(el('div', { class: 'mod-route' }, kids));
    });

    if (!routes.length) {
      list.appendChild(el('div', { class: 'studio-note', text: 'No routing yet. Connect bass to an effect parameter or an LFO to camera using "Add Route".' }));
    }
    nodes.push(list);

    nodes.push(el('div', { class: 'row' }, [
      el('button', {
        class: 'btn', type: 'button', text: '+ Add Route',
        onclick: () => { routes.push(newRoute(cfg)); rerender(); },
      }),
      el('button', {
        class: 'btn ghost', type: 'button', text: 'Clear All',
        onclick: async () => {
          if (!routes.length) return;
          if (await P().confirm('Delete all routings?')) { routes.length = 0; rerender(); }
        },
      }),
    ]));

    startMeters();
    return el('div', { class: 'mod-panel' }, nodes);
  }

  /* Live value indicators. The panel does not have its own modulator; in preview
     reads the values of the engine, so that the display and the display are the same.
     shows the number. */
  function startMeters() {
    if (meterTimer) clearInterval(meterTimer);
    meterTimer = setInterval(() => {
      const mod = window.SVPreview && window.SVPreview.modulator && window.SVPreview.modulator();
      if (!mod) return;
      let alive = false;
      for (const m of meters) {
        if (!m.el || !m.el.isConnected) continue;
        alive = true;
        const v = Math.max(0, Math.min(1, Math.abs(mod.value(m.source))));
        m.el.style.width = (v * 100).toFixed(1) + '%';
      }
      if (!alive) { clearInterval(meterTimer); meterTimer = 0; }
    }, 80);
  }

  window.SVModulationPanel = { panel, targetCatalog };
})();
