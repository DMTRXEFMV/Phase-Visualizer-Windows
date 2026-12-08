/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Band by band stereo image: WHERE and what each frequency band is on the left-right axis
   so MESSY.

   Width/correlation of goniometer and analysis.js converts entire signal to single number
   downloading. In music, bass and drums are generally in the middle, guitar aside, hi-hat
   On the other side, the echo spreads on both sides; single number gives their average and
   they all appear "a little wide, in the middle". Here each band has its own left and right
   measured from channel energy, so an instrument shifted to the left
   appears on the left in its band.

   METHOD
   Each band has a bandpass filter (RBJ "constant filter) between its two edges.
   0 dB peak gain" biquad). If edges are not given, logarithmically spaced; stereo
   The tracks give their own edges of the spectrum (mel, bark...). Two channels from the same filter
   passing by; Three totals are kept from the outputs: ΣL², ΣR², ΣLR.
     position (ΣR² − ΣL²) / (ΣR² + ΣL²) -1 full left, 0 middle, +1 full right
     clutter 1 − ΣLR / √(ΣL²·ΣR²), clipped to [0,1]: a single source
              0 regardless of where shifted, two unrelated channels 1,
              1 in reverse phase
     level √((ΣL² + ΣR²) / 2N), RMS of the band
   Since the position comes from the energy ratio, in a constant power shift
   (gL = cos θ, gR = sin θ) exact left, middle and exact right; in between
   increases monotonically at points.

   Mess KNOWINGly the width of analysis.js is not (2·ΣS²/(ΣM²+ΣS²)). he/she
   a mono guitar shifted to the left in definition and a straddle
   the echo gets the same number (1): only the middle and side of the signal on the left
   equal energy. Here the location and clutter are separate questions: the guitar is "on the left,
   narrow", echo "in the middle, scattered".

   The filter starts from state zero at each frame, from the beginning of the buffer: frames
   state is not moved between because the buffer is a floating window (new frame
   overlaps with the previous one) and move state to count the same instances twice
   it would be. Warming allowance (first quarter of the window) is not included in the totals.

   Position and clutter in silence and under quantization noise are 0:
   In 8-bit samples, ±1 digit noise has no direction, looking at it
   It would be wrong to choose a side.

   No allocation: result arrays are configured with configure(), even when buffer size changes
   sample buffer is allocated once; update() only number per frame
   writes. Pure arithmetic: runs tests in Node. */
(function () {
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const MIN_HZ = 25;
  // If RMS is below this, there is no direction: 1/128 of one digit in 8 bits, noise ~0.002
  const QUIET_RMS = 0.004;

  /* Logarithmically spaced n+1 edges. Lower edge than 25 Hz, upper edge
     Does not exceed 45% of Nyquist: filter design close to Nyquist
     It's breaking down. */
  function bandEdges(n, minHz, maxHz, sampleRate) {
    const lo = Math.max(MIN_HZ, minHz || MIN_HZ);
    const hi = Math.max(lo * 1.5, Math.min(maxHz || 20000, sampleRate * 0.45));
    const out = new Float64Array(n + 1);
    const r = Math.log(hi / lo);
    for (let i = 0; i <= n; i++) out[i] = lo * Math.exp((r * i) / n);
    return out;
  }

  /* Externally supplied edges (e.g. SVSpectrum.bandEdges' mel or bark
     scale) are drawn to the same limits. Each band remains at least 5% wide:
     If two edges fall on top of each other at the boundary, Q goes to infinity. */
  function fitEdges(edges, sampleRate) {
    const n = edges.length - 1;
    const out = new Float64Array(n + 1);
    const top = sampleRate * 0.45;
    for (let i = 0; i <= n; i++) {
      const prev = i ? out[i - 1] * 1.05 : MIN_HZ;
      out[i] = Math.max(prev, clamp(edges[i], MIN_HZ, top));
    }
    return out;
  }

  /* RBJ bandpass, peak gain 0 dB. Since b1 = 0 and b2 = -b0
     Only three coefficients are kept. Geometric mean of center edges, Q band
     from its width. */
  function bandpass(f0, q, sampleRate) {
    const w = (2 * Math.PI * f0) / sampleRate;
    const alpha = Math.sin(w) / (2 * q);
    const a0 = 1 + alpha;
    return { b0: alpha / a0, a1: (-2 * Math.cos(w)) / a0, a2: (1 - alpha) / a0 };
  }

  class StereoBands {
    constructor() {
      this.n = 0;
      this.edges = null;
      this.pan = null;    // -1..1
      this.spread = null; // 0..1
      this.level = null;  // RMS of band, ~0.7 at full-scale sine
      this._b0 = null;
      this._a1 = null;
      this._a2 = null;
      this._l = null;
      this._r = null;
    }

    /* Called when the setting changes (not every frame: it reallocates the arrays).
       If `edges` is given (n+1 edges) the bands are from them, if not given
       minHz..maxHz is logarithmic. */
    configure(n, minHz, maxHz, sampleRate, edges) {
      n = clamp(n | 0, 1, 32);
      const sr = sampleRate || 48000;
      this.n = n;
      this.edges = edges && edges.length === n + 1 ? fitEdges(edges, sr) : bandEdges(n, minHz, maxHz, sr);
      this.pan = new Float32Array(n);
      this.spread = new Float32Array(n);
      this.level = new Float32Array(n);
      this._b0 = new Float64Array(n);
      this._a1 = new Float64Array(n);
      this._a2 = new Float64Array(n);
      for (let k = 0; k < n; k++) {
        const lo = this.edges[k];
        const hi = this.edges[k + 1];
        const f0 = Math.sqrt(lo * hi);
        const c = bandpass(f0, f0 / (hi - lo), sr);
        this._b0[k] = c.b0;
        this._a1[k] = c.a1;
        this._a2[k] = c.a2;
      }
    }

    /* left / right: sample arrays of the same size. `center` 8-bit bytes
       for 128 (timeL/timeR of the visualizer), -1..1 floating point
       0 for arrays. If one of the channels is missing or the lengths are different, each
       The thing is reset. */
    update(left, right, center) {
      const n = this.n;
      if (!n) return this;
      const N = left && right && left.length === right.length ? left.length : 0;
      if (N < 8) {
        this.pan.fill(0);
        this.spread.fill(0);
        this.level.fill(0);
        return this;
      }
      if (!this._l || this._l.length !== N) {
        this._l = new Float32Array(N);
        this._r = new Float32Array(N);
      }
      const c0 = center || 0;
      const scale = c0 ? 1 / c0 : 1;
      const L = this._l;
      const R = this._r;
      for (let i = 0; i < N; i++) {
        L[i] = (left[i] - c0) * scale;
        R[i] = (right[i] - c0) * scale;
      }
      const warm = N >> 2;
      const count = N - warm;
      for (let k = 0; k < n; k++) {
        const b0 = this._b0[k];
        const a1 = this._a1[k];
        const a2 = this._a2[k];
        let xl1 = 0, xl2 = 0, yl1 = 0, yl2 = 0;
        let xr1 = 0, xr2 = 0, yr1 = 0, yr2 = 0;
        let sll = 0, srr = 0, slr = 0;
        for (let i = 0; i < N; i++) {
          const xl = L[i];
          const xr = R[i];
          const yl = b0 * (xl - xl2) - a1 * yl1 - a2 * yl2;
          const yr = b0 * (xr - xr2) - a1 * yr1 - a2 * yr2;
          xl2 = xl1; xl1 = xl; yl2 = yl1; yl1 = yl;
          xr2 = xr1; xr1 = xr; yr2 = yr1; yr1 = yr;
          if (i >= warm) {
            sll += yl * yl;
            srr += yr * yr;
            slr += yl * yr;
          }
        }
        const tot = sll + srr;
        const rms = Math.sqrt(tot / (2 * count));
        this.level[k] = rms;
        if (rms < QUIET_RMS) {
          this.pan[k] = 0;
          this.spread[k] = 0;
          continue;
        }
        this.pan[k] = clamp((srr - sll) / tot, -1, 1);
        // If there is no energy in a single channel, the source is at a single point: correlation is counted as 1
        const den = Math.sqrt(sll * srr);
        this.spread[k] = den > tot * 1e-6 ? clamp(1 - slr / den, 0, 1) : 0;
      }
      return this;
    }
  }

  const api = { StereoBands, bandEdges, fitEdges, bandpass, QUIET_RMS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.SVStereoBands = api;
})();
