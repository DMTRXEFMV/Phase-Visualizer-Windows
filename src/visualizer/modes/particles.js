/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Particle: in bass pulses, particles are ejected from the center outward, by gravity
   slows down and goes out. The pool is a fixed size — no per-frame allocations. */
(function () {
  const MAX = 420;

  class ParticlesMode {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.glow = new window.SVGlow();
      // Fixed pool: x, y, vx, vy, life, ton
      this.px = new Float32Array(MAX);
      this.py = new Float32Array(MAX);
      this.vx = new Float32Array(MAX);
      this.vy = new Float32Array(MAX);
      this.life = new Float32Array(MAX);
      this.hue = new Float32Array(MAX);
      this.head = 0;
      // The old practice was the "bass exceeded the threshold and had not exceeded it in the previous frame" catch;
      // Since the bass never goes below the threshold on intense tracks, the latch is not used again.
      // It was not set up and the explosion was left at once. Now looking at the rate of increase
      // shared detector is used (see src/shared/onset.js).
      this.onset = new window.SVOnset.Onset({ refractory: 0.1 });
      this.seed = 1;
    }
    resize() {}

    _rnd() {
      // seeded generator: keep offline export deterministic
      this.seed ^= this.seed << 13; this.seed >>>= 0;
      this.seed ^= this.seed >> 17;
      this.seed ^= this.seed << 5; this.seed >>>= 0;
      return this.seed / 4294967296;
    }

    _emit(count, power, t) {
      for (let k = 0; k < count; k++) {
        const i = this.head;
        this.head = (this.head + 1) % MAX;
        const ang = this._rnd() * Math.PI * 2;
        const sp = (0.25 + this._rnd() * 0.85) * power;
        this.px[i] = 0;
        this.py[i] = 0;
        this.vx[i] = Math.cos(ang) * sp;
        this.vy[i] = Math.sin(ang) * sp;
        this.life[i] = 1;
        this.hue[i] = (t * 40 + this._rnd() * 90) % 360;
      }
    }

    draw(audio, cfg, t, dt) {
      const ctx = this.ctx;
      const W = this.canvas.width;
      const H = this.canvas.height;
      const v = cfg.visualizer;
      ctx.clearRect(0, 0, W, H);

      const step = Math.min(0.05, dt || 0.016);
      const minDim = Math.min(W, H);
      const sens = v.sensitivity || 1;

      // Burst with every bass hit — consecutive hits also count
      const hit = this.onset.push(audio.bass * sens, step);
      if (hit > 0) this._emit(Math.round(18 + hit * 34), (0.7 + hit * 0.8) * (1 + audio.bass * sens), t);
      // continuous flow: the stage does not completely empty even during quiet moments
      if (audio.level * sens > 0.04) this._emit(2, 0.4 + audio.level * sens * 0.9, t);

      const cx = W / 2;
      const cy = H / 2;
      ctx.save();
      ctx.translate(cx, cy);
      for (let i = 0; i < MAX; i++) {
        if (this.life[i] <= 0) continue;
        this.life[i] -= step * 0.55;
        if (this.life[i] <= 0) continue;
        this.vy[i] += step * 0.28; // gravity
        this.vx[i] *= 1 - step * 0.5; // friction
        this.vy[i] *= 1 - step * 0.5;
        this.px[i] += this.vx[i] * step;
        this.py[i] += this.vy[i] * step;

        const a = Math.min(1, this.life[i]);
        const r = Math.max(1, minDim * 0.006 * a * (1 + audio.bass * 0.5));
        const colorMode = v.colorMode || (v.rainbow ? 'rainbow' : 'custom');
        ctx.fillStyle = (colorMode === 'rainbow')
          ? `hsla(${this.hue[i]}, 92%, 64%, ${a})`
          : (colorMode === 'theme' ? rgbaOf(window.SV.sampleThemeColorRgb(cfg, i / MAX), a) : hexA(v.color, a));
        ctx.beginPath();
        ctx.arc(this.px[i] * minDim * 0.5, this.py[i] * minDim * 0.5, r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      this.glow.apply(this.canvas, v.glow, 1.15);
    }
    dispose() {}
  }

  function hexA(hex, a) {
    const c = window.SV.hexToRgb01(hex);
    return `rgba(${(c[0] * 255) | 0},${(c[1] * 255) | 0},${(c[2] * 255) | 0},${a})`;
  }

  function rgbaOf(rgb, a) {
    return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${a})`;
  }

  window.SVModes = window.SVModes || {};
  window.SVModes.particles = ParticlesMode;
})();
