/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Timeline — pure data and pure arithmetic.
 *
 * No DOM, no drawing, no timer here. There is only one reason: this file
 * Run without GPU under Node in `npm test`. Drawing side values
 * reads only.
 *
 * THE ONLY SOURCE OF TIME IS SECONDS.
 * IF the location of a clip was stored in both seconds and measure, both would sooner or later
 * did not match; When the tempo changed, it would become unclear which was correct.
 * This is why the seconds are stored, the bar/beat is DERIVED from the tempo map. Image
 * Changing the unit does not rewrite any data.
 *
 * For the user who wants to keep musical material in place during tempo changes
 * there is a separate operation: `retimeToTempo()`. This is an open transformation, a silent transformation
 * not a side effect. */
(function () {
  const TL_EPS = 1e-9;

  function clamp(v, lo, hi) {
    v = Number(v);
    if (!isFinite(v)) return lo;
    return v < lo ? lo : v > hi ? hi : v;
  }

  function num(v, fallback) {
    v = Number(v);
    return isFinite(v) ? v : fallback;
  }

  let idCounter = 0;
  /* Identities are deterministic: the schedule produced in the same order is the same in both runs
     imports IDs so offline export remains repeatable. */
  function newId(prefix) {
    idCounter += 1;
    return (prefix || 'id') + '_' + idCounter;
  }
  function resetIds(n) {
    idCounter = num(n, 0);
  }

  // ==========================================================================
  // tempo map
  //
  // A list: [{ t: seconds, bpm, beatsPerBar }]. The first entry is always at t=0
  // starts. Inter-segment conversion is cumulative; with one constant BPM
  // slamming would shift everything after the tempo change.
  // ==========================================================================
  function makeTempoMap(entries) {
    let list = Array.isArray(entries) ? entries.slice() : [];
    list = list
      .map((e) => ({
        t: Math.max(0, num(e && e.t, 0)),
        bpm: clamp(e && e.bpm, 1, 999),
        beatsPerBar: Math.max(1, Math.round(num(e && e.beatsPerBar, 4))),
      }))
      .sort((a, b) => a.t - b.t);

    // If two tempos occur at the same moment, the last one is valid.
    const out = [];
    for (const e of list) {
      if (out.length && Math.abs(out[out.length - 1].t - e.t) < TL_EPS) out[out.length - 1] = e;
      else out.push(e);
    }
    if (!out.length || out[0].t > TL_EPS) {
      out.unshift({ t: 0, bpm: out.length ? out[0].bpm : 120, beatsPerBar: out.length ? out[0].beatsPerBar : 4 });
    }
    out[0].t = 0;

    // Pre-calculate the cumulative number of hits at the beginning of each segment
    let beats = 0;
    for (let i = 0; i < out.length; i++) {
      out[i].beat0 = beats;
      if (i + 1 < out.length) beats += ((out[i + 1].t - out[i].t) * out[i].bpm) / 60;
    }
    return out;
  }

  function segmentAtTime(map, sec) {
    let i = 0;
    for (let k = 1; k < map.length; k++) {
      if (map[k].t <= sec + TL_EPS) i = k;
      else break;
    }
    return map[i];
  }

  function segmentAtBeat(map, beat) {
    let i = 0;
    for (let k = 1; k < map.length; k++) {
      if (map[k].beat0 <= beat + TL_EPS) i = k;
      else break;
    }
    return map[i];
  }

  function secondsToBeats(map, sec) {
    sec = num(sec, 0);
    const s = segmentAtTime(map, sec);
    return s.beat0 + ((sec - s.t) * s.bpm) / 60;
  }

  function beatsToSeconds(map, beat) {
    beat = num(beat, 0);
    const s = segmentAtBeat(map, beat);
    return s.t + ((beat - s.beat0) * 60) / s.bpm;
  }

  /* Measure/beat reading. bar and beat are 1-based (this is how musicians count),
     tick is the fraction of the hit between 0 and 1. */
  function secondsToBars(map, sec) {
    const beat = secondsToBeats(map, sec);
    const s = segmentAtBeat(map, beat);
    const rel = beat - s.beat0;
    const bar = Math.floor(rel / s.beatsPerBar);
    const inBar = rel - bar * s.beatsPerBar;
    const barBase = barsBeforeSegment(map, s);
    return {
      bar: barBase + bar + 1,
      beat: Math.floor(inBar) + 1,
      tick: inBar - Math.floor(inBar),
      beatsPerBar: s.beatsPerBar,
    };
  }

  function barsBeforeSegment(map, seg) {
    let bars = 0;
    for (const s of map) {
      if (s === seg) break;
      const next = map[map.indexOf(s) + 1];
      const beats = (next ? next.beat0 : s.beat0) - s.beat0;
      bars += beats / s.beatsPerBar;
    }
    return Math.round(bars * 1e6) / 1e6;
  }

  function barsToSeconds(map, bar, beat) {
    const targetBar = Math.max(0, num(bar, 1) - 1);
    const targetBeat = Math.max(0, num(beat, 1) - 1);
    let bars = 0;
    let seg = map[0];
    for (let i = 0; i < map.length; i++) {
      const s = map[i];
      const next = map[i + 1];
      const segBars = next ? (next.beat0 - s.beat0) / s.beatsPerBar : Infinity;
      if (targetBar < bars + segBars - TL_EPS || !next) {
        seg = s;
        break;
      }
      bars += segBars;
    }
    const beatsIn = (targetBar - bars) * seg.beatsPerBar + targetBeat;
    return beatsToSeconds(map, seg.beat0 + beatsIn);
  }

  // ==========================================================================
  // Yakalama (snap)
  // ==========================================================================
  const SNAP_MODES = ['off', 'bar', 'beat', 'half', 'quarter', 'frame'];

  /* Snap the one second value to the nearest grid line. `frame` mode is frame
     rounds to duration; others use the tempo map. */
  function snapSeconds(map, sec, mode, fps) {
    sec = num(sec, 0);
    if (!mode || mode === 'off') return sec;
    if (mode === 'frame') {
      const f = Math.max(1, num(fps, 60));
      return Math.round(sec * f) / f;
    }
    const beat = secondsToBeats(map, sec);
    const seg = segmentAtBeat(map, beat);
    let div;
    if (mode === 'bar') div = seg.beatsPerBar;
    else if (mode === 'beat') div = 1;
    else if (mode === 'half') div = 0.5;
    else if (mode === 'quarter') div = 0.25;
    else return sec;
    return beatsToSeconds(map, Math.round(beat / div) * div);
  }

  // ==========================================================================
  // automation curve
  //
  // Keyframes are kept sorted by time. Evaluation to t ONLY
  // depends: how the playhead gets there (forward, backward, skip)
  // does not change the result. This is because offline exports are the same frame by frame.
  // It endures.
  // ==========================================================================
  function sortKeys(keys) {
    return (Array.isArray(keys) ? keys.slice() : [])
      .map((k) => ({
        t: Math.max(0, num(k && k.t, 0)),
        v: num(k && k.v, 0),
        curve: typeof (k && k.curve) === 'string' ? k.curve : 'linear',
      }))
      .sort((a, b) => a.t - b.t);
  }

  /* The curve set comes from the modulation engine; curve with the same name is the same in both places
     It is not copied, it is borrowed so that you can feel it. If modulation is not loaded (pure
     unit testing) is treated linearly. */
  function curveFn(name) {
    const mod =
      (typeof window !== 'undefined' && window.SVModulation) ||
      (typeof module !== 'undefined' && module.exports && tryRequireModulation());
    const set = mod && mod.CURVES;
    if (set && set[name]) return set[name];
    return (v) => v;
  }

  let _modCache;
  function tryRequireModulation() {
    if (_modCache !== undefined) return _modCache;
    try {
      _modCache = require('./modulation.js');
    } catch (e) {
      _modCache = null;
    }
    return _modCache;
  }

  function evalKeys(keys, t) {
    const ks = Array.isArray(keys) ? keys : [];
    if (!ks.length) return null;
    t = num(t, 0);
    if (t <= ks[0].t) return ks[0].v;
    const last = ks[ks.length - 1];
    if (t >= last.t) return last.v;

    let i = 0;
    for (let k = 1; k < ks.length; k++) {
      if (ks[k].t <= t) i = k;
      else break;
    }
    const a = ks[i];
    const b = ks[i + 1];
    if (!b) return a.v;
    const span = b.t - a.t;
    if (span <= TL_EPS) return b.v;
    /* The curve is taken from the key AT THE TOP OF THE SEGMENT: the user
       When you change the curve, the shape of the NEXT transition changes, which
       This is the expected behavior in the editor. */
    const shaped = curveFn(a.curve)(clamp((t - a.t) / span, 0, 1));
    return a.v + (b.v - a.v) * shaped;
  }

  // ==========================================================================
  // clip and track
  // ==========================================================================
  const CLIP_TYPES = ['scene', 'preset', 'palette', 'video', 'image', 'shader', 'action'];

  function makeClip(spec) {
    const s = spec || {};
    const dur = Math.max(0.001, num(s.dur, 4));
    return {
      id: typeof s.id === 'string' && s.id ? s.id : newId('clip'),
      name: typeof s.name === 'string' ? s.name : '',
      start: Math.max(0, num(s.start, 0)),
      dur,
      /* Clipping within the source itself. inPoint where the clip is from
         where it will start, outPoint where it will end. Makes sense for videos; scene
         and is ignored in templates. */
      inPoint: Math.max(0, num(s.inPoint, 0)),
      outPoint: s.outPoint == null ? null : Math.max(0, num(s.outPoint, 0)),
      /* If no speed is given 1. First `clamp(undefined)` lower limit (0.05)
         was returning and `|| 1` was not activated at all: every time the speed was not written
         the clip was one-twentieth the speed (seen on the inspector in #636). */
      speed: s.speed == null || s.speed === '' ? 1 : clamp(s.speed, 0.05, 20),
      type: CLIP_TYPES.indexOf(s.type) >= 0 ? s.type : 'scene',
      ref: typeof s.ref === 'string' ? s.ref : '',
      /* Target (layer or master surface) of the video, image and shader clip:
         Same format as clip deck slots (#637 CD-3). If it is empty or
         The first available target if the target has been deleted. */
      target: typeof s.target === 'string' ? s.target.slice(0, 120) : '',
      fade: Math.max(0, num(s.fade, 0)),
      /* User-supplied color (#636); If it is empty, the color of the piece, or if it is not, the color of the piece
         the color of the type is used (shared/timeline-edit.js clipColor). Model
         Since it is re-established in each drawing, if it is NOT moved here, it is in the first drawing.
         It was silently deleted. */
      color: hexColor(s.color),
    };
  }

  function hexColor(v) {
    return typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : '';
  }

  function clipEnd(clip) {
    return clip.start + clip.dur;
  }

  function makeTrack(spec) {
    const s = spec || {};
    const kind = s.kind === 'automation' ? 'automation' : 'clip';
    const t = {
      id: typeof s.id === 'string' && s.id ? s.id : newId('trk'),
      name: typeof s.name === 'string' ? s.name : kind === 'automation' ? 'Automation' : 'Track',
      kind,
      muted: !!s.muted,
      /* Solo (#636): If a track is solo, only the solo parts are played.
         Evaluation is in the model itself (clipsAt/automationAt): windows
         and offline export also reads from here, even if it is done within the panel
         The export came out different from live. */
      solo: !!s.solo,
      locked: !!s.locked,
      color: hexColor(s.color),
    };
    if (kind === 'automation') {
      t.target = typeof s.target === 'string' ? s.target : '';
      t.min = num(s.min, 0);
      t.max = num(s.max, 1);
      t.keys = sortKeys(s.keys);
    } else {
      t.clips = (Array.isArray(s.clips) ? s.clips : []).map(makeClip).sort((a, b) => a.start - b.start);
    }
    return t;
  }

  function makeMarker(spec) {
    const s = spec || {};
    return {
      id: typeof s.id === 'string' && s.id ? s.id : newId('mk'),
      t: Math.max(0, num(s.t, 0)),
      name: typeof s.name === 'string' ? s.name : '',
    };
  }

  // ==========================================================================
  // chart
  // ==========================================================================
  function makeTimeline(spec) {
    const s = spec || {};
    const tl = {
      tempo: makeTempoMap(s.tempo && s.tempo.length ? s.tempo : [{ t: 0, bpm: num(s.bpm, 120), beatsPerBar: 4 }]),
      tracks: (Array.isArray(s.tracks) ? s.tracks : []).map(makeTrack),
      markers: (Array.isArray(s.markers) ? s.markers : []).map(makeMarker).sort((a, b) => a.t - b.t),
      loop: {
        enabled: !!(s.loop && s.loop.enabled),
        start: Math.max(0, num(s.loop && s.loop.start, 0)),
        end: Math.max(0, num(s.loop && s.loop.end, 0)),
      },
      snap: SNAP_MODES.indexOf(s.snap) >= 0 ? s.snap : 'bar',
      fps: Math.max(1, num(s.fps, 60)),
    };
    if (tl.loop.end <= tl.loop.start) tl.loop.enabled = false;
    return tl;
  }

  /* Total length of the chart: latest ending clip, latest cue and loop
     Whichever is greater at the end. The empty chart returns 0, not Infinity. */
  function timelineLength(tl) {
    let end = 0;
    for (const trk of tl.tracks) {
      if (trk.kind === 'clip') {
        for (const c of trk.clips) end = Math.max(end, clipEnd(c));
      } else {
        for (const k of trk.keys) end = Math.max(end, k.t);
      }
    }
    for (const m of tl.markers) end = Math.max(end, m.t);
    if (tl.loop.enabled) end = Math.max(end, tl.loop.end);
    return end;
  }

  /* Which clips are active at a given moment? Order is piece order: top piece
     rotates first, the drawing side does the stacking accordingly. */
  /* Does the track play: the muted track does not play at all (even if solo);
     If any piece is solo, the non-solo parts also remain silent. */
  function anySolo(tl) {
    for (const trk of tl.tracks) if (trk.solo) return true;
    return false;
  }
  function audible(trk, solo) {
    return !trk.muted && (!solo || !!trk.solo);
  }

  function clipsAt(tl, t) {
    const out = [];
    const solo = anySolo(tl);
    for (const trk of tl.tracks) {
      if (trk.kind !== 'clip' || !audible(trk, solo)) continue;
      for (const c of trk.clips) {
        if (t >= c.start - TL_EPS && t < clipEnd(c) - TL_EPS) out.push({ track: trk, clip: c, local: t - c.start });
      }
    }
    return out;
  }

  /* The automation's current values are: { 'dotted.path': value }.
     The muted track does not write at all — allowing live modulation to drive that target.
     It gives, it does not reset. */
  function automationAt(tl, t) {
    const out = {};
    const solo = anySolo(tl);
    for (const trk of tl.tracks) {
      if (trk.kind !== 'automation' || !audible(trk, solo) || !trk.target) continue;
      const norm = evalKeys(trk.keys, t);
      if (norm == null) continue;
      out[trk.target] = trk.min + (trk.max - trk.min) * clamp(norm, 0, 1);
    }
    return out;
  }

  /* On for the user who WANTS to preserve musical positions when the tempo changes
     conversion: always its value is converted to hits in the old map, in the new map
     is returned to seconds. Nothing moves unless called upon. */
  function retimeToTempo(tl, newTempoEntries) {
    const oldMap = tl.tempo;
    const newMap = makeTempoMap(newTempoEntries);
    const conv = (sec) => beatsToSeconds(newMap, secondsToBeats(oldMap, sec));
    for (const trk of tl.tracks) {
      if (trk.kind === 'clip') {
        for (const c of trk.clips) {
          const end = conv(clipEnd(c));
          c.start = conv(c.start);
          c.dur = Math.max(0.001, end - c.start);
        }
        trk.clips.sort((a, b) => a.start - b.start);
      } else {
        for (const k of trk.keys) k.t = conv(k.t);
        trk.keys.sort((a, b) => a.t - b.t);
      }
    }
    for (const m of tl.markers) m.t = conv(m.t);
    tl.loop.start = conv(tl.loop.start);
    tl.loop.end = conv(tl.loop.end);
    tl.tempo = newMap;
    return tl;
  }

  // ==========================================================================
  // Transport — ONE clock of chart and clip deck
  //
  // It does not read the wall clock itself: it receives `dt` from outside in each frame. offline
  // The export can then proceed from the frame index and the same show can be displayed twice.
  // produces the same frames when processed multiple times.
  // ==========================================================================
  function Transport(tl) {
    this.tl = tl || makeTimeline({});
    this.time = 0;
    this.playing = false;
    this.rate = 1;
  }

  Transport.prototype.play = function () {
    this.playing = true;
    return this;
  };
  Transport.prototype.pause = function () {
    this.playing = false;
    return this;
  };
  Transport.prototype.stop = function () {
    this.playing = false;
    this.time = 0;
    return this;
  };
  /* Scrub: instantly updates the scene even while paused, because
     The time value changes and the reading side reads from here in each frame. */
  Transport.prototype.seek = function (t) {
    this.time = Math.max(0, num(t, 0));
    return this;
  };
  Transport.prototype.seekBar = function (bar, beat) {
    return this.seek(barsToSeconds(this.tl.tempo, bar, beat));
  };

  Transport.prototype.advance = function (dt) {
    if (!this.playing) return this.time;
    dt = num(dt, 0) * (num(this.rate, 1) || 1);
    let t = this.time + dt;
    const loop = this.tl.loop;
    if (loop.enabled && loop.end > loop.start) {
      const span = loop.end - loop.start;
      if (t >= loop.end) {
        /* Rewind modulo: if a single frame advances more than the loop length
           Even (frame skip) it falls in the right place, it doesn't get stuck at the beginning of the loop. */
        t = loop.start + ((t - loop.start) % span);
      } else if (t < loop.start) {
        t = loop.end - ((loop.start - t) % span);
      }
    }
    this.time = Math.max(0, t);
    return this.time;
  };

  Transport.prototype.bars = function () {
    return secondsToBars(this.tl.tempo, this.time);
  };
  Transport.prototype.state = function () {
    return { time: this.time, playing: this.playing, bars: this.bars() };
  };

  // ==========================================================================
  // signs
  // ==========================================================================
  function markerAfter(tl, t) {
    for (const m of tl.markers) if (m.t > t + 1e-4) return m;
    return null;
  }
  function markerBefore(tl, t) {
    let out = null;
    for (const m of tl.markers) {
      if (m.t < t - 1e-4) out = m;
      else break;
    }
    return out;
  }

  /* Generate cues from LRC/SRT words or a cue list. parsing
     is left to the already existing lyrics module: two separate parsers over time
     were separated from each other. */
  function markersFromCues(cues) {
    return (Array.isArray(cues) ? cues : [])
      .map((c) => makeMarker({ t: c && (c.t != null ? c.t : c.time), name: (c && (c.text || c.name)) || '' }))
      .sort((a, b) => a.t - b.t);
  }

  // ==========================================================================
  // Applying automation to configuration
  //
  // The order is IMPORTANT and conscious: first writes automation BASE, then live
  // modulation superimposes on it. A drawn curve determines the value,
  // a dedicated LFO also oscillates around that value — on sound desks and
  // This is the expected behavior in audio software. Reverse row, draw curve
  // would make it invisible.
  //
  // Writing is done by setIn of the modulation: copy-write, i.e. the user
  // The saved setting is NOT touched, only the copy of that frame is changed.
  // ==========================================================================
  function modOf() {
    if (typeof window !== 'undefined' && window.SVModulation) return window.SVModulation;
    return tryRequireModulation();
  }

  /* Return: { cfg, applied, missing }.
     `missing`, list of targets that DO NOT have a counterpart in the configuration. setIn
     He does not write silently on a path that does not exist; If this silence is not reported
     The user says "automation is not working" and no one can find out why. */
  function applyAutomation(cfg, tl, t) {
    const out = { cfg, applied: 0, missing: null };
    if (!cfg || !tl || !tl.tracks || !tl.tracks.length) return out;
    const mod = modOf();
    if (!mod || !mod.setIn || !mod.getIn) return out;

    const values = automationAt(tl, t);
    const paths = Object.keys(values);
    if (!paths.length) return out;

    let next = cfg;
    for (const path of paths) {
      if (mod.getIn(next, path) === undefined) {
        (out.missing || (out.missing = [])).push(path);
        continue;
      }
      // Self value of first live layer with stack open (see modulation.js routedPath)
      const target = mod.routedPath ? mod.routedPath(next, path) : path;
      next = mod.setIn(next, target, values[path]);
      out.applied++;
    }
    out.cfg = next;
    return out;
  }

  const api = {
    makeTempoMap,
    secondsToBeats,
    beatsToSeconds,
    secondsToBars,
    barsToSeconds,
    snapSeconds,
    SNAP_MODES,
    sortKeys,
    evalKeys,
    makeClip,
    clipEnd,
    makeTrack,
    makeMarker,
    makeTimeline,
    timelineLength,
    clipsAt,
    automationAt,
    audible,
    anySolo,
    applyAutomation,
    retimeToTempo,
    markerAfter,
    markerBefore,
    markersFromCues,
    Transport,
    CLIP_TYPES,
    newId,
    resetIds,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.SVTimeline = api;
})();
