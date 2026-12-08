/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* MILKDROP PRESET GENERATOR — interface (#579). Generator: shared/milkdrop-generator.js.

   Four sliders, one code field and three buttons. SAME when slider is released
   Regenerating and loading WITH SEED: slider as the seed remains fixed
   Not another preset, but the same preset that is more energetic or warmer.
   It gives its state. When you drop, not when dragging, because every upload is a
   It sends the configuration and starts the migration from the beginning.

   PREVIEW IS NOT SAVED. Manual selection of the produced preset MilkDrop panel
   loading from path (`SVMilkdropPanel.preview`): layer stack to MilkDrop
   He turns, he enters the past, all windows see. ID is on the list
   points, favorites and tags are closed because there are no points; with the same ID when registered
   They are opening.

   "Save to Library" says MANUFACTURER'S FINAL RESULT, not what is on the screen:
   Automatic transition may have changed to another preset in the meantime. From ID code
   Saving the same preset twice does not leave a second copy.

   Status is in the module, not in the settings (like Scene Generator): sliders
   The location is not part of a scene. */
(function () {
  const P = () => window.SVPanel;
  const G = () => window.SVMdGen;
  const MP = () => window.SVMilkdropPanel;
  const tr = (s) => (window.SVI18n && window.SVI18n.t ? window.SVI18n.t(s) : s);
  const lang = () => 'en'; // Generated preset titles are proper names; keep the engine untouched.

  const axes = { energy: 50, warmth: 50, density: 50, motion: 50 };
  let seed = null;
  let last = null;
  let saving = false;

  // Axis, label and name of two ends
  const AXIS_ROWS = [
    ['energy', 'Energy', 'calm', 'energetic'],
    ['warmth', 'Temperature', 'cool', 'warm'],
    ['density', 'Density', 'sparse', 'dense'],
    ['motion', 'Movement', 'slow', 'fast'],
  ];
  const MOTION_LABELS = {
    tunel: 'Tunnel', girdap: 'Vortex', halka: 'Rings', akinti: 'Current', cicek: 'Bloom', nefes: 'Breath',
  };
  const SHADER_LABELS = { yok: 'None', comp: 'Composite', warp: 'Warp', ikisi: 'Warp and composite' };

  function make() {
    if (seed === null) seed = G().randomSeed();
    last = G().generate({ axes, seed, lang: lang() });
    return last;
  }

  // Produces and installs; Says MilkDrop panel does not exist (installation error)
  function regenerate() {
    if (!G()) return;
    const r = make();
    const panel = MP();
    if (!panel || !panel.preview || !panel.preview({ id: r.id, kind: 'milkdrop', name: r.name, source: r.source })) {
      P().toast(tr('The MilkDrop panel is not available.'), 'err');
      P().rerender();
    }
  }

  function fromCode(text) {
    const d = G() && G().decode(text);
    if (!d) {
      P().toast(tr('Could not read the code. Format: energy-warmth-density-motion-seed'), 'err');
      return;
    }
    Object.assign(axes, d.axes);
    seed = d.seed;
    regenerate();
  }

  const inLibrary = (id) => {
    const S = window.SVPresets;
    return !!(S && typeof S.user === 'function' && S.user().some((p) => p && p.id === id));
  };

  // Manufacturer's final result; mix's `saveMix`
  function save() {
    return saveResult(last);
  }

  async function saveResult(r) {
    if (!r || saving) return;
    if (!window.api || !window.api.savePreset) {
      P().toast(tr('Saving is not available.'), 'err');
      return;
    }
    saving = true;
    P().rerender();
    let res = null;
    try {
      /* The author area holds together what is produced in the author filter; registration
         in the current interface language, because its name is in that language. */
      res = await window.api.savePreset({
        id: r.id, kind: 'milkdrop', name: r.name, source: r.source, author: tr('Generator'),
      });
    } catch (e) {
      res = null;
    }
    saving = false;
    if (res && res.ok) {
      const panel = MP();
      if (panel && panel.adopt) panel.adopt(res.preset);
      else P().rerender();
      P().toast(tr('Preset saved to the library.'), 'ok');
    } else {
      P().rerender();
      P().toast(tr('Could not save.'), 'err');
    }
  }

  // --------------------------------------------------------------------
  // Mix from library (shared/milkdrop-mashup.js)
  // --------------------------------------------------------------------
  /* Tracks are pulled from presets VISIBLE in the MilkDrop panel's list
     (search and filter apply here too) and only those with that part.
     Warp and merge sometimes output "none": most of the library is in MilkDrop 2
     If it was a preset, each mix would take two shaders and the view would have a fixed path.
     (echo, gamma, flags) would not work at all.

     Keeps history recipes (part -> preset ID), not text: ◀/▶
     rebuilds the mixture from the same parts. One of its parts was deleted
     skipping a recipe, like ◀/▶ of the MilkDrop panel. */
  const X = () => window.SVMdMix;
  const NONE_CHANCE = 0.12;
  const SLOT_LABELS = {
    look: 'Appearance', motion: 'Movement', waves: 'Waves', shapes: 'Shapes', warp: 'Warp', comp: 'Composite',
  };
  let mix = null;
  let mixLast = null;
  let mixHist = null;
  const mixRecipes = new Map();
  function mixHistory() {
    const C = window.SVMilkdropCycle;
    if (!mixHist && C && C.History) mixHist = new C.History(64);
    return mixHist;
  }
  const byId = (id) => (MP() && MP().presetById ? MP().presetById(id) : null);

  // Takes a new preset of a track; null if not found
  function draw(list, slot, avoid) {
    if ((slot === 'warp' || slot === 'comp') && avoid !== X().NONE && Math.random() < NONE_CHANCE) return X().NONE;
    const p = X().pick(list, slot, Math.random, avoid);
    if (p) return p.id;
    return slot === 'warp' || slot === 'comp' ? X().NONE : null;
  }

  /* Installs and installs the recipe. Is `record` a new mix (enters history)
     Or wandering through the past? false if one of its parts no longer exists. */
  function showMix(recipe, record) {
    const donors = {};
    for (const s of X().SLOTS) {
      if (recipe[s] === X().NONE) { donors[s] = X().NONE; continue; }
      const p = byId(recipe[s]);
      if (!p || typeof p.source !== 'string') return false;
      donors[s] = p.source;
    }
    const nameOf = (id) => { const p = byId(id); return p ? (p.name || id) : id; };
    const r = {
      id: X().idOf(recipe), name: X().nameFor(recipe, nameOf, lang()),
      source: X().compose(donors), recipe: Object.assign({}, recipe),
    };
    mix = r.recipe;
    mixLast = r;
    if (record) {
      const key = X().recipeKey(recipe);
      mixRecipes.set(key, r.recipe);
      const h = mixHistory();
      if (h) h.note(key);
    }
    const panel = MP();
    if (!panel || !panel.preview || !panel.preview({ id: r.id, kind: 'milkdrop', name: r.name, source: r.source })) {
      P().toast(tr('The MilkDrop panel is not available.'), 'err');
      P().rerender();
    }
    return true;
  }

  function mixList() {
    const panel = MP();
    const list = panel && panel.visibleList ? panel.visibleList() : [];
    if (!list.length) P().toast(tr('The list has no presets.'), 'err');
    return list;
  }

  // All six tracks remade
  function rollAll() {
    if (!X()) return;
    const list = mixList();
    if (!list.length) return;
    const look = draw(list, 'look', null);
    if (!look) return;
    const recipe = { look };
    for (const s of X().SLOTS) {
      if (s === 'look') continue;
      const id = draw(list, s, null);
      // If there is no candidate that is a part of it, it comes from the view's preset (maybe empty).
      recipe[s] = id === null ? look : id;
    }
    showMix(recipe, true);
  }

  // One piece rebuilt; others are in place
  function rollSlot(slot) {
    if (!X() || !mix) return;
    const list = mixList();
    if (!list.length) return;
    const id = draw(list, slot, mix[slot]);
    if (id === null) {
      P().toast(tr('No other preset in the list has this part.'), 'err');
      return;
    }
    showMix(Object.assign({}, mix, { [slot]: id }), true);
  }

  /* It starts from the preset on the screen: all six tracks from it, then one by one
     is changed. It should be in the on-screen list — an unsaved preview or
     The mixture cannot yield pieces. */
  function fromScreen() {
    if (!X()) return;
    const panel = MP();
    const cfg = P().cfg();
    const id = panel && panel.liveId && cfg.milkdrop ? panel.liveId(cfg.milkdrop) : '';
    const p = id ? byId(id) : null;
    if (!p) {
      P().toast(tr('Choose a preset from the MilkDrop list first.'), 'err');
      return;
    }
    const recipe = {};
    for (const s of X().SLOTS) {
      recipe[s] = (s === 'warp' || s === 'comp') && !X().has(p.source, s) ? X().NONE : p.id;
    }
    showMix(recipe, true);
  }

  function mixNav(dir) {
    const h = mixHistory();
    if (!h) return;
    for (let key = dir < 0 ? h.back() : h.forward(); key; key = dir < 0 ? h.back() : h.forward()) {
      const recipe = mixRecipes.get(key);
      if (recipe && showMix(recipe, false)) return;
    }
    P().rerender();
  }

  function saveMix() {
    return saveResult(mixLast);
  }

  function mixSection() {
    const el = P().el;
    const nodes = [el('h4', { class: 'mdgen-sub', text: 'Mash-up from Your Library' })];
    const h = mixHistory();
    nodes.push(el('div', { class: 'gen-actions' }, [
      el('button', {
        class: 'btn primary', type: 'button', icon: 'dice', text: 'New Mash-up',
        title: 'Draws every part at random from the presets shown in the list',
        onclick: () => rollAll(),
      }),
      el('button', {
        class: 'btn', type: 'button', icon: 'pin', text: 'Use On-Screen Preset',
        title: 'Takes all six parts from the preset on screen; then change them one by one',
        onclick: () => fromScreen(),
      }),
    ]));
    if (mix) {
      for (const s of X().SLOTS) {
        const id = mix[s];
        const p = id && id !== X().NONE ? byId(id) : null;
        nodes.push(el('div', { class: 'mdmix-row' }, [
          el('span', { class: 'mdmix-slot', text: SLOT_LABELS[s] }),
          // The name of the preset is its own name; resident's name in the dictionary
          el('span', { class: 'mdmix-name' + (p ? '' : ' dim-hint'), text: p ? (p.name || p.id) : (id === X().NONE ? 'None' : '—') }),
          el('button', {
            class: 'btn ghost small', type: 'button', icon: 'dice',
            title: 'Draw this part again', 'aria-label': tr('Draw this part again'),
            onclick: () => rollSlot(s),
          }),
        ]));
      }
    }
    nodes.push(el('div', { class: 'gen-actions mdmix-nav' }, [
      el('button', {
        class: 'btn', type: 'button', icon: 'chevron-left', title: 'Previous mash-up',
        disabled: !(h && h.canBack()), onclick: () => mixNav(-1),
      }),
      el('button', {
        class: 'btn', type: 'button', icon: 'chevron-right', title: 'Next mash-up',
        disabled: !(h && h.canForward()), onclick: () => mixNav(1),
      }),
      el('button', {
        class: 'btn', type: 'button', icon: saving ? '' : 'save', text: saving ? 'Saving…' : 'Save to Library',
        disabled: !mixLast || saving,
        onclick: () => saveMix(),
      }),
    ]));
    if (mixLast) {
      const kept = inLibrary(mixLast.id);
      nodes.push(el('div', { class: 'studio-note' }, [
        el('div', { class: 'gen-pair' }, [
          el('span', { class: 'dim-hint', text: 'Last Mash-up' }),
          el('span', { class: 'md-cur mdgen-name', text: mixLast.name }),
          el('span', { class: 'dim-hint', text: 'Status' }),
          el('span', { class: kept ? 'md-ok' : 'dim-hint', icon: kept ? 'check' : '', text: kept ? 'In the library' : 'Preview — not saved' }),
        ]),
      ]));
    }
    nodes.push(el('div', {
      class: 'studio-note dim-hint',
      text: 'Parts are drawn from the presets shown in the MilkDrop panel’s list; its search and filter apply here too. Each part comes whole from one preset and its lines are copied as they are. A preset’s shader may have been written for another preset’s equations, so the result can surprise you. Warp and composite sometimes come out as “none”: then the look’s own echo and gamma run. The arrows go back to earlier mash-ups.',
    }));
    return nodes;
  }

  function axisRow(key, label, lo, hi) {
    const el = P().el;
    const val = el('span', { class: 'val', text: String(axes[key]) });
    const input = el('input', {
      type: 'range', min: 0, max: 100, step: 1, value: axes[key],
      'aria-label': tr(label),
      oninput: (e) => { val.textContent = e.target.value; },
      onchange: (e) => {
        axes[key] = Math.max(0, Math.min(100, Math.round(Number(e.target.value)) || 0));
        regenerate();
      },
    });
    return el('div', { class: 'ctrl' }, [
      el('div', { class: 'row' }, [el('label', { class: 'lbl', text: label }), val]),
      input,
      el('div', { class: 'mdgen-ends dim-hint' }, [el('span', { text: lo }), el('span', { text: hi })]),
    ]);
  }

  function panel() {
    const el = P().el;
    const nodes = [];
    if (!G()) {
      nodes.push(el('div', { class: 'studio-note md-err', text: 'The generator could not be loaded.' }));
      return el('div', {}, nodes);
    }
    for (const [key, label, lo, hi] of AXIS_ROWS) nodes.push(axisRow(key, label, lo, hi));

    const codeIn = el('input', {
      class: 'p-in', type: 'text', value: last ? last.code : '',
      placeholder: tr('e.g. 50-50-50-50-k3x9ab'), spellcheck: 'false', 'aria-label': tr('Code'),
      // Enter also reports the change; a second key listener would generate doubles
      onchange: (e) => fromCode(e.target.value),
    });
    nodes.push(P().row('Code', codeIn));

    nodes.push(el('div', { class: 'gen-actions' }, [
      el('button', {
        class: 'btn primary', type: 'button', icon: 'sparkles', text: 'Generate Preset',
        title: 'Generates and loads a preset from the slider axes',
        onclick: () => regenerate(),
      }),
      el('button', {
        class: 'btn', type: 'button', icon: 'dice', text: 'Shuffle',
        title: 'Same axes, another seed',
        onclick: () => { seed = G().randomSeed(); regenerate(); },
      }),
      el('button', {
        class: 'btn', type: 'button', icon: saving ? '' : 'save', text: saving ? 'Saving…' : 'Save to Library',
        disabled: !last || saving,
        onclick: () => save(),
      }),
    ]));

    if (last) {
      const kept = inLibrary(last.id);
      // Label and value in separate nodes: translation dictionary matches full text
      const chip = (k, v) => el('span', { class: 'gen-chip' }, [el('b', { text: k }), el('i', { text: v })]);
      const chips = el('div', { class: 'gen-chips' }, [
        chip('Movement', MOTION_LABELS[last.parts.motion] || last.parts.motion),
        chip('Waves', String(last.parts.waves.length)),
        chip('Shapes', String(last.parts.shapes.length)),
        chip('Shader', SHADER_LABELS[last.parts.shader] || last.parts.shader),
      ]);
      nodes.push(el('div', { class: 'studio-note' }, [
        el('div', { class: 'gen-pair' }, [
          el('span', { class: 'dim-hint', text: 'Last Generated' }),
          // The name of the preset is its own name, not the interface text (in the language in which it was produced).
          el('span', { class: 'md-cur mdgen-name', text: last.name }),
          el('span', { class: 'dim-hint', text: 'Status' }),
          el('span', { class: kept ? 'md-ok' : 'dim-hint', icon: kept ? 'check' : '', text: kept ? 'In the library' : 'Preview — not saved' }),
        ]),
        chips,
      ]));
    }

    nodes.push(el('div', {
      class: 'studio-note dim-hint',
      text: 'Runs entirely on this computer and connects to no service. Releasing a slider generates again with the same seed; the dice button tries another seed. The code carries the axes and the seed: the same code always gives the same preset. A preview is not written to the library; rating, favorite and tags open once you save it. The motion, wave, shape and shader patterns were written in this app, not taken from any preset pack.',
    }));
    if (X()) for (const n of mixSection()) nodes.push(n);
    return el('div', { class: 'mdgen-panel' }, nodes);
  }

  window.SVMdGenPanel = {
    panel, regenerate, save, fromCode, rollAll, rollSlot, fromScreen, mixNav, saveMix,
    state: () => ({ axes: Object.assign({}, axes), seed, last, mix: mix && Object.assign({}, mix), mixLast }),
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = window.SVMdGenPanel;
})();
