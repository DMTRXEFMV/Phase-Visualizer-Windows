/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Private protocol address of media files.

   The path CANNOT be put in the HOST part of the URL. Windows paths with colon and backslash
   includes; Both are invalid in the host grammar. Chromium has such an address
   doesn't try to fix it, it doesn't set up the request at all:

     sv-media://D%3A%5CVideos%5CKlip.mp4 -> Failed to parse URL
     sv-media://local/D%3A%5CVideos%5CKlip.mp4 -> 200, with encoding intact

   So the request was NOT even reaching the protocol handler; not in the error handler,
   It was in the format of the address. So the path goes to the path part after a fixed host
   is written — there the percentage encoding is preserved as is. */
(function () {
  const SCHEME = 'sv-media';
  const HOST = 'local';
  const PREFIX = SCHEME + '://' + HOST + '/';
  const OLD_PREFIX = SCHEME + '://';

  const isWin = typeof process !== 'undefined' && process.platform === 'win32';

  function toMediaUrl(filePath) {
    const p = String(filePath == null ? '' : filePath);
    return p ? PREFIX + encodeURIComponent(p) : '';
  }

  /* Extracts the file path from the address. Just like if a straight road is already given
     returns, so the calling party does not need to know what format it is in. */
  function fromMediaUrl(u) {
    const s = String(u == null ? '' : u);
    if (!s) return '';
    let rest = null;
    if (s.startsWith(PREFIX)) rest = s.slice(PREFIX.length);
    // Before v3.0.0 format: path was in host. It wasn't working at all but it was registered
    // It may be in the settings; at least it can be read.
    else if (s.startsWith(OLD_PREFIX)) rest = s.slice(OLD_PREFIX.length);
    if (rest === null) return s;
    rest = rest.split('?')[0].split('#')[0];
    try {
      return decodeURIComponent(rest);
    } catch {
      return '';
    }
  }

  // Whether two paths point to the same file. upper/lower case in Windows
  // there is no distinction; 'D:\a.mp4' and 'd:\a.mp4' are the same file.
  function samePath(a, b) {
    const x = String(a == null ? '' : a);
    const y = String(b == null ? '' : b);
    if (!x || !y) return false;
    return isWin ? x.toLowerCase() === y.toLowerCase() : x === y;
  }

  const api = { SCHEME, HOST, PREFIX, toMediaUrl, fromMediaUrl, samePath };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.SVMediaUrl = api;
})();
