/* Phase Visualizer. Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
const path = require('node:path'), fs = require('node:fs');
const ENV_KEYS = ['SystemRoot','WINDIR','TEMP','TMP','LOCALAPPDATA','APPDATA','USERPROFILE'];
function cleanEnvironment(source) {
  const out = {}, entries = Object.entries(source || {});
  for (const key of ENV_KEYS) {
    const entry = entries.find(([name,value]) => name.toLowerCase() === key.toLowerCase() && typeof value === 'string');
    if (entry) out[key] = entry[1];
  }
  return out;
}
function audioRunner(execPath, source) {
  if (typeof execPath !== 'string' || !/^[a-z]:[\\/]/i.test(execPath) || !/\.exe$/i.test(execPath)) throw new Error('Недоступен комплектный runtime Phase.');
  return { exe: execPath, kind: 'self', env: { ...cleanEnvironment(source), ELECTRON_RUN_AS_NODE: '1' } };
}
function helperCandidate(name, resourcesPath, moduleDir) {
  if (!['smtc-helper.exe','app-audio-helper.exe'].includes(name)) return null;
  let resources = resourcesPath;
  if (!resources && typeof moduleDir === 'string' && /[\\/]app\.asar(?:\.unpacked)?[\\/]src[\\/]main$/i.test(moduleDir)) {
    resources = path.win32.resolve(moduleDir,'..','..','..');
  }
  if (typeof resources !== 'string' || !/^[a-z]:[\\/]/i.test(resources) || path.win32.basename(resources).toLowerCase() !== 'resources') return null;
  return path.win32.join(resources,'bin',name);
}
function installedHelper(name, resourcesPath, moduleDir, filesystem = fs) {
  const candidate = helperCandidate(name,resourcesPath,moduleDir);
  if (!candidate) return null;
  try { const info = filesystem.lstatSync(candidate); return info.isFile() && !info.isSymbolicLink() ? candidate : null; } catch { return null; }
}
module.exports = { cleanEnvironment, audioRunner, helperCandidate, installedHelper };
