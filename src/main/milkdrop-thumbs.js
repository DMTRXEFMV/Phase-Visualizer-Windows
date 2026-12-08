/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* MILKDROP THUMMONS (#575).

   The list was just names; Finding one of the hundreds of presets with its appearance
   It was impossible. Each preset is drawn once in a small, hidden window and
   stored in user data (`milkdrop-thumbs/<key>.webp`). this
   module not connected to Electron: plotter is a parameter, tests are real
   running with folders.

   RECIPE (measured, 200 presets with seeds from the corpus):
     - Starting from the BLACK BUMPER. Starting with a fixed seed image
       (built-in preset 45 frames, then hard pass) black thumbnails
       He just reduced it from 20 to 18 — correcting four and breaking two — and got the job done.
       45% extended it; Worse, the seed itself draws colors that are completely different.
       It was entering the thumbnail of the presets. Clip art preset OWN
       It must show what it produces.
     - 60 FRAMES, 1/30 sec per frame (two seconds of sample audio). 90 square black
       increased from 18 to 20, 150 frames to 22 (some presets fade over time);
       duration 259 → 350 → 538 ms (median).
     - 640x360 is DRAWN and reduced to 256x144. Compared to 320x180, the time is almost
       same (median 250 ms / 259 ms: work per frame in JS, not pixel),
       but width-dependent details (fine waves, shapes) are real
       like in size. WebP ~3.6 KB.
   Each job is in a NEW engine instance (leaving the context `dispose`): previous
   no state is carried over from the job, the same preset is drawn after whatever preset
   Draw the same bytes (measured: 8/8).

   KEY depends on the context: summary of the prescription + source of the preset + desired
   signature of tissues. FILES loaded by the recipe summary drawing page
   bytes: old thumbnails when engine changed (like #580, #567)
   automatically invalid — a manually incremented version number would be forgotten.
   When the preset changes, the key changes and is redrawn; with the same content
   The two presets share a single thumbnail. */
const crypto = require('crypto');
const fs = require('./phase-files').fs;
const path = require('path');
const tex = require('./milkdrop-textures');

const RECIPE = Object.freeze({
  renderW: 640,
  renderH: 360,
  frames: 60,
  fps: 30,
  thumbW: 256,
  thumbH: 144,
  quality: 0.8,
  // If the texture does not arrive within this time, the job fails: the image should not be kept up with the speed of the disk.
  textureWaitMs: 8000,
});

/* The files loaded by the drawing page, respectively. `src/thumbs/index.html`
   it loads the same scripts in the same order (testing checks for equality). */
const PAGE_FILES = Object.freeze([
  'src/thumbs/index.html',
  'src/shared/milkdrop.js',
  'src/shared/milkdrop-audio.js',
  'src/shared/milkdrop-hlsl.js',
  'src/shared/milkdrop-shader.js',
  'src/visualizer/modes/milkdrop.js',
  'src/shared/demo-audio.js',
  'src/thumbs/thumbs.js',
]);

const KEY_RE = /^[0-9a-f]{40}$/;
const sha1 = (s) => crypto.createHash('sha1').update(s).digest('hex');

/* Summary of the recipe: constants + files of the page. In packaged application
   The files are in asar; Electron's `fs` reads them too. */
function recipeHash(root) {
  const h = crypto.createHash('sha1');
  h.update(JSON.stringify(RECIPE));
  for (const rel of PAGE_FILES) {
    h.update('\n' + rel + '\n');
    h.update(fs.readFileSync(path.join(root, rel)));
  }
  return h.digest('hex');
}

/* The signature of the textures that affect the appearance of the preset. `lib`: one per request
   prepared once { names (ordered, list that the engine sees), stamp(name) →
   "size:change" or "-" }. The desired texture with the name is resolved as in the engine
   (without extension, case-free, FIRST match in the list);
   Since the `randNN` slot selects from the entire list, the signature of the preset that uses it
   It carries the entire list. The signature of the preset that does not require texture is empty. */
function textureSig(source, lib) {
  const want = tex.userSamplers(source);
  const names = (lib && Array.isArray(lib.names)) ? lib.names : [];
  const stamp = (n) => (lib && typeof lib.stamp === 'function' ? lib.stamp(n) : '-');
  const stemOf = (f) => { const d = f.lastIndexOf('.'); return (d < 0 ? f : f.slice(0, d)).toLowerCase(); };
  const parts = [];
  for (const base of Array.from(want.names).sort()) {
    const f = names.find((x) => stemOf(x) === base) || '';
    parts.push(base + '=' + (f ? f + '@' + stamp(f) : '-'));
  }
  if (want.rand) parts.push('*=' + names.map((f) => f + '@' + stamp(f)).join(','));
  return parts.join(';');
}

function keyOf(recipe, source, texSig) {
  return sha1(String(recipe || '') + '\n' + String(texSig || '') + '\n' + String(source || ''));
}

const fileOf = (dir, key) => path.join(dir, key + '.webp');

/* No half files left: first temporary name, then rename. */
function writeAtomic(file, buf) {
  const tmp = file + '.' + process.pid + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, buf);
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* otherwise it doesn't exist anyway */ }
    throw e;
  }
}

/* `sv-thumb://t/<key>.webp` → file. Only 40 digit hexadecimal
   key and this folder alone: the address is not a path, the file system to the page
   It doesn't open. */
function fileForUrl(dir, url) {
  let u;
  try { u = new URL(String(url || '')); } catch { return null; }
  if (u.protocol !== 'sv-thumb:') return null;
  const m = /^\/([0-9a-f]{40})\.webp$/.exec(u.pathname || '');
  if (!m) return null;
  return fileOf(dir, m[1]);
}

/* TAIL. One job at a time; The last requested party comes first (on the panel
   visible cells first), the same key is drawn once and each pending
   ID is reported. Oldest requests are dropped when the queue limit is exceeded
   (panel wants to redo what appears). The failed key is one in this session.
   not tried yet.
     render(job) → Promise<Buffer|null|{ stale: true }>
       `stale`: key aged while waiting for job (e.g. textures changed) — failed
       It is not counted, those who are waiting are told "request again".
     onReady(id, key, ok, stale) */
class ThumbQueue {
  constructor(opts) {
    const o = opts || {};
    this.dir = o.dir;
    this.render = o.render;
    this.onReady = typeof o.onReady === 'function' ? o.onReady : () => {};
    this.max = o.max || 800;
    this.queue = [];
    this.byKey = new Map();
    this.failed = new Set();
    this.running = null;
    this.rendered = 0;
  }

  file(key) { return fileOf(this.dir, key); }

  has(key) {
    try { return fs.statSync(this.file(key)).isFile(); } catch { return false; }
  }

  /* items: [{ id, key, source }]. Return: ready { id: key } —
     failures '' with. The rest will come with `onReady`. */
  request(items) {
    const ready = {};
    const batch = [];
    const inBatch = new Set();
    for (const it of Array.isArray(items) ? items : []) {
      if (!it || typeof it.id !== 'string' || !KEY_RE.test(String(it.key || ''))) continue;
      if (this.has(it.key)) { ready[it.id] = it.key; continue; }
      if (this.failed.has(it.key)) { ready[it.id] = ''; continue; }
      let job = this.byKey.get(it.key);
      if (!job) {
        job = { key: it.key, source: String(it.source || ''), ids: new Set() };
        this.byKey.set(it.key, job);
      }
      job.ids.add(it.id);
      if (job !== this.running && !inBatch.has(job)) { inBatch.add(job); batch.push(job); }
    }
    this.queue = batch.concat(this.queue.filter((j) => !inBatch.has(j)));
    while (this.queue.length > this.max) this.byKey.delete(this.queue.pop().key);
    this._pump();
    return ready;
  }

  pending() { return this.queue.length + (this.running ? 1 : 0); }

  // Pending jobs are released (panel closed); ongoing work gets its own results
  clear() {
    for (const j of this.queue) this.byKey.delete(j.key);
    this.queue = [];
  }

  async _pump() {
    if (this.running || !this.queue.length) return;
    const job = this.queue.shift();
    this.running = job;
    let res = null;
    try { res = await this.render(job); } catch { res = null; }
    const stale = !!(res && res.stale === true);
    let ok = false;
    if (!stale && res && res.length) {
      try { writeAtomic(this.file(job.key), res); ok = true; } catch { ok = false; }
    }
    if (ok) this.rendered++;
    else if (!stale) this.failed.add(job.key);
    this.byKey.delete(job.key);
    this.running = null;
    for (const id of job.ids) {
      try { this.onReady(id, ok ? job.key : '', ok, stale); } catch { /* listener error do not stop the queue */ }
    }
    this._pump();
  }
}

/* NO MORE CLEANING. Files that do not have a key to any of today's presets
   (deleted or changed presets, old recipe) and unfinished temporary
   files are deleted. Once per session, in the background. `before`: alone
   files written before this moment — an insertion added when calculating the keys
   The new thumbnail of the preset is not in the list, but not anymore. */
function prune(dir, liveKeys, before) {
  let names;
  try { names = fs.readdirSync(dir); } catch { return { removed: 0, kept: 0 }; }
  const limit = typeof before === 'number' ? before : Infinity;
  let removed = 0;
  let kept = 0;
  for (const n of names) {
    const m = /^([0-9a-f]{40})\.webp$/.exec(n);
    if (m && liveKeys.has(m[1])) { kept++; continue; }
    if (!m && !/\.tmp$/.test(n)) continue; // Leave files not owned by this cache untouched.
    const file = path.join(dir, n);
    try {
      if (fs.statSync(file).mtimeMs >= limit) { kept++; continue; }
      fs.unlinkSync(file);
      removed++;
    } catch { /* locked or gone: next session */ }
  }
  return { removed, kept };
}

module.exports = {
  RECIPE, PAGE_FILES, KEY_RE, recipeHash, textureSig, keyOf, writeAtomic, fileForUrl, ThumbQueue, prune,
};
