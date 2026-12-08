/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

/* The last track played stops here. The page sets up the listener late; electron
   It does not keep the message in between. This file is in the sandbox: outside electron
   require doesn't work, so the helper is embedded here. */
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
  };
}
const nowPlayingEvents = createLateEvent();
ipcRenderer.on('now-playing', (_e, st) => nowPlayingEvents.push(st));
const lyricsClockEvents = createLateEvent();
ipcRenderer.on('lyrics-clock', (_e, anchor) => lyricsClockEvents.push(anchor));

contextBridge.exposeInMainWorld('SV_PLATFORM', {
  os: process.platform,
  isWindows: process.platform === 'win32',
  isMac: process.platform === 'darwin',
  isLinux: process.platform === 'linux',
});

// The screen ID of this window (the main process gives it on the command line).
// It is necessary because projection mapping is defined per screen.
const displayArg = process.argv.find((a) => a.startsWith('--sv-display-id='));
contextBridge.exposeInMainWorld('SV_DISPLAY_ID',
  displayArg ? Number(displayArg.split('=')[1]) : null);
contextBridge.exposeInMainWorld('SV_FLOATING',
  process.argv.some((a) => a === '--sv-floating=1' || a.startsWith('--sv-floating=')));

contextBridge.exposeInMainWorld('api', {
  requestConfig: () => ipcRenderer.invoke('request-config'),
  onConfig: (cb) => ipcRenderer.on('config', (e, config) => cb(config)),
  onConfigPatch: (cb) => ipcRenderer.on('config-patch', (e, patch) => cb(patch)),
  /* Showtime anchor. It only comes when the SITUATION CHANGES; every time
     It is not resent in the frame, the window calculates it with the closed formula from the anchor. */
  onShowClock: (cb) => ipcRenderer.on('show-clock', (e, anchor) => cb(anchor)),
  /* The word time anchor page may set up the listener late. The final anchor stops here. */
  onLyricsClock: (cb) => lyricsClockEvents.subscribe(cb),
  /* Playing piece anchor. The location does not come EVERY SQUARE; source only occasionally
     It updates, and the window calculates the value in between.
     (see src/shared/nowplaying.js) */
  onNowPlaying: (cb) => nowPlayingEvents.subscribe(cb),
  nowPlayingCurrent: () => ipcRenderer.invoke('nowplaying:current'),
  onNowPlayingPreview: (cb) => ipcRenderer.on('nowplaying:preview', (_e, pulse) => cb(pulse)),
  onNativeAudio: (cb) => ipcRenderer.on('native-audio', (e, frame) => cb(frame)),
  sendAudioMeter: (data) => ipcRenderer.send('audio-meter', data),
  sendMessage: (msg) => ipcRenderer.send('visualizer-message', msg),
  // Studio presets are kept in the main process (so that settings.json does not become bloated)
  getPresets: () => ipcRenderer.invoke('presets:list'),
  onPresets: (cb) => ipcRenderer.on('presets', (e, list) => cb(list)),
  // Change broadcast (#574): just changes instead of the entire list
  onPresetsDelta: (cb) => ipcRenderer.on('presets-delta', (e, d) => cb(d)),
  presetsHead: () => ipcRenderer.invoke('presets:head'),
  presetsSince: (gen) => ipcRenderer.invoke('presets:since', gen),
  /* MilkDrop texture pack: preset requests its own image by name
     (`sampler_worms` -> `worms.jpg`). Only selected in configuration
     reading the inside of the folder; Scope checking is in the main process. */
  milkdropTextures: () => ipcRenderer.invoke('milkdrop:textures'),
  milkdropTexture: (name) => ipcRenderer.invoke('milkdrop:texture', name),
  logoLibRead: (id) => ipcRenderer.invoke('logo-lib:read', id),
  lyricsLibSnapshot: () => ipcRenderer.invoke('lyrics-lib:snapshot'),
  lyricsLibRead: (id) => ipcRenderer.invoke('lyrics-lib:read', id),
  onLyricsLib: (cb) => ipcRenderer.on('lyrics-lib', (e, items) => cb(items)),
  floatingClose: () => ipcRenderer.send('floating:close'),
  floatingSnap: (where) => ipcRenderer.send('floating:snap', where),
  floatingSize: (kind) => ipcRenderer.send('floating:size', kind),
  onWindowChrome: (cb) => ipcRenderer.on('window-chrome', (e, st) => cb(st)),
  setGeometryLock: (locked) => ipcRenderer.send('visualizer:geometry-lock', !!locked),
  getGeometryLock: () => ipcRenderer.invoke('visualizer:geometry-lock-get'),
  // Leader's MilkDrop selection (#585): comes if this window is a follower
  onMdFollow: (cb) => ipcRenderer.on('md-follow', (e, p) => cb(p)),
  /* MilkDrop sprites (#577): initialization/delete commands come to each engine;
     the image is requested by ID, the path remains in the main process. Keys of the window
     (K + two digits...) sends the command to the main process. */
  onMdSprite: (cb) => ipcRenderer.on('md-sprite', (e, c) => cb(c)),
  milkdropSpriteImage: (key) => ipcRenderer.invoke('milkdrop:sprite-image', key),
  milkdropSprite: (req) => ipcRenderer.invoke('milkdrop:sprite', req),
});
