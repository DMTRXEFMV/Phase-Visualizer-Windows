/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Video decoding way: default software, optional hardware.

   WHY
   The media layer draws the video on the canvas without putting it in the DOM. of Chromium
   hardware decoder (D3D11 on Windows) can render such video only window
   It produces frames as they are presented through the desktop compositor. Measured:
   - full screen visualizer (skip Windows compositor and go directly
     offers): 0.3 frames per second, inserted at end of loop;
   - Spout/Syphon window (off-screen drawing): same;
   - when one of them was open, the panel preview also stopped;
   - when a 1 pixel window overlaps the corner of the same full screen window
     60 frames per second when the taskbar preview is opened.
   The broadcast layer was fluid because it was drawn in OBS's own browser.
   With the software decoder (FFmpegVideoDecoder) all three are at 60 frames per second and
   smooth loop; independent of the solving presentation path. Chromium already on Linux
   solves it with software; The switch works the same on macOS.

   PRICE
   About half a core per 1080p60. Chromium supports HEVC/H.265 only
   playing with hardware: setting must be turned on for these videos (reboot
   wants). The choice must be given to Chromium before opening windows; that's why
   The settings file is read directly at startup. */
const fs = require('./phase-files').fs;

// From the raw text of the settings file: is hardware decoding on (broken/none = off)
function wantsHardwareDecode(raw) {
  if (!raw) return false;
  try {
    // Notepad can add UTF-8 BOM; extract like main settings installer
    const cfg = JSON.parse(String(raw).replace(/^\uFEFF/, ''));
    return !!(cfg && cfg.power && cfg.power.hwVideoDecode === true);
  } catch {
    return false;
  }
}

/* Called BEFORE app.ready. Return: is hardware decoding used. */
function applyVideoDecodePolicy(app, settingsPath) {
  let raw = null;
  try { raw = fs.readFileSync(settingsPath, 'utf8'); } catch { /* first opening */ }
  const hw = wantsHardwareDecode(raw);
  if (!hw) app.commandLine.appendSwitch('disable-accelerated-video-decode');
  return hw;
}

module.exports = { wantsHardwareDecode, applyVideoDecodePolicy };
