/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* File solution of the MilkDrop texture pack.
 *
 * In a separate file from the main process, because the scope check is actually the test
 * this is the only place it can run; main.js cannot be loaded without Electron.
 * (The same reason applies to media-file.js.)
 *
 * This is what the control does: the requested name comes from the renderer and FROM THE PRESET TEXT
 * derives — a string that the user did not type. A preset `sampler_worms`
 Can replace * with a name that includes a path separator. So the unraveled path,
 * comparing with decrypted folder; not by string concatenation. */
const fs = require('./phase-files').fs;
const path = require('path');

/* The formats actually found in MilkDrop's texture folder. The list is narrow
   kept: each accepted extension is read in the main process and sent to the renderer.
   It means a file to be sent. */
const TEXTURE_EXT = ['.jpg', '.jpeg', '.png', '.gif', '.bmp', '.webp'];

const TEXTURE_MIME = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.webp': 'image/webp',
};

function isTextureFile(name) {
  return TEXTURE_EXT.indexOf(path.extname(String(name || '')).toLowerCase()) >= 0;
}

function mimeFor(name) {
  return TEXTURE_MIME[path.extname(String(name || '')).toLowerCase()] || '';
}

/* The full path of the requested name within the folder, or the empty string if not accepted.
 *
 * Rejects:
 * - folder not set
 * - name is empty, `.` or `..`
 * - name contains path separator (including subfolder: texture folder plain)
 * - the extension is not visual
 * - decoded path goes outside the folder */
function resolveTexture(dir, name) {
  if (!dir || typeof dir !== 'string') return '';
  if (typeof name !== 'string' || !name) return '';
  if (name === '.' || name === '..') return '';
  if (/[\\/]/.test(name)) return '';
  /* On Windows `C:foo.png` is a RELATIVE path to the drive and the separator
     does not contain; path.resolve can move it out of the folder. below
     The relative control catches this too, but it also eliminates intent.
     We make it clear. */
  if (/^[A-Za-z]:/.test(name)) return '';
  if (!isTextureFile(name)) return '';
  const root = path.resolve(dir);
  const file = path.resolve(root, name);
  const rel = path.relative(root, file);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return '';
  return file;
}

/* NAMES of the texture files in the folder. In-app IPC and web output
   the broadcast server (#586) retrieves the same list from here. */
function listTextures(dir) {
  if (!dir || typeof dir !== 'string') return { dir: '', names: [] };
  try {
    return { dir, names: fs.readdirSync(dir).filter(isTextureFile) };
  } catch {
    return { dir, names: [], error: 'READ_FAILED' };
  }
}

/* VERIFIED file of a single texture: resolved path, type and size, or
   null if not accepted. The size limit comes from the caller. */
function textureFileInfo(dir, name, maxBytes) {
  const file = resolveTexture(dir, name);
  if (!file) return null;
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || !(st.size <= maxBytes)) return null;
    const mime = mimeFor(file);
    return mime ? { file, mime, size: st.size } : null;
  } catch {
    return null;
  }
}

/* MULTIPLE FOLDERS (#574). User-selected texture folder and import
   The folder belonging to the application where the textures of the transferred packages are copied.
   If the same name exists in two places, the user's name is valid: they are looked at sequentially.
   Names combine, each name once.

   The list is ORDERED (#575). Slots like `sampler_rand00` add the texture to this list.
   He chooses FROM ORDER; The order of the file system is alphabetical in Windows,
   Random on Linux. When sorted, the same preset creates the same texture on every machine.
   and the thumbnail comes out the same every time. Rank measurement
   script (`milkdrop-render-rate.js`, default `sort`). */
function listTexturesIn(dirs) {
  const names = [];
  const seen = new Set();
  for (const d of Array.isArray(dirs) ? dirs : []) {
    if (!d) continue;
    for (const n of listTextures(d).names) {
      const k = n.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      names.push(n);
    }
  }
  names.sort();
  return { dir: (Array.isArray(dirs) && dirs[0]) || '', names };
}

/* USER TEXTURES REQUESTED BY PRESET (#574, #575). Converter
   (`milkdrop-shader.js`, `canonSampler`) strips the filter/wrap prefix:
   Both `sampler_fw_worms` and `sampler_pc_worms` want the `worms` file.
   The engine's own samplers (main, blur, noise) are not files.
   `rand00` … `rand15` are selected from the folder IN ORDER: not the island but the whole list
   bound (`rand`). Names are lowercase, without extensions — that's how the engine matches them
   (`_texFileFor`). */
const SAMPLER_PREFIX = /^(fw|pw|fc|pc)_/i;
const ENGINE_SAMPLERS = /^(main|blur[123]|noise_lq|noise_lq_lite|noise_mq|noise_hq|noisevol_lq|noisevol_hq)$/i;

function userSamplers(source) {
  const names = new Set();
  let rand = false;
  const re = /\bsampler_([A-Za-z0-9_]+)/g;
  const text = String(source || '');
  let m;
  while ((m = re.exec(text))) {
    const base = m[1].replace(SAMPLER_PREFIX, '').toLowerCase();
    if (!base || ENGINE_SAMPLERS.test(base)) continue;
    if (/^rand\d\d(_|$)/.test(base)) { rand = true; continue; }
    names.add(base);
  }
  return { names, rand };
}

function textureFileInfoIn(dirs, name, maxBytes) {
  for (const d of Array.isArray(dirs) ? dirs : []) {
    if (!d) continue;
    const t = textureFileInfo(d, name, maxBytes);
    if (t) return t;
  }
  return null;
}

module.exports = {
  TEXTURE_EXT, TEXTURE_MIME, isTextureFile, mimeFor, resolveTexture, listTextures, textureFileInfo,
  listTexturesIn, textureFileInfoIn, userSamplers,
};
