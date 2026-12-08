/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* MILKDROP LIBRARY IMPORT (#574).

   Preset packages are circulating as ZIP and are available on many people's machines.
   A holdover from Winamp, MilkDrop 3, BeatDrop or projectM.
   The library already exists. This module gets both. Not dependent on Electron:
   folders and files are parameters, tests are run with real files.

   TWO STAGES. First SCAN(`scanFolder`, `scanZip`, `discover`): what
   to add, how many MB, what to skip — nothing is copied. User
   if confirms, RUN (`runImport`). "Nothing is copied without asking."

   WHAT TO BUY
     - `.milk` files, including nested folders. Name is the name of the file.
     - Textures: Images in folders named `textures` or `sprites`
       (MilkDrop 3 considers the two to be the same) and a preset with `sampler_<name>`
       desired images in the same folder as the presets — MilkDrop
       When he can't find it, he also looks at the preset folder. Others (preview screen
       images) are not considered textures.
   WHAT IS NOT PURCHASED (counted and reported)
     - `.milk2` (double preset of MilkDrop 3) is now added as a preset;
       It recognizes the engine content and mixes the two presets (#567).
     - Excessive presets and textures, encrypted or unsupported ZIP input.
     - Preset (repeat) that already exists with the same name and the same content.

   Folder names are TAG if requested (#576): the package's own category
   folders (“Fractal”, “Dancer” …) — common prefix for all presets
   The first folder after being discarded. */
const crypto = require('crypto');
const fs = require('./phase-files').fs;
const path = require('path');
const zip = require('./zip-reader');
const tex = require('./milkdrop-textures');
const importPolicy = require('./phase-import-policy');

const PRESET_MAX_BYTES = 450 * 1024; // repository limit 512 KB JSON; share of escapes
const TEXTURE_MAX_BYTES = 8 * 1024 * 1024; // Same as the texture boundary of the visualizer
const MAX_FILES = 200000;
const MAX_DEPTH = 12;
const MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024;
const TEX_DIRS = ['textures', 'sprites'];

const lower = (s) => String(s || '').toLowerCase();

/* Preset text: MilkDrop file consists of `name=value` lines.
   In the past, `.milk` files were also 0 bytes or filled with random text.
   It was added as a preset, giving an empty display in the list. Compiled
   It doesn't matter if it is compiled (the engine tells it), just the structure: 10.350
   no rejections in the corpus of files (two packages and three .milk2), at least
   There are 44 lines. */
const KEY_LINE = /^[ \t]*[A-Za-z_][A-Za-z0-9_]*[ \t]*=/m;
const looksLikePreset = (text) => typeof text === 'string' && KEY_LINE.test(text);
const extOf = (n) => path.extname(String(n || '')).toLowerCase();
const stem = (n) => path.basename(String(n || ''), path.extname(String(n || '')));

/* Is texture name safe: a plain filename, with an image extension. from the package
   names are unreliable; only the last piece is used and still inspected. */
function safeTextureName(n) {
  const b = String(n || '');
  if (!b || b === '.' || b === '..' || /[\\/:]/.test(b) || b.length > 120) return false;
  return tex.isTextureFile(b);
}

/* Untaken paths are the same in both browsers: macOS's ZIP
   `__MACOSX/` and `._name.milk` (AppleDouble — binary data, not a preset;
   If it had been taken, it would appear in the list as a corrupt preset), hidden folders and
   `node_modules`. */
function skipPath(parts) {
  const name = parts[parts.length - 1] || '';
  if (name.indexOf('._') === 0) return true;
  for (let i = 0; i < parts.length - 1; i++) {
    const d = parts[i];
    if (d === '__MACOSX' || d === 'node_modules' || d[0] === '.') return true;
  }
  return false;
}

/* Track list (folders + file name) → preset recording. `parts` from the root
   parts of the relative path. */
function classify(parts, size) {
  const name = parts[parts.length - 1];
  const dirs = parts.slice(0, -1);
  const ext = extOf(name);
  if (ext === '.milk') return { type: 'preset', name: stem(name), dirs, size };
  // Double preset (#567): the engine recognizes the content of the resource, not the extension
  if (ext === '.milk2') return { type: 'preset', name: stem(name), dirs, size };
  if (tex.isTextureFile(name)) {
    const inTexDir = dirs.some((d) => TEX_DIRS.indexOf(lower(d)) >= 0);
    return { type: inTexDir ? 'texture' : 'loose', name, dirs, size };
  }
  return { type: 'other' };
}

/* The first folder after removing the common folder prefix of all presets:
   category folder of the package. Common names do not become labels. */
const GENERIC = /^(presets?|milkdrop\d?|milkdrop ?presets?|resources|plugins)$/i;
function assignTags(presets) {
  if (!presets.length) return;
  let common = presets[0].dirs.slice();
  for (const p of presets) {
    let i = 0;
    while (i < common.length && i < p.dirs.length && common[i] === p.dirs[i]) i++;
    common = common.slice(0, i);
    if (!common.length) break;
  }
  for (const p of presets) {
    const rest = p.dirs.slice(common.length);
    const t = rest.find((d) => !GENERIC.test(d.trim()));
    p.tag = t ? t.trim().slice(0, 32) : '';
  }
}

/* `bytes` to be taken (presets and those in texture folders);
   images next to presets `looseBytes`: if only one preset is required
   It is copied, it is not known which one is desired without reading the presets. many
   There is a preview image next to each preset in the package; these are "texture"
   If it were counted as 'the summary', it would appear many times larger than it is. */
function emptyPlan(kind, source, label) {
  return {
    kind, source, label,
    presets: [], textures: [], loose: [],
    bytes: 0, looseBytes: 0, complete: true,
    skipped: { milk2: 0, tooLarge: 0, encrypted: 0, unsupported: 0, textureTooLarge: 0, empty: 0, invalid: 0 },
  };
}

function addEntry(plan, parts, size, ref) {
  if (skipPath(parts)) return;
  const c = classify(parts, size);
  if (c.type === 'milk2') { plan.skipped.milk2++; return; }
  if (c.type === 'preset') {
    if (size > PRESET_MAX_BYTES) { plan.skipped.tooLarge++; return; }
    if (!(size > 0)) { plan.skipped.empty++; return; }
    plan.presets.push({ name: c.name, dirs: c.dirs, size, ref, tag: '' });
    plan.bytes += size;
  } else if (c.type === 'texture' || c.type === 'loose') {
    if (!safeTextureName(c.name)) return;
    if (size > TEXTURE_MAX_BYTES) { plan.skipped.textureTooLarge++; return; }
    if (c.type === 'texture') {
      plan.textures.push({ name: c.name, dirs: c.dirs, size, ref });
      plan.bytes += size;
    } else {
      plan.loose.push({ name: c.name, dirs: c.dirs, size, ref });
      plan.looseBytes += size;
    }
  }
}

/* FOLDER. Asynchronous and bounded: `budget` { files, deadline }. `shallow`:
   not going down to subfolders (in Downloads itself in machine search
   standing individual presets — subfolders separate library). */
async function scanFolder(dir, opts) {
  const o = opts || {};
  const plan = emptyPlan('folder', dir, o.label || path.basename(dir));
  if (o.shallow) plan.shallow = true;
  const budget = o.budget || { files: MAX_FILES, deadline: Infinity };
  const walk = async (d, parts, depth) => {
    if (depth > MAX_DEPTH) { plan.complete = false; return; }
    let items;
    try { items = await fs.promises.readdir(d, { withFileTypes: true }); } catch { return; }
    for (const it of items) {
      if (budget.files <= 0 || Date.now() > budget.deadline) { plan.complete = false; return; }
      budget.files--;
      const full = path.join(d, it.name);
      if (it.isDirectory()) {
        // Never descends to the folder that will not be imported (see `skipPath`)
        if (o.shallow || skipPath(parts.concat(it.name, 'x'))) continue;
        await walk(full, parts.concat(it.name), depth + 1);
      } else if (it.isFile()) {
        const ext = extOf(it.name);
        if (ext !== '.milk' && ext !== '.milk2' && !tex.isTextureFile(it.name)) continue;
        let size = 0;
        try { size = (await fs.promises.stat(full)).size; } catch { continue; }
        addEntry(plan, parts.concat(it.name), size, full);
      }
    }
  };
  await walk(dir, [], 0);
  finish(plan);
  return plan;
}

/* ZIP. Only the central directory is read; in content execution. */
function scanZip(file, opts) {
  const o = opts || {};
  const plan = emptyPlan('zip', file, o.label || stem(file));
  const z = zip.open(file);
  try {
    for (const e of z.entries) {
      if (e.dir) continue;
      const parts = zip.safeEntryName(e.name).split('/').filter(Boolean);
      if (!parts.length || skipPath(parts)) continue;
      const c = classify(parts, e.size);
      if (c.type === 'other') continue;
      if (e.encrypted) { plan.skipped.encrypted++; continue; }
      if (e.method !== 0 && e.method !== 8) { plan.skipped.unsupported++; continue; }
      addEntry(plan, parts, e.size, e.index);
    }
  } finally {
    z.close();
  }
  finish(plan);
  return plan;
}

function finish(plan) {
  assignTags(plan.presets);
  if (plan.bytes + plan.looseBytes > Math.min(MAX_TOTAL_BYTES, importPolicy.LIMITS.importBytes)) plan.tooBig = true;
}

/* Summary: going to the page; file lists remain in the main process.
   `textures` are the ones to be purchased, `loose` images next to the presets
   (only the desired ones). `searchCut`: the search time on the machine was not long enough,
   numbers missing — `rescan` before import. */
function summary(plan) {
  return {
    kind: plan.kind,
    label: plan.label,
    presets: plan.presets.length,
    textures: plan.textures.length,
    loose: plan.loose.length,
    bytes: plan.bytes,
    complete: plan.complete,
    searchCut: !!plan.searchCut,
    tooBig: !!plan.tooBig,
    skipped: Object.assign({}, plan.skipped),
    tags: Array.from(new Set(plan.presets.map((p) => p.tag).filter(Boolean))).length,
  };
}

/* Scan through the same resource: library out of time in search
   is counted with this before approval. The search has no budget; just every scan
   own limits (MAX_FILES). */
async function rescan(plan) {
  if (plan.kind === 'zip') return scanZip(plan.source, { label: plan.label });
  return scanFolder(plan.source, { label: plan.label, shallow: !!plan.shallow });
}

/* Preset text: strict UTF-8 first, Latin-1 otherwise (MilkDrop files
   mostly ANSI). Code ASCII; Only comments and names are affected. */
const UTF8 = new TextDecoder('utf-8', { fatal: true });
function decodeText(buf) {
  try { return UTF8.decode(buf); } catch { return buf.toString('latin1'); }
}

// A separator between the name and the content summary that cannot be in the filename
const SEP = String.fromCharCode(0);
const keyOf = (name, source) => name + SEP + crypto.createHash('sha1').update(source).digest('hex');

/* File textures requested by the preset: `sampler_worms` → "worms". Strain/wrap
   prefix peeling ("worms" in `sampler_fw_worms`): was not previously peeling and
   Texture next to a preset that required a prefix was not copied on import
   (found in #575). The engine's own samplers and `randNN` slots are
   not the name (see `milkdrop-textures.js` `userSamplers`). */
function samplerNames(source) {
  return tex.userSamplers(source).names;
}

/* OPERATION. `deps`:
     existing() — presets in repository (for replay checking)
     saveManyAsync(list, onProgress) — save to storage piece by piece
     textureDir — folder to copy textures to (managed)
     onProgress(phase, done, total)
     newId() — preset id
   Return: added, skipped and failed counts; the identity of those recorded and
   tag (the panel writes the tags to the setting). */
async function runImport(plan, deps) {
  if (!plan || !plan.complete || plan.tooBig) throw new Error('PHASE_IMPORT_INCOMPLETE_OR_LIMIT');
  const d = deps || {};
  const prog = typeof d.onProgress === 'function' ? d.onProgress : () => {};
  const result = {
    ok: true, added: 0, duplicates: 0, failed: 0,
    textures: { copied: 0, same: 0, conflicts: 0, failed: 0 },
    skipped: Object.assign({}, plan.skipped), saved: [],
  };
  const seen = new Set();
  for (const p of (typeof d.existing === 'function' ? d.existing() : []) || []) {
    if (p && p.kind === 'milkdrop' && typeof p.source === 'string') seen.add(keyOf(p.name || '', p.source));
  }
  let z = null, readBytes = 0;
  const readRef = (ref, max) => {
    if (readBytes >= importPolicy.LIMITS.importBytes) throw new Error('PHASE_IMPORT_LIMIT');
    let bytes;
    if (plan.kind === 'zip') {
      if (!z) z = zip.open(plan.source);
      bytes = z.read(z.entries[ref], max);
    } else bytes = require('./phase-files').get().read(ref, undefined, max);
    readBytes += bytes.length;
    if (readBytes > importPolicy.LIMITS.importBytes) throw new Error('PHASE_IMPORT_LIMIT');
    return bytes;
  };
  try {
    // 1) Presets: read, remove repetition, save piece by piece
    const items = [];
    const tagOf = new Map();
    const wanted = new Set();
    const total = plan.presets.length;
    for (let i = 0; i < total; i++) {
      const it = plan.presets[i];
      let source;
      try { source = decodeText(readRef(it.ref, PRESET_MAX_BYTES)); } catch { throw new Error('PHASE_IMPORT_READ_FAILED'); }
      if (!looksLikePreset(source)) throw new Error('PHASE_IMPORT_INVALID_PRESET');
      /* The desired textures are also from the presets AGAIN: the user
         If it was deleted, repurchasing the same package should bring it back. */
      for (const s of samplerNames(source)) wanted.add(s);
      const k = keyOf(it.name, source);
      if (seen.has(k)) { result.duplicates++; continue; }
      seen.add(k);
      const id = typeof d.newId === 'function' ? d.newId() : 'md_' + crypto.randomBytes(6).toString('hex');
      items.push({ id, kind: 'milkdrop', name: it.name, source });
      if (it.tag) tagOf.set(id, it.tag);
      if (i % 200 === 199) { prog('read', i + 1, total); await new Promise((r) => setImmediate(r)); }
    }
    if (result.failed || result.skipped.invalid) throw new Error('PHASE_IMPORT_INVALID_PRESET');
    prog('read', total, total);
    const saved = typeof d.saveManyAsync === 'function'
      ? await d.saveManyAsync(items, (done, all) => prog('save', done, all))
      : [];
    result.added = saved.length;
    result.failed += items.length - saved.length;
    result.saved = saved.map((p) => ({ id: p.id, tag: tagOf.get(p.id) || '' }));
    // The main process is getting it for publication; deleted without returning to the page (resource heavy)
    result.presets = saved;
    // 2) Textures: all in the folder, those next to the preset only if desired
    const texList = plan.textures.concat(plan.loose.filter((t) => wanted.has(lower(stem(t.name)))));
    if (texList.length && d.textureDir) {
      fs.mkdirSync(d.textureDir, { recursive: true });
      for (let i = 0; i < texList.length; i++) {
        const t = texList[i];
        const dest = path.join(d.textureDir, t.name);
        try {
          const buf = readRef(t.ref, TEXTURE_MAX_BYTES);
          importPolicy.imageInfo(buf);
          if (fs.existsSync(dest)) {
            const cur = fs.readFileSync(dest);
            if (cur.equals(buf)) result.textures.same++;
            else result.textures.conflicts++; // what exists remains
          } else {
            await fs.promises.writeFile(dest, buf);
            result.textures.copied++;
          }
        } catch { throw new Error('PHASE_IMPORT_TEXTURE_FAILED'); }
        if (i % 50 === 49) { prog('textures', i + 1, texList.length); await new Promise((r) => setImmediate(r)); }
      }
      prog('textures', texList.length, texList.length);
    }
  } finally {
    if (z) z.close();
  }
  if (result.failed || result.textures.failed) throw new Error('PHASE_IMPORT_FAILED');
  return result;
}

/* SEARCH ON THE MACHINE. Each candidate is a library candidate: known installation folders
   (Winamp, foobar2000, projectM) and portable installations are opened
   each subfolder of user folders (Downloads, Desktop, Music, Documents)
   folder and every ZIP next to it. one by one in the user folder itself
   Standing presets are also a candidate; It does not go down to its subfolders (they are already
   separate candidate).

   TWO STEPS, both with time budget (`budgetMs`; find at most 60%
   using, counting the remainder):
   1) FIND (`findLibraries`) — width-first: search first of all candidates
      level, then the second… Depth priority scanning reduces the budget to the first giant
      folder (game, project, photo archive) and the small file next to it.
      He never got to the package; now a shallow library, its neighbor's
      It is found without getting to the bottom. Candidate library with a `.milk` seen in it,
      You can't go below it anymore. Only the central directory of the ZIP is read, counting is also
      he gives; Time is checked between ZIPs and causes an event loop.
      is given (main process broadcast and lights also continue).
   2) COUNT (`countLibraries`) — found folders are scanned from start to finish,
      The remaining time is shared between them; The one who ends early gives his share to the next one.
      leaving. Outdated `searchCut`: numbers missing, panel imported
      It asks for `rescan` before transferring. If there is no time left, without counting
      is listed: the found library is not removed from the list, and the time limit is not exceeded.
   Order: explicitly given roots (`opts.roots`), known installation folders,
   then Downloads, Desktop, Music, Documents — the most downloaded package
   from the ground to the most crowded one. Actual location of user folders from `env`:
   On Windows OneDrive can move them, on Linux their names are in the local language
   (~/Downloads); home folder + English name if not given.
   Result `{ libraries, complete }`: finding step gets stuck in budget and all
   `complete: false` if it could not look at the candidates.
   `env`: { platform, home, appData, programFiles, programFilesX86,
            downloads, desktop, music, documents }. */
function candidates(env) {
  const e = env || {};
  const out = [];
  const add = (label, dir) => { if (dir) out.push({ label, dir }); };
  if (e.platform === 'win32') {
    for (const pf of [e.programFiles, e.programFilesX86]) {
      if (!pf) continue;
      add('Winamp (MilkDrop 2)', path.join(pf, 'Winamp', 'Plugins', 'Milkdrop2'));
      add('projectM', path.join(pf, 'projectM', 'presets'));
    }
    if (e.appData) {
      add('foobar2000 (MilkDrop 2)', path.join(e.appData, 'foobar2000-v2', 'milkdrop2'));
      add('foobar2000 (MilkDrop 2)', path.join(e.appData, 'foobar2000', 'milkdrop2'));
    }
  } else if (e.platform === 'darwin') {
    add('projectM', '/Applications/projectM.app/Contents/Resources/presets');
    if (e.home) add('projectM', path.join(e.home, 'Library', 'Application Support', 'projectM', 'presets'));
  } else {
    add('projectM', '/usr/share/projectM/presets');
    add('projectM', '/usr/local/share/projectM/presets');
    if (e.home) {
      add('projectM', path.join(e.home, '.projectM', 'presets'));
      add('projectM', path.join(e.home, '.local', 'share', 'projectM', 'presets'));
    }
  }
  return out;
}

// User folders are sorted from the most populated to the most crowded.
const HOME_ROOTS = [['downloads', 'Downloads'], ['desktop', 'Desktop'], ['music', 'Music'], ['documents', 'Documents']];
function homeRoots(env) {
  const e = env || {};
  const out = [];
  for (const [key, name] of HOME_ROOTS) {
    const dir = e[key] || (e.home ? path.join(e.home, name) : '');
    if (dir) out.push(dir);
  }
  return out;
}

const FIND_SHARE = 0.6;
/* Folders that are not included IN the candidate, just by looking at the name; the candidate himself
   The path is not checked (~/.projectM/presets is under a hidden folder). */
const skipDirName = (n) => n === '__MACOSX' || n === 'node_modules' || n[0] === '.';
const isPresetFile = (n) => (extOf(n) === '.milk' || extOf(n) === '.milk2') && n.indexOf('._') !== 0;
const tick = () => new Promise((r) => setImmediate(r));

async function isDir(p) {
  try { return (await fs.promises.stat(p)).isDirectory(); } catch { return false; }
}

/* 1) FINDING. Return `{ found, complete }`; `found` in order { label, dir,
   shallow?, plan? } — Ready when finding the ZIPs plan. `maxFiles` looked at
   limits the number of entries (tests are based on this, not time). */
async function findLibraries(env, opts) {
  const e = env || {};
  const o = opts || {};
  const until = Date.now() + Math.round((o.budgetMs || 8000) * FIND_SHARE);
  let files = o.maxFiles || MAX_FILES;
  let complete = true;
  const over = () => {
    if (files > 0 && Date.now() <= until) return false;
    complete = false;
    return true;
  };
  const tops = [];
  const seen = new Set();
  const add = (t) => {
    const key = lower(path.resolve(t.dir)) + (t.shallow ? '|kendisi' : '');
    if (seen.has(key)) return;
    seen.add(key);
    tops.push(t);
  };
  // Root: nominate subfolders and ZIPs; If it has presets, that too
  const expand = async (root) => {
    let items;
    try { items = await fs.promises.readdir(root, { withFileTypes: true }); } catch { return; }
    files -= items.length;
    let loose = false;
    for (const it of items) {
      if (it.isDirectory()) {
        if (!skipDirName(it.name)) add({ label: it.name, dir: path.join(root, it.name) });
      } else if (it.isFile()) {
        if (extOf(it.name) === '.zip') add({ label: it.name, dir: path.join(root, it.name), zip: true });
        else if (isPresetFile(it.name)) loose = true;
      }
    }
    if (loose) add({ label: path.basename(root), dir: root, shallow: true, found: true });
  };
  for (const r of o.roots || []) { if (over()) break; await expand(r); }
  for (const c of candidates(e)) if (await isDir(c.dir)) add({ label: c.label, dir: c.dir });
  for (const r of homeRoots(e)) { if (over()) break; await expand(r); }

  // Breadth-first: `level` folders to look at at this depth, in candidate order
  let level = tops.filter((t) => !t.found).map((t) => ({ top: t, dir: t.dir }));
  for (let depth = 0; level.length && complete; depth++) {
    const next = [];
    for (const q of level) {
      if (q.top.found) continue;
      if (over()) break;
      if (q.top.zip) {
        try {
          const plan = scanZip(q.dir, { label: q.top.label });
          if (plan.presets.length) { q.top.found = true; q.top.plan = plan; }
        } catch { /* Not ZIP or corrupt: not listed */ }
        files--;
        await tick();
        continue;
      }
      let items;
      try { items = await fs.promises.readdir(q.dir, { withFileTypes: true }); } catch { continue; }
      files -= items.length;
      for (const it of items) {
        if (it.isFile() && isPresetFile(it.name)) { q.top.found = true; break; }
        if (it.isDirectory() && depth < MAX_DEPTH && !skipDirName(it.name)) next.push({ top: q.top, dir: path.join(q.dir, it.name) });
      }
    }
    level = next;
  }
  return { found: tops.filter((t) => t.found), complete };
}

/* 2) DON'T COUNT. Found folders until `deadline`, remaining time between them
   by sharing; ZIPs are already numbered. Insufficient or no time
   The remaining ones say 'searchCut' and are listed again. */
async function countLibraries(found, deadline) {
  const out = [];
  let left = found.filter((t) => !t.plan).length;
  for (const t of found) {
    let plan = t.plan;
    if (!plan) {
      const ms = deadline - Date.now();
      if (ms > 0) {
        const budget = { files: MAX_FILES, deadline: Date.now() + Math.max(1, Math.floor(ms / left)) };
        plan = await scanFolder(t.dir, { label: t.label, shallow: t.shallow, budget });
      } else {
        plan = emptyPlan('folder', t.dir, t.label);
        if (t.shallow) plan.shallow = true;
        plan.complete = false;
      }
      left--;
      if (!plan.complete) plan.searchCut = true;
    }
    if (plan.presets.length || plan.searchCut) out.push(plan);
  }
  return out;
}

async function discover(env, opts) {
  const o = opts || {};
  const deadline = Date.now() + (o.budgetMs || 8000);
  const r = await findLibraries(env, o);
  return { libraries: await countLibraries(r.found, deadline), complete: r.complete };
}

module.exports = {
  PRESET_MAX_BYTES, TEXTURE_MAX_BYTES, MAX_FILES, MAX_TOTAL_BYTES,
  scanFolder, scanZip, rescan, runImport, summary, discover, findLibraries, countLibraries,
  candidates, homeRoots, samplerNames, decodeText, assignTags, looksLikePreset,
};
