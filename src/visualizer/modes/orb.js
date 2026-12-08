/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Sphere: a soft mass in the center that changes shape according to frequency bands.
   Bass swells the sphere, trebles add vibration to its edge. Works well with logo. */
(function () {
  const POINTS = 132;
  const HARM = 5; // number of harmonics derived from the spectrum

  class OrbMode {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.glow = new window.SVGlow();
      this.r = new Float32Array(POINTS); // softened radii
      this.amp = new Float32Array(HARM); // harmonik genlikleri
      this.phase = new Float32Array(HARM);
      this.rot = 0;
    }
    resize() {}

    draw(audio, cfg, t, dt) {
      const ctx = this.ctx;
      const W = this.canvas.width;
      const H = this.canvas.height;
      const v = cfg.visualizer;
      ctx.clearRect(0, 0, W, H);

      const cx = W / 2;
      const cy = H / 2;
      const minDim = Math.min(W, H);
      const sens = v.sensitivity || 1;
      this.rot += (dt || 0.016) * 0.22;
      const base = minDim * 0.20 * (1 + audio.bass * 0.45 * sens);

      // Mapping frequency directly to angle distorts the sphere: bass always to the same side
      // falls, that side swells, the treble side collapses. Instead spectrum bands
      // is converted into a HARMONIC amplitude — the radius is a periodic representation of the angle.
      // function, that is, the shape is closed, smooth and directionless.
      const bands = audio.getBars(HARM, v.minFreq, v.maxFreq, v.spectrum);
      for (let k = 0; k < HARM; k++) {
        const target = Math.min(1, bands[k] * sens);
        this.amp[k] += (target - this.amp[k]) * 0.22;
        // each harmonic rotates at its own pace: organic, non-repetitive fluctuation
        this.phase[k] += (dt || 0.016) * (0.35 + k * 0.19);
      }

      for (let i = 0; i < POINTS; i++) {
        const th = (i / POINTS) * Math.PI * 2;
        let d = 0;
        for (let k = 0; k < HARM; k++) {
          d += this.amp[k] * Math.sin((k + 2) * th + this.phase[k]);
        }
        // Deviation is tightly limited: radius when harmonics overlap
        // otherwise it goes below zero and folds the shape in on itself.
        const def = Math.max(-0.4, Math.min(0.4, (d / HARM) * 1.5 * sens));
        const target = base * (1 + def);
        this.r[i] += (target - this.r[i]) * 0.35;
      }

      // body
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(this.rot);

      // The fill should extend to the largest radius the shape can reach (base*1.4).
      // and should not become completely transparent at the edge; otherwise the distant lobes will darken and
      // It looks like it has been detached from the body.
      const grad = ctx.createRadialGradient(0, 0, base * 0.2, 0, 0, base * 1.45);
      const colorMode = v.colorMode || (v.rainbow ? 'rainbow' : 'custom');
      if (colorMode === 'theme') {
        const themeCols = (cfg.background && cfg.background.gradient && cfg.background.gradient.colors) || ['#5b4be0', '#3aa6ff', '#37e0c8', '#7be07b', '#d24bff'];
        grad.addColorStop(0, hexA(themeCols[0], 0.98));
        grad.addColorStop(0.55, hexA(themeCols[2] || themeCols[0], 0.78));
        grad.addColorStop(1, hexA(themeCols[4] || themeCols[themeCols.length - 1], 0.42));
      } else if (colorMode === 'rainbow') {
        const hue = (t * 26) % 360;
        grad.addColorStop(0, `hsla(${hue}, 92%, 70%, 0.98)`);
        grad.addColorStop(0.55, `hsla(${(hue + 60) % 360}, 88%, 60%, 0.80)`);
        grad.addColorStop(1, `hsla(${(hue + 140) % 360}, 85%, 54%, 0.45)`);
      } else {
        grad.addColorStop(0, hexA(v.color, 0.98));
        grad.addColorStop(0.55, hexA(v.color2 || v.color, 0.78));
        grad.addColorStop(1, hexA(v.color2 || v.color, 0.42));
      }
      ctx.fillStyle = grad;

      ctx.beginPath();
      for (let i = 0; i <= POINTS; i++) {
        const i0 = i % POINTS;
        const ang = (i0 / POINTS) * Math.PI * 2;
        const rr = this.r[i0];
        const x = Math.cos(ang) * rr;
        const y = Math.sin(ang) * rr;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fill();

      // sideline
      ctx.lineWidth = Math.max(1.5, (v.lineWidth || 3) * 0.8);
      ctx.strokeStyle = (colorMode === 'rainbow')
        ? `hsla(${(t * 26 + 30) % 360}, 95%, 74%, 0.9)`
        : (colorMode === 'theme' ? hexA(((cfg.background && cfg.background.gradient && cfg.background.gradient.colors) || [])[1] || v.color, 0.9) : hexA(v.color, 0.9));
      ctx.stroke();
      ctx.restore();

      this.glow.apply(this.canvas, v.glow, 1.0);
    }
    dispose() {}
  }

  function hexA(hex, a) {
    const c = window.SV.hexToRgb01(hex);
    return `rgba(${(c[0] * 255) | 0},${(c[1] * 255) | 0},${(c[2] * 255) | 0},${a})`;
  }

  window.SVModes = window.SVModes || {};
  window.SVModes.orb = OrbMode;
})();
