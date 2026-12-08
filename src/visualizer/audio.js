/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Audio analysis engine (runs in the visualizer window).
   Now audio capture is done in the MAIN PROCESS (WASAPI loopback, output device only —
   no microphone). This class receives FFT frames from the main process and
   Produces bar/band/level data. */
(function () {
  const FFT_SIZE = 2048;
  const BINS = FFT_SIZE / 2; // 1024

  class AudioEngine {
    constructor() {
      this.fftSize = FFT_SIZE;
      this.bins = BINS;
      this.freqRaw = new Uint8Array(BINS); // raw frequency from main process (0..255)
      this.timeBytes = new Uint8Array(FFT_SIZE); // time domain (128 centers)
      /* Left and right channel, 128 centered (#566). Capture two channels
         He was centering and throwing; stereo width, correlation and goniometer
         so it never saw two channels. If it does not carry a square channel (synthetic
         preview, old format) are both a copy of the mono directory and `stereo`
         false: true measurement in this case width 0, correlation 1. */
      this.timeL = new Uint8Array(FFT_SIZE);
      this.timeR = new Uint8Array(FFT_SIZE);
      this.stereo = false;
      this.freq = new Float32Array(BINS); // processed + softened (0..1)
      this.sampleRate = 48000;
      this.binHz = this.sampleRate / FFT_SIZE;

      this.bass = 0;
      this.mid = 0;
      this.treble = 0;
      this.level = 0;

      this.cfg = { sensitivity: 1.4, smoothing: 0.65, bassBoost: 1.0, humGuard: true };
      this._barsCache = {};
      this._engines = {};
      this._dt = 1 / 60;
      this.ready = false;
      this.lastFrameTs = 0;

      /* Deep analysis (chroma, tonality, chord, timbral descriptors,
         loudness, fundamental frequency, harmonic/percussion separation). In a separate module
         it stops because it is pure arithmetic and runs the tests without a GPU. the only one here
         The job is to pass the frame to him. */
      this.analysis = window.SVAnalysis ? new window.SVAnalysis.Analyser({
        sampleRate: this.sampleRate,
        fftSize: FFT_SIZE,
        humGuard: this.cfg.humGuard !== false,
      }) : null;
      // The time field comes in bytes (128 centers); parsing asks for -1..1
      this._timeF = new Float32Array(FFT_SIZE);
      this._leftF = new Float32Array(FFT_SIZE);
      this._rightF = new Float32Array(FFT_SIZE);
      this._stereoIn = { left: this._leftF, right: this._rightF };
      this._analysisOn = true;
    }

    applyConfig(audioCfg) {
      this.cfg = Object.assign({}, this.cfg, audioCfg || {});
      if (this.analysis) {
        this.analysis.humGuard = this.cfg.humGuard !== false;
      }
    }

    // Frame from main process
    ingestFrame(frame) {
      if (!frame || !frame.freq) return;
      this.freqRaw.set(frame.freq);
      this.timeBytes.set(frame.time);
      const n = this.timeBytes.length;
      if (frame.left && frame.right && frame.left.length === n && frame.right.length === n) {
        this.timeL.set(frame.left);
        this.timeR.set(frame.right);
        this.stereo = true;
      } else {
        this.timeL.set(this.timeBytes);
        this.timeR.set(this.timeBytes);
        this.stereo = false;
      }
      if (frame.sampleRate && frame.sampleRate !== this.sampleRate) {
        this.sampleRate = frame.sampleRate;
        this.binHz = this.sampleRate / FFT_SIZE;
        this._barsCache = {};
        this._engines = {};
      }
      this.ready = true;
      this.lastFrameTs = performance.now();
    }

    // It is invoked at every frame. dt in seconds; time to analyze
    // constants are based on this (frame rate independence).
    update(dt) {
      if (!this.ready) return;
      this._dt = dt > 0 ? dt : 1 / 60;
      const sens = this.cfg.sensitivity || 1;
      const boost = this.cfg.bassBoost || 1;
      const sm = Math.max(0, Math.min(0.95, this.cfg.smoothing));
      const n = this.bins;
      const f = this.freq;

      for (let i = 0; i < n; i++) {
        let v = this.freqRaw[i] / 255;
        const lowW = 1 + (boost - 1) * Math.max(0, 1 - i / (n * 0.18));
        v = Math.min(1, v * sens * lowW);
        f[i] = sm * f[i] + (1 - sm) * v; // time smoothing
      }

      // RMS level from time domain
      let sum = 0;
      const t = this.timeBytes;
      for (let i = 0; i < t.length; i++) {
        const s = (t[i] - 128) / 128;
        sum += s * s;
      }
      const rms = Math.sqrt(sum / t.length);
      const lvl = Math.min(1, rms * 1.8 * sens);

      const bass = this._bandAvg(20, 160);
      const mid = this._bandAvg(160, 2000);
      const treble = this._bandAvg(2000, 9000);

      this.bass = smooth(this.bass, bass, 0.5, 0.12);
      this.mid = smooth(this.mid, mid, 0.5, 0.14);
      this.treble = smooth(this.treble, treble, 0.6, 0.2);
      this.level = smooth(this.level, lvl, 0.55, 0.12);

      /* The time domain is converted to -1..1 in each frame. Used to be just deep
         The analysis was done while it was on; Now the Goertzel path of the bar motor is also
         unconditional because it is based on this. Multiply the cost by 2048. */
      for (let i = 0; i < t.length; i++) this._timeF[i] = (t[i] - 128) / 128;

      if (this.analysis && this._analysisOn) {
        /* Both channels are provided (#566). `analysis.update` fourth
           was expecting the argument and not getting any: width at 0, correlation
           It remained constant at 1, the modulation sources did not move at all.
           In mono frame the channels are the same array, resulting in width 0 and correlation 1
           — accurate measurement of mono sound. */
        const L = this.timeL, R = this.timeR;
        for (let i = 0; i < L.length; i++) {
          this._leftF[i] = (L[i] - 128) / 128;
          this._rightF[i] = (R[i] - 128) / 128;
        }
        // The unsmoothed spectrum is given: the analysis uses its time constants.
        // applies, softening twice blunted the response unnecessarily
        this.analysis.update(this.rawSpectrum(), this._timeF, dt || 1 / 60, this._stereoIn);
      }
    }

    /* Raw (unsoftened, unsensitized) 0..1 spectrum.
       The analysis reads from here: the user's sensitivity setting is a visual
       It is a preference, the measurement should not be affected by it. */
    rawSpectrum() {
      if (!this._raw01 || this._raw01.length !== this.bins) this._raw01 = new Float32Array(this.bins);
      for (let i = 0; i < this.bins; i++) this._raw01[i] = this.freqRaw[i] / 255;
      return this._raw01;
    }

    // Turning off analysis (in low power mode) — measurement cost is reset
    setAnalysis(on) {
      this._analysisOn = !!on;
    }

    _bandAvg(f0, f1) {
      const i0 = Math.max(0, Math.floor(f0 / this.binHz));
      const i1 = Math.min(this.freq.length - 1, Math.ceil(f1 / this.binHz));
      let s = 0;
      let c = 0;
      for (let i = i0; i <= i1; i++) {
        s += this.freq[i];
        c++;
      }
      return c ? Math.min(1, (s / c) * 1.15) : 0;
    }

    /* Bar array (0..1). Each bar represents a frequency band.

       The account is at src/shared/spectrum.js; The job here is just to use the right source and
       give the settings to it. Because the engine is kept separate per bar layout
       ballistic state (current height of each bar) depends on the layout: same engine
       sharing bars with different bar numbers
       would drag it. */
    getBars(count, minFreq, maxFreq, opts) {
      const S = window.SVSpectrum;
      const n = Math.max(1, count | 0);
      if (!S) return this._legacyBars(n, minFreq, maxFreq);

      const o = S.normalise(Object.assign({}, opts, {
        count: n,
        minFreq: minFreq,
        maxFreq: Math.min(maxFreq, this.sampleRate / 2),
        dt: this._dt || 1 / 60,
      }));
      const key = [n, o.minFreq, o.maxFreq, o.scale].join(':');
      let eng = this._engines[key];
      if (!eng) {
        eng = new S.BarEngine();
        this._engines[key] = eng;
      }
      return eng.compute(
        { spec: this.freq, binHz: this.binHz, time: this._timeF, sampleRate: this.sampleRate },
        o
      );
    }

    /* Old behavior if the spectrum module is not loaded (bare embedding scenarios).
       It has the flaw of locking low bars, but it's better than not drawing any bars at all. */
    _legacyBars(count, minFreq, maxFreq) {
      const key = count + ':' + minFreq + ':' + maxFreq;
      let cache = this._barsCache[key];
      if (!cache || cache.out.length !== count) {
        const ranges = [];
        const nyq = this.sampleRate / 2;
        const lminF = Math.log(Math.max(20, minFreq));
        const lmaxF = Math.log(Math.min(maxFreq, nyq));
        for (let b = 0; b < count; b++) {
          const f0 = Math.exp(lminF + ((lmaxF - lminF) * b) / count);
          const f1 = Math.exp(lminF + ((lmaxF - lminF) * (b + 1)) / count);
          let i0 = Math.floor(f0 / this.binHz);
          let i1 = Math.max(i0, Math.floor(f1 / this.binHz) - 1);
          i0 = Math.max(0, Math.min(i0, this.freq.length - 1));
          i1 = Math.max(i0, Math.min(i1, this.freq.length - 1));
          ranges.push([i0, i1]);
        }
        cache = { ranges, out: new Float32Array(count), smoothArr: new Float32Array(count) };
        this._barsCache[key] = cache;
      }
      const { ranges, out, smoothArr } = cache;
      for (let b = 0; b < count; b++) {
        const [i0, i1] = ranges[b];
        let max = 0;
        let s = 0;
        for (let i = i0; i <= i1; i++) {
          const v = this.freq[i];
          if (v > max) max = v;
          s += v;
        }
        const cnt = i1 - i0 + 1;
        const val = Math.min(1, max * 0.6 + (s / cnt) * 0.4);
        smoothArr[b] = smooth(smoothArr[b], val, 0.7, 0.22);
        out[b] = smoothArr[b];
      }
      return out;
    }
  }

  // attack/release smoothing: fast on the rise, slow on the down
  function smooth(cur, target, attack, release) {
    const k = target > cur ? attack : release;
    return cur + (target - cur) * k;
  }

  window.SVAudio = AudioEngine;
})();
