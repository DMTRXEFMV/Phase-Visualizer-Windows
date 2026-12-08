/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Tunnel: rings coming towards you. Spectrum of each ring at birth
   hides it, so the last seconds of the music appear layer by layer in depth.
   Bass pulses speed up the flow. */
(function () {
  const RINGS = 22;
  const SEG = 64; // number of vertices per ring
  const HARM = 5; // number of harmonics derived from the spectrum

  class TunnelMode {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.glow = new window.SVGlow();
      this.rings = [];
      this.spawn = 0;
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
      const step = (dt || 0.016);
      const speed = 0.42 * (1 + audio.bass * 1.5 * sens);

      // Move the rings forward, discarding those that come close enough.
      // Threshold 0.14: closer to 1/z perspective explodes and rings on the screen
      // It expands to solid size and becomes a giant scribble instead of a tunnel.
      for (let i = this.rings.length - 1; i >= 0; i--) {
        this.rings[i].z -= step * speed;
        if (this.rings[i].z <= 0.14) this.rings.splice(i, 1);
      }

      // Generate new rings at regular intervals (stores current spectrum)
      this.spawn -= step * speed;
      if (this.spawn <= 0 && this.rings.length < RINGS) {
        this.spawn = 1 / RINGS;
        // Mapping frequency to angle directly blows the rings in one direction (bass always
        // falls on the same side). If the bands are converted to harmonic amplitude, the ring
        // remains closed, smooth and directionless; depends only on the character of the spectrum
        // It is lobed accordingly.
        const bands = audio.getBars(HARM, v.minFreq, v.maxFreq, v.spectrum);
        const shape = new Float32Array(SEG);
        const ph = t * 0.6;
        for (let s = 0; s < SEG; s++) {
          const th = (s / SEG) * Math.PI * 2;
          let d = 0;
          for (let k = 0; k < HARM; k++) {
            d += Math.min(1, bands[k] * sens) * Math.sin((k + 2) * th + ph * (1 + k * 0.4));
          }
          shape[s] = d / HARM;
        }
        this.rings.push({ z: 1, shape, hue: (t * 40) % 360, spin: (t * 0.5) % (Math.PI * 2) });
      }

      // Draw from far to near
      this.rings.sort((a, b) => b.z - a.z);

      ctx.save();
      ctx.translate(cx, cy);
      ctx.lineJoin = 'round';

      for (const ring of this.rings) {
        const persp = 1 / Math.max(0.14, ring.z); // grows as you get closer
        const baseR = minDim * 0.055 * persp;
        if (baseR > minDim * 1.2) continue;
        // Deformation is limited and proportional to the radius of the ring itself: nearby
        // the rings also remain round, they just appear larger
        const wob = baseR * 0.34;
        const a = Math.min(1, (1 - ring.z) * 1.4) * Math.min(1, (ring.z - 0.14) * 5);
        if (a < 0.02) continue;

        ctx.globalAlpha = a;
        const colorMode = v.colorMode || (v.rainbow ? 'rainbow' : 'custom');
        ctx.strokeStyle = (colorMode === 'rainbow')
          ? `hsl(${(ring.hue + ring.z * 120) % 360}, 90%, ${60 - ring.z * 12}%)`
          : (colorMode === 'theme' ? window.SV.sampleThemeColor(cfg, ring.z) : (ring.z > 0.5 ? v.color : v.color2 || v.color));

        ctx.beginPath();
        for (let s = 0; s <= SEG; s++) {
          const i0 = s % SEG;
          const ang = (i0 / SEG) * Math.PI * 2 + ring.spin;
          const rr = baseR + Math.max(-1, Math.min(1, ring.shape[i0])) * wob;
          const x = Math.cos(ang) * rr;
          const y = Math.sin(ang) * rr;
          if (s === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.stroke();
      }
      ctx.restore();

      this.glow.apply(this.canvas, v.glow, 1.0);
    }
    dispose() {}
  }

  window.SVModes = window.SVModes || {};
  window.SVModes.tunnel = TunnelMode;
})();
