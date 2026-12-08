/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
(function () {
/* It keeps the last value.
 *
 * Electron discards the ipcRenderer message sent without the listener being set up.
 * Visualizer plays the track only after you want to configure it.
 *listening; The main process sends it as soon as the window loads. music
 * If it is already playing, that first sample is dropped and subsequent probes repeat the same track.
 *does not count difference. Because pausing and continuing is a new difference
 * only then does the player exit.
 *
 * There is only one subscriber at a time; The new one replaces the old one. */
function createLateEvent() {
  let listener = null;
  let seen = false;
  let value;
  return {
    push(next) {
      seen = true;
      value = next;
      if (listener) listener(next);
    },
    subscribe(cb) {
      listener = typeof cb === 'function' ? cb : null;
      if (seen && listener) listener(value);
    },
    seen() { return seen; },
  };
}

/* Get the current instance in the main process after subscribing.
   By the way, if you receive a live message, don't crush it: it may be new. */
async function catchUp(live, api) {
  let seen = false;
  if (api && typeof api.onNowPlaying === 'function') {
    api.onNowPlaying((st) => {
      seen = true;
      if (live) live.state = st;
    });
  }
  if (api && typeof api.nowPlayingCurrent === 'function') {
    try {
      const cur = await api.nowPlayingCurrent();
      if (!seen && cur && cur.has && live) live.state = cur;
    } catch { /* Session unavailable. */ }
  }
}

const api = { createLateEvent, catchUp };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
if (typeof window !== 'undefined') window.SVLateEvent = api;
})();
