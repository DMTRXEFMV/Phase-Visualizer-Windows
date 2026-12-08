/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Hyperlink to the MilkDrop thumbnail window (#575). Engine's texture requests
   through the same channels as the visualizer (same two folders, same control); work
   A separate hyperlink to retrieve and return the result. */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  milkdropTextures: () => ipcRenderer.invoke('milkdrop:textures'),
  milkdropTexture: (name) => ipcRenderer.invoke('milkdrop:texture', name),
});

contextBridge.exposeInMainWorld('thumbs', {
  onJob: (cb) => ipcRenderer.on('thumbs:job', (e, job) => cb(job)),
  done: (key, result) => ipcRenderer.send('thumbs:done', key, result),
  ready: () => ipcRenderer.send('thumbs:ready'),
});
