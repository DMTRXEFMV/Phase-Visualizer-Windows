/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Per-application audio capture — rules.
 *
 * "Listen to the sound of this app" is based on three separate things on three platforms and this
 *difference is a detail that the rest of the code should not see:
 *
 * win32 WASAPI process loopback. ActivateAudioInterfaceAsync
 * VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK path and target process
 * ID is given. This API does not exist before Windows build 20348.
 * darwin ScreenCaptureKit. Per-app audio before macOS 13
 * no supported path; user needs to set up virtual device.
 * Linux PipeWire/PulseAudio separates each application stream (sink-input)
 * indicates, connect from there.
 *
 * This is a pure module: the behavior of the platforms we cannot run can only be
 * can be tested like this. (see src/shared/audio-devices.js — same reasoning.) */
(function () {
  // Windows structure from which the process loopback API comes
  const WIN_MIN_BUILD = 20348;
  // ScreenCaptureKit ile uygulama sesi
  const MAC_MIN_MAJOR = 13;

  const MODES = ['include', 'exclude'];
  const DEFAULT_MODE = 'include';

  /* Build number from os.release() version. "10.0.28020" on Windows,
     macOS comes with Darwin kernel version ("22.6.0"). */
  function releaseParts(release) {
    return String(release || '').split('.').map((n) => parseInt(n, 10) || 0);
  }

  /* Darwin core version is NOT macOS version: Darwin 22 = macOS 13.
     The constant difference is 9. */
  function macMajorFromDarwin(release) {
    const darwin = releaseParts(release)[0] || 0;
    return darwin ? darwin - 9 : 0;
  }

  /* Can this platform capture audio per app?
     `code` for the interface to select the correct message; `message` is the last resort. */
  function support(platform, release, opts) {
    const p = platform || process.platform;
    const o = opts || {};
    if (p === 'win32') {
      const build = releaseParts(release)[2] || 0;
      if (build && build < WIN_MIN_BUILD) {
        return {
          supported: false,
          code: 'WIN_TOO_OLD',
          message: 'Per-application capture requires Windows build ' + WIN_MIN_BUILD
            + ' or newer; this computer has ' + build + '.',
        };
      }
      return { supported: true, code: 'OK', message: '' };
    }
    if (p === 'darwin') {
      const major = macMajorFromDarwin(release);
      if (major && major < MAC_MIN_MAJOR) {
        return {
          supported: false,
          code: 'MAC_TOO_OLD',
          message: 'Per-application capture requires macOS ' + MAC_MIN_MAJOR
            + ' or newer (ScreenCaptureKit).',
        };
      }
      return { supported: true, code: 'OK', message: '' };
    }
    if (p === 'linux') {
      /* Without PipeWire or PulseAudio, application streams are invisible.
         The caller tells which one exists; This is where the decision rule stops. */
      if (o.pipewire || o.pulse) return { supported: true, code: 'OK', message: '' };
      return {
        supported: false,
        code: 'NO_SOUND_SERVER',
        message: 'Per-application audio capture requires PipeWire or PulseAudio.',
      };
    }
    return {
      supported: false,
      code: 'UNSUPPORTED_PLATFORM',
      message: 'This operating system has no per-application audio capture.',
    };
  }

  // ------------------------------------------------------------- source format

  /* The source list contains both the device name (text) and the application target (object).
     can carry it. Because legacy configurations only contain text
     Both are accepted. */
  function isAppSource(src) {
    return !!src && typeof src === 'object' && src.kind === 'app';
  }

  /* Normalizes an application resource. `match` of the executable
     is its name (like chrome.exe) — NOT THE PROCESS ID. ID at every startup
     changing; island to retrieve a saved destination.
     there is need. `pid` is the hint for that session only. */
  function normalizeApp(src) {
    if (!isAppSource(src)) return null;
    const mode = MODES.indexOf(src.mode) >= 0 ? src.mode : DEFAULT_MODE;
    const match = String(src.match || '').trim();
    if (!match) return null;
    return {
      kind: 'app',
      match,
      mode,
      label: String(src.label || '').trim() || match,
      pid: Number(src.pid) > 0 ? Number(src.pid) : 0,
    };
  }

  /* EXCLUSION limited to single application.

     The operating system interface takes a single process ID: "other than
     everything". If we opened two separate exclusion streams, each
     it would also carry the voice of the practice; When you mix the two, that sound comes out twice.
     counted and the level would inflate. There is no such problem in include mode,
     As many applications as desired can be selected there. */
  function limitExclude(apps) {
    const list = Array.isArray(apps) ? apps : [];
    const firstExclude = list.findIndex((a) => a.mode === 'exclude');
    if (firstExclude < 0) return list;
    return [list[firstExclude]];
  }

  /* It divides the mixed list into two parts: devices and applications. capture
     The assistant opens the two with separate backends but writes to the same mix. */
  function splitSources(sources) {
    const list = Array.isArray(sources) ? sources : [sources];
    const devices = [];
    const apps = [];
    for (const s of list) {
      if (isAppSource(s)) {
        const a = normalizeApp(s);
        if (a) apps.push(a);
      } else if (typeof s === 'string' && s) {
        devices.push(s);
      }
    }
    return { devices, apps: limitExclude(apps) };
  }

  // ------------------------------------------------------------------------------- target matching

  const baseName = (s) => String(s || '').split(/[\\/]/).pop().toLowerCase();

  /* Finds the registered target among running processes.
     Order matters: if the ID saved first STILL belongs to the same app,
     then the loudest/oldest process by name.

     Storing the identity alone was not enough: the user closed the application and
     When he opened it, the identity would change and the resource would silently become idle. */
  function resolveTarget(app, processes) {
    const a = normalizeApp(app);
    if (!a) return null;
    const list = Array.isArray(processes) ? processes : [];
    const want = baseName(a.match);

    if (a.pid) {
      const byPid = list.find((p) => Number(p.pid) === a.pid);
      if (byPid && baseName(byPid.name) === want) {
        return { pid: Number(byPid.pid), name: byPid.name, matched: 'pid' };
      }
    }

    const byName = list.filter((p) => baseName(p.name) === want);
    if (!byName.length) return null;

    /* There can be more than one process with the same name (browsers). sound maker
       prefer; If none of them are removing the oldest one (usually the main process). */
    const active = byName.filter((p) => p.audible);
    const pool = active.length ? active : byName;
    const best = pool.slice().sort((x, y) => (Number(x.pid) || 0) - (Number(y.pid) || 0))[0];
    return { pid: Number(best.pid), name: best.name, matched: active.length ? 'audible' : 'name' };
  }

  /* The list of candidates to be displayed in the interface. Processes with audio sessions are first
     then by name; dozens of sub-processes of the same application are reduced to a single line. */
  function candidates(processes) {
    const list = Array.isArray(processes) ? processes : [];
    const byName = new Map();
    for (const p of list) {
      if (!p || !p.name) continue;
      const key = baseName(p.name);
      const prev = byName.get(key);
      if (!prev) {
        byName.set(key, {
          match: p.name,
          label: p.label || p.name,
          pid: Number(p.pid) || 0,
          audible: !!p.audible,
          count: 1,
        });
        continue;
      }
      prev.count++;
      // Let the sound-making process represent the list
      if (p.audible && !prev.audible) {
        prev.audible = true;
        prev.pid = Number(p.pid) || prev.pid;
        if (p.label) prev.label = p.label;
      }
    }
    return Array.from(byName.values()).sort((a, b) => {
      if (a.audible !== b.audible) return a.audible ? -1 : 1;
      return String(a.label).localeCompare(String(b.label), 'tr');
    });
  }

  const api = {
    WIN_MIN_BUILD, MAC_MIN_MAJOR, MODES, DEFAULT_MODE,
    support, macMajorFromDarwin,
    isAppSource, normalizeApp, splitSources, limitExclude,
    resolveTarget, candidates, baseName,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.SVAppAudio = api;
})();
