/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* MilkDrop's sound scale — TWO WAYS.

   `MilkdropBands` (at end of file): When "MilkDrop compliance" is on. of MilkDrop
   own chain: raw waveform, own FFT, own bands, and
   averages.

   `MilkdropAudio` (just below): with harmony off or time data
   while you are away. An APPROACH from the visualizer's tapes; text below
   his justification.

   WHY A SEPARATE CONVERSION IS NEEDED:
   Visualizer's audio analyzer outputs bands as ABSOLUTE amplitude
   (an average of 0..1). MilkDrop presets are something completely different.
   pending: RATIO of the band TO LONG-TERM AVERAGE. There is 1.0" usual
   "sound level" means; It decreases to 0 when silent and increases to 2-3 when hit.

   The difference is not academic. Absolute amplitude hovers around 0.2-0.4 in typical music;
   preset reads this as "almost silent" and doesn't move at all. Presets
   That's why it looked dead or exploded — with the accuracy of the shaders
   It's irrelevant, and without correction no visual comparison is meaningful.

   SECOND AND MORE SNEAKY ONE — `_att`:
   MilkDrop returns `bass` and `bass_att` as SEPARATE things: the former is instantaneous,
   the second is the softened version (rising at ~21 ms in MilkDrop and decreasing at ~48 ms
   a falling average; this approach uses 0.45 s). Presets knowing both
   comparing (slow drift with sudden beat). We have both exactly the same.
   value, so this contrast disappeared completely.

   Pure and stateful: Doesn't want GL context or audio node, so time
   constants can be tested in Node. */
(function () {
  /* Exponential smoothing independent of frame rate. dt seconds; tau, value
     target approach time constant. 1 - exp(-dt/tau) is used because it is constant
     A coefficient would behave completely differently between 30 fps and 144 fps. */
  function approach(cur, target, dt, tau) {
    if (!(tau > 0)) return target;
    const k = 1 - Math.exp(-Math.max(0, dt) / tau);
    return cur + (target - cur) * k;
  }

  /* Time constant of the long-term average. If it is too short, the average will be instantaneous.
     chases the value and the ratio always sticks to 1 (the preset still doesn't move); a lot
     If it is longer, it takes hours to adapt to part changes. */
  const TAU_LONG = 6.0;
  // For `_att`: Close to MilkDrop's half-second smoothing
  const TAU_ATT = 0.45;
  /* Base in the compartment. In true silence both instantaneous and average go to zero;
     baseless produces 0/0 NaN, and once NaN enters the preset pool, all
     The square remains black. */
  const FLOOR = 0.02;
  // Upper limit: a post-silence explosion should not blow the scale of the preset
  const MAX = 8;

  class MilkdropAudio {
    constructor() {
      this.avg = { bass: 0, mid: 0, treb: 0 };
      this.att = { bass: 1, mid: 1, treb: 1 };
      this.seeded = false;
    }

    /* imm: absolute band values (0..1) given by the analyzer.
       The returned object can be passed directly to Preset.frame(). */
    update(dt, imm) {
      const b = num(imm && imm.bass);
      const m = num(imm && imm.mid);
      const t = num(imm && imm.treb !== undefined ? imm.treb : imm && imm.treble);

      /* If the average starts from zero in the first frame, the ratio reaches the ceiling and the preset
         It appears to explode during the opening frame. average instead
         seeded with the first sample: the first frame is considered exactly "normal". */
      if (!this.seeded) {
        this.avg.bass = b; this.avg.mid = m; this.avg.treb = t;
        this.seeded = true;
      } else {
        this.avg.bass = approach(this.avg.bass, b, dt, TAU_LONG);
        this.avg.mid = approach(this.avg.mid, m, dt, TAU_LONG);
        this.avg.treb = approach(this.avg.treb, t, dt, TAU_LONG);
      }

      const bass = ratio(b, this.avg.bass);
      const mid = ratio(m, this.avg.mid);
      const treb = ratio(t, this.avg.treb);

      this.att.bass = approach(this.att.bass, bass, dt, TAU_ATT);
      this.att.mid = approach(this.att.mid, mid, dt, TAU_ATT);
      this.att.treb = approach(this.att.treb, treb, dt, TAU_ATT);

      return {
        bass, mid, treb,
        bass_att: this.att.bass,
        mid_att: this.att.mid,
        treb_att: this.att.treb,
      };
    }
  }

  function num(v) {
    return typeof v === 'number' && isFinite(v) && v > 0 ? v : 0;
  }

  function ratio(cur, avg) {
    const r = cur / Math.max(avg, FLOOR);
    if (!isFinite(r)) return 0;
    return r < 0 ? 0 : r > MAX ? MAX : r;
  }

  /* MILKDROP'S OWN SPECTACULAR.

     REASON: A special wave that says `spectrum=1` is in MilkDrop
     It sees a spectrum value multiplied by `0.15 * scaling * wave_scale`.
     That value comes from MilkDrop's own FFT and is the SAME AS OURS
     NOT IN SCALE: our `freq` array is normalized to 0..1, MilkDrop
     is using the magnitude of an unnormalized FFT. Source
     was correct but the SIZE was about — the wave was the right shape, the wrong size
     It was scratching.

     The solution is one way: Build MilkDrop's pipeline as is. steps
     from source (`pluginshell.cpp` AnalyzeNewSound + `fft.cpp`):

       1. Examples SIGNED in units of ±128 (Winamp data is 8 bit signed;
          our `timeBytes` is unsigned centered at 128, i.e. `b - 128`).
       2. Smoothing two coefficients: `t[i] = 0.5 * (w[i] + w[i-1])`, first
          example with itself. The reason in the source is "high frequency noise"
          reduce".
       3. 576 examples, Hann window: `0.5 + 0.5 * sin(i*2pi/576 - pi/2)`.
       4. 1024 point FFT, ZERO after 576 (zero padding).
          NO NORMALIZATION — It is not divisible by 1/N, hence the magnitude
          It scales with the number of samples and MilkDrop has a multiplier of 0.15.
          It was chosen exactly according to this scale.
       5. Exit 512 eyes, each multiplied by the equalizer:
          `eq[i] = -0.02 * ln((512 - i) / 512)`.

     `eq[0]` EXACTLY ZERO: `ln(1) = 0`. That is, the first of each spectral wave
     example is zero; This is not a bug, MilkDrop's equalizer
     It goes beyond its description (it suppresses low frequencies and enhances high frequencies).

     INTENTIONALLY REMAINING APPROXIMATE: eye -> frequency AXIS. 576 examples of MilkDrop
     It comes at its source rate, ours at AudioContext rate (48 kHz);
     The same eye number does not correspond to the exact same frequency on both sides. will die
     and the shape of the curve is correct, the frequency response of the axis is approximately.

     Pure arithmetic: It doesn't require GL or voice nodes, it's tested in Node. */
  const SPEC_IN = 576;   // NUM_AUDIO_BUFFER_SAMPLES
  const SPEC_N = 1024;   // NUM_FREQUENCIES * 2: FFT point count.
  const SPEC_OUT = 512;  // NUM_FREQUENCIES: output bins.

  /* FFT's fixed tables. Spectral waves and bands are THE SAME in MilkDrop
     using the setup, `FFT(576, 512, equalize = true, envelopePower = 1)`:
       - bands (plugin.h): `mdfft{NUM_AUDIO_BUFFER_SAMPLES, NUM_FFT_SAMPLES, true, 1.0f}`
       - spectrum waves (pluginshell.h): `m_fftobj{NUM_AUDIO_BUFFER_SAMPLES, NUM_FREQUENCIES}`,
         i.e. defaults — and the default is `1.0f` in the declaration in fft.h:60.
     The comment in the same thread says "default -1.0" (no window); compiler
     The notification he uses is not a comment. Both have Hann windows and
     There is an equalizer. */
  function fftTables() {
    // Hann window (envelopePower = 1)
    const env = new Float32Array(SPEC_IN);
    for (let i = 0; i < SPEC_IN; i++) {
      env[i] = 0.5 + 0.5 * Math.sin(i * (2 * Math.PI / SPEC_IN) - Math.PI / 2);
    }
    // Esitleyici — dusuk gozde 0, en ust gozde ~0,125
    const eq = new Float32Array(SPEC_OUT);
    for (let i = 0; i < SPEC_OUT; i++) {
      eq[i] = -0.02 * Math.log((SPEC_OUT - i) / SPEC_OUT);
    }
    // Bit ters cevirme dizini
    const rev = new Uint16Array(SPEC_N);
    const bits = Math.log2(SPEC_N);
    for (let i = 0; i < SPEC_N; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b);
      rev[i] = r;
    }
    return { env, eq, rev };
  }

  /* 512 eyes at MilkDrop scale from 576 sample input: window, from 576
     post zero 1024 point FFT (NO 1/N), magnitude, equalizer. two
     The difference of the path is not here but IN THE INPUT: smoothed to spectral waves,
     Raw sample enters the tapes. */
  function transform(src, t, re, im, out) {
    const rev = t.rev, env = t.env, eq = t.eq;
    im.fill(0);
    for (let i = 0; i < SPEC_N; i++) {
      const k = rev[i];
      re[i] = k < SPEC_IN ? src[k] * env[k] : 0;
    }
    // Yerinde radix-2 kelebek dongusu
    for (let size = 2; size <= SPEC_N; size <<= 1) {
      const half = size >> 1;
      const ang = -2 * Math.PI / size;
      const wpr = Math.cos(ang), wpi = Math.sin(ang);
      let wr = 1, wi = 0;
      for (let m = 0; m < half; m++) {
        for (let i = m; i < SPEC_N; i += size) {
          const j = i + half;
          const tr = re[j] * wr - im[j] * wi;
          const ti = re[j] * wi + im[j] * wr;
          re[j] = re[i] - tr; im[j] = im[i] - ti;
          re[i] += tr; im[i] += ti;
        }
        const nwr = wr * wpr - wi * wpi;
        wi = wr * wpi + wi * wpr;
        wr = nwr;
      }
    }
    for (let i = 0; i < SPEC_OUT; i++) {
      out[i] = eq[i] * Math.sqrt(re[i] * re[i] + im[i] * im[i]);
    }
    return out;
  }

  class MilkdropSpectrum {
    constructor() {
      this.out = new Float32Array(SPEC_OUT);
      this._re = new Float32Array(SPEC_N);
      this._im = new Float32Array(SPEC_N);
      this._w = new Float32Array(SPEC_IN);
      this._t = fftTables();
      this._env = this._t.env;
      this._eq = this._t.eq;
      this._rev = this._t.rev;
    }

    /* timeBytes: 128-centered unsigned byte array, chronological (most recent
       sample probe). Return: 512-cup size array on the MilkDrop scale.

       576 NEWEST SAMPLES. MilkDrop's `fWaveform` currently last 576 samples;
       here is from the PRESS of the 2048 buffer, i.e. the oldest 576 samples
       was read — ~30 ms (1472 samples at 48 kHz) behind the audio. from 576
       A short buffer, read by rewinding as before. */
    update(timeBytes) {
      const out = this.out;
      const n = timeBytes ? timeBytes.length : 0;
      if (n < 8) { out.fill(0); return out; }
      const w = this._w;
      const off = n > SPEC_IN ? n - SPEC_IN : 0;
      /* Binary softening. `prev` in the first step EXAMPLE ITSELF: In MilkDrop
         `old_i` starts at zero, so the first sample is centered with itself
         and it passes unchanged. */
      let prev = (timeBytes[off] | 0) - 128;
      for (let i = 0; i < SPEC_IN; i++) {
        const cur = (timeBytes[(off + i) % n] | 0) - 128;
        w[i] = 0.5 * (cur + prev);
        prev = cur;
      }
      return transform(w, this._t, this._re, this._im, out);
    }
  }

  /* MILKDROP'S WAVE SAMPLES — two channels, newest audio, aligned.

     REASON: default wave and custom waves are from the BEGINNING of the 2048 buffer,
     that is, he was reading from the earliest samples — ~30 ms behind the sound; tapes and
     the spectral waves were already reading the latest. Same thing as right channel
     128 sample shifts of the channel were drawn. And MilkDrop's wave
     It had no alignment to hold it in place on the screen: each frame
     The wave was vibrating horizontally because the place where it started fell randomly.

     Wave data of a frame in MilkDrop (pluginshell.cpp:834-835
     AnalyzeNewSound + AlignWaves, plugin.cpp:6875 DoCustomSoundAnalysis):
       1. Latest 576 samples per channel, in ±128 units (`fWaveform`).
       2. Spectrum (`fSpectrum`) FROM THESE raw samples, BEFORE alignment. spectrum
          The waves therefore see data that is not aligned; this place is lonely
          gives the waveform.
       3. ALIGNMENT (pluginshell.cpp:1526-1667). Only 480 of 576 samples
          valid for drawing (NUM_WAVEFORM_SAMPLES), 96 samples in between
          shift margin. The new window displays the 480 frame drawn from the previous frame.
          is compared with the example and shifts between 0-95
          The one with the smallest weighted absolute difference is selected. a periodic
          The sound thus remains in the same place on the screen from frame to frame.
       4. If the shift is greater than 0, the first 480 samples are moved forward that much and
          RESETTING between 480-576; comment of the source: "the samples are no longer
          "Let it be seen that it is fake." If it is 0, the array remains as it is.
       5. Default wave and custom waves are reading aligned sequence.

     Search coarse-fine: window and previous frame are halved six times
     (576, 288, ... 18 examples; offset 96, 48, ... 3), on the coarsest floor
     All three scrolls are tried, with each thin layer the one above
     ±1-2 perimeter of the result. In comparison, there is a figure with 1 in the middle and 0 on the edges.
     There is weight: matching the window center is much more important than the edges
     is counted.

     Storing window UNALIGNED and found scroll as previous frame
     and the comparison reads from both — the result is the same, so is the source.

     Arithmetic in 32-bit floating point (`Math.fround`), `float` in the source
     like: the choice looks at the smallest error and in cases close to equality
     The 64-bit total could have chosen another shift.

     INTENTIONALLY HAPPENING — reading OUTSIDE the sequence. Custom wave `samples`
     If greater than 480, MilkDrop reads from the front of the array (from -16 for N = 512
     starts); 33.1% of the corpus has at least one such wave. This is in C
     undefined behavior and what is read are neighbors of memory. Here that neighborhood
     The SOUND part is exactly the same: the two channels are back to back in memory, so
     -16 of the right channel is 560 of the left channel, 576 of the left channel is 0 of the right.
     Its outside 0: the shell's own band averages in front of the left channel
     stands (values with a long-term average of 1 represent the sound in ±128 units).
     near zero), the reservoir of the spectrum behind the right channel. edge
     Repeating the example would keep 16 dots flat at an actual sound value;
     At MilkDrop, it's close to the zero line. */
  const WAVE_BUF = 576;   // NUM_AUDIO_BUFFER_SAMPLES
  const WAVE_VALID = 480; // NUM_WAVEFORM_SAMPLES
  /* Floor of coarse-fine search: floor(log2(576 - 480)) = 6. Source
     It doesn't do alignment below 4 at all; With these two constants it is always 6. */
  const ALIGN_LEVELS = 6;

  /* Length of floors and shift allowance, comparison weights. At the source
     weights are calculated and stored once in the first frame; number of floors is fixed
     It's the same thing as calculating once while the module is loading. */
  const ALIGN = (function () {
    const f = Math.fround;
    const K = f(0.8);
    const size = [WAVE_BUF], slack = [WAVE_BUF - WAVE_VALID];
    for (let o = 1; o < ALIGN_LEVELS; o++) {
      size.push(size[o - 1] >> 1);
      slack.push(slack[o - 1] >> 1);
    }
    const weight = [], first = [], last = [];
    for (let o = 0; o < ALIGN_LEVELS; o++) {
      const cs = size[o] - slack[o];
      const w = new Float32Array(cs);
      const half = (cs / 2) | 0; // Integer division in C: 7 for 15
      for (let n = 0; n < cs; n++) {
        // Triangle with 1 in the middle and 0 on the edges...
        let v = f((n < half ? n * 2 : (cs - 1 - n) * 2) / cs);
        // ...the weight of the middle is sharpened and clipped to [0, 1]
        v = f(f(f(v - K) * 5) + K);
        w[n] = v > 1 ? 1 : v < 0 ? 0 : v;
      }
      let p = 0;
      while (p < cs && w[p] === 0) p++;
      first.push(p);
      p = cs - 1;
      while (p >= 0 && w[p] === 0) p--;
      last.push(p);
      weight.push(w);
    }
    return { size, slack, weight, first, last };
  })();

  class MilkdropWaves {
    constructor() {
      /* Two channels back to back in ONE array: [left 576][right 576]. of MilkDrop
         `fWaveform[2][576]` in memory like this and reads outside the array
         special waves see this exact neighborhood (`at`). */
      this.data = new Float32Array(2 * WAVE_BUF);
      this.left = this.data.subarray(0, WAVE_BUF);
      this.right = this.data.subarray(WAVE_BUF);
      // Panning in last frame, per channel
      this.offset = [0, 0];
      this._old = [new Float32Array(WAVE_BUF), new Float32Array(WAVE_BUF)];
      this._prev = [0, 0];
      this._newPyr = ALIGN.size.map((n) => new Float32Array(n));
      this._oldPyr = ALIGN.size.map((n) => new Float32Array(n));
    }

    /* left/right: unsigned byte arrays centered at 128, chronological (most
       new sample probe). For a single channel, the same sequence is given to both of them —
       MilkDrop also copies the left to the right channel in mono source. shorter than 576
       missing older instances of a series are considered silence. */
    update(leftBytes, rightBytes) {
      readNewest(this.left, leftBytes);
      readNewest(this.right, rightBytes || leftBytes);
      const chans = [this.left, this.right];
      const found = [0, 0];
      for (let ch = 0; ch < 2; ch++) found[ch] = this._search(chans[ch], ch);
      // UNALIGNED window and scrolling for next frame
      for (let ch = 0; ch < 2; ch++) {
        this._old[ch].set(chans[ch]);
        this._prev[ch] = found[ch];
        this.offset[ch] = found[ch];
      }
      for (let ch = 0; ch < 2; ch++) {
        const k = found[ch];
        if (k > 0) {
          chans[ch].copyWithin(0, k, k + WAVE_VALID);
          chans[ch].fill(0, WAVE_VALID);
        }
      }
      return this;
    }

    /* Channel i. example, with neighborhood in memory: right channel in front of left
       end of the channel, back of the left channel, beginning of the right channel; out of two channels
       0. The justification is above class. */
    at(ch, i) {
      const g = ch * WAVE_BUF + i;
      return g >= 0 && g < 2 * WAVE_BUF ? this.data[g] : 0;
    }

    /* Sequences of default wave (milkdropfs.cpp:908-918): scale
       `wave_scale / 128`, first example is scaled only, subsequent ones are only
       FILTERED version of the previous one with a polar and one-way filter
       gets involved. All 576 samples — including the reset queue, the filter
       It fades in slowly. `scale` and `smoothing` caller
       is being inspected. */
    scaled(scale, smoothing, outL, outR) {
      const k0 = scale / 128;
      const k1 = k0 * (1 - smoothing);
      const L = this.left, R = this.right;
      outL[0] = L[0] * k0;
      outR[0] = R[0] * k0;
      for (let i = 1; i < WAVE_BUF; i++) {
        outL[i] = L[i] * k1 + outL[i - 1] * smoothing;
        outR[i] = R[i] * k1 + outR[i - 1] * smoothing;
      }
      return true;
    }

    /* Raw samples of the custom wave, in ±128 units, without smoothing and
       BEFORE scale (milkdropfs.cpp:2395-2436). N samples in a row,
       From the middle of the valid section of 480; two channels reverse up to `sep/2`
       boat in the direction. Divisions are truncated towards zero as in C: N = 511
       for (480 - 511) / 2 = -15, not -16. */
    custom(N, sep, outA, outB) {
      const mid = Math.trunc((WAVE_VALID - N) / 2);
      const half = Math.trunc((sep | 0) / 2);
      const j0 = mid - half, j1 = mid + half;
      for (let i = 0; i < N; i++) {
        outA[i] = this.at(0, i + j0);
        outB[i] = this.at(1, i + j1);
      }
    }

    /* Panning of a channel. `cur` new window (576), comparison
       with 480 instances of the previous frame drawn. */
    _search(cur, ch) {
      const f = Math.fround;
      const NP = this._newPyr, OP = this._oldPyr;
      const { size, slack, weight, first, last } = ALIGN;
      NP[0].set(cur);
      /* The source copies only 480 samples from the previous window and 480-576
         remains uninitialized. Non-zero range of weights
         (154-325 on the first floor) does not extend there on any floor — testing this
         confirms — so it doesn't matter what is written. */
      OP[0].fill(0);
      OP[0].set(this._old[ch].subarray(this._prev[ch], this._prev[ch] + WAVE_VALID));
      for (let o = 1; o < ALIGN_LEVELS; o++) {
        const a = NP[o - 1], b = OP[o - 1], na = NP[o], nb = OP[o];
        for (let n = 0; n < size[o]; n++) {
          na[n] = 0.5 * f(a[n * 2] + a[n * 2 + 1]);
          nb[n] = 0.5 * f(b[n * 2] + b[n * 2 + 1]);
        }
      }
      let n1 = 0, n2 = slack[ALIGN_LEVELS - 1], best = 0;
      for (let o = ALIGN_LEVELS - 1; o >= 0; o--) {
        const a = NP[o], b = OP[o], w = weight[o];
        const i0 = first[o], i1 = last[o];
        let bestErr = 0;
        best = -1;
        for (let n = n1; n < n2; n++) {
          let err = 0;
          for (let i = i0; i <= i1; i++) {
            const x = f(f(a[i + n] - b[i]) * w[i]);
            err = f(err + (x > 0 ? x : -x));
          }
          // Strict `<`: first (smallest) shift in equality remains
          if (best === -1 || err < bestErr) { best = n; bestErr = err; }
        }
        if (o > 0) {
          // Twice the shift found in a thin layer, ±1-2 perimeter
          n1 = best * 2 - 1;
          n2 = best * 2 + 3;
          if (n1 < 0) n1 = 0;
          if (n2 > slack[o - 1]) n2 = slack[o - 1];
        }
      }
      return best;
    }
  }

  // The most recent 576 instances of the byte array, in units of ±128
  function readNewest(out, bytes) {
    const n = bytes ? bytes.length : 0;
    const off = n - WAVE_BUF;
    for (let i = 0; i < WAVE_BUF; i++) {
      const k = off + i;
      out[i] = k >= 0 ? (bytes[k] | 0) - 128 : 0;
    }
  }

  /* MILKDROP'S OWN BANDS — `bass`, `mid`, `treb` and `_att`.

     WHY: MilkDrop generates and presets these six values from its own chain
     It is written according to the BEHAVIOR of that chain. The engine is the visualizer's
     bands (20-160 / 160-2000 / 2000-9000 Hz; sensitivity, bass emphasis,
     Cropping in 1, softening in two) was converting it to ratio with `MilkdropAudio`.
     The same synthetic track was passed through two chains and measured (default sound
     settings, visualizer sensitivity 0.9): 50 ms after kick
     `bass` WAS LOWER than between beats (0.93 times; MilkDrop 2.45),
     `_att`s were not increasing at all on hit (0.84-1.02 times; MilkDrop 1.9-5.9)
     and a preset that said `above(bass, 2)` was not firing at all (the number of frames
     0.0%; MilkDrop 6.7%).

     Chain (plugin.cpp DoCustomSoundAnalysis, milkdropfs.cpp:465-470):
       1. Latest 576 samples, in ±128 units, WITHOUT SMOOTHING (`fWaveform[0]`
          — as opposed to spectral waves).
       2. Hann window, 1024 point FFT, equalizer: `transform`.
       3. Three bands, LOWER HALF of the spectrum: [0, 85] of 512 eyes,
          [85, 170), [170, 256) ranges, eyes COLLECTED. at 48 kHz
          ~0-4, ~4-8, ~8-12 kHz. The equalizing low eyes almost
          zeroing out — a ~94 Hz component is ~22 times lighter than a ~2 kHz
          — so `bass' refers to the kick of the bass drum rather than its body.
          reading its timbre. Same with MilkDrop.
       4. `avg` (-> `_att`): average with a coefficient of 0.2 on the rise and 0.5 on the downtrend,
          Written for 30fps (up at ~21ms, down at ~48ms).
       5. `long_avg`: 0.992 (~4.15 sec), 0.9 in first 50 frames.
       6. `bass = imm / long_avg`, `bass_att = avg / long_avg`;
          |long_avg| 1 if < 0.001.
     Coefficients framed by MilkDrop's `AdjustRateToFPS(r, 30, fps)` transform
     adapting to speed: `r ^ (30 * dt)`.

     THOSE WHO ARE INTENTIONALLY DIFFERENT:
       - Channel: MilkDrop reads the left channel; when the tapes read here
         The data is the average of two channels.
       - Sample rate: 576 samples 13 ms at 44.1 kHz on MilkDrop, we have
         12 ms at 48 kHz; band limits ~9% up in frequency.
       - Alignment: AFTER aligning the MilkDrop waveform for drawing
         resolving (up to 95 sample shifts, remaining tail zero); this,
         It remains at the end of the window that already drops to zero.
       - Seeding: MilkDrop averages from zero and starts at startup
         Rates suddenly jump 10-20 times. Here the averages are FIRST VOWEL
         The frame starts with the value of that frame and a fast phase of 50 frames is completed.
         is counted from there — if the layer is installed without sound, the music
         when it starts. It does not count as a fixed buffer sound.
       - Ceiling: `BAND_MAX`, below. Not available on MilkDrop. */
  const BAND_EDGES = [0, 85, 170, 256]; // NUM_FFT_SAMPLES * i / 6, integer division
  const RATE_ATT_UP = 0.2;
  const RATE_ATT_DOWN = 0.5;
  const RATE_LONG_FAST = 0.9;
  const RATE_LONG = 0.992;
  const FAST_FRAMES = 50;
  const BAND_GUARD = 0.001;
  /* CEILING. It's not on MilkDrop, and it comes from silence, not music, as it should:
     in silence `long_avg` decreases to zero with a time constant of ~4 seconds and the sound
     when it returns, the ratio is the current volume divided by an average close to zero.
     MilkDrop's chain at 60fps, with a single synthetic drum track
     It was measured by running one-to-one:
       - the highest value of the piece is 11.2 (on the treb, snare hit);
       - 18.6 on the drop after the 8-second breakdown;
       - 55 when returning from 10 seconds of silence, 234 when returning from 30 seconds;
       - 250 when the music starts if the layer is installed while silent (here
         values of the part itself, thanks to seeding, up to 11.0).
     The ceiling is ~1.6 times the highest value reached by the music: to the music
     does not touch, only cuts the first frames of the return from silence -
     12 frames (0.2 sec) after 30 sec of silence, 2 after 10 sec.
     "Hot" period of ~6 s after the spin (when rates are above normal
     remaining) is the same in MilkDrop and is left as is. */
  const BAND_MAX = 30;

  class MilkdropBands {
    constructor() {
      this._t = fftTables();
      this._re = new Float32Array(SPEC_N);
      this._im = new Float32Array(SPEC_N);
      this._x = new Float32Array(SPEC_IN);
      this._spec = new Float32Array(SPEC_OUT);
      this.imm = [0, 0, 0];
      this.avg = [0, 0, 0];
      this.long = [0, 0, 0];
      this.frames = 0;
      this.seeded = false;
    }

    /* input ONE OF TWO FORMS:
         • ALIGNED channel (Float32Array, 576 samples, in ±128 units) —
           MilkDrop does its own parsing via `fWaveform[0]`, i.e.
           It does it from the LEFT channel after alignment (plugin.cpp:6875-6884)
           and the engine gives it here;
         • 128 centered unsigned byte array, chronological (most recent sample
           probe) — for caller without aligner; 576 newest examples
           It is read.
       dt seconds. The returned object has the same shape as `MilkdropAudio`. */
    update(dt, input) {
      const imm = this.imm, avg = this.avg, long = this.long;
      this._analyze(input);
      if (!this.seeded) {
        if (imm[0] + imm[1] + imm[2] <= BAND_GUARD) return neutral();
        for (let b = 0; b < 3; b++) { avg[b] = imm[b]; long[b] = imm[b]; }
        this.seeded = true;
        this.frames = 0;
      } else {
        const k = 30 * (dt > 0 ? dt : 0);
        const rl = Math.pow(this.frames < FAST_FRAMES ? RATE_LONG_FAST : RATE_LONG, k);
        for (let b = 0; b < 3; b++) {
          const ra = Math.pow(imm[b] > avg[b] ? RATE_ATT_UP : RATE_ATT_DOWN, k);
          avg[b] = avg[b] * ra + imm[b] * (1 - ra);
          long[b] = long[b] * rl + imm[b] * (1 - rl);
        }
      }
      this.frames++;
      return {
        bass: rel(imm[0], long[0]), mid: rel(imm[1], long[1]), treb: rel(imm[2], long[2]),
        bass_att: rel(avg[0], long[0]), mid_att: rel(avg[1], long[1]), treb_att: rel(avg[2], long[2]),
      };
    }

    /* The current sum of the three bands (`imm`). If the buffer is missing, short or fixed
       zero. Fixed buffer not audio: AudioEngine until first frame arrives
       Full of ZEROES (not 128), in units of ±128 this is a line of -128
       current and windowed direct current leaks into the lower chambers and creates a false
       The "first sound" was the seeds.

       Entire window read in aligned channel: scroll from zero
       if greater, MilkDrop resets the last 96 instances (pluginshell.cpp:1657-1663)
       and enters its FFT with those zeros. That's why the constancy check
       It only looks at the current region (first 480 samples). */
    _analyze(input) {
      const imm = this.imm;
      imm[0] = imm[1] = imm[2] = 0;
      const x = this._x;
      if (input instanceof Float32Array) {
        if (input.length < SPEC_IN) return;
        let lo = input[0], hi = input[0];
        for (let i = 1; i < WAVE_VALID; i++) {
          const v = input[i];
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
        if (hi === lo) return;
        for (let i = 0; i < SPEC_IN; i++) x[i] = input[i];
      } else {
        const n = input ? input.length : 0;
        if (n < SPEC_IN) return;
        const off = n - SPEC_IN;
        let lo = 255, hi = 0;
        for (let i = 0; i < SPEC_IN; i++) {
          const v = input[off + i] | 0;
          if (v < lo) lo = v;
          if (v > hi) hi = v;
          x[i] = v - 128;
        }
        if (hi === lo) return;
      }
      const s = transform(x, this._t, this._re, this._im, this._spec);
      for (let b = 0; b < 3; b++) {
        let sum = 0;
        for (let j = BAND_EDGES[b]; j < BAND_EDGES[b + 1]; j++) sum += s[j];
        imm[b] = sum;
      }
    }
  }

  function neutral() {
    return { bass: 1, mid: 1, treb: 1, bass_att: 1, mid_att: 1, treb_att: 1 };
  }

  function rel(v, l) {
    if (!(Math.abs(l) >= BAND_GUARD)) return 1;
    const r = v / l;
    if (!isFinite(r)) return 1;
    return r < 0 ? 0 : r > BAND_MAX ? BAND_MAX : r;
  }

  const api = {
    MilkdropAudio, approach, TAU_LONG, TAU_ATT, FLOOR, MAX,
    MilkdropSpectrum, SPEC_IN, SPEC_N, SPEC_OUT,
    MilkdropWaves, WAVE_BUF, WAVE_VALID, ALIGN_LEVELS, WAVE_ALIGN: ALIGN,
    MilkdropBands, BAND_EDGES, BAND_MAX, BAND_GUARD, FAST_FRAMES,
    RATE_ATT_UP, RATE_ATT_DOWN, RATE_LONG_FAST, RATE_LONG,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.SVMilkdropAudio = api;
})();
