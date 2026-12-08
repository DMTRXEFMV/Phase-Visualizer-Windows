/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Windows only shows the application's own pages.

   Boot script (preload) depends on window: window is moved to another address
   If it goes, that page also gets the panel's hyperlink (window.api). One to the window
   dropping a link or file will open the window there by default in Chromium.
   He was taking it. Here all navigation outside the application folder stops.

   The new window (target="_blank", window.open) does not open; https connection
   opens in the system browser (e.g. OpenRGB download page). From main process
   The loadFile/loadURL made does not trigger these events. */

const path = require('path');
const url = require('url');

function norm(p, platform) {
  const r = path.resolve(p);
  return (platform || process.platform) === 'win32' ? r.toLowerCase() : r;
}

/* Yes, if the file: address is inside the application folder. In packaged application
   pages under app.asar/src; The root is also calculated from there. */
function isAppPage(target, root, platform) {
  if (typeof target !== 'string' || !target) return false;
  let parsed;
  try { parsed = new URL(target); } catch { return false; }
  if (parsed.protocol !== 'file:') return false;
  let file;
  try { file = url.fileURLToPath(parsed); } catch { return false; }
  const base = norm(root, platform);
  const p = norm(file, platform);
  return p === base || p.startsWith(base + path.sep);
}

function isWebLink(target) {
  try { return new URL(target).protocol === 'https:'; } catch { return false; }
}

function install(app, shell, root) {
  app.on('web-contents-created', (_e, contents) => {
    const guard = (e, target) => { if (!isAppPage(target, root)) e.preventDefault(); };
    contents.on('will-navigate', guard);
    contents.on('will-redirect', guard);
    contents.setWindowOpenHandler(({ url: target }) => {
      if (isWebLink(target)) shell.openExternal(target);
      return { action: 'deny' };
    });
  });
}

module.exports = { isAppPage, isWebLink, install };
