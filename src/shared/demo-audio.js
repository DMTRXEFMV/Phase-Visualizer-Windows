/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* SAMPLE AUDIO — synthetic music given to visuals in the absence of real audio.
 *
 * It uses two places and they need to see the SAME signal:
 * • Panel preview (src/admin/preview.js): with capture turned off or
 * The preview remains live with this when there is no sound coming to the panel.
 * • MilkDrop render measurement (scripts/milkdrop-render-rate.js): 900 presets
 * metering gives this sound to each frame.
 * The MilkDrop response seen in the preview is thus from the same waveform as the measured
 * coming; If the recipe changes, both change together.
 *
 * WHY WIDEBAND: MilkDrop's ready-made spectrum of bands and spectrum waves
 * not reading time data and calculating its own FFT — latest 576
 * example; Bass 0-4, mid 4-8, treb 8-12 kHz at 48 kHz. Old demo of the panel
 * Three sinusoids (~70, ~164, and ~398 Hz) of 3, 7, and 17 cycles on 2048 samples: medium
 * and only 8-bit quantization noise fell on the treble bands.
 *
 * RECIPE: 120 BPM; kick (sine falling from 110 Hz to 45 Hz), odd number
 * snare drum (differenced noise) on beats, eighth hi-hat (differenced noise)
 * noise taken three times), four-note bass line and three-voiced pad. example
 * index dependent and deterministic: the same index gives the same value in every run.
 *
 * STEREO (#566): left = center + side, right = center - side. middle mono signal
 * itself, that is, every path that reads mono sees the same numbers. Side: snare drum bit
 * to the left, hi-hat to the right, phase difference between channels on one sound of the pad; kick and bass
 * in the middle — the usual placement of a mix.
 *
 * MINUS INDEXES ARE ALSO DEFINED: the panel wants the first frame at t = 0 and the window
 * examples fall into negative time. Phases with Math.floor and bitmask
 * calculating; `%` gives a negative number of negative remainders, it excludes the outside of the note sequence.
 * was reading and producing NaN. Values at zero and above indices
 * it is identical, byte by byte, to the old embedded recipe it uses. */
(function () {
  const SR = 48000;
  const BEAT = 0.5; // seconds, 120 BPM
  const NOTES = [55, 55, 73.4, 82.4];

  /* Noise due to sample index, -1..1. The difference between neighboring samples is high
     It gives off noise. */
  function noise(j) {
    let h = Math.imul(j ^ 0x5bd1e995, 0x27d4eb2d);
    h = Math.imul(h ^ (h >>> 15), 0x165667b1);
    h ^= h >>> 13;
    return (h >>> 0) / 2147483648 - 1;
  }

  // The fraction part is also 0..1 in negative numbers
  function frac(x) {
    return x - Math.floor(x);
  }

  // j of the middle (mono) channel. example, about -0.75..0.75
  function sampleAt(j) {
    const tt = j / SR;
    const b = Math.floor(tt / BEAT), tb = tt - b * BEAT;
    let s = 0;
    if (tb < 0.4) {
      // kick: sine falling from 110 Hz to 45 Hz
      s += 0.9 * Math.exp(-tb / 0.16) *
        Math.sin(2 * Math.PI * (45 * tb + 2.275 * (1 - Math.exp(-tb / 0.035))));
    }
    if ((b & 1) === 1 && tb < 0.25) {
      // snare drum: noise divided once
      s += 0.175 * (noise(j) - noise(j - 1)) * Math.exp(-tb / 0.06);
    }
    const th = tt - Math.floor(tt / (BEAT / 2)) * (BEAT / 2);
    if (th < 0.08) {
      // hi-hat: noise differenced three times
      s += 0.0225 * (noise(j) - 3 * noise(j - 1) + 3 * noise(j - 2) - noise(j - 3)) *
        Math.exp(-th / 0.02);
    }
    const note = NOTES[Math.floor(tt / (BEAT * 2)) & 3];
    if (frac(tt / (BEAT / 2)) < 0.7) s += 0.25 * Math.sin(2 * Math.PI * note * tt);
    s += 0.05 * (Math.sin(2 * Math.PI * 220 * tt) + Math.sin(2 * Math.PI * 277.2 * tt) +
      Math.sin(2 * Math.PI * 329.6 * tt));
    return s * 0.5;
  }

  // j of the side channel. example: left = middle + side, right = middle - side
  function sideAt(j) {
    const tt = j / SR;
    const b = Math.floor(tt / BEAT), tb = tt - b * BEAT;
    let s = 0;
    if ((b & 1) === 1 && tb < 0.25) {
      s += 0.3 * 0.175 * (noise(j) - noise(j - 1)) * Math.exp(-tb / 0.06);
    }
    const th = tt - Math.floor(tt / (BEAT / 2)) * (BEAT / 2);
    if (th < 0.08) {
      s -= 0.6 * 0.0225 * (noise(j) - 3 * noise(j - 1) + 3 * noise(j - 2) - noise(j - 3)) *
        Math.exp(-th / 0.02);
    }
    s += 0.03 * Math.sin(2 * Math.PI * 277.2 * tt + 1.1);
    return s * 0.5;
  }

  // -128 centered bytes from 1..1 sample
  function toByte(s) {
    s = s < -1 ? -1 : s > 1 ? 1 : s;
    return (128 + s * 127) | 0;
  }

  /* `time` sequence — also the left and right channels if given — with the index `end`
     Fills the window with the example. Chronologically, the most recent example is at the end:
     format given by the capture assistant. Arrays must be the same length. */
  function fill(end, time, left, right) {
    const n = time.length;
    for (let k = 0; k < n; k++) {
      const j = end - (n - 1) + k;
      const s = sampleAt(j);
      time[k] = toByte(s);
      if (left || right) {
        const d = sideAt(j);
        if (left) left[k] = toByte(s + d);
        if (right) right[k] = toByte(s - d);
      }
    }
  }

  const api = { SR, BEAT, NOTES, noise, sampleAt, sideAt, toByte, fill };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.SVDemoAudio = api;
})();
