/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Clip deck — pure data and pure arithmetic.
 *
 * Uses the SAME time and SAME quantifier as the timeline. deck own
 * if he kept his time, the two surfaces would slide apart and the fire would be fired "in the same shot"
 * things would visibly decompose; so always value here
 * read from the externally exported transport (SVTimeline.Transport).
 *
 * Sparse grid: empty slots are NOT retained. If an 8x8 deck contains a single clip
 * there will be 1 record in the demo file, not 64. */
(function () {
  const CD_EPS = 1e-9;

  function num(v, fallback) {
    v = Number(v);
    return isFinite(v) ? v : fallback;
  }
  function clamp(v, lo, hi) {
    v = num(v, lo);
    return v < lo ? lo : v > hi ? hi : v;
  }

  function TL() {
    if (typeof window !== 'undefined' && window.SVTimeline) return window.SVTimeline;
    try {
      return require('./timeline.js');
    } catch (e) {
      return null;
    }
  }

  // ==========================================================================
  // Niceleme (quantise)
  //
  // Grid in strokes. "next" = next grid line; your clip right now
  // Even if it is asked to fire, it waits until the musical limit.
  // ==========================================================================
  const QUANTIZE = {
    off: 0,
    frame: -1, // special: in the next frame
    quarter: 0.25,
    half: 0.5,
    beat: 1,
    bar: null, // measure length comes from tempo map
    bar2: null,
    bar4: null,
  };
  const QUANTIZE_IDS = ['off', 'frame', 'quarter', 'half', 'beat', 'bar', 'bar2', 'bar4'];
  /* 'global' (#637): slot tracks the global quantization of the deck (in Resolume
     such as composition setting). When firing the actuator, put it in a real mode.
     translates; When the general setting changes, all these slots change together. */
  const SLOT_QUANTIZE_IDS = ['global'].concat(QUANTIZE_IDS);

  function hexColor(v) {
    return typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : '';
  }

  function quantizeBeats(mode, beatsPerBar) {
    const bpb = Math.max(1, num(beatsPerBar, 4));
    if (mode === 'bar') return bpb;
    if (mode === 'bar2') return bpb * 2;
    if (mode === 'bar4') return bpb * 4;
    const q = QUANTIZE[mode];
    return typeof q === 'number' && q > 0 ? q : 0;
  }

  /* TIME (seconds) of the first grid line after the current time.
     'off' and 'frame' are returned immediately — the calling party distinguishes between the two. */
  function nextGridTime(tempoMap, now, mode) {
    const tl = TL();
    if (!tl || !mode || mode === 'off' || mode === 'frame') return now;
    const beat = tl.secondsToBeats(tempoMap, now);
    const seg = tempoMap[0] || { beatsPerBar: 4 };
    let bpb = seg.beatsPerBar;
    for (const s of tempoMap) if (s.t <= now + CD_EPS) bpb = s.beatsPerBar;
    const div = quantizeBeats(mode, bpb);
    if (!div) return now;
    /* If we are right on the grid, go to the NEXT line, do not stand still: otherwise
       However, when the operator presses the beat fully, the clip does not wait at all and the quantization
       It appears to behave randomly. */
    const nextIdx = Math.floor(beat / div + CD_EPS) + 1;
    return tl.beatsToSeconds(tempoMap, nextIdx * div);
  }

  // ==========================================================================
  // Yuva (slot)
  // ==========================================================================
  const CLIP_TYPES = ['scene', 'preset', 'palette', 'video', 'image', 'shader', 'action'];

  /* Reasonable default migration time per type. When the video and image are cut sharply
     It gets a short pass because it's annoying; The scene change is already happening
     Since it uses the transition engine, it is 0 and the setting there is valid. */
  const DEFAULT_FADE = { scene: 0, preset: 0.25, palette: 0.25, video: 0.35, image: 0.35, shader: 0.25, action: 0 };

  const FOLLOW_ACTIONS = ['stop', 'loop', 'next', 'random', 'goto', 'none'];

  /* Fire mode (#637 CD-2), as in Resolume and Ableton:
       trigger fires every press (default, legacy behavior)
       Pressing toggle while playing or preparing stops it
       Plays as long as gate is held down; When you leave it in the column
                The player who plays first returns to the slot (otherwise the column stops). One in a living
                to make the scene look like a "flash". */
  const LAUNCH_MODES = ['trigger', 'toggle', 'gate'];

  function makeSlot(spec) {
    const s = spec || {};
    const type = CLIP_TYPES.indexOf(s.type) >= 0 ? s.type : 'scene';
    return {
      row: Math.max(0, Math.round(num(s.row, 0))),
      col: Math.max(0, Math.round(num(s.col, 0))),
      name: typeof s.name === 'string' ? s.name : '',
      type,
      ref: typeof s.ref === 'string' ? s.ref : '',
      quantize: SLOT_QUANTIZE_IDS.indexOf(s.quantize) >= 0 ? s.quantize : 'bar',
      /* 'cut' is real cutting: not even a single square blend is made. Transition name
         If given, one of the 18 passes of the current pass engine is used. */
      trigger: s.trigger === 'cut' ? 'cut' : 'fade',
      transition: typeof s.transition === 'string' ? s.transition : '',
      fade: s.fade == null ? DEFAULT_FADE[type] : clamp(s.fade, 0, 30),
      dur: s.dur == null ? null : Math.max(0.05, num(s.dur, 4)),
      follow: FOLLOW_ACTIONS.indexOf(s.follow) >= 0 ? s.follow : 'none',
      followTarget: typeof s.followTarget === 'string' ? s.followTarget : '',
      // Color of cell (#637); color of type if empty
      color: hexColor(s.color),
      launch: LAUNCH_MODES.indexOf(s.launch) >= 0 ? s.launch : 'trigger',
      /* DESTINATION of video, image and shader slot (#637 CD-3): 'media',
         'vis', 'bg', 'layer:<id>', 'img:<object>' or
         'limg:<layer>:<object>'. The first available target of the panel if empty. */
      target: typeof s.target === 'string' ? s.target.slice(0, 120) : '',
    };
  }

  function slotKey(row, col) {
    return row + ':' + col;
  }

  // ==========================================================================
  // Deste
  // ==========================================================================
  function makeDeck(spec) {
    const s = spec || {};
    const rows = clamp(Math.round(num(s.rows, 8)), 1, 64);
    const cols = clamp(Math.round(num(s.cols, 8)), 1, 64);
    const slots = {};
    const src = s.slots;
    if (Array.isArray(src)) {
      for (const raw of src) {
        const sl = makeSlot(raw);
        if (sl.row < rows && sl.col < cols) slots[slotKey(sl.row, sl.col)] = sl;
      }
    } else if (src && typeof src === 'object') {
      for (const k of Object.keys(src)) {
        const sl = makeSlot(src[k]);
        if (sl.row < rows && sl.col < cols) slots[slotKey(sl.row, sl.col)] = sl;
      }
    }
    return {
      id: typeof s.id === 'string' && s.id ? s.id : 'deck',
      name: typeof s.name === 'string' ? s.name : 'A',
      rows,
      cols,
      slots,
      /* Line names: so that a line can be read as "Introduction" or "Chorus",
         Not "line 3". Only those with names are kept. */
      rowNames: s.rowNames && typeof s.rowNames === 'object' ? Object.assign({}, s.rowNames) : {},
      /* Column names (#637): column as a layer (plays single clip); "Back
         "Plan" so that it can be called "Light". Empty column with letter (A, B…). */
      colNames: s.colNames && typeof s.colNames === 'object' ? Object.assign({}, s.colNames) : {},
    };
  }

  function getSlot(deck, row, col) {
    return deck.slots[slotKey(row, col)] || null;
  }
  function setSlot(deck, row, col, spec) {
    if (row < 0 || col < 0 || row >= deck.rows || col >= deck.cols) return null;
    if (spec == null) {
      delete deck.slots[slotKey(row, col)];
      return null;
    }
    const sl = makeSlot(Object.assign({}, spec, { row, col }));
    deck.slots[slotKey(row, col)] = sl;
    return sl;
  }
  function slotList(deck) {
    return Object.keys(deck.slots)
      .map((k) => deck.slots[k])
      .sort((a, b) => a.row - b.row || a.col - b.col);
  }

  /* Move or copy the slot to another cell (#637 CD-2, drag-and-drop).
     If the target is occupied during transport, the two slots are REPLACED: the slot in the dropped location
     don't get lost. In the copy, the target slot is replaced by the copy. to the same cell
     dropping or an off-grid target does nothing (false). */
  function moveSlot(deck, from, to, copy) {
    if (!deck || !from || !to) return false;
    if (from.row === to.row && from.col === to.col) return false;
    if (to.row < 0 || to.col < 0 || to.row >= deck.rows || to.col >= deck.cols) return false;
    const src = getSlot(deck, from.row, from.col);
    if (!src) return false;
    const dst = getSlot(deck, to.row, to.col);
    const moved = Object.assign({}, src);
    if (copy) {
      setSlot(deck, to.row, to.col, moved);
      return true;
    }
    setSlot(deck, from.row, from.col, dst ? Object.assign({}, dst) : null);
    setSlot(deck, to.row, to.col, moved);
    return true;
  }

  /* Sparse save: empty slots are never written to the file. */
  function serializeDeck(deck) {
    return {
      id: deck.id,
      name: deck.name,
      rows: deck.rows,
      cols: deck.cols,
      rowNames: deck.rowNames,
      colNames: deck.colNames,
      slots: slotList(deck),
    };
  }

  // ==========================================================================
  // Actuator (engine)
  //
  // It doesn't have its own timer. `update(now, tempoMap)` is called at each frame and
  // `now` comes from carrying. So the same frames are saved in offline export.
  // produces the same firings.
  // ==========================================================================
  function Engine(opts) {
    const o = opts || {};
    this.decks = (Array.isArray(o.decks) ? o.decks : []).map(makeDeck);
    if (!this.decks.length) this.decks = [makeDeck({ id: 'deck', name: 'A' })];
    /* RINGING slot per column. Plays one clip at a time in a column: column
       It is thought of as a layer. */
    this.active = {}; // 'deckId:col' -> { slot, startedAt }
    this.armed = []; // { deckId, slot, at }
    this.listeners = [];
    /* Follow action protection: if the same slot is triggered repeatedly at the same time
       (one clip with duration close to 0 + 'next' chain) infinite loop per frame
       occurs. The number of fires per frame is limited. */
    this.maxFiresPerUpdate = 32;
    // Door mode: pressed slot -> slot to return to when released ('deck:row:col')
    this.gates = {};
    // mode of quantized slots 'global'; panel writes from configuration at every frame
    this.globalQuantize = 'bar';
  }

  // The actual quantization mode of the slot
  Engine.prototype.quantizeOf = function (slot) {
    const q = slot.quantize === 'global' ? this.globalQuantize : slot.quantize;
    return QUANTIZE_IDS.indexOf(q) >= 0 ? q : 'bar';
  };

  Engine.prototype.on = function (fn) {
    if (typeof fn === 'function') this.listeners.push(fn);
    return this;
  };
  Engine.prototype.emit = function (type, payload) {
    for (const fn of this.listeners) {
      try {
        fn(type, payload);
      } catch (e) {
        /* One listener's mistake shouldn't stop firing */
      }
    }
  };

  Engine.prototype.deck = function (id) {
    return this.decks.find((d) => d.id === id) || this.decks[0];
  };

  /* PREPARE THE HOUSING TO FIRE. If quantization is off, it plays immediately; if not one
     queues to the next grid line and the countdown becomes visible. */
  Engine.prototype.launch = function (deckId, row, col, now, tempoMap) {
    const deck = this.deck(deckId);
    const slot = getSlot(deck, row, col);
    if (!slot) return null;
    const q = this.quantizeOf(slot);
    const at = q === 'off' || q === 'frame' ? now : nextGridTime(tempoMap, now, q);
    /* If there is another slot waiting in the same column, replace it: operator
       When you change your mind, two clips should not be fired at once. */
    this.armed = this.armed.filter((a) => !(a.deckId === deck.id && a.slot.col === slot.col));
    const entry = { deckId: deck.id, slot, at };
    this.armed.push(entry);
    this.emit('armed', entry);
    return entry;
  };

  /* COLUMN initialization: all slots in the row are aligned at a SINGLE time.
     If each slot used its own quantization, the line would be visibly dispersed;
     so the longest quantization of the line is applied to all of them. */
  Engine.prototype.launchRow = function (deckId, row, now, tempoMap) {
    const deck = this.deck(deckId);
    const slots = [];
    for (let c = 0; c < deck.cols; c++) {
      const s = getSlot(deck, row, c);
      if (s) slots.push(s);
    }
    if (!slots.length) return [];
    let at = now;
    for (const s of slots) {
      const q = this.quantizeOf(s);
      if (q === 'off' || q === 'frame') continue;
      at = Math.max(at, nextGridTime(tempoMap, now, q));
    }
    const out = [];
    for (const s of slots) {
      this.armed = this.armed.filter((a) => !(a.deckId === deck.id && a.slot.col === s.col));
      const entry = { deckId: deck.id, slot: s, at, row };
      this.armed.push(entry);
      out.push(entry);
    }
    this.emit('rowArmed', { deckId: deck.id, row, at, count: out.length });
    return out;
  };

  /* PRESS: fire, stop or open the door according to the slot's firing mode.
     The interface (panel, performance view, keyboard) calls this instead of launch. */
  Engine.prototype.press = function (deckId, row, col, now, tempoMap) {
    const deck = this.deck(deckId);
    const slot = getSlot(deck, row, col);
    if (!slot) return null;
    const key = deck.id + ':' + col;
    const here = (a) => a.deckId === deck.id && a.slot.col === col && a.slot.row === row;
    if (slot.launch === 'toggle') {
      if (this.armed.some(here)) {
        this.armed = this.armed.filter((a) => !here(a));
        this.emit('disarmed', { deckId: deck.id, row, col });
        return { off: true };
      }
      const act = this.active[key];
      if (act && act.slot.row === row) {
        this.stopColumn(deck.id, col);
        return { off: true };
      }
    }
    if (slot.launch === 'gate') {
      const act = this.active[key];
      this.gates[deck.id + ':' + row + ':' + col] = act && act.slot.row !== row ? { row: act.slot.row } : null;
    }
    return this.launch(deck.id, row, col, now, tempoMap);
  };

  /* RELEASE: does something only in gate mode. If it is still being prepared, cancel it.
     If it is playing, it INSTANTLY returns to the previous slot in the column (if not, it stops the column).
     Meanwhile, if another slot in the column has been fired, it will not be touched. */
  Engine.prototype.release = function (deckId, row, col, now) {
    const deck = this.deck(deckId);
    const slot = getSlot(deck, row, col);
    if (!slot || slot.launch !== 'gate') return null;
    const gk = deck.id + ':' + row + ':' + col;
    const back = this.gates[gk];
    delete this.gates[gk];
    const before = this.armed.length;
    this.armed = this.armed.filter((a) => !(a.deckId === deck.id && a.slot.col === col && a.slot.row === row));
    if (this.armed.length !== before) return 'cancelled';
    const act = this.active[deck.id + ':' + col];
    if (!act || act.slot.row !== row) return null;
    const prev = back ? getSlot(deck, back.row, col) : null;
    if (prev) {
      this.fire({ deckId: deck.id, slot: prev }, now);
      return 'back';
    }
    this.stopColumn(deck.id, col);
    return 'stopped';
  };

  Engine.prototype.stopColumn = function (deckId, col) {
    const deck = this.deck(deckId);
    const key = deck.id + ':' + col;
    this.armed = this.armed.filter((a) => !(a.deckId === deck.id && a.slot.col === col));
    if (this.active[key]) {
      const prev = this.active[key];
      delete this.active[key];
      this.emit('stopped', { deckId: deck.id, col, slot: prev.slot });
    }
  };

  Engine.prototype.stopAll = function () {
    this.armed = [];
    for (const key of Object.keys(this.active)) {
      const prev = this.active[key];
      delete this.active[key];
      this.emit('stopped', { deckId: prev.deckId, col: prev.slot.col, slot: prev.slot });
    }
  };

  /* Time (seconds) remaining until the prepared slot fires. countdown
     the display interface reads this. */
  Engine.prototype.countdown = function (deckId, row, col, now) {
    const a = this.armed.find((x) => x.deckId === deckId && x.slot.row === row && x.slot.col === col);
    return a ? Math.max(0, a.at - now) : null;
  };

  Engine.prototype.fire = function (entry, now) {
    const key = entry.deckId + ':' + entry.slot.col;
    const prev = this.active[key] || null;
    this.active[key] = { deckId: entry.deckId, slot: entry.slot, startedAt: now };
    this.emit('fire', {
      deckId: entry.deckId,
      slot: entry.slot,
      previous: prev ? prev.slot : null,
      at: now,
      /* 'cut' actual cut: time 0 is given, drawing side does not blend. */
      fade: entry.slot.trigger === 'cut' ? 0 : entry.slot.fade,
      transition: entry.slot.trigger === 'cut' ? 'cut' : entry.slot.transition,
    });
  };

  Engine.prototype.followFrom = function (deckId, slot, now, tempoMap) {
    const deck = this.deck(deckId);
    if (slot.follow === 'loop') return this.launch(deckId, slot.row, slot.col, now, tempoMap);
    if (slot.follow === 'next') {
      for (let r = slot.row + 1; r < deck.rows; r++) {
        if (getSlot(deck, r, slot.col)) return this.launch(deckId, r, slot.col, now, tempoMap);
      }
      return null;
    }
    if (slot.follow === 'random') {
      const candidates = [];
      for (let r = 0; r < deck.rows; r++) {
        if (r !== slot.row && getSlot(deck, r, slot.col)) candidates.push(r);
      }
      if (!candidates.length) return null;
      /* Selection is derived from `now`, not Math.random: exported offline
         The transfer should produce the same frames when it processes the same show twice. */
      const idx = Math.abs(Math.floor(now * 1000)) % candidates.length;
      return this.launch(deckId, candidates[idx], slot.col, now, tempoMap);
    }
    if (slot.follow === 'goto' && slot.followTarget) {
      const parts = String(slot.followTarget).split(':');
      const r = Math.round(num(parts[0], -1));
      const c = parts.length > 1 ? Math.round(num(parts[1], slot.col)) : slot.col;
      if (r >= 0 && getSlot(deck, r, c)) return this.launch(deckId, r, c, now, tempoMap);
      return null;
    }
    return null; // 'stop' ve 'none'
  };

  /* Once per frame. He fires the prepared ones if the time has come, and fires the ones that have expired.
     Operates the tracking action of the clips. */
  Engine.prototype.update = function (now, tempoMap) {
    let fired = 0;

    // 1) Preparations that are due
    const due = this.armed.filter((a) => a.at <= now + CD_EPS);
    if (due.length) {
      this.armed = this.armed.filter((a) => a.at > now + CD_EPS);
      for (const entry of due) {
        if (fired >= this.maxFiresPerUpdate) break;
        this.fire(entry, now);
        fired++;
      }
    }

    // 2) Expired clips -> follow up action
    for (const key of Object.keys(this.active)) {
      if (fired >= this.maxFiresPerUpdate) break;
      const a = this.active[key];
      const dur = a.slot.dur;
      if (dur == null) continue; // indefinite: does not end automatically
      if (now - a.startedAt < dur - CD_EPS) continue;
      const slot = a.slot;
      if (slot.follow === 'stop') {
        delete this.active[key];
        this.emit('stopped', { deckId: a.deckId, col: slot.col, slot });
        continue;
      }
      if (slot.follow === 'none') {
        /* If there is no follow-up action, the clip stays in place but its duration is repeated repeatedly.
           It doesn't fill: its beginning must be moved forward, otherwise it would fall here every frame. */
        a.startedAt = now;
        continue;
      }
      a.startedAt = now;
      if (this.followFrom(a.deckId, slot, now, tempoMap)) fired++;
    }

    if (fired >= this.maxFiresPerUpdate) {
      /* Getting here is a configuration error (a near-zero time
         like the 'next' chain). Report instead of silently looping. */
      this.emit('overrun', { at: now, limit: this.maxFiresPerUpdate });
    }
    return fired;
  };

  Engine.prototype.activeSlots = function () {
    return Object.keys(this.active).map((k) => this.active[k]);
  };

  // ==========================================================================
  // Hyperlink: save deck event to timeline
  //
  // So that an improvised set can become an editable set. During registration
  // each firing is the start of a clip, the next firing in the same column is
  // It is the end of the previous one.
  // ==========================================================================
  function Recorder() {
    this.rows = [];
  }
  Recorder.prototype.note = function (deckId, slot, at) {
    // Close the remaining open record in the same column
    for (let i = this.rows.length - 1; i >= 0; i--) {
      const r = this.rows[i];
      if (r.deckId === deckId && r.col === slot.col && r.end == null) {
        r.end = at;
        break;
      }
    }
    this.rows.push({ deckId, col: slot.col, slot, start: at, end: null });
  };
  Recorder.prototype.close = function (at) {
    for (const r of this.rows) if (r.end == null) r.end = at;
  };
  /* Convert recording into timeline tracks: one track per column. */
  Recorder.prototype.toTracks = function (at) {
    this.close(at);
    const tl = TL();
    if (!tl) return [];
    const byCol = new Map();
    for (const r of this.rows) {
      const key = r.deckId + ':' + r.col;
      if (!byCol.has(key)) byCol.set(key, []);
      byCol.get(key).push(r);
    }
    const out = [];
    for (const [key, list] of byCol) {
      out.push(
        tl.makeTrack({
          kind: 'clip',
          name: 'Deste ' + key,
          clips: list
            .filter((r) => r.end > r.start + CD_EPS)
            .map((r) =>
              tl.makeClip({
                start: r.start,
                dur: r.end - r.start,
                type: r.slot.type,
                ref: r.slot.ref,
                name: r.slot.name,
                fade: r.slot.trigger === 'cut' ? 0 : r.slot.fade,
              })
            ),
        })
      );
    }
    return out;
  };

  const api = {
    QUANTIZE_IDS,
    SLOT_QUANTIZE_IDS,
    quantizeBeats,
    nextGridTime,
    CLIP_TYPES,
    FOLLOW_ACTIONS,
    LAUNCH_MODES,
    DEFAULT_FADE,
    makeSlot,
    makeDeck,
    getSlot,
    setSlot,
    moveSlot,
    slotList,
    serializeDeck,
    slotKey,
    Engine,
    Recorder,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.SVClipDeck = api;
})();
