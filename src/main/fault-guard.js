/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Uncaught error in main process.

   Electron's default is a modal error box: main until the box is closed.
   the thread stops. Audio frames do not go to windows, panel and remote
   does not respond; During the live show the screen freezes and no one is at the computer.
   It may not be. Hard break of a rejected client on the broadcast server
   did this live (#695).

   Here the error is recorded and the panel shows a short warning; application
   continues to work. Electron uses his box only to another listener.
   It opens when you are not there. If there is no panel window (at startup) the old box
   is displayed: otherwise you would be left with a half-opened, invisible application.

   The same error may occur dozens of times per second (audio path ~70 Hz); warning same
   The message is given at most once on notifyEveryMs. Handler under no circumstances
   He does not make any mistakes. */

function safe(fn) {
  try { return fn(); } catch { return undefined; }
}

function createFaultGuard(opts) {
  const o = opts || {};
  const now = typeof o.now === 'function' ? o.now : Date.now;
  const notifyEveryMs = o.notifyEveryMs > 0 ? o.notifyEveryMs : 30000;
  const maxKeys = 50;
  const seen = new Map();
  const recorded = [];

  function handle(err, origin) {
    try {
      const e = err instanceof Error ? err : new Error(String(err));
      const key = String((e.name || 'Error') + ': ' + (e.message || '')).slice(0, 300);
      let rec = seen.get(key);
      if (!rec) {
        if (seen.size >= maxKeys) seen.delete(seen.keys().next().value);
        rec = { count: 0, at: -Infinity };
        seen.set(key, rec);
      }
      rec.count += 1;
      if (recorded.length < 100) recorded.push(key);
      safe(() => o.log && o.log(key, String(e.stack || key), rec.count, origin || ''));
      const t = now();
      if (t - rec.at < notifyEveryMs) return 'quiet';
      rec.at = t;
      if (safe(() => o.hasWindow && o.hasWindow())) {
        safe(() => o.notify && o.notify(key, rec.count));
        return 'notified';
      }
      safe(() => o.fallback && o.fallback(key, String(e.stack || key)));
      return 'fallback';
    } catch {
      return 'failed';
    }
  }

  return {
    handle,
    /* The self test counts these as errors: the handler PASSs a failed run.
       should not translate. */
    errors: () => recorded.slice(),
  };
}

/* The log file is written only when there is an error; clean run to user data
   does not touch. Its size is limited: when full it becomes the previous .old. */
function appendCapped(fs, file, text, maxBytes) {
  try {
    const st = fs.statSync(file);
    if (st.size + text.length > maxBytes) fs.renameSync(file, file + '.old');
  } catch { /* file does not exist yet */ }
  fs.appendFileSync(file, text, 'utf8');
}

module.exports = { createFaultGuard, appendCapped };
