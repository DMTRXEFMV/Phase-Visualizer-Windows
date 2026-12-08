/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Waveform / oscilloscope (2D canvas). Line from time domain data.
   Rainbow gradient or solid color, mirror, fill, glow. */
(function () {
  class WaveMode {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.glow = new window.SVGlow();
    }
    resize() {}

    draw(audio, cfg, t) {
      const ctx = this.ctx;
      const W = this.canvas.width;
      const H = this.canvas.height;
      const v = cfg.visualizer;
      ctx.clearRect(0, 0, W, H);

      const data = audio.timeBytes;
      if (!data) return;
      const n = data.length;
      const midY = H / 2;
      const amp = H * 0.42 * (v.thickness || 0.42) * 2 * (v.sensitivity || 1);
      // The wave is sampled PROPORTIONALLY across the buffer. Previously one per pixel
      // the example was progressing; if the canvas is wider than the time buffer (2048) (wide or
      // high DPI screens) moves the index and locks to the last sample, causing the screen to
      // leaving a straight line the rest of the way.
      const PTS = Math.max(2, Math.min(W, 2048));

      // gradyan
      let stroke;
      const colorMode = v.colorMode || (v.rainbow ? 'rainbow' : 'custom');
      if (colorMode === 'theme') {
        const grad = ctx.createLinearGradient(0, 0, W, 0);
        const themeCols = (cfg.background && cfg.background.gradient && cfg.background.gradient.colors) || ['#5b4be0', '#3aa6ff', '#37e0c8', '#7be07b', '#d24bff'];
        for (let s = 0; s < themeCols.length; s++) {
          grad.addColorStop(s / (themeCols.length - 1), themeCols[s]);
        }
        stroke = grad;
      } else if (colorMode === 'rainbow') {
        const grad = ctx.createLinearGradient(0, 0, W, 0);
        for (let s = 0; s <= 6; s++) {
          const hue = ((s / 6) * 320 + t * 20) % 360;
          grad.addColorStop(s / 6, `hsl(${hue},90%,60%)`);
        }
        stroke = grad;
      } else {
        const grad = ctx.createLinearGradient(0, 0, W, 0);
        grad.addColorStop(0, v.color);
        grad.addColorStop(1, v.color2 || v.color);
        stroke = grad;
      }

      ctx.save();
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.lineWidth = v.lineWidth || 3;
      ctx.strokeStyle = stroke;
      // The bloom is applied in a single pass (bloom); The line is drawn straight here.

      const path = new Path2D();
      for (let p = 0; p < PTS; p++) {
        const u = p / (PTS - 1);
        const x = u * W;
        const s = (data[Math.min(n - 1, Math.round(u * (n - 1)))] - 128) / 128;
        const y = midY + s * amp;
        if (p === 0) path.moveTo(x, y);
        else path.lineTo(x, y);
      }
      ctx.stroke(path);

      // mirror (vertical reflection)
      if (v.mirror) {
        ctx.save();
        ctx.globalAlpha = 0.35;
        ctx.transform(1, 0, 0, -1, 0, H);
        ctx.stroke(path);
        ctx.restore();
      }

      // dolgu
      if (v.thickness > 0.5) {
        ctx.globalAlpha = 0.12;
        ctx.fillStyle = stroke;
        const fill = new Path2D(path);
        fill.lineTo(W, midY);
        fill.lineTo(0, midY);
        fill.closePath();
        ctx.fill(fill);
      }
      ctx.restore();

      // A little stronger so that the thin line does not get lost in the wide bloom
      this.glow.apply(this.canvas, v.glow, 1.1);
    }
    dispose() {}
  }

  window.SVModes = window.SVModes || {};
  window.SVModes.wave = WaveMode;
})();
