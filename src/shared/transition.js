/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Scene transitions.

   Changing scenes has been a hard cut until now: one frame old scene, next scene
   square new. This module defines the transition — crossfade, wipe, zoom,
   glitch, flare and more.

   The module consists of TWO parts and the distinction is intentional:

     1. Pure mathematics (here): progression, smoothing curves and each transition
        The "how much new scene does one pixel come from" rule of the genre. canvas,
        WebGL, no DOM — so tests/transition.test.js does each transition directly
        can measure.
     2. Compose: combines two ready-made frames into one according to this rule.
        downloads. Same code in live window and offline exporter.

   Transition progress is fed from the clock of the DRAW CYCLE (in the exporter
   t = frames/fps), so transitions are also frame by frame in the exported video.
   repeatable. */
(function () {
  const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

  // ==========================================================================
  // Smoothing curves
  // ==========================================================================
  const EASINGS = {
    linear: (t) => t,
    smooth: (t) => t * t * (3 - 2 * t),
    easeIn: (t) => t * t,
    easeOut: (t) => 1 - (1 - t) * (1 - t),
    easeInOut: (t) => (t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) * (1 - t)),
    // Hard: goes quickly in the middle, stays at the ends — cutting sensation but soft
    snap: (t) => clamp01((t - 0.35) / 0.3),
  };
  const EASING_IDS = Object.keys(EASINGS);

  /* Transition definitions.

     mask(u, v, p, o): Returns a number between 0..1 — the effect of the NEW scene at that pixel.
     share u,v ∈ [0,1] screen coordinate, p ∈ [0,1] advance, o parameters.

     The criterion for counting a mask as correct is: 0 everywhere at p=0, 1 everywhere at p=1.
     The tests check for exactly this; The behavior in between is the character of the transition.

     draw area, for transitions that cannot be expressed with a mask (zoom, pan, flare)
     gives additional instructions to the assembler. */
  const TRANSITIONS = {
    cut: {
      label: 'Cut',
      mask: (u, v, p) => (p >= 1 ? 1 : 0),
    },
    crossfade: {
      label: 'Crossfade',
      mask: (u, v, p) => p,
    },
    dissolve: {
      label: 'Dissolve',
      params: [{ name: 'grain', label: 'Grain', min: 1, max: 80, step: 1, default: 24 }],
      // Seeded noise threshold: same frame melts with same pattern every run
      mask: (u, v, p, o) => {
        const g = (o && o.grain) || 24;
        const n = hash2(Math.floor(u * g), Math.floor(v * g));
        return clamp01((p * 1.35 - n * 0.35 - 0.0) * 2 - 0.5 + 0.5);
      },
    },
    wipe: {
      label: 'Wipe',
      params: [
        { name: 'angle', label: 'Angle', min: 0, max: 1, step: 0.01, default: 0 },
        { name: 'softness', label: 'Softness', min: 0, max: 0.5, step: 0.01, default: 0.08 },
      ],
      mask: (u, v, p, o) => {
        const a = ((o && o.angle) || 0) * Math.PI * 2;
        const s = (o && o.softness != null) ? o.softness : 0.08;
        // Projection by angle, normalized to range 0..1
        const proj = (u - 0.5) * Math.cos(a) + (v - 0.5) * Math.sin(a) + 0.5;
        return softEdge(proj, p, s);
      },
    },
    radial: {
      label: 'Radial Wipe',
      params: [{ name: 'softness', label: 'Softness', min: 0, max: 0.5, step: 0.01, default: 0.08 }],
      mask: (u, v, p, o) => {
        const s = (o && o.softness != null) ? o.softness : 0.08;
        const d = Math.hypot(u - 0.5, v - 0.5) / 0.7072; // 1 to the corner
        return softEdge(d, p, s);
      },
    },
    clock: {
      label: 'Clock Wipe',
      params: [{ name: 'softness', label: 'Softness', min: 0, max: 0.3, step: 0.01, default: 0.03 }],
      mask: (u, v, p, o) => {
        const s = (o && o.softness != null) ? o.softness : 0.03;
        let a = Math.atan2(v - 0.5, u - 0.5) + Math.PI / 2;
        if (a < 0) a += Math.PI * 2;
        return softEdge(a / (Math.PI * 2), p, s);
      },
    },
    barn: {
      label: 'Barn Door',
      params: [
        { name: 'softness', label: 'Softness', min: 0, max: 0.3, step: 0.01, default: 0.06 },
        { name: 'vertical', label: 'Vertical', min: 0, max: 1, step: 1, default: 0 },
      ],
      mask: (u, v, p, o) => {
        const s = (o && o.softness != null) ? o.softness : 0.06;
        const k = (o && o.vertical) ? v : u;
        return softEdge(Math.abs(k - 0.5) * 2, p, s);
      },
    },
    blinds: {
      label: 'Blinds',
      params: [
        { name: 'count', label: 'Ribbon', min: 2, max: 40, step: 1, default: 10 },
        { name: 'vertical', label: 'Vertical', min: 0, max: 1, step: 1, default: 0 },
      ],
      mask: (u, v, p, o) => {
        const n = (o && o.count) || 10;
        const k = (o && o.vertical) ? u : v;
        return softEdge((k * n) % 1, p, 0.02);
      },
    },
    stripes: {
      label: 'Sliding Stripes',
      params: [{ name: 'count', label: 'Ribbon', min: 2, max: 30, step: 1, default: 8 }],
      mask: (u, v, p, o) => {
        const n = (o && o.count) || 8;
        const i = Math.floor(u * n);
        // Odd stripes come from the top, even stripes come from the bottom
        const dir = i % 2 === 0 ? v : 1 - v;
        return softEdge(dir, p, 0.05);
      },
    },
    checker: {
      label: 'Checkerboard',
      params: [{ name: 'count', label: 'Square', min: 2, max: 24, step: 1, default: 8 }],
      mask: (u, v, p, o) => {
        const n = (o && o.count) || 8;
        const i = Math.floor(u * n);
        const j = Math.floor(v * n);
        /* Delay in order of checkers. Delay ENTIRE range 0..1
           should cover: when a narrower range is used, the transition progress
           It was completed half the time and did nothing the other half. */
        const delay = (((i + j) % 2) * 0.5) + (i / Math.max(1, n)) * 0.5;
        return softEdge(delay, p, 0.09);
      },
    },
    iris: {
      label: 'Iris',
      params: [
        { name: 'sides', label: 'Edge', min: 3, max: 12, step: 1, default: 6 },
        { name: 'softness', label: 'Softness', min: 0, max: 0.3, step: 0.01, default: 0.05 },
      ],
      mask: (u, v, p, o) => {
        const n = (o && o.sides) || 6;
        const s = (o && o.softness != null) ? o.softness : 0.05;
        const dx = u - 0.5;
        const dy = v - 0.5;
        const a = Math.atan2(dy, dx);
        const r = Math.hypot(dx, dy);
        // Radius of regular polygon: longer in corner direction
        const seg = Math.PI * 2 / n;
        const poly = Math.cos(seg / 2) / Math.max(0.05, Math.cos(((a % seg) + seg) % seg - seg / 2));
        return softEdge((r * poly) / 0.72, p, s);
      },
    },
    luma: {
      label: 'Luma Wipe',
      params: [{ name: 'softness', label: 'Softness', min: 0.01, max: 0.5, step: 0.01, default: 0.12 }],
      // It feeds on the brightness of the outgoing frame, not the mask texture; this
      // provides the unifier, the pure mask carries only progress here.
      usesLuma: true,
      mask: (u, v, p) => p,
    },
    zoom: {
      label: 'Zoom Punch',
      params: [{ name: 'amount', label: 'Amount', min: 0, max: 2, step: 0.05, default: 0.7 }],
      draw: 'zoom',
      mask: (u, v, p) => p,
    },
    push: {
      label: 'Push',
      params: [{ name: 'angle', label: 'Angle', min: 0, max: 1, step: 0.25, default: 0 }],
      draw: 'push',
      mask: (u, v, p) => p,
    },
    slide: {
      label: 'Offset',
      params: [{ name: 'angle', label: 'Angle', min: 0, max: 1, step: 0.25, default: 0 }],
      draw: 'slide',
      mask: (u, v, p) => p,
    },
    flash: {
      label: 'Glow',
      params: [{ name: 'color', label: 'Whiteness', min: 0, max: 1, step: 0.01, default: 0.9 }],
      draw: 'flash',
      // Snapshot in the middle: cut off at the top of the flare, the eye doesn't notice
      mask: (u, v, p) => (p >= 0.5 ? 1 : 0),
    },
    glitch: {
      label: 'Glitch',
      params: [{ name: 'blocks', label: 'Blocks', min: 4, max: 60, step: 1, default: 18 }],
      mask: (u, v, p, o) => {
        const n = (o && o.blocks) || 18;
        const row = Math.floor(v * n);
        // Seeded delay per row, over entire range 0..1
        const jitter = hash2(row, 7);
        return softEdge(jitter, p, 0.03);
      },
    },
    blur: {
      label: 'Blur Transition',
      draw: 'blur',
      mask: (u, v, p) => p,
    },
  };
  const TRANSITION_IDS = Object.keys(TRANSITIONS);

  /* Seeded 2D hash — for melt and glitch patterns. Because it's useless
     the same frame gives the same pattern in each run (export determinism). */
  function hash2(x, y) {
    let h = (x | 0) * 374761393 + (y | 0) * 668265263;
    h = (h ^ (h >>> 13)) >>> 0;
    h = Math.imul(h, 1274126177) >>> 0;
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }

  /* Soft edge: How new is the pixel at position k when progress is p?
     Guarantees 0 at p=0, 1 at p=1 — for edge softness
     The feed range is extended. */
  function softEdge(k, p, soft) {
    // Inserts must be exact: if p=1 returns 0.9999... due to floating point
    // At the end of the passage an invisible but real remnant of the old scene remains.
    if (p <= 0) return 0;
    if (p >= 1) return 1;
    const s = Math.max(1e-4, soft);
    const edge = p * (1 + 2 * s) - s;
    return clamp01((edge - k + s) / (2 * s));
  }

  // ==========================================================================
  // progress
  // ==========================================================================
  /* The duration of the transition can be given in seconds or beats. in strokes
     is given, the BPM from the tempo engine is used; so the transition to music
     sits. */
  function durationSeconds(cfg, bpm) {
    const tr = (cfg && cfg.transition) || {};
    const d = tr.duration == null ? 0.6 : tr.duration;
    if (tr.unit === 'beats') {
      const b = bpm > 0 ? bpm : 120;
      return Math.max(0.02, (d * 60) / b);
    }
    return Math.max(0.02, d);
  }

  function easeOf(id) {
    return EASINGS[id] || EASINGS.smooth;
  }

  // ==========================================================================
  // combiner
  // ==========================================================================
  class Compositor {
    constructor() {
      this.maskCanvas = null;
      this.maskCtx = null;
      this.maskData = null;
      this._sig = '';
    }

    /* Reduces two frames into one.

       ctx — target 2D context
       from,to — source canvases (outgoing and incoming scene)
       W,H — target size
       type — pass ID
       progress — 0..1 (comes with anti-aliasing APPLIED)
       opts — pass's own parameters */
    compose(ctx, from, to, W, H, type, progress, opts) {
      const def = TRANSITIONS[type] || TRANSITIONS.crossfade;
      const p = clamp01(progress);
      const o = opts || {};

      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      ctx.clearRect(0, 0, W, H);

      if (def.draw === 'zoom') return this._zoom(ctx, from, to, W, H, p, o);
      if (def.draw === 'push') return this._slide(ctx, from, to, W, H, p, o, true);
      if (def.draw === 'slide') return this._slide(ctx, from, to, W, H, p, o, false);
      if (def.draw === 'flash') return this._flash(ctx, from, to, W, H, p, o);
      if (def.draw === 'blur') return this._blur(ctx, from, to, W, H, p, o);
      if (type === 'crossfade' || type === 'cut') {
        if (type === 'cut') {
          const showTo = p >= 1;
          if (!showTo && from) ctx.drawImage(from, 0, 0, W, H);
          else if (showTo && to) ctx.drawImage(to, 0, 0, W, H);
          ctx.restore();
          return;
        }
        if (o.blackoutDirection === 'out') {
          ctx.globalAlpha = 1 - p;
          if (from) ctx.drawImage(from, 0, 0, W, H);
          if (to) {
            ctx.globalAlpha = p;
            ctx.drawImage(to, 0, 0, W, H);
          }
          ctx.restore();
          return;
        }
        if (o.blackoutDirection === 'in') {
          if (from) {
            ctx.globalAlpha = 1 - p;
            ctx.drawImage(from, 0, 0, W, H);
          }
          ctx.globalAlpha = p;
          if (to) ctx.drawImage(to, 0, 0, W, H);
          ctx.restore();
          return;
        }
        if (from) ctx.drawImage(from, 0, 0, W, H);
        ctx.globalAlpha = p;
        if (to) ctx.drawImage(to, 0, 0, W, H);
        ctx.restore();
        return;
      }

      // On switching to blackout (blackoutDirection === 'out'):
      // The incoming scene is transparent or black. With standard masking,
      // When 'to' is masked and drawn over 'from', if 'to' is transparent, 'from' is not displayed at all.
      // It would not be erased and the scene would remain at full brightness until the time ran out and suddenly cut off.
      // Here the mask erodes/erases the 'from' scene with 'destination-out';
      // If there is, 'to' is printed as the background ('destination-over').
      if (o.blackoutDirection === 'out') {
        this._buildMask(def, W, H, p, o, from);
        if (from) ctx.drawImage(from, 0, 0, W, H);
        ctx.save();
        ctx.globalCompositeOperation = 'destination-out';
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(this.maskCanvas, 0, 0, W, H);
        ctx.restore();
        if (to) {
          ctx.save();
          ctx.globalCompositeOperation = 'destination-over';
          ctx.drawImage(to, 0, 0, W, H);
          ctx.restore();
        }
        ctx.restore();
        return;
      }

      // Masked transitions: the mask is generated at low resolution and enlarged.
      // The scale enlargement is not visible because the edges are already soft.
      this._buildMask(def, W, H, p, o, from);
      if (from) ctx.drawImage(from, 0, 0, W, H);
      ctx.save();
      ctx.globalCompositeOperation = 'source-over';
      // Clip the incoming scene using the mask.
      const tmp = this._tmp(W, H);
      const tc = tmp.getContext('2d');
      tc.setTransform(1, 0, 0, 1, 0, 0);
      tc.globalCompositeOperation = 'source-over';
      tc.clearRect(0, 0, W, H);
      if (to) tc.drawImage(to, 0, 0, W, H);
      tc.globalCompositeOperation = 'destination-in';
      tc.imageSmoothingEnabled = true;
      tc.drawImage(this.maskCanvas, 0, 0, W, H);
      tc.globalCompositeOperation = 'source-over';
      ctx.drawImage(tmp, 0, 0);
      ctx.restore();
      ctx.restore();
    }

    _tmp(W, H) {
      if (!this._tmpCanvas || this._tmpCanvas.width !== W || this._tmpCanvas.height !== H) {
        this._tmpCanvas = document.createElement('canvas');
        this._tmpCanvas.width = W;
        this._tmpCanvas.height = H;
      }
      return this._tmpCanvas;
    }

    _buildMask(def, W, H, p, o, from) {
      const MW = 160;
      const MH = Math.max(2, Math.round((MW * H) / Math.max(1, W)));
      if (!this.maskCanvas || this.maskCanvas.width !== MW || this.maskCanvas.height !== MH) {
        this.maskCanvas = document.createElement('canvas');
        this.maskCanvas.width = MW;
        this.maskCanvas.height = MH;
        this.maskCtx = this.maskCanvas.getContext('2d');
        this.maskData = this.maskCtx.createImageData(MW, MH);
      }
      /* Reduce and read the outgoing frame for brightness deletion.

         Using raw brightness directly as a delete key will not work:
         The brightness of most scenes falls within a narrow range (e.g. a dark
         0.04-0.35 in the scene), then the wipe is in most of the progression
         does nothing. Therefore, the brightness depends on the range of the SQUARE.
         is normalized—erasure permeates throughout each scene. */
      let luma = null;
      let lumaLo = 0;
      let lumaHi = 1;
      if (def.usesLuma && from) {
        const lc = this._lumaCanvas(MW, MH);
        const lctx = lc.getContext('2d', { willReadFrequently: true });
        lctx.clearRect(0, 0, MW, MH);
        lctx.drawImage(from, 0, 0, MW, MH);
        luma = lctx.getImageData(0, 0, MW, MH).data;
        lumaLo = 1;
        lumaHi = 0;
        for (let i = 0; i < luma.length; i += 4) {
          const l = (luma[i] * 0.299 + luma[i + 1] * 0.587 + luma[i + 2] * 0.114) / 255;
          if (l < lumaLo) lumaLo = l;
          if (l > lumaHi) lumaHi = l;
        }
        if (lumaHi - lumaLo < 1e-3) { lumaLo = 0; lumaHi = 1; }
      }
      const d = this.maskData.data;
      const soft = o.softness == null ? 0.12 : o.softness;
      for (let y = 0; y < MH; y++) {
        const v = (y + 0.5) / MH;
        for (let x = 0; x < MW; x++) {
          const u = (x + 0.5) / MW;
          let m;
          if (luma) {
            const i = (y * MW + x) * 4;
            const l = (luma[i] * 0.299 + luma[i + 1] * 0.587 + luma[i + 2] * 0.114) / 255;
            // Dark areas fade first (standard brightness erase)
            m = softEdge((l - lumaLo) / (lumaHi - lumaLo), p, soft);
          } else {
            m = def.mask(u, v, p, o);
          }
          const off = (y * MW + x) * 4;
          d[off] = 255; d[off + 1] = 255; d[off + 2] = 255;
          d[off + 3] = clamp01(m) * 255;
        }
      }
      this.maskCtx.putImageData(this.maskData, 0, 0);
    }

    _lumaCanvas(W, H) {
      if (!this._luma || this._luma.width !== W || this._luma.height !== H) {
        this._luma = document.createElement('canvas');
        this._luma.width = W;
        this._luma.height = H;
      }
      return this._luma;
    }

    _zoom(ctx, from, to, W, H, p, o) {
      const amt = o.amount == null ? 0.7 : o.amount;
      // The departing scene grows towards the viewer and disappears, the coming comes from afar.
      if (from) {
        const k = 1 + p * amt;
        ctx.globalAlpha = 1 - p;
        ctx.drawImage(from, W / 2 - (W * k) / 2, H / 2 - (H * k) / 2, W * k, H * k);
      }
      if (to) {
        const k = 1 - (1 - p) * amt * 0.5;
        ctx.globalAlpha = p;
        ctx.drawImage(to, W / 2 - (W * k) / 2, H / 2 - (H * k) / 2, W * k, H * k);
      }
      ctx.restore();
    }

    _slide(ctx, from, to, W, H, p, o, push) {
      const a = ((o.angle == null ? 0 : o.angle) % 1) * Math.PI * 2;
      const dx = Math.cos(a) * W;
      const dy = Math.sin(a) * H;
      ctx.globalAlpha = 1;
      if (from) {
        if (push || o.blackoutDirection === 'out') ctx.drawImage(from, -dx * p, -dy * p, W, H);
        else ctx.drawImage(from, 0, 0, W, H);
      }
      if (to) ctx.drawImage(to, dx * (1 - p), dy * (1 - p), W, H);
      ctx.restore();
    }

    _flash(ctx, from, to, W, H, p, o) {
      const src = p < 0.5 ? from : to;
      if (src) ctx.drawImage(src, 0, 0, W, H);
      // Triangular envelope: peak in the middle
      const k = (1 - Math.abs(p * 2 - 1)) * (o.color == null ? 0.9 : o.color);
      if (k > 0.001) {
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = 'rgba(255,255,255,' + k.toFixed(3) + ')';
        ctx.fillRect(0, 0, W, H);
      }
      ctx.restore();
    }

    _blur(ctx, from, to, W, H, p) {
      // Most blurry in the middle: as if two scenes were going out of focus and coming back in
      const k = (1 - Math.abs(p * 2 - 1)) * 18;
      ctx.filter = k > 0.2 ? 'blur(' + k.toFixed(1) + 'px)' : 'none';
      if (from) { ctx.globalAlpha = 1 - p; ctx.drawImage(from, 0, 0, W, H); }
      if (to) { ctx.globalAlpha = p; ctx.drawImage(to, 0, 0, W, H); }
      ctx.filter = 'none';
      ctx.restore();
    }

    dispose() {
      this.maskCanvas = null;
      this.maskCtx = null;
      this.maskData = null;
      this._tmpCanvas = null;
      this._luma = null;
    }
  }

  const api = {
    TRANSITIONS, TRANSITION_IDS, EASINGS, EASING_IDS,
    Compositor, durationSeconds, easeOf, softEdge, hash2,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.SVTransition = api;
})();
