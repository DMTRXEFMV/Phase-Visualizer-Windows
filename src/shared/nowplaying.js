/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Playing track — brings the operating system's media session to the screen.
 *
 * PROBLEM: Windows' media session (SMTC) CONSTANTLY does not count location. We measured:
 * `position` remained constant at 91.209 five times in six consecutive polls, then
 * suddenly jumped to 100,874. So the source updates the location only occasionally
 * and puts the TIMESTAMP of that update next to it. Incoming number as it is
 If we typed *, the time would freeze on the screen and then jump forward ten seconds.
 *
 * SOLUTION: each incoming sample is an ANCHOR ({ position, updated }). current location
 * calculated from the anchor with the closed formula: position + (now - updated). real
 * verified against data — 91.2096 + 9.665 s = 100.875, next time source
 * matches the 100,874 reported in the example. This is show time
 * (see src/shared/showclock.js) same pattern; here as well as there
 * There is no need for periodic messages and there is no scrolling between windows.
 *
 * This file has been kept PURE: it knows neither IPC nor drawing, only arithmetic and text.
 * Thus, it can be tested by injecting the clock in Node
 * (see tests/nowplaying.test.js). */
(function () {
  function num(v, fallback) {
    v = Number(v);
    return isFinite(v) ? v : fallback;
  }
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

  // Idle state used when no session
  const EMPTY = {
    has: false, playing: false, title: '', artist: '', album: '', app: '',
    position: 0, duration: 0, updated: 0, received: 0,
  };

  /* Part ID.
     Just looking at the title is not enough: the title track in live broadcasts
     changes without changing, some applications also create a square between two pieces.
     It vacates areas along the Title + artist + duration trio these two
     It also eliminates the situation. */
  function trackKey(st) {
    if (!st || !st.has) return '';
    const t = (st.title || '').trim();
    const a = (st.artist || '').trim();
    if (!t && !a) return '';
    // Time is rounded to seconds; source can play in decimal
    return t + '\u0000' + a + '\u0000' + Math.round(num(st.duration, 0));
  }

  const isSameTrack = (a, b) => trackKey(a) === trackKey(b) && trackKey(a) !== '';

  /* The anchor's imprint is not always reliable: some sources are zero, some are
     It gives a time in the future. In such a case, for example, the moment it reaches us
     The anchor is accepted — it is off by at most one polling interval. */
  function anchorMs(st, nowMs) {
    const up = num(st.updated, 0);
    const rec = num(st.received, 0) || nowMs;
    if (!(up > 0)) return rec;
    if (up > nowMs + 5000) return rec;        // stamp from the future
    if (nowMs - up > 3600000) return rec;     // Timestamp is more than one hour old.
    return up;
  }

  /* Current position (seconds). If it is standing, the position of the anchor; If it's ringing, it's from the anchor
     forward as the actual time since. */
  function positionAt(st, nowMs) {
    if (!st || !st.has) return 0;
    const base = Math.max(0, num(st.position, 0));
    if (!st.playing) return base;
    const dt = (num(nowMs, 0) - anchorMs(st, num(nowMs, 0))) / 1000;
    const p = base + Math.max(0, dt);
    const dur = num(st.duration, 0);
    // If the duration is known, do not exceed the end; if unknown (live broadcast) count as free
    return dur > 0 ? Math.min(p, dur) : p;
  }

  /* Derived exact state for drawing. */
  function resolve(st, nowMs) {
    const s = st || EMPTY;
    const dur = Math.max(0, num(s.duration, 0));
    const pos = positionAt(s, nowMs);
    return {
      has: !!s.has,
      playing: !!s.playing,
      title: s.title || '',
      artist: s.artist || '',
      album: s.album || '',
      app: s.app || '',
      position: pos,
      duration: dur,
      remaining: dur > 0 ? Math.max(0, dur - pos) : 0,
      progress: dur > 0 ? clamp(pos / dur, 0, 1) : 0,
      live: s.has && dur <= 0, // source of unknown duration (live broadcast)
    };
  }

  /* "3:24", over an hour later, "1:02:05". Mark negative values ​​at the beginning. */
  function fmtTime(sec) {
    let v = num(sec, 0);
    const neg = v < 0;
    if (neg) v = -v;
    v = Math.floor(v);
    const h = Math.floor(v / 3600);
    const m = Math.floor((v % 3600) / 60);
    const s = v % 60;
    const two = (n) => (n < 10 ? '0' + n : String(n));
    const body = h > 0 ? h + ':' + two(m) + ':' + two(s) : m + ':' + two(s);
    return (neg ? '-' : '') + body;
  }

  /* Speed levels. User selects "fast/slow"; This is where the durations come from.
     So that you don't have to enter separate numbers. */
  const SPEEDS = {
    fast:   { anim: 0.28, hold: 2.5 },
    normal: { anim: 0.50, hold: 4.0 },
    slow:   { anim: 0.90, hold: 7.0 },
  };
  const speedOf = (name) => SPEEDS[name] || SPEEDS.normal;

  /* Appearance patterns. There is only one plotter; pattern default only
     It changes the VALUES, it does not open a separate code path. User wants
     It can still crush individual settings. */
  const STYLES = {
    // Thin, no contours, soft shadows, wide letter spacing
    modern: {
      weight: 600, outline: 0, shadow: 0.55, uppercase: false,
      letterSpacing: 0.04, barHeight: 0.005, barRadius: true,
      barSegments: 0, barBackOpacity: 0.22, dimOpacity: 0.72,
    },
    // Winamp/MilkDrop era: thick, hard black contour, split bar
    og: {
      weight: 800, outline: 0.35, shadow: 0.25, uppercase: true,
      letterSpacing: 0.02, barHeight: 0.011, barRadius: false,
      barSegments: 40, barBackOpacity: 0.35, dimOpacity: 0.85,
    },
  };
  const styleOf = (name) => STYLES[name] || STYLES.modern;

  /* Visibility envelope.
     'always' — always visible.
     'onChange' — appears when the track changes, pauses for a moment, then fades out.
     This is what the user wanted: instead of fixed text only next
     Information that appears animated when the song starts. */
  function envelope(ageSec, opts) {
    const o = opts || {};
    if (o.mode !== 'onChange') return { alpha: 1, phase: 'in', k: 1 };
    const sp = speedOf(o.speed);
    const anim = Math.max(0.05, o.animDuration == null ? sp.anim : num(o.animDuration, sp.anim));
    const hold = Math.max(0, o.holdSeconds == null ? sp.hold : num(o.holdSeconds, sp.hold));
    const age = Math.max(0, num(ageSec, 0));
    if (age < anim) return { alpha: age / anim, phase: 'in', k: age / anim };
    if (age < anim + hold) return { alpha: 1, phase: 'hold', k: 1 };
    const out = age - anim - hold;
    if (out < anim) return { alpha: 1 - out / anim, phase: 'out', k: 1 };
    return { alpha: 0, phase: 'done', k: 1 };
  }

  /* Pieces of text to draw. Flags here will determine which area will appear
     decides — the user chooses only the song title or only the minute.
     Each area is opened and closed one by one so that it can be displayed. */
  function compose(state, cfg) {
    const c = cfg || {};
    const show = c.show || {};
    const on = (k, def) => (show[k] === undefined ? !!def : !!show[k]);
    const st = state || resolve(EMPTY, 0);
    const up = (s) => (c.uppercase ? String(s).toLocaleUpperCase('tr') : String(s));

    const title = on('title', true) && st.title ? up(st.title) : '';
    const artist = on('artist', true) && st.artist ? up(st.artist) : '';
    const album = on('album', false) && st.album ? up(st.album) : '';
    const app = on('appName', false) && st.app ? up(prettyApp(st.app)) : '';

    const parts = [];
    if (on('elapsed', true)) parts.push(fmtTime(st.position));
    if (on('remaining', false)) parts.push('-' + fmtTime(st.remaining));
    if (on('total', true) && !st.live) parts.push(fmtTime(st.duration));
    const sep = c.timeSeparator === undefined ? ' / ' : String(c.timeSeparator);

    return {
      title, artist, album, app,
      time: parts.join(sep),
      elapsed: fmtTime(st.position),
      remaining: '-' + fmtTime(st.remaining),
      total: fmtTime(st.duration),
      progress: st.progress,
      showBar: on('bar', true) && !st.live,
      hasText: !!(title || artist || album || app),
      hasTime: parts.length > 0,
    };
  }

  /* The ID of the source app comes raw:
     "music.youtube.com-5929F88E_vezhnr0wkvrcy!App". to show on the screen
     We extract the part that is worth it. */
  function prettyApp(id) {
    let s = String(id || '');
    s = s.split('!')[0];          // "!App" ekini at
    s = s.replace(/_[a-z0-9]+$/i, ''); // publisher mix
    s = s.replace(/-[0-9A-F]{8}$/i, '');
    s = s.replace(/\.exe$/i, '');
    return s;
  }

  /* Monitors incoming samples and notifies parts replacement.
     Empty frame protection: if the source momentarily empties areas between two parts
     or if he briefly loses the session, he does not immediately say "track is over"
     We keep the last known until `graceMs`. Otherwise, every pass will cause a fake
     animation would be triggered. */
  class Tracker {
    constructor(opts) {
      const o = opts || {};
      this.graceMs = num(o.graceMs, 1500);
      this.state = EMPTY;
      this.key = '';
      this.changedAt = 0;
      this.blankSince = 0;
    }

    /* Processes the new instance. Returns: { state, changed } */
    update(sample, nowMs) {
      const now = num(nowMs, 0);
      const st = sample || EMPTY;
      const key = trackKey(st);

      if (!key) {
        // Empty sample: delete immediately, wait for tolerance period first
        if (!this.key) return { state: this.state, changed: false };
        if (!this.blankSince) this.blankSince = now;
        if (now - this.blankSince < this.graceMs) {
          return { state: this.state, changed: false };
        }
        this.state = EMPTY;
        this.key = '';
        this.blankSince = 0;
        return { state: this.state, changed: false };
      }

      this.blankSince = 0;
      const changed = key !== this.key;
      if (changed) {
        this.key = key;
        this.changedAt = now;
      }
      this.state = st;
      return { state: st, changed };
    }

    /* Seconds since last part replacement. */
    ageAt(nowMs) {
      if (!this.key) return Infinity;
      return Math.max(0, (num(nowMs, 0) - this.changedAt) / 1000);
    }
  }

  const api = {
    EMPTY, clamp, num,
    trackKey, isSameTrack, anchorMs,
    positionAt, resolve,
    fmtTime, prettyApp,
    SPEEDS, speedOf, STYLES, styleOf,
    envelope, compose, Tracker,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') {
    window.SVNowPlaying = api;
    /* The last instance from the main process stops here. Layers each frame from here
       reads; It is kept global so that only one place can listen to IPC. */
    window.SVNowLive = window.SVNowLive || { state: null };
    window.PhaseNowPreview = new Map();
    if (window.api && window.api.onNowPlayingPreview) {
      window.api.onNowPlayingPreview(pulse => {
        window.PhaseNowPreview.set(pulse.layerId || '', pulse.serial);
      });
    }
  }
})();
