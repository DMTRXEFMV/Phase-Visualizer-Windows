/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Timeline EDIT OPERATIONS (#636) — pure data, pure arithmetic.
 *
 * The panel draws the canvas and listens to the mouse; splitting a clip, duplicating it,
 * pan or undo is here. The reason they are separate is the test: this
 * operations can be tested one by one, without the DOM, and a show-breaking error will be avoided.
 *mostly right around here (identity conflict, zero time piece, an old
 * overwriting the snapshot to the new job). */
(function () {
  function num(v, fallback) {
    v = Number(v);
    return isFinite(v) ? v : fallback;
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
  // Geri al / yinele
  //
  // The snapshot is a TEXT (parts, marks, loop). Text comparison
  // It does two things: the same image doesn't end up on the stack twice, and
  // if the configuration has changed EXTERNALLY (scene applied, settings file loaded,
  // deck record added track) `sync` will see this and change the history to a new base
  // is starting. If it didn't start Ctrl+Z would overlay an old show on top of the new job.
  // He would stick it.
  // ==========================================================================
  function History(limit) {
    this.limit = Math.max(2, num(limit, 100) | 0);
    this.stack = [];
    this.idx = -1;
  }
  History.prototype.reset = function (snap) {
    this.stack = [snap];
    this.idx = 0;
  };
  History.prototype.current = function () {
    return this.idx >= 0 ? this.stack[this.idx] : null;
  };
  // If the configuration is different from the beginning of the history, the new base
  History.prototype.sync = function (snap) {
    if (this.idx < 0 || this.stack[this.idx] !== snap) this.reset(snap);
  };
  History.prototype.push = function (snap) {
    if (this.idx >= 0 && this.stack[this.idx] === snap) return false;
    this.stack = this.stack.slice(0, this.idx + 1);
    this.stack.push(snap);
    if (this.stack.length > this.limit) this.stack.splice(0, this.stack.length - this.limit);
    this.idx = this.stack.length - 1;
    return true;
  };
  History.prototype.canUndo = function () {
    return this.idx > 0;
  };
  History.prototype.canRedo = function () {
    return this.idx >= 0 && this.idx < this.stack.length - 1;
  };
  History.prototype.undo = function () {
    if (!this.canUndo()) return null;
    this.idx--;
    return this.stack[this.idx];
  };
  History.prototype.redo = function () {
    if (!this.canRedo()) return null;
    this.idx++;
    return this.stack[this.idx];
  };

  /* The part that goes into the past. Tempo is also included: since it is arranged on the ruler
     part of the edit (tempo change is also rolled back in a DAW).
     First, it wasn't included as a "separate setting"; At that time there was only one BPM.
     That's why every tempo adjustment goes through commit(): otherwise
     undoing a subsequent clip step would silently undo the BPM as well. */
  function snapshot(tlCfg) {
    const c = tlCfg || {};
    return JSON.stringify({ tracks: c.tracks || [], markers: c.markers || [], loop: c.loop || null,
      tempo: Array.isArray(c.tempo) ? c.tempo : null });
  }

  function restore(tlCfg, snap) {
    const s = JSON.parse(snap);
    tlCfg.tracks = s.tracks;
    tlCfg.markers = s.markers;
    if (s.loop) tlCfg.loop = s.loop;
    if (Array.isArray(s.tempo)) tlCfg.tempo = s.tempo;
    return tlCfg;
  }

  // ==========================================================================
  // Tempo changes (#636)
  //
  // Configuration's tempo list: [{ t, bpm, beatsPerBar }], sequential, first
  // at 0. Model (SVTimeline.makeTempoMap) cumulative beats from this list
  // calculating; Only a plain list is edited here. All NEW listing
  // It rotates. The first entry is never deleted or moved: the entry at the beginning of the track
  // tempo o.
  // ==========================================================================
  const TEMPO_GAP = 0.05; // shortest time (sec) between two tempo changes

  function tempoList(map) {
    const src = Array.isArray(map) && map.length ? map : [{ t: 0, bpm: 120, beatsPerBar: 4 }];
    const out = src.map((e) => ({
      t: Math.max(0, Number(e.t) || 0),
      bpm: Math.max(1, Math.min(999, Number(e.bpm) || 120)),
      beatsPerBar: Math.max(1, Math.min(16, Math.round(Number(e.beatsPerBar) || 4))),
    })).sort((a, b) => a.t - b.t);
    out[0].t = 0;
    return out;
  }

  // The order of the tempo entry valid at time t
  function tempoIndexAt(list, t) {
    let i = 0;
    for (let k = 1; k < list.length; k++) {
      if (list[k].t <= t + 1e-9) i = k;
      else break;
    }
    return i;
  }

  /* A tempo change to t. If BPM is not given, the current tempo (change line
     in situ, edited later). If it already exists in the same place, a new one is not added. */
  function addTempoChange(map, t, bpm) {
    const list = tempoList(map);
    t = Math.max(0, Number(t) || 0);
    const at = tempoIndexAt(list, t);
    if (Math.abs(list[at].t - t) < TEMPO_GAP) return { list, index: at };
    const cur = list[at];
    const e = { t, bpm: bpm == null ? cur.bpm : Math.max(1, Math.min(999, Number(bpm) || cur.bpm)), beatsPerBar: cur.beatsPerBar };
    list.splice(at + 1, 0, e);
    return { list, index: at + 1 };
  }

  // Carry it so that it remains among your neighbors; at the first entrance
  function moveTempoChange(map, i, t) {
    const list = tempoList(map);
    if (!(i > 0 && i < list.length)) return list;
    const lo = list[i - 1].t + TEMPO_GAP;
    const hi = i + 1 < list.length ? list[i + 1].t - TEMPO_GAP : Infinity;
    list[i].t = Math.max(lo, Math.min(hi, Number(t) || 0));
    return list;
  }

  function removeTempoChange(map, i) {
    const list = tempoList(map);
    if (i > 0 && i < list.length) list.splice(i, 1);
    return list;
  }

  function setTempo(map, i, patch) {
    const list = tempoList(map);
    const e = list[i];
    if (!e) return list;
    if (patch && patch.bpm != null) e.bpm = Math.max(1, Math.min(999, Number(patch.bpm) || e.bpm));
    if (patch && patch.beatsPerBar != null) e.beatsPerBar = Math.max(1, Math.min(16, Math.round(Number(patch.beatsPerBar) || e.beatsPerBar)));
    return list;
  }

  // ==========================================================================
  // Clip operations
  // ==========================================================================
  const MIN_DUR = 0.05;

  /* Split the clip in half at time `t`. The left piece is shortened in place, the right piece is new
     returns with ID. The crop head of the right track is advancing: a video clip
     When it is divided, the second half should continue where it left off, not start from the beginning.
     If one of the parts is shorter than the shortest time, it is not divided (null). */
  function splitClip(clip, t) {
    if (!clip) return null;
    t = num(t, NaN);
    const end = clip.start + clip.dur;
    if (!(t > clip.start + MIN_DUR - 1e-9) || !(t < end - MIN_DUR + 1e-9)) return null;
    const leftDur = t - clip.start;
    const right = TL().makeClip(Object.assign({}, clip, {
      id: undefined,
      start: t,
      dur: end - t,
      inPoint: num(clip.inPoint, 0) + leftDur * (num(clip.speed, 1) || 1),
    }));
    if (clip.color) right.color = clip.color;
    clip.dur = leftDur;
    return right;
  }

  /* Duplicate: copy immediately after the original (as in Ableton). copy new
     gets an ID; If the same ID was in two clips the selection and "last applied
     clip" recording could not separate the two. */
  function duplicateClip(clip) {
    const copy = TL().makeClip(Object.assign({}, clip, { id: undefined, start: clip.start + clip.dur }));
    if (clip.color) copy.color = clip.color;
    return copy;
  }

  // Paste from clipboard: at given startup, with new ID
  function pasteClip(clip, at) {
    const copy = TL().makeClip(Object.assign({}, clip, { id: undefined, start: Math.max(0, num(at, 0)) }));
    if (clip.color) copy.color = clip.color;
    return copy;
  }

  function sortClips(track) {
    if (track && Array.isArray(track.clips)) track.clips.sort((a, b) => a.start - b.start);
    return track;
  }

  // ==========================================================================
  // Multiple selection (#636 TL-2)
  //
  // The selection is held by IDs ({ trackId, clipId }); model in each drawing
  // holding objects were stale in the next drawing because they were re-established.
  // ==========================================================================

  // Box selection: clips in strips [i0, i1] that touch range [t0, t1]
  function clipsInRect(tl, t0, t1, i0, i1) {
    const a = Math.min(num(t0, 0), num(t1, 0));
    const b = Math.max(num(t0, 0), num(t1, 0));
    const lo = Math.max(0, Math.min(i0, i1));
    const hi = Math.max(i0, i1);
    const out = [];
    ((tl && tl.tracks) || []).forEach((trk, i) => {
      if (i < lo || i > hi || trk.kind !== 'clip') return;
      for (const c of trk.clips || []) {
        if (c.start < b && c.start + c.dur > a) out.push({ trackId: trk.id, clipId: c.id });
      }
    });
    return out;
  }

  /* Common shift in group move: no clips move to the left of zero. single
     limiting it alone would distort the group's form (while the lead clip is still
     the people behind would pile on him). */
  function groupDelta(starts, delta) {
    if (!starts.length) return 0;
    return Math.max(num(delta, 0), -Math.min.apply(null, starts));
  }

  /* Copy: each clip with its position relative to the beginning of the group and the first strip.
     `picked`: [{ trackIndex, clip }]. */
  function copyGroup(picked) {
    if (!picked || !picked.length) return null;
    const base = Math.min.apply(null, picked.map((p) => p.trackIndex));
    const t0 = Math.min.apply(null, picked.map((p) => p.clip.start));
    const t1 = Math.max.apply(null, picked.map((p) => p.clip.start + p.clip.dur));
    return {
      span: t1 - t0,
      items: picked.map((p) => ({ dTrack: p.trackIndex - base, dStart: p.clip.start - t0, clip: JSON.parse(JSON.stringify(p.clip)) })),
    };
  }

  /* Paste: group to instance `at` and strip `baseIndex`. Relative stripe a
     If it is not (or is not) part of the clip, the clip falls into the base strip; It doesn't disappear.
     Returns: [{ trackIndex, clip }] — with new IDs. */
  function pasteGroup(tl, board, at, baseIndex) {
    if (!board || !board.items) return [];
    const tracks = (tl && tl.tracks) || [];
    const okTrack = (i) => tracks[i] && tracks[i].kind === 'clip' && !tracks[i].locked;
    return board.items.map((it) => {
      const want = baseIndex + it.dTrack;
      return { trackIndex: okTrack(want) ? want : baseIndex, clip: pasteClip(it.clip, Math.max(0, num(at, 0)) + it.dStart) };
    });
  }

  // Duplicate group: copies immediately after the group, on the same strips
  function duplicateGroup(tl, picked) {
    const board = copyGroup(picked);
    if (!board) return [];
    const base = Math.min.apply(null, picked.map((p) => p.trackIndex));
    const t0 = Math.min.apply(null, picked.map((p) => p.clip.start));
    return pasteGroup(tl, board, t0 + board.span, base);
  }

  /* One step (second) of the grid: this is how much the scroll arrows carry.
     0.1 sec with capture off; A square in "square" mode. My name at that moment
     from tempo: if the tempo map changes, the measure length also changes. */
  function gridStep(tempo, mode, fps, at) {
    const T = TL();
    if (mode === 'frame') return 1 / Math.max(1, num(fps, 60));
    if (mode === 'off' || !T) return 0.1;
    const beat = { beat: 1, half: 0.5, quarter: 0.25 }[mode];
    const t = Math.max(0, num(at, 0));
    const b0 = T.secondsToBeats(tempo, t);
    if (beat) return Math.max(1e-3, T.beatsToSeconds(tempo, b0 + beat) - t);
    // Gauge: gauge length of the current segment
    const bpb = Math.max(1, num(T.secondsToBars(tempo, t).beatsPerBar, 4));
    return Math.max(1e-3, T.beatsToSeconds(tempo, b0 + bpb) - t);
  }

  /* Fit all: entire chart to visible width, some margin on the right.
     The empty or very short chart takes an 8-second view; to zero
     Let there not be division and endless rapprochement. */
  function fitView(length, width, minZoom, maxZoom) {
    const span = Math.max(8, num(length, 0) * 1.05);
    const w = Math.max(50, num(width, 800));
    const z = Math.max(num(minZoom, 4), Math.min(num(maxZoom, 400), w / span));
    return { zoom: z, scroll: 0 };
  }

  // ==========================================================================
  // Renkler
  // ==========================================================================
  /* Default color per species: distinguish species color on the canvas.
     The color of the clip itself, or the color of the track, or this. */
  const TYPE_COLORS = {
    scene: '#4f8cff',
    preset: '#a970ff',
    palette: '#ffb020',
    video: '#28c76f',
    image: '#20c9d6',
    shader: '#ff5ca8',
    action: '#9aa0aa',
  };
  function clipColor(clip, track) {
    const ok = (c) => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c);
    if (clip && ok(clip.color)) return clip.color;
    if (track && ok(track.color)) return track.color;
    return TYPE_COLORS[clip && clip.type] || TYPE_COLORS.scene;
  }

  const api = {
    History,
    snapshot,
    restore,
    MIN_DUR,
    splitClip,
    duplicateClip,
    pasteClip,
    sortClips,
    clipsInRect,
    groupDelta,
    copyGroup,
    pasteGroup,
    duplicateGroup,
    gridStep,
    fitView,
    TYPE_COLORS,
    clipColor,
    TEMPO_GAP,
    tempoList,
    tempoIndexAt,
    addTempoChange,
    moveTempoChange,
    removeTempoChange,
    setTempo,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.SVTimelineEdit = api;
})();
