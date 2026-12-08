/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Shared deterministic MilkDrop corpus selection for rendering and switching benchmarks. Both tools must measure the same presets. Preserve the existing arithmetic: s * 1103515245 exceeds 2^53 and rounds as floating point. Correcting that generator would select a different 900-preset sample and invalidate comparisons with published runs. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

/* limit selects the first N alphabetically for a quick biased trial; sample selects a seeded subset. With neither option, use the full deduplicated corpus. */
function listPresets(dir, opts) {
  const limit = (opts && opts.limit) || 0;
  const sample = (opts && opts.sample) || 0;
  const out = [];
  const walk = (d) => {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.toLowerCase().endsWith('.milk')) out.push(p);
    }
  };
  walk(dir);
  out.sort();
  // Do not measure the same preset twice; distributions may contain nested copies.
  const seen = new Set();
  const uniq = [];
  for (const p of out) {
    let h;
    try { h = crypto.createHash('sha1').update(fs.readFileSync(p)).digest('hex'); }
    catch (e) { continue; }
    if (seen.has(h)) continue;
    seen.add(h);
    uniq.push(p);
  }
  if (limit) return uniq.slice(0, limit);
  /* Use a fixed seeded sample for comparable runs. Alphabetical limits overrepresent adjacent presets by the same author; rendering all 10,000 presets would take hours. */
  if (sample && sample < uniq.length) {
    let s = 20260908;
    const rnd = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
    const a = uniq.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      const t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a.slice(0, sample).sort();
  }
  return uniq;
}

module.exports = { listPresets };
