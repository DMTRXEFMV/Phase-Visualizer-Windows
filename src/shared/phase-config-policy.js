/* Phase Visualizer. Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
(function (scope) {
  const removed = new Set(['mcp', 'osc', 'oscOut', 'stream', 'audioBridge', 'redundancy', 'lighting', 'openrgb', 'artnet', 'textureShare', 'control']);
  function strip(value, depth = 0) {
    if (value == null) return value;
    if (typeof value !== 'object' || Array.isArray(value) || depth > 32) throw new TypeError('Некорректная конфигурация Phase');
    const out = {};
    for (const key of Object.keys(value)) {
      if (removed.has(key) || ['__proto__', 'prototype', 'constructor'].includes(key)) continue;
      out[key] = value[key];
    }
    if (Array.isArray(out.layers)) out.layers = out.layers.map(layer => layer && typeof layer === 'object' && layer.settings
      ? { ...layer, settings: strip(layer.settings, depth + 1) } : layer);
    if (Array.isArray(out.scenes)) out.scenes = out.scenes.map(scene => scene && typeof scene === 'object' && scene.data
      ? { ...scene, data: strip(scene.data, depth + 1) } : scene);
    return out;
  }
  const api = Object.freeze({ strip });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else scope.SVPhaseConfig = api;
})(typeof window !== 'undefined' ? window : globalThis);
