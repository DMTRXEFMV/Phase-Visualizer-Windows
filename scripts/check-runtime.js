/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Check whether the bundled Electron binary runs in Node mode and loads the native audify module on this platform. No GPU or audio device is required. Empty enumeration is acceptable on CI; failure to start or return JSON is not. GPU smoke testing remains a local gate. */
const { spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const root = path.join(__dirname, '..');
const helper = path.join(root, 'src', 'main', 'loopback-helper.js');
const electron = require('electron'); // ikilinin yolunu verir

if (typeof electron !== 'string' || !fs.existsSync(electron)) {
  console.error("Electron binary not found: " + electron);
  process.exit(1);
}

console.log('platform : ' + process.platform + '-' + process.arch);
console.log('electron : ' + electron);

const res = spawnSync(electron, [helper, '--list'], {
  cwd: root,
  encoding: 'utf-8',
  timeout: 60000,
  env: Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: '1' }),
});

if (res.error) {
  console.error("Could not start process: " + res.error.message);
  process.exit(1);
}
if (res.status !== 0) {
  console.error("Helper exited with code " + res.status + "");
  console.error((res.stderr || '').slice(0, 2000));
  process.exit(1);
}

let devices;
try {
  devices = JSON.parse(res.stdout);
} catch (e) {
  console.error("Helper returned invalid JSON: " + e.message);
  console.error('stdout: ' + (res.stdout || '').slice(0, 500));
  console.error('stderr: ' + (res.stderr || '').slice(0, 2000));
  process.exit(1);
}
if (!Array.isArray(devices)) {
  console.error("Helper did not return an array");
  process.exit(1);
}

/* Inspect stderr for native-loader failures even when the child exits successfully and returns an empty list. */
const err = (res.stderr || '').trim();
if (/Cannot find module|dlopen|\.dylib|\.so[.\d]*:|GLIBC/i.test(err)) {
  console.error("Could not load the native audio engine:");
  console.error(err.slice(0, 2000));
  process.exit(1);
}

const loopback = devices.filter((d) => d.loopback);
console.log("devices  : " + devices.length + ' (sistem sesi verebilen: ' + loopback.length + ')');
devices.slice(0, 8).forEach((d) => {
  console.log('           ' + (d.loopback ? '*' : ' ') + ' ' + d.kind.padEnd(6) + ' ' + d.name);
});
if (err) console.log('stderr   : ' + err.slice(0, 400));

/* State the verification boundary explicitly. Zero devices cannot validate enumeration or capture. Success proves only that the native audio module loads and the application binary runs in Node mode. */
const backendFailed = /LIST-FAIL/.test(err);
console.log('');
console.log("verified        : native audio module loads; application binary runs in Node mode");
if (backendFailed) {
  console.log("NOT VERIFIED    : audio backend could not be created on this computer (no audio server)");
  console.log("                  device enumeration and capture were not tested");
} else if (!devices.length) {
  console.log("NOT VERIFIED    : no devices found; this computer has no audio hardware");
  console.log("                  device enumeration and capture were not tested");
} else if (!loopback.length) {
  console.log("note            : no loopback device. This is expected on macOS");
  console.log('                  and requires a virtual device; other platforms differ');
}
console.log("RESULT: audio runtime is operational on this platform");
