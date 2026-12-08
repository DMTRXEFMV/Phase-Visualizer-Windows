/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Runs in the main process and launches loopback-helper.js as a child. Phase uses only its bundled Electron runtime with ELECTRON_RUN_AS_NODE=1; audify uses N-API. No external Node installation is used. listDevices() returns output/input devices; startCapture(devices,onFrame,onStatus) captures one or more devices. */

const { spawn } = require('child_process');
const launchPolicy = require('./runtime-launch-policy');
const path = require('path');
const fs = require('fs');

// Debug log — opened with SV_DEBUG=1 (stderr) or SV_DEBUG_FILE (file).
// The env is read at call time (not when the module is loaded) so that main.js can set it later.
function dbg(...a) {
  if (!process.env.SV_DEBUG && !process.env.SV_DEBUG_FILE) return;
  const line = '[native-audio] ' + a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ');
  console.error(line);
  if (process.env.SV_DEBUG_FILE) {
    try {
      fs.appendFileSync(process.env.SV_DEBUG_FILE, line + '\n');
    } catch {}
  }
}

// In a packaged (asar) application, helper and audify are located under app.asar.unpacked.
// The packaged worker uses the unpacked native module directory.
function unpacked(p) {
  return p.replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
}

const HELPER = unpacked(path.join(__dirname, 'loopback-helper.js'));
// Derive ROOT from HELPER (replace does not match in path ending "app.asar" as above)
const ROOT = path.join(path.dirname(HELPER), '..', '..');
/* Layout of frame COMMON with helper: mark, sample rate, spectrum, mono,
   left and right channel (see audio-frame.js, #566). */
const frameFormat = require('./audio-frame.js');
const FRAME_BYTES = frameFormat.FRAME_BYTES;

// Phase: only the app's own executable. No external Node, PATH or runtime discovery.
function selfRunner() { return launchPolicy.audioRunner(process.execPath, process.env); }
function runnerOrder() { return [selfRunner()]; }

/* Empty device list is platform-blind without this: Windows Sound
   wording on Linux/macOS sends users to the wrong settings. Align the
   actionable half with loopbackAdvice (PulseAudio/PipeWire / macOS /
   Windows). */
function noDevicesMessage(platform) {
  const p = platform || process.platform;
  if (p === 'linux') {
    return 'No active audio devices were detected. PulseAudio or PipeWire normally exposes devices — check that the audio server is running and a monitor source is available.';
  }
  if (p === 'darwin') {
    return 'No active audio devices were detected. Check macOS Sound settings and reconnect the device.';
  }
  return 'No active audio devices were detected. Check Windows Sound settings and reconnect the device.';
}

function accessDeniedMessage(platform) {
  const p = platform || process.platform;
  if (p === 'linux') {
    return 'Access to the audio subsystem was denied. Check PulseAudio/PipeWire permissions and restart the application.';
  }
  if (p === 'darwin') {
    return 'macOS denied access to the audio subsystem. Check Sound and Privacy settings and restart the application.';
  }
  return 'Windows denied access to the audio subsystem. Restart the application and check audio privacy/security settings.';
}

function classifyListError({ code, signal, stderr, spawnError, timedOut, node, helperExists, runner }) {
  if (!helperExists) return { code: 'HELPER_MISSING', message: 'Audio helper files are missing from the installation.' };
  if (timedOut) return { code: 'DEVICE_ENUM_TIMEOUT', message: 'Audio device detection timed out.' };
  if (spawnError && /ENOENT/i.test(spawnError.code || spawnError.message)) {
    /* If our own binary is not found, this is an installation corruption, the user
       It has nothing to do with installing a node. In external backup, there are really no nodes. */
    return { code: 'SELF_RUNNER_MISSING', message: 'Комплектный runtime Phase отсутствует или повреждён.' };
  }
  if (spawnError) return { code: 'PROCESS_START_FAILED', message: `The audio helper could not start: ${spawnError.message}` };
  const where = process.platform + "-" + process.arch;
  if (/Cannot find module ['"].*audify/i.test(stderr)) {
    return { code: 'AUDIFY_MISSING', message: `The native audio engine is missing for this platform (${where}). Reinstall or repair the application.` };
  }
  /* Native binary exists but cannot be loaded: wrong architecture, missing shared
     library (macOS .dylib / Linux .so) or signature/quarantine. platform
     Say it by name, otherwise the user won't know what to report. */
  if (/dlopen|\.dylib|\.so[.\d]*:|image not found|libc|GLIBC|code signature|not permitted/i.test(stderr)) {
    return { code: 'AUDIFY_LOAD_FAILED', message: `The native audio engine could not be loaded on ${where}. Report this with the details below.` };
  }
  if (/was compiled against a different Node\.js version|NODE_MODULE_VERSION|not a valid Win32 application/i.test(stderr)) {
    return { code: 'NATIVE_ABI_MISMATCH', message: 'The native audio module is incompatible with this Node.js version. Reinstall Node.js LTS and the application.' };
  }
  if (/access denied|eperm|eacces/i.test(stderr)) {
    return { code: 'ACCESS_DENIED', message: accessDeniedMessage() };
  }
  if (code !== 0) return { code: 'HELPER_EXITED', message: `The audio helper exited unexpectedly (code ${code ?? 'unknown'}${signal ? `, signal ${signal}` : ''}).` };
  return { code: 'NO_DEVICES', message: noDevicesMessage() };
}

function listDevicesAttempt(timeoutMs = 6000, runner = selfRunner()) {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let settled = false;
    let spawnError = null;
    const node = runner.exe;
    const helperExists = fs.existsSync(HELPER);
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    if (!helperExists) {
      return resolve({ devices: [], ok: false, node, runner: runner.kind, helper: HELPER, error: classifyListError({ helperExists, runner }) });
    }

    let child;
    try {
      child = spawn(node, [HELPER, '--list'], { cwd: ROOT, windowsHide: true, shell: false, env: runner.env });
    } catch (e) {
      spawnError = e;
      return resolve({ devices: [], ok: false, node, helper: HELPER, error: classifyListError({ spawnError, node, helperExists, runner }) });
    }

    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      finish({ devices: [], ok: false, node, helper: HELPER, stderr: err.trim(), error: classifyListError({ timedOut: true, node, helperExists, runner }) });
    }, timeoutMs);

    child.stdout.on('data', (d) => (out += d.toString()));
    child.stderr.on('data', (d) => (err += d.toString()));
    child.on('error', (e) => { spawnError = e; });
    child.on('close', (code, signal) => {
      if (spawnError) {
        return finish({ devices: [], ok: false, node, helper: HELPER, stderr: err.trim(), error: classifyListError({ spawnError, node, helperExists, runner }) });
      }
      let parsed;
      try { parsed = JSON.parse(out); } catch (e) {
        return finish({ devices: [], ok: false, node, helper: HELPER, stderr: err.trim(), error: { code: 'INVALID_HELPER_OUTPUT', message: `The audio helper returned invalid data: ${e.message}` } });
      }
      if (!Array.isArray(parsed) || parsed.length === 0) {
        return finish({ devices: [], ok: false, node, helper: HELPER, stderr: err.trim(), error: classifyListError({ code, signal, stderr: err, node, helperExists, runner }) });
      }
      finish({ devices: parsed, ok: true, node, runner: runner.kind, helper: HELPER, stderr: err.trim(), error: null });
    });
  });
}

/* Try it with our own binary first, if not, try it with the node in the system. employee
   The path is stored so that capturing can be done with the same process. */
async function diagnoseAudio() {
  return listDevicesAttempt(6000, selfRunner());
}

async function listDevices() {
  const result = await diagnoseAudio();
  return result.devices || [];
}

// Backwards compatibility nickname
const listOutputDevices = listDevices;

const STALL_MS = 3000;
const WATCHDOG_TICK_MS = 1000;
let capChild = null;
let acc = Buffer.alloc(0);
let frameCb = null;
let captureGeneration = 0;

function startCapture(devices, onFrame, onStatus) {
  stopCapture();
  const generation = ++captureGeneration;
  frameCb = onFrame;
  acc = Buffer.alloc(0);

  // Backward compatible: single string or array accepted
  const arr = Array.isArray(devices) ? devices : [devices || 'default'];
  const arg = JSON.stringify({ devices: arr });
  let child;
  /* Whatever trainer made the listing successful, let the capture be with him. */
  const runner = selfRunner();
  dbg('startCapture devices=', arr, 'runner=', runner.kind, runner.exe);
  try {
    child = spawn(runner.exe, [HELPER, '--capture', arg], { cwd: ROOT, windowsHide: true, shell: false, env: runner.env });
  } catch (e) {
    if (onStatus) onStatus({ type: 'error', message: 'Could not start the audio helper: ' + e.message });
    return;
  }
  capChild = child;

  /* Watchman: sends ~70 Hz frames in silence after the helper starts.
     If the process is live but cut off (audio path stuck on return from sleep,
     suspended process) before nothing was happening: the screen stops,
     the panel kept saying "Caught" (#695). After the first frame
     If there is no frame during STALL_MS, the helper is killed; generation does not change
     The exit is reported as "exited" and the main process re-establishes.
     If the event loop is blocked or the system went to sleep (tick came late) then
     does not count: the frames in the pipe may not have been read yet. */
  let lastFrameAt = 0;
  let lastTick = Date.now();
  let stalled = false;
  const watchdog = setInterval(() => {
    const now = Date.now();
    const lag = now - lastTick;
    lastTick = now;
    if (stalled) return;
    if (child !== capChild || generation !== captureGeneration) { clearInterval(watchdog); return; }
    if (!lastFrameAt) return;
    if (lag > WATCHDOG_TICK_MS * 1.5) { lastFrameAt = now; return; }
    if (now - lastFrameAt > STALL_MS) {
      // One time: don't try to kill again until the exit comes.
      stalled = true;
      clearInterval(watchdog);
      dbg('capture stalled for', now - lastFrameAt, 'ms; restarting helper');
      try { child.kill(); } catch { /* already closed */ }
    }
  }, WATCHDOG_TICK_MS);
  if (watchdog.unref) watchdog.unref();

  child.stdout.on('data', (chunk) => {
    if (generation !== captureGeneration || child !== capChild || !Buffer.isBuffer(chunk)) return;
    lastFrameAt = Date.now();
    if (!Buffer.isBuffer(acc)) acc = Buffer.alloc(0);
    acc = acc.length ? Buffer.concat([acc, chunk]) : Buffer.from(chunk);
    parseFrames(generation);
  });

  child.stderr.on('data', (d) => {
    const s = d.toString().trim();
    if (!s) return;
    if (s.includes('CAPTURE-START')) {
      const name = s.replace(/^CAPTURE-START\s*/, '').split(' sr=')[0];
      if (onStatus) onStatus({ type: 'started', device: name });
    } else if (s.includes('NO-LOOPBACK')) {
      /* There is no device that outputs system sound on this platform. It's not a mistake
         missing: normal on macOS and requires the user to set up a virtual device
         must. The capture continues but the user must see WHY. */
      const m = /NO-LOOPBACK\s+(\S+)\s*([\s\S]*)/.exec(s);
      if (onStatus) {
        onStatus({
          type: 'no-loopback',
          code: (m && m[1]) || 'NO_LOOPBACK',
          message: (m && m[2].trim()) || s,
        });
      }
    } else if (s.includes('NO-DEVICE')) {
      /* No device selected (USB headset may be removed). assistant
         shuts down, the main process retries at intervals; when the device is plugged in
         Capture starts automatically. */
      if (onStatus) onStatus({ type: 'error', code: 'NO_DEVICE', message: 'The selected audio device was not found. Capture starts by itself when it is plugged in.' });
    } else if (s.includes('START-FAIL') || s.includes('NO-OUTPUT')) {
      if (onStatus) onStatus({ type: 'error', message: s });
    } else {
      console.log('[loopback] ' + s);
    }
  });

  child.on('error', (e) => {
    clearInterval(watchdog);
    if (onStatus) onStatus({ type: 'error', message: 'Could not run the audio helper (' + e.message + ')' });
  });
  child.on('exit', (code, signal) => {
    clearInterval(watchdog);
    if (child !== capChild) return;
    capChild = null;
    /* stopCapture increases the generation; If the generation is still ours, the exit is unexpected:
       The assistant collapsed, the device was removed or was killed in sleep. used to be quiet
       remained and capture was not established again (#695). */
    if (generation === captureGeneration && onStatus) {
      onStatus({ type: 'exited', code: code == null ? null : code, signal: signal || null });
    }
  });
}

function parseFrames(generation) {
  if (generation !== captureGeneration || !Buffer.isBuffer(acc)) return;
  while (acc.length >= FRAME_BYTES) {
    const M0 = frameFormat.MARKER0, M1 = frameFormat.MARKER1;
    if (acc[0] !== M0 || acc[1] !== M1) {
      // yeniden hizala
      let k = 1;
      while (k < acc.length - 1 && !(acc[k] === M0 && acc[k + 1] === M1)) k++;
      acc = acc.subarray(k);
      if (acc.length < FRAME_BYTES) return;
    }
    const frame = frameFormat.parseFrame(acc.subarray(0, FRAME_BYTES));
    acc = acc.subarray(FRAME_BYTES);
    if (frameCb) frameCb(frame);
  }
}

function stopCapture() {
  captureGeneration++;
  const child = capChild;
  capChild = null;
  frameCb = null;
  acc = Buffer.alloc(0);

  if (child) {
    try { child.stdout?.removeAllListeners('data'); } catch {}
    try { child.stderr?.removeAllListeners('data'); } catch {}
    try { child.stdin?.end(); } catch {}
    try { child.kill(); } catch {}
  }
}


module.exports = { listDevices, listOutputDevices, diagnoseAudio, startCapture, stopCapture, selfRunner, runnerOrder, classifyListError, noDevicesMessage, accessDeniedMessage };
