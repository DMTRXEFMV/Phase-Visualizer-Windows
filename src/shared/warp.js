/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Output geometry: corner smoothing, mesh bending and edge blending mathematics.

   Projection mapping projects the image onto surfaces that are not a flat rectangle.
   to sit on: a sloping wall, a dome, a stage setting, or side by side.
   overlapping area of two projectors.

   This file has only MATHEMATICS — no canvas, no WebGL, no DOM. The reason is,
   things like homography solution and edge blending curve numerically.
   can be verified; tests/warp.test.js does this directly.

   IT IS NOT USED YET IN EXPORT. Here, in the past, "the same mathematics
   "Used for both offline export" in the live window and
   this was not correct: src/exporter/index.html loads this file but
   exporter.js doesn't call it at all. Therefore, the exported video is a
   will NOT match the live output mapped to the projector. The missing work is in #386. */
(function () {
  const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

  /* Homography (perspective transformation) solution.

     Finds the 3x3 matrix that leads the four source vertices to the four target vertices.
     This is what keeps the lines straight as you drag the corners —
     straight lines would be bent if simple linear interpolation were used,
     Which is not how a real projection behaves.

     The linear system with 8 unknowns is solved by Gauss elimination (h33 = 1
     taken). src and dst: [[x,y] x4], order top-left, top-right, bottom-right, bottom-left.
     Return: 9-element row-first array, null if unresolvable. */
  function homography(src, dst) {
    if (!src || !dst || src.length !== 4 || dst.length !== 4) return null;
    const A = [];
    const b = [];
    for (let i = 0; i < 4; i++) {
      const [x, y] = src[i];
      const [u, v] = dst[i];
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
      b.push(u);
      A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
      b.push(v);
    }
    const h = solve(A, b);
    if (!h) return null;
    return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
  }

  // Gaussian elimination with partial pivoting (more than enough for 8x8)
  function solve(A, b) {
    const n = b.length;
    const M = A.map((row, i) => row.concat([b[i]]));
    for (let col = 0; col < n; col++) {
      let piv = col;
      for (let r = col + 1; r < n; r++) {
        if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
      }
      if (Math.abs(M[piv][col]) < 1e-12) return null; // tekil
      const tmp = M[col]; M[col] = M[piv]; M[piv] = tmp;
      const p = M[col][col];
      for (let c = col; c <= n; c++) M[col][c] /= p;
      for (let r = 0; r < n; r++) {
        if (r === col) continue;
        const f = M[r][col];
        if (!f) continue;
        for (let c = col; c <= n; c++) M[r][c] -= f * M[col][c];
      }
    }
    return M.map((row) => row[n]);
  }

  // Convert point with homography
  function applyHomography(H, x, y) {
    if (!H) return [x, y];
    const w = H[6] * x + H[7] * y + H[8];
    if (Math.abs(w) < 1e-12) return [x, y];
    return [
      (H[0] * x + H[1] * y + H[2]) / w,
      (H[3] * x + H[4] * y + H[5]) / w,
    ];
  }

  /* Mesh bending: two cubic surfaces on a control point grid.

     Corner correction is only sufficient for planar surfaces. a cylindrical
     A column or a dome requires a grill. Catmull-Rom interpolation
     was chosen because it PASSES through control points — the user
     when you drag it the image goes right there, just like a B-spline
     It doesn't just get closer. */
  function catmullRom(p0, p1, p2, p3, t) {
    const t2 = t * t;
    const t3 = t2 * t;
    return 0.5 * (
      2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3
    );
  }

  /* Ghost checkpoint outside the grid.

     Copying the value to the edge (clamp) is wrong: Catmull-Rom is then a plain
     It makes even the ramp crooked and the identity grid ceases to be identity.
     Instead, the slope at the edge is extended linearly; so control
     When the points lie on a line, the curve is exactly that line. */
  function ghost(get, n, i) {
    if (i >= 0 && i <= n - 1) return get(i);
    if (i < 0) return 2 * get(0) - get(Math.min(1, n - 1));
    return 2 * get(n - 1) - get(Math.max(0, n - 2));
  }

  /* Surface point from grid.
       grid: { cols, rows, pts: Float32Array(cols*rows*2) } — in space 0..1
       u, v: 0..1
     Return: [x,y] */
  function meshPoint(grid, u, v) {
    const { cols, rows, pts } = grid;
    if (cols < 2 || rows < 2) return [u, v];
    const fx = clamp01(u) * (cols - 1);
    const fy = clamp01(v) * (rows - 1);
    const ix = Math.min(cols - 2, Math.floor(fx));
    const iy = Math.min(rows - 2, Math.floor(fy));
    const tx = fx - ix;
    const ty = fy - iy;
    const raw = (c, r, k) => pts[(r * cols + c) * 2 + k];
    // Row/column direction ghost points are generated by linear extension
    const cell = (c, r, k) =>
      ghost((rr) => ghost((cc) => raw(cc, rr, k), cols, c), rows, r);
    const out = [0, 0];
    for (let k = 0; k < 2; k++) {
      const col = [];
      for (let r = -1; r <= 2; r++) {
        col.push(catmullRom(
          cell(ix - 1, iy + r, k), cell(ix, iy + r, k),
          cell(ix + 1, iy + r, k), cell(ix + 2, iy + r, k), tx
        ));
      }
      out[k] = catmullRom(col[0], col[1], col[2], col[3], ty);
    }
    return out;
  }

  // Uniform grid (without bending this is identity transformation)
  function identityGrid(cols, rows) {
    const c = Math.max(2, cols | 0);
    const r = Math.max(2, rows | 0);
    const pts = new Float32Array(c * r * 2);
    for (let j = 0; j < r; j++) {
      for (let i = 0; i < c; i++) {
        pts[(j * c + i) * 2] = i / (c - 1);
        pts[(j * c + i) * 2 + 1] = j / (r - 1);
      }
    }
    return { cols: c, rows: r, pts };
  }

  /* Resize grid: control point keeping current shape
     changes the number. When user aligns to 3x3 and then switches to 5x5
     so that his work is not lost. */
  function resampleGrid(grid, cols, rows) {
    const out = identityGrid(cols, rows);
    if (!grid || grid.cols < 2 || grid.rows < 2) return out;
    for (let j = 0; j < out.rows; j++) {
      for (let i = 0; i < out.cols; i++) {
        const p = meshPoint(grid, i / (out.cols - 1), j / (out.rows - 1));
        out.pts[(j * out.cols + i) * 2] = p[0];
        out.pts[(j * out.cols + i) * 2 + 1] = p[1];
      }
    }
    return out;
  }

  /* Edge blending.

     When two projectors overlap, they both emit light in the overlapping band.
     The image brightens. Each projector has its own edge with a curve.
     it must darken; the SUM of the two curves must be 1 across the overlap, otherwise
     A light or dark band remains on the seam.

     pos: distance from edge to inside, 0..1 (0 = full edge)
     width: width of the blending band (0 = no blending)
     gamma: projector's light curve (1 = linear) */
  function edgeBlend(pos, width, gamma) {
    if (!(width > 0)) return 1;
    const x = clamp01(pos / width);
    if (x >= 1) return 1;
    const g = gamma > 0 ? gamma : 1;
    // Complementary pair: f(x) + f(1-x) = 1 (exactly in linear gamma)
    const s = x < 0.5
      ? 0.5 * Math.pow(2 * x, g)
      : 1 - 0.5 * Math.pow(2 * (1 - x), g);
    return clamp01(s);
  }

  // Blending of four edges into a single multiplier
  function blendAt(u, v, edges) {
    if (!edges) return 1;
    const g = edges.gamma == null ? 1 : edges.gamma;
    return (
      edgeBlend(u, edges.left || 0, g) *
      edgeBlend(1 - u, edges.right || 0, g) *
      edgeBlend(v, edges.top || 0, g) *
      edgeBlend(1 - v, edges.bottom || 0, g)
    );
  }

  /* Is the point inside the polygon (ray casting). For masks. */
  function pointInPolygon(x, y, poly) {
    if (!poly || poly.length < 3) return true;
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i];
      const [xj, yj] = poly[j];
      const hit = (yi > y) !== (yj > y) &&
        x < ((xj - xi) * (y - yi)) / ((yj - yi) || 1e-12) + xi;
      if (hit) inside = !inside;
    }
    return inside;
  }

  /* A default output definition. Each viewer window has its own
     carries the definition; If no field is given the mapping is the ID transformation and
     There is no measurable cost. */
  function defaultOutput() {
    return {
      enabled: false,
      corners: [[0, 0], [1, 0], [1, 1], [0, 1]],
      mesh: { cols: 2, rows: 2, pts: null }, // pts null = kimlik
      edges: { left: 0, right: 0, top: 0, bottom: 0, gamma: 1 },
      color: { brightness: 1, contrast: 1, gamma: 1, r: 1, g: 1, b: 1 },
      crop: { x: 0, y: 0, w: 1, h: 1 },
      masks: [],
      testPattern: 'none', // 'none' | 'grid' | 'cross' | 'bars' | 'circle'
    };
  }

  // Is an output definition identity? (so mapping is skipped entirely)
  function isIdentity(out) {
    if (!out || out.enabled === false) return true;
    const c = out.corners;
    if (c && (c[0][0] !== 0 || c[0][1] !== 0 || c[1][0] !== 1 || c[1][1] !== 0 ||
      c[2][0] !== 1 || c[2][1] !== 1 || c[3][0] !== 0 || c[3][1] !== 1)) return false;
    const m = out.mesh;
    if (m && m.pts) {
      const id = identityGrid(m.cols, m.rows);
      for (let i = 0; i < id.pts.length; i++) {
        if (Math.abs(id.pts[i] - m.pts[i]) > 1e-6) return false;
      }
    }
    const e = out.edges || {};
    if (e.left || e.right || e.top || e.bottom) return false;
    const col = out.color || {};
    for (const k of ['brightness', 'contrast', 'gamma', 'r', 'g', 'b']) {
      if (col[k] != null && Math.abs(col[k] - 1) > 1e-6) return false;
    }
    const cr = out.crop || {};
    if ((cr.x || 0) !== 0 || (cr.y || 0) !== 0 ||
      (cr.w == null ? 1 : cr.w) !== 1 || (cr.h == null ? 1 : cr.h) !== 1) return false;
    if (out.masks && out.masks.length) return false;
    if (out.testPattern && out.testPattern !== 'none') return false;
    return true;
  }

  const api = {
    homography, applyHomography, solve,
    catmullRom, meshPoint, identityGrid, resampleGrid,
    edgeBlend, blendAt, pointInPolygon,
    defaultOutput, isIdentity,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.SVWarp = api;
})();
