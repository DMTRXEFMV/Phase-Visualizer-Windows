/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Studio preset repository (main process).

   Presets are kept in their own file under userData/presets/ —
   NOT in the settings file. Reason: settings.json on every configuration push
   (i.e. with every slider movement) it is rewritten from scratch; shader source there
   putting it makes the file unnecessarily larger and removes kilobytes of text with each drag.
   it would write it back to disk.

   The filename is derived from the preset ID and cannot go outside the directory.

   CACHE (#574). Beforehand, `list()` reads all files in each folder and
   was parsing and calling `list()` for each record. Measured (10,347 MilkDrops
   preset, 116 MB): `list()` 3.8 sec, tour main process of a single record ~2.4 sec
   It was locking. Now files are read once — in the background at startup
   (`warm`) — and save and delete update the cache in place. `list()` each
   in the call it only looks at the NAMES of the folder (milliseconds in 10 thousand names): manually
   The added or deleted file still appears. The file whose content has changed, followed by
   rereading on a `syncDisk` call (file watcher or MCP tour);
   open windows get the list without restarting. */

const fs = require('./phase-files').fs;
const path = require('path');
const { app } = require('electron');
const importPolicy = require('./phase-import-policy');

const MAX_PRESET_BYTES = 512 * 1024; // single preset upper limit (shader text)
const WRITE_BATCH = 50; // file written simultaneously in batch recording

let root = null; // test hook: `setDir`
/* ID: time + IN-PROCESS COUNTER + random. First alone time and
   It was a number between 0..65535; two IDs produced in the same millisecond
   It turned out to be the same with a probability of 1/65536. A collection of thousands of presets
   This is close to precision in transfer: one preset was overwritten by another
   (Package import testing in CI fell right into this). The meter is the same
   It makes repetition impossible in the process, random fragments between processes. */
let idSeq = 0;

function dir() {
  const d = root || path.join(app.getPath('userData'), 'presets');
  try { fs.mkdirSync(d, { recursive: true }); } catch { /* zaten var */ }
  return d;
}

// Identity-safe filename: letters/numbers/underscore/hyphen only.
// It prevents an external ID from leaving the directory with "..".
function safeName(id) {
  const s = String(id || '').replace(/[^A-Za-z0-9_-]/g, '');
  return s ? s.slice(0, 80) : null;
}

function fileFor(id) {
  const n = safeName(id);
  return n ? path.join(dir(), n + '.json') : null;
}

/* Order: last changed first, identity in equality. List in pages
   (shared/presets.js `compare`) is sorted with the same rule; change release
   When applied, both sides remain in the same order. */
function compare(a, b) {
  const d = (Number(b && b.updatedAt) || 0) - (Number(a && a.updatedAt) || 0);
  if (d) return d;
  const x = String(a && a.id);
  const y = String(b && b.id);
  return x < y ? -1 : x > y ? 1 : 0;
}

let byFile = null; // filename → preset
let sorted = null; // ordered list; null when changed
let warming = null;
/* Deleted while background reading is in progress: the name the read received BEFORE deleting
   It was setting up a cache from its list and could restore what was deleted. */
const droppedWhileWarming = new Set();
/* Saved while background reading is in progress: remember() cache not yet
   It was returning when there was none, while warm() was writing the list of names at the beginning of the reading.
   File remains on disk, until open windows are restarted
   he didn't see. */
const savedWhileWarming = new Map();
/* File stamp: mtime + size. When we write our own records, it creates the stamp;
   Only then is the file changed externally read again. the whole folder
   Stating in the round took the main process in 10 thousand presets. */
const stamps = new Map();
/* `list()` caches the new or deleted name but no one publishes it
   other windows remain in the old list. This is where change accumulates; `syncDisk`
   He takes it and cleans it. */
let queuedUpsert = [];
let queuedRemove = [];
let watchTimer = null;
let watcher = null;
const watchHints = new Set();

function names() {
  try { return fs.readdirSync(dir()).filter((f) => f.endsWith('.json')); } catch { return []; }
}

function parse(raw) {
  try {
    const p = importPolicy.validatePreset(JSON.parse(raw));
    return p && typeof p === 'object' && p.id ? p : null;
  } catch { return null; } // skipping corrupted file
}

function readOne(name) {
  try { return parse(require('./phase-files').get().read(path.join(dir(), name), 'utf-8', MAX_PRESET_BYTES)); } catch { return null; }
}

function ensure() {
  if (byFile) return;
  const map = new Map();
  for (const n of names()) {
    const p = readOne(n);
    if (p) map.set(n, p);
  }
  byFile = map;
  sorted = null;
}

/* Background reading at startup: initial `presets:list` request returns thousands of files
   It should read simultaneously and not hold the main process. Meanwhile a simultaneous `ensure()`
   If it has finished loading (e.g. a record at startup), its remains. */
function warm() {
  if (byFile) return Promise.resolve();
  if (warming) return warming;
  warming = (async () => {
    const map = new Map();
    const ns = names();
    const d = dir();
    for (let i = 0; i < ns.length; i += 64) {
      await Promise.all(ns.slice(i, i + 64).map(async (n) => {
        try {
          const p = parse(await require('./phase-files').get().readAsync(path.join(d, n), 'utf-8', MAX_PRESET_BYTES));
          if (p) map.set(n, p);
        } catch { /* skipping unreadable file */ }
      }));
    }
    for (const pair of savedWhileWarming) map.set(pair[0], pair[1]);
    savedWhileWarming.clear();
    for (const n of droppedWhileWarming) map.delete(n);
    droppedWhileWarming.clear();
    if (!byFile) { byFile = map; sorted = null; }
    else {
      for (const pair of map) if (!byFile.has(pair[0])) byFile.set(pair[0], pair[1]);
      sorted = null;
    }
  })();
  return warming;
}

// Synchronize with folder: new names are read, lost ones are dropped.
// The difference found is also written to the broadcast queue (`syncDisk`).
function rescan() {
  const now = names();
  const seen = new Set(now);
  let changed = false;
  for (const n of now) {
    if (byFile.has(n)) continue;
    const p = readOne(n);
    if (p) {
      byFile.set(n, p);
      noteStamp(path.join(dir(), n));
      queueUpsert(p);
      changed = true;
    }
  }
  for (const n of Array.from(byFile.keys())) {
    if (!seen.has(n)) {
      const old = byFile.get(n);
      byFile.delete(n);
      stamps.delete(n);
      if (old && old.id) queueRemove(old.id);
      changed = true;
    }
  }
  if (changed) sorted = null;
}

/* Names given by the viewer: re-read if the content has changed. nameless
   One event does not stat the entire folder; `rescan` sees new and deleted names. */
function refreshHints(hints) {
  const folder = dir();
  for (const hint of hints || []) {
    const n = path.basename(String(hint || ''));
    if (!n || !n.endsWith('.json')) continue;
    const file = path.join(folder, n);
    let stamp = '';
    try {
      const st = fs.statSync(file);
      stamp = st.mtimeMs + ':' + st.size;
    } catch {
      continue;
    }
    if (!byFile.has(n)) continue;
    if (stamps.get(n) === stamp) continue;
    const p = readOne(n);
    stamps.set(n, stamp);
    if (!p) continue;
    byFile.set(n, p);
    sorted = null;
    queueUpsert(p);
  }
}

function takeQueued() {
  const upsert = [];
  const seen = new Set();
  for (let i = queuedUpsert.length - 1; i >= 0; i--) {
    const p = queuedUpsert[i];
    if (!p || !p.id || seen.has(p.id)) continue;
    seen.add(p.id);
    upsert.push(p);
  }
  upsert.reverse();
  const remove = [];
  const dropped = new Set();
  for (const id of queuedRemove) {
    if (seen.has(id) || dropped.has(id)) continue;
    dropped.add(id);
    remove.push(id);
  }
  queuedUpsert = [];
  queuedRemove = [];
  return { upsert, remove };
}

/* The difference will go to open windows. `hints` are the file names the viewer sees. */
function syncDisk(hints) {
  ensure();
  rescan();
  if (hints && hints.length) refreshHints(hints);
  return takeQueued();
}

function watch(onChange) {
  if (watcher || typeof onChange !== 'function') return;
  let folder;
  try { folder = dir(); } catch { return; }
  try {
    watcher = fs.watch(folder, { persistent: false }, (event, filename) => {
      if (filename) watchHints.add(String(filename));
      if (watchTimer) clearTimeout(watchTimer);
      watchTimer = setTimeout(() => {
        watchTimer = null;
        const hints = Array.from(watchHints);
        watchHints.clear();
        try {
          const delta = syncDisk(hints);
          if (delta.upsert.length || delta.remove.length) onChange(delta);
        } catch { /* If the folder is lost, the next round will try */ }
      }, 80);
    });
  } catch { watcher = null; }
}

function closeWatch() {
  if (watchTimer) clearTimeout(watchTimer);
  watchTimer = null;
  watchHints.clear();
  if (watcher) {
    try { watcher.close(); } catch { /* already closed */ }
    watcher = null;
  }
}

function list() {
  ensure();
  rescan();
  if (!sorted) sorted = Array.from(byFile.values()).sort(compare);
  return sorted.slice();
}

/* Single preset. Checking file if it is not in cache: background read
   The preset recorded during reading is not in the name list, `list()`
   It finds it through folder synchronization, and `get()` also finds it from the file. */
function get(id) {
  const n = safeName(id);
  if (!n) return null;
  ensure();
  const name = n + '.json';
  let p = byFile.get(name) || null;
  if (!p && fs.existsSync(path.join(dir(), name))) {
    p = readOne(name);
    if (p) { byFile.set(name, p); sorted = null; }
  }
  return p;
}

/* Preparation of the record: verification, identification and timestamp. If `stamp` is given
   o (so that the order of the package is preserved in the batch save), otherwise now. */
function prepare(preset, stamp) {
  if (!preset || typeof preset !== 'object') return { ok: false, error: 'INVALID' };
  try { importPolicy.validatePreset(preset); } catch { return { ok: false, error: 'INVALID_OR_TOO_LARGE' }; }
  const p = Object.assign({}, preset);
  p.builtin = false;
  if (!p.id) {
    idSeq = (idSeq + 1) % 0x7fffffff;
    p.id = 'usr_' + Date.now().toString(36) + '_' + idSeq.toString(36) + Math.floor(Math.random() * 65536).toString(36);
  }
  p.updatedAt = typeof stamp === 'number' ? stamp : Date.now();
  if (!p.createdAt) p.createdAt = p.updatedAt;
  const file = fileFor(p.id);
  if (!file) return { ok: false, error: 'BAD_ID' };
  const json = JSON.stringify(p, null, 2);
  if (Buffer.byteLength(json, 'utf-8') > MAX_PRESET_BYTES) {
    return { ok: false, error: 'TOO_LARGE' };
  }
  return { ok: true, p, file, json };
}

function noteStamp(file) {
  try {
    const st = fs.statSync(file);
    stamps.set(path.basename(file), st.mtimeMs + ':' + st.size);
  } catch { /* no file: next round treats as deletion */ }
}

function remember(file, p) {
  const name = path.basename(file);
  noteStamp(file);
  if (!byFile) { savedWhileWarming.set(name, p); return; }
  byFile.set(name, p);
  sorted = null;
}

function queueUpsert(p) {
  if (p && p.id) queuedUpsert.push(p);
}
function queueRemove(id) {
  if (id) queuedRemove.push(String(id));
}

function save(preset) {
  const r = prepare(preset);
  if (!r.ok) return r;
  try {
    fs.writeFileSync(r.file, r.json, 'utf-8');
    remember(r.file, r.p);
    return { ok: true, preset: r.p };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

function remove(id) {
  const file = fileFor(id);
  if (!file) return { ok: false, error: 'BAD_ID' };
  try {
    fs.unlinkSync(file);
    const base = path.basename(file);
    if (byFile) { byFile.delete(base); sorted = null; }
    else if (warming) { droppedWhileWarming.add(base); savedWhileWarming.delete(base); }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

// Adds multiple presets at once (simultaneous; for small lists)
function saveMany(presets) {
  const saved = [];
  for (const p of presets || []) {
    const r = save(p);
    if (r.ok) saved.push(r.preset);
  }
  return saved;
}

/* MAJOR IMPORT (#574). The files are processed piece by piece, waiting in between.
   is written; The main process can then turn to other tasks (sound, light, IPC).
   Measured: 10,347 presets took the main process to 7.3 seconds with simultaneous writing.
   It's the package's turn: the first preset gets the newest stamp and is in the list.
   comes first. `onProgress(done, total)` after each piece. */
async function saveManyAsync(presets, onProgress) {
  if (!Array.isArray(presets) || presets.length > importPolicy.LIMITS.importFiles) throw new Error('PHASE_PRESET_BATCH');
  const prepared = [], base = Date.now(), targets = new Set(); let bytes = 0;
  for (let i = 0; i < presets.length; i++) {
    const r = prepare(presets[i], base - i);
    if (!r.ok || targets.has(r.file)) throw new Error('PHASE_PRESET_BATCH_INVALID');
    targets.add(r.file); bytes += Buffer.byteLength(r.json);
    if (bytes > importPolicy.LIMITS.importBytes) throw new Error('PHASE_IMPORT_LIMIT');
    prepared.push(r);
  }
  const saved = [];
  for (let i = 0; i < prepared.length; i++) {
    const r = prepared[i]; await fs.promises.writeFile(r.file, r.json, 'utf-8');
    const publish = () => remember(r.file, r.p);
    if (!require('./phase-files').get().deferCommit(publish)) publish();
    saved.push(r.p);
    if (i % WRITE_BATCH === WRITE_BATCH - 1) {
      if (typeof onProgress === 'function') onProgress(i + 1, prepared.length);
      await new Promise(resolve => setImmediate(resolve));
    }
  }
  if (typeof onProgress === 'function') onProgress(prepared.length, prepared.length);
  return saved;
}

// Test hook: point the repository to another folder and empty the cache
function setDir(d) {
  closeWatch();
  root = d || null;
  byFile = null;
  sorted = null;
  warming = null;
  droppedWhileWarming.clear();
  savedWhileWarming.clear();
  stamps.clear();
  queuedUpsert = [];
  queuedRemove = [];
}

module.exports = {
  list, get, save, saveMany, saveManyAsync, remove, dir, warm, compare, setDir,
  syncDisk, watch,
};
