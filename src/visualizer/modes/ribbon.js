/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Ribbon: history of the waveform. In each frame, the current wave is recorded, the old
   the waves slide up and fade — creating a perspectival “paper strip” feel.

   The wave is reduced to a fixed number of points (independent of screen width), so
   Drawing cost is not affected by resolution. */
(function () {
  const POINTS = 168; // dots per wave
  const LAYERS = 26; // number of historical waves stored

  class RibbonMode {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.glow = new window.SVGlow();
      this.hist = [];
      this.acc = 0;
    }
    resize() {}

    draw(audio, cfg, t, dt) {
      const ctx = this.ctx;
      const W = this.canvas.width;
      const H = this.canvas.height;
      const v = cfg.visualizer;
      ctx.clearRect(0, 0, W, H);

      const data = audio.timeBytes;
      if (!data) return;

      // Add new wave at fixed intervals (frame rate independent stream)
      this.acc += (dt || 0.016) * 46;
      if (this.acc >= 1) {
        this.acc -= Math.floor(this.acc);
        // Sequence of oldest row to drop into new one (no per-frame separation)
        const old = this.hist.length >= LAYERS ? this.hist.pop() : null;
        const row = old && old.length === POINTS ? old : new Float32Array(POINTS);
        const step = data.length / POINTS;
        for (let i = 0; i < POINTS; i++) {
          row[i] = (data[Math.min(data.length - 1, (i * step) | 0)] - 128) / 128;
        }
        this.hist.unshift(row);
        if (this.hist.length > LAYERS) this.hist.length = LAYERS;
      }
      if (!this.hist.length) return;

      const amp = H * 0.20 * (v.thickness || 0.42) * 2 * (v.sensitivity || 1);
      const topY = H * 0.22;
      const spanY = H * 0.56;

      ctx.save();
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';

      // Draw from the old to the new so that the new wave stays at the forefront
      for (let l = this.hist.length - 1; l >= 0; l--) {
        const row = this.hist[l];
        const k = l / LAYERS; // 0 = newest
        const y0 = topY + spanY * k;
        // narrow and fade as you move away (feeling of perspective)
        const shrink = 1 - k * 0.45;
        const a = (1 - k) * (1 - k) * 0.95;
        if (a < 0.02) continue;

        ctx.globalAlpha = a;
        ctx.lineWidth = Math.max(1, (v.lineWidth || 3) * (1 - k * 0.55));
        const colorMode = v.colorMode || (v.rainbow ? 'rainbow' : 'custom');
        if (colorMode === 'theme') {
          ctx.strokeStyle = window.SV.sampleThemeColor(cfg, 1 - k);
        } else if (colorMode === 'rainbow') {
          const hue = ((1 - k) * 260 + t * 26) % 360;
          ctx.strokeStyle = `hsl(${hue}, 88%, ${58 - k * 14}%)`;
        } else {
          ctx.strokeStyle = k < 0.5 ? v.color : v.color2 || v.color;
        }

        ctx.beginPath();
        for (let i = 0; i < POINTS; i++) {
          const px = (W * 0.5) + ((i / (POINTS - 1)) - 0.5) * W * shrink;
          const py = y0 + row[i] * amp * shrink;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }
      ctx.restore();

      this.glow.apply(this.canvas, v.glow, 1.0);
    }
    dispose() {}
  }

  window.SVModes = window.SVModes || {};
  window.SVModes.ribbon = RibbonMode;
})();
