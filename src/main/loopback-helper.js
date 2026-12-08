/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* It runs in a separate process; the application's own binary in node mode
   initializes (ELECTRON_RUN_AS_NODE). Thus, Node is also available on all three platforms.
   does not need to be installed. The reason for the separate process is isolation: native audio back
   Don't let one crash in your call take down the entire application.

   Captures the device emitting system audio, calculates FFT analysis and frames binary
   writes to stdout. Which device that device is depends on the platform.
   (see src/shared/audio-devices.js). NEVER microphone in default selection
   not caught; The microphone is only used if the user selects it by name.

   Usage:
     node loopback-helper.js --list -> writes JSON device list (text), exit
     node loopback-helper.js --capture <json> -> binary analysis streams frames
   <json> = {"device":"default" | "<device name>"} */

const { RtAudio, RtAudioApi, RtAudioFormat } = require('audify');

/* The layout of the frame and the resource buffers are SHARED with the main process (see fig.
   audio-frame.js): if one changed and the other did not, the frames would shift. */
const frameFormat = require('./audio-frame.js');
const { FFT_SIZE, BINS, OFFSET } = frameFormat;
const FRAME = 512; // example per callback
const MIN_DB = -90;
const MAX_DB = -18;

// Audio backend by operating system (Windows: WASAPI, macOS: CoreAudio, Linux: Pulse/ALSA)
function makeRt() {
  const plat = process.platform;
  try {
    if (plat === 'win32') return new RtAudio(RtAudioApi.WINDOWS_WASAPI);
    if (plat === 'darwin') return new RtAudio(RtAudioApi.MACOSX_CORE);
    if (plat === 'linux') {
      try {
        return new RtAudio(RtAudioApi.LINUX_PULSE);
      } catch {
        return new RtAudio(RtAudioApi.LINUX_ALSA);
      }
    }
  } catch {}
  return new RtAudio();
}

/* Which device outputs the system audio depends on the platform; rule is pure
   It is kept in the module so that platforms that we cannot run can be tested. */
const devices = require('../shared/audio-devices.js');

// Both output (speaker -> loopback) and input (microphone -> recording) devices
function listAll(rt) {
  return devices.markLoopback(
    rt.getDevices().map((d) => {
      const isOut = d.outputChannels > 0;
      return {
        id: d.id,
        name: d.name,
        kind: isOut ? 'output' : 'input',
        channels: isOut ? d.outputChannels : d.inputChannels,
        isDefault: isOut ? !!d.isDefaultOutput : !!d.isDefaultInput,
        sampleRate: d.preferredSampleRate || 48000,
      };
    })
  );
}

// ---- Komut: liste ----
if (process.argv.includes('--list')) {
  try {
    const rt = makeRt();
    process.stdout.write(JSON.stringify(listAll(rt)));
  } catch (e) {
    process.stderr.write('LIST-FAIL ' + e.message);
    process.stdout.write('[]');
  }
  process.exit(0);
}

// ---- Komut: yakalama ----
const capIdx = process.argv.indexOf('--capture');
let opts = {};
if (capIdx >= 0 && process.argv[capIdx + 1]) {
  try {
    opts = JSON.parse(process.argv[capIdx + 1]);
  } catch {}
}

// Multiple sources are supported. Backwards compatibility: single "device" is also accepted.
let requested = Array.isArray(opts.devices)
  ? opts.devices
  : opts.device
  ? [opts.device]
  : ['default'];
if (requested.length === 0) requested = ['default'];

/* The source list contains both the device name (text) and the application target (object).
   can carry it. They're both writing to the same mix, so here's just
   They are being separated. (see src/shared/app-audio.js) */
const appAudio = require('../shared/app-audio.js');
const appCapture = require('./app-capture.js');
const split = appAudio.splitSources(requested);
let wanted = split.devices;
const wantedApps = split.apps;
/* If only the application is selected, no devices should open. otherwise
   default output also comes into the mix and the user "only that app"
   Even though he says it, he hears the entire system. */
if (wanted.length === 0 && wantedApps.length === 0) wanted = ['default'];

const rtList = makeRt();
const all = listAll(rtList);

function resolveDevice(name) {
  if (name === 'default') return devices.pickDefault(all);
  return all.find((d) => d.name === name);
}

const resolved = [];
const seen = new Set();
for (const name of wanted) {
  const d = resolveDevice(name);
  if (d && !seen.has(d.id)) {
    seen.add(d.id);
    resolved.push(d);
  }
}
if (resolved.length === 0 && wantedApps.length === 0) {
  process.stderr.write('NO-DEVICE');
  process.exit(2);
}

/* If a default is requested but there is no device that outputs system audio on this platform,
   Instead of continuing to work, say WHY. On macOS this is normal:
   CoreAudio does not provide loopback, the user must set up a virtual device.
   Listening to the microphone silently allows the user to listen to the wrong source for hours.
   It would mean listening. */
if (wanted.length === 1 && wanted[0] === 'default') {
  const advice = devices.loopbackAdvice(all);
  if (advice) process.stderr.write('NO-LOOPBACK ' + advice.code + ' ' + advice.message + '\n');
}

// FFT preparation
/* Mix: mono and two channels. Spectrum calculated from mono mixture — old
   like; The two channels are simply added to the end of the frame as time bytes. */
const mixed = new frameFormat.SourceRings();
const hann = new Float32Array(FFT_SIZE);
for (let i = 0; i < FFT_SIZE; i++) hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1)));
const re = new Float32Array(FFT_SIZE);
const im = new Float32Array(FFT_SIZE);

// Output frame: mark, sample rate, spectrum, mono, left, right (audio-frame.js)
const outBuf = Buffer.allocUnsafe(frameFormat.FRAME_BYTES);
outBuf[0] = frameFormat.MARKER0;
outBuf[1] = frameFormat.MARKER1;

function fft() {
  const n = FFT_SIZE;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i]; re[i] = re[j]; re[j] = tr;
      const ti = im[i]; im[i] = im[j]; im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    const half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < half; k++) {
        const a = i + k, b = a + half;
        const vr = re[b] * cr - im[b] * ci;
        const vi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - vr; im[b] = im[a] - vi;
        re[a] += vr; im[a] += vi;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

function emit() {
  // windowing + FFT input
  const ring = mixed.mono;
  for (let i = 0; i < FFT_SIZE; i++) {
    re[i] = ring[i] * hann[i];
    im[i] = 0;
  }
  fft();

  // frequency bytes (0..255), dB scaled
  const range = MAX_DB - MIN_DB;
  for (let i = 0; i < BINS; i++) {
    const mag = Math.sqrt(re[i] * re[i] + im[i] * im[i]) / (FFT_SIZE / 4);
    let db = 20 * Math.log10(mag + 1e-9);
    let v = (db - MIN_DB) / range;
    v = v < 0 ? 0 : v > 1 ? 1 : v;
    outBuf[OFFSET.freq + i] = (v * 255) | 0;
  }
  // time bytes (128 centers): mono, then two channels
  frameFormat.writeTime(outBuf, OFFSET.time, mixed.mono);
  frameFormat.writeTime(outBuf, OFFSET.left, mixed.left);
  frameFormat.writeTime(outBuf, OFFSET.right, mixed.right);
  const ok = process.stdout.write(outBuf);
  return ok;
}

let backpressure = false;
process.stdout.on('drain', () => (backpressure = false));
process.stdout.on('error', () => process.exit(0));

const instances = [];
const sources = []; // separate buffers for each source: mono + two channels
const started = [];
let startedSr = 48000;

function makeCallback(src, nCh) {
  return (pcm) => {
    const f = new Float32Array(pcm.buffer, pcm.byteOffset, pcm.byteLength / 4);
    src.pushFloat32(f, nCh);
  };
}

// Open separate stream for each selected device (output -> loopback, input -> microphone recording)
for (const d of resolved) {
  try {
    const inst = makeRt();
    const nCh = Math.min(2, d.channels) || 2;
    const src = new frameFormat.SourceRings();
    inst.openStream(
      null,
      { deviceId: d.id, nChannels: nCh, firstChannel: 0 },
      RtAudioFormat.RTAUDIO_FLOAT32,
      d.sampleRate,
      FRAME,
      'cap' + d.id,
      makeCallback(src, nCh),
      null
    );
    inst.start();
    instances.push(inst);
    sources.push(src);
    started.push(d.name);
    startedSr = d.sampleRate || startedSr;
  } catch (e) {
    process.stderr.write('DEV-FAIL ' + d.name + ' ' + e.message + '\n');
  }
}

/* ---------------------------------------------- per-application capture

   Writes to the same mix as device streams: each application writes its own buffers
   and the timer below mixes it all together. Thus
   "Spotify only" and "Spotify + microphone" work the same way.

   PCM comes from a separate process (see native/app-audio-helper): WASAPI's
   Process loopback cannot be called via COM and from Node. */
const appProcs = [];
/* Buffers are RESERVED for each application resource, even if the process is connected later
   so that its place in the mixture remains constant. */
const appSources = wantedApps.map(() => {
  const s = new frameFormat.SourceRings();
  sources.push(s);
  return s;
});

/* Connects the selected application to the capture. If it cannot connect (the application is not yet open)
   not) remains silent and the following timer tries again.

   Retry required: user says "Listen to Spotify" and then listens to Spotify
   It opens. On a one-time try the capture dies and when the app is opened
   It would not come naturally; The user couldn't see why either. */
function attachApp(app, index) {
  if (appProcs[index]) return true;
  let target;
  try {
    target = appCapture.resolve(app);
  } catch (e) {
    process.stderr.write('APP-FAIL ' + app.match + ' ' + e.message + '\n');
    return false;
  }
  if (!target) return false;

  const child = appCapture.spawn(target.pid, app.mode);
  if (!child) return false;
  appProcs[index] = child;
  const src = appSources[index];

  /* stdout is streaming raw float32 stereo. Pieces have to fall on the square limit
     is not, so the remaining bytes are moved to the next chunk; if we didn't carry
     the channels would shift and the sound would be distorted. */
  let carry = Buffer.alloc(0);
  child.stdout.on('data', (chunk) => {
    const buf = carry.length ? Buffer.concat([carry, chunk]) : chunk;
    const frames = Math.floor(buf.length / 8); // 2 kanal x float32
    if (frames > 0) {
      const usable = frames * 8;
      src.pushStereoLE(buf, frames);
      carry = Buffer.from(buf.subarray(usable));
    } else {
      carry = Buffer.from(buf);
    }
    if (carry.length > 65536) carry = Buffer.alloc(0); // Do not swell in disturbed flow
  });
  child.stderr.on('data', (d) => {
    const t = String(d).trim();
    if (t) process.stderr.write(t + '\n');
  });
  child.on('error', (e) => process.stderr.write('APP-SPAWN-FAIL ' + e.message + '\n'));
  /* If the target application closes, the helper also ends. Reset buffer and reset
     We leave it to the test; It connects when the user reopens the application. */
  child.on('exit', () => {
    if (appProcs[index] === child) {
      appProcs[index] = null;
      src.reset();
      process.stderr.write('APP-DETACHED ' + app.match + '\n');
    }
  });

  process.stderr.write('APP-ATTACHED ' + app.match + ' pid=' + target.pid
    + ' (' + target.matched + ')\n');
  return true;
}

wantedApps.forEach((app, i) => {
  appProcs[i] = null;
  if (!attachApp(app, i)) {
    process.stderr.write('APP-NOT-RUNNING ' + app.match + '\n');
  }
  started.push(app.label || app.match);
});

/* Low frequency retries for applications that failed to connect. Process list
   It's not cheap to get, so it only works when it's missing and infrequently. */
const retryTimer = wantedApps.length ? setInterval(() => {
  for (let i = 0; i < wantedApps.length; i++) {
    if (!appProcs[i]) attachApp(wantedApps[i], i);
  }
}, 3000) : null;
if (retryTimer && retryTimer.unref) retryTimer.unref();

/* Auxiliary processes must die with us; or visualizer
   They continue to capture audio in the background after they are turned off. */
function killApps() {
  if (retryTimer) clearInterval(retryTimer);
  for (const c of appProcs) {
    if (!c) continue;
    try { c.kill(); } catch { /* already dead */ }
  }
}
process.on('exit', killApps);
process.on('SIGTERM', () => { killApps(); process.exit(0); });

/* If the application is selected, we do not exit even if it is not connected yet: reboot
   The trial timer will connect when the application is opened. */
if (instances.length === 0 && wantedApps.length === 0) {
  process.stderr.write('START-FAIL no source could be opened');
  process.exit(3);
}

outBuf.writeUInt32LE(startedSr, OFFSET.sampleRate);
process.stderr.write('CAPTURE-START ' + started.join(' + ') + '\n');

// Mix sources + stream (~70 Hz)
/* Normalization should be based on number of sources MIXED, device opened
   not by number. These diverged when it came to application capture: only
   When an application is selected, the number of devices becomes zero and 1/sqrt(0) = Infinity
   was reducing the mix to NaN — the frames continue to flow but they are all zeros
   was coming out, so it's a silent visualizer and no visible errors. */
const norm = 1 / Math.sqrt(Math.max(1, sources.length));
const timer = setInterval(() => {
  if (backpressure) return;
  frameFormat.mixSources(mixed, sources, norm);
  const ok = emit();
  if (!ok) backpressure = true;
}, 14);

// Exit when parent dies/STDIN closes
process.stdin.on('end', cleanup);
process.stdin.on('close', cleanup);
process.stdin.resume();
function cleanup() {
  clearInterval(timer);
  for (const inst of instances) {
    try { inst.stop(); inst.closeStream(); } catch {}
  }
  process.exit(0);
}
