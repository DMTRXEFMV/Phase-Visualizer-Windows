/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Helper that serves video files by supporting Range.

   In a separate file from the main process, because the interval calculation is what the test actually does.
   This is the only place it can run; main.js cannot be loaded without Electron. */
const fs = require('./phase-files').fs;
const path = require('path');
const { Readable } = require('stream');
const MEDIA_MIME = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime',
  '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.avi': 'video/x-msvideo',
};

/* The canvas reads with crossOrigin=anonymous. Range header remains closed to JS
   MP4 with moov at the end does not start at all; so they are all clearly listed. */
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Range',
  'Access-Control-Expose-Headers': 'Accept-Ranges, Content-Length, Content-Range, Content-Type',
};
function withCors(headers) {
  return Object.assign({}, CORS, headers || {});
}

/* It serves the video file by supporting Range.

   Range condition: The <video> element requests a fragment to change position and
   For MP4s with the index (moov atom) at the end, even the first playback depends on this.
   In a source that returns 200 continuously, such files will never start. */
/* Only video extensions are offered; file chooser and media library too
   He only accepts these. `media.file` in the setting replaces another file
   Even if it shows it (e.g. /etc/passwd with MCP), its content is not given to the page. */
function serveMediaFile(file, rangeHeader) {
  if (!MEDIA_MIME[path.extname(String(file)).toLowerCase()]) {
    return new Response('unsupported media type', { status: 415, headers: withCors() });
  }
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return new Response('not found', { status: 404, headers: withCors() });
  }
  const type = MEDIA_MIME[path.extname(file).toLowerCase()];
  const size = stat.size;
  const toWeb = (s) => Readable.toWeb(s);

  const m = rangeHeader ? /bytes=(\d*)-(\d*)/.exec(String(rangeHeader)) : null;
  if (m) {
    let start = m[1] === '' ? NaN : parseInt(m[1], 10);
    let end = m[2] === '' ? NaN : parseInt(m[2], 10);
    // bytes=-500 requests the last 500 bytes; bytes=500- requests from offset 500 to the end.
    if (Number.isNaN(start)) {
      const len = Number.isNaN(end) ? 0 : end;
      start = Math.max(0, size - len);
      end = size - 1;
    } else if (Number.isNaN(end)) {
      end = size - 1;
    }
    if (start >= size || start > end) {
      return new Response('range not satisfiable', {
        status: 416,
        headers: withCors({ 'Content-Range': 'bytes */' + size }),
      });
    }
    end = Math.min(end, size - 1);
    return new Response(toWeb(fs.createReadStream(file, { start, end })), {
      status: 206,
      headers: withCors({
        'Content-Type': type,
        'Content-Length': String(end - start + 1),
        'Content-Range': 'bytes ' + start + '-' + end + '/' + size,
        'Accept-Ranges': 'bytes',
      }),
    });
  }

  return new Response(toWeb(fs.createReadStream(file)), {
    status: 200,
    headers: withCors({
      'Content-Type': type,
      'Content-Length': String(size),
      'Accept-Ranges': 'bytes',
    }),
  });
}

/* One file on the classic card is not enough. Each media in the layer stack
   The file is also considered selected. A road not on the list cannot be opened. */
function configuredMediaPaths(cfg, fromMediaUrl) {
  const from = fromMediaUrl || ((s) => String(s || ''));
  const out = [];
  const add = (f) => {
    const p = from(f || '');
    if (p) out.push(p);
  };
  if (cfg && cfg.media) add(cfg.media.file);
  if (cfg && Array.isArray(cfg.layers)) {
    for (const l of cfg.layers) {
      const m = l && l.settings && l.settings.media;
      if (m) add(m.file);
    }
  }
  return out;
}

function isConfiguredMedia(cfg, raw, urlApi) {
  if (!raw || !urlApi) return false;
  let want;
  try { want = path.resolve(raw); } catch { return false; }
  for (const p of configuredMediaPaths(cfg, urlApi.fromMediaUrl)) {
    let abs;
    try { abs = path.resolve(p); } catch { continue; }
    if (urlApi.samePath(want, abs)) return true;
  }
  return false;
}

module.exports = { serveMediaFile, MEDIA_MIME, configuredMediaPaths, isConfiguredMedia };
