/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Clip deck panel — grid, ignition, countdown, and slot editor.
 *
 * THE TIME IS NOT HERE. Time and tempo are moved from the timeline panel.
 * coming (via SVTimelinePanel.tick call). If the deck had kept its own clock, it would have been two
 * the surface slides apart and things appear that need to be fired in the same shot
 * would decompose.
 *
 * The grid is drawn with DOM (unlike the timeline): the number of cells is small and
 * limited, whereas each cell must have a focusable button —
 * keyboard navigation and MIDI learning require this.
 *
 * PERFORMANCE SURFACE (#637). Resolume's clip grid and Ableton's Session
 * modeled after view: named columns, bar/beat indicator, and
 * general quantization; color, genre, playback progress, and pending slot in the cell.
 * countdown; "+" in the empty cell and type selection with one click. */
(function () {
  const P = () => window.SVPanel;
  const CD = () => window.SVClipDeck;
  const TE = () => window.SVTimelineEdit;
  const tt = (s) => (window.SVI18n && window.SVI18n.t ? window.SVI18n.t(s) : s);

  let engine = null;
  let selected = null; // { row, col }
  let gridHost = null;
  let headHost = null;
  let recorder = null;
  let lastTick = 0;
  let lastBeatKey = '';
  /* Keyboard cursor: same scheme in panel and performance view (1-9 lines,
     A-P starts the column, Enter starts the line). */
  let cursorRow = 0;
  let dragFrom = null; // dragged slot { row, col }
  /* Grid was in keyboard focus: applying scene redraws the panel and
     focus fell on BODY — measured: keyboard was dead after first key. */
  let gridFocus = false;
  const COL_KEYS = 'abcdefghijklmnop';

  function cfg() {
    return P().cfg().clipdeck;
  }

  /* The deck register must be IN CONFIGURATION (#637). First the list is empty
     or a temporary object was returning in an incomplete configuration:grid
     size, slots and row names were written to it and disappeared. old or old
     The line name dictionary may also be missing in a manually edited file. */
  function deckSpec() {
    const c = cfg();
    if (!Array.isArray(c.decks) || !c.decks.length) c.decks = [{ id: 'deck', name: 'A', rows: 6, cols: 6, slots: [], rowNames: {} }];
    const d = c.decks.find((x) => x && x.id === c.activeDeck) || c.decks[0];
    if (!d.rowNames || typeof d.rowNames !== 'object') d.rowNames = {};
    if (!d.colNames || typeof d.colNames !== 'object') d.colNames = {};
    if (!Array.isArray(d.slots)) d.slots = [];
    return d;
  }

  /* The engine's decks are derived from the configuration. Unless the signature changes
     not established: to establish in each square, ringing and prepared slots hold
     it would change objects every frame and the deck would look unstable. */
  let deckSig = null;

  function signature(list) {
    try {
      return JSON.stringify(list);
    } catch (e) {
      return String(Math.random());
    }
  }

  function ensureEngine() {
    const c = cfg();
    if (!engine) {
      engine = new (CD().Engine)({ decks: c.decks });
      engine.on(onEngineEvent);
      deckSig = signature(c.decks);
    } else {
      const sig = signature(c.decks);
      if (sig !== deckSig) {
        engine.decks = (c.decks || []).map(CD().makeDeck);
        deckSig = sig;
      }
    }
    engine.globalQuantize = CD().QUANTIZE_IDS.indexOf(c.defaultQuantize) >= 0 ? c.defaultQuantize : 'bar';
    return engine;
  }

  function syncEngine() {
    ensureEngine();
  }

  function onEngineEvent(type, payload) {
    if (type === 'fire') {
      applySlot(payload);
      if (cfg().recording && recorder) recorder.note(payload.deckId, payload.slot, payload.at);
    } else if (type === 'overrun') {
      P().toast('The follow-action chain is running too fast; firing was capped. Check the clip durations.', 'warn');
    }
    paintGrid();
  }

  /* Apply the contents of the slot/clip.

     Scene and template affect ALL configuration; It is unclear what they will do
     not. Video, image and shader are applied to ONE DESTINATION (#637 CD-3):
     the `target` field of the slot, or the first available target if none exists. Without being told the target
     It does not overwrite any random layer. */
  function applyRef(type, ref, target) {
    if (!ref) return false;
    if (type === 'video' || type === 'image' || type === 'shader') return applyMedia(type, ref, target);
    if (type === 'action') return runActionRef(ref);
    const actions = P().actions ? P().actions() : null;
    if (type === 'scene') {
      if (actions && actions.applyScene) {
        actions.applyScene(ref);
        return true;
      }
      return false;
    }
    if (type === 'palette') {
      const list = (window.SV.GRADIENT_PRESETS || []).concat(P().cfg().userPresets || []);
      const pal = list.find((x) => x && x.name === ref);
      if (!pal || !Array.isArray(pal.colors)) return false;
      const cur = P().cfg();
      cur.background.gradient.colors = pal.colors.slice();
      P().apply();
      return true;
    }
    if (type === 'preset') {
      const T = window.SVTemplates;
      if (!T) return false;
      const tpl = T.TEMPLATES.find((t) => t.id === ref);
      if (!tpl) return false;
      const cur = P().cfg();
      const next = T.apply(cur, tpl, {
        defaultConfig: window.SV.defaultConfig,
        deepMerge: window.SV.deepMerge,
        clone: window.SV.clone,
      });
      /* The configuration object is kept by reference throughout the panel; instead of
         we change the CONTENT instead of putting a new one, otherwise open panels
         it would continue looking at the old object (same reasoning as template-panel.js). */
      for (const k of Object.keys(next)) cur[k] = next[k];
      P().apply();
      return true;
    }
    return false;
  }

  /* We TEMPORARILY take over the toggle setting while the slot is firing.

     First it was written directly and this did permanent damage: a "Cutting"
     fire the slot by setting transition.enabled to false and there
     This means that the user's scene transitions do not work again and
     The reason was nowhere to be seen.

     The user's setting is now retained on the first acquisition; when the deck is closed
     or put back when everything is stopped. When the deck is open, pass the deck
     It's the right behavior to continue — not to take it away permanently. */
  let savedTransition = null;

  /* Store user's setting ONCE. */
  function stashTransition() {
    const c = P().cfg();
    if (c.transition && !savedTransition) savedTransition = window.SV.clone(c.transition);
  }

  function overrideTransition(ev) {
    const c = P().cfg();
    if (!c.transition) return;
    c.transition.enabled = ev.fade > 0;
    if (ev.fade > 0) {
      c.transition.duration = ev.fade;
      if (ev.transition && ev.transition !== 'cut') c.transition.type = ev.transition;
    }
  }

  let releaseTimer = 0;

  /* Return is NOT DEPENDENT ON THE DRAWING. When the panel is redrawn first
     was being made, but the panel is not in that category or is not drawn at all
     The refund never happened and the user's passes remained closed.
     It now returns a timer immediately after the transition completes:
     The deck's setting governs that scene change, then the user's. */
  function scheduleRelease(fade) {
    if (releaseTimer) clearTimeout(releaseTimer);
    const ms = Math.max(120, (Number(fade) || 0) * 1000 + 120);
    releaseTimer = setTimeout(() => {
      releaseTimer = 0;
      releaseTransition();
    }, ms);
  }

  function releaseTransition() {
    if (releaseTimer) {
      clearTimeout(releaseTimer);
      releaseTimer = 0;
    }
    if (!savedTransition) return;
    const c = P().cfg();
    if (c.transition) {
      c.transition.enabled = savedTransition.enabled;
      c.transition.duration = savedTransition.duration;
      c.transition.type = savedTransition.type;
    }
    savedTransition = null;
    P().push(true);
  }

  /* ORDER IS IMPORTANT and found by self-test: applyScene, transition SCENE_KEYS
     rewrites from scene data because it carries it in the list — in the scene
     If there is no transition, it returns to DEFAULT. Passing the deck BEFORE the scene
     this is why typing was useless: the slot has no "Cut" selection
     was counted, and the user's time was also lost.

     Correct order: save user's setting → apply scene → deck's
     write setting → resend. My second post is in the same click
     for the drawing side renders both before the next frame. */
  function applySlot(ev) {
    const slot = ev.slot;
    if (!slot.ref) return;
    // Action has no transition: the user's transition setting is not touched at all
    if (slot.type === 'action') {
      applyRef(slot.type, slot.ref);
      return;
    }
    stashTransition();
    applyRef(slot.type, slot.ref, slot.target);
    overrideTransition(ev);
    P().push(true);
    scheduleRelease(ev.fade);
  }

  // --------------------------------------------------------------------------
  // Action slots: Action list of MIDI/OSC and shortcuts
  // --------------------------------------------------------------------------
  /* Slots reuse the local action catalogue and SVLocalActions.runAction, so scene actions behave consistently. Exclude deck slot/row triggers here: follow actions own that path and recursion could otherwise create loops. */
  function actionOptions() {
    const C = window.SVLocalActions;
    if (!C || !C.allTargets) return [];
    return C.allTargets()
      .filter((t) => t.action && t.action.indexOf('deck') !== 0)
      .map((t) => [t.action, tt(t.label)]);
  }

  function runActionRef(ref) {
    const C = window.SVLocalActions;
    if (!C || !C.runAction) return false;
    if (!actionOptions().some((o) => o[0] === ref)) return false;
    // true: action applied the scene itself (Next Scene), resubmit
    if (C.runAction(ref, P().cfg()) !== true) P().apply();
    return true;
  }

  // --------------------------------------------------------------------------
  // Media slots (#637 CD-3): targets and implementation
  // --------------------------------------------------------------------------
  function layerList() {
    const c = P().cfg();
    return Array.isArray(c.layers) ? c.layers : [];
  }

  // [value, label] — where the type can be applied
  function targetOptions(type) {
    const c = P().cfg();
    const out = [];
    const lname = (l) => l.name || l.id;
    if (type === 'video') {
      out.push(['media', tt('Media (main)')]);
      for (const l of layerList()) if (l.kind === 'media') out.push(['layer:' + l.id, tt('Layer') + ': ' + lname(l)]);
    } else if (type === 'shader') {
      out.push(['vis', tt('Visualizer (main)')], ['bg', tt('Background (main)')]);
      for (const l of layerList()) {
        if (l.kind === 'background' || (l.kind === 'visualizer' && l.type !== 'text' && l.type !== 'nowplaying')) {
          out.push(['layer:' + l.id, tt('Layer') + ': ' + lname(l)]);
        }
      }
    } else if (type === 'image') {
      const items = (c.images && Array.isArray(c.images.items)) ? c.images.items : [];
      items.forEach((it, i) => out.push(['img:' + it.id, tt('Object') + ' ' + (i + 1) + (it.name ? ' · ' + it.name : '')]));
      for (const l of layerList()) {
        if (l.kind !== 'sprites') continue;
        const li = (l.settings && l.settings.images && l.settings.images.items) || [];
        li.forEach((it, i) => out.push(['limg:' + l.id + ':' + it.id, lname(l) + ' · ' + tt('Object') + ' ' + (i + 1)]));
      }
    }
    return out;
  }

  // If the registered destination still exists, then the first available destination (null: none)
  function resolveTarget(type, target) {
    const opts = targetOptions(type);
    if (target && opts.some((o) => o[0] === target)) return target;
    return opts.length ? opts[0][0] : null;
  }

  // Is the shader target background (preset list is filtered by type)
  function shaderKindOf(target) {
    if (target === 'bg') return 'background';
    if (target && target.indexOf('layer:') === 0) {
      const l = layerList().find((x) => x.id === target.slice(6));
      if (l && l.kind === 'background') return 'background';
    }
    return 'visualizer';
  }

  function applyMedia(type, ref, target) {
    const c = P().cfg();
    const to = resolveTarget(type, target);
    if (!to) return false;
    const layer = to.indexOf('layer:') === 0 ? layerList().find((l) => l.id === to.slice(6)) : null;
    if (type === 'video') {
      const patch = { source: 'file', file: ref, enabled: true };
      if (layer) {
        layer.settings = layer.settings || {};
        layer.settings.media = Object.assign({}, layer.settings.media, patch);
        layer.enabled = true;
      } else {
        c.media = Object.assign({}, c.media, patch);
      }
    } else if (type === 'shader') {
      c.custom = c.custom || {};
      if (layer) {
        layer.type = 'custom';
        layer.presetId = ref;
      } else if (to === 'bg') {
        c.background.type = 'custom';
        c.custom.backgroundId = ref;
      } else {
        c.visualizer.type = 'custom';
        c.custom.visualizerId = ref;
      }
    } else if (type === 'image') {
      let items = null;
      let id = '';
      if (to.indexOf('limg:') === 0) {
        const parts = to.split(':');
        const l = layerList().find((x) => x.id === parts[1]);
        items = l && l.settings && l.settings.images && l.settings.images.items;
        id = parts.slice(2).join(':');
      } else {
        items = c.images && c.images.items;
        id = to.slice(4);
        if (c.images) c.images.enabled = true;
      }
      const it = Array.isArray(items) ? items.find((x) => x.id === id) : null;
      if (!it) return false;
      it.src = ref;
    }
    P().apply();
    return true;
  }

  // --------------------------------------------------------------------------
  // Per frame — called from the timeline loop
  // --------------------------------------------------------------------------
  function tick(now, tempoMap) {
    const e = ensureEngine();
    e.update(now, tempoMap);
    lastTick = now;
    paintLive(now, tempoMap);
  }

  // --------------------------------------------------------------------------
  // Dock view — panel and performance view use the same functions
  // --------------------------------------------------------------------------
  const TYPE_LABELS = {
    scene: 'Scene', preset: 'Preset', palette: 'Color Preset', video: 'Video', image: 'Image', shader: 'Shader', action: 'Action',
  };
  const TYPE_ICONS = { scene: 'clapper', preset: 'sparkles', palette: 'palette', video: 'film', image: 'image', shader: 'code', action: 'bolt' };
  const QUANTIZE_LABELS = [
    ['global', 'Global (the deck’s)'],
    ['off', 'Off (immediate)'],
    ['frame', 'Next Frame'],
    ['quarter', 'Quarter Beat'],
    ['half', 'Half Beat'],
    ['beat', 'Beats'],
    ['bar', 'Bars'],
    ['bar2', 'Two Bars'],
    ['bar4', 'Four Bars'],
  ];
  /* Short quantization tag in cell. Fractions and notes ♩ (beat), ▮ (measure)
     TEXT as representation; An “instant” icon. */
  const QUANTIZE_SHORT = { off: '', frame: '1f', quarter: '¼', half: '½', beat: '1♩', bar: '1▮', bar2: '2▮', bar4: '4▮' };
  const QUANTIZE_ICONS = { off: 'bolt' };
  const FOLLOW_ICONS = { stop: 'stop', loop: 'loop', next: 'arrow-down', random: 'dice', goto: 'redirect', none: '' };
  // Firing mode in cell: no icon as trigger is default
  const LAUNCH_ICONS = { trigger: '', toggle: 'play-pause', gate: 'hand' };

  function slotColor(slot) {
    if (!slot) return '';
    if (slot.color) return slot.color;
    const tc = TE() && TE().TYPE_COLORS;
    return (tc && tc[slot.type]) || '#4f8cff';
  }

  // Readable name: the name of the slot, or the name of its source (not the stage ID)
  function slotLabel(slot) {
    if (!slot) return '';
    if (slot.name) return slot.name;
    if (slot.ref) {
      if (slot.type === 'scene') {
        const sc = (P().cfg().scenes || []).find((x) => x && x.id === slot.ref);
        if (sc) return sc.name || sc.id;
      }
      if (slot.type === 'preset' && window.SVTemplates) {
        const tp = window.SVTemplates.TEMPLATES.find((x) => x.id === slot.ref);
        if (tp) return tt(tp.name);
      }
      if (slot.type === 'shader' && window.SVPresets) {
        const sp = window.SVPresets.get(slot.ref);
        if (sp) return sp.name || sp.id;
      }
      // Video: filename; visual: data address is not a readable name
      if (slot.type === 'video') {
        const base = String(slot.ref).split(/[\\/]/).pop() || slot.ref;
        try {
          return decodeURIComponent(base);
        } catch (e) {
          return base;
        }
      }
      if (slot.type === 'image') return tt('Image');
      if (slot.type === 'action') {
        const o = actionOptions().find((x) => x[0] === slot.ref);
        if (o) return o[1];
      }
      return slot.ref;
    }
    return tt(TYPE_LABELS[slot.type] || slot.type);
  }

  function colName(deck, col) {
    const n = deck.colNames && deck.colNames[col];
    return n || String.fromCharCode(65 + (col % 26)) + (col >= 26 ? Math.floor(col / 26) : '');
  }

  /* Slot preview: colors of the referenced scene. In the stage dock
     Same method used.

     An actual frame is NOT captured: so apply the visualizer to that scene.
     It would be necessary to change the scene for the sake of preview. Color
     It is distinguishable from afar in the dark and does not spoil anything. */
  function slotPreview(slot) {
    if (!slot || !slot.ref) return '';
    if (slot.type === 'image' && /^data:image\//.test(slot.ref)) return 'center / cover no-repeat url("' + slot.ref + '")';
    if (slot.type !== 'scene') return '';
    const scenes = (P().cfg().scenes || []);
    const sc = scenes.find((x) => x && x.id === slot.ref);
    const bg = sc && sc.data && sc.data.background;
    if (!bg) return '';
    if (bg.type === 'solid') return bg.solidColor || '';
    const cols = (bg.gradient && bg.gradient.colors) || [];
    if (!cols.length) return '';
    return 'linear-gradient(135deg,' + cols.join(',') + ')';
  }

  /* Playing progress (0..1): time / time in timed slot; indefinitely
     Let the ringing cell be read as a pulse from afar, where the meter is at. */
  function progressOf(a, now, tempoMap) {
    if (!a) return 0;
    if (a.slot.dur) return Math.max(0, Math.min(1, (now - a.startedAt) / a.slot.dur));
    const T = window.SVTimeline;
    if (!T || !tempoMap) return 0;
    const b = T.secondsToBars(tempoMap, now);
    return ((b.beat - 1) + b.tick) / Math.max(1, b.beatsPerBar);
  }

  // --------------------------------------------------------------------------
  // Izgara boyama
  // --------------------------------------------------------------------------
  function cellId(row, col) {
    return 'cdc-' + row + '-' + col;
  }

  function paintGrid() {
    if (!gridHost || !gridHost.isConnected) return;
    const deck = CD().makeDeck(deckSpec());
    const e = ensureEngine();
    /* Multiple decks (#637 CD-2): the slot playing on another deck
       He should not burn the same cell. */
    const mine = (a) => a.deckId === deck.id;
    const active = new Set(e.activeSlots().filter(mine).map((a) => a.slot.row + ':' + a.slot.col));
    const armed = new Set(e.armed.filter(mine).map((a) => a.slot.row + ':' + a.slot.col));
    for (let r = 0; r < deck.rows; r++) {
      for (let c = 0; c < deck.cols; c++) {
        const node = gridHost.querySelector('#' + cellId(r, c));
        if (!node) continue;
        const key = r + ':' + c;
        node.classList.toggle('active', active.has(key));
        node.classList.toggle('armed', armed.has(key));
        node.classList.toggle('sel', !!selected && selected.row === r && selected.col === c);
        if (!active.has(key)) {
          const pg = node.querySelector('.cd-prog');
          if (pg) pg.style.width = '0%';
        }
        if (!armed.has(key)) {
          const cd = node.querySelector('.cd-count');
          if (cd && cd.textContent) cd.textContent = '';
        }
      }
      const rb = gridHost.querySelector('#cdr-' + r);
      if (rb) rb.classList.toggle('cursor', r === cursorRow);
    }
  }

  /* In each frame: countdown, progress bars and hit indicator. lonely
     changing nodes are touched; The grid is not installed. */
  function paintLive(now, tempoMap) {
    if (!gridHost || !gridHost.isConnected) return;
    const e = ensureEngine();
    const id = deckSpec().id;
    for (const a of e.armed) {
      if (a.deckId !== id) continue;
      const node = gridHost.querySelector('#' + cellId(a.slot.row, a.slot.col));
      if (!node) continue;
      const cd = node.querySelector('.cd-count');
      if (cd) cd.textContent = Math.max(0, a.at - now).toFixed(1);
    }
    for (const a of e.activeSlots()) {
      if (a.deckId !== id) continue;
      const node = gridHost.querySelector('#' + cellId(a.slot.row, a.slot.col));
      const pg = node && node.querySelector('.cd-prog');
      if (pg) pg.style.width = (progressOf(a, now, tempoMap) * 100).toFixed(1) + '%';
    }
    paintBeat(now, tempoMap);
  }

  function paintBeat(now, tempoMap) {
    if (!headHost || !headHost.isConnected || !window.SVTimeline || !tempoMap) return;
    const b = window.SVTimeline.secondsToBars(tempoMap, now);
    const key = b.bar + ':' + b.beat + ':' + b.beatsPerBar;
    if (key === lastBeatKey) return;
    lastBeatKey = key;
    const bar = headHost.querySelector('.cd-barnum');
    if (bar) bar.textContent = b.bar + '.' + b.beat;
    const dots = headHost.querySelector('.cd-beats');
    if (!dots) return;
    if (dots.childNodes.length !== b.beatsPerBar) {
      while (dots.firstChild) dots.removeChild(dots.firstChild);
      for (let i = 0; i < b.beatsPerBar; i++) dots.appendChild(P().el('span', { class: 'cd-dot' }));
    }
    for (let i = 0; i < dots.childNodes.length; i++) dots.childNodes[i].classList.toggle('on', i === b.beat - 1);
    const bpm = headHost.querySelector('.cd-bpm');
    const seg = tempoMap[0];
    if (bpm && seg) bpm.textContent = (Math.round(seg.bpm * 10) / 10) + ' BPM';
  }

  // --------------------------------------------------------------------------
  // ignition
  // --------------------------------------------------------------------------
  function clockNow() {
    const tp = window.SVTimelinePanel;
    return tp && tp.transport ? tp.transport().time : lastTick;
  }
  function tempoNow() {
    const tp = window.SVTimelinePanel;
    return tp && tp.transport ? tp.transport().tl.tempo : window.SVTimeline.makeTempoMap([{ t: 0, bpm: 120 }]);
  }

  /* IGNITION of slot without source. It has a name but its source is an empty nest
     primes, counts down, fires and nothing happens — user
     For this means "the deck is working erratically". to tell the reason,
     Better than doing nothing silently. */
  function launch(row, col) {
    const deck = CD().makeDeck(deckSpec());
    const slot = CD().getSlot(deck, row, col);
    if (slot && !slot.ref) {
      P().toast('This slot has no source. Pick a scene, template or color preset from the Source list below.', 'warn');
      selected = { row, col };
      P().rerender();
      return;
    }
    const e = ensureEngine();
    e.launch(deckSpec().id, row, col, clockNow(), tempoNow());
    if (window.SVTimelinePanel) window.SVTimelinePanel.start();
    paintGrid();
  }

  /* PRESS and RELEASE (#637 CD-2): depending on the firing mode of the slot. cell,
     keyboard and performance view call this; release in door mode
     Returns the column to the previous slot. */
  /* true if the slot was stolen. This is how MCP removes the slot outside the grid or the empty slot.
     separates; It used to return ok:true for row:99. */
  function press(row, col) {
    const deck = CD().makeDeck(deckSpec());
    const slot = CD().getSlot(deck, row, col);
    if (!slot) return false;
    if (!slot.ref) {
      launch(row, col); // Warning of the resourceless home in one place
      return false;
    }
    ensureEngine().press(deck.id, row, col, clockNow(), tempoNow());
    if (window.SVTimelinePanel) window.SVTimelinePanel.start();
    paintGrid();
    return true;
  }

  function release(row, col) {
    if (ensureEngine().release(deckSpec().id, row, col, clockNow())) paintGrid();
  }

  /* Keyboard: when the grid is in focus. When typing in (column name) in the text box
     does not interfere; key repeat does not count as a second press (door mode would vibrate). */
  function onGridKey(e, down) {
    const tg = e.target;
    const tag = tg && tg.tagName ? tg.tagName.toLowerCase() : '';
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const deck = CD().makeDeck(deckSpec());
    const k = String(e.key || '');
    let done = false;
    if (down && k >= '1' && k <= '9' && k.length === 1) {
      cursorRow = Math.min(deck.rows - 1, Number(k) - 1);
      done = true;
    } else if (down && (k === 'ArrowDown' || k === 'ArrowUp')) {
      cursorRow = Math.max(0, Math.min(deck.rows - 1, cursorRow + (k === 'ArrowDown' ? 1 : -1)));
      done = true;
    } else if (down && k === 'Enter') {
      launchRow(cursorRow);
      done = true;
    } else {
      const col = COL_KEYS.indexOf(k.toLowerCase());
      if (down && k.length === 1 && col >= 0 && col < deck.cols) {
        if (!e.repeat) {
          const row = cursorRow;
          const sl = CD().getSlot(deck, row, col);
          press(row, col);
          /* Door: release Hearing from the WINDOW. Press to apply the scene
             Because it redraws the panel, releasing the key restores the old grid.
             It never arrived and the door remained open. */
          if (sl && sl.launch === 'gate' && typeof window !== 'undefined' && window.addEventListener) {
            const up = (ev) => {
              if (String(ev.key || '').toLowerCase() !== k.toLowerCase()) return;
              window.removeEventListener('keyup', up, true);
              release(row, col);
            };
            window.addEventListener('keyup', up, true);
          }
        }
        done = true;
      }
    }
    if (!done) return;
    if (e.preventDefault) e.preventDefault();
    paintGrid();
  }

  function launchRow(row) {
    const deck = CD().makeDeck(deckSpec());
    let empty = 0;
    for (let c = 0; c < deck.cols; c++) {
      const sl = CD().getSlot(deck, row, c);
      if (sl && !sl.ref) empty++;
    }
    if (empty) {
      P().toast(empty + ' slots have no source selected and will be skipped.', 'warn');
    }
    const e = ensureEngine();
    e.launchRow(deckSpec().id, row, clockNow(), tempoNow());
    if (window.SVTimelinePanel) window.SVTimelinePanel.start();
    paintGrid();
  }

  function stopColumn(col) {
    ensureEngine().stopColumn(deckSpec().id, col);
    paintGrid();
  }

  function stopAll() {
    ensureEngine().stopAll();
    releaseTransition();
    P().apply();
    paintGrid();
  }

  /* The Performance livery uses the same engine and the same clock; own
     If it established the firing path, the quantization would diverge in two places. */
  const api = {
    panel,
    tick,
    engine: () => ensureEngine(),
    // Press matching the firing mode; performance view also uses this
    launchSlot: press,
    releaseSlot: release,
    applyRef,
    targetOptions,
    // The timeline's media clips use the same target list and selector
    resolveTarget,
    mediaPicker,
    /* Timeline clip with its own transition time: same path as slots
       (The user's transition setting is stored and put back when the transition is completed). */
    applyFaded: (type, ref, fade, target) => applySlot({ slot: { type, ref, target }, fade: Number(fade) || 0 }),
    /* So that the self-test can verify the source lists. */
    refOptions: (t) => refOptions(t),
    launchRow,
    stopColumn,
    stopAll,
    // So that the performance view draws the cell in the same way
    slotLabel,
    slotColor,
    colName,
    progressOf,
    TYPE_ICONS,
    _select: (s) => { selected = s; },
    _key: onGridKey,
    _cursor: () => cursorRow,
  };
  if (typeof window !== 'undefined') window.SVClipDeckPanel = api;

  // --------------------------------------------------------------------------
  // Panel interface
  // --------------------------------------------------------------------------
  let moreOpen = false;

  function panel() {
    const p = P();
    const el = p.el;
    const c = cfg();
    const host = el('div', { class: 'cd-panel' });

    host.appendChild(
      p.row(
        'Enable Clip Deck',
        (() => {
          const box = el('input', { type: 'checkbox' });
          box.checked = !!c.enabled;
          box.addEventListener('change', () => {
            c.enabled = box.checked;
            if (!box.checked) {
              ensureEngine().stopAll();
              releaseTransition(); // return user's pass setting
            }
            p.apply();
            if (box.checked && window.SVTimelinePanel) window.SVTimelinePanel.start();
          });
          return el('label', { class: 'switch' }, [box, el('span', { class: 'track' })]);
        })()
      )
    );

    if (!c.enabled) {
      /* Return the user's pass setting if the deck is closed. only
         It was not enough to return the key when pressed: the configuration is different
         It can also be closed in other ways (settings file loading, external configuration)
         and in that case the user's toggles would remain closed. */
      releaseTransition();
      host.appendChild(
        el('div', {
          class: 'ctrl settings-io-note',
          text: 'The clip deck is off. Turn it on and the beat grid runs continuously, firing slots aligned to the bar.',
        })
      );
      return host;
    }

    /* Automatic VJ also changes scene. When both are on at the same time, you can watch the scene
       They take it from each other. We do not block — user Automatic
       Might want to use VJ for color and deck for scenery — but
       If we don't, it will appear as "the deck is working unstable". */
    const av = p.cfg().autovj;
    if (av && av.enabled && (av.source === 'scenes' || av.source === 'all')) {
      host.appendChild(
        el('div', {
          class: 'ctrl settings-io-note warn',
          text: 'Auto VJ changes scenes too. With both running they take the scene from each other; turning one off, or setting Auto VJ\'s source to Color Presets, is more predictable.',
        })
      );
    }

    syncEngine();
    const deck = CD().makeDeck(deckSpec());

    host.appendChild(deckTabs());
    host.appendChild(headBar());

    // --- Izgara ---
    const grid = el('div', { class: 'cd-grid' });
    grid.style.gridTemplateColumns = 'minmax(76px, auto) repeat(' + deck.cols + ', minmax(84px, 1fr))';

    // Header row: column name and stop
    grid.appendChild(el('div', { class: 'cd-corner', text: tt('Scene') }));
    for (let col = 0; col < deck.cols; col++) {
      const cc = col;
      const name = el('input', {
        class: 'cd-colname', type: 'text', value: deck.colNames[col] || '',
        placeholder: colName({ colNames: {} }, col), title: 'Column name — one slot plays per column at a time',
      });
      name.addEventListener('change', () => {
        const d = deckSpec();
        d.colNames = Object.assign({}, d.colNames);
        const v = name.value.trim();
        if (v) d.colNames[cc] = v;
        else delete d.colNames[cc];
        p.apply();
      });
      const stop = el('button', { class: 'cd-stop', type: 'button', title: 'Stop this column', icon: 'stop' });
      stop.addEventListener('click', () => stopColumn(cc));
      grid.appendChild(el('div', { class: 'cd-colhead' }, [name, stop]));
    }

    for (let row = 0; row < deck.rows; row++) {
      const rn = deck.rowNames[row] || String(row + 1);
      const rowBtn = el('button', { class: 'cd-rowlaunch' + (row === cursorRow ? ' cursor' : ''), type: 'button', id: 'cdr-' + row, title: 'Launch the whole row as a scene', icon: 'play', text: rn });
      const rr = row;
      rowBtn.addEventListener('click', () => launchRow(rr));
      grid.appendChild(rowBtn);

      for (let col = 0; col < deck.cols; col++) {
        grid.appendChild(cellNode(deck, row, col));
      }
    }
    gridHost = grid;
    if (cursorRow >= deck.rows) cursorRow = 0;
    const wrap = el('div', { class: 'cd-gridwrap', tabindex: '0', title: 'Keyboard: 1-9 selects a row, A-P fires that row’s slot, Enter launches the row' }, [grid]);
    wrap.addEventListener('keydown', (e) => onGridKey(e, true));
    wrap.addEventListener('focus', () => { gridFocus = true; });
    // Loss of the removed grid in redrawing is not considered as loss of focus
    wrap.addEventListener('blur', () => setTimeout(() => { if (wrap.isConnected) gridFocus = false; }, 0));
    host.appendChild(wrap);
    if (gridFocus) setTimeout(() => { if (wrap.isConnected && wrap.focus) wrap.focus({ preventScroll: true }); }, 0);
    // The window in the background does not frame; painting with timer
    setTimeout(paintGrid, 0);

    // --- Slot organizer ---
    host.appendChild(slotEditor(deck));

    // --- Settings that change infrequently ---
    host.appendChild(moreSettings(deck));
    return host;
  }

  function cellNode(deck, row, col) {
    const p = P();
    const el = p.el;
    const slot = CD().getSlot(deck, row, col);
    const kids = [];
    if (slot) {
      const prev = slotPreview(slot);
      if (prev) kids.push(el('span', { class: 'cd-thumb', style: 'background:' + prev }));
      kids.push(el('span', { class: 'cd-color', style: 'background:' + slotColor(slot) }));
      kids.push(el('span', { class: 'cd-name', icon: TYPE_ICONS[slot.type], text: slotLabel(slot) }));
      /* Bottom line: firing mode · quantization · tracking · duration. Every piece or
         icon or text; separator between them. */
      const qk = slot.quantize === 'global' ? '' : slot.quantize;
      const parts = [
        { icon: LAUNCH_ICONS[slot.launch] || '' },
        { icon: QUANTIZE_ICONS[qk] || '', text: QUANTIZE_SHORT[qk] || '' },
        { icon: FOLLOW_ICONS[slot.follow] || '' },
        /* When the time is calculated from the measure (8 measures at 124 BPM = 15.4838…)
           the raw number was written and did not fit on the line; a tithe is enough. */
        { text: slot.dur ? +(+slot.dur).toFixed(1) + 's' : '' },
      ].filter((x) => x.icon || x.text);
      const meta = [];
      parts.forEach((x, i) => {
        if (i) meta.push(el('span', { class: 'cd-sep', text: '·' }));
        meta.push(x.icon ? el('span', { icon: x.icon }) : el('span', { text: x.text }));
      });
      kids.push(el('span', { class: 'cd-meta' }, meta));
      kids.push(el('span', { class: 'cd-progwrap' }, [el('span', { class: 'cd-prog' })]));
    } else {
      kids.push(el('span', { class: 'cd-plus', text: '+' }));
    }
    kids.push(el('span', { class: 'cd-count', text: '' }));
    const cell = el('button', {
      class: 'cd-cell' + (slot ? ' filled' : ' empty') + (slot && !slot.ref ? ' noref' : ''),
      type: 'button',
      id: cellId(row, col),
      title: slot
        ? (slot.ref ? slotLabel(slot) + ' — ' + tt('click: fire · Shift+click: edit') : 'No source — click to pick one')
        : 'Empty slot — click to add',
    }, kids);
    if (slot && cell.style && cell.style.setProperty) cell.style.setProperty('--slot', slotColor(slot));
    const gate = !!(slot && slot.ref && slot.launch === 'gate');
    cell.addEventListener('click', (e) => {
      selected = { row, col };
      // Door mode works with press and hold (below); click so it doesn't fire a second time
      if (gate && !e.shiftKey) {
        paintGrid();
        return;
      }
      /* Clicking on an occupied slot fires it, clicking on an empty slot fires the editor.
         opens. Shift clicking also only selects the occupied slot — in live
         to avoid accidentally firing it. Right click also edits. */
      if (slot && !e.shiftKey) press(row, col);
      else p.rerender();
    });
    if (gate) {
      cell.addEventListener('mousedown', (e) => {
        if ((e.button != null && e.button !== 0) || e.shiftKey) return;
        press(row, col);
        const up = () => {
          window.removeEventListener('mouseup', up);
          release(row, col);
        };
        window.addEventListener('mouseup', up);
      });
    }
    /* Drag-and-drop (#637 CD-2): occupied slot is moved to another cell; full
       If left in the cell, the two will switch places. Copies with Ctrl or Alt. */
    if (slot) {
      cell.setAttribute('draggable', 'true');
      cell.addEventListener('dragstart', (e) => {
        dragFrom = { row, col };
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'copyMove';
          e.dataTransfer.setData('text/plain', 'cd:' + row + ':' + col);
        }
      });
      cell.addEventListener('dragend', () => { dragFrom = null; });
    }
    cell.addEventListener('dragover', (e) => {
      if (!dragFrom) return;
      if (e.preventDefault) e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = e.ctrlKey || e.altKey ? 'copy' : 'move';
      cell.classList.add('drop');
    });
    cell.addEventListener('dragleave', () => cell.classList.remove('drop'));
    cell.addEventListener('drop', (e) => {
      if (e.preventDefault) e.preventDefault();
      cell.classList.remove('drop');
      const from = dragFrom;
      dragFrom = null;
      if (!from) return;
      const live = CD().makeDeck(deckSpec());
      if (!CD().moveSlot(live, from, { row, col }, !!(e.ctrlKey || e.altKey))) return;
      deckSpec().slots = CD().slotList(live);
      selected = { row, col };
      p.apply();
    });
    cell.addEventListener('contextmenu', (e) => {
      if (e.preventDefault) e.preventDefault();
      selected = { row, col };
      p.rerender();
    });
    return cell;
  }

  /* Deck tabs (#637 CD-2): multiple decks in Resolume
     like composition pages. Stealing slots do not stop when the deck changes;
     Each deck has separate columns. */
  function deckTabs() {
    const p = P();
    const el = p.el;
    const c = cfg();
    const cur = deckSpec();
    const bar = el('div', { class: 'cd-tabs' });
    const e = ensureEngine();
    for (const d of c.decks) {
      const live = e.activeSlots().some((a) => a.deckId === d.id);
      const b = el('button', { class: 'cd-tab' + (d.id === cur.id ? ' on' : '') + (live ? ' live' : ''), type: 'button', text: d.name || d.id,
        title: live ? 'A slot is playing in this deck' : 'Show this deck' });
      b.addEventListener('click', () => {
        if (d.id === cur.id) return;
        c.activeDeck = d.id;
        selected = null;
        cursorRow = 0;
        p.apply();
      });
      bar.appendChild(b);
    }
    const add = el('button', { class: 'cd-tab add', type: 'button', icon: 'plus', title: 'New deck' });
    add.addEventListener('click', () => {
      const d = newDeck(c, { rows: 4, cols: 4 });
      c.decks.push(d);
      c.activeDeck = d.id;
      selected = null;
      p.apply();
    });
    bar.appendChild(add);
    return bar;
  }

  // New deck with unique ID and next letter name
  function newDeck(c, base) {
    const ids = new Set(c.decks.map((d) => d.id));
    let n = c.decks.length;
    let id = 'deck' + n;
    while (ids.has(id)) id = 'deck' + ++n;
    const names = new Set(c.decks.map((d) => d.name));
    let k = c.decks.length;
    let name = String.fromCharCode(65 + (k % 26));
    while (names.has(name) && k < 200) name = String.fromCharCode(65 + (++k % 26)) + (k >= 26 ? Math.floor(k / 26) : '');
    return Object.assign({ rows: 4, cols: 4, slots: [], rowNames: {}, colNames: {} }, JSON.parse(JSON.stringify(base || {})), { id, name });
  }

  // Title bar: measure.beat, beats, tempo, global quantization, stop, performance
  function headBar() {
    const p = P();
    const el = p.el;
    const c = cfg();
    const qSel = select(QUANTIZE_LABELS.filter(([v]) => v !== 'global'), c.defaultQuantize || 'bar', (v) => {
      c.defaultQuantize = v;
      ensureEngine();
      p.apply();
    });
    qSel.title = tt('Global quantise: slots set to “Global” fire on this grid');
    const perf = el('button', { class: 'btn small', type: 'button', icon: 'sliders', text: 'Performance View', title: 'Full screen, large targets, keyboard driven' });
    perf.addEventListener('click', () => {
      if (window.SVPerformView) window.SVPerformView.open();
    });
    const stop = el('button', { class: 'btn small danger', type: 'button', icon: 'stop', text: 'Stop Everything' });
    stop.addEventListener('click', stopAll);
    lastBeatKey = '';
    const bar = el('div', { class: 'cd-head' }, [
      el('div', { class: 'cd-clock', title: 'Bar.beat' }, [
        el('span', { class: 'cd-barnum', text: '1.1' }),
        el('span', { class: 'cd-beats' }),
      ]),
      el('span', { class: 'cd-bpm', text: '' }),
      el('label', { class: 'cd-q' }, [el('span', { class: 'cd-lbl', text: 'Quantisation' }), qSel]),
      el('span', { class: 'cd-spacer' }),
      perf,
      stop,
    ]);
    headHost = bar;
    setTimeout(() => paintBeat(clockNow(), tempoNow()), 0);
    return bar;
  }

  function numInput(value, min, max, step, onChange) {
    const i = P().el('input', { class: 'num tl-num', type: 'number', min: String(min), max: String(max), step: String(step) });
    i.value = String(Math.round(value * 1000) / 1000);
    i.addEventListener('change', () => {
      const v = Number(i.value);
      if (!isFinite(v)) {
        i.value = String(value);
        return;
      }
      onChange(Math.max(min, Math.min(max, v)));
    });
    return i;
  }

  function select(pairs, value, onChange) {
    const s = P().el('select', { class: 'sel' });
    for (const [v, label, raw] of pairs) {
      const o = P().el('option', { value: v, translate: typeof raw !== 'undefined' && raw ? 'no' : 'yes', text: label });
      if (v === value) o.selected = true;
      s.appendChild(o);
    }
    s.addEventListener('change', () => onChange(s.value));
    return s;
  }

  function textInput(value, onChange, placeholder) {
    const i = P().el('input', { class: 'txt', type: 'text', value: value || '', placeholder: placeholder || '' });
    i.addEventListener('change', () => onChange(i.value.trim()));
    return i;
  }

  /* Source selector — same rationale as in timeline: user scene
     should not have to memorize the ID. If there are no records, instead of the empty list
     A note saying this is shown. */
  function refOptions(type) {
    const c = P().cfg();
    if (type === 'scene') return (c.scenes || []).map((sc) => [sc.id, sc.name || sc.id, true]);
    if (type === 'preset') {
      const T = window.SVTemplates;
      if (!T) return [];
      return T.TEMPLATES.map((t) => [t.id, tt((t.group ? t.group + ' · ' : '') + t.name), true]);
    }
    if (type === 'palette') {
      return (window.SV.GRADIENT_PRESETS || [])
        .map((g) => [g.name, tt(g.name), true])
        .concat((c.userPresets || []).map((g) => [g.name, g.name, true]));
    }
    if (type === 'action') return actionOptions();
    return null;
  }

  /* Media source: video file (system window), image (data from file
     address; same format as visual objects) or Studio shader preset
     (visualizer or background presets depending on the type of target). */
  function mediaPicker(spec, target, save) {
    const el = P().el;
    if (spec.type === 'shader') {
      const kind = shaderKindOf(target);
      const list = window.SVPresets ? window.SVPresets.byKind(kind).filter((x) => x.engine === 'shader') : [];
      if (!list.length) return el('div', { class: 'ctrl settings-io-note', text: 'No Studio presets yet. Create a shader preset in the Studio section.' });
      const pairs = [['', '— select —']].concat(list.map((x) => [x.id, x.name || x.id, true]));
      return select(pairs, spec.ref || '', (v) => save({ ref: v }));
    }
    const name = spec.ref ? slotLabel(Object.assign({}, spec, { name: '' })) : tt('not selected');
    const btn = el('button', { class: 'btn small', type: 'button', icon: spec.type === 'video' ? 'film' : 'image', text: spec.type === 'video' ? 'Choose Video' : 'Choose Image' });
    btn.addEventListener('click', async () => {
      if (spec.type === 'video') {
        const r = window.api && window.api.pickVideo ? await window.api.pickVideo() : null;
        if (r && r.url) save({ ref: r.url, name: spec.name || r.name || '' });
        return;
      }
      pickImage((url) => save({ ref: url }));
    });
    return el('div', { class: 'tl-inline' }, [btn, el('span', { class: 'dim-hint', translate: 'no', text: name })]);
  }

  function pickImage(cb) {
    if (typeof document === 'undefined' || !document.createElement) return;
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.style.display = 'none';
    input.addEventListener('change', () => {
      const file = input.files && input.files[0];
      if (!file) return;
      const reader = new FileReader();
      // A file that cannot be opened (e.g. text named .png) will not be written to the slot
      reader.onload = async () => {
        const ok = window.SVPanel && window.SVPanel.imageOk ? await window.SVPanel.imageOk(reader.result) : true;
        if (ok) cb(reader.result);
      };
      reader.readAsDataURL(file);
    });
    document.body.appendChild(input);
    input.click();
    setTimeout(() => input.remove(), 1000);
  }

  function refPicker(type, value, onChange) {
    const el = P().el;
    const opts = refOptions(type);
    if (opts === null) {
      const i = el('input', { class: 'txt', type: 'text', value: value || '', placeholder: 'file path or id' });
      i.addEventListener('change', () => onChange(i.value.trim()));
      return i;
    }
    if (!opts.length) {
      const t = type === 'scene'
        ? 'No scenes saved yet. Save one from the Scene section.'
        : 'There is nothing to pick for this type.';
      return el('div', { class: 'ctrl settings-io-note', text: t });
    }
    const sel = el('select', { class: 'sel' });
    sel.appendChild(el('option', { value: '', text: '— select —' }));
    for (const [v, label, raw] of opts) {
      const o = el('option', { value: v, translate: typeof raw !== 'undefined' && raw ? 'no' : 'yes', text: label });
      if (v === value) o.selected = true;
      sel.appendChild(o);
    }
    sel.addEventListener('change', () => onChange(sel.value));
    return sel;
  }

  // Transition types from transition engine: selection instead of free text (#637)
  function transitionPairs() {
    const T = window.SVTransition;
    const out = [['', 'Global setting (Transition card)']];
    if (T && T.TRANSITION_IDS) for (const id of T.TRANSITION_IDS) out.push([id, (T.TRANSITIONS[id] && T.TRANSITIONS[id].label) || id]);
    return out;
  }

  function slotEditor(deck) {
    const p = P();
    const el = p.el;
    const box = el('div', { class: 'cd-editor' });
    if (!selected || selected.row >= deck.rows || selected.col >= deck.cols) {
      selected = null;
      box.appendChild(el('div', { class: 'ctrl settings-io-note', text: 'Click an empty slot to add one. Clicking a filled slot fires it; Shift-click or right-click to edit.' }));
      return box;
    }
    const cur = CD().getSlot(deck, selected.row, selected.col);
    const at = { row: selected.row, col: selected.col };
    const where = (deck.rowNames[at.row] || String(at.row + 1)) + ' · ' + colName(deck, at.col);

    const save = (patch) => {
      const base = CD().getSlot(CD().makeDeck(deckSpec()), at.row, at.col) || CD().makeSlot({ row: at.row, col: at.col, quantize: 'global' });
      const merged = Object.assign({}, base, patch, { row: at.row, col: at.col });
      const live = CD().makeDeck(deckSpec());
      CD().setSlot(live, at.row, at.col, merged);
      deckSpec().slots = CD().slotList(live);
      p.apply();
    };

    const act = (text, title, fn, cls) => {
      const [ico, txt] = Array.isArray(text) ? text : ['', text];
      const b = el('button', { class: 'btn small' + (cls ? ' ' + cls : ''), type: 'button', icon: ico, text: txt, title });
      b.addEventListener('click', fn);
      return b;
    };

    // Empty nest: select a type with one click and a nest will be created
    if (!cur) {
      box.appendChild(el('div', { class: 'cd-editor-head', text: tt('Empty slot') + ' · ' + where }));
      const types = el('div', { class: 'cd-typepick' });
      for (const t of ['scene', 'preset', 'palette', 'video', 'image', 'shader']) {
        types.appendChild(act([TYPE_ICONS[t], tt(TYPE_LABELS[t])], 'Create a slot of this type', () => save({ type: t, ref: '', fade: CD().DEFAULT_FADE[t] })));
      }
      box.appendChild(types);
      box.appendChild(el('div', { class: 'ctrl settings-io-note', text: 'Pick a type, then its source. Video, image and shader slots apply to a target (the main media, a layer or an image object).' }));
      return box;
    }

    const spec = cur;
    box.appendChild(el('div', { class: 'cd-editor-head' }, [
      el('span', { class: 'cd-editor-sw', style: 'background:' + slotColor(spec) }),
      el('span', { icon: TYPE_ICONS[spec.type], text: slotLabel(spec) }),
      el('span', { class: 'cd-editor-where', text: where }),
    ]));
    box.appendChild(el('div', { class: 'tl-actions' }, [
      act(['play', 'Fire'], 'Fire this slot on its quantise grid', () => launch(at.row, at.col)),
      act(['stop', 'Stop Column'], 'Stop the slot playing in this column', () => stopColumn(at.col)),
      act(['trash', 'Clear Slot'], 'Delete the slot', () => {
        const live = CD().makeDeck(deckSpec());
        CD().setSlot(live, at.row, at.col, null);
        deckSpec().slots = CD().slotList(live);
        selected = null;
        p.apply();
      }, 'danger'),
    ]));

    const grid = el('div', { class: 'tl-insp-grid' });
    box.appendChild(grid);
    grid.appendChild(p.row('Name', textInput(spec.name, (v) => save({ name: v }), slotLabel(Object.assign({}, spec, { name: '' })))));
    grid.appendChild(
      p.row('Type', select(
        [['scene', 'Scene'], ['preset', 'Preset'], ['palette', 'Color Preset'], ['video', 'Video'], ['image', 'Image'], ['shader', 'Shader'], ['action', 'Action']],
        spec.type,
        /* When the genre changes, the source list also changes; clean the old one,
           Otherwise, the scene ID remains in the template field. */
        (v) => save({ type: v, ref: '', fade: CD().DEFAULT_FADE[v] })
      ))
    );
    if (spec.type === 'video' || spec.type === 'image' || spec.type === 'shader') {
      const tOpts = targetOptions(spec.type);
      const tNow = resolveTarget(spec.type, spec.target);
      grid.appendChild(p.row('Source', mediaPicker(spec, tNow, save)));
      if (tOpts.length) {
        grid.appendChild(p.row('Target', select(tOpts, tNow, (v) => save({ target: v }))));
      }
    } else {
      grid.appendChild(p.row('Source', refPicker(spec.type, spec.ref, (v) => save({ ref: v }))));
    }
    const col = el('input', { class: 'tl-swatch big', type: 'color', value: slotColor(spec) });
    col.addEventListener('change', () => save({ color: col.value }));
    const colReset = act(['reset'], 'Take the color from the type', () => save({ color: '' }));
    grid.appendChild(p.row('Color', el('div', { class: 'tl-inline' }, [col, colReset])));
    grid.appendChild(p.row('Quantisation', select(QUANTIZE_LABELS, spec.quantize, (v) => save({ quantize: v }))));
    grid.appendChild(p.row('Launch Mode', select(
      [['trigger', 'Trigger (every press fires)'], ['toggle', 'Toggle (a second press stops)'], ['gate', 'Gate (plays while held)']],
      spec.launch || 'trigger',
      (v) => save({ launch: v })
    )));
    // There is no transition of action; These lines wouldn't change anything about him
    if (spec.type !== 'action') grid.appendChild(p.row('Trigger', select([['fade', 'Fade'], ['cut', 'Cut']], spec.trigger, (v) => save({ trigger: v }))));
    if (spec.trigger !== 'cut' && spec.type !== 'action') {
      grid.appendChild(p.row('Transition Type', select(transitionPairs(), spec.transition, (v) => save({ transition: v }))));
      grid.appendChild(p.row('Fade Time (s)', numInput(spec.fade, 0, 30, 0.05, (v) => save({ fade: v }))));
    }
    grid.appendChild(
      p.row('Duration (s, blank = open-ended)', (() => {
        const i = el('input', { class: 'num tl-num', type: 'number', min: '0', step: '0.05' });
        i.value = spec.dur == null ? '' : String(spec.dur);
        i.addEventListener('change', () => save({ dur: i.value === '' ? null : Number(i.value) }));
        return i;
      })())
    );
    grid.appendChild(
      p.row('Follow Action', select(
        [
          ['none', 'None (stay put)'],
          ['stop', 'Stop'],
          ['loop', 'Loop'],
          ['next', 'Next Slot'],
          ['random', 'Random in Column'],
          ['goto', 'Go to Slot'],
        ],
        spec.follow,
        (v) => save({ follow: v })
      ))
    );
    if (spec.follow !== 'none' && spec.follow !== 'stop' && spec.dur == null) {
      box.appendChild(el('div', { class: 'ctrl settings-io-note warn', text: 'Follow actions run when the duration ends, and this slot has none. Enter a duration.' }));
    }
    if (spec.follow === 'goto') {
      /* Target row and column with selection (#637). First it was "row:column" text and
         It was not clear whether it was counted from zero or one. Model same text
         keeps: "row:column", from scratch. */
      const parts = String(spec.followTarget || '').split(':');
      const tr = Math.max(0, Math.min(deck.rows - 1, Math.round(Number(parts[0])) || 0));
      const tc = parts.length > 1 && parts[1] !== '' ? Math.max(0, Math.min(deck.cols - 1, Math.round(Number(parts[1])) || 0)) : at.col;
      const rows = [];
      for (let r = 0; r < deck.rows; r++) rows.push([String(r), deck.rowNames[r] || String(r + 1)]);
      const cols = [];
      for (let c2 = 0; c2 < deck.cols; c2++) cols.push([String(c2), colName(deck, c2)]);
      let rSel = null;
      let cSel = null;
      const put = () => save({ followTarget: rSel.value + ':' + cSel.value });
      rSel = select(rows, String(tr), put);
      cSel = select(cols, String(tc), put);
      grid.appendChild(p.row('Target Slot', el('div', { class: 'tl-inline' }, [rSel, cSel])));
    }
    const rowAt = at.row;
    /* The row name is here in a text box. First "Name Row"
       button was opening `window.prompt`: Electron does not support it, button
       it was doing nothing (and throwing an error if the line name dictionary was missing). */
    grid.appendChild(p.row('Row Name', textInput(deckSpec().rowNames[rowAt] || '', (v) => {
      const d = deckSpec();
      d.rowNames = Object.assign({}, d.rowNames);
      if (v) d.rowNames[rowAt] = v;
      else delete d.rowNames[rowAt];
      p.apply();
    }, String(rowAt + 1))));
    if (spec.type === 'action') {
      box.appendChild(el('div', { class: 'ctrl settings-io-note', text: 'An action runs the same action as a MIDI or OSC mapping. Transition settings do not apply to actions.' }));
    } else if ((spec.type === 'video' || spec.type === 'image' || spec.type === 'shader') && !targetOptions(spec.type).length) {
      box.appendChild(el('div', { class: 'ctrl settings-io-note warn', text: spec.type === 'image'
        ? 'An image slot replaces the picture of an image object, and there are none yet. Add one in Scene › Visual Objects.'
        : 'There is no suitable target for this type.' }));
    }
    return box;
  }

  // Infrequent variables: grid size and record in chart
  function moreSettings(deck) {
    const p = P();
    const el = p.el;
    const c = cfg();
    const box = el('details', { class: 'tl-more' });
    if (moreOpen || c.recording) box.setAttribute('open', '');
    box.addEventListener('toggle', () => { moreOpen = !!box.open; });
    box.appendChild(el('summary', { text: 'Deck, grid and recording' }));
    box.appendChild(p.row('Deck Name', textInput(deckSpec().name || '', (v) => {
      deckSpec().name = v || deckSpec().name;
      p.apply();
    })));
    const deckAct = (text, title, fn, cls) => {
      const [ico, txt] = Array.isArray(text) ? text : ['', text];
      const b = el('button', { class: 'btn small' + (cls ? ' ' + cls : ''), type: 'button', icon: ico, text: txt, title });
      b.addEventListener('click', fn);
      return b;
    };
    const acts = [deckAct(['copy', 'Duplicate Deck'], 'A copy of this deck: the same slots, in a new tab', () => {
      const src = deckSpec();
      const d = newDeck(c, { rows: src.rows, cols: src.cols, slots: src.slots, rowNames: src.rowNames, colNames: src.colNames });
      c.decks.push(d);
      c.activeDeck = d.id;
      selected = null;
      p.apply();
    })];
    if (c.decks.length > 1) {
      acts.push(deckAct(['trash', 'Delete Deck'], 'Delete this deck and its slots', () => {
        const d = deckSpec();
        p.confirm(tt('Delete the deck?') + ' ' + (d.name || d.id)).then((ok) => {
          if (!ok) return;
          // Stop stealing slots so there are no more firings from a deleted deck
          const deckEng = ensureEngine();
          for (let col = 0; col < (d.cols || 0); col++) deckEng.stopColumn(d.id, col);
          c.decks = c.decks.filter((x) => x !== d);
          c.activeDeck = c.decks[0].id;
          selected = null;
          p.apply();
        });
      }, 'danger'));
    }
    box.appendChild(el('div', { class: 'tl-actions' }, acts));
    box.appendChild(
      p.row(
        'Grid Size',
        el('div', { class: 'tl-inline' }, [
          numInput(deck.rows, 1, 32, 1, (v) => {
            deckSpec().rows = Math.round(v);
            p.apply();
          }),
          numInput(deck.cols, 1, 32, 1, (v) => {
            deckSpec().cols = Math.round(v);
            p.apply();
          }),
        ])
      )
    );

    box.appendChild(
      p.row(
        'Record Deck Activity to the Timeline',
        (() => {
          const cb = el('input', { type: 'checkbox' });
          cb.checked = !!c.recording;
          cb.addEventListener('change', () => {
            c.recording = cb.checked;
            if (cb.checked) recorder = new (CD().Recorder)();
            else if (recorder) {
              const tracks = recorder.toTracks(clockNow());
              if (tracks.length) {
                const tcfg = p.cfg().timeline;
                tcfg.tracks = (tcfg.tracks || []).concat(tracks);
                p.toast(tracks.length + ' tracks added to the timeline.', 'ok');
              }
              recorder = null;
            }
            p.apply();
          });
          return el('label', { class: 'switch' }, [cb, el('span', { class: 'track' })]);
        })()
      )
    );
    box.appendChild(
      el('div', {
        class: 'ctrl settings-io-note',
        text: 'When recording is turned off, the slots that fired are added to the timeline as tracks, turning an improvised set into an editable one.',
      })
    );
    return box;
  }
})();
