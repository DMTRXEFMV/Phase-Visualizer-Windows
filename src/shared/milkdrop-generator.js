/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* MILKDROP PRESET MANUFACTURER (#579).

   Writes a unique .milk preset from four axes and a seed: energy (sound
   strength of response), warmth (color family), intensity (number of elements and detail)
   and movement (speed). MilkDrop of Scene Generator (admin/scenegen.js)
   equivalent: offline, unaccounted for; the same axes and the same seed always
   gives the same preset.

   BLOCKS WERE WRITTEN IN THIS FILE. Motion, wave, shape and shader patterns
   It was not taken from any preset package. The test is based on the equation lines produced.
   He also measured that it was not mentioned verbatim in the corpus (#579).

   CODE. Axes and seed are carried in a single code: `72-15-40-88-k3x9ab`
   (energy, temperature, density, motion, seed). Same preset by writing code
   can be brought back. The ID also comes from the code (`md_gen1_<code>`), i.e.
   When the same preset is saved twice, a second copy is not created.

   VERSION. If one of the patterns changes, the same code gives another preset. he/she
   so there is version in id and a change like this should increase VERSION:
   Presets saved with the old version keep their own resources,
   The output of the version is not overwritten by them. These are the golden summaries of the tests
   captures the change.

   MOVING THE AXIS LEAVES THE PRESET IN PLACE. Each component (track, movement,
   each wave and shape, shader, view) draws from its own random stream and
   The number of draws does not depend on the axes. When intensity adds a wave
   draws of the palette and movement do not slip; the slider is mostly the same
   It gives a more energetic or warmer version of the preset.

   PLATFORM. Each number written consists of only four operations, min/max and
   undergoes rounding (xorshift, linear interpolation, HSL). sin, pow, exp
   Functions such as can be decoupled in the final step between platforms and
   can rotate the rounding limit; golden summaries on Windows and Ubuntu
   should come out the same. Angles and oscillations are determined in the preset itself, at runtime.
   is being calculated.

   SECURITY. No flash: invert, solarize, brighten and darken
   their flags are always covered; no sound-dependent expression step function (above,
   below, if) does not use. Color and transparency expressions [0,1] for each entry
   MilkDrop sets a color value exceeding 1.
   IT DOESN'T CLAMP, IT WRAPS (milkdrop.js `colorNorm`). An expression that reads 1.02
   It jumps to black and flashes frame by frame as the audio ripples. borders
   Therefore, it is calculated from the numbers written at the time of production. */
(function () {
  const VERSION = 1;
  const AXES = ['energy', 'warmth', 'density', 'motion'];
  // Seed up to six digits (36^6): keep the code short
  const SEED_LIMIT = 2176782336;
  /* Ceiling of sound-dependent q1..q3. `bass_att` is 0 in silence, average in music
     Around 1, it can go over 3 on a hard hit; cuts at 2.5 with preset `min`
     and color boundaries are calculated according to this ceiling. */
  const AUDIO_CAP = 2.5;

  // --------------------------------------------------------------------
  // Seeded random generator
  // --------------------------------------------------------------------
  function hashString(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function rng(seed) {
    let x = (seed >>> 0) || 1;
    const next = () => {
      x ^= x << 13; x >>>= 0;
      x ^= x >>> 17;
      x ^= x << 5; x >>>= 0;
      return x / 4294967296;
    };
    // The first outputs are very close to the seed; Throwing a few in mixes the flow.
    next(); next(); next();
    return next;
  }

  // The component's own flow: from name and seed
  function stream(seed, name) {
    const h = hashString('mdgen' + VERSION + ':' + name);
    return rng(Math.imul((h ^ seed) >>> 0, 2654435761) >>> 0);
  }

  function tools(r) {
    return {
      r,
      range: (a, b) => a + (b - a) * r(),
      chance: (p) => r() < p,
      int: (a, b) => a + Math.floor(r() * (b - a + 1)),
      pick: (list) => list[Math.floor(r() * list.length)],
      /* Weighted selection: [value, weight] pairs, single draw. zero or
         And minus weight closes that option. */
      pickW: (pairs) => {
        let total = 0;
        for (const p of pairs) total += p[1] > 0 ? p[1] : 0;
        let x = r() * total;
        let last = pairs[0][0];
        for (const p of pairs) {
          if (!(p[1] > 0)) continue;
          last = p[0];
          x -= p[1];
          if (x < 0) return p[0];
        }
        return last;
      },
    };
  }

  // --------------------------------------------------------------------
  // Numbers and expressions
  // --------------------------------------------------------------------
  const P10 = [1, 10, 100, 1000, 10000];
  const rnd = (v, d) => Math.round(v * P10[d]) / P10[d];
  const down = (v, d) => Math.floor(v * P10[d]) / P10[d];
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const lerp = (a, b, t) => a + (b - a) * t;

  /* Number text ONLY from toFixed: locale comma and exponential notation
     It doesn't work. Correcting "-0.000"; MilkDrop reads but stands out. */
  function num(v, d) {
    const s = (Number.isFinite(v) ? v : 0).toFixed(d == null ? 3 : d);
    return /^-0(\.0*)?$/.test(s) ? s.slice(1) : s;
  }

  // `time*0.300` or `-time*0.300`: "time*-0.3" is not written
  function tm(v, d) {
    const r = rnd(v, d == null ? 3 : d);
    return (r < 0 ? '-' : '') + 'time*' + num(Math.abs(r), d);
  }

  /* Expression of the form "a + b*x - c*y". The sign precedes the term ("+ -"
     not written), the term rounded to zero decreases. */
  function sum(base, terms, d) {
    const dd = d == null ? 3 : d;
    let s = base == null ? '' : num(rnd(base, dd), dd);
    for (const [c, e] of terms) {
      const v = rnd(c, dd);
      if (v === 0) continue;
      const t = num(Math.abs(v), dd) + '*' + e;
      if (!s) s = (v < 0 ? '-' : '') + t;
      else s += (v < 0 ? ' - ' : ' + ') + t;
    }
    return s || '0';
  }

  /* Add per node: `zoom = zoom + 0.0123*rad;`. Coefficient to zero
     If it is rolled, the line writes itself, it is still valid. */
  function grow(name, c, e, d) {
    const dd = d == null ? 3 : d;
    const v = rnd(c, dd);
    if (v === 0) return name + ' = ' + name + ';';
    return name + ' = ' + name + (v < 0 ? ' - ' : ' + ') + num(Math.abs(v), dd) + '*' + e + ';';
  }

  // Time term to angle: `x + time*0.3` or `x - time*0.3`
  function plusTime(expr, v, d) {
    const r = rnd(v, d == null ? 3 : d);
    return expr + (r < 0 ? ' - ' : ' + ') + 'time*' + num(Math.abs(r), d);
  }

  /* Expression that alternates between two values: `b` at sin +1, `a` at -1.
     It is calculated from the written mid and amplitude, so even after rounding
     It does not go beyond [0,1]. */
  function sway(a, b, arg) {
    const mid = rnd(clamp((a + b) / 2, 0, 1), 3);
    let amp = rnd((b - a) / 2, 3);
    const room = Math.min(mid, 1 - mid);
    if (Math.abs(amp) > room) amp = amp < 0 ? -room : room;
    if (amp === 0) return num(mid);
    return num(mid) + (amp < 0 ? ' - ' : ' + ') + num(Math.abs(amp)) + '*sin(' + arg + ')';
  }

  /* Value growing with audio: base + gain*q, q up to AUDIO_CAP. earnings
     It is trimmed enough to not exceed the ceiling. */
  function withAudio(base, gain, q, cap) {
    const b = rnd(clamp(base, 0, cap), 3);
    const g = down(Math.max(0, Math.min(gain, (cap - b) / AUDIO_CAP)), 3);
    return g > 0 ? num(b) + ' + ' + num(g) + '*' + q : num(b);
  }

  // HSL -> [r,g,b] 0..1; only four operations and min/max
  function hsl(h, s, l) {
    const hh = ((h % 360) + 360) % 360;
    const a = s * Math.min(l, 1 - l);
    const f = (n) => {
      const k = (n + hh / 30) % 12;
      return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    };
    return [f(0), f(8), f(4)];
  }

  const mix = (c, d, t) => [lerp(c[0], d[0], t), lerp(c[1], d[1], t), lerp(c[2], d[2], t)];

  // --------------------------------------------------------------------
  // Axes, seed and code
  // --------------------------------------------------------------------
  function normAxes(o) {
    const out = {};
    for (const k of AXES) {
      const v = Math.round(Number(o && o[k]));
      out[k] = Number.isFinite(v) ? clamp(v, 0, 100) : 50;
    }
    return out;
  }

  function normSeed(s) {
    const v = Math.floor(Number(s));
    return Number.isFinite(v) && v >= 0 ? v % SEED_LIMIT : 0;
  }

  function encode(axes, seed) {
    const a = normAxes(axes);
    return [a.energy, a.warmth, a.density, a.motion].join('-') + '-' + normSeed(seed).toString(36);
  }

  /* Reads the code. Accepts spaces and uppercase letters, leading zeros are discarded —
     `050` and `50` are the same code, same ID. An axis code that is out of range
     overriding: trimming silently would take you to another preset. */
  function decode(code) {
    const s = String(code == null ? '' : code).replace(/\s+/g, '').toLowerCase();
    const m = /^(\d{1,3})-(\d{1,3})-(\d{1,3})-(\d{1,3})-([0-9a-z]{1,6})$/.exec(s);
    if (!m) return null;
    const v = [m[1], m[2], m[3], m[4]].map(Number);
    if (v.some((x) => x > 100)) return null;
    return {
      axes: { energy: v[0], warmth: v[1], density: v[2], motion: v[3] },
      seed: parseInt(m[5], 36),
    };
  }

  const idOf = (code) => 'md_gen' + VERSION + '_' + code;

  function randomSeed(rand) {
    const r = typeof rand === 'function' ? rand : Math.random;
    return Math.floor(r() * SEED_LIMIT) % SEED_LIMIT;
  }

  // --------------------------------------------------------------------
  // Palet
  // --------------------------------------------------------------------
  /* Temperature selects the main tone: 0 ice blue (195°), 0.5 purple (290°),
     1 orange (385° = 25°). Green and yellow do not become the main tone; divided and
     they come as sidetones in triplet schemes. Energy saturation and schema
     It increases your courage. */
  function makePalette(ax, T) {
    const base = 195 + 190 * ax.warmth + T.range(-12, 12);
    const scheme = T.pickW([
      ['komsu', 1.4 - 0.5 * ax.energy],
      ['bolunmus', 0.5 + 0.6 * ax.energy],
      ['uclu', 0.2 + 0.5 * ax.energy],
    ]);
    const offs = scheme === 'komsu' ? [0, 30, -30] : scheme === 'bolunmus' ? [0, 150, 210] : [0, 120, 240];
    const sat = clamp(0.5 + 0.42 * ax.energy + T.range(-0.08, 0.08), 0.3, 1);
    const cols = [];
    for (let i = 0; i < 3; i++) {
      const jitter = T.range(-10, 10);
      const light = T.range(0.5, 0.64);
      cols.push(hsl(base + offs[i] + (i ? jitter : 0), sat, light));
    }
    const dark = hsl(base + T.range(-20, 20), sat * 0.9, 0.2);
    const pale = hsl(base + offs[1] * 0.5, sat * 0.45, 0.85);
    return { base, scheme, cols, dark, pale };
  }

  // --------------------------------------------------------------------
  // movement patterns
  // --------------------------------------------------------------------
  /* Each pattern `frame` (frame equations: basic zoom/rod/center) and `pixel`
     (INSERTATIONS per network node). Only `pixel` from secondary die
     is taken and halved with `k`: the square equations of the two patterns are the same
     would write the variables and the second would delete the first.

     `sp` speed multiplier (motion axis), `ge` sound gain (energy axis).
     In silence, the zoom does not go below 1: the tunnel does not suddenly flow in reverse. */
  const MOTIONS = {
    tunel(ax, T, sp, ge, k) {
      const z = 1.004 + 0.02 * ax.motion * T.range(0.6, 1);
      const zg = 0.003 + 0.012 * ge * T.range(0.7, 1);
      const r0 = (0.002 + 0.012 * ax.motion) * T.range(0.5, 1) * (T.chance(0.5) ? 1 : -1);
      const f1 = sp * T.range(0.15, 0.4);
      const f2 = sp * T.range(0.1, 0.3);
      const f3 = sp * T.range(0.1, 0.3);
      const c = (0.02 + 0.08 * ax.motion) * T.range(0.5, 1);
      const kp = (0.01 + 0.04 * ax.density) * T.range(0.6, 1) * k;
      return {
        frame: [
          'zoom = ' + sum(Math.max(1, z - zg), [[zg, 'q1']], 4) + ';',
          'rot = ' + sum(null, [[r0, 'sin(' + tm(f1) + ')']], 4) + ';',
          'cx = ' + sum(0.5, [[c, 'sin(' + tm(f2) + ')']]) + ';',
          'cy = ' + sum(0.5, [[c, 'cos(' + tm(f3) + ')']]) + ';',
        ],
        pixel: [grow('zoom', kp, 'rad', 4)],
      };
    },
    girdap(ax, T, sp, ge, k) {
      const s = T.chance(0.5) ? 1 : -1;
      const r0 = s * (0.004 + 0.026 * ax.motion) * T.range(0.6, 1);
      const rg = s * (0.002 + 0.008 * ge) * T.range(0.5, 1);
      const z = 0.998 + 0.012 * T.r();
      const zg = 0.002 + 0.008 * ge * T.range(0.5, 1);
      const kr = s * (0.01 + 0.05 * ax.motion) * T.range(0.5, 1) * k;
      const kz = (0.005 + 0.02 * ax.density) * T.range(0.4, 1) * k;
      return {
        frame: [
          'rot = ' + sum(r0, [[rg, 'q2']], 4) + ';',
          'zoom = ' + sum(Math.max(1, z - zg), [[zg, 'q1']], 4) + ';',
        ],
        pixel: [
          grow('rot', kr, '(1 - rad)', 4),
          grow('zoom', -kz, 'rad', 4),
        ],
      };
    },
    halka(ax, T, sp, ge, k) {
      const z = 1.0 + 0.012 * T.r();
      const zg = 0.002 + 0.01 * ge * T.range(0.5, 1);
      const r = (0.002 + 0.01 * ax.motion) * T.range(0.3, 1) * (T.chance(0.5) ? 1 : -1);
      const f = sp * T.range(0.1, 0.35);
      const a = (0.004 + 0.016 * ge) * T.range(0.6, 1) * k;
      const n = 6 + Math.floor(18 * ax.density * T.range(0.5, 1));
      const v = sp * T.range(0.8, 2.5);
      return {
        frame: [
          'zoom = ' + sum(Math.max(1, z - zg), [[zg, 'q1']], 4) + ';',
          'rot = ' + sum(null, [[r, 'sin(' + tm(f) + ')']], 4) + ';',
        ],
        pixel: [grow('zoom', a, 'sin(rad*' + n + ' - ' + tm(v) + ')', 4)],
      };
    },
    akinti(ax, T, sp, ge, k) {
      const z = 1.0 + 0.006 * T.r();
      const zg = 0.001 + 0.006 * ge * T.range(0.5, 1);
      const d = (0.001 + 0.004 * ax.motion) * T.range(0.4, 1);
      const f1 = sp * T.range(0.08, 0.25);
      const f2 = sp * T.range(0.08, 0.25);
      const a = (0.002 + 0.005 * ax.motion + 0.003 * ax.energy) * T.range(0.6, 1) * k;
      const fy = 3 + Math.floor(12 * ax.density * T.range(0.4, 1));
      const fx = 3 + Math.floor(12 * ax.density * T.range(0.4, 1));
      const v1 = sp * T.range(0.4, 1.4);
      const v2 = sp * T.range(0.4, 1.4);
      return {
        frame: [
          'zoom = ' + sum(Math.max(1, z - zg), [[zg, 'q1']], 4) + ';',
          'dx = ' + sum(null, [[d, 'sin(' + tm(f1) + ')']], 4) + ';',
          'dy = ' + sum(null, [[d, 'cos(' + tm(f2) + ')']], 4) + ';',
        ],
        pixel: [
          grow('dx', a, 'sin(y*' + fy + ' + ' + tm(v1) + ')', 4),
          grow('dy', a, 'cos(x*' + fx + ' - ' + tm(v2) + ')', 4),
        ],
      };
    },
    cicek(ax, T, sp, ge, k) {
      const z = 1.0 + 0.01 * T.r();
      const zg = 0.002 + 0.008 * ge * T.range(0.5, 1);
      const r = (0.002 + 0.01 * ax.motion) * T.range(0.4, 1) * (T.chance(0.5) ? 1 : -1);
      const f = sp * T.range(0.1, 0.3);
      const n = T.pick([3, 4, 5, 6, 8]);
      const a = (0.01 + 0.03 * ge) * T.range(0.5, 1) * k;
      const v = sp * T.range(0.3, 1.2);
      const b = (0.003 + 0.012 * ax.density) * T.range(0.3, 1) * k;
      const v2 = sp * T.range(0.3, 1.0);
      return {
        frame: [
          'zoom = ' + sum(Math.max(1, z - zg), [[zg, 'q1']], 4) + ';',
          'rot = ' + sum(null, [[r, 'sin(' + tm(f) + ')']], 4) + ';',
        ],
        pixel: [
          grow('rot', a, 'sin(ang*' + n + ' + ' + tm(v) + ')', 4),
          grow('zoom', b, 'cos(ang*' + n + ' - ' + tm(v2) + ')', 4),
        ],
      };
    },
    nefes(ax, T, sp, ge, k) {
      const a = (0.004 + 0.012 * ax.motion) * T.range(0.5, 1);
      const v = sp * T.range(0.2, 0.6);
      const zg = 0.002 + 0.01 * ge * T.range(0.5, 1);
      const s = (0.005 + 0.02 * ax.motion) * T.range(0.3, 1);
      const v2 = sp * T.range(0.1, 0.4);
      const v3 = sp * T.range(0.1, 0.4);
      const kz = (0.004 + 0.012 * ax.density) * T.range(0.4, 1) * k;
      const n = 3 + Math.floor(9 * ax.density * T.range(0.4, 1));
      const v4 = sp * T.range(0.4, 1.4);
      return {
        frame: [
          'zoom = ' + sum(1 - zg, [[a, 'sin(' + tm(v) + ')'], [zg, 'q1']], 4) + ';',
          'sx = ' + sum(1, [[s, 'sin(' + tm(v2) + ')']], 4) + ';',
          'sy = ' + sum(1, [[s, 'cos(' + tm(v3) + ')']], 4) + ';',
        ],
        pixel: [grow('zoom', kz, 'rad*sin(rad*' + n + ' + ' + tm(v4) + ')', 4)],
      };
    },
  };

  // The weights are from the axes: which pattern is closer to which spirit
  const MOTION_W = [
    ['tunel', (a) => 0.7 + 0.7 * a.motion],
    ['girdap', (a) => 0.6 + 0.6 * a.energy],
    ['halka', (a) => 0.5 + 0.6 * a.density],
    ['akinti', (a) => 0.6 + 0.6 * (1 - a.energy)],
    ['cicek', (a) => 0.5 + 0.5 * a.density],
    ['nefes', (a) => 0.5 + 0.7 * (1 - a.motion)],
  ];

  function buildMotion(ax, seed, sp, ge) {
    const T = tools(stream(seed, 'motion'));
    const primary = T.pickW(MOTION_W.map(([n, f]) => [n, f(ax)]));
    const wantSecond = T.r() < 0.2 + 0.6 * ax.density;
    const second = T.pickW(MOTION_W.filter(([n]) => n !== primary).map(([n, f]) => [n, f(ax)]));
    const P = MOTIONS[primary](ax, T, sp, ge, 1);
    /* Secondary pattern from its OWN flow: when the primary changes, the secondary
       so that the numbers don't drift, and vice versa. */
    const S = MOTIONS[second](ax, tools(stream(seed, 'motion2')), sp, ge, 0.5);
    const warp0 = T.range(0, 0.35) + 0.5 * ax.density * T.r();
    const warpG = (0.05 + 0.25 * ax.energy) * T.r();
    return {
      primary,
      second: wantSecond ? second : null,
      frame: P.frame.concat(['warp = ' + sum(warp0, [[warpG, 'q3']]) + ';']),
      pixel: P.pixel.concat(wantSecond ? S.pixel : []),
    };
  }

  // --------------------------------------------------------------------
  // special waves
  // --------------------------------------------------------------------
  const WAVE_KINDS = [
    ['halka', (a) => 1.0],
    ['sarmal', (a) => 0.45 + 0.6 * a.motion],
    ['ufuk', (a) => 0.6 + 0.4 * a.energy],
    ['lissajous', (a) => 0.5 + 0.5 * a.density],
    ['yorunge', (a) => 0.35 + 0.6 * a.density],
    ['yildiz', (a) => 0.35 + 0.6 * a.energy],
  ];
  // k. probability of the wave being open; increasing with intensity
  const WAVE_ON = [(d) => 0.35 + 0.6 * d, (d) => 0.1 + 0.55 * d, (d) => -0.1 + 0.6 * d, (d) => -0.35 + 0.7 * d];

  /* Position multiplied by `q9`/`q10`: the square equations divide them into 1/aspecty and
     It makes 1/aspectx, the ring remains round on the wide screen. wave
     can't see aspectx on his machine (MilkDrop 2 splits it into subblocks).
     does not carry), sees q variables. */
  function buildWave(k, ax, seed, pal, sp, ge, addScale, force) {
    const T = tools(stream(seed, 'wave' + k));
    // The draw is done even if it is difficult: let the rest of the flow continue from the same place
    if (!(T.r() < WAVE_ON[k](ax.density)) && !force) return null;
    const kind = T.pickW(WAVE_KINDS.map(([n, f]) => [n, f(ax)]));
    const cA = pal.cols[k % 3];
    const cB = pal.cols[(k + 1) % 3];
    const sign = T.chance(0.5) ? 1 : -1;
    const v1 = sign * sp * T.range(0.15, 0.6) * (kind === 'ufuk' ? 0.35 : 1);
    const v2 = sp * T.range(0.2, 0.7);
    const vc = sp * T.range(0.2, 0.9);
    const nc = T.int(1, 4);
    const additive = T.chance(0.6);
    const thick = T.chance(0.3 + 0.4 * ax.density);
    const a0 = clamp(0.18 + 0.3 * T.r(), 0.15, 0.5) * (additive ? addScale : 1);
    const ag = (0.03 + 0.15 * ax.energy) * T.r() * (additive ? addScale : 1);
    const scaling = lerp(0.6, 1.8, ax.energy) * T.range(0.8, 1.2);
    const smoothing = T.range(0.3, 0.85);
    const frame = ['t1 = ' + tm(v1) + ';', 't2 = ' + tm(v2) + ';'];
    const pt = [];
    const place = (xe, ye) => {
      pt.push('x = 0.5 + (' + xe + ')*q9;');
      pt.push('y = 0.5 + (' + ye + ')*q10;');
    };
    let samples = 512;
    let dots = false;
    let spectrum = false;
    if (kind === 'halka') {
      const r0 = T.range(0.12, 0.34);
      const rv = T.range(0.04, 0.16) * (0.4 + 0.6 * ge);
      /* Rippling edge over time: rotating a flat ring
         It doesn't change, the preset seemed frozen in silence. */
      const rw = T.range(0.01, 0.05);
      const nw = T.int(2, 6);
      spectrum = T.chance(0.3);
      pt.push('t3 = sample*6.2832;');
      pt.push('t4 = ' + sum(r0, [[rv, 'value1'], [rw, 'sin(t3*' + nw + '+ t2)']]) + ';');
      place('t4*cos(t3 + t1)', 't4*sin(t3 + t1)');
    } else if (kind === 'sarmal') {
      const turns = T.int(2, 5);
      const R = T.range(0.3, 0.46);
      const kv = T.range(0.1, 0.35);
      pt.push('t3 = sample*' + num(6.2832 * turns, 4) + ';');
      pt.push('t4 = sample*' + num(R) + '*(1 + ' + num(kv) + '*value1);');
      place('t4*cos(t3 + t1)', 't4*sin(t3 + t1)');
    } else if (kind === 'ufuk') {
      const len = T.range(0.6, 1.0);
      const amp = T.range(0.08, 0.22) * (0.5 + 0.6 * ge);
      spectrum = T.chance(0.5);
      samples = T.pick([256, 384, 512]);
      pt.push('t3 = ' + sum(-len / 2, [[len, 'sample']]) + ';');
      pt.push('t4 = ' + num(amp) + '*value1;');
      place('t3*cos(t1) - t4*sin(t1)', 't3*sin(t1) + t4*cos(t1)');
    } else if (kind === 'lissajous') {
      const fa = T.int(1, 4);
      const fb = fa + T.int(1, 3);
      const A = T.range(0.2, 0.38);
      const B = T.range(0.2, 0.38);
      const kv = T.range(0.05, 0.25);
      pt.push('t3 = sample*6.2832;');
      place(num(A) + '*sin(t3*' + fa + '+ t1)*(1 +' + num(kv) + '*value1)',
        num(B) + '*sin(t3*' + fb + '+ t2)*(1 +' + num(kv) + '*value2)');
    } else if (kind === 'yorunge') {
      const n = T.int(1, 3);
      const m = T.pick([1, 2, 3]);
      const r0 = T.range(0.15, 0.38);
      const kv = T.range(0.03, 0.12);
      samples = T.int(24, 72);
      dots = true;
      pt.push('t3 = sample*' + num(6.2832 * n, 4) + ';');
      pt.push('t4 = ' + sum(r0, [[kv, 'value1']]) + ';');
      place('t4*cos(t3 + t1)', 't4*sin(t3*' + m + '+ t1)');
    } else {
      const n = T.int(3, 9);
      const r0 = T.range(0.12, 0.3);
      const kd = T.range(0.2, 0.6);
      const ke = T.range(0.03, 0.12) * (0.4 + 0.6 * ge);
      pt.push('t3 = sample*6.2832;');
      pt.push('t4 = ' + num(r0) + '*(1 + ' + num(kd) + '*sin(t3*' + n + '+ t2)) +' + num(ke) + '*value1;');
      place('t4*cos(t3 + t1)', 't4*sin(t3 + t1)');
    }
    // Color flows between two palette colors along the wave
    const arg = 'sample*' + num(6.2832 * nc, 4) + ' + ' + tm(vc);
    pt.push('r = ' + sway(cA[0], cB[0], arg) + ';');
    pt.push('g = ' + sway(cA[1], cB[1], arg) + ';');
    pt.push('b = ' + sway(cA[2], cB[2], arg) + ';');
    pt.push('a = ' + withAudio(a0, ag, 'q1', 0.95) + ';');
    return {
      kind,
      additive,
      head: [
        ['enabled', '1'],
        ['samples', String(samples)],
        ['sep', '0'],
        ['bSpectrum', spectrum ? '1' : '0'],
        ['bUseDots', dots ? '1' : '0'],
        ['bDrawThick', thick || dots ? '1' : '0'],
        ['bAdditive', additive ? '1' : '0'],
        ['scaling', num(scaling)],
        ['smoothing', num(smoothing)],
        ['r', num(cA[0])], ['g', num(cA[1])], ['b', num(cA[2])], ['a', num(a0)],
      ],
      frame,
      point: pt,
    };
  }

  // --------------------------------------------------------------------
  // special shapes
  // --------------------------------------------------------------------
  const SHAPE_KINDS = [
    ['cekirdek', (a) => 1.0],
    ['yorungeler', (a) => 0.4 + 0.9 * a.density],
    ['cerceve', (a) => 0.55 + 0.35 * a.motion],
    ['ayna', (a) => 0.3 + 0.5 * a.density],
  ];
  const SHAPE_ON = [(d) => 0.4 + 0.5 * d, (d) => 0.12 + 0.5 * d, (d) => -0.1 + 0.55 * d, (d) => -0.3 + 0.6 * d];

  function buildShape(k, ax, seed, pal, sp, ge, addScale) {
    const T = tools(stream(seed, 'shape' + k));
    if (!(T.r() < SHAPE_ON[k](ax.density))) return null;
    const kind = T.pickW(SHAPE_KINDS.map(([n, f]) => [n, f(ax)]));
    const C = pal.cols[(k + 2) % 3];
    const D = pal.cols[k % 3];
    const sign = T.chance(0.5) ? 1 : -1;
    const w = sign * sp * T.range(0.1, 0.5);
    const vc = sp * T.range(0.15, 0.6);
    const recolor = T.chance(0.6);
    const carg = tm(vc);
    const head = {
      sides: 4, additive: 0, thickOutline: 0, textured: 0, num_inst: 1,
      x: 0.5, y: 0.5, rad: 0.1, ang: 0, tex_ang: 0, tex_zoom: 1,
      r: C[0], g: C[1], b: C[2], a: 0.2,
      r2: D[0], g2: D[1], b2: D[2], a2: 0,
      border_r: pal.pale[0], border_g: pal.pale[1], border_b: pal.pale[2], border_a: 0,
    };
    const fr = [];
    const colorLines = (pre, x, y) => {
      if (!recolor) return;
      fr.push(pre + 'r = ' + sway(x[0], y[0], carg) + ';');
      fr.push(pre + 'g = ' + sway(x[1], y[1], carg) + ';');
      fr.push(pre + 'b = ' + sway(x[2], y[2], carg) + ';');
    };
    if (kind === 'cekirdek') {
      const r0 = T.range(0.05, 0.14);
      const rg = T.range(0.01, 0.05) * (0.3 + ge);
      // Let it also breathe in silence: it is not visible to rotate a round core
      const rw = T.range(0.005, 0.03);
      const vr = sp * T.range(0.3, 1.0);
      const a0 = T.range(0.08, 0.25) * addScale;
      const ag = (0.03 + 0.12 * ax.energy) * T.r() * addScale;
      const b0 = T.range(0.05, 0.2);
      const bg = (0.02 + 0.1 * ax.energy) * T.r();
      head.sides = T.pick([3, 4, 5, 6, 8, 32, 48]);
      head.additive = 1;
      head.rad = r0;
      head.a = a0;
      head.border_a = b0;
      // Radius does not exceed 0.4: base + swing + gain at peak volume
      const rgc = down(Math.max(0, Math.min(rg, (0.4 - rnd(r0, 3) - rnd(rw, 3)) / AUDIO_CAP)), 3);
      fr.push('rad = ' + sum(r0, [[rw, 'sin(' + tm(vr) + ')'], [rgc, 'q1']]) + ';');
      fr.push('ang = ' + tm(w) + ';');
      fr.push('a = ' + withAudio(a0, ag, 'q1', 0.9) + ';');
      fr.push('border_a = ' + withAudio(b0, bg, 'q3', 0.6) + ';');
      colorLines('', C, D);
    } else if (kind === 'yorungeler') {
      const n = T.int(2, 3 + Math.floor(9 * ax.density));
      const R = T.range(0.18, 0.38);
      const r0 = T.range(0.02, 0.07);
      const rg = T.range(0.005, 0.03) * (0.3 + ge);
      const spin = T.range(0.5, 2);
      const additive = T.chance(0.7);
      const a0 = T.range(0.15, 0.4) * (additive ? addScale : 1);
      const ag = (0.02 + 0.1 * ax.energy) * T.r() * (additive ? addScale : 1);
      head.sides = T.pick([3, 4, 5, 6, 24]);
      head.additive = additive ? 1 : 0;
      head.thickOutline = T.chance(0.4) ? 1 : 0;
      head.num_inst = n;
      head.rad = r0;
      head.a = a0;
      head.a2 = a0 * 0.3;
      head.border_a = T.range(0.1, 0.35);
      fr.push('ph = ' + plusTime(num(rnd(6.2832 / n, 4), 4) + '*instance', w) + ';');
      fr.push('x = 0.5 + ' + num(R) + '*cos(ph)*q9;');
      fr.push('y = 0.5 + ' + num(R) + '*sin(ph)*q10;');
      fr.push('rad = ' + withAudio(r0, rg, 'q2', 0.2) + ';');
      fr.push('ang = ph*' + num(spin) + ';');
      fr.push('a = ' + withAudio(a0, ag, 'q2', 0.9) + ';');
      colorLines('', C, D);
    } else if (kind === 'cerceve') {
      const R = T.range(0.25, 0.45);
      const rv = T.range(0.01, 0.05);
      const f = sp * T.range(0.2, 0.8);
      const b0 = T.range(0.1, 0.3);
      const bg = (0.02 + 0.12 * ax.energy) * T.r();
      head.sides = T.int(3, 8);
      head.additive = T.chance(0.5) ? 1 : 0;
      head.thickOutline = 1;
      head.rad = R;
      head.a = 0;
      head.border_r = C[0]; head.border_g = C[1]; head.border_b = C[2];
      head.border_a = b0;
      fr.push('rad = ' + sum(R, [[rv, 'sin(' + tm(f) + ')']]) + ';');
      fr.push('ang = ' + tm(w) + ';');
      fr.push('border_a = ' + withAudio(b0, bg, 'q2', 0.7) + ';');
      colorLines('border_', C, D);
    } else {
      /* The textured shape integrates the previous frame into itself, rotated and
         draws to scale; patterns intertwined with feedback
         is born. Transparent and non-additive: adjusts brightness from frame to frame
         does not endure. */
      const R = T.range(0.28, 0.5);
      const a0 = T.range(0.25, 0.55);
      const tz = T.range(0.75, 1.3);
      const tzv = T.range(0.02, 0.12);
      const f = sp * T.range(0.1, 0.4);
      const w2 = sp * T.range(0.05, 0.3) * (T.chance(0.5) ? 1 : -1);
      const tint = mix(pal.pale, [1, 1, 1], T.range(0.3, 0.8));
      head.sides = T.pick([4, 5, 6, 8, 40]);
      head.textured = 1;
      head.rad = R;
      head.r = tint[0]; head.g = tint[1]; head.b = tint[2]; head.a = a0;
      head.r2 = tint[0]; head.g2 = tint[1]; head.b2 = tint[2]; head.a2 = a0 * T.range(0.3, 1);
      head.tex_zoom = tz;
      fr.push('ang = ' + tm(w * 0.5) + ';');
      fr.push('tex_ang = ' + tm(w2) + ';');
      fr.push('tex_zoom = ' + sum(tz, [[tzv, 'sin(' + tm(f) + ')']]) + ';');
    }
    return { kind, additive: head.additive === 1, head, frame: fr };
  }

  // --------------------------------------------------------------------
  // Shader'lar (MilkDrop 2)
  // --------------------------------------------------------------------
  /* In the preset with warp shader, MilkDrop does not apply decay ITSELF;
     It's the shader's job to extinguish it. `q8` calculates the second extinction in the square equations.
     makes it independent of frame rate: `decay` itself at 30 fps, at 60
     square root */
  const COMP_KINDS = [
    ['parilti', (a) => 1.0],
    ['ton', (a) => 0.7 + 0.4 * a.energy],
    ['ayna', (a) => 0.4 + 0.4 * a.density],
    ['kabartma', (a) => 0.4 + 0.3 * (1 - a.density)],
  ];
  const WARP_KINDS = [
    ['duman', (a) => 1.0],
    ['turbulans', (a) => 0.6 + 0.6 * a.motion],
  ];

  function buildShaders(ax, T, sp) {
    const style = T.pickW([
      ['none', 1.0],
      ['comp', 1.1],
      ['warp', 0.3 + 0.3 * ax.density],
      ['ikisi', 0.4 + 0.6 * ax.density],
    ]);
    const compKind = T.pickW(COMP_KINDS.map(([n, f]) => [n, f(ax)]));
    const warpKind = T.pickW(WARP_KINDS.map(([n, f]) => [n, f(ax)]));
    // Numbers are drawn unconditionally: when the selection changes, others do not shift
    const gain = T.range(1.05, 1.5);
    const k1 = T.range(0.9, 1.2);
    const k2 = T.range(0.3, 0.8);
    const vig = T.range(0.3, 1.2);
    const tone = T.range(0.3, 0.8);
    const fourWay = T.chance(0.4);
    /* The edge emphasis also enhances the moving thin line: a quick
       The piece of screen on which Lissajous passed lights up three times per second.
       was darkening (measurement: worst of 200 presets). Emphasis and gain are low. */
    const edge = T.range(0.4, 1.0);
    const blurMix = T.range(0.05, 0.3);
    /* Fixed subtraction of warp shader: multiplicative fading in 8-bit buffer
       cannot reduce small values to zero (3/255 * 0.97 still reduces to 3/255
       rolling), a subtraction greater than half a step leaves no trace. More
       the larger one was eating faint elements (measurement: 3% of the screen at 0.0028). */
    const sub = T.range(0.0012, 0.002);
    const ns = T.range(0.3, 1.2);
    const nv = sp * T.range(0.01, 0.04);
    const na = T.range(0.002, 0.008);

    let comp = null;
    if (style === 'comp' || style === 'ikisi') {
      if (compKind === 'parilti') {
        comp = [
          'float3 c = tex2D(sampler_main, uv).xyz;',
          'float3 g = GetBlur1(uv);',
          'ret = c*' + num(k1) + '+ g*' + num(k2) + ';',
          'ret *= 1 - ' + num(vig) + '*dot(uv - 0.5, uv - 0.5);',
        ];
      } else if (compKind === 'ton') {
        comp = [
          'float3 c = tex2D(sampler_main, uv).xyz;',
          'ret = lerp(c, c.yzx, q4*' + num(tone) + ')*' + num(gain) + ';',
        ];
      } else if (compKind === 'ayna') {
        comp = [
          'float2 m = uv;',
          'm.x = 0.5 - abs(m.x - 0.5);',
        ].concat(fourWay ? ['m.y = 0.5 - abs(m.y - 0.5);'] : []).concat([
          'ret = tex2D(sampler_main, m).xyz*' + num(k1) + '+ GetBlur1(m)*' + num(k2 * 0.6) + ';',
        ]);
      } else {
        comp = [
          'float3 c = tex2D(sampler_main, uv).xyz;',
          'float3 b = GetBlur1(uv);',
          'ret = (c + (c - b)*' + num(edge) + ')*' + num(Math.min(gain, 1.25)) + ';',
        ];
      }
    }
    let warp = null;
    if (style === 'warp' || style === 'ikisi') {
      if (warpKind === 'duman') {
        warp = [
          'float3 c = tex2D(sampler_main, uv).xyz;',
          'float3 b = GetBlur1(uv);',
          'ret = lerp(c, b, ' + num(blurMix) + ')*q8 - ' + num(sub, 4) + ';',
        ];
      } else {
        warp = [
          'float2 n = tex2D(sampler_noise_lq, uv*' + num(ns) + '+ time*' + num(nv, 4) + ').xy - 0.5;',
          'ret = tex2D(sampler_main, uv + n*' + num(na, 4) + ').xyz*q8 - ' + num(sub, 4) + ';',
        ];
      }
    }
    return {
      style,
      comp,
      warp,
      compKind: comp ? compKind : null,
      warpKind: warp ? warpKind : null,
    };
  }

  // --------------------------------------------------------------------
  // Ad
  // --------------------------------------------------------------------
  /* The name is generated only in the interface language and does not go into the SOURCE: the same code twice
     It gives the same .milk in the language. The name of the preset is his own name; English
     The preset produced in the interface is saved with an English name.

     None of the word pairs are keys or built-ins in the dictionary.
     The preset should not have a name: translation divides the name from " · " and translates the first part.
     "Calm Rings" was the name of a built-in preset and is available in the English interface.
     "Still Rings" read; hence the words 'Circles' and 'Circles'
     "Circles". The test tests all pairs against the dictionary. */
  const NAME_WORDS = {
    en: {
      tone: [['Icy', 'Cold', 'Crystal'], ['Navy', 'Deep', 'Midnight'], ['Violet', 'Lilac', 'Mauve'],
        ['Rose', 'Coral', 'Fuchsia'], ['Crimson', 'Amber', 'Golden']],
      mood: [['Still', 'Calm', 'Drowsy'], ['Fluid', 'Swaying', 'Wandering'], ['Restless', 'Wild', 'Stormy']],
      noun: {
        tunel: ['Tunnel', 'Passage'], girdap: ['Vortex', 'Whirl'], halka: ['Circles', 'Echo'],
        akinti: ['Current', 'Drift'], cicek: ['Bloom', 'Crown'], nefes: ['Breath', 'Pulse'],
      },
    },
  };

  function makeName(axes, seed, motion, lang) {
    // Legacy locale arguments remain accepted; generated titles use the English word bank.
    const W = NAME_WORDS.en;
    const T = tools(stream(seed, 'name'));
    const useTone = T.chance(0.5);
    const ti = T.int(0, 2);
    const mi = T.int(0, 2);
    const ni = T.int(0, 1);
    const tb = axes.warmth <= 19 ? 0 : axes.warmth <= 39 ? 1 : axes.warmth <= 59 ? 2 : axes.warmth <= 79 ? 3 : 4;
    const mb = axes.energy <= 33 ? 0 : axes.energy <= 66 ? 1 : 2;
    const adj = useTone ? W.tone[tb][ti] : W.mood[mb][mi];
    return adj + ' ' + W.noun[motion][ni] + ' · ' + normSeed(seed).toString(36);
  }

  // --------------------------------------------------------------------
  // Preset
  // --------------------------------------------------------------------
  /* The mode of the main wave. 1, 2, 3 and 5 left/right channels against each other
     draws: in silence a single point, in music a small cluster
     They are getting off. If the weights are opened with density and there are at least two items
     off (measurement: 4% of the screen on the remaining preset music with a single core
     was illuminating). 0, 4, 6 and 7 also show a circle or screen in silence.
     It leaves a passing line. */
  const MAIN_MODES = [
    [0, () => 1.0], [1, (a, n) => (n >= 2 ? 0.6 * a.density : 0)], [2, (a, n) => (n >= 2 ? 0.6 * a.density : 0)],
    [3, (a, n) => (n >= 2 ? 0.5 * a.density : 0)], [4, () => 0.5],
    [5, (a, n) => (n >= 2 ? (0.25 + 0.5 * a.energy) * a.density : 0)], [6, () => 0.5], [7, () => 0.45],
  ];

  /* It produces. `opts`: { energy, temperature, density, motion } (0..100 integer,
     can also be given under `axes`), `seed` and `lang` ('tr' | 'en'; only
     affects the name). Return: id, code, name, source and interface
     summary (`parts`) that it can display. */
  function generate(opts) {
    const o = opts || {};
    const axes = normAxes(o.axes || o);
    const seed = normSeed(o.seed);
    const code = encode(axes, seed);
    const ax = {
      energy: axes.energy / 100,
      warmth: axes.warmth / 100,
      density: axes.density / 100,
      motion: axes.motion / 100,
    };
    const sp = lerp(0.25, 1.6, ax.motion);
    const ge = lerp(0.15, 1.2, ax.energy);

    const pal = makePalette(ax, tools(stream(seed, 'palette')));
    const motion = buildMotion(ax, seed, sp, ge);

    /* The transparency of aggregated elements decreases with the number of elements: a dense
       In the preset, the four additive waves and shapes overlap and turn white.
       Don't get enough. The count is from a "clear" draw of items; that draw every
       Since it is the first of the flow, it can be reproduced here. */
    let count = 0;
    for (let k = 0; k < 4; k++) {
      if (stream(seed, 'wave' + k)() < WAVE_ON[k](ax.density)) count++;
      if (stream(seed, 'shape' + k)() < SHAPE_ON[k](ax.density)) count++;
    }
    /* If no items are spawned, the first wave still unlocks. Only with the main wave
       the remaining sparse presets appeared close to black in the measurement: the main wave is thin
       a line, in some modes a single dot in silence. sparse, empty
       It doesn't mean. */
    const forceWave = count === 0;
    if (forceWave) count = 1;
    const addScale = 1 / (1 + 0.18 * count);
    const waves = [];
    const shapes = [];
    for (let k = 0; k < 4; k++) {
      const w = buildWave(k, ax, seed, pal, sp, ge, addScale, forceWave && k === 0);
      if (w) waves.push([k, w]);
      const s = buildShape(k, ax, seed, pal, sp, ge, addScale);
      if (s) shapes.push([k, s]);
    }
    const sh = buildShaders(ax, tools(stream(seed, 'shader')), sp);

    // Appearance: extinction, gamma, echo, edges, vectors, main wave
    const L = tools(stream(seed, 'look'));
    /* Upper bound 0.98: Thick, additive with each frame drawn in the same place at 0.99
       Even in silence, a line accumulated and spread across the entire screen.
       (measurement: 61% of the screen is white). */
    const decay = clamp(0.972 - 0.035 * ax.density + 0.01 * ax.motion + L.range(-0.006, 0.006), 0.925, 0.98);
    /* In the sparse preset the gamma is higher (fewer elements, brighter), but down to 1.9
       When you go up to the top, the movements that accumulate like a tunnel turn white at high volume.
       was saturated (measurement: 37% of the screen in one of 200 presets). */
    const gamma = clamp(lerp(1.7, 1.25, ax.density) + L.range(-0.1, 0.1), 1.1, 1.8);
    const echoOn = L.chance(0.45);
    const echoA = L.range(0.15, 0.4);
    const echoZ = L.range(0.985, 1.035);
    const echoO = L.int(0, 3);
    /* Darkening the middle cuts off the shine that accumulates in the middle, but it is sparse.
       Everything is already clear in the preset: there he was deleting a single element (measurement:
       preset which remains black at intensity 0). */
    const darkCenter = L.chance(motion.primary === 'tunel' ? 0.5 : 0.2) && ax.density >= 0.4;
    const texWrap = L.chance(0.8);
    const warpSpeed = lerp(0.4, 2.0, ax.motion) * L.range(0.8, 1.2);
    const warpScale = lerp(0.7, 2.4, ax.density) * L.range(0.8, 1.2);
    const zexpOn = L.chance(0.25);
    const zexp = L.range(0.8, 1.35);
    const hueOn = L.chance(0.3);
    const hue = L.range(0.2, 0.7);
    const obOn = L.chance(0.4);
    const ob = [L.range(0.004, 0.02), L.range(0.1, 0.4)];
    const ibOn = L.chance(0.35);
    const ib = [L.range(0.004, 0.02), L.range(0.05, 0.2)];
    const mvOn = L.chance(0.1 + 0.2 * ax.density);
    const mvX = L.int(12, 40);
    const mvL = L.range(0.5, 2);
    const mvA = L.range(0.05, 0.18);

    const V = tools(stream(seed, 'mainwave'));
    const mode = V.pickW(MAIN_MODES.map(([n, f]) => [n, f(ax, count)]));
    const wAdd = V.chance(0.55);
    /* In the sparse preset the main wave is mostly thick: often the only sound on the screen.
       that's the line. Dotted wave only when other elements are present — alone
       the dots disappear when reduced (measurement: black output with each sound).
       preset). */
    const wThick = V.chance(0.8 - 0.45 * ax.density);
    const wDots = V.chance(0.08) && count >= 2;
    const wMax = V.chance(0.2);
    /* The main wave is drawn every frame and the slower the extinction, the more
       accumulating: scaling with transparency (1 - fadeout), full at 0.97. */
    const wA = clamp(0.35 + 0.45 * ax.energy + V.range(-0.05, 0.05), 0.3, 0.9) *
      (wAdd ? Math.max(0.6, addScale) : 1) * clamp((1 - decay) / 0.03, 0.5, 1);
    const wScale = lerp(0.6, 1.6, ax.energy) * V.range(0.85, 1.15);
    const wSmooth = V.range(0.45, 0.85);
    const wParam = V.range(-0.4, 0.4);
    const wv = sp * V.range(0.1, 0.4);

    const cW = pal.cols[0];
    const cW2 = pal.cols[1];
    const warpShader = !!sh.warp;
    const lines = [];
    const put = (k, v) => lines.push(k + '=' + v);
    if (sh.warp || sh.comp) {
      put('MILKDROP_PRESET_VERSION', '201');
      put('PSVERSION', '2');
      put('PSVERSION_WARP', sh.warp ? '2' : '0');
      put('PSVERSION_COMP', sh.comp ? '2' : '0');
    }
    lines.push('[preset00]');
    put('fRating', '3.000');
    put('fGammaAdj', num(gamma));
    put('fDecay', num(decay));
    put('fVideoEchoZoom', num(echoOn ? echoZ : 1));
    put('fVideoEchoAlpha', num(echoOn ? echoA : 0));
    put('nVideoEchoOrientation', String(echoO));
    put('nWaveMode', String(mode));
    put('bAdditiveWaves', wAdd ? '1' : '0');
    put('bWaveDots', wDots ? '1' : '0');
    put('bWaveThick', wThick ? '1' : '0');
    put('bModWaveAlphaByVolume', '0');
    put('bMaximizeWaveColor', wMax ? '1' : '0');
    put('bTexWrap', texWrap ? '1' : '0');
    put('bDarkenCenter', darkCenter ? '1' : '0');
    // Four flags that can lead to flash are always off
    put('bBrighten', '0');
    put('bDarken', '0');
    put('bSolarize', '0');
    put('bInvert', '0');
    put('fModWaveAlphaStart', '0.750');
    put('fModWaveAlphaEnd', '0.950');
    put('fWarpAnimSpeed', num(warpSpeed));
    put('fWarpScale', num(warpScale));
    put('fZoomExponent', num(zexpOn ? zexp : 1));
    put('fShader', num(hueOn ? hue : 0));
    put('zoom', '1.000');
    put('rot', '0.000');
    put('cx', '0.500');
    put('cy', '0.500');
    put('dx', '0.000');
    put('dy', '0.000');
    put('warp', '0.300');
    put('sx', '1.000');
    put('sy', '1.000');
    put('wave_r', num(cW[0]));
    put('wave_g', num(cW[1]));
    put('wave_b', num(cW[2]));
    /* MilkDrop reads the wave transparency from `fWaveAlpha` in the header;
       `wave_a` is just the equation name. `wave_a` was written first: engine two
       There was no difference here because the value was read in MilkDrop, but the value was not read.
       default was falling to 0.8 (#580). All 10,332 presets of the corpus
       It says fWaveAlpha. */
    put('fWaveAlpha', num(wA));
    put('wave_x', '0.500');
    put('wave_y', '0.500');
    put('fWaveScale', num(wScale));
    put('fWaveSmoothing', num(wSmooth));
    put('fWaveParam', num(wParam));
    put('ob_size', num(ob[0]));
    put('ob_r', num(pal.dark[0]));
    put('ob_g', num(pal.dark[1]));
    put('ob_b', num(pal.dark[2]));
    put('ob_a', num(obOn ? ob[1] : 0));
    put('ib_size', num(ib[0]));
    put('ib_r', num(pal.cols[2][0]));
    put('ib_g', num(pal.cols[2][1]));
    put('ib_b', num(pal.cols[2][2]));
    put('ib_a', num(ibOn ? ib[1] : 0));
    put('nMotionVectorsX', num(mvOn ? mvX : 0));
    put('nMotionVectorsY', num(mvOn ? Math.round(mvX * 0.75) : 0));
    put('mv_dx', '0.000');
    put('mv_dy', '0.000');
    put('mv_l', num(mvL));
    put('mv_r', num(pal.cols[1][0]));
    put('mv_g', num(pal.cols[1][1]));
    put('mv_b', num(pal.cols[1][2]));
    put('mv_a', num(mvOn ? mvA : 0));

    const frame = [
      'q1 = min(bass_att, ' + num(AUDIO_CAP, 1) + ');',
      'q2 = min(mid_att, ' + num(AUDIO_CAP, 1) + ');',
      'q3 = min(treb_att, ' + num(AUDIO_CAP, 1) + ');',
      'q4 = 0.5 + 0.5*sin(' + tm(sp * 0.07) + ');',
      'q9 = 1/aspecty;',
      'q10 = 1/aspectx;',
    ];
    if (warpShader) frame.push('q8 = pow(' + num(decay) + ', 30/max(fps, 15));');
    for (const l of motion.frame) frame.push(l);
    const carg = tm(wv);
    frame.push('wave_r = ' + sway(cW[0], cW2[0], carg) + ';');
    frame.push('wave_g = ' + sway(cW[1], cW2[1], carg) + ';');
    frame.push('wave_b = ' + sway(cW[2], cW2[2], carg) + ';');
    frame.forEach((l, i) => put('per_frame_' + (i + 1), l));
    motion.pixel.forEach((l, i) => put('per_pixel_' + (i + 1), l));

    for (const [k, w] of waves) {
      for (const [key, v] of w.head) put('wavecode_' + k + '_' + key, v);
      w.frame.forEach((l, i) => put('wave_' + k + '_per_frame' + (i + 1), l));
      w.point.forEach((l, i) => put('wave_' + k + '_per_point' + (i + 1), l));
    }
    const SHAPE_HEAD = ['sides', 'additive', 'thickOutline', 'textured', 'num_inst', 'x', 'y', 'rad', 'ang',
      'tex_ang', 'tex_zoom', 'r', 'g', 'b', 'a', 'r2', 'g2', 'b2', 'a2', 'border_r', 'border_g', 'border_b', 'border_a'];
    const INT_HEAD = ['sides', 'additive', 'thickOutline', 'textured', 'num_inst'];
    for (const [k, s] of shapes) {
      put('shapecode_' + k + '_enabled', '1');
      for (const key of SHAPE_HEAD) {
        const v = s.head[key];
        put('shapecode_' + k + '_' + key, INT_HEAD.indexOf(key) >= 0 ? String(v) : num(v));
      }
      s.frame.forEach((l, i) => put('shape_' + k + '_per_frame' + (i + 1), l));
    }
    /* Shader lines in MilkDrop 2's format: inverted at the beginning of each line
       quotes, body `shader_body { ... }`. */
    const shaderLines = (prefix, body) => {
      const out = ['shader_body', '{'].concat(body.map((l) => '    ' + l)).concat(['}']);
      out.forEach((l, i) => put(prefix + (i + 1), '`' + l));
    };
    if (sh.warp) shaderLines('warp_', sh.warp);
    if (sh.comp) shaderLines('comp_', sh.comp);

    const name = makeName(axes, seed, motion.primary, o.lang);
    return {
      id: idOf(code),
      code,
      name,
      source: lines.join('\n') + '\n',
      axes,
      seed,
      parts: {
        motion: motion.primary,
        motion2: motion.second,
        waves: waves.map(([, w]) => w.kind),
        shapes: shapes.map(([, s]) => s.kind),
        shader: sh.style,
        comp: sh.compKind,
        warp: sh.warpKind,
        palette: pal.scheme,
      },
    };
  }

  const api = {
    VERSION, AXES, SEED_LIMIT, AUDIO_CAP,
    generate, encode, decode, idOf, randomSeed, normAxes,
    /* Boundary aids for tests: in today's ranges there are no limits
       They are not forced, that is, they cannot be tested from the presets produced. December
       They will come into play when it is expanded and they should keep it then. */
    _test: { num, sway, withAudio, NAME_WORDS },
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.SVMdGen = api;
})();
