/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Finds which device is producing the system sound.
 *
 * "Hear what's playing on the computer" appears in three different ways on three platforms, and
 *difference is a detail that the rest of the code should never see:
 *
 * win32 Output device opens to capture directly (WASAPI loopback).
 * linux PulseAudio/PipeWire an automatic "monitor" source to each output
 * gives; This is an INPUT device. Code looking for output in Linux
 * selects the speaker and tries to turn it on as if logged in and fails.
 * Darwin CoreAudio DOES NOT PROVIDE LOOPBACK. System sound is only user-configured.
 * heard through a virtual device (such as BlackHole); It is also an introduction.
 *
 * This is a pure module: the behavior of the platforms we cannot run can only be
 * can be tested like this. Both the helper process and the tests use the same rule. */
(function () {
  /* Like "Monitor of Built-in Audio" / "alsa_output...analog-stereo.monitor"
     names. Matches the word boundary so that a name like "Mic with Monitor"
     Do not accidentally trip it. */
  const MONITOR_RE = /(^|[^a-z])monitor([^a-z]|$)/i;

  /* Common virtual audio devices in macOS. Before the user installs one of them
     system audio cannot be captured. */
  const VIRTUAL_RE = /blackhole|soundflower|loopback audio|vb-?cable|virtual (audio|cable)/i;

  /* Does this device play "what is played on the computer"? */
  function isLoopbackDevice(device, platform) {
    if (!device || !device.name) return false;
    const p = platform || process.platform;
    if (p === 'linux') return device.kind === 'input' && MONITOR_RE.test(device.name);
    if (p === 'darwin') return device.kind === 'input' && VIRTUAL_RE.test(device.name);
    return device.kind === 'output';
  }

  /* Prints the loopback sign on the list. The interface allows the user to use this
     Shows which device is outputting system audio — a dime a dozen in Linux
     Choosing between monitor names is otherwise guesswork. */
  function markLoopback(devices, platform) {
    return (devices || []).map((d) =>
      Object.assign({}, d, { loopback: isLoopbackDevice(d, platform) })
    );
  }

  /* Which device to choose when asked for default.
     The order matters: first, the device that ACTUALLY outputs system audio on this platform,
     then default output, then first thing at hand. */
  function pickDefault(devices, platform) {
    const all = markLoopback(devices, platform);
    return (
      all.find((d) => d.loopback && d.isDefault) ||
      all.find((d) => d.loopback) ||
      all.find((d) => d.kind === 'output' && d.isDefault) ||
      all.find((d) => d.kind === 'output') ||
      all[0] ||
      null
    );
  }

  /* If system audio is not captured at all on this platform, tell me why.
     Silently falling into the microphone, the user can use the wrong source for hours.
     causes him to listen. */
  function loopbackAdvice(devices, platform) {
    const p = platform || process.platform;
    if (markLoopback(devices, p).some((d) => d.loopback)) return null;
    if (p === 'darwin') {
      return {
        code: 'NO_LOOPBACK_DARWIN',
        message:
          'macOS cannot capture system audio on its own. Install a virtual audio device such as BlackHole (free), route your output through it, and select it here.',
      };
    }
    if (p === 'linux') {
      return {
        code: 'NO_LOOPBACK_LINUX',
        message:
          'No monitor source was found. PulseAudio or PipeWire normally exposes one per output — check that the audio server is running.',
      };
    }
    return {
      code: 'NO_LOOPBACK_WIN32',
      message: 'No playback device was found to capture. Check Windows Sound settings.',
    };
  }

  const api = { isLoopbackDevice, markLoopback, pickDefault, loopbackAdvice, MONITOR_RE, VIRTUAL_RE };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.SVAudioDevices = api;
})();
