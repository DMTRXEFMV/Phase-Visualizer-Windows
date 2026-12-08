/* Phase Visualizer. Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
// Renderer request policy. This does not sandbox Node, native helpers or shell tools.
const installed = new WeakSet();
function isLocalRequest(value) {
  try {
    const url = new URL(value);
    if (url.protocol === 'file:') return !url.hostname || url.hostname === 'localhost';
    return ['sv-media:', 'sv-logo:', 'sv-thumb:', 'blob:', 'data:', 'devtools:'].includes(url.protocol);
  } catch { return false; }
}
function installOnSession(session, { allowFile } = {}) {
  if (installed.has(session)) return;
  session.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !isLocalRequest(details.url) || (details.url.startsWith('file:') && !!allowFile && !allowFile(details.url)) }));
  installed.add(session);
}
module.exports = { isLocalRequest, installOnSession };
