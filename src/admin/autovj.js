/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Tempo and Auto VJ panel.

   Tempo engine (shared/tempo.js) from the panel's live preview audio engine
   is fed — so the BPM is read even when the visualizer window is closed.
   Selection and order rules are in shared/autovj.js and can be tested; here
   There is only the application and interface.

   WHY WAS THIS PANEL RESWRITTEN?

   1) QUIET FAILURE. The default source was "Scenes". recorded scene
      For a non-existent user, the selection list remains empty, the change fails.
      It was happening and not a single word was coming out anywhere. Measured: source
      "Scenes" + 0 scenes = nothing forever. residual status line
      The reason is written and the empty resource is warned in advance.

   2) REDRAWING THE PANEL ITSELF. P().render() on every change
      was being called; The entire panel was being demolished and rebuilt. User o
      If the user presses a button in the sequence, the click results in a node that has been removed.
      goes and nothing happens — "when I press the buttons nothing happens"
      the direct cause of the complaint. Now the panel is working again
      not installed; only the status line is updated in place.

   3) LOSS OF TEXT LAYER. The text layer also carries kind:'visualizer'.
      The old code would find the first 'visualizer' layer and change its type and
      It was converting the user's text layer into a spectrum plotter.

   4) SINGLE LAYER. Only the first visualizer layer was changing; two
      in the scene with the visualizer the latter remained untouched. */
(function () {
  const P = () => window.SVPanel;
  const R = () => window.SVAutoVJRules;

  let tempo = null;
  let raf = 0;
  let started = false;
  let lastSwitch = 0; // seconds
  let barsSince = 0;
  let lastBpmPaint = 0;
  let rules = null; // { cursors, last }
  let lastResult = null; // { kind, label } — for status line
  let lastFailure = null; // { code, kind }
  /* Meters are for measurement only. The old code reloads the panel with each change.
     was drying up; smoke test this "number of reinstalls number of changes
     "It doesn't come close," he tests. Absolute zero cannot be claimed: light device
     admin already redraws the entire panel when the number changes (rare, but
     real). */
  let panelRenders = 0;
  let switchCount = 0;

  const SOURCE_LABELS = [
    ['scenes', 'Scenes'],
    ['visualizers', 'Visualizers'],
    ['palettes', 'Color Presets'],
    ['backgrounds', 'Backgrounds'],
    ['custom', 'Custom'],
    ['all', 'All (in turn)'],
  ];
  const CUSTOM_MODE_LABELS = [['sequential', 'Sequential'], ['simultaneous', 'All at once']];
  const UNIT_LABELS = [['bars', 'Bars'], ['seconds', 'Seconds']];
  const ORDER_LABELS = [['sequential', 'Sequential'], ['random', 'Random']];
  const PALETTE_SOURCE_LABELS = [
    ['both', 'All Files'], ['builtin', 'Built-in'], ['user', 'My Own'],
  ];
  const VIS_TARGET_LABELS = [
    ['all', 'All Visualizer Layers'], ['first', 'Only the First'],
  ];
  const KIND_LABELS = {
    scenes: 'Scene', visualizers: 'Visualizer', palettes: 'Color Preset', backgrounds: 'Background', custom: 'Custom',
  };

  /* Visualizer names to display to the user. Tags are here
     NOT REPEATED: read from the panel's own type selector, so new
     The two lists cannot be separated when a type is added. */
  function visLabel(id) {
    const map = P().visualizerLabels ? P().visualizerLabels() : null;
    const raw = (map && map[id]) || id;
    return T(raw);
  }

  function T(s) {
    return window.SVI18n && window.SVI18n.t ? window.SVI18n.t(s) : s;
  }

  /* The outside-facing context of the rules module: scenes and palettes. */
  function ctxOf(cfg) {
    const a = R().normalize(cfg.autovj);
    return {
      scenes: cfg.scenes || [],
      builtinPalettes: window.SV.GRADIENT_PRESETS || [],
      userPalettes: cfg.userPresets || [],
      paletteSource: a.paletteSource,
      // User Studio presets; the rules keep only shader backgrounds
      studioPresets: window.SVPresets && window.SVPresets.all ? window.SVPresets.all() : [],
    };
  }

  // --------------------------------------------------------------------------
  // Apply change
  // --------------------------------------------------------------------------

  /* The stage application is NOT copied.

     Here was a version that copied 17 keys by hand and did three things
     was missing: blackout protection (while blackout is on, the scene
     When written, the blackout on the stage was lifted), visual objects
     normalization and synchronization of the layer stack state. of these
     they're all already there in the panel's own scene loader; a second copy
     Holding on would just be waiting for the two to separate.

     The loader does its own push() and render(): scene change
     redraw here as it changes everything visible in the panel
     desired behavior. */
  function applyScene(sceneItem) {
    if (!P().applyScene) return false;
    P().applyScene(String(sceneItem.id));
    return true;
  }

  /* SEPARATE visualizer per layer.

     Writing the same type on all layers can combine two visualizers into one.
     would translate it into two copies of the visualizer; User installed layer
     its order would visually disappear. Each layer receives its own gravity. */
  function applyVisualizer(cfg, items, targets) {
    const layers = R().visualizerLayers(cfg.layers);
    const isStack = window.SVLayers && window.SVLayers.stackOn(cfg);

    if (layers.length) {
      const hit = targets === 'first' ? layers.slice(0, 1) : layers;
      hit.forEach((l, i) => { l.type = items[i % items.length].id; });
      if (!isStack && cfg.visualizer) cfg.visualizer.type = items[0].id;
      return true;
    }
    // If the visualizers in the stack are all locked, there is nothing to change
    if (isStack && (cfg.layers || []).some((l) => l && l.kind === 'visualizer' && l.locked)) return false;
    if (cfg.visualizer) { cfg.visualizer.type = items[0].id; return true; }
    return false;
  }

  /* Background switch. Stock modes set the type; a Studio preset sets
     type 'custom' plus the preset id, which is how the renderer resolves
     custom backgrounds (layer.presetId, or custom.backgroundId outside the
     layer stack). Locked or hidden background layers are never touched,
     and a transparent (stream overlay) background is left alone so the
     overlay keeps its alpha. */
  function applyBackground(cfg, item) {
    if (!item || !item.id) return false;
    const preset = item.presetId || null;
    const type = preset ? 'custom' : item.id;
    const setCustom = () => {
      if (preset) cfg.custom = Object.assign({}, cfg.custom, { backgroundId: preset });
    };
    const isStack = window.SVLayers && window.SVLayers.stackOn(cfg);
    const layers = R().backgroundLayers(cfg.layers);
    if (layers.length) {
      layers.forEach((l) => { l.type = type; l.presetId = preset; });
      if (!isStack && cfg.background && !cfg.background.transparent) { cfg.background.type = type; setCustom(); }
      return true;
    }
    // Background layers exist but all are locked or transparent: report it, do not fall back
    if (isStack && (cfg.layers || []).some((l) => l && l.kind === 'background' && (l.locked || R().isTransparentBackground(l)))) return false;
    if (!cfg.background || cfg.background.transparent || cfg.background.type === 'transparent') return false;
    cfg.background.type = type;
    setCustom();
    return true;
  }

  function applyPalette(cfg, item) {
    const colors = (item && item.colors) || null;
    if (!colors || !colors.length) return false;
    /* Apply the palette to both the background gradient and visualizer colors.
       In the past, it was only written in the gradient; background in gradient mode
       If not, nothing changes on the screen and the user changes the color template.
       He thought his change wasn't working. */
    let touched = false;
    if (cfg.background && cfg.background.gradient) {
      cfg.background.gradient.colors = colors.slice();
      touched = true;
    }
    if (cfg.visualizer) {
      cfg.visualizer.color = colors[0];
      if (colors.length > 1) cfg.visualizer.color2 = colors[colors.length - 1];
      // Also to the first visualizer layer in the stack (the copy was overwhelming the overall color)
      // The locked layer's own color is preserved (setEffective looks at the lock)
      const L = window.SVLayers;
      if (L && L.setEffective) {
        L.setEffective(cfg, 'visualizer.color', cfg.visualizer.color);
        L.setEffective(cfg, 'visualizer.color2', cfg.visualizer.color2);
      }
      touched = true;
    }
    return touched;
  }

  /* Implement a change.
     Return: { ok, kind, pushed } or { ok:false, code, kind } */
  function applySwitch() {
    const cfg = P().cfg();
    const a = R().normalize(cfg.autovj);
    const ctx = ctxOf(cfg);

    /* How many different types are needed: each visualizer layer gets its own shot
       will take. In other sources, one item is sufficient. */
    const layerCount = a.visualizerTargets === 'first'
      ? 1 : Math.max(1, R().visualizerLayers(cfg.layers).length);

    const res = R().plan(cfg.autovj, ctx, rules, layerCount);
    if (!res.ok) {
      lastFailure = { code: res.code, kind: res.kind };
      lastResult = null;
      return res;
    }
    rules = res.state;

    let done = false;
    let pushed = false;
    const applyStep = (step) => {
      // A scene load replaces the config object, so read it again per step
      const c = P().cfg();
      if (step.kind === 'scenes') { const ok = applyScene(step.item); if (ok) pushed = true; return ok; }
      if (step.kind === 'visualizers') return applyVisualizer(c, step.items, a.visualizerTargets);
      if (step.kind === 'palettes') return applyPalette(c, step.item);
      if (step.kind === 'backgrounds') return applyBackground(c, step.item);
      return false;
    };
    const stepLabel = (step) => (step.kind === 'visualizers'
      ? step.items.map((x) => visLabel(x.id)).join(' + ')
      : T(step.item.label));
    if (res.steps) {
      // custom + simultaneous: every selected kind changes in this step
      const hit = res.steps.filter((step) => applyStep(step));
      done = hit.length > 0;
      if (done) {
        lastFailure = null;
        switchCount++;
        lastResult = { kind: 'custom', label: hit.map((step) => T(KIND_LABELS[step.kind]) + ': ' + stepLabel(step)).join(' · ') };
        return { ok: true, kind: 'custom', pushed };
      }
    } else {
      done = applyStep(res);
    }

    if (!done) {
      lastFailure = { code: 'EMPTY', kind: res.kind };
      lastResult = null;
      return { ok: false, code: 'EMPTY', kind: res.kind };
    }
    lastFailure = null;
    switchCount++;
    lastResult = {
      kind: res.kind,
      label: res.kind === 'visualizers'
        ? res.items.map((x) => visLabel(x.id)).join(' + ')
        : res.item.label,
    };
    return { ok: true, kind: res.kind, pushed };
  }

  // --------------------------------------------------------------------------
  // Status line — let the user SEE that it is running
  // --------------------------------------------------------------------------
  /* Whether the last line is a warning: icon from this not text (#665) */
  let statusWarn = false;

  /* Writes the status line in place; If it hasn't changed, it doesn't touch the DOM. */
  function paintStatus(st, text) {
    const icon = statusWarn ? 'warning' : '';
    if (st._svText === text && st._svIcon === icon) return;
    st._svText = text;
    st._svIcon = icon;
    if (window.SVIcons && st.nodeType === 1) window.SVIcons.set(st, icon, text);
    else st.textContent = text;
  }

  function statusText(a, ctx) {
    statusWarn = false;
    if (!a.enabled) return T('Auto VJ is off.');

    const d = R().diagnose(cfg0(), ctx);
    if (!d.ok) {
      statusWarn = true;
      if (a.source === 'scenes') return T('No saved scenes. Save one under Library › Scenes first, or pick a different source.');
      if (a.source === 'palettes') return T('The selected source has no color presets.');
      return T('There is nothing to switch in this source.');
    }

    const parts = [];
    if (lastResult) {
      parts.push(T('Last change') + ': ' + T(KIND_LABELS[lastResult.kind] || lastResult.kind)
        + ' → ' + lastResult.label);
    }
    if (lastFailure) {
      parts.push(T('Last attempt failed') + ': ' + T(KIND_LABELS[lastFailure.kind] || lastFailure.kind));
      // Why is it said that it is locked: Auto VJ does not touch the locked layer on purpose
      const full = P().cfg();
      if (lastFailure.kind === 'visualizers' && (full.layers || []).some((l) => l && l.kind === 'visualizer' && l.locked)) {
        parts.push(T('visualizer layers are locked'));
      }
    }

    // Remaining for the next change
    if (a.unit === 'seconds') {
      const left = Math.max(0, a.interval - (performance.now() / 1000 - lastSwitch));
      parts.push(T('next') + ': ' + left.toFixed(1) + ' ' + T('s'));
    } else {
      const left = Math.max(0, a.interval - barsSince);
      parts.push(T('next') + ': ' + left + ' ' + T('bars'));
    }
    if (a.source === 'all' && d.skipped && d.skipped.length) {
      parts.push(T('skipped') + ': ' + d.skipped.map((k) => T(KIND_LABELS[k] || k)).join(', '));
    }
    return parts.join('  ·  ');
  }

  // Needs raw configuration in statusText (diagnose normalizes)
  function cfg0() {
    return P().cfg().autovj;
  }

  /* OSC clock (#437). Blackout is in admin.js, deck and timeline are their own
     It stays on the panels. If they are not present, the field remains empty; The main process adds the fragment. */

  // --------------------------------------------------------------------------
  // loop
  // --------------------------------------------------------------------------
  function loop() {
    raf = requestAnimationFrame(loop);
    const audio = window.SVPreview && window.SVPreview.audioEngine ? window.SVPreview.audioEngine() : null;
    if (!audio || !tempo) return;
    const cfg = P().cfg();
    const a = R().normalize(cfg.autovj);
    const now = performance.now() / 1000;
    const dt = 1 / 60;

    tempo.beatsPerBar = a.beatsPerBar;
    if (a.bpmLock > 0) tempo.setLock(a.bpmLock);
    else if (tempo.locked) tempo.setLock(0);

    const fired = tempo.update(audio, now, dt);
    if (fired && tempo.barPosition === 0) barsSince++;
    /* OSC output (#437): beat of the tempo motor, position in the measure 1..N. lonely
       when the output is on: when it is off, there is no wasted IPC on every hit. */
    if (now - lastBpmPaint > 0.2) {
      lastBpmPaint = now;
      const el = document.getElementById('bpmValue');
      if (el) el.textContent = tempo.bpm ? Math.round(tempo.bpm) + ' BPM' : '— BPM';
      const conf = document.getElementById('bpmConf');
      if (conf) conf.style.width = Math.round(tempo.confidence * 100) + '%';
      const dot = document.getElementById('beatDot');
      if (dot) dot.classList.toggle('hit', tempo.energy > 0.35);
      /* The status line is updated in place — without redrawing the panel.
         Redrawing reduced user clicks. */
      const st = document.getElementById('autovjStatus');
      if (st) paintStatus(st, statusText(a, ctxOf(cfg)));
    }

    if (!a.enabled) return;

    let due = false;
    if (a.unit === 'seconds') {
      due = now - lastSwitch >= a.interval;
    } else {
      due = barsSince >= a.interval;
      // If tempo cannot be found, it cannot be considered a measure; fall in time
      if (!tempo.bpm && now - lastSwitch > Math.max(4, a.interval * 2)) due = true;
    }
    if (!due) return;

    // Align transition to beat in measure mode
    if (a.unit === 'bars' && tempo.bpm && !tempo.justFired()) return;

    lastSwitch = now;
    barsSince = 0;
    const res = applySwitch();
    /* Send ONLY, redraw — reinstalling the panel
       It was decreasing the click it made at the moment. Scene loader pushes itself
       Because it does, it is not sent there again. */
    if (res.ok && !res.pushed) P().push(true);
  }

  /* Reset timer. Called when the user changes a setting:
     otherwise, the effect of the change in the 8-bar interval will take effect after ~16 seconds.
     It looks and feels like the button is not working. */
  function restartTiming() {
    lastSwitch = performance.now() / 1000;
    barsSince = 0;
  }

  // --------------------------------------------------------------------------
  // selection list
  // --------------------------------------------------------------------------
  function pickList(kind, a, ctx, rerender) {
    const el = P().el;
    const all = R().catalog(kind, ctx);
    if (!all.length) return null;

    const cfg = P().cfg();
    cfg.autovj.picks = cfg.autovj.picks || { scenes: [], visualizers: [], palettes: [], backgrounds: [] };
    const cur = cfg.autovj.picks[kind] || (cfg.autovj.picks[kind] = []);
    const has = (id) => cur.indexOf(String(id)) >= 0;

    const rows = all.map((item) => {
      const box = el('input', {
        type: 'checkbox',
        onchange: (e) => {
          const id = String(item.id);
          const i = cur.indexOf(id);
          if (e.target.checked) { if (i < 0) cur.push(id); }
          else if (i >= 0) cur.splice(i, 1);
          restartTiming();
          P().push(true);
          const c = document.getElementById('autovjPickCount');
          if (c) c.textContent = ' ' + countText(cur.length, all.length);
        },
      });
      box.checked = has(item.id);
      return el('label', { class: 'pick-row' }, [
        box,
        el('span', { class: 'pick-label', translate: kind === 'scenes' || (kind === 'palettes' && (cfg.userPresets || []).some(p => p.name === String(item.id))) ? 'no' : 'yes', text: kind === 'visualizers' ? visLabel(item.id) : kind === 'backgrounds' ? T(item.label) : item.label }),
      ]);
    });

    return el('div', { class: 'pick-box' }, [
      el('div', { class: 'row' }, [
        el('span', { class: 'lbl', text: 'Which ones' }),
        el('span', { id: 'autovjPickCount', class: 'val', text: ' ' + countText(cur.length, all.length) }),
      ]),
      el('div', { class: 'studio-note dim-hint', text: 'If none are ticked, all of them are used.' }),
      el('div', { class: 'pick-list' }, rows),
      el('div', { class: 'row' }, [
        el('button', {
          class: 'btn ghost tiny', type: 'button', text: 'Select All',
          onclick: () => { cfg.autovj.picks[kind] = all.map((x) => String(x.id)); restartTiming(); rerender(); },
        }),
        el('button', {
          class: 'btn ghost tiny', type: 'button', text: 'Clear Selection',
          onclick: () => { cfg.autovj.picks[kind] = []; restartTiming(); rerender(); },
        }),
      ]),
    ]);
  }

  function countText(n, total) {
    return n === 0 ? T('all') + ' (' + total + ')' : n + ' / ' + total;
  }

  // --------------------------------------------------------------------------
  // Panel
  // --------------------------------------------------------------------------
  function panel() {
    panelRenders++;
    const el = P().el;
    const cfg = P().cfg();
    if (!cfg.autovj) cfg.autovj = window.SV.defaultConfig().autovj;
    const raw = cfg.autovj;
    const a = R().normalize(raw);
    const ctx = ctxOf(cfg);
    const rerender = () => P().apply();
    const nodes = [];

    // --- tempo indicator ---
    nodes.push(el('div', { class: 'bpm-box' }, [
      el('span', { id: 'beatDot', class: 'beat-dot' }),
      el('span', { id: 'bpmValue', class: 'bpm-value', text: tempo && tempo.bpm ? Math.round(tempo.bpm) + ' BPM' : '— BPM' }),
      el('div', { class: 'bpm-conf' }, [el('i', { id: 'bpmConf' })]),
      el('button', {
        class: 'btn small', type: 'button', icon: 'hand', text: 'Tap Tempo',
        title: 'Tap a few times in time with the music to lock the tempo manually',
        onclick: () => {
          if (!tempo) return;
          raw.bpmLock = Math.round(tempo.tap());
          P().push(true);
          P().rerender();
        },
      }),
    ]));

    nodes.push(P().slider('BPM Lock', 'autovj.bpmLock', {
      min: 0, max: 200, step: 1,
      fmt: (v) => (v > 0 ? Math.round(v) + ' BPM' : 'automatic'),
    }));
    nodes.push(P().slider('Beats Per Bar', 'autovj.beatsPerBar', {
      min: 1, max: 16, step: 1, fmt: (v) => String(Math.round(v)),
    }));

    nodes.push(el('div', { class: 'studio-note dim-hint', text: 'Tempo is estimated from an interval histogram of beats found via spectral flux, then folded into the 60–180 BPM range so the same track never reads as 75 one moment and 150 the next. No external tempo source is used — you can lock it by tapping.' }));

    // --- otomatik VJ ---
    const enable = el('input', {
      type: 'checkbox',
      onchange: (e) => {
        raw.enabled = e.target.checked;
        restartTiming();
        lastResult = null;
        lastFailure = null;
        P().push(true);
        P().rerender();
      },
    });
    enable.checked = !!a.enabled;
    nodes.push(P().row('Auto VJ', el('label', { class: 'switch' }, [enable, el('span', { class: 'track' })])));

    /* Status line — remains even when off so the user knows where to look
       let him know. The loop updates this in place. */
    const stText = statusText(a, ctx);
    nodes.push(el('div', {
      id: 'autovjStatus', class: 'studio-note autovj-status',
      icon: statusWarn ? 'warning' : '',
      text: stText,
    }));

    if (a.enabled) {
      /* The timer is reset when the source changes. It used to not reset and
         During the 8-bar interval, the user presses the button and nothing happens for ~16 seconds.
         He saw that it wasn't. */
      nodes.push(P().segment('What To Switch', 'autovj.source',
        SOURCE_LABELS.map(([v, l]) => ({ value: v, label: l })), { onChange: () => { restartTiming(); rerender(); } }));

      // Source-specific settings
      if (a.source === 'palettes' || a.source === 'all' || (a.source === 'custom' && a.customKinds.indexOf('palettes') >= 0)) {
        nodes.push(P().segment('Preset Source', 'autovj.paletteSource',
          PALETTE_SOURCE_LABELS.map(([v, l]) => ({ value: v, label: l })), { onChange: rerender }));
      }
      if (a.source === 'visualizers' || a.source === 'all' || (a.source === 'custom' && a.customKinds.indexOf('visualizers') >= 0)) {
        nodes.push(P().segment('Which Layers', 'autovj.visualizerTargets',
          VIS_TARGET_LABELS.map(([v, l]) => ({ value: v, label: l }))));
      }

      // Custom source: which kinds take part and how they step
      if (a.source === 'custom') {
        if (!Array.isArray(raw.customKinds)) raw.customKinds = a.customKinds.slice();
        const boxes = R().KINDS.map((k) => {
          const box = el('input', {
            type: 'checkbox',
            onchange: (e) => {
              const cur = R().normalize(raw).customKinds;
              const next = e.target.checked ? cur.concat([k]) : cur.filter((x) => x !== k);
              // At least one kind stays selected
              raw.customKinds = R().customKindsOf(next.length ? next : cur);
              restartTiming();
              P().push(true);
              rerender();
            },
          });
          box.checked = a.customKinds.indexOf(k) >= 0;
          return el('label', { class: 'pick-row' }, [box, el('span', { class: 'pick-label', text: KIND_LABELS[k] })]);
        });
        nodes.push(el('div', { class: 'pick-box' }, [
          el('div', { class: 'row' }, [el('span', { class: 'lbl', text: 'Included Kinds' })]),
          el('div', { class: 'pick-list' }, boxes),
        ]));
        nodes.push(P().segment('Step Mode', 'autovj.customMode',
          CUSTOM_MODE_LABELS.map(([v, l]) => ({ value: v, label: l })), { onChange: () => { restartTiming(); rerender(); } }));
      }

      // Selection list — separate for each type in 'all' mode
      const kinds = a.source === 'all' ? R().KINDS : a.source === 'custom' ? a.customKinds : [a.source];
      for (const k of kinds) {
        const box = pickList(k, a, ctx, rerender);
        if (box) {
          if (kinds.length > 1) {
            nodes.push(el('div', { class: 'row' }, [
              el('span', { class: 'lbl', text: KIND_LABELS[k] || k }),
            ]));
          }
          nodes.push(box);
        }
      }

      nodes.push(P().segment('Interval Unit', 'autovj.unit',
        UNIT_LABELS.map(([v, l]) => ({ value: v, label: l })), { onChange: () => { restartTiming(); rerender(); } }));
      nodes.push(P().slider('Interval', 'autovj.interval', {
        min: 1, max: 64, step: 1,
        fmt: (v) => Math.round(v) + (a.unit === 'seconds' ? ' s' : ' bars'),
      }));
      nodes.push(P().segment('Order', 'autovj.order',
        ORDER_LABELS.map(([v, l]) => ({ value: v, label: l }))));

      nodes.push(el('div', { class: 'row' }, [
        el('button', {
          class: 'btn ghost small', type: 'button', icon: 'next', text: 'Switch Now',
          onclick: () => {
            restartTiming();
            const res = applySwitch();
            if (res.ok && !res.pushed) P().push(true);
            const st = document.getElementById('autovjStatus');
            if (st) paintStatus(st, statusText(R().normalize(raw), ctxOf(P().cfg())));
          },
        }),
      ]));
    }

    return el('div', { class: 'autovj-panel' }, nodes);
  }

  function init() {
    if (started) return;
    started = true;
    tempo = new window.SVTempo.Tempo();
    restartTiming();
    raf = requestAnimationFrame(loop);
  }

  window.SVAutoVJ = {
    panel, init, tempoOf: () => tempo, applySwitch, applyBackground,
    statusOf: () => ({ lastResult, lastFailure }),
    counters: () => ({ panelRenders, switchCount }),
  };
})();
