/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
// Phase: native SMTC metadata and playback anchors only. No shell or script backend.
const path = require('path');
const { spawn } = require('child_process');
const launchPolicy = require('./runtime-launch-policy');

/* Finds the native C# binary (smtc-helper.exe) for Windows SMTC.
   Direct WinRT like MediaProvider.cs in Windows-to-Android-Bridge
   subscribes to events; It runs on zero polling (0% CPU) and 3 MB RAM. */
function getNativeHelperPath() {
  if (process.platform !== 'win32') return null;
  return launchPolicy.installedHelper('smtc-helper.exe', process.resourcesPath, __dirname);
}

// If the first line does not arrive within this time, the environment is considered not supported.
const FIRST_LINE_TIMEOUT_MS = 12000;
const BACKOFF_MS = [2000, 4000, 8000, 15000, 30000];
// After so many unsuccessful attempts, he gives up (if there is no WinRT, it won't return)
const MAX_FAILURES = 5;

const EMPTY = {
  has: false, playing: false, title: '', artist: '', album: '', artwork: '', app: '',
  subtitle: '',
  position: 0, duration: 0, updated: 0, received: 0,
};

/* Is there a difference between the two situations worth REPORTING?
   The position does not change with each poll; When it changes, the `updated` stamp is also added.
   It's changing. Watching it captures both leaps and pauses. */
function differs(a, b) {
  if (!a || !b) return true;
  return a.has !== b.has
    || a.playing !== b.playing
    || a.title !== b.title
    || a.artist !== b.artist
    || a.album !== b.album
    || a.artwork !== b.artwork
    || a.subtitle !== b.subtitle
    || a.app !== b.app
    || a.updated !== b.updated
    || Math.abs(a.duration - b.duration) > 0.5;
}

class MediaSession {
  constructor() {
    this.onState = null;
    this.proc = null;
    this.want = false;
    this.backend = 'none';
    this.state = Object.assign({}, EMPTY);
    this.supported = process.platform === 'win32';
    this.failures = 0;
    this.timer = null;
    this.firstLineTimer = null;
    this.buf = '';
    this.lastError = '';
  }

  /* Recall to be called as the situation changes. */
  subscribe(cb) { this.onState = cb; }

  current() { return this.state; }

  status() {
    return {
      supported: this.supported,
      running: !!this.proc,
      backend: this.backend,
      error: this.lastError,
      platform: process.platform,
    };
  }

  start() {
    if (!this.supported || this.failures >= MAX_FAILURES) return false;
    this.want = true;
    if (this.proc || this.timer) return true;
    return this._spawn();
  }

  stop() {
    this.want = false;
    this.failures = 0;
    this._clearTimers();
    this._kill();
    if (this.state.has) {
      this.state = Object.assign({}, EMPTY);
      this._emit();
    }
  }

  _clearTimers() {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (this.firstLineTimer) { clearTimeout(this.firstLineTimer); this.firstLineTimer = null; }
  }

  _kill() {
    const p = this.proc;
    this.proc = null;
    this.backend = 'none';
    if (!p) return;
    try { if (p.stdin && !p.stdin.destroyed) p.stdin.end(); } catch (_) { /* already closed */ }
    try { p.stdout.removeAllListeners(); } catch (_) { /* already closed */ }
    try { p.kill(); } catch (_) { /* already dead */ }
  }

  _emit() {
    if (this.onState) {
      try { this.onState(this.state); } catch (_) { /* Don't let listener error stop us */ }
    }
  }

  _spawn() {
    this._clearTimers();
    this.buf = '';
    const nativePath = getNativeHelperPath();
    if (!nativePath) {
      this.lastError = 'Комплектный SMTC helper отсутствует. Функция временно недоступна.';
      this.failures = MAX_FAILURES;
      this.want = false;
      this.state = Object.assign({}, EMPTY);
      this._emit();
      return false;
    }
    try {
      const proc = spawn(nativePath, [], {
        windowsHide: true, shell: false, cwd: path.dirname(nativePath),
        env: launchPolicy.cleanEnvironment(process.env), stdio: ['pipe', 'pipe', 'pipe'],
      });
      this.proc = proc;
      this.backend = 'native';
      this._wireProc(proc);
      return true;
    } catch (error) {
      this.lastError = error.message;
      this._fail();
      return false;
    }
  }


  _wireProc(proc) {
    this.firstLineTimer = setTimeout(() => {
      if (this.proc !== proc) return;
      this.lastError = 'SMTC helper не отвечает.';
      this._kill();
      this._fail();
    }, FIRST_LINE_TIMEOUT_MS);
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => { if (this.proc === proc) this._onData(chunk); });
    proc.stderr.on('data', (data) => { if (this.proc === proc) this.lastError = String(data).trim().slice(0, 300); });
    proc.on('error', (error) => {
      if (this.proc !== proc) return;
      this.lastError = error.message;
      this._kill();
      this._fail();
    });
    proc.on('exit', () => {
      if (this.proc !== proc) return;
      this.proc = null;
      this.backend = 'none';
      this._fail();
    });
  }

  _onData(chunk) {
    this.buf += chunk;
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (line) this._onLine(line);
    }
    // If a line is abnormally long, empty the buffer (so it doesn't get bloated on corrupted output)
    if (this.buf.length > 2097152) this.buf = '';
  }

  _onLine(line) {
    let o;
    try { o = JSON.parse(line); } catch (_) { return; }

    if (this.firstLineTimer) { clearTimeout(this.firstLineTimer); this.firstLineTimer = null; }

    if (!o || o.ok !== true) {
      if (o && o.err) this.lastError = String(o.err).slice(0, 300);
      // `fatal`: environment does not support, no point in trying again
      if (o && o.fatal) { this.supported = false; this.want = false; this._kill(); }
      return;
    }

    // If we come here, the script is running; previous failures are invalid
    this.failures = 0;
    this.lastError = '';

    const now = Date.now();
    const next = o.has
      ? {
        has: true,
        playing: o.status === 'Playing',
        title: String(o.title || ''),
        artist: String(o.artist || ''),
        album: String(o.album || ''),
        artwork: String(o.artwork || ''),
        subtitle: String(o.subtitle || '').slice(0, 262144),
        app: String(o.app || ''),
        position: Number(o.position) || 0,
        duration: Number(o.duration) || 0,
        updated: Number(o.updated) || 0,
        received: now,
      }
      : Object.assign({}, EMPTY, { received: now });

    if (!differs(next, this.state)) return;
    this.state = next;
    this._emit();
  }

  // Phase: bounded native-only retries; no background script fallback.
  _fail() {
    if (!this.want) return;
    this._clearTimers();
    this.failures++;
    if (this.failures >= MAX_FAILURES) {
      this.want = false;
      if (!this.lastError) this.lastError = 'SMTC helper недоступен. Отключите и включите функцию для повтора.';
      if (this.state.has) this.state = Object.assign({}, EMPTY);
      this._emit();
      return;
    }
    const wait = BACKOFF_MS[Math.min(this.failures - 1, BACKOFF_MS.length - 1)];
    this.timer = setTimeout(() => { this.timer = null; if (this.want) this._spawn(); }, wait);
  }
}

module.exports = { MediaSession, EMPTY, differs, getNativeHelperPath };
