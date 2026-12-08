/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* MilkDrop sprite INI paths (#577). Relative paths resolve against the INI folder; absolute local paths are permitted by policy. Drive-relative, root-relative and network paths are rejected. Renderers receive generated IDs rather than filesystem paths. This module isolates path validation for testing. */
const crypto = require('crypto');
const fs = require('./phase-files').fs;
const path = require('path');
const tex = require('./milkdrop-textures');

const INI_MAX_BYTES = 1024 * 1024;
const IMAGE_MAX_BYTES = 16 * 1024 * 1024;

/* MilkDrop was reading JPG, PNG, BMP, TGA, DDS, PPM and DIB. browser latest
   cannot solve four of them; they are reported as "unsupported format". */
const LEGACY_EXT = ['.tga', '.dds', '.ppm', '.dib'];

function readIni(file) {
  if (!file || typeof file !== 'string') return { ok: false, error: 'NO_FILE' };
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return { ok: false, error: 'NOT_FILE' };
    if (st.size > INI_MAX_BYTES) return { ok: false, error: 'TOO_LARGE' };
    return { ok: true, text: fs.readFileSync(file, 'latin1') };
  } catch {
    return { ok: false, error: 'READ_FAILED' };
  }
}

/* Resolve an image or return a reason: {file} | {error}. Errors: NO_IMG, BAD_PATH, UNSUPPORTED, NOT_FOUND, TOO_LARGE. */
function resolveImage(iniFile, img, platform) {
  const raw = typeof img === 'string' ? img.trim() : '';
  if (!raw) return { error: 'NO_IMG' };
  const win = (platform || process.platform) === 'win32';
  if (/^[A-Za-z]:(?![\\/])/.test(raw)) return { error: 'BAD_PATH' }; // c:logo.jpg
  const drive = /^[A-Za-z]:[\\/]/.test(raw);
  /* Driverless root: Valid for both `\logo.jpg` and `/logo.jpg` on Windows
     by driver — MilkDrop says "driver must be specified". network path
     (`\\server\pay`, `//server/pay`) also falls into this rule. macOS and
     In Linux, the path starting with `/` is a real full path; there `//`
     not a network path. */
  if (!drive && (raw[0] === '\\' || (raw[0] === '/' && win))) return { error: 'BAD_PATH' };
  const absolute = drive || raw[0] === '/';
  // Separator backslash in ini from Windows; Let there be a path in every system
  const norm = raw.replace(/[\\/]+/g, path.sep);
  const abs = absolute ? path.resolve(norm) : path.resolve(path.dirname(String(iniFile || '')), norm);
  const ext = path.extname(abs).toLowerCase();
  if (LEGACY_EXT.indexOf(ext) >= 0 || !tex.isTextureFile(abs)) return { error: 'UNSUPPORTED', file: abs };
  let st;
  try { st = fs.statSync(abs); } catch { return { error: 'NOT_FOUND', file: abs }; }
  if (!st.isFile()) return { error: 'NOT_FOUND', file: abs };
  if (st.size > IMAGE_MAX_BYTES) return { error: 'TOO_LARGE', file: abs };
  return { file: abs, mime: tex.mimeFor(abs), size: st.size };
}

/* ID of the image to the page: short summary of the path. using the same picture
   sprites receive the same identity and share the engine texture. */
function imageKey(file) {
  return 'spr_' + crypto.createHash('sha256').update(String(file)).digest('hex').slice(0, 16);
}

module.exports = { INI_MAX_BYTES, IMAGE_MAX_BYTES, LEGACY_EXT, readIni, resolveImage, imageKey };
