/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';

const { contextBridge, ipcRenderer, clipboard } = require('electron');

/* The word time anchor may set up the panel listener late. The final anchor stops here. */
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
const lyricsClockEvents = createLateEvent();
ipcRenderer.on('lyrics-clock', (_e, anchor) => lyricsClockEvents.push(anchor));

/* The interface needs to know the platform: Windows Dynamic Lighting only
   It makes sense on Windows, Spout only on Windows, Syphon only on macOS.
   No need for IPC; preload is already running on the main process side. */
contextBridge.exposeInMainWorld('SV_PLATFORM', {
  os: process.platform,
  isWindows: process.platform === 'win32',
  isMac: process.platform === 'darwin',
  isLinux: process.platform === 'linux',
});

contextBridge.exposeInMainWorld('api', {
  // Dashboard (native Electron API assurance)
  copyToClipboard: (text) => {
    try {
      clipboard.writeText(String(text || ''));
      return true;
    } catch {
      return false;
    }
  },

  // Sorgular
  getDisplays: () => ipcRenderer.invoke('get-displays'),
  importMilk: () => ipcRenderer.invoke('presets:import-milk'),
  /* MilkDrop texture pack folder. Selection in the panel, reading in the visualizer;
     Both see only the selected folder. */
  pickMilkdropTextures: () => ipcRenderer.invoke('milkdrop:pick-textures'),
  milkdropTextures: () => ipcRenderer.invoke('milkdrop:textures'),
  /* The live preview of the panel also runs the same engine and changes the texture to this one.
     requests by call (#586). There was only a list call here; preview
     It was drawing noise instead of texture because it couldn't import the file. */
  milkdropTexture: (name) => ipcRenderer.invoke('milkdrop:texture', name),
  /* MilkDrop sprites (#577): milk_img.ini selection and list, commands,
     commands and images that the preview receives. */
  pickMilkdropSprites: () => ipcRenderer.invoke('milkdrop:pick-sprites'),
  milkdropSprites: () => ipcRenderer.invoke('milkdrop:sprites'),
  milkdropSprite: (req) => ipcRenderer.invoke('milkdrop:sprite', req),
  milkdropSpriteImage: (key) => ipcRenderer.invoke('milkdrop:sprite-image', key),
  onMdSprite: (cb) => ipcRenderer.on('md-sprite', (e, c) => cb(c)),
  logoLibList: () => ipcRenderer.invoke('logo-lib:list'),
  logoLibRead: (id) => ipcRenderer.invoke('logo-lib:read', id),
  logoLibRemove: (id) => ipcRenderer.invoke('logo-lib:remove', id),
  logoLibImport: () => ipcRenderer.invoke('logo-lib:import'),
  mediaLibList: () => ipcRenderer.invoke('media-lib:list'),
  mediaLibRemove: (id) => ipcRenderer.invoke('media-lib:remove', id),
  mediaLibImport: () => ipcRenderer.invoke('media-lib:import'),
  lyricsLibList: () => ipcRenderer.invoke('lyrics-lib:list'),
  lyricsLibSnapshot: () => ipcRenderer.invoke('lyrics-lib:snapshot'),
  lyricsLibRead: (id) => ipcRenderer.invoke('lyrics-lib:read', id),
  lyricsLibRemove: (id) => ipcRenderer.invoke('lyrics-lib:remove', id),
  lyricsLibUpdate: (id, patch) => ipcRenderer.invoke('lyrics-lib:update', id, patch),
  lyricsLibImport: () => ipcRenderer.invoke('lyrics-lib:import'),
  onLyricsLib: (cb) => ipcRenderer.on('lyrics-lib', (e, items) => cb(items)),
  toggleFloating: () => ipcRenderer.invoke('floating:toggle'),
  floatingIsOpen: () => ipcRenderer.invoke('floating:is-open'),
  floatingSnap: (where) => ipcRenderer.invoke('floating:snap', where),
  floatingSize: (kind) => ipcRenderer.invoke('floating:size', kind),
  // Live recording and snapshot
  saveRecording: (data, opts) => ipcRenderer.invoke('record:save', { data, opts }),
  saveSnapshot: (dataUrl) => ipcRenderer.invoke('record:snapshot', { dataUrl }),
  getOutputDevices: () => ipcRenderer.invoke('get-output-devices'),
  diagnoseAudio: () => ipcRenderer.invoke('diagnose-audio'),
  repairAudio: () => ipcRenderer.invoke('repair-audio'),
  getSettings: () => ipcRenderer.invoke('get-settings'),
  visualizerIsOpen: () => ipcRenderer.invoke('visualizer-is-open'),
  getVisualizerStatus: () => ipcRenderer.invoke('get-visualizer-status'),

  // Live preview (in-panel): toggle audio frame streaming
  subscribePreview: (on) => ipcRenderer.send('preview:subscribe', on),
  /* When the preview is the leader (visualizer window and Spout/Syphon
     when absent) MilkDrop selection: web output follows (#585). */
  sendMdLive: (p) => ipcRenderer.send('md-live', p),
  onNativeAudio: (cb) => ipcRenderer.on('native-audio', (e, frame) => cb(frame)),

  // Actions
  openVisualizer: (displayId) => ipcRenderer.invoke('open-visualizer', displayId),
  closeVisualizer: () => ipcRenderer.invoke('close-visualizer'),
  updateConfig: (config) => ipcRenderer.send('update-config', config),
  // Top-level keys changing only (while dragging slider, #695)
  patchConfig: (patch) => ipcRenderer.send('patch-config', patch),
  // Interface language: system dialogs and broadcast pages should also comply with this
  setUiLanguage: (locale) => ipcRenderer.send('ui-language', locale),

  // JSON import/export (templates, background and all app settings)
  exportJson: (name, data) => ipcRenderer.invoke('file:export-json', name, data),
  importJson: (title) => ipcRenderer.invoke('file:import-json', title),

  // Video export
  gpuAvailable: () => ipcRenderer.invoke('export:gpu-available'),
  pickExportAudio: () => ipcRenderer.invoke('export:pick-audio'),
  pickExportOutput: (name) => ipcRenderer.invoke('export:pick-output', name),
  startExport: (opts) => ipcRenderer.invoke('export:start', opts),
  cancelExport: () => ipcRenderer.invoke('export:cancel'),
  onExportProgress: (cb) => ipcRenderer.on('export-progress', (e, d) => cb(d)),
  onExportDone: (cb) => ipcRenderer.on('export-done', (e, d) => cb(d)),

  // Studio presets (user's own shader/variation designs)
  listPresets: () => ipcRenderer.invoke('presets:list'),
  savePreset: (preset) => ipcRenderer.invoke('presets:save', preset),
  deletePreset: (id) => ipcRenderer.invoke('presets:delete', id),
  savePresets: (list) => ipcRenderer.invoke('presets:save-many', list),
  openPresetsFolder: () => ipcRenderer.invoke('presets:open-folder'),
  importShaderText: () => ipcRenderer.invoke('presets:import-text'),
  onPresets: (cb) => ipcRenderer.on('presets', (e, list) => cb(list)),
  // Change publication and bulk commit progress (#574)
  onPresetsDelta: (cb) => ipcRenderer.on('presets-delta', (e, d) => cb(d)),
  presetsHead: () => ipcRenderer.invoke('presets:head'),
  presetsSince: (gen) => ipcRenderer.invoke('presets:since', gen),
  onPresetsProgress: (cb) => ipcRenderer.on('presets-progress', (e, p) => cb(p)),
  /* MilkDrop library (#574): scan returns a digest and ID,
     import with the same ID; file lists remain in the main process. */
  pickMilkdropLibrary: (kind) => ipcRenderer.invoke('milkdrop:library-pick', kind),
  discoverMilkdropLibraries: () => ipcRenderer.invoke('milkdrop:library-discover'),
  rescanMilkdropLibrary: (token) => ipcRenderer.invoke('milkdrop:library-rescan', token),
  importMilkdropLibrary: (token) => ipcRenderer.invoke('milkdrop:library-import', token),
  onMilkdropLibraryProgress: (cb) => ipcRenderer.on('milkdrop:library-progress', (e, p) => cb(p)),
  /* Thumbnails (#575): visible IDs requested; those who are ready
     key immediately, with `milkdrop:thumb` as the rest is drawn. visual
     From `sv-thumb://t/<key>.webp`. */
  milkdropThumbs: (ids) => ipcRenderer.invoke('milkdrop:thumbs', ids),
  onMilkdropThumb: (cb) => ipcRenderer.on('milkdrop:thumb', (e, t) => cb(t)),

  // Broadcast output (OBS browser source + mobile controller)

  // OSC receiver
  // OSC output (#437)

  // Update check (#640)
  updatesState: () => ipcRenderer.invoke('updates:state'),
  updatesCheck: () => ipcRenderer.invoke('updates:check'),
  updatesSkip: () => ipcRenderer.invoke('updates:skip'),
  updatesDownload: () => ipcRenderer.invoke('updates:download'),
  updatesInstall: () => ipcRenderer.invoke('updates:install'),
  updatesOpen: (which) => ipcRenderer.invoke('updates:open', which === 'asset' ? 'asset' : 'release'),
  onUpdatesStatus: (cb) => ipcRenderer.on('updates:status', (e, s) => cb(s)),

  // media layer
  pickVideo: () => ipcRenderer.invoke('media:pick-video'),
  reportVideoDevices: (devices) => ipcRenderer.send('report-video-devices', devices),

  // Setting change from remote control (refreshes panel copy)
  /* Crash protection events: ESC blocked / window reopened /
     It was abandoned because it constantly crashed. */
  onProtectionBlocked: (cb) => ipcRenderer.on('protection-blocked', () => cb()),
  onProtectionRecovered: (cb) => ipcRenderer.on('protection-recovered', (e, id) => cb(id)),
  onProtectionGaveUp: (cb) => ipcRenderer.on('protection-gave-up', (e, id) => cb(id)),
  /* Send the showtime anchor to all visualizer windows.
     It is called only when the transport state changes. */
  sendShowClock: (anchor) => ipcRenderer.send('show-clock', anchor),
  /* Promise hour. Only play, pause, and stop send anchors. */
  sendLyricsClock: (anchor) => ipcRenderer.send('lyrics-clock', anchor),
  onLyricsClock: (cb) => lyricsClockEvents.subscribe(cb),
  // Playing track: keeps reading while panel preview is open
  // Per-application audio capture: applications that currently have an audio session
  listAudioApps: () => ipcRenderer.invoke('app-audio:list'),
  appAudioStatus: () => ipcRenderer.invoke('app-audio:status'),
  nowPlayingSubscribe: (on) => ipcRenderer.send('nowplaying:subscribe', !!on),
  applicationInformation: () => ipcRenderer.invoke('app:information'),
  openInformation: (destination) => ipcRenderer.invoke('app:open-information', destination),
  nowPlayingPreview: (layerId = null) => ipcRenderer.send('nowplaying:preview', layerId),
  onNowPlayingPreview: (cb) => ipcRenderer.on('nowplaying:preview', (_e, pulse) => cb(pulse)),
  nowPlayingStatus: () => ipcRenderer.invoke('nowplaying:status'),
  nowPlayingCurrent: () => ipcRenderer.invoke('nowplaying:current'),
  onNowPlaying: (cb) => ipcRenderer.on('now-playing', (e, st) => cb(st)),
  onExternalConfig: (cb) => ipcRenderer.on('external-config', (e, c) => cb(c)),

  // Live recording and snapshot
  saveRecording: (bytes, opts) => ipcRenderer.invoke('record:save', bytes, opts),
  saveSnapshot: (dataUrl) => ipcRenderer.invoke('snapshot:save', dataUrl),

  // Events (main process -> admin)
  onVisualizerStatus: (cb) =>
    ipcRenderer.on('visualizer-status', (e, data) => cb(data)),
  onDisplaysChanged: (cb) =>
    ipcRenderer.on('displays-changed', (e, data) => cb(data)),
  onRemoteAction: (cb) => ipcRenderer.on('remote-action', (e, action) => cb(action)),
  onMainFault: (cb) => ipcRenderer.on('main-fault', (e, info) => cb(info)),
  onAudioMeter: (cb) => ipcRenderer.on('audio-meter', (e, data) => cb(data)),
  onAudioSourceStatus: (cb) => ipcRenderer.on('audio-source-status', (e, data) => cb(data)),
  onVisualizerMessage: (cb) =>
    ipcRenderer.on('visualizer-message', (e, msg) => cb(msg)),
  onRequestConfirmClose: (cb) => ipcRenderer.on('request-confirm-close', () => cb()),
  confirmCloseApproved: () => ipcRenderer.send('confirm-close-approved'),

  /* Other copies using the same settings folder and settings file conflict
     (#564). choice: 'keep' | 'load' (on disk
     load settings). */
  instanceStatus: () => ipcRenderer.invoke('instances:status'),
  onInstanceStatus: (cb) => ipcRenderer.on('instance-status', (e, st) => cb(st)),
  resolveSettingsConflict: (choice) => ipcRenderer.invoke('settings-conflict:resolve', choice),
});
