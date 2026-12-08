/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Per-application audio capture — finds and runs the helper process.
 *
 * The capture itself is in a separate binary (see native/app-audio-helper):
 * WASAPI's process loopback comes via COM and is sent from Node
 * cannot be called. Here we just ask "where is the binary, which process will we target,
 There is "how to start".
 *
 * The rules part was kept separate and pure (src/shared/app-audio.js) which
 * Platforms that we cannot run can also be tested. */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn, spawnSync } = require('child_process');
const appAudio = require('../shared/app-audio.js');
const launchPolicy = require('./runtime-launch-policy');

const EXE = 'app-audio-helper.exe';

/* In the packaged application the binary is under resources/bin; dotnet in development
   in the published folder. Order matters: the packed path must come first, otherwise
   Shadows an old build on the development machine. */
function helperPath() {
  if (process.platform !== 'win32') return null;
  return launchPolicy.installedHelper(EXE, process.resourcesPath, __dirname);
}

/* Can the feature be used on this machine? There are two separate reasons and it depends on the user.
   It should be said which: the operating system does not support it, or
   Is there no helper binary (a package compiled without dotnet). */
function availability() {
  const sup = appAudio.support(process.platform, os.release(), linuxServers());
  if (!sup.supported) return { available: false, code: sup.code, message: sup.message };
  if (process.platform !== 'win32') {
    return {
      available: false,
      code: 'NOT_IMPLEMENTED',
      message: 'Per-application audio capture currently works on Windows only.',
    };
  }
  if (!helperPath()) {
    return {
      available: false,
      code: 'NO_HELPER',
      message: 'The audio capture helper was not found; this build may have been made without .NET.',
    };
  }
  return { available: true, code: 'OK', message: '' };
}

/* Which audio server is in Linux? The decision rule is in the pure module, the detection is here. */
function linuxServers() { return {}; }

/* Applications that currently have an audio session. Not raw process list: user
   should not choose from hundreds of background processes. */
function list() {
  const exe = helperPath();
  if (!exe) return [];
  try {
    const r = spawnSync(exe, ['--list'], {
      encoding: 'utf-8', windowsHide: true, timeout: 5000,
      shell: false, cwd: path.dirname(exe), env: launchPolicy.cleanEnvironment(process.env),
    });
    if (r.status !== 0 || !r.stdout) return [];
    const parsed = JSON.parse(r.stdout.trim() || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/* Finds the saved target among the current processes. ID at every startup
   Since it changes, the matching is done according to ADA (see app-audio.resolveTarget). */
function resolve(app) {
  return appAudio.resolveTarget(app, list());
}

function spawnCapture(pid, mode) {
  const exe = helperPath();
  if (!exe || !(pid > 0)) return null;
  return spawn(exe, ['--capture', String(pid), mode === 'exclude' ? 'exclude' : 'include'], {
    windowsHide: true, shell: false, cwd: path.dirname(exe),
    env: launchPolicy.cleanEnvironment(process.env),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

module.exports = {
  helperPath, availability, list, resolve, spawn: spawnCapture, linuxServers,
};
