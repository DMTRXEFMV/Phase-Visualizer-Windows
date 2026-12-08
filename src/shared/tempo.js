/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Tempo engine — beat detection, BPM estimation and meter counter.

   Approach: spectral flux → adaptive threshold → beat
   timestamps → interval histogram → BPM.

   Why histogram: converts the time between two consecutive beats directly into BPM
   turning is very prone to noise; One missed beat halves the tempo
   drops it. ALL interval pairs from the last ~8 seconds are written to a histogram and
   the densest bucket is selected; Thus, individual errors are dissolved into a majority vote.

   Octave correction: 60–180 BPM covers the overwhelming majority of human music;
   The value found is drawn into this range by doubling/halving (otherwise
   the same track sometimes appears at 75, sometimes at 150 BPM).

   It is completely offline and does not allow access to an external tempo source (like Ableton Link).
   does not connect — that protocol requires a separate network stack. Manual "tap tempo" and
   BPM lock closes this gap. */
(function () {
  const HISTORY = 8; // seconds — window of interval histogram
  const MIN_BPM = 60;
  const MAX_BPM = 180;
  const MIN_GAP = 0.22; // s — two beats closer than this count as one (~270 BPM ceiling)
  const BUCKET = 0.005; // s — bucket width of period histogram (5 ms)

  class Tempo {
    constructor() {
      this.prevSpectrum = null;
      this.fluxAvg = 0;
      this.fluxVar = 0;
      this.beats = []; // timestamps of last hits (seconds)
      this.bpm = 0;
      this.confidence = 0;
      this.phase = 0; // 0..1 — odds since last hit
      this.beatCount = 0;
      this.barPosition = 0; // 0..beatsPerBar-1
      this.beatsPerBar = 4;
      this.lastBeat = -999;
      this.energy = 0; // hit energy (0..1), bounces with each hit
      this.locked = 0; // If >0, BPM is manually fixed
      this.taps = [];
      this._justFired = false;
    }

    setLock(bpm) {
      this.locked = bpm > 0 ? bpm : 0;
      if (this.locked) this.bpm = this.locked;
    }

    /* Manual tempo: user presses the button in rhythm. Average of last 6 shots
       range is taken; A gap longer than 2 seconds starts a new streak. */
    tap(now) {
      const t = now == null ? performance.now() / 1000 : now;
      if (this.taps.length && t - this.taps[this.taps.length - 1] > 2) this.taps = [];
      this.taps.push(t);
      if (this.taps.length > 6) this.taps.shift();
      if (this.taps.length >= 2) {
        let sum = 0;
        for (let i = 1; i < this.taps.length; i++) sum += this.taps[i] - this.taps[i - 1];
        const avg = sum / (this.taps.length - 1);
        if (avg > 0.2 && avg < 2) {
          this.setLock(octaveFold(60 / avg));
          this.confidence = 1;
        }
      }
      return this.bpm;
    }

    /* It is invoked at every frame. audio: SVAudio sample, t: seconds.
       Return: true if there was a hit in this frame. */
    update(audio, t, dt) {
      this._justFired = false;
      if (!audio || !audio.ready) return false;

      // --- spectral flux: only INCREASING buckets are counted (onset indicator) ---
      const n = 96; // low/mid bands carry the beat
      const bars = audio.getBars(n, 30, 6000);
      if (!this.prevSpectrum || this.prevSpectrum.length !== n) {
        this.prevSpectrum = new Float32Array(n);
        this.prevSpectrum.set(bars);
        return false;
      }
      let flux = 0;
      for (let i = 0; i < n; i++) {
        const d = bars[i] - this.prevSpectrum[i];
        if (d > 0) flux += d;
        this.prevSpectrum[i] = bars[i];
      }
      flux /= n;

      // --- adaptive threshold: rolling average + standard deviation ---
      const a = 0.06;
      const diff = flux - this.fluxAvg;
      this.fluxAvg += a * diff;
      this.fluxVar += a * (diff * diff - this.fluxVar);
      const sd = Math.sqrt(Math.max(1e-9, this.fluxVar));
      const threshold = this.fluxAvg + sd * 1.5 + 0.002;

      this.energy = Math.max(0, this.energy - (dt || 0.016) * 3.2);

      let fired = false;
      if (flux > threshold && t - this.lastBeat > MIN_GAP) {
        this.lastBeat = t;
        this.beats.push(t);
        this.beatCount++;
        this.barPosition = this.beatCount % this.beatsPerBar;
        this.energy = Math.min(1, 0.55 + (flux - threshold) * 12);
        fired = true;
        this._justFired = true;
        while (this.beats.length && t - this.beats[0] > HISTORY) this.beats.shift();
        if (!this.locked) this._estimate();
      }

      // ---phase: ratio of expected hit time since last hit ---
      if (this.bpm > 0) {
        const period = 60 / this.bpm;
        this.phase = Math.min(1, (t - this.lastBeat) / period);
      }
      return fired;
    }

    /* BPM from range histogram.

       The histogram is kept in PERIOD (seconds) space, not in BPM space.
       Reason found by measurement: frame quantization (±17 ms at 60 FPS) constant
       creates a TIME offset, but when this offset is converted to BPM, the tempo
       It grows with its square. Votes of 128 BPM in fixed width BPM buckets
       It spreads between 124–129, while those of 64 BPM are collected in one bucket and
       He was gaining half a pace. The propagation in period space is the same at every tempo.

       All batting PAIRS contribute (not just consecutive ones); one
       double/triple intervals support correct tempo even if the beat is missed. */
    _estimate() {
      const b = this.beats;
      if (b.length < 4) return;

      const minP = 60 / MAX_BPM; // shortest period (fastest tempo)
      const maxP = 60 / MIN_BPM;
      const nB = Math.ceil((maxP - minP) / BUCKET) + 1;
      const buckets = new Float64Array(nB);

      // Symmetric spreading kernel (±15 ms) that tolerates frame quantization
      const KERNEL = [0.25, 0.5, 0.85, 1, 0.85, 0.5, 0.25];
      const KMID = 3;

      for (let i = 0; i < b.length; i++) {
        for (let j = i + 1; j < b.length; j++) {
          const gap = b[j] - b[i];
          if (gap < minP * 0.9 || gap > 4) continue;
          // Try the possibilities of this interval falling on 1, 2, 3, 4 hits.
          for (let mult = 1; mult <= 4; mult++) {
            const period = gap / mult;
            if (period < minP || period > maxP) continue;
            const idx = Math.round((period - minP) / BUCKET);
            for (let k = 0; k < KERNEL.length; k++) {
              const q = idx + k - KMID;
              if (q >= 0 && q < nB) buckets[q] += KERNEL[k];
            }
          }
        }
      }

      let best = -1;
      let bestVal = 0;
      let total = 0;
      for (let i = 0; i < nB; i++) {
        total += buckets[i];
        if (buckets[i] > bestVal) { bestVal = buckets[i]; best = i; }
      }
      if (best < 0 || !bestVal) return;

      // Weighted center around the top: bucket width
      // gives resolution below (otherwise BPM jumps in 5 ms steps).
      let wsum = 0;
      let psum = 0;
      for (let k = -3; k <= 3; k++) {
        const q = best + k;
        if (q < 0 || q >= nB) continue;
        wsum += buckets[q];
        psum += buckets[q] * (minP + q * BUCKET);
      }
      const period = wsum > 0 ? psum / wsum : minP + best * BUCKET;
      const found = 60 / period;

      // Smooth out the new cut: don't let the tempo jump suddenly
      this.bpm = this.bpm ? this.bpm * 0.7 + found * 0.3 : found;
      this.confidence = Math.max(0, Math.min(1, (bestVal / Math.max(1, total)) * 12));
    }

    // Was there a shot in this frame (scene transitions read this)
    justFired() {
      return this._justFired;
    }

    // Are we at the beginning of the measure (1st beat)
    onBar() {
      return this._justFired && this.barPosition === 0;
    }

    reset() {
      this.beats = [];
      this.bpm = this.locked || 0;
      this.confidence = 0;
      this.beatCount = 0;
      this.taps = [];
    }
  }

  // Doubles BPM to range 60–180 (prevents the same track from oscillating between 75/150)
  function octaveFold(bpm) {
    if (!isFinite(bpm) || bpm <= 0) return 0;
    let v = bpm;
    let guard = 0;
    while (v < MIN_BPM && guard++ < 8) v *= 2;
    guard = 0;
    while (v > MAX_BPM && guard++ < 8) v /= 2;
    return v;
  }

  const api = { Tempo, octaveFold, MIN_BPM, MAX_BPM };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.SVTempo = api;
})();
