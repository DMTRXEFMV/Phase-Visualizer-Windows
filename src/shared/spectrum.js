/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Bar spectrum engine — converts a frequency spectrum into a plottable array of bars.

   This module was born from a concrete error: the bars do not work together at low frequencies
   was moving. The reason is that each bus is spaced by an integer FFT box.
   was to be given. One box 23.4 Hz at 2048 FFT and 48 kHz; starting from 30 Hz
   In a 64-bar sequence, the first five bars fall into box 1 and get the EXACT same number.
   He was reading. Not similar, but the same.

   The solution is two-part:

     1. Bars whose band is wider than a box collect the boxes as before.
     2. Bars whose band is narrower than a box are at the center frequency of that bar in the spectrum.
        Gets the INTERPOSED value. So each bar reads its own number.

   Honest limit: interpolation does NOT increase resolution. A sample of 2048
   30 Hz and 33 Hz cannot be physically separated by a window; two bars associated
   remains. But they are no longer the same number and the movement is continuous. real bass
   resolution requires a longer window and this trades off response latency.
   — so FFT size is a setting, not a fixed preference.

   Goertzel is NOT used on purpose. Tried and produced a visible defect: narrow
   bands from the time domain (raw signal), broad bands from the spectrum (sensitivity,
   with bass emphasis and time smoothing applied). Two different signals
   Since, at the exact transition point, the bar profile breaks with a vertical step,
   two bars went to the bottom. The exact measurement gain is the visual cost of that break.
   does not meet. Since the function is correct and tested, it continues to be exported.
   does; The value is not used in the path.

   The module is pure arithmetic: it knows no DOM, GPU and audio device, runs tests in Node
   runs. */
(function () {
  const REF_HZ = 1000; // slope (tilt) 0 dB at this frequency

  // ---------------------------------------------------------------- scales
  function mel(f) { return 2595 * Math.log10(1 + f / 700); }
  function melInv(m) { return 700 * (Math.pow(10, m / 2595) - 1); }

  function bark(f) {
    return 13 * Math.atan(0.00076 * f) + 3.5 * Math.atan(Math.pow(f / 7500, 2));
  }
  /* Bark has no implicit inverse. Since the function is strictly increasing
     bisection is sufficient and tape edges only when establishing cache
     Since it is calculated, the cost is unimportant. */
  function barkInv(z) {
    let lo = 0;
    let hi = 24000;
    for (let i = 0; i < 60; i++) {
      const mid = (lo + hi) / 2;
      if (bark(mid) < z) lo = mid;
      else hi = mid;
    }
    return (lo + hi) / 2;
  }

  const SCALES = {
    log: { to: Math.log, from: Math.exp },
    linear: { to: (f) => f, from: (u) => u },
    mel: { to: mel, from: melInv },
    bark: { to: bark, from: barkInv },
  };
  const SCALE_LIST = Object.keys(SCALES);

  /* Band edges: count+1 frequency. Bars span between these edges. */
  function bandEdges(count, minFreq, maxFreq, scale) {
    const s = SCALES[scale] || SCALES.log;
    const n = Math.max(1, count | 0);
    const lo = Math.max(1, Math.min(minFreq, maxFreq));
    const hi = Math.max(lo + 1, Math.max(minFreq, maxFreq));
    const u0 = s.to(lo);
    const u1 = s.to(hi);
    const out = new Float64Array(n + 1);
    for (let i = 0; i <= n; i++) out[i] = s.from(u0 + ((u1 - u0) * i) / n);
    return out;
  }

  // ------------------------------------------------------------- sampling
  /* Linear example between boxes. Bars whose band is narrower than a box
     hence its value; Unlike rounding to the integer box, each bar has its own
     reads the number. */
  function sampleBins(spec, binHz, f) {
    const n = spec.length;
    if (!n) return 0;
    const b = f / binHz;
    if (b <= 0) return spec[0];
    const i = Math.floor(b);
    if (i >= n - 1) return spec[n - 1];
    const t = b - i;
    return spec[i] * (1 - t) + spec[i + 1] * t;
  }

  /* DFT magnitude at single frequency (Goertzel).

     Hann so that the window is the same as the FFT in the main process; the scale is also the same
     It uses normalization (N/4) so that in the bars passing between two paths
     Do not create any visible steps. */
  function goertzel(time, sampleRate, f, win) {
    const N = time.length;
    if (!N || f <= 0 || f >= sampleRate / 2) return 0;
    const coeff = 2 * Math.cos((2 * Math.PI * f) / sampleRate);
    let s1 = 0;
    let s2 = 0;
    for (let i = 0; i < N; i++) {
      const s0 = time[i] * win[i] + coeff * s1 - s2;
      s2 = s1;
      s1 = s0;
    }
    const power = s1 * s1 + s2 * s2 - coeff * s1 * s2;
    return Math.sqrt(Math.max(0, power)) / (N / 4);
  }

  function hannWindow(n) {
    const w = new Float32Array(n);
    for (let i = 0; i < n; i++) w[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (n - 1)));
    return w;
  }

  // ------------------------------------------------------------------------------- transformations
  /* dB instead of linear amplitude. Why real analyzers use this
     visual: on a linear scale, the muted detail of music clings to the baseline,
     It becomes visible in dB. */
  function toDbUnit(v, floorDb) {
    if (!(v > 0)) return 0;
    const db = 20 * Math.log10(v);
    const f = floorDb < 0 ? floorDb : -60;
    return Math.max(0, Math.min(1, 1 - db / f));
  }

  // dB slope per octave: avoid permanently crushing the treble end
  function tiltGain(f, dbPerOctave) {
    if (!dbPerOctave) return 1;
    return Math.pow(10, (dbPerOctave * Math.log2(Math.max(1, f) / REF_HZ)) / 20);
  }

  /* Neighborhood propagation. A unidirectional wave radiating outward from each bar.
     maximum; This is what gives the familiar soft envelope. from Gaussian blur
     The difference is that it preserves peak height — turbidity would crush the peaks, too. */
  function spread(values, amount) {
    const k = Math.max(0, Math.min(0.95, amount));
    if (!k) return values;
    const n = values.length;
    for (let i = 1; i < n; i++) {
      const v = values[i - 1] * k;
      if (v > values[i]) values[i] = v;
    }
    for (let i = n - 2; i >= 0; i--) {
      const v = values[i + 1] * k;
      if (v > values[i]) values[i] = v;
    }
    return values;
  }

  /* Symmetric neighbor averaging.

     'spread' is a one-way spread that PRESERVES the peak height; profile
     It doesn't soften, it just expands. To soften the sharp bar profile
     What is needed is a weighted average: each bar blends with its neighbors.
     As the amount increases, the profile softens and the peak heights decrease slightly —
     This is the desired exchange. */
  function smoothBars(values, amount, scratch) {
    const k = Math.max(0, Math.min(1, amount));
    if (!k) return values;
    const n = values.length;
    if (n < 3) return values;
    const tmp = scratch && scratch.length === n ? scratch : new Float32Array(n);
    tmp.set(values);
    const side = k * 0.5; // neighbor weight
    for (let i = 0; i < n; i++) {
      const a = tmp[i > 0 ? i - 1 : 0];
      const b = tmp[i];
      const c = tmp[i < n - 1 ? i + 1 : n - 1];
      values[i] = (a * side + b + c * side) / (1 + side * 2);
    }
    return values;
  }

  /* Ballistics: separate attack and release time constants.

     A single smoothing coefficient makes the rise and fall at the same rate and
     blunts the hits. With separate constants, bars go up fast and come down slowly —
     It is both more accurate and nicer to look at. The coefficients are derived from dt,
     so that the behavior does not change when the frame rate changes. */
  function ballistic(prev, target, dt, attackSec, releaseSec) {
    const tau = target > prev ? attackSec : releaseSec;
    if (!(tau > 0)) return target;
    const a = 1 - Math.exp(-Math.max(0, dt) / tau);
    return prev + (target - prev) * a;
  }

  // ------------------------------------------------------------------ motor
  class BarEngine {
    constructor() {
      this._key = '';
      this._edges = null;
      this._centres = null;
      this._ranges = null;
      this._narrow = null; // Bars narrower than the band are measured by Goertzel
      this._out = null;
      this._state = null;
      this._win = null;
      this._winN = 0;
    }

    _ensure(o) {
      const key = [o.count, o.minFreq, o.maxFreq, o.scale, o.binHz, o.specLen].join(':');
      if (key === this._key) return;
      this._key = key;

      const n = o.count;
      const edges = bandEdges(n, o.minFreq, o.maxFreq, o.scale);
      const centres = new Float64Array(n);
      const ranges = new Int32Array(n * 2);
      const narrow = new Uint8Array(n);
      const linear = o.scale === 'linear';

      for (let b = 0; b < n; b++) {
        const f0 = edges[b];
        const f1 = edges[b + 1];
        centres[b] = linear ? (f0 + f1) / 2 : Math.sqrt(f0 * f1);
        let i0 = Math.floor(f0 / o.binHz);
        let i1 = Math.ceil(f1 / o.binHz) - 1;
        i0 = Math.max(0, Math.min(i0, o.specLen - 1));
        i1 = Math.max(i0, Math.min(i1, o.specLen - 1));
        ranges[b * 2] = i0;
        ranges[b * 2 + 1] = i1;
        // If the band is narrower than a box, collecting boxes does not produce information, it reproduces it
        narrow[b] = (f1 - f0) / o.binHz < 1 ? 1 : 0;
      }

      this._edges = edges;
      this._centres = centres;
      this._ranges = ranges;
      this._narrow = narrow;
      if (!this._out || this._out.length !== n) {
        this._out = new Float32Array(n);
        this._state = new Float32Array(n);
      }
    }

    /* src: { spec, binHz, time, sampleRate }
       opt: { count, minFreq, maxFreq, scale, amplitude, floorDb, tilt,
              attack, release, spread, gain, dt } */
    compute(src, opt) {
      const o = normalise(opt);
      const spec = src.spec;
      const binHz = src.binHz || 1;
      this._ensure({
        count: o.count, minFreq: o.minFreq, maxFreq: o.maxFreq,
        scale: o.scale, binHz, specLen: spec.length,
      });

      const time = o.exact ? src.time : null;
      if (time && this._winN !== time.length) {
        this._win = hannWindow(time.length);
        this._winN = time.length;
      }

      const out = this._out;
      const n = o.count;
      for (let b = 0; b < n; b++) {
        const fc = this._centres[b];
        let v;
        if (this._narrow[b]) {
          v = sampleBins(spec, binHz, fc);
        } else {
          // Broadband: mix of peaks and averages — preserves peak attacks,
          // suppresses average noise
          const i0 = this._ranges[b * 2];
          const i1 = this._ranges[b * 2 + 1];
          let max = 0;
          let sum = 0;
          for (let i = i0; i <= i1; i++) {
            const x = spec[i];
            if (x > max) max = x;
            sum += x;
          }
          v = max * 0.6 + (sum / (i1 - i0 + 1)) * 0.4;
        }

        v *= o.gain * tiltGain(fc, o.tilt);
        v = o.amplitude === 'db' ? toDbUnit(v, o.floorDb) : Math.min(1, v);
        out[b] = v > 0 ? v : 0;
      }

      if (o.smooth) {
        if (!this._smoothTmp || this._smoothTmp.length !== n) this._smoothTmp = new Float32Array(n);
        // Smoothing approaches a larger kernel with multiple passes
        const passes = o.smooth > 0.6 ? 3 : o.smooth > 0.3 ? 2 : 1;
        for (let p = 0; p < passes; p++) smoothBars(out, o.smooth, this._smoothTmp);
      }
      if (o.spread) spread(out, o.spread);

      const dt = o.dt > 0 ? o.dt : 1 / 60;
      const st = this._state;
      for (let b = 0; b < n; b++) {
        st[b] = ballistic(st[b], out[b], dt, o.attack, o.release);
        out[b] = Math.min(1, st[b]);
      }
      return out;
    }
  }

  const DEFAULTS = {
    count: 64,
    minFreq: 30,
    maxFreq: 14000,
    scale: 'log',
    amplitude: 'linear',
    floorDb: -60,
    tilt: 0,
    attack: 0.02,
    release: 0.16,
    spread: 0,
    smooth: 0.25,
    gain: 1,
    dt: 1 / 60,
  };

  function normalise(opt) {
    const o = Object.assign({}, DEFAULTS, opt || {});
    o.count = Math.max(1, o.count | 0);
    if (!SCALES[o.scale]) o.scale = 'log';
    if (o.amplitude !== 'db') o.amplitude = 'linear';
    o.attack = Math.max(0, Number(o.attack) || 0);
    o.release = Math.max(0, Number(o.release) || 0);
    o.spread = Math.max(0, Math.min(0.95, Number(o.spread) || 0));
    o.smooth = Math.max(0, Math.min(1, Number(o.smooth) || 0));
    o.gain = Number(o.gain) > 0 ? Number(o.gain) : 1;
    o.tilt = Number(o.tilt) || 0;
    o.floorDb = Number(o.floorDb) < 0 ? Number(o.floorDb) : -60;
    return o;
  }

  const api = {
    SCALES: SCALE_LIST, DEFAULTS,
    bandEdges, sampleBins, goertzel, hannWindow,
    toDbUnit, tiltGain, spread, smoothBars, ballistic, normalise,
    BarEngine,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.SVSpectrum = api;
})();
