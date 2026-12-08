/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('exp', {
  // Main process -> render: job description (audio + size + fps + config)
  onJob: (cb) => ipcRenderer.on('export:job', (e, job) => cb(job)),

  // render -> main process
  ready: (totalFrames) => ipcRenderer.send('export:ready', totalFrames),
  // Send an RGBA frame; waits (back pressure) until the main process writes to ffmpeg.stdin.
  // If the return is { cancel: true }, the rendering is stopped.
  sendFrame: (data, index) => ipcRenderer.invoke('export:frame', data, index),
  progress: (done, total) => ipcRenderer.send('export:progress', { done, total }),
  finish: () => ipcRenderer.send('export:finish'),
  cancelled: () => ipcRenderer.send('export:cancelled'),
  error: (msg) => ipcRenderer.send('export:error', msg),
});

/* The MilkDrop engine requests textures via `window.api` (#586). outward
   The streamer didn't have that bridge at all, so textured presets added noise to the video.
   was being drawn. Only two texture calls are opened; The rest is not on this page. */
contextBridge.exposeInMainWorld('api', {
  milkdropTextures: () => ipcRenderer.invoke('milkdrop:textures'),
  milkdropTexture: (name) => ipcRenderer.invoke('milkdrop:texture', name),
});
