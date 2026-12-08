/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Top right gear → single Settings category.

   Removed old modal (settingsBackdrop); language / protection / wide range /
   updates are in the Settings category on the left rail. admin.js SVPanel.openSettings
   saves; this file just forwards the click there. */
(() => {
  const button = document.getElementById('settingsBtn');
  if (!button) return;

  function openUnifiedSettings() {
    if (window.SVPanel && typeof window.SVPanel.openSettings === 'function') {
      window.SVPanel.openSettings();
      return;
    }
    /* If admin.js has not yet been loaded, it is deferred once. */
    setTimeout(openUnifiedSettings, 0);
  }

  button.addEventListener('click', openUnifiedSettings);
})();