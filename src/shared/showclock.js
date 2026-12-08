/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Show time — makes the playhead position the same in ALL windows.
 *
 * PROBLEM: timeline lives in transport in panel, but not in visualizer
 * Windows separate processes. If the panel sent the time via IPC in each frame, both
 * Traffic would be heavy and windows would slide from each other between messages.
 *
 * SOLUTION: the panel only sends an anchor WHEN THE STATUS CHANGES
 * ({ playing, time, epoch, rate, loop }). Every window is the time from that anchor
 * Calculates WITH CLOSED FORMULA. When two windows see the same `Date.now()` value
 finds the same result for *; slippage is impossible, no periodic messages required.
 *
 * ATTENTION — this is a wall clock and is for LIVE track ONLY.
 * Offline export DOES NOT use this: there is `Transport.advance(1/fps)`
 * proceeds from the frame index, because when the same display is rendered twice the same
 * must produce frames. This would not be possible with a wall clock.
 * (see tests/timeline.test.js — "move the given dt, not the wall clock)
 * uses" and "offline processing is the same in both runs" tests.) */
(function () {
  function num(v, fallback) {
    v = Number(v);
    return isFinite(v) ? v : fallback;
  }

  /* The anchor of a stalled show. */
  function idle() {
    return { playing: false, time: 0, epoch: 0, rate: 1, loop: null };
  }

  /* Generate anchor from carry in panel. `nowMs` caller clock reading —
     It is outsourced for testability. */
  function anchorFrom(transport, nowMs, loop) {
    return {
      playing: !!(transport && transport.playing),
      time: Math.max(0, num(transport && transport.time, 0)),
      epoch: num(nowMs, 0),
      rate: num(transport && transport.rate, 1) || 1,
      loop:
        loop && loop.enabled && loop.end > loop.start
          ? { enabled: true, start: num(loop.start, 0), end: num(loop.end, 0) }
          : null,
    };
  }

  /* Loop wrap. SAME modulo logic as `advance()`: loop in a single step
     Even if it is advanced further than its height, it falls to the right place and does not get stuck at the beginning of the loop.
     If there were two different wraps in two places, the panel and the window would separate. */
  function wrap(t, loop) {
    if (!loop || !loop.enabled) return Math.max(0, t);
    const span = loop.end - loop.start;
    if (!(span > 0)) return Math.max(0, t);
    if (t >= loop.end) return loop.start + ((t - loop.start) % span);
    if (t < loop.start) return loop.end - ((loop.start - t) % span);
    return t;
  }

  /* Current time from anchor. If it stops, it's time for the anchor; If it's playing, it's from the anchor
     forward as the actual time since. */
  function resolve(anchor, nowMs) {
    if (!anchor) return 0;
    if (!anchor.playing) return Math.max(0, num(anchor.time, 0));
    const elapsed = Math.max(0, (num(nowMs, 0) - num(anchor.epoch, 0)) / 1000);
    return wrap(num(anchor.time, 0) + elapsed * (num(anchor.rate, 1) || 1), anchor.loop);
  }

  const api = { idle, anchorFrom, resolve, wrap };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.SVShowClock = api;
})();
