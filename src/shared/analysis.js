/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Deep audio analysis.

   Four bands and a level meter provide a tiny fraction of what can be extracted from the signal.
   part This module can calculate note classes, tonality, chord, timbre, etc. from the same FFT.
   descriptors, loudness, fundamental frequency, and harmonic/percussion separation.
   takes it out. All of them are sourced into the modulation matrix.

   Design decisions:

   - Engine SAF: input is a magnitude spectrum and a time buffer, output
     numbers. It's not dependent on the DOM, Web Audio, or GPU; that's why
     tests/analysis.test.js with artificial signals with known response and each feature
     can measure (same pattern that works in tempo.js).
   - Time constants are applied via dt, meaning the frame rate does not change the result
     and remains deterministic on offline export.
   - No distinctive constant "magic number": tonality profiles
     Krumhansl-Schmuckler, chord patterns, canonical interval structures, harmonic/
     percussion decomposition is the standard method with median filter. */
(function () {
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
  const alphaFor = (dt, tau) => (tau > 0 ? 1 - Math.exp(-Math.max(0, dt) / tau) : 1);

  const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

  /* Krumhansl-Schmuckler tonality profiles. From listener experiments
     weights: how much "in place" which degree is in a tonality
     tells. Associate the chroma with each of the 12 shifts and select the highest
     Select is the standard tonality estimation. */
  const KEY_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  const KEY_MINOR = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

  /* Chord patterns — semitone intervals relative to the root note. */
  const CHORDS = [
    { id: 'maj', label: '', notes: [0, 4, 7] },
    { id: 'min', label: 'm', notes: [0, 3, 7] },
    { id: 'dim', label: 'dim', notes: [0, 3, 6] },
    { id: 'aug', label: 'aug', notes: [0, 4, 8] },
    { id: 'sus2', label: 'sus2', notes: [0, 2, 7] },
    { id: 'sus4', label: 'sus4', notes: [0, 5, 7] },
    { id: '7', label: '7', notes: [0, 4, 7, 10] },
    { id: 'maj7', label: 'maj7', notes: [0, 4, 7, 11] },
    { id: 'min7', label: 'm7', notes: [0, 3, 7, 10] },
    { id: 'dim7', label: 'dim7', notes: [0, 3, 6, 9] },
  ];

  // Pearson correlation — used in tonality matching
  function correlate(a, b) {
    const n = a.length;
    let ma = 0;
    let mb = 0;
    for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; }
    ma /= n; mb /= n;
    let num = 0;
    let da = 0;
    let db = 0;
    for (let i = 0; i < n; i++) {
      const x = a[i] - ma;
      const y = b[i] - mb;
      num += x * y; da += x * x; db += y * y;
    }
    const den = Math.sqrt(da * db);
    return den > 1e-12 ? num / den : 0;
  }

  // Cosine similarity — more suitable for chord patterns (binary vectors)
  function cosine(a, b) {
    let num = 0;
    let da = 0;
    let db = 0;
    for (let i = 0; i < a.length; i++) {
      num += a[i] * b[i]; da += a[i] * a[i]; db += b[i] * b[i];
    }
    const den = Math.sqrt(da * db);
    return den > 1e-12 ? num / den : 0;
  }

  // In-place median (sorting is fast enough for small windows)
  function median(arr, out, radius) {
    const n = arr.length;
    const buf = new Float32Array(radius * 2 + 1);
    for (let i = 0; i < n; i++) {
      let c = 0;
      for (let k = -radius; k <= radius; k++) {
        const j = i + k;
        if (j < 0 || j >= n) continue;
        buf[c++] = arr[j];
      }
      const slice = buf.subarray(0, c);
      // insertion sort is fast on small array
      for (let x = 1; x < c; x++) {
        const v = slice[x];
        let y = x - 1;
        while (y >= 0 && slice[y] > v) { slice[y + 1] = slice[y]; y--; }
        slice[y + 1] = v;
      }
      out[i] = slice[(c - 1) >> 1];
    }
    return out;
  }

  // ==========================================================================
  class Analyser {
    /* opts:
         sampleRate — sample rate (default 48000)
         fftSize — FFT size; bin frequency = i * sampleRate / fftSize
         histSize — number of frames in the spectrum history for harmonic/percussion decomposition */
    constructor(opts) {
      const o = opts || {};
      this.sampleRate = o.sampleRate || 48000;
      this.fftSize = o.fftSize || 2048;
      this.binHz = this.sampleRate / this.fftSize;
      this.histSize = o.histSize || 17;

      this.chroma = new Float32Array(12);
      this.chromaSmooth = new Float32Array(12);
      this.key = { tonic: -1, mode: 'major', name: '—', confidence: 0 };
      this.chord = { root: -1, quality: 'maj', name: '—', confidence: 0 };

      this.centroid = 0;   // 0..1 (according to Nyquist)
      this.rolloff = 0;    // 0..1
      this.flatness = 0;   // 0..1 (1 = noise, 0 = pure tone)
      this.crest = 0;      // peak/average, compressed to 0..1
      this.flux = 0;       // positive spectrum change
      this.spread = 0;     // spectral emission

      this.loudness = 0;   // 0..1
      this.peak = 0;
      this.dynamics = 0;   // tepe / RMS
      this.silent = true;

      this.pitch = { hz: 0, note: '—', midi: 0, cents: 0, confidence: 0 };

      this.harmonic = 0;   // 0..1 harmonic energy ratio
      this.percussive = 0; // 0..1 percussion energy ratio

      this.width = 0;      // stereo width (if channel given)
      this.correlation = 1;

      this.humGuard = o.humGuard !== undefined ? !!o.humGuard : true;
      this.humDetected = false; // Is 50/60 Hz mains hum or background noise detected?

      this.bands = { kick: 0, snare: 0, hat: 0 };
      this.hits = { kick: 0, snare: 0, hat: 0 };

      this._prevSpec = null;
      this._hist = [];
      this._histPos = 0;
      this._onsets = null;
      this._loudFast = 0;
      this._loudSlow = 0;
      this._keyAcc = new Float32Array(12);
      this._frames = 0;

      // Fixed-Q filter bank (chroma). It is installed on first use.
      this._cq = null;
      this._ring = null;
      this._ringPos = 0;
      this._ringFill = 0;
      this._cqNever = true;
      // How many frames should the bank run (chroma changes slowly, every frame is unnecessary)
      this.chromaEvery = o.chromaEvery || 3;
      /* Pitch tracking is not required in every frame. The most expensive job of YIN square
         (2048 samples x ~870 delay); for a magnitude that changes in note velocity
         60 Hz is excessive. Running every four squares divides the cost by four and
         It does not create any perceptible delay. */
      this.pitchEvery = o.pitchEvery || 4;
      this._buildCQ();
    }

    reset() {
      this._prevSpec = null;
      this._hist.length = 0;
      this._histPos = 0;
      this._keyAcc.fill(0);
      this._frames = 0;
      this.chromaSmooth.fill(0);
      this.chroma.fill(0);
      if (this._ring) this._ring.fill(0);
      this._ringPos = 0;
      this._ringFill = 0;
      this._cqNever = true;
      if (this._onsets) for (const k in this._onsets) this._onsets[k].reset();
    }

    _ensureOnsets() {
      if (this._onsets) return;
      let Onset = null;
      if (typeof window !== 'undefined' && window.SVOnset) Onset = window.SVOnset.Onset;
      else if (typeof require === 'function') {
        try { Onset = require('./onset.js').Onset; } catch (e) { Onset = null; }
      }
      if (!Onset) return;
      this._onsets = {
        // Refractory periods according to the physics of the instrument: drum kick sequential
        // ~90 ms even on 16th, hi-hat may come much more frequently
        kick: new Onset({ refractory: 0.09, floor: 0.3, gate: 0.008 }),
        snare: new Onset({ refractory: 0.09, floor: 0.3, gate: 0.008 }),
        hat: new Onset({ refractory: 0.045, floor: 0.3, gate: 0.008 }),
      };
    }

    /* Energy in the frequency range (RMS).

       Using RMS instead of plain average: a narrow source over a wide band
       (e.g. hi-hat sitting in a few boxes in the 6-14 kHz range) on average hundreds
       It was splitting into an empty box and disappearing. RMS does not make this dilution and narrow band
       beats also remain detectable. */
    bandEnergy(spec, f0, f1) {
      const i0 = Math.max(1, Math.floor(f0 / this.binHz));
      const i1 = Math.min(spec.length - 1, Math.ceil(f1 / this.binHz));
      if (i1 < i0) return 0;
      let s = 0;
      for (let i = i0; i <= i1; i++) s += spec[i] * spec[i];
      return Math.sqrt(s / (i1 - i0 + 1));
    }

    /* Once per frame.
         spec — size spectrum (0..1), length fftSize/2
         time — time field examples (-1..1) or null
         dt — seconds
         stereo — If { left, right } is given, the width is calculated */
    update(spec, time, dt, stereo) {
      if (!spec || !spec.length) return this;
      const step = clamp(dt || 0.016, 1 / 1000, 0.25);
      this._frames++;

      this._spectral(spec);
      this._chroma(spec, step, time);
      this._chord();
      this._key(step);
      this._hpss(spec);
      this._levels(time, step, spec);
      this._pitchTrack(time);
      this._drums(spec, step);
      if (stereo) this._stereo(stereo);
      if (this.silent) {
        this.pitch = { hz: 0, note: '—', midi: 0, cents: 0, confidence: 0 };
        this.chord = { root: -1, quality: 'maj', name: '—', confidence: 0 };
        this.key = { tonic: -1, mode: 'major', name: '—', confidence: 0 };
        this._keyAcc.fill(0);
        this.chroma.fill(0);
        this.chromaSmooth.fill(0);
        this.bands.kick = 0;
        this.bands.snare = 0;
        this.bands.hat = 0;
        this.hits = { kick: 0, snare: 0, hat: 0 };
        this.centroid = 0;
        this.flatness = 0;
        this.rolloff = 0;
        this.flux = 0;
        this.harmonic = 0;
        this.percussive = 0;
        this.loudness = 0;
        this.peak = 0;
        this.dynamics = 0;
        this.correlation = 0;
        this.width = 0;
        this.crest = 0;
        this.spread = 0;
        this._loudFast = 0;
        this._loudSlow = 0;
      }
      return this;
    }

    // ---------------------------------------------------------------- tayf
    _spectral(spec) {
      const n = spec.length;
      let sum = 0;
      let wsum = 0;
      let logSum = 0;
      let max = 0;
      let count = 0;
      for (let i = 1; i < n; i++) {
        const m = spec[i];
        if (m > max) max = m;
        sum += m;
        wsum += m * i;
        logSum += Math.log(m + 1e-9);
        count++;
      }
      const mean = count ? sum / count : 0;
      this.centroid = sum > 1e-9 ? clamp01((wsum / sum) / n) : 0;
      // Spectral flatness: geometric mean / arithmetic mean.
      // It goes to 1 in white noise and 0 in pure tone.
      const geo = count ? Math.exp(logSum / count) : 0;
      this.flatness = mean > 1e-9 ? clamp01(geo / mean) : 0;
      this.crest = mean > 1e-9 ? clamp01(max / (mean * 20)) : 0;

      // 85% rolling point
      const target = sum * 0.85;
      let acc = 0;
      let idx = n - 1;
      for (let i = 1; i < n; i++) {
        acc += spec[i];
        if (acc >= target) { idx = i; break; }
      }
      this.rolloff = clamp01(idx / n);

      // Spectral spread (standard deviation around center)
      if (sum > 1e-9) {
        const c = (wsum / sum);
        let v = 0;
        for (let i = 1; i < n; i++) { const d = i - c; v += spec[i] * d * d; }
        this.spread = clamp01(Math.sqrt(v / sum) / (n * 0.5));
      } else {
        this.spread = 0;
      }

      // Positive spectral flux
      if (!this._prevSpec || this._prevSpec.length !== n) {
        this._prevSpec = new Float32Array(n);
        this.flux = 0;
      } else {
        let f = 0;
        for (let i = 1; i < n; i++) {
          const d = spec[i] - this._prevSpec[i];
          if (d > 0) f += d;
        }
        this.flux = clamp01(f / Math.max(1, n * 0.02));
      }
      this._prevSpec.set(spec);
    }

    // -------------------------------------------------------------- kroma
    /* Note class vector — constant-Q filter bank (Goertzel).

       Rounding FFT bins to note class DOES NOT work in lower octaves and this
       it's not a matter of settings, it's a matter of resolution: box at 48 kHz / 2048
       range is 23.4 Hz, and the distance between A3 (220 Hz) and C4 (261.6 Hz) is
       41.6 Hz — so two notes narrower than the main lobe of the FFT (~4 bins ≈ 94 Hz). this
       no method of finding peaks on the scale can separate the two; measurement window
       he is short.

       Therefore, chroma is not derived from the spectrum but from the accumulated TIME signal.
       is calculated. A separate Goertzel filter runs for each semitone and
       The window length is chosen according to the period of the note (low note = long note).
       window). This is the constant-Q transformation itself: the same relative
       resolution is achieved.

       Cost is kept low: coefficients and windows are calculated once
       is stored, the bank runs every frame not CHROMA_EVERY — chroma
       It is already a slowly changing size. */
    _buildCQ() {
      // C3 (MIDI 48) — A6 (MIDI 93). The window would lengthen unnecessarily below it, above it
      // Harmonics dominate over musical content.
      const LO_MIDI = 48;
      const HI_MIDI = 93;
      const CYCLES = 18;          // number of periods per window
      const MAX_N = 12288;
      const notes = [];
      let maxN = 0;
      for (let midi = LO_MIDI; midi <= HI_MIDI; midi++) {
        const hz = 440 * Math.pow(2, (midi - 69) / 12);
        let N = Math.round((CYCLES * this.sampleRate) / hz);
        N = Math.max(256, Math.min(MAX_N, N));
        const w = (2 * Math.PI * hz) / this.sampleRate;
        const win = new Float32Array(N);
        for (let i = 0; i < N; i++) win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (N - 1)));
        notes.push({ midi, pc: midi % 12, N, coeff: 2 * Math.cos(w), win });
        if (N > maxN) maxN = N;
      }
      this._cq = notes;
      this._ringLen = maxN;
      this._ring = new Float32Array(maxN);
      this._ringPos = 0;
      this._ringFill = 0;
    }

    // Add time samples to ring buffer
    _pushTime(time) {
      if (!time || !time.length) return;
      if (!this._ring) this._buildCQ();
      const ring = this._ring;
      const len = ring.length;
      for (let i = 0; i < time.length; i++) {
        ring[this._ringPos] = time[i];
        this._ringPos = (this._ringPos + 1) % len;
      }
      this._ringFill = Math.min(len, this._ringFill + time.length);
    }

    /* Goertzel magnitude of a note. The LAST N samples of the ring buffer are read. */
    _goertzel(note) {
      const ring = this._ring;
      const len = ring.length;
      const N = note.N;
      if (this._ringFill < N) return 0;
      const coeff = note.coeff;
      const win = note.win;
      let s1 = 0;
      let s2 = 0;
      let idx = (this._ringPos - N + len) % len;
      for (let i = 0; i < N; i++) {
        const s0 = ring[idx] * win[i] + coeff * s1 - s2;
        s2 = s1;
        s1 = s0;
        idx++;
        if (idx === len) idx = 0;
      }
      const power = s1 * s1 + s2 * s2 - coeff * s1 * s2;
      return power > 0 ? Math.sqrt(power) / (N * 0.25) : 0;
    }

    _chroma(spec, dt, time) {
      this._pushTime(time);
      const c = this.chroma;

      // The filter bank does not run on every frame; chroma changes slowly and bank
      // It would be the most expensive job of the square.
      const every = this.chromaEvery;
      const due = ((this._frames - 1) % every) === 0 || this._cqNever;
      if (time && time.length && due) {
        c.fill(0);
        let total = 0;
        for (const note of this._cq) {
          const m = this._goertzel(note);
          const w = m * m;
          c[note.pc] += w;
          total += w;
        }
        const minChromaEnergy = (this.humGuard !== false) ? 1e-4 : 1e-12;
        if (total > minChromaEnergy) {
          for (let k = 0; k < 12; k++) c[k] /= total;
          this._cqNever = false;
        } else {
          c.fill(0);
        }
      } else if (!time || !time.length) {
        // If there is no time signal, approximate by peak interpolation from the spectrum. bottom
        // It is known to be unreliable in octaves; It is just a backup route.
        this._chromaFromSpectrum(spec);
      }

      const a = alphaFor(dt, 0.25);
      for (let k = 0; k < 12; k++) {
        this.chromaSmooth[k] += (c[k] - this.chromaSmooth[k]) * a;
      }
    }

    // Backup path: from spectrum peaks to chroma (when there is no time signal)
    _chromaFromSpectrum(spec) {
      const c = this.chroma;
      c.fill(0);
      if (!spec || !spec.length) return;
      const n = spec.length;
      const i0 = Math.max(2, Math.floor(130 / this.binHz));
      const i1 = Math.min(n - 2, Math.ceil(5000 / this.binHz));
      let total = 0;
      for (let i = i0; i <= i1; i++) {
        const m = spec[i];
        if (m < 1e-5) continue;
        if (!(m >= spec[i - 1] && m >= spec[i + 1])) continue;
        const a = Math.log(spec[i - 1] + 1e-12);
        const b = Math.log(m + 1e-12);
        const cc = Math.log(spec[i + 1] + 1e-12);
        const den = a - 2 * b + cc;
        const delta = Math.abs(den) > 1e-12 ? (0.5 * (a - cc)) / den : 0;
        const hz = (i + Math.max(-0.5, Math.min(0.5, delta))) * this.binHz;
        if (hz < 27.5) continue;
        const midi = 69 + 12 * Math.log2(hz / 440);
        let pc = Math.round(midi) % 12;
        if (pc < 0) pc += 12;
        const w = m * m + spec[i - 1] * spec[i - 1] + spec[i + 1] * spec[i + 1];
        c[pc] += w;
        total += w;
      }
      const minChromaEnergy = (this.humGuard !== false) ? 1e-4 : 1e-12;
      if (total > minChromaEnergy) for (let k = 0; k < 12; k++) c[k] /= total;
    }

    // --------------------------------------------------------------- akor
    _chord() {
      const c = this.chromaSmooth;
      let sum = 0;
      for (let k = 0; k < 12; k++) sum += c[k];
      if (sum < 1e-6) {
        this.chord = { root: -1, quality: 'maj', name: '—', confidence: 0 };
        return;
      }
      const tpl = new Float32Array(12);
      let best = -1;
      let bestRoot = 0;
      let bestDef = CHORDS[0];
      for (let root = 0; root < 12; root++) {
        for (const def of CHORDS) {
          tpl.fill(0);
          for (const iv of def.notes) tpl[(root + iv) % 12] = 1;
          const s = cosine(c, tpl);
          if (s > best) { best = s; bestRoot = root; bestDef = def; }
        }
      }
      this.chord = {
        root: bestRoot,
        quality: bestDef.id,
        name: NOTE_NAMES[bestRoot] + bestDef.label,
        confidence: clamp01(best),
      };
    }

    // ----------------------------------------------------------- tonalite
    _key(dt) {
      // Tonality changes slowly; used chroma deposited on long window
      const a = alphaFor(dt, 4);
      for (let k = 0; k < 12; k++) {
        this._keyAcc[k] += (this.chroma[k] - this._keyAcc[k]) * a;
      }
      let sum = 0;
      for (let k = 0; k < 12; k++) sum += this._keyAcc[k];
      if (sum < 1e-6) return;

      const rot = new Float32Array(12);
      let best = -2;
      let bestTonic = 0;
      let bestMode = 'major';
      for (let t = 0; t < 12; t++) {
        for (let k = 0; k < 12; k++) rot[k] = this._keyAcc[(t + k) % 12];
        const cMaj = correlate(rot, KEY_MAJOR);
        if (cMaj > best) { best = cMaj; bestTonic = t; bestMode = 'major'; }
        const cMin = correlate(rot, KEY_MINOR);
        if (cMin > best) { best = cMin; bestTonic = t; bestMode = 'minor'; }
      }
      this.key = {
        tonic: bestTonic,
        mode: bestMode,
        name: NOTE_NAMES[bestTonic] + (bestMode === 'minor' ? 'm' : ''),
        confidence: clamp01((best + 1) / 2),
      };
    }

    // ------------------------------------------- harmonic/percussion dissociation
    /* Standard method: harmonic components are continuous in the spectrum on the TIME axis,
       percussion components are wide on the FREQUENCY axis. Median over time
       harmonics highlight median percussion across frequency; ratio of two
       It is used as a soft mask. */
    _hpss(spec) {
      const n = spec.length;
      if (!this._hist.length || this._hist[0].length !== n) {
        this._hist = [];
        for (let i = 0; i < this.histSize; i++) this._hist.push(new Float32Array(n));
        this._histPos = 0;
        this._percBuf = new Float32Array(n);
        this._timeCol = new Float32Array(this.histSize);
        this._timeOut = new Float32Array(this.histSize);
      }
      this._hist[this._histPos].set(spec);
      this._histPos = (this._histPos + 1) % this.histSize;

      // Median on frequency axis -> percussion emphasis
      median(spec, this._percBuf, 8);

      // Zaman ekseninde medyan -> armonik vurgusu
      let hSum = 0;
      let pSum = 0;
      const mid = (this.histSize - 1) >> 1;
      for (let i = 1; i < n; i++) {
        for (let k = 0; k < this.histSize; k++) this._timeCol[k] = this._hist[k][i];
        // small array: insertion sort
        for (let x = 1; x < this.histSize; x++) {
          const v = this._timeCol[x];
          let y = x - 1;
          while (y >= 0 && this._timeCol[y] > v) { this._timeCol[y + 1] = this._timeCol[y]; y--; }
          this._timeCol[y + 1] = v;
        }
        const h = this._timeCol[mid];
        const p = this._percBuf[i];
        hSum += h * h;
        pSum += p * p;
      }
      const tot = hSum + pSum;
      this.harmonic = tot > 1e-12 ? clamp01(hSum / tot) : 0;
      this.percussive = tot > 1e-12 ? clamp01(pSum / tot) : 0;
    }

    // ------------------------------------------------------------- loudness
    _levels(time, dt, spec) {
      let rms = 0;
      let peak = 0;

      if (this.humGuard !== false) {
        // Smart filter mode (Default): DC reset + filter mains hum and background noise
        if (time && time.length) {
          let sum = 0;
          for (let i = 0; i < time.length; i++) sum += time[i];
          const mean = sum / time.length;
          let varSum = 0;
          for (let i = 0; i < time.length; i++) {
            const s = time[i] - mean;
            varSum += s * s;
            const a = Math.abs(s);
            if (a > peak) peak = a;
          }
          rms = Math.sqrt(varSum / time.length);
        }
        this.peak = clamp01(peak);
        // Instantaneous (400 ms) and short-term (3 s) loudness
        this._loudFast += (rms - this._loudFast) * alphaFor(dt, 0.4);
        this._loudSlow += (rms - this._loudSlow) * alphaFor(dt, 3);
        this.loudness = clamp01(this._loudFast * 2.5);
        this.dynamics = this._loudFast > 1e-5 ? clamp01(peak / (this._loudFast * 6)) : 0;

        let specMax = 0;
        let specMaxMid = 0;
        // Above 115 Hz (musical frequencies — beyond 50/60 Hz mains hum and DC leakage)
        const binCutoff = Math.max(1, Math.ceil(115 / this.binHz));
        if (spec && spec.length) {
          for (let i = 0; i < spec.length; i++) {
            const v = spec[i];
            if (v > specMax) specMax = v;
            if (i >= binCutoff && v > specMaxMid) specMaxMid = v;
          }
        }

        const isMainsHumOrIdleNoise = (rms < 0.02 && peak < 0.045 && specMaxMid < 0.04);
        const isPureSilence = (rms < 0.004 && peak < 0.012);
        const isSpecSilence = (specMax < 0.015 && rms < 0.015);
        this.silent = (!time || !time.length) ? (specMax < 0.015) : (isPureSilence || isMainsHumOrIdleNoise || isSpecSilence);
        this.humDetected = isMainsHumOrIdleNoise;
      } else {
        // Raw / Unfiltered mode (For clean studio hardware - Original logic):
        // No DC subtraction, raw RMS and peak are calculated. If there is humming, it will be visible and detected.
        if (time && time.length) {
          for (let i = 0; i < time.length; i++) {
            const s = time[i];
            rms += s * s;
            const a = Math.abs(s);
            if (a > peak) peak = a;
          }
          rms = Math.sqrt(rms / time.length);
        }
        this.peak = clamp01(peak);
        // Instantaneous (400 ms) and short-term (3 s) loudness
        this._loudFast += (rms - this._loudFast) * alphaFor(dt, 0.4);
        this._loudSlow += (rms - this._loudSlow) * alphaFor(dt, 3);
        this.loudness = clamp01(this._loudFast * 2.5);
        this.dynamics = this._loudFast > 1e-5 ? clamp01(peak / (this._loudFast * 6)) : 0;

        // Original threshold: below -60 dBFS
        this.silent = rms < 0.001 && peak < 0.004;
        // Hardware noise/mains hum detection (triggers warning band)
        this.humDetected = !this.silent && (rms < 0.025 && peak < 0.05);
      }
    }

    // ------------------------------------------------------ temel frekans
    /* Autocorrelation + parabolic peak correction. In monophonic source
       reliable; Returns a low confidence value for polyphonic material. */
    _pitchTrack(time) {
      if (!time || time.length < 512) return;
      // Let it also run on the first frame: _frames starts at 1
      if (((this._frames - 1) % this.pitchEvery) !== 0) return;
      const n = Math.min(1536, time.length);
      const minHz = 55;
      const maxHz = 1200;
      const maxTau = Math.min(n >> 1, Math.floor(this.sampleRate / minHz));
      const minTau = Math.max(2, Math.floor(this.sampleRate / maxHz));

      let energy = 0;
      for (let i = 0; i < n; i++) energy += time[i] * time[i];
      const minEnergy = (this.humGuard !== false) ? 0.1 : 1e-6;
      if (this.silent || energy < minEnergy || maxTau <= minTau) {
        this.pitch = { hz: 0, note: '—', midi: 0, cents: 0, confidence: 0 };
        return;
      }

      /* YIN (de Cheveigné & Kawahara).

         The difference function d(τ) = Σ (x[i] - x[i+τ])² decreases to zero in the period, but
         It becomes smaller as τ increases; so take the smallest raw value and multiply it
         It shifts (below the octave). Normalizing this with the cumulative average
         corrects: d'(τ) = d(τ) / ((1/τ)Σd(j)). FIRST TO FALL below the threshold
         Choosing the valley gives itself instead of multiples of the fundamental frequency. */
      if (!this._yin || this._yin.length !== maxTau + 1) {
        this._yin = new Float32Array(maxTau + 1);
      }
      const d = this._yin;
      d[0] = 1;
      let running = 0;
      for (let tau = 1; tau <= maxTau; tau++) {
        let sum = 0;
        const lim = n - tau;
        for (let i = 0; i < lim; i++) {
          const diff = time[i] - time[i + tau];
          sum += diff * diff;
        }
        running += sum;
        d[tau] = running > 1e-12 ? (sum * tau) / running : 1;
      }

      const THRESHOLD = 0.15;
      let best = -1;
      for (let tau = minTau; tau <= maxTau; tau++) {
        if (d[tau] < THRESHOLD) {
          // Go down to the bottom of the valley (local smallest)
          while (tau + 1 <= maxTau && d[tau + 1] < d[tau]) tau++;
          best = tau;
          break;
        }
      }
      if (best < 0) {
        // If it doesn't go below the threshold, take the overall smallest one.
        let lo = Infinity;
        for (let tau = minTau; tau <= maxTau; tau++) {
          if (d[tau] < lo) { lo = d[tau]; best = tau; }
        }
      }
      if (best < 0) {
        this.pitch = { hz: 0, note: '—', midi: 0, cents: 0, confidence: 0 };
        return;
      }

      // Parabolic correction: fractional delay gives error below semitone
      const y0 = d[Math.max(minTau, best - 1)];
      const y1 = d[best];
      const y2 = d[Math.min(maxTau, best + 1)];
      const den = y0 - 2 * y1 + y2;
      const shift = Math.abs(den) > 1e-12 ? (0.5 * (y0 - y2)) / den : 0;
      const tau = best + Math.max(-1, Math.min(1, shift));
      const hz = this.sampleRate / tau;
      if (!(hz > 0) || !isFinite(hz)) {
        this.pitch = { hz: 0, note: '—', midi: 0, cents: 0, confidence: 0 };
        return;
      }

      const conf = clamp01(1 - d[best]);
      const midi = 69 + 12 * Math.log2(hz / 440);
      const nearest = Math.round(midi);
      let pc = nearest % 12;
      if (pc < 0) pc += 12;
      this.pitch = {
        hz,
        midi: nearest,
        note: NOTE_NAMES[pc] + (Math.floor(nearest / 12) - 1),
        cents: Math.round((midi - nearest) * 100),
        confidence: conf,
      };
    }
    // ---------------------------------------------------- drum sensor
    _drums(spec, dt) {
      this._ensureOnsets();
      // Band boundaries are typical energy regions of instruments.
      this.bands.kick = this.bandEnergy(spec, 30, 130);
      this.bands.snare = this.bandEnergy(spec, 180, 900);
      this.bands.hat = this.bandEnergy(spec, 6000, 14000);
      if (!this._onsets) { this.hits = { kick: 0, snare: 0, hat: 0 }; return; }
      this.hits = {
        kick: this._onsets.kick.push(this.bands.kick, dt),
        snare: this._onsets.snare.push(this.bands.snare, dt),
        hat: this._onsets.hat.push(this.bands.hat, dt),
      };
    }

    // -------------------------------------------------------------- stereo
    _stereo(st) {
      const l = st.left;
      const r = st.right;
      if (!l || !r || !l.length || l.length !== r.length) return;
      let sl = 0;
      let sr = 0;
      let slr = 0;
      let side = 0;
      let mid = 0;
      for (let i = 0; i < l.length; i++) {
        sl += l[i] * l[i];
        sr += r[i] * r[i];
        slr += l[i] * r[i];
        const m = (l[i] + r[i]) * 0.5;
        const s = (l[i] - r[i]) * 0.5;
        mid += m * m;
        side += s * s;
      }
      const den = Math.sqrt(sl * sr);
      this.correlation = den > 1e-12 ? clamp(slr / den, -1, 1) : 1;
      const tot = mid + side;
      this.width = tot > 1e-12 ? clamp01(side / tot * 2) : 0;
    }

    /* Sources opened to the modulation matrix. All 0..1 (correlation -1..1
       moved because it is). */
    sources() {
      return {
        anCentroid: this.centroid,
        anRolloff: this.rolloff,
        anFlatness: this.flatness,
        anCrest: this.crest,
        anFlux: this.flux,
        anSpread: this.spread,
        anLoudness: this.loudness,
        anPeak: this.peak,
        anDynamics: this.dynamics,
        anHarmonic: this.harmonic,
        anPercussive: this.percussive,
        anWidth: this.width,
        anCorrelation: this.correlation * 0.5 + 0.5,
        anPitch: this.pitch.hz > 0 ? clamp01(Math.log2(this.pitch.hz / 55) / 5) : 0,
        anKeyConf: this.key.confidence,
        anChordConf: this.chord.confidence,
        anKick: this.bands.kick,
        anSnare: this.bands.snare,
        anHat: this.bands.hat,
      };
    }
  }

  const api = {
    Analyser, NOTE_NAMES, CHORDS, KEY_MAJOR, KEY_MINOR,
    correlate, cosine, median, alphaFor,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.SVAnalysis = api;
})();
