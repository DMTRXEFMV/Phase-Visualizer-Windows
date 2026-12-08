/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Modulation matrix—any source to any setting.

   So far a mode has only reacted to sound in the way its author encoded it.
   was giving. This module is the routing layer in between: every mode, effect, background,
   palette and formula parameter user bass, an LFO, a MIDI button
   or it becomes a TARGET to which he can set the strike clock.

   There are three parts:

     Source — a number of 0..1 per frame (or -1..1 in bipolar)
                        producing: audio tapes, spectrum boxes, LFOs,
                        envelopes, random generators, macro buttons, time.
     Shaping — gain, curve, smooth, invert, bracket.
     Routing — connects the resource to a dotted configuration path
                        (e.g. "postfx.0.params.strength").

   DETERMINITY
   Frame-by-frame reproducibility of offline export ensures complete visual
   The basis of the regression network. Therefore, no time-dependent source wall
   does not read the clock: LFOs are drawn directly from `t` given by the draw loop, randomly
   Generators are calculated from a seeded array. `t=frames/fps` in exporter
   Because the same scene gives the same frames in each run.

   IRMATIBILITY
   apply() NEVER changes the stored configuration; the only way touched
   It makes copies throughout (copy-on-write). So the user saves
   settings do not drift due to modulation. */
(function () {
  const TAU = Math.PI * 2;
  const NOTE_LABELS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

  // Exponential smoothing coefficient relative to dt (independent of frame rate)
  function alphaFor(dt, tau) {
    if (!(tau > 0)) return 1;
    return 1 - Math.exp(-Math.max(0, dt) / tau);
  }

  // ==========================================================================
  // Curves — so the same source feels different on different targets
  // ==========================================================================
  const CURVES = {
    linear: (v) => v,
    exp: (v) => v * v,
    exp3: (v) => v * v * v,
    log: (v) => Math.sqrt(clamp01(v)),
    scurve: (v) => v * v * (3 - 2 * clamp01(v)),
    // Inverted S: fast at the ends, slow in the middle
    ease: (v) => 0.5 - Math.cos(clamp01(v) * Math.PI) / 2,
    abs: (v) => Math.abs(v),
  };
  const CURVE_IDS = Object.keys(CURVES);

  // ==========================================================================
  // LFO waveforms — phase 0..1 enters, -1..1 exits
  // ==========================================================================
  const SHAPES = {
    sine: (p) => Math.sin(p * TAU),
    triangle: (p) => 4 * Math.abs(p - Math.floor(p + 0.5)) - 1,
    sawUp: (p) => 2 * (p - Math.floor(p)) - 1,
    sawDown: (p) => 1 - 2 * (p - Math.floor(p)),
    square: (p) => (p - Math.floor(p) < 0.5 ? 1 : -1),
    // Pulse width is given separately; default here is 25%
    pulse: (p, w) => (p - Math.floor(p) < (w == null ? 0.25 : w) ? 1 : -1),
    // Cascading and smooth random: seeded, so repeatable
    stepRandom: (p, w, seed) => hashUnit(Math.floor(p) + (seed || 0)) * 2 - 1,
    smoothRandom: (p, w, seed) => {
      const i = Math.floor(p);
      const f = p - i;
      const a = hashUnit(i + (seed || 0)) * 2 - 1;
      const b = hashUnit(i + 1 + (seed || 0)) * 2 - 1;
      const k = f * f * (3 - 2 * f);
      return a + (b - a) * k;
    },
  };
  const SHAPE_IDS = Object.keys(SHAPES);

  /* Integer 0..1 — seeded and stateless. Same step always same number
     gives; This ensures that random resources are repeatable on export.
     provides (a state-carrying generator would shift when a frame was skipped). */
  function hashUnit(n) {
    let x = (n | 0) * 374761393 + 668265263;
    x = (x ^ (x >>> 13)) >>> 0;
    x = Math.imul(x, 1274126177) >>> 0;
    return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
  }

  // Note parts: Used when locking LFO speed to tempo
  const DIVISIONS = [
    { id: '8/1', beats: 32 }, { id: '4/1', beats: 16 }, { id: '2/1', beats: 8 },
    { id: '1/1', beats: 4 }, { id: '1/2', beats: 2 }, { id: '1/2T', beats: 4 / 3 },
    { id: '1/4', beats: 1 }, { id: '1/4T', beats: 2 / 3 }, { id: '1/8', beats: 0.5 },
    { id: '1/8T', beats: 1 / 3 }, { id: '1/16', beats: 0.25 }, { id: '1/16T', beats: 1 / 6 },
    { id: '1/32', beats: 0.125 },
  ];
  const divisionBeats = (id) => {
    const d = DIVISIONS.find((x) => x.id === id);
    return d ? d.beats : 4;
  };

  // ==========================================================================
  // Resource catalog — what the panel lists
  // ==========================================================================
  function catalog(cfg) {
    const m = (cfg && cfg.modulation) || {};
    const out = [
      { id: 'bass', label: 'Bass', group: 'Audio' },
      { id: 'mid', label: 'Mid', group: 'Audio' },
      { id: 'treble', label: 'Treble', group: 'Audio' },
      { id: 'level', label: 'Level', group: 'Audio' },
      { id: 'onset', label: 'Beat Envelope', group: 'Audio' },
      { id: 'onsetTrig', label: 'Beat (trigger)', group: 'Audio', trigger: true },
    ];
    for (let i = 0; i < 8; i++) {
      out.push({ id: 'band' + i, label: 'Band ' + (i + 1), group: 'Spectrum' });
    }
    const lfos = Array.isArray(m.lfos) ? m.lfos : [];
    for (let i = 0; i < Math.max(4, lfos.length); i++) {
      out.push({ id: 'lfo' + (i + 1), label: 'LFO ' + (i + 1), group: 'LFO', bipolar: true });
    }
    const envs = Array.isArray(m.envelopes) ? m.envelopes : [];
    for (let i = 0; i < Math.max(2, envs.length); i++) {
      out.push({ id: 'env' + (i + 1), label: 'Envelope ' + (i + 1), group: 'Envelope' });
    }
    for (let i = 0; i < 8; i++) {
      const mc = (m.macros || [])[i];
      out.push({ id: 'macro' + (i + 1), label: (mc && mc.name) || ('Macro ' + (i + 1)), group: 'Macro' });
    }
    // Deep analysis resources
    const AN = [
      ['anLoudness', 'Loudness'], ['anPeak', 'Peak'], ['anDynamics', 'Dynamics'],
      ['anCentroid', 'Spectral Centroid'], ['anRolloff', 'Spectral Rolloff'],
      ['anFlatness', 'Spectral Flatness'], ['anCrest', 'Crest Factor'],
      ['anFlux', 'Spectral Flux'], ['anSpread', 'Spectral Spread'],
      ['anHarmonic', 'Harmonic Ratio'], ['anPercussive', 'Percussive Ratio'],
      ['anWidth', 'Stereo Width'], ['anCorrelation', 'Stereo Correlation'],
      ['anPitch', 'Pitch'], ['anChordRoot', 'Chord Root'], ['anKeyTonic', 'Key'],
      ['anKeyConf', 'Key Confidence'], ['anChordConf', 'Chord Confidence'],
      ['anKick', 'Bass Drum'], ['anSnare', 'Snare'], ['anHat', 'Hi-Hat'],
    ];
    for (const [id, label] of AN) out.push({ id, label, group: 'Analysis' });
    for (let i = 0; i < 12; i++) {
      out.push({ id: 'chroma' + i, label: 'Nota ' + NOTE_LABELS[i], group: 'Pitch Class' });
    }
    out.push(
      { id: 'kickTrig', label: 'Bass Drum (trigger)', group: 'Analysis', trigger: true },
      { id: 'snareTrig', label: 'Snare (trigger)', group: 'Analysis', trigger: true },
      { id: 'hatTrig', label: 'Hi-Hat (trigger)', group: 'Analysis', trigger: true }
    );

    out.push(
      { id: 'random', label: 'Random (stepped)', group: 'Other' },
      { id: 'randomSmooth', label: 'Random (smooth)', group: 'Other' },
      { id: 'time', label: 'Time (saw)', group: 'Other' },
      { id: 'beatPhase', label: 'Beat Phase', group: 'Tempo' },
      { id: 'barPhase', label: 'Bar Phase', group: 'Tempo' },
      { id: 'const', label: 'Constant (1.0)', group: 'Other' }
    );
    return out;
  }

  // ==========================================================================
  // Path assistants — makes copies along the touched path
  // ==========================================================================
  function getIn(root, path) {
    const keys = path.split('.');
    let cur = root;
    for (let i = 0; i < keys.length; i++) {
      if (cur == null) return undefined;
      cur = cur[keys[i]];
    }
    return cur;
  }

  /* setIn: copies the objects from the root to the target and returns the new root.
     Untouched branches are shared — deepen all configuration per frame
     Copying would be unnecessarily expensive. */
  function setIn(root, path, value) {
    const keys = path.split('.');
    if (getIn(root, path) === undefined) return root; // olmayan yola yazma
    const out = Array.isArray(root) ? root.slice() : Object.assign({}, root);
    let cur = out;
    for (let i = 0; i < keys.length - 1; i++) {
      const k = keys[i];
      const child = cur[k];
      if (child == null || typeof child !== 'object') return root;
      cur[k] = Array.isArray(child) ? child.slice() : Object.assign({}, child);
      cur = cur[k];
    }
    cur[keys[keys.length - 1]] = value;
    return out;
  }

  /* With the stack open the general path (e.g. `visualizer.barCount`) is the first live layer
     It refers to its own value (layers.js effectivePath). If it wasn't directed
     The duplicate of the layer would overwhelm the value, the modulation would not be visible on the screen. 'add' and
     'mul' modes are also calculated from the value of the layer. layer helper
     If it is not installed, the path remains as is. */
  let _layersCache;
  function layersApi() {
    if (typeof window !== 'undefined' && window.SVLayers && window.SVLayers.effectivePath) return window.SVLayers;
    if (_layersCache !== undefined) return _layersCache;
    _layersCache = null;
    if (typeof module !== 'undefined' && module.exports) {
      try { _layersCache = require('../visualizer/layers.js'); } catch (e) { _layersCache = null; }
    }
    return _layersCache;
  }
  function routedPath(cfg, path) {
    const L = layersApi();
    return L && L.effectivePath ? L.effectivePath(cfg, path) : path;
  }

  // ==========================================================================
  // Motor
  // ==========================================================================
  class Modulator {
    constructor() {
      this.values = {};        // resource id -> instantaneous value
      this.smoothed = {};      // redirect id -> smoothed value
      this.triggers = {};      // For trigger sources, was it fired in this frame?
      this.onset = null;       // shared hit detector (if available)
      this.bars = null;        // spectrum box cache
      this._beatAcc = 0;       // free running batting phase if there is no tempo
      this._touched = new Set();
      this.frame = 0;
    }

    reset() {
      this.values = {};
      this.smoothed = {};
      this.triggers = {};
      this._beatAcc = 0;
      this.frame = 0;
      if (this.onset) this.onset.reset();
    }

    /* Once per frame: calculate all resources.
       clock: { bpm, beatPhase, barPhase } — if not given, the tempo runs free. */
    update(cfg, audio, t, dt, clock) {
      const m = (cfg && cfg.modulation) || {};
      const v = this.values;
      const step = clamp(dt || 0.016, 1 / 1000, 0.25);
      this.frame++;

      // --- audio tapes ---
      v.bass = audio ? audio.bass || 0 : 0;
      v.mid = audio ? audio.mid || 0 : 0;
      v.treble = audio ? audio.treble || 0 : 0;
      v.level = audio ? audio.level || 0 : 0;
      v.const = 1;

      // --- spectrum boxes ---
      if (audio && typeof audio.getBars === 'function') {
        this.bars = audio.getBars(8, 30, 14000);
        for (let i = 0; i < 8; i++) v['band' + i] = this.bars[i] || 0;
      } else {
        for (let i = 0; i < 8; i++) v['band' + i] = 0;
      }

      // --- hit ---
      if (!this.onset && typeof window !== 'undefined' && window.SVOnset) {
        this.onset = new window.SVOnset.Onset({ refractory: 0.1 });
      } else if (!this.onset && typeof require === 'function') {
        try { this.onset = new (require('./onset.js').Onset)({ refractory: 0.1 }); } catch (e) { /* browser */ }
      }
      let hit = 0;
      if (this.onset) {
        hit = this.onset.push(v.bass, step);
        v.onset = this.onset.energy;
      } else {
        v.onset = v.bass;
      }
      this.triggers.onsetTrig = hit;
      v.onsetTrig = hit > 0 ? 1 : 0;

      // --- tempo phase ---
      const bpm = clock && clock.bpm > 0 ? clock.bpm : (m.bpm > 0 ? m.bpm : 120);
      if (clock && clock.beatPhase != null) {
        v.beatPhase = clock.beatPhase;
        v.barPhase = clock.barPhase != null ? clock.barPhase : (clock.beatPhase / 4);
      } else {
        this._beatAcc += (step * bpm) / 60;
        v.beatPhase = this._beatAcc - Math.floor(this._beatAcc);
        v.barPhase = (this._beatAcc / 4) - Math.floor(this._beatAcc / 4);
      }

      // --- LFO'lar ---
      const lfos = Array.isArray(m.lfos) ? m.lfos : [];
      for (let i = 0; i < 4; i++) {
        const l = lfos[i] || {};
        const shape = SHAPES[l.shape] ? l.shape : 'sine';
        // Velocity: either free Hz or tempo-locked in note divisions
        const hz = l.sync
          ? bpm / 60 / Math.max(1e-6, divisionBeats(l.division || '1/1'))
          : (l.rate == null ? 0.5 : l.rate);
        const phase = t * hz + (l.phase || 0);
        const raw = SHAPES[shape](phase, l.width, (i + 1) * 7919);
        // If bipolar is not desired, move to 0..1
        v['lfo' + (i + 1)] = l.bipolar ? raw : raw * 0.5 + 0.5;
      }

      // --- envelope followers ---
      const envs = Array.isArray(m.envelopes) ? m.envelopes : [];
      for (let i = 0; i < 2; i++) {
        const e = envs[i] || {};
        const key = 'env' + (i + 1);
        const src = v[e.band || 'bass'] != null ? v[e.band || 'bass'] : v.bass;
        const prev = v[key] || 0;
        const rising = src > prev;
        const tau = Math.max(0.001, (rising ? (e.attack == null ? 0.02 : e.attack) : (e.release == null ? 0.35 : e.release)));
        v[key] = prev + (src - prev) * alphaFor(step, tau);
      }

      // --- makrolar ---
      const macros = Array.isArray(m.macros) ? m.macros : [];
      for (let i = 0; i < 8; i++) {
        const mc = macros[i];
        v['macro' + (i + 1)] = mc && mc.value != null ? clamp01(mc.value) : 0;
      }

      // --- random ---
      const rnd = m.random || {};
      const rHz = rnd.sync ? bpm / 60 / Math.max(1e-6, divisionBeats(rnd.division || '1/1')) : (rnd.rate == null ? 1 : rnd.rate);
      const rPhase = t * rHz;
      v.random = SHAPES.stepRandom(rPhase, 0, 4021) * 0.5 + 0.5;
      v.randomSmooth = SHAPES.smoothRandom(rPhase, 0, 9173) * 0.5 + 0.5;

      // --- zaman ---
      v.time = (t * (m.timeRate == null ? 0.1 : m.timeRate)) % 1;

      /* --- deep analysis ---
         If the audio engine carries an Analyzer, everything it produces (chroma,
         timbral descriptors, loudness, harmonic/percussion ratio, drum
         bands) becomes a direct source. If there is no engine, these resources remain 0 and
         The redirects continue to work silently. */
      const an = audio && audio.analysis;
      if (an) {
        const s = an.sources();
        for (const k in s) v[k] = s[k];
        for (let i = 0; i < 12; i++) v['chroma' + i] = an.chromaSmooth[i] || 0;
        this.triggers.kickTrig = an.hits.kick || 0;
        this.triggers.snareTrig = an.hits.snare || 0;
        this.triggers.hatTrig = an.hits.hat || 0;
        v.kickTrig = this.triggers.kickTrig > 0 ? 1 : 0;
        v.snareTrig = this.triggers.snareTrig > 0 ? 1 : 0;
        v.hatTrig = this.triggers.hatTrig > 0 ? 1 : 0;
        // Chord root and tonality tonic: note class scaled to 0..1.
        // Chord change changes color when connected to chroma.
        v.anChordRoot = an.chord.root >= 0 ? an.chord.root / 11 : 0;
        v.anKeyTonic = an.key.tonic >= 0 ? an.key.tonic / 11 : 0;
      } else {
        this.triggers.kickTrig = 0;
        this.triggers.snareTrig = 0;
        this.triggers.hatTrig = 0;
      }

      return v;
    }

    // Instant value of the resource
    value(id) {
      const v = this.values[id];
      return v == null ? 0 : v;
    }

    // The intensity of the trigger source triggered in this frame (0 otherwise)
    trigger(id) {
      return this.triggers[id] || 0;
    }

    /* Apply redirects and return the new configuration.
       The stored object is not modified; only touched paths are copied. */
    apply(cfg, dt) {
      const m = (cfg && cfg.modulation) || {};
      if (m.enabled === false) return cfg;
      const routes = Array.isArray(m.routes) ? m.routes : [];
      if (!routes.length) return cfg;

      const step = clamp(dt || 0.016, 1 / 1000, 0.25);
      this._touched.clear();
      let out = cfg;

      for (let i = 0; i < routes.length; i++) {
        const r = routes[i];
        if (!r || r.enabled === false || !r.target) continue;
        const target = routedPath(out, r.target);
        const base = getIn(out, target);
        if (typeof base !== 'number') continue; // numerical targets only

        let x = this.value(r.source);
        // No curve applied without moving bipolar sources to 0..1
        const bipolar = x < 0;
        const unit = bipolar ? x * 0.5 + 0.5 : clamp01(x);
        const curve = CURVES[r.curve] || CURVES.linear;
        let shaped = curve(unit);
        if (r.invert) shaped = 1 - shaped;
        if (r.steps > 1) shaped = Math.round(shaped * (r.steps - 1)) / (r.steps - 1);

        // anti-aliasing (per orientation, independent of frame rate)
        const key = r.id || ('r' + i);
        if (r.smooth > 0) {
          const prev = this.smoothed[key] == null ? shaped : this.smoothed[key];
          shaped = prev + (shaped - prev) * alphaFor(step, r.smooth);
        }
        this.smoothed[key] = shaped;

        const amount = r.amount == null ? 1 : r.amount;
        const lo = r.min == null ? 0 : r.min;
        const hi = r.max == null ? 1 : r.max;
        const span = hi - lo;

        if (r.mode === 'add') x = base + span * shaped * amount;
        else if (r.mode === 'mul') x = base * (1 + (shaped * 2 - 1) * amount);
        else x = base + (lo + span * shaped - base) * amount; // 'set' (default)

        if (r.clamp !== false) x = clamp(x, Math.min(lo, hi), Math.max(lo, hi));
        if (!isFinite(x)) continue;

        out = setIn(out, target, x);
        this._touched.add(r.target.split('.')[0]);
        if (target !== r.target) this._touched.add('layers');
      }
      return out;
    }

    // What top-level fields did apply() touch in this frame (e.g. 'postfx')
    touches(key) {
      return this._touched.has(key);
    }
  }

  const api = {
    Modulator, catalog, CURVES, CURVE_IDS, SHAPES, SHAPE_IDS,
    DIVISIONS, divisionBeats, getIn, setIn, routedPath, alphaFor, hashUnit,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.SVModulation = api;
})();
