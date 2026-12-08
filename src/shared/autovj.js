/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Auto VJ — what will change, what's next, why isn't it changing.
 *
 * WHY A SEPARATE MODULE
 * This logic was sitting inside the panel, in the middle of the drawing cycle and
 * could not be tested. It was silently broken because it could not be tested: the default source
 * "Scenes", selection list is empty for a user with no saved scenes
 * remains, the selection fails and NOTHING HAPPENS — also on the screen,
 * There is not a single word of explanation on the panel either. "Automatic VJ not working" complaint
 * this was the source; The engine was running all along, he had no words to say.
 *
 * So the main function here is plan(): it either says "I'm going to change this to that",
 * or returns the REASON FOR NOT CHANGE. The interface writes that reason.
 *
 * ELECTION MODEL
 * Each resource has an optional pick list (picks). If the list is empty
 * means "all"; If it is full, only the selected ones are cycled through. a single
 * with the concept, every situation the user wants is met: certain scenes,
 * a few visualizers, just palettes he made himself.
 *
 * CURSORS PER SOURCE
 * Formerly a single `cursor` had both "what item next" and "all mode"
 * was answering the question "Which GENRE is next?" The two were destroying each other:
 * type conversion skipped erratically because item selection advanced the cursor. */
(function () {
  const SOURCES = ['scenes', 'visualizers', 'palettes', 'backgrounds', 'custom', 'all'];
  const KINDS = ['scenes', 'visualizers', 'palettes', 'backgrounds']; // 'all' cycles these
  const PALETTE_SOURCES = ['both', 'builtin', 'user'];
  const VIS_TARGETS = ['first', 'all'];
  const ORDERS = ['sequential', 'random'];
  const UNITS = ['bars', 'seconds'];
  /* 'custom' source: the user chooses which kinds take part.
     sequential one kind per step, rotating like 'all'
     simultaneous every step changes all selected kinds at once */
  const CUSTOM_MODES = ['sequential', 'simultaneous'];
  const CUSTOM_DEFAULT = ['visualizers', 'backgrounds'];
  function customKindsOf(v) {
    const out = KINDS.filter((k) => arr(v).indexOf(k) >= 0); // KINDS order, unique
    return out.length ? out : CUSTOM_DEFAULT.slice();
  }

  /* Visualizers to navigate — the panel's entire genre selector,
     with three conscious exclusions:

       none blanks the screen; It would not be a transition, but a disappearance.
       text is not the visualizer, but the type of text layer.
       If no custom Studio preset is selected it doesn't draw anything
               (shaderhost.js activePreset -> null), i.e. if it queues
               The screen may go blank. The user can still select manually.

     The old circulation list omitted 17 more species.
     (spectrogram, flowfield, galaxy, dna, milkdrop...) — it was on the panel but
     He never stopped by Auto VJ. The list now matches the panel's selector
     coming from source (shared/mode-catalog.js, #638): exclusions are there
     `cycle: false` flag. */
  const MC = (typeof window !== 'undefined' && window.SVModeCatalog) || require('./mode-catalog.js');
  const VISUALIZERS = MC.cycleIds('visualizer');
  /* Background modes that may be cycled. Same catalog flag as the
     visualizers: 'custom' (needs a Studio preset) is excluded here and
     user Studio background presets join the pool as 'preset:<id>'. */
  const BACKGROUNDS = MC.cycleIds('background');
  const PRESET_PREFIX = 'preset:';
  const isBackgroundPick = (v) => typeof v === 'string'
    && (BACKGROUNDS.indexOf(v) >= 0 || (v.indexOf(PRESET_PREFIX) === 0 && v.length > PRESET_PREFIX.length));

  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const num = (v, def) => (Number.isFinite(Number(v)) ? Number(v) : def);
  const pick = (list, v, def) => (list.indexOf(v) >= 0 ? v : def);
  const arr = (v) => (Array.isArray(v) ? v : []);

  function defaults() {
    return {
      enabled: false,
      source: 'visualizers',
      unit: 'bars',
      interval: 8,
      order: 'sequential',
      bpmLock: 0,
      beatsPerBar: 4,
      picks: { scenes: [], visualizers: [], palettes: [], backgrounds: [] },
      paletteSource: 'both',
      visualizerTargets: 'all',
      customKinds: CUSTOM_DEFAULT.slice(),
      customMode: 'sequential',
    };
  }

  /* It makes the configuration safe. In old settings files picks and
     no new areas; missing ones fall to default, invalid values
     is trimmed. */
  function normalize(a) {
    const d = defaults();
    const s = a && typeof a === 'object' ? a : {};
    const p = s.picks && typeof s.picks === 'object' ? s.picks : {};
    return {
      enabled: s.enabled === true,
      source: pick(SOURCES, s.source, d.source),
      unit: pick(UNITS, s.unit, d.unit),
      interval: clamp(Math.round(num(s.interval, d.interval)), 1, 64),
      order: pick(ORDERS, s.order, d.order),
      bpmLock: clamp(Math.round(num(s.bpmLock, 0)), 0, 300),
      beatsPerBar: clamp(Math.round(num(s.beatsPerBar, 4)), 1, 16),
      picks: {
        scenes: arr(p.scenes).map(String),
        visualizers: arr(p.visualizers).filter((v) => VISUALIZERS.indexOf(v) >= 0),
        palettes: arr(p.palettes).map(String),
        backgrounds: arr(p.backgrounds).filter(isBackgroundPick),
      },
      paletteSource: pick(PALETTE_SOURCES, s.paletteSource, d.paletteSource),
      visualizerTargets: pick(VIS_TARGETS, s.visualizerTargets, d.visualizerTargets),
      customKinds: customKindsOf(s.customKinds),
      customMode: pick(CUSTOM_MODES, s.customMode, d.customMode),
    };
  }

  // ------------------------------------------------------------- layers

  /* The text layer also carries kind:'visualizer'; distinguishing field type.
     Auto VJ didn't know this and changed the user's TEXT LAYER to a
     into a spectrum plotter — an irreversible loss of data.
     (The rest of the code already makes this distinction, see layers.js:271.) */
  function isTextLayer(l) {
    return !!l && l.kind === 'visualizer' && l.type === 'text';
  }

  /* Switchable visualizer layers. Text is excluded, closed
     layers too: changing the type of a closed layer does nothing on the screen
     It doesn't, but it silently disrupts the user's settings. The locked layer is:
     user pinned it (formerly locked "bars" will be blocked again within 12 sec)
     was returning to a genre). */
  function visualizerLayers(layers) {
    return arr(layers).filter((l) => l && l.kind === 'visualizer'
      && !isTextLayer(l) && l.enabled !== false && !l.locked);
  }

  /* Transparent (stream overlay) background layer. The renderer draws the
     layer's mode before it looks at the transparency flag (layers.js
     _drawEntryRaw), so switching its type would make the overlay opaque. */
  function isTransparentBackground(l) {
    if (!l || l.kind !== 'background') return false;
    const bg = l.settings && l.settings.background;
    return l.type === 'transparent' || !!(bg && bg.transparent);
  }

  /* Changeable background layers: enabled, not locked (same rule as
     visualizerLayers; a locked background stays put) and not transparent. */
  function backgroundLayers(layers) {
    return arr(layers).filter((l) => l && l.kind === 'background' && l.enabled !== false
      && !l.locked && !isTransparentBackground(l));
  }

  /* Studio presets usable as backgrounds: user-made shader presets of
     kind 'background'. Built-in shader presets are left out on purpose;
     the rotation offers the user's own work next to the stock modes. */
  function studioBackgrounds(list) {
    return arr(list).filter((p) => p && p.id != null && !p.builtin
      && p.engine === 'shader' && p.kind === 'background');
  }

  // -------------------------------------------------------------- adaylar

  /* Selectable elements of a resource. ctx comes from the outside world:
       scenes [{ id?, name?, data }]
       builtinPalettes [{ id?, name?, colors }]
       same as userPalettes
     Return: [{ id, label }] — the value stored in the id selection list. */
  function catalog(kind, ctx) {
    const c = ctx || {};
    if (kind === 'scenes') {
      return arr(c.scenes).map((s, i) => ({
        id: String((s && (s.id != null ? s.id : s.name)) != null
          ? (s.id != null ? s.id : s.name) : i),
        label: (s && s.name) || ('Scene ' + (i + 1)),
      }));
    }
    if (kind === 'visualizers') {
      return VISUALIZERS.map((v) => ({ id: v, label: v }));
    }
    if (kind === 'backgrounds') {
      const out = BACKGROUNDS.map((v) => ({ id: v, label: MC.label('background', v) }));
      studioBackgrounds(c.studioPresets).forEach((p) => {
        out.push({ id: PRESET_PREFIX + p.id, label: p.name || String(p.id), presetId: String(p.id) });
      });
      return out;
    }
    if (kind === 'palettes') {
      const mode = pick(PALETTE_SOURCES, c.paletteSource, 'both');
      const out = [];
      const add = (list, tag) => {
        arr(list).forEach((p, i) => {
          if (!p || !Array.isArray(p.colors) || !p.colors.length) return;
          const id = String(p.id != null ? p.id : (tag + ':' + (p.name || i)));
          out.push({ id, label: p.name || id, colors: p.colors, builtin: tag === 'b' });
        });
      };
      if (mode !== 'user') add(c.builtinPalettes, 'b');
      if (mode !== 'builtin') add(c.userPalettes, 'u');
      return out;
    }
    return [];
  }

  /* Selection candidate list. If the selection list is EMPTY, all are valid —
     If the user hasn't selected anything, it means "all", not "none".

     If none of the selected ones are available anymore (deleted scene, removed
     palette) are counted against all of them again: otherwise the user will delete a scene
     would be left with an Auto VJ that stopped working because of
     It was invisible. */
  function selected(kind, a, ctx) {
    const all = catalog(kind, ctx);
    const want = normalize(a).picks[kind] || [];
    if (!want.length) return all;
    const set = new Set(want.map(String));
    const hit = all.filter((x) => set.has(String(x.id)));
    return hit.length ? hit : all;
  }

  // ---------------------------------------------------------------- sequence

  /* The index of the next item.

     In random mode, the SAME item is not selected repeatedly. In a one-item list, this is
     Since it is impossible, the rule does not apply there. This is not cosmetic: the same
     Switching to the visualizer a second time appears to the user as "stopped" and
     That was exactly part of the complaint. */
  function nextIndex(len, order, cursor, previous) {
    if (len <= 0) return -1;
    if (len === 1) return 0;
    if (order === 'random') {
      let i = Math.floor(Math.random() * len);
      if (previous != null && i === previous) i = (i + 1 + Math.floor(Math.random() * (len - 1))) % len;
      return i;
    }
    const c = Number.isFinite(cursor) ? cursor : -1;
    return (c + 1) % len;
  }

  /* Pull MULTIPLE different items in a single exchange.

     The reason is concrete: in a scene with two visualizer layers, you can have both
     Writing the SAME type in denotes two visualizers as two visualizers of one visualizer.
     copy — visually displays the user-established layer layout
     disappears. Each layer should get its own shot.

     Return: { indices, cursor, previous } — cursor and last value, next
     It is returned so that the tour can continue where it left off. */
  function drawMany(len, order, cursor, previous, count) {
    const n = Math.max(1, Math.min(Math.round(count) || 1, len));
    const indices = [];
    let cur = Number.isFinite(cursor) ? cursor : -1;
    let prev = previous;
    for (let k = 0; k < n && indices.length < len; k++) {
      let i = nextIndex(len, order, cur, prev);
      // Don't repeat the same round: find the next empty directory
      let guard = 0;
      while (indices.indexOf(i) >= 0 && guard++ < len) i = (i + 1) % len;
      if (indices.indexOf(i) >= 0) break;
      indices.push(i);
      cur = i;
      prev = i;
    }
    return { indices, cursor: cur, previous: prev };
  }

  /* Next in 'all' mode is TYPE. Empty genres are skipped: those with no recorded scenes
     When a user has "All" selected, not one in every three rounds should be wasted.

     "All" can NEVER be empty because the visualizer list is static and
     not dependent on the outside world — even on a user without a scene or palette
     At least one type returns. This is not an assumption, but an assurance from the list;
     However, visualizers still fall into this branch of error that cannot be tested.
     not be created. */
  function nextKind(a, ctx, kindCursor, kinds) {
    const from = kinds || KINDS;
    const usable = from.filter((k) => selected(k, a, ctx).length > 0);
    const pool = usable.length ? usable : (kinds ? [] : ['visualizers']);
    if (!pool.length) return null;
    const c = Number.isFinite(kindCursor) ? kindCursor : -1;
    return pool[(c + 1) % pool.length];
  }

  // ---------------------------------------------------------------- plan

  /* The plan for the next change — or why it can't be done.

     state: { cursors: {scenes,visualizers,palettes,all}, last: {kind:index} }
     Return:
       { ok: true, kind, index, item, state }
       { ok: false, code, kind } code: 'DISABLED' | 'EMPTY' | 'NO_SOURCE'
     The reason code goes to the interface; There is no silent failure. */
  function plan(a, ctx, state, count) {
    const cfg = normalize(a);
    const st = state && typeof state === 'object' ? state : {};
    const cursors = Object.assign({ scenes: -1, visualizers: -1, palettes: -1, backgrounds: -1, all: -1, custom: -1 }, st.cursors);
    const last = Object.assign({}, st.last);

    let kind = cfg.source;
    if (kind === 'all') {
      kind = nextKind(cfg, ctx, cursors.all);
      cursors.all = (Number.isFinite(cursors.all) ? cursors.all : -1) + 1;
    } else if (kind === 'custom') {
      if (cfg.customMode === 'simultaneous') return planAll(cfg, ctx, cursors, last, count);
      kind = nextKind(cfg, ctx, cursors.custom, cfg.customKinds);
      if (!kind) return { ok: false, code: 'EMPTY', kind: 'custom' };
      cursors.custom = (Number.isFinite(cursors.custom) ? cursors.custom : -1) + 1;
    }

    const list = selected(kind, cfg, ctx);
    if (!list.length) return { ok: false, code: 'EMPTY', kind };

    const want = kind === 'visualizers' ? Math.max(1, Math.round(count) || 1) : 1;
    // Backgrounds: one look per switch; several layers would just stack copies
    const draw = drawMany(list.length, cfg.order, cursors[kind], last[kind], want);
    if (!draw.indices.length) return { ok: false, code: 'EMPTY', kind };
    cursors[kind] = draw.cursor;
    last[kind] = draw.previous;

    const items = draw.indices.map((i) => list[i]);
    return {
      ok: true, kind,
      index: draw.indices[0], item: items[0], items,
      state: { cursors, last },
    };
  }

  /* custom + simultaneous: one draw per selected, non-empty kind, in KINDS
     order (scenes first, so a scene load does not wipe the other changes).
     Returns { ok, kind:'custom', steps:[{kind,item,items}], state }. */
  function planAll(cfg, ctx, cursors, last, count) {
    const steps = [];
    for (const k of cfg.customKinds) {
      const list = selected(k, cfg, ctx);
      if (!list.length) continue;
      const want = k === 'visualizers' ? Math.max(1, Math.round(count) || 1) : 1;
      const draw = drawMany(list.length, cfg.order, cursors[k], last[k], want);
      if (!draw.indices.length) continue;
      cursors[k] = draw.cursor;
      last[k] = draw.previous;
      const items = draw.indices.map((i) => list[i]);
      steps.push({ kind: k, item: items[0], items });
    }
    if (!steps.length) return { ok: false, code: 'EMPTY', kind: 'custom' };
    return { ok: true, kind: 'custom', steps, item: steps[0].item, items: steps[0].items, state: { cursors, last } };
  }

  /* Can the resource the user chooses work at all? The interface PREPARED this
     separate to ask and warn: waiting for the time for change to come
     shouldn't be required — in the old behavior the user would wait 8 bars and see nothing happen.
     He saw that it wasn't happening, but he never found out why. */
  function diagnose(a, ctx) {
    const cfg = normalize(a);
    if (cfg.source === 'all') {
      /* They all work all the time (see nextKind). The information here is "working
         mu", but WHICH types are queued: user without scene
         You should see the information "skipping scenes", otherwise you'll see what's missing.
         He cannot understand what is happening. */
      const usable = KINDS.filter((k) => selected(k, cfg, ctx).length > 0);
      const pool = usable.length ? usable : ['visualizers'];
      return { ok: true, kinds: pool, skipped: KINDS.filter((k) => pool.indexOf(k) < 0) };
    }
    if (cfg.source === 'custom') {
      const pool = cfg.customKinds.filter((k) => selected(k, cfg, ctx).length > 0);
      return pool.length
        ? { ok: true, kinds: pool, skipped: cfg.customKinds.filter((k) => pool.indexOf(k) < 0), mode: cfg.customMode }
        : { ok: false, code: 'EMPTY', kinds: cfg.customKinds.slice() };
    }
    const list = selected(cfg.source, cfg, ctx);
    return list.length
      ? { ok: true, kinds: [cfg.source], count: list.length }
      : { ok: false, code: 'EMPTY', kinds: [cfg.source] };
  }

  const api = {
    SOURCES, KINDS, PALETTE_SOURCES, VIS_TARGETS, ORDERS, UNITS, VISUALIZERS, BACKGROUNDS, PRESET_PREFIX, CUSTOM_MODES, CUSTOM_DEFAULT,
    defaults, normalize, isBackgroundPick, customKindsOf,
    isTextLayer, visualizerLayers, backgroundLayers, isTransparentBackground, studioBackgrounds,
    catalog, selected, nextIndex, drawMany, nextKind, plan, planAll, diagnose,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.SVAutoVJRules = api;
})();
