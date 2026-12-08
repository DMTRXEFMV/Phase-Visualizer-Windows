/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Pixel aspect ratio correction — “kurtosis” removal.
 *
 * ASK
 * A display's reported resolution and its physical shape do not always match.
 * Unless a panel reporting 1920x1080 is actually 16:9 (bar type panels,
 * LED walls, projectors with anamorphic lenses, forced compressed mode
 * televisions) appears as a CIRCLE ELLIPSE in that panel. square rectangle,
 * The logo appears dented and the text appears flat. The operating system doesn't know this, neither does the application.
 * cannot see by itself: the window is 1920x1080, the rest is behind the glass.
 *
 * PHYSICAL SIZE: PAR (pixel aspect ratio)
 * The ratio of the physical width of a single pixel to its height.
 *
 * PAR = (panel_width / number_columns) / (panel_height / number_rows)
 *
 * PAR = 1 square pixel, no correction required
 * PAR > 1 pixels width-wide; image appears FLAT (squashed vertically)
 * PAR < 1 pixels tall; the image appears STRETCHED
 *
 * All input paths (hand measurement, known aspect ratio, circle on screen)
 * slider until it rounds) down to a single PAR number. The setting itself
 * one; There are several ways to enter.
 *
 * SOLUTION: CHANGE LOGICAL CANVAS, STRETCH THE IMAGE
 * Enlarges a ready frame and crops it to fit the screen; shrink black tape
 * leaves. Both are lost. Instead, the scene depends on the PHYSICAL SHAPE OF THE PANEL.
 * drawn on a canvas of equal proportions of square pixels; o canvas frame buffer
 * linearly compressed. The panel's own skewness prevents compression
 * takes and the circle comes out round.
 *
 * boolean_ratio = (frame_width * PAR) / frame_height
 *
 * No clipping, no banding, no bleed. Background, visualizer, logo, text and
 * visual objects are all drawn in the SAME logical space
 * adjust it all at once — no need to pre-stretch each image separately.
 *
 * RELATIONSHIP WITH PROJECTION MAPPING (src/shared/warp.js)
 * They are two separate things and work together. Mapping is not flat
 * To sit on the SURFACE; The correction here is to change the PIXEL geometry of the panel.
 * repairs. The mapping coordinates are normalized (0..1) and
 * since the compression here is linear, the two compose cleanly:
 * An installed corner calibration will not move when the correction is turned on.
 *
 * WHERE IS IT APPLIED?
 * Correction is a property of the PHYSICAL OUTPUT, not the SCENE. So it's just
 * applied to the visualizer window on that screen; to the exported video,
 * does not apply to broadcast, web overlay and shared texture — they are separate
 * It would be viewed on the screens and there would be correction disorder.
 *
 * This file has only MATHEMATICS: no canvas, DOM, WebGL. reason
 * Same as in warp.js — be numerically verifiable (tests/aspect.test.js)
 * and use the same rule in both the live window and the preview of the panel. */
(function () {
  /* PAR limits. The range 0.25..4 greatly covers every panel actually encountered.
     coverage (most extreme anamorphic lenses are around 2x). A wider range
     It wouldn't be a fix, it would be a user accidentally messing up the setting. */
  const MIN_PAR = 0.25;
  const MAX_PAR = 4;

  /* Resolution budget.
     Since the logical canvas is different from the frame, the number of pixels is also
     changes; This is directly reflected in the frame rate. There are three behaviors:

     quality No axis falls below the frame; top in correction direction
                  sampling is done. Number of pixels max(PAR, 1/PAR) cat.
     balanced Divides two axes by the geometric mean; number of pixels by frame
                  remains exactly the same.
     performance Minimizes the number of pixels.

     DEFAULT REASON 'quality':
     In the initial design, 'balanced' was the default, so that "correction would be free". this
     It was wrong and it shows in the numbers. On a real stage screen with PAR 1.68
     For a 1920x1080 frame, it produces a balanced 2489x833: draw 833 lines VERTICALLY
     stretches to 1080 rows of the panel. Actual resolution the panel can display
     goes to waste and this softening is seen on a big stage screen. if quality
     Produces 3226x1080 — upsampling horizontally, verbatim vertically; on no axis
     No demonstrable loss of resolution. Its cost is 1.68 times pixels and
     can be seen: the interface writes the cost, power.renderScale is already escaped
     It is the gate. The right thing to do is to be openly expensive rather than tone it down silently. */
  const QUALITIES = ['quality', 'balanced', 'performance'];
  const DEFAULT_QUALITY = 'quality';

  /* Pixel ceiling. The multiplication when PAR is at the edge (4) and the panel is already 4K is real
     would be a cause of frostbite; The user requested this because the quality mode was selected
     does not count. When hitting the ceiling, both axes are reduced, preserving the ratio:
     the image remains TRUE, it just softens. */
  const MAX_LOGICAL_PIXELS = 3840 * 2160 * 2;

  // Calibration pattern — for non-measurer user to adjust by eye
  const PATTERNS = ['none', 'circle', 'square', 'grid'];

  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const num = (v, def) => (Number.isFinite(Number(v)) ? Number(v) : def);

  /* A default fix definition. Closed and id: if no field is given
     There is no measurable cost. */
  function defaultOutput() {
    return {
      enabled: false,
      par: 1,
      quality: DEFAULT_QUALITY,
      pattern: 'none',
    };
  }

  /* It secures the incoming definition. Configuration file manually
     can be edited and the resulting number goes directly to the canvas size;
     NaN or 0 would corrupt the window, not a frame. */
  function normalize(def) {
    const d = def && typeof def === 'object' ? def : {};
    return {
      enabled: d.enabled === true,
      par: clamp(num(d.par, 1), MIN_PAR, MAX_PAR),
      quality: QUALITIES.indexOf(d.quality) >= 0 ? d.quality : DEFAULT_QUALITY,
      pattern: PATTERNS.indexOf(d.pattern) >= 0 ? d.pattern : 'none',
    };
  }

  /* Does the fix actually do anything? If not, the caller completes the entire phase.
     horses. Threshold 1e-4: a PAR difference less than half a pixel even at 4K
     It stays below, so it can't be seen, but it costs money to resample. */
  function isIdentity(def) {
    const d = normalize(def);
    if (!d.enabled) return true;
    if (d.pattern !== 'none') return false;
    return Math.abs(d.par - 1) < 1e-4;
  }

  // ------------------------------------------------------------ PAR bulma

  /* from the measured panel size. Unit does not matter (mm, cm, inch) — ratio
     Since it is taken, the unit simplifies; as long as they are the same. */
  function parFromPhysical(frameW, frameH, physW, physH) {
    const fw = num(frameW, 0);
    const fh = num(frameH, 0);
    const pw = num(physW, 0);
    const ph = num(physH, 0);
    if (fw <= 0 || fh <= 0 || pw <= 0 || ph <= 0) return 1;
    return clamp((pw / fw) / (ph / fh), MIN_PAR, MAX_PAR);
  }

  /* From the actual known aspect ratio (e.g. "21:9 panel but it's driving 1920x1080").
     The shape of the panel is the target ratio, the shape of the frame is the source ratio; PAR of both
     section. */
  function parFromAspect(frameW, frameH, targetW, targetH) {
    const fw = num(frameW, 0);
    const fh = num(frameH, 0);
    const tw = num(targetW, 0);
    const th = num(targetH, 0);
    if (fw <= 0 || fh <= 0 || tw <= 0 || th <= 0) return 1;
    return clamp((tw / th) / (fw / fh), MIN_PAR, MAX_PAR);
  }

  /* From the calibration pattern. The user sees a circle on the screen and draws it with a ruler or
     With his eyes he says "width is X, height is Y"; ratio if the circle is NOT round
     It gives PAR directly. This is the real way for the user who cannot measure. */
  function parFromCircle(measuredW, measuredH) {
    const w = num(measuredW, 0);
    const h = num(measuredH, 0);
    if (w <= 0 || h <= 0) return 1;
    return clamp(w / h, MIN_PAR, MAX_PAR);
  }

  /* From the compensation REACHED by the user. Someone with flatness usually looks for a solution.
     It can be found by stretching an image in another program and uploading it that way; he is tense
     the file has actually already measured the PAR. A shape that should be round
     If it turned it into an ellipse with an aspect ratio of 0.6, the panel would be 1/0.6 in vertical.
     It means crushing.

     parFromCircle takes the shape seen on the SCREEN, which is the compensation at the SOURCE;
     The two are opposites of each other. The reason they are separate functions is that the user
     It's easy to confuse which one you're measuring. */
  function parFromStretchedSource(sourceW, sourceH) {
    const w = num(sourceW, 0);
    const h = num(sourceH, 0);
    if (w <= 0 || h <= 0) return 1;
    return clamp(h / w, MIN_PAR, MAX_PAR);
  }

  /* Converts PAR to a human-readable ratio ("4:3" instead of "1.33").
     For display only; Raw numbers are used in the calculation. */
  function ratioText(par, maxDen) {
    const p = clamp(num(par, 1), MIN_PAR, MAX_PAR);
    const limit = Math.max(2, (maxDen | 0) || 64);
    let bestN = 1;
    let bestD = 1;
    let bestErr = Infinity;
    for (let d = 1; d <= limit; d++) {
      const n = Math.round(p * d);
      if (n < 1) continue;
      const err = Math.abs(p - n / d);
      if (err < bestErr - 1e-12) {
        bestErr = err;
        bestN = n;
        bestD = d;
      }
      if (bestErr < 1e-9) break;
    }
    return bestN + ':' + bestD;
  }

  // -------------------------------------------------- logical canvas size

  /* Core of the fix: frame buffer is this size, WHICH size is the scene
     should it be drawn?

     The only condition is that the ratio of the logical canvas is equal to the physical ratio of the panel
     is: logical_rate = (fw * PAR) / fh
     There are infinite dimensions that provide this ratio; Quality mode makes the selection among them.

     The rotation also carries the compression factors: scaleX/scaleY, the logical canvas'
     coefficients to be multiplied to fit the frame. One is always less than 1 or
     is also equal to; They cannot be larger than both, otherwise the image would overflow. */
  function renderSize(frameW, frameH, def) {
    const fw = Math.max(2, Math.round(num(frameW, 2)));
    const fh = Math.max(2, Math.round(num(frameH, 2)));
    const d = normalize(def);

    if (isIdentity(d)) {
      return { w: fw, h: fh, scaleX: 1, scaleY: 1, par: d.par, pixelRatio: 1, capped: false };
    }

    const par = d.par;
    let w;
    let h;

    if (d.quality === 'quality') {
      /* Do not reduce any axis: increase the axis that needs correction. */
      if (par >= 1) { w = Math.round(fw * par); h = fh; }
      else { w = fw; h = Math.round(fh / par); }
    } else if (d.quality === 'performance') {
      /* Let neither axis grow: make the other axis smaller. Same ratio, least pixels. */
      if (par >= 1) { w = fw; h = Math.round(fh / par); }
      else { w = Math.round(fw * par); h = fh; }
    } else {
      /* Balanced: geometric middle. The number of pixels remains the same as the frame, because
         (fw*k) * (fh/k) = fw*fh — growth and contraction cancel each other out. */
      const k = Math.sqrt(par);
      w = Math.round(fw * k);
      h = Math.round(fh / k);
    }

    w = Math.max(2, w);
    h = Math.max(2, h);

    /* Ceiling inspection. In order not to disturb the ratio, BOTH axes should be adjusted with the same coefficient.
       is reduced — reducing a single axis would break the correction itself. */
    let capped = false;
    const total = w * h;
    if (total > MAX_LOGICAL_PIXELS) {
      const k = Math.sqrt(MAX_LOGICAL_PIXELS / total);
      w = Math.max(2, Math.round(w * k));
      h = Math.max(2, Math.round(h * k));
      capped = true;
    }

    return {
      w,
      h,
      scaleX: fw / w,
      scaleY: fh / h,
      par,
      pixelRatio: (w * h) / (fw * fh),
      capped,
    };
  }

  /* Cost per frame of correction — how many pixels of the frame will be drawn.
     Separate interface to show this: before user selects "quality" mode
     must see the price. */
  function pixelCost(frameW, frameH, def) {
    return renderSize(frameW, frameH, def).pixelRatio;
  }

  /* WHEN Correction is ON a circle appears really round on the screen
     it didn't come out. Hash function: a shape drawn 1:1 on the logical canvas
     Returns the physical aspect ratio, returning 1 if true. That's the whole point of the test —
     It measures the result THAT THE EYE WILL SEE, not the size formula. */
  function shapeOnScreen(frameW, frameH, def) {
    const r = renderSize(frameW, frameH, def);
    const d = normalize(def);
    /* Logical 1x1 frame -> scaleX x scaleY in frame -> transverse with PAR in panel
       gets tense.

       PAR is multiplied UNCONDITIONALLY here. The distortion of the panel is a physical fact;
       turning off the setting does not change the geometry behind the glass, it just
       gives up compensation. (In my first article, par=1 was set when it was off and the function
       it said "correction off -> everything is round"; hash function
       Since he was wrong, the test didn't prove anything.) */
    return (r.scaleX * d.par) / r.scaleY;
  }

  // -------------------------------------------- solution per screen

  /* Per screen or for all. The pattern in mapping (mapping.outputs)
     Same thing: 'default' if there is an ID-specific definition. So the user
     You can adjust one screen separately or apply the same correction to all of them.
     can give. */
  function resolve(root, displayId) {
    const r = root && typeof root === 'object' ? root : {};
    if (r.enabled === false) return defaultOutput();
    const outs = r.outputs && typeof r.outputs === 'object' ? r.outputs : {};
    const own = (displayId != null && outs[displayId]) || outs.default || null;
    if (!own) return defaultOutput();
    return normalize(own);
  }

  const api = {
    MIN_PAR, MAX_PAR, QUALITIES, DEFAULT_QUALITY, PATTERNS, MAX_LOGICAL_PIXELS,
    defaultOutput, normalize, isIdentity,
    parFromPhysical, parFromAspect, parFromCircle, parFromStretchedSource, ratioText,
    renderSize, pixelCost, shapeOnScreen, resolve,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.SVAspect = api;
})();
