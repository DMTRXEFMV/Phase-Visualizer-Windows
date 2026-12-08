/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Single pass bloom.

   Canvas 2D's shadowBlur creates a separate blur for EVERY shape drawn.
   does. On a 72 bar spectrum this means 70-140 blurs per frame and
   In measurement, it drops 75 FPS to 57 FPS at 1080p (frame times are also between 13 ms and 27 ms).
   bouncing between them — that's where the real feeling of being stuck comes from).

   Instead the shapes are drawn flat, then a reduced copy of the canvas is drawn on a
   It is blurred once and superimposed with a 'lighter'. single per frame
   blur and that too at 1/3 resolution. */
(function () {
  class GlowLayer {
    constructor() {
      this.scratch = document.createElement('canvas');
      this.sctx = this.scratch.getContext('2d');
      this.scale = 0.34; // bloom buffer resolution ratio
    }

    // src: canvas on which shapes are drawn flat. amount: 0..1 (cfg.visualizer.glow)
    // strength: how prone the mode is to shine (fine lines want less)
    apply(src, amount, strength) {
      const a = Math.max(0, Math.min(1, amount || 0));
      if (a <= 0.001) return;
      const W = src.width;
      const H = src.height;
      if (!W || !H) return;

      const sw = Math.max(1, Math.round(W * this.scale));
      const sh = Math.max(1, Math.round(H * this.scale));
      if (this.scratch.width !== sw || this.scratch.height !== sh) {
        this.scratch.width = sw;
        this.scratch.height = sh;
      }

      const s = this.sctx;
      s.setTransform(1, 0, 0, 1, 0, 0);
      s.clearRect(0, 0, sw, sh);
      // The blur radius scales to the short side so that the resolution
      // look the same regardless. As the brightness increases, the halo expands but
      // The opacity is kept low: otherwise the additive transition will also cover the body of the shape.
      // brightens and fades the color to white.
      const radius = Math.max(1, (Math.min(sw, sh) / 90) * (0.5 + a * 1.9));
      s.filter = 'blur(' + radius.toFixed(2) + 'px)';
      s.drawImage(src, 0, 0, sw, sh);
      s.filter = 'none';

      const ctx = src.getContext('2d');
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = Math.min(1, a * 0.62 * (strength == null ? 1 : strength));
      ctx.drawImage(this.scratch, 0, 0, W, H);
      ctx.restore();
    }
  }

  window.SVGlow = GlowLayer;
})();
