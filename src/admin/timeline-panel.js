/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Timeline panel — move, ruler, clips, automation, and markers.
 *
 * WHY CANVAS: a show can have hundreds of clips and thousands of keyframes.
 * Visualize zooming and dragging to generate DOM node for each
 * would visibly aggravate; Drawing ruler lines in the DOM is a separate process.
 * a torment. The canvas is drawn in a single pass.
 *
 * WHY IN THE PANEL: This panel is the sole owner of the configuration. Playhead here
 * lives, visualizer windows just grab the anchor and calculate it themselves
 * (see shared/showclock.js). Scene changes are also made here — Automatic
 * Uses the same path as VJ and MIDI mappings, so the same setting can be used in two different
 * cannot be written from the ground.
 *
 * EDITOR (#636). First a ~90px canvas with a bunch of forms on top.
 * was the line; The parts list was a separate block from the canvas. Now in a DAW
 * layout: single-line toolbar at top, strips with track titles in the middle
 * a side-by-side and adjustable-height editing area, below the selected item
 * auditor; Infrequently changing settings are in a folded section. Editing
 * operations (split, duplicate, undo) in shared/timeline-edit.js, being tested. */
(function () {
  const P = () => window.SVPanel;
  const TL = () => window.SVTimeline;
  const TE = () => window.SVTimelineEdit;
  const tt = (s) => (window.SVI18n && window.SVI18n.t ? window.SVI18n.t(s) : s);

  // Dimensions
  /* Lane height user setting (timeline.laneHeight, 28..120).
     First the constant was 40; In the full window the editor was growing in height but
     the stripes remained the same, the space accumulating at the bottom. In each drawing and panel
     It is read from the setting while installing (syncLaneH). */
  let TRACK_H = 40;
  const LANE_MIN = 28;
  const LANE_MAX = 120;
  const RULER_H = 38; // measure and duration at the top, signal flags at the bottom
  const LOOP_BAND = 5; // band of loop divider above ruler (slightly more than grip height)
  const TEMPO_TAG_W = 34; // holdable width of the ♩ tag in the ruler
  const HEAD_W = 0; // track titles in a separate column to the left of the canvas; the canvas draws lonely time
  const MIN_ZOOM = 4; // pixels per second
  const MAX_ZOOM = 400;
  const BODY_H = 280; // default size of editing area

  // --------------------------------------------------------------------------
  // Persistent state — the panel lives on even if it is redrawn
  // --------------------------------------------------------------------------
  let transport = null;
  let raf = 0;
  let lastFrame = 0;
  /* Selection kept IDENTIFIED (#636): undo, sort and delete orders
     is changing; The selection held in turn would show another clip.
     { kind: 'clip', trackId, clipId } | { kind: 'key', trackId, keyIndex }
     | { kind: 'track', trackId } */
  let selection = null;
  let drag = null;
  let canvas = null;
  let ctx = null;
  let lastAnchorKey = '';
  let clipboard = null;
  let hist = null; // geri al / yinele (shared/timeline-edit.js History)
  /* Multiple selection (#636 TL-2): including primary when multiple clips are selected
     All with ID. Empty in one clip; primary is always in `selection`. */
  let multi = [];
  // Is the full window editor open (it persists even though the panel is redrawn)
  let fullWin = false;
  /* The editor was in keyboard focus. While playing the clip is applying scene, panel
     redrawn and focus fell on BODY — measured: a clip
     After the limit, the Void was no longer pausing. */
  let editorFocus = false;
  let hostEl = null;
  /* Timeline clips apply scene; repeat the same clip in every frame
     applying it would lock the panel. The last clip applied per column is kept. */
  let lastAppliedClip = new Map();

  function tlCfg() {
    return P().cfg().timeline;
  }

  function tlModel() {
    /* Rebuilding the model on each call, using the raw data in the configuration
       normalizes (bad number, out of order key) and all over the panel
       It guarantees the same clean structure. Low cost: small data. */
    return TL().makeTimeline(tlCfg());
  }

  /* The model is rebuilt ONLY when necessary.

     Previously it was set up on every call and the loop calls it on every frame.
     Result: the model object captured while drawing the panel, when the user presses a button
     The moment he pressed it, it was already thrown away. New piece to old object
     was being added, commit() was writing the fresh object into the configuration — i.e.
     "＋Clip Part" didn't do anything and didn't give any errors either.

     Reloading now triggers in two places: every time the panel is drawn
     (the configuration may have changed externally) and after the configuration is written
     after. The arrangements in between are on a single, living object. */
  let modelDirty = true;

  function invalidateModel() {
    modelDirty = true;
  }

  function ensureTransport() {
    if (!transport) {
      transport = new (TL().Transport)(tlModel());
      modelDirty = false;
    } else if (modelDirty) {
      transport.tl = tlModel();
      modelDirty = false;
    }
    return transport;
  }

  /* The playhead of the panel is also derived from the ANCHOR, not the loop.

     Reason: looping depends on frame rate and frame rate is unreliable — window
     may be covered up, the system may slow down, the tab may fall into the background. time
     If it were moved from the loop, the playhead would lag behind in all of these cases,
     Moreover, visualizer windows (where it performs its own calculations from the anchor)
     for) would continue to show the correct time and the panel and screen would be separated.

     The cycle is now only required for FIRE and DRAW; It does not carry time.
     The frame indexed path of the offline export is not affected: there
     Transport.advance() continues to be used. */
  let clockAnchor = null;

  function syncTransportFromAnchor() {
    const tr = ensureTransport();
    if (!clockAnchor || !window.SVShowClock) return tr;
    tr.time = window.SVShowClock.resolve(clockAnchor, Date.now());
    tr.playing = !!clockAnchor.playing;
    return tr;
  }

  /* When the transport status changes, REFRESH the anchor and send it. */
  function reanchor() {
    const tr = ensureTransport();
    if (window.SVShowClock) clockAnchor = window.SVShowClock.anchorFrom(tr, Date.now(), tr.tl.loop);
    pushAnchor(true);
  }

  /* Send the anchor only when it CHANGES. Sending IPC at every frame wastes time.
     it would fill it, and it's unnecessary anyway: windows calculates it themselves from the anchor. */
  function pushAnchor(force) {
    if (!window.api || !window.api.sendShowClock || !window.SVShowClock) return;
    const tr = ensureTransport();
    if (!clockAnchor) clockAnchor = window.SVShowClock.anchorFrom(tr, Date.now(), tr.tl.loop);
    const anchor = clockAnchor;
    const key = anchor.playing + '|' + anchor.time.toFixed(4) + '|' + anchor.rate +
      '|' + (anchor.loop ? anchor.loop.start + ',' + anchor.loop.end : '-');
    if (!force && key === lastAnchorKey) return;
    lastAnchorKey = key;
    window.api.sendShowClock(anchor);
  }

  // --------------------------------------------------------------------------
  // Apply clips — scene/template changes in the timeline
  // --------------------------------------------------------------------------
  function applyClipsAt(t) {
    const tl = ensureTransport().tl;
    const active = TL().clipsAt(tl, t);
    const seen = new Set();
    for (const entry of active) {
      const key = entry.track.id;
      seen.add(key);
      if (lastAppliedClip.get(key) === entry.clip.id) continue;
      lastAppliedClip.set(key, entry.clip.id);
      fireClip(entry.clip);
    }
    for (const key of Array.from(lastAppliedClip.keys())) {
      if (!seen.has(key)) lastAppliedClip.delete(key);
    }
  }

  /* The scene implementation calls the panel's OWN action, not its copy:
     applyScene displays the fade status, active scene ID, and visual
     It also handles normalization correctly. Auto VJ can create this list manually.
     He misses those three because he copied them; We do not repeat the same mistake.

     The SAME app path is used as the clip deck (SVClipDeckPanel.applyRef):
     the two separate copies would separate from each other over time. */
  /* The transition time (fade) of the clip is APPLIED. First, only the auditor
     was written and shown on canvas; ignition was not reading it at all and every
     the clip was changing with the overall transition setting. 0 = general setting (Pass card),
     > 0 = duration of this clip in the same path as the deck's slots. */
  function fireClip(clip) {
    if (!clip.ref) return;
    const dp = window.SVClipDeckPanel;
    if (!dp) return;
    // For target media clips (same format as #637 CD-3); other species ignore
    if (clip.fade > 0 && dp.applyFaded) dp.applyFaded(clip.type, clip.ref, clip.fade, clip.target);
    else if (dp.applyRef) dp.applyRef(clip.type, clip.ref, clip.target);
  }

  // --------------------------------------------------------------------------
  // loop
  // --------------------------------------------------------------------------
  /* ONE CYCLE, ONE HOUR. If the clip deck ran its own loop, two
     the surface slides apart and things fired "on the same shot" appear
     would separate in some way. The deck is also driven from here.

     Carry works ITSELF when the deck is open: the hit grid for VJ is always
     Time should be flowing, there is no need to press Play first to fire the clip.
     The timeline is played clearly. */
  function loop() {
    raf = requestAnimationFrame(loop);
    loopBody();
  }

  function loopBody() {
    const now = performance.now();
    lastFrame = now;

    const full = P() && P().cfg();
    if (!full) return;
    const tlOn = !!(full.timeline && full.timeline.enabled);
    const deckOn = !!(full.clipdeck && full.clipdeck.enabled);
    if (!tlOn && !deckOn) return;

    let tr = ensureTransport();
    if (deckOn && !tlOn && !(clockAnchor && clockAnchor.playing)) {
      tr.play();
      reanchor();
    }
    tr = syncTransportFromAnchor();
    if (tr.playing && tlOn) applyClipsAt(tr.time);
    /* Keep the playhead in view. There was this setting in the configuration
       but it was never implemented: when you move it, the head disappears from the right and
       the chart seemed frozen. */
    if (tr.playing && tlOn && full.timeline.followPlayhead !== false && canvas && canvas.clientWidth) {
      const v = view();
      const span = canvas.clientWidth / v.zoom;
      if (tr.time < v.scroll || tr.time > v.scroll + span * 0.85) {
        full.timeline.scroll = Math.max(0, tr.time - span * 0.15);
      }
    }
    if (deckOn && window.SVClipDeckPanel && window.SVClipDeckPanel.tick) {
      window.SVClipDeckPanel.tick(tr.time, tr.tl.tempo);
    }
    pushAnchor(false);
    if (tlOn) draw();
  }

  /* Is the cycle alive? An rAF callback waiting in an obfuscated window
     may not fire at all; loop if the "shelf full" check is done alone
     can never be established again. That's why the last lap time is also checked. */
  function start() {
    const stale = lastFrame && performance.now() - lastFrame > 2000;
    if (raf && !stale) return;
    if (raf) cancelAnimationFrame(raf);
    lastFrame = 0;
    raf = requestAnimationFrame(loop);
    /* If the rAF never fires (window completely hidden) a backup
       timer: ignition does not stop even if it is delayed. */
    if (!fallbackTimer) {
      fallbackTimer = setInterval(() => {
        if (!lastFrame || performance.now() - lastFrame > 500) loopBody();
      }, 250);
    }
  }
  let fallbackTimer = 0;

  // --------------------------------------------------------------------------
  // election aids
  // --------------------------------------------------------------------------
  function trackById(id) {
    const tl = ensureTransport().tl;
    return tl.tracks.find((t) => t.id === id) || null;
  }
  function trackIndex(id) {
    return ensureTransport().tl.tracks.findIndex((t) => t.id === id);
  }
  function selTrack() {
    return selection ? trackById(selection.trackId) : null;
  }
  function selClip() {
    if (!selection || selection.kind !== 'clip') return null;
    const trk = selTrack();
    return trk && trk.clips ? trk.clips.find((c) => c.id === selection.clipId) || null : null;
  }

  // Selected clips (multiple or single): [{ trk, clip, trackIndex }]; stale identities fall
  function pickedClips() {
    const refs = multi.length > 1 ? multi : selection && selection.kind === 'clip' ? [selection] : [];
    const out = [];
    for (const r of refs) {
      const trk = trackById(r.trackId);
      const clip = trk && trk.clips ? trk.clips.find((c) => c.id === r.clipId) : null;
      if (clip) out.push({ trk, clip, trackIndex: trackIndex(trk.id) });
    }
    return out;
  }
  function isPicked(c) {
    if (multi.length > 1) return multi.some((m) => m.clipId === c.id);
    return !!(selection && selection.kind === 'clip' && selection.clipId === c.id);
  }
  // Ctrl/Shift+click: add or remove clip from selection; last added becomes primary
  function toggleMulti(trk, c) {
    if (multi.length <= 1) multi = selection && selection.kind === 'clip' ? [{ trackId: selection.trackId, clipId: selection.clipId }] : [];
    const i = multi.findIndex((m) => m.clipId === c.id);
    if (i >= 0) multi.splice(i, 1);
    else multi.push({ trackId: trk.id, clipId: c.id });
    const last = multi[multi.length - 1];
    selection = last ? { kind: 'clip', trackId: last.trackId, clipId: last.clipId } : { kind: 'track', trackId: trk.id };
    if (multi.length <= 1) multi = [];
  }
  function setMulti(refs) {
    multi = refs.length > 1 ? refs.slice() : [];
    const last = refs[refs.length - 1];
    if (last) selection = { kind: 'clip', trackId: last.trackId, clipId: last.clipId };
  }

  // --------------------------------------------------------------------------
  // canvas drawing
  // --------------------------------------------------------------------------
  function view() {
    const cfg = tlCfg();
    return { zoom: Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, cfg.zoom || 60)), scroll: Math.max(0, cfg.scroll || 0) };
  }
  function xOf(t) {
    const v = view();
    return HEAD_W + (t - v.scroll) * v.zoom;
  }
  function tOf(x) {
    const v = view();
    return v.scroll + (x - HEAD_W) / v.zoom;
  }

  function css(name, fallback) {
    try {
      const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
      return v || fallback;
    } catch (e) {
      return fallback;
    }
  }

  function rgba(hex, a) {
    const n = parseInt(String(hex).slice(1), 16) || 0;
    return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')';
  }

  function syncLaneH() {
    const v = Math.round(Number(tlCfg().laneHeight));
    TRACK_H = v >= LANE_MIN && v <= LANE_MAX ? v : 40;
  }

  // Change strip height step by step; rebuilds the panel (titles also resize)
  function laneBy(d) {
    syncLaneH();
    const nv = Math.max(LANE_MIN, Math.min(LANE_MAX, TRACK_H + d));
    if (nv === TRACK_H) return;
    tlCfg().laneHeight = nv;
    TRACK_H = nv;
    P().push(false);
    P().rerender();
  }

  function draw() {
    if (!canvas || !ctx || !canvas.isConnected) return;
    syncLaneH();
    const tl = ensureTransport().tl;
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = RULER_H + Math.max(1, tl.tracks.length) * TRACK_H;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.height = h + 'px';
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const fg = css('--text', '#e8e8ec');
    const dim = css('--muted', '#8b8b96');
    const line = css('--line', '#2a2a33');
    const accent = css('--accent', '#e11d2a');
    const solo = TL().anySolo ? TL().anySolo(tl) : false;

    // --- Stripe backgrounds: single and double stripe in separate tone, selected part prominent ---
    for (let i = 0; i < tl.tracks.length; i++) {
      const y = RULER_H + i * TRACK_H;
      const trk = tl.tracks[i];
      const picked = selection && selection.trackId === trk.id;
      ctx.fillStyle = picked ? 'rgba(255,255,255,.05)' : i % 2 ? 'rgba(255,255,255,.018)' : 'rgba(0,0,0,0)';
      ctx.fillRect(0, y, w, TRACK_H);
    }

    // --- Izgara ve cetvel ---
    drawRuler(w, h, tl, fg, dim, line);

    // --- Loop zone: obvious banding on ruler, slight draping on strips ---
    /* Loop bracket (#636 TL-2): in the upper band of the ruler, also faded when closed
       It looks like it can be dragged open. length from the edges, from the middle
       its location is changing. */
    if (tl.loop.end > tl.loop.start) {
      const lx = xOf(tl.loop.start);
      const lw = (tl.loop.end - tl.loop.start) * view().zoom;
      const on = tl.loop.enabled;
      if (on) {
        ctx.fillStyle = 'rgba(120,180,255,.08)';
        ctx.fillRect(lx, RULER_H, lw, h - RULER_H);
      }
      ctx.fillStyle = on ? 'rgba(120,180,255,.55)' : 'rgba(120,180,255,.2)';
      ctx.fillRect(lx, 0, lw, LOOP_BAND);
      ctx.fillStyle = on ? 'rgba(160,205,255,.95)' : 'rgba(160,205,255,.4)';
      ctx.fillRect(lx - 1, 0, 3, LOOP_BAND + 3);
      ctx.fillRect(lx + lw - 2, 0, 3, LOOP_BAND + 3);
    }

    // --- Parts ---
    for (let i = 0; i < tl.tracks.length; i++) {
      const y = RULER_H + i * TRACK_H;
      ctx.strokeStyle = line;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, y + TRACK_H - 0.5);
      ctx.lineTo(w, y + TRACK_H - 0.5);
      ctx.stroke();
      const trk = tl.tracks[i];
      const live = TL().audible ? TL().audible(trk, solo) : !trk.muted;
      if (trk.kind === 'clip') drawClipTrack(trk, y, w, fg, live);
      else drawAutomationTrack(trk, i, y, w, accent, dim, live);
    }

    // ---Signs:flag on ruler, thin line on stripes---
    ctx.font = '10px system-ui, sans-serif';
    for (const m of tl.markers) {
      const x = xOf(m.t);
      if (x < -2 || x > w + 2) continue;
      ctx.strokeStyle = 'rgba(240,180,41,.7)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, RULER_H);
      ctx.lineTo(Math.round(x) + 0.5, h);
      ctx.stroke();
      // The flag is on the lower band of the ruler: below the measurement and duration writings.
      ctx.fillStyle = '#f0b429';
      ctx.beginPath();
      ctx.moveTo(x, RULER_H - 11);
      ctx.lineTo(x + 7, RULER_H - 7);
      ctx.lineTo(x, RULER_H - 3);
      ctx.closePath();
      ctx.fill();
      if (m.name) ctx.fillText(m.name, x + 9, RULER_H - 3);
    }

    /* --- Tempo changes: cyan ♩ label in the lower band of the ruler. first
       the input (tempo at the beginning of the track) is in the BPM field in the header. in size
       If the beat has changed, it is also written on the label. */
    const tsel = selection && selection.kind === 'tempo' ? selection.index : -1;
    for (let i = 1; i < tl.tempo.length; i++) {
      const e = tl.tempo[i];
      const x = xOf(e.t);
      if (x < -TEMPO_TAG_W || x > w + 2) continue;
      const on = i === tsel;
      ctx.strokeStyle = on ? '#b8f6ff' : 'rgba(80,210,230,.85)';
      ctx.lineWidth = on ? 2 : 1;
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, RULER_H - 14);
      ctx.lineTo(Math.round(x) + 0.5, h);
      ctx.stroke();
      ctx.fillStyle = on ? '#b8f6ff' : '#50d2e6';
      const sig = e.beatsPerBar !== tl.tempo[i - 1].beatsPerBar ? ' ' + e.beatsPerBar + '/4' : '';
      ctx.fillText('♩' + (Math.round(e.bpm * 10) / 10) + sig, x + 3, RULER_H - 4);
    }
    ctx.lineWidth = 1;

    // --- Playhead: triangle in line and ruler ---
    const px = xOf(transport.time);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(px, RULER_H - 2);
    ctx.lineTo(px, h);
    ctx.stroke();
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.moveTo(px - 6, RULER_H - 10);
    ctx.lineTo(px + 6, RULER_H - 10);
    ctx.lineTo(px, RULER_H - 2);
    ctx.closePath();
    ctx.fill();

    // --- Box selection ---
    if (drag && drag.kind === 'marquee' && drag.moved) {
      const x0 = Math.min(drag.x0, drag.x1);
      const y0 = Math.min(drag.y0, drag.y1);
      ctx.fillStyle = 'rgba(255,255,255,.06)';
      ctx.fillRect(x0, y0, Math.abs(drag.x1 - drag.x0), Math.abs(drag.y1 - drag.y0));
      ctx.strokeStyle = 'rgba(255,255,255,.55)';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(x0 + 0.5, y0 + 0.5, Math.abs(drag.x1 - drag.x0), Math.abs(drag.y1 - drag.y0));
      ctx.setLineDash([]);
    }
  }

  /* Ruler: grid density is selected according to zoom. a fixed range,
     When you move away, it turns into line noise, and when you get closer, it turns into empty space.
     Dimension lines also extend to strips: placing the clip according to size
     It can be done by eye. */
  function drawRuler(w, h, tl, fg, dim, line) {
    const cfg = tlCfg();
    const v = view();
    ctx.fillStyle = 'rgba(255,255,255,.04)';
    ctx.fillRect(0, 0, w, RULER_H);

    const showBars = cfg.ruler !== 'time';
    const showTime = cfg.ruler !== 'bars';

    // Dimension grid on strips: one line per dimension, independent of labels
    const b0 = TL().secondsToBars(tl.tempo, v.scroll);
    const barSec = TL().barsToSeconds(tl.tempo, b0.bar + 1, 1) - TL().barsToSeconds(tl.tempo, b0.bar, 1);
    if (barSec * v.zoom >= 14) {
      ctx.strokeStyle = 'rgba(255,255,255,.05)';
      ctx.lineWidth = 1;
      for (let bar = b0.bar; ; bar++) {
        const x = Math.round(xOf(TL().barsToSeconds(tl.tempo, bar, 1))) + 0.5;
        if (x > w + 1) break;
        if (x < 0) continue;
        ctx.beginPath();
        ctx.moveTo(x, RULER_H);
        ctx.lineTo(x, h);
        ctx.stroke();
      }
    }

    // Seconds grid — at least 60 pixels between labels
    const secSteps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300];
    let step = secSteps[secSteps.length - 1];
    for (const s of secSteps) {
      if (s * v.zoom >= 60) {
        step = s;
        break;
      }
    }
    ctx.font = '10px system-ui, sans-serif';
    ctx.strokeStyle = line;
    ctx.lineWidth = 1;
    const t0 = Math.floor(v.scroll / step) * step;
    for (let t = t0; xOf(t) < w + 1; t += step) {
      const x = Math.round(xOf(t)) + 0.5;
      if (x < -1) continue;
      ctx.beginPath();
      ctx.moveTo(x, RULER_H - 8);
      ctx.lineTo(x, RULER_H);
      ctx.stroke();
      if (showBars) {
        const b = TL().secondsToBars(tl.tempo, t);
        ctx.fillStyle = fg;
        ctx.fillText(b.bar + '.' + b.beat, x + 3, 12);
      }
      if (showTime) {
        ctx.fillStyle = dim;
        ctx.fillText(fmtTime(t), x + 3, showBars ? 23 : 12);
      }
    }
    ctx.strokeStyle = line;
    ctx.beginPath();
    ctx.moveTo(0, RULER_H - 0.5);
    ctx.lineTo(w, RULER_H - 0.5);
    ctx.stroke();
  }

  function fmtTime(t) {
    const sign = t < 0 ? '-' : '';
    t = Math.abs(t);
    const m = Math.floor(t / 60);
    const s = t - m * 60;
    return sign + m + ':' + (s < 10 ? '0' : '') + (s % 1 ? s.toFixed(2) : s.toFixed(0));
  }

  // Time display: always two decimal places, width does not vary
  function fmtClock(t) {
    const m = Math.floor(t / 60);
    const s = t - m * 60;
    return m + ':' + (s < 10 ? '0' : '') + s.toFixed(2);
  }

  const TYPE_LABELS = {
    scene: 'Scene', preset: 'Preset', palette: 'Color Preset', video: 'Video', image: 'Image', shader: 'Shader', action: 'Action',
  };
  const TYPE_ICONS = { scene: 'clapper', preset: 'sparkles', palette: 'palette', video: 'film', image: 'image', shader: 'code', action: 'bolt' };

  // The clip's tag on the canvas: its name, otherwise the legible name of its source (not the scene ID)
  function clipLabel(c) {
    if (c.name) return c.name;
    if (c.ref) {
      if (c.type === 'scene') {
        const sc = (P().cfg().scenes || []).find((s) => s && s.id === c.ref);
        if (sc) return sc.name || sc.id;
      }
      if (c.type === 'preset' && window.SVTemplates) {
        const tp = window.SVTemplates.TEMPLATES.find((x) => x.id === c.ref);
        if (tp) return tt(tp.name);
      }
      /* Media and action clips are named as in the deck: the source of the image is a
         The data address is not a name to be written on the canvas. */
      const dp = window.SVClipDeckPanel;
      if (dp && dp.slotLabel && (c.type === 'video' || c.type === 'image' || c.type === 'shader' || c.type === 'action')) {
        return dp.slotLabel({ type: c.type, ref: c.ref, name: '' });
      }
      return c.ref;
    }
    return tt(TYPE_LABELS[c.type] || c.type) + ' · ' + tt('no source');
  }

  function drawClipTrack(trk, y, w, fg, live) {
    for (const c of trk.clips) {
      const x = xOf(c.start);
      const cw = Math.max(3, c.dur * view().zoom);
      if (x + cw < 0 || x > w) continue;
      const sel = isPicked(c);
      const col = TE().clipColor(c, trk);
      const top = y + 4;
      const hh = TRACK_H - 8;
      ctx.globalAlpha = live ? 1 : 0.35;
      ctx.fillStyle = rgba(col, sel ? 0.62 : 0.4);
      ctx.fillRect(x, top, cw, hh);
      ctx.fillStyle = col;
      ctx.fillRect(x, top, cw, 3);
      /* Fade ramp and handle (#636 TL-2): from top left of clip
         It is adjusted by dragging. The left side of the ramp is dark: passage is at that time.
         is being completed. */
      const fw = Math.min(cw, (c.fade || 0) * view().zoom);
      if (fw > 1) {
        ctx.fillStyle = 'rgba(0,0,0,.28)';
        ctx.beginPath();
        ctx.moveTo(x, top);
        ctx.lineTo(x + fw, top);
        ctx.lineTo(x, top + hh);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,.55)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, top + hh);
        ctx.lineTo(x + fw, top);
        ctx.stroke();
      }
      if ((sel || fw > 1) && cw > 14) {
        ctx.fillStyle = sel ? '#ffffff' : 'rgba(255,255,255,.7)';
        ctx.fillRect(x + fw - 3, top - 1, 6, 6);
      }
      // Striped clip with no source selected: nothing will happen when fired
      if (!c.ref) {
        ctx.strokeStyle = 'rgba(255,255,255,.18)';
        ctx.lineWidth = 1;
        ctx.save();
        ctx.beginPath();
        ctx.rect(x, top, cw, hh);
        ctx.clip();
        for (let k = -hh; k < cw; k += 8) {
          ctx.beginPath();
          ctx.moveTo(x + k, top + hh);
          ctx.lineTo(x + k + hh, top);
          ctx.stroke();
        }
        ctx.restore();
      }
      ctx.strokeStyle = sel ? '#ffffff' : rgba(col, 0.9);
      ctx.lineWidth = sel ? 2 : 1;
      ctx.strokeRect(x + 0.5, top + 0.5, cw - 1, hh - 1);
      if (cw > 26) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(x + 3, top, cw - 6, hh);
        ctx.clip();
        ctx.fillStyle = fg;
        ctx.font = '600 11px system-ui, sans-serif';
        const ico = TYPE_ICONS[c.type];
        if (ico && window.SVIcons) window.SVIcons.draw(ctx, ico, x + 5, top + 5, 13);
        ctx.fillText(clipLabel(c), x + (ico && window.SVIcons ? 22 : 6), top + 16);
        if (cw > 80) {
          ctx.font = '10px system-ui, sans-serif';
          ctx.fillStyle = 'rgba(255,255,255,.6)';
          ctx.fillText(fmtTime(c.dur) + (c.fade > 0 ? ' · ' + tt('fade') + ' ' + c.fade.toFixed(2) : ''), x + 6, top + hh - 5);
        }
        ctx.restore();
      }
      ctx.globalAlpha = 1;
    }
  }

  function drawAutomationTrack(trk, index, y, w, accent, dim, live) {
    const top = y + 6;
    const bot = y + TRACK_H - 6;
    const keys = trk.keys;
    const col = trk.color || accent;
    ctx.fillStyle = dim;
    ctx.font = '10px system-ui, sans-serif';
    ctx.fillText(trk.target || tt('no target'), 6, y + 13);
    if (!keys.length) return;
    /* The curve is sampled pixel by pixel: since the segment curve is non-linear
       connecting the keys with a straight line would show the wrong shape. */
    ctx.globalAlpha = live ? 1 : 0.35;
    ctx.strokeStyle = col;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let px = 0; px <= w; px += 2) {
      const v = TL().evalKeys(keys, tOf(px));
      const yy = bot - (bot - top) * Math.max(0, Math.min(1, v));
      if (px === 0) ctx.moveTo(px, yy);
      else ctx.lineTo(px, yy);
    }
    ctx.stroke();

    for (let ki = 0; ki < keys.length; ki++) {
      const k = keys[ki];
      const x = xOf(k.t);
      if (x < -6 || x > w + 6) continue;
      const yy = bot - (bot - top) * Math.max(0, Math.min(1, k.v));
      const sel = selection && selection.kind === 'key' && selection.trackId === trk.id && selection.keyIndex === ki;
      ctx.fillStyle = sel ? '#fff' : col;
      ctx.beginPath();
      ctx.arc(x, yy, sel ? 4.5 : 3.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  // --------------------------------------------------------------------------
  // Hit test and drag
  // --------------------------------------------------------------------------
  function hit(x, y) {
    const tl = ensureTransport().tl;
    if (y < RULER_H) {
      // Signal flags in the lower band of the scale: held and dragged
      if (y >= RULER_H - 14) {
        for (let mi = tl.markers.length - 1; mi >= 0; mi--) {
          const mx = xOf(tl.markers[mi].t);
          if (x >= mx - 3 && x <= mx + 9) return { kind: 'marker', marker: tl.markers[mi] };
        }
        // Tempo labels are also in this band; before signal flag
        for (let ti = tl.tempo.length - 1; ti >= 1; ti--) {
          const tx = xOf(tl.tempo[ti].t);
          if (x >= tx - 3 && x <= tx + TEMPO_TAG_W) return { kind: 'tempo', index: ti };
        }
      }
      // Loop separator on the upper band: edges long, middle ground
      if (y <= LOOP_BAND + 4 && tl.loop.end > tl.loop.start) {
        const lx0 = xOf(tl.loop.start);
        const lx1 = xOf(tl.loop.end);
        if (Math.abs(x - lx0) <= 6) return { kind: 'loopL' };
        if (Math.abs(x - lx1) <= 6) return { kind: 'loopR' };
        if (x > lx0 && x < lx1) return { kind: 'loopMove' };
      }
      return { kind: 'ruler' };
    }
    const index = Math.floor((y - RULER_H) / TRACK_H);
    const trk = tl.tracks[index];
    if (!trk) return { kind: 'none' };
    if (trk.kind === 'clip') {
      for (let ci = trk.clips.length - 1; ci >= 0; ci--) {
        const c = trk.clips[ci];
        const cx = xOf(c.start);
        const cw = c.dur * view().zoom;
        if (x < cx - 4 || x > cx + cw + 4) continue;
        /* Crop a 6 pixel strip from the edges; carrying the middle. The lane is narrower
           doing so made clipping unhittable. */
        // The pass handle is in the upper left corner, at the end of the ramp; looking before cropping
        const top = RULER_H + index * TRACK_H + 4;
        const fx = cx + Math.min(cw, (c.fade || 0) * view().zoom);
        if (cw > 14 && y <= top + 8 && x >= fx - 4 && x <= fx + 6) return { kind: 'fade', index, ci };
        const edge = Math.min(6, cw / 3);
        if (x <= cx + edge) return { kind: 'trimL', index, ci };
        if (x >= cx + cw - edge) return { kind: 'trimR', index, ci };
        return { kind: 'move', index, ci };
      }
      return { kind: 'track', index };
    }
    const top = RULER_H + index * TRACK_H + 6;
    const bot = RULER_H + (index + 1) * TRACK_H - 6;
    for (let ki = 0; ki < trk.keys.length; ki++) {
      const k = trk.keys[ki];
      const kx = xOf(k.t);
      const ky = bot - (bot - top) * Math.max(0, Math.min(1, k.v));
      if (Math.abs(x - kx) <= 6 && Math.abs(y - ky) <= 6) return { kind: 'key', index, ki };
    }
    return { kind: 'autotrack', index, top, bot };
  }

  function snap(t, suspend) {
    const cfg = tlCfg();
    if (suspend) return Math.max(0, t);
    return Math.max(0, TL().snapSeconds(ensureTransport().tl.tempo, t, cfg.snap, cfg.fps));
  }

  // --------------------------------------------------------------------------
  // Writing and history
  // --------------------------------------------------------------------------
  function history_() {
    if (!hist) hist = new (TE().History)(100);
    return hist;
  }

  /* Write back from model to configuration. After writing with the model
     the configuration is the same; no need to reinstall and install, on
     would take the object being studied from the user's hand. Every article I write is a reference to the past
     adds steps (does not add if they are the same). */
  function commit() {
    const tl = ensureTransport().tl;
    const cfg = tlCfg();
    cfg.tracks = tl.tracks;
    cfg.markers = tl.markers;
    cfg.loop = tl.loop;
    // Tempo is also part of the edit (changes in ruler, #636): straight list
    cfg.tempo = TE().tempoList(tl.tempo);
    modelDirty = false;
    history_().push(TE().snapshot(cfg));
    P().push(true);
    refreshToolbar();
  }

  // --------------------------------------------------------------------------
  // Tempo changes (#636): ♩ tags on the ruler
  // --------------------------------------------------------------------------
  /* Writes the tempo list to the model and adds a step to the history. list flat
     (TE.tempoList); The model calculates the cumulative hits itself. */
  function applyTempo(list, selectIndex) {
    const tl = ensureTransport().tl;
    tl.tempo = TL().makeTempoMap(list);
    if (selectIndex != null) {
      selection = { kind: 'tempo', index: selectIndex };
      multi = [];
    }
    commit();
    refreshInspector();
    draw();
  }

  // Sequence of current tempo input in playhead
  function tempoAtHead() {
    const tr = ensureTransport();
    return TE().tempoIndexAt(TE().tempoList(tr.tl.tempo), tr.time);
  }

  function addTempoAtHead() {
    const tr = ensureTransport();
    const r = TE().addTempoChange(tr.tl.tempo, snap(tr.time, false));
    applyTempo(r.list, r.index);
  }

  function undo() {
    const s = history_().undo();
    if (s == null) return;
    TE().restore(tlCfg(), s);
    invalidateModel();
    P().push(true);
    refreshAll();
  }

  function redo() {
    const s = history_().redo();
    if (s == null) return;
    TE().restore(tlCfg(), s);
    invalidateModel();
    P().push(true);
    refreshAll();
  }

  /* Post-edit refresh: titles, inspector, ticklist,
     toolbar and canvas are refreshing IN PLACE. Reinstalling the whole panel
     was dropping the editor focus — measured: What comes after Ctrl+D
     S, Del and Ctrl+Z weren't going anywhere. */
  function refreshAll() {
    if (selection && selection.kind !== 'tempo' && !selTrack()) selection = null;
    // Clips that no longer exist after undo or deletion are dropped from multi-selection
    if (multi.length > 1) {
      multi = pickedClips().map((p) => ({ trackId: p.trk.id, clipId: p.clip.id }));
      if (multi.length <= 1) multi = [];
    }
    refreshHeads();
    refreshInspector();
    refreshMore();
    draw();
  }

  // --------------------------------------------------------------------------
  // Editing actions—toolbar, inspector, and shortcuts in the same path
  // --------------------------------------------------------------------------
  function addClipAt(trk, at) {
    const c = TL().makeClip({ start: at, dur: TE().gridStep(ensureTransport().tl.tempo, 'bar', 60, at) * 2 });
    trk.clips.push(c);
    TE().sortClips(trk);
    selection = { kind: 'clip', trackId: trk.id, clipId: c.id };
    commit();
    return c;
  }

  // Track to add clip to: selected clip track, otherwise the first clip track, or a new one
  function targetClipTrack() {
    const tl = ensureTransport().tl;
    const s = selTrack();
    if (s && s.kind === 'clip') return s;
    let t = tl.tracks.find((x) => x.kind === 'clip');
    if (!t) {
      t = TL().makeTrack({ kind: 'clip', name: tt('Track') + ' ' + (tl.tracks.length + 1) });
      tl.tracks.push(t);
    }
    return t;
  }

  function deleteSelection() {
    // Tempo change: first intro (tempo at the beginning of the track) is not deleted
    if (selection && selection.kind === 'tempo') {
      if (!(selection.index > 0)) return false;
      const list = TE().removeTempoChange(ensureTransport().tl.tempo, selection.index);
      selection = null;
      applyTempo(list);
      return true;
    }
    if (multi.length > 1) {
      // Clips on locked pieces stay in place
      const gone = pickedClips().filter((p) => !p.trk.locked);
      if (!gone.length) return false;
      for (const p of gone) p.trk.clips.splice(p.trk.clips.indexOf(p.clip), 1);
      multi = [];
      selection = null;
      commit();
      return true;
    }
    const trk = selTrack();
    if (!trk || trk.locked) return false;
    if (selection.kind === 'clip') {
      const i = trk.clips.findIndex((c) => c.id === selection.clipId);
      if (i < 0) return false;
      trk.clips.splice(i, 1);
    } else if (selection.kind === 'key') {
      if (!trk.keys[selection.keyIndex]) return false;
      trk.keys.splice(selection.keyIndex, 1);
    } else {
      return false;
    }
    selection = null;
    commit();
    return true;
  }

  // Put the pasted/duplicated group in their ribbon and select the new group
  function placeGroup(placed) {
    const tl = ensureTransport().tl;
    const refs = [];
    const touched = new Set();
    for (const p of placed) {
      const trk = tl.tracks[p.trackIndex];
      if (!trk || trk.kind !== 'clip' || trk.locked) continue;
      trk.clips.push(p.clip);
      touched.add(trk);
      refs.push({ trackId: trk.id, clipId: p.clip.id });
    }
    touched.forEach((t) => TE().sortClips(t));
    if (!refs.length) return false;
    setMulti(refs);
    commit();
    return true;
  }

  function duplicateSelection() {
    if (multi.length > 1) {
      const picked = pickedClips().filter((p) => !p.trk.locked);
      return picked.length ? placeGroup(TE().duplicateGroup(ensureTransport().tl, picked)) : false;
    }
    const trk = selTrack();
    const c = selClip();
    if (!trk || !c || trk.locked) return false;
    const copy = TE().duplicateClip(c);
    trk.clips.push(copy);
    TE().sortClips(trk);
    selection = { kind: 'clip', trackId: trk.id, clipId: copy.id };
    commit();
    return true;
  }

  // Split on playhead: selected clip, otherwise clip below head on selected track
  function splitAtPlayhead() {
    const trk = selTrack();
    if (!trk || trk.kind !== 'clip' || trk.locked) return false;
    const t = ensureTransport().time;
    const c = selClip() || trk.clips.find((x) => t > x.start && t < x.start + x.dur);
    const right = c ? TE().splitClip(c, t) : null;
    if (!right) return false;
    trk.clips.push(right);
    TE().sortClips(trk);
    selection = { kind: 'clip', trackId: trk.id, clipId: right.id };
    commit();
    return true;
  }

  function copySelection() {
    if (multi.length > 1) {
      clipboard = { group: TE().copyGroup(pickedClips()) };
      return !!clipboard.group;
    }
    const c = selClip();
    if (!c) return false;
    clipboard = JSON.parse(JSON.stringify(c));
    return true;
  }

  function pasteAtPlayhead() {
    if (!clipboard) return false;
    if (clipboard.group) {
      // Group head; first strip selected (or first) clip part, relative strips preserved
      const base = trackIndex(targetClipTrack().id);
      return placeGroup(TE().pasteGroup(ensureTransport().tl, clipboard.group, snap(ensureTransport().time, false), base));
    }
    const trk = targetClipTrack();
    if (trk.locked) return false;
    const copy = TE().pasteClip(clipboard, snap(ensureTransport().time, false));
    trk.clips.push(copy);
    TE().sortClips(trk);
    selection = { kind: 'clip', trackId: trk.id, clipId: copy.id };
    commit();
    return true;
  }

  // Shift the selected clip one grid step; If there is no selection, move the playhead
  function nudge(dir, fine) {
    const tl = ensureTransport().tl;
    const cfg = tlCfg();
    const c = selClip();
    const at = c ? c.start : ensureTransport().time;
    const step = fine ? 1 / Math.max(1, cfg.fps || 60) : TE().gridStep(tl.tempo, cfg.snap, cfg.fps, dir < 0 ? Math.max(0, at - 1e-6) : at);
    if (multi.length > 1) {
      const picked = pickedClips().filter((p) => !p.trk.locked);
      if (!picked.length) return false;
      const d = TE().groupDelta(picked.map((p) => p.clip.start), dir * step);
      const touched = new Set();
      for (const p of picked) {
        p.clip.start += d;
        touched.add(p.trk);
      }
      touched.forEach((t) => TE().sortClips(t));
      commit();
      draw();
      return true;
    }
    if (c) {
      const trk = selTrack();
      if (trk.locked) return false;
      c.start = Math.max(0, c.start + dir * step);
      TE().sortClips(trk);
      commit();
    } else {
      seek(Math.max(0, ensureTransport().time + dir * step));
      applyClipsAt(transport.time);
    }
    draw();
    return true;
  }

  function zoomBy(f, anchorX) {
    const cfg = tlCfg();
    const w = canvas && canvas.clientWidth ? canvas.clientWidth : 800;
    // Default anchor: playhead if visible, middle if not
    let x = anchorX;
    if (x == null) {
      const px = xOf(ensureTransport().time);
      x = px >= 0 && px <= w ? px : w / 2;
    }
    const anchorT = tOf(x);
    const nz = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, view().zoom * f));
    cfg.zoom = nz;
    cfg.scroll = Math.max(0, anchorT - (x - HEAD_W) / nz);
    draw();
  }

  function fitAll() {
    const cfg = tlCfg();
    const w = canvas && canvas.clientWidth ? canvas.clientWidth : 800;
    const v = TE().fitView(TL().timelineLength(ensureTransport().tl), w, MIN_ZOOM, MAX_ZOOM);
    cfg.zoom = v.zoom;
    cfg.scroll = v.scroll;
    draw();
  }

  /* Loop button: turns on and off if there is a valid zone. Otherwise selected
     the interval of the clip, or if not, the four measures starting from the head.
     and opens it. First there were only number boxes and when the end was < head
     the loop was not running silently. */
  function toggleLoop() {
    const tl = ensureTransport().tl;
    if (!(tl.loop.end > tl.loop.start)) {
      const c = selClip();
      const s = c ? c.start : snap(ensureTransport().time, false);
      const e = c ? c.start + c.dur : s + TE().gridStep(tl.tempo, 'bar', 60, s) * 4;
      tl.loop = { enabled: true, start: s, end: e };
    } else {
      tl.loop = Object.assign({}, tl.loop, { enabled: !tl.loop.enabled });
    }
    commit();
    reanchor();
    draw();
  }

  function addMarkerAtPlayhead() {
    const tl = ensureTransport().tl;
    tl.markers.push(TL().makeMarker({ t: ensureTransport().time, name: tt('Marker') + ' ' + (tl.markers.length + 1) }));
    tl.markers.sort((a, b) => a.t - b.t);
    commit();
  }

  function selectAllClips() {
    const refs = [];
    for (const trk of ensureTransport().tl.tracks) {
      if (trk.kind === 'clip') for (const c of trk.clips) refs.push({ trackId: trk.id, clipId: c.id });
    }
    if (!refs.length) return false;
    setMulti(refs);
    return true;
  }

  /* Full window editor (#636 TL-2): panel maximizes, editing
     Its area is the length of the window. Show a long show in 280 pixels
     It was difficult to edit in the lane. Esc or the same button closes it. */
  function setFull(v) {
    fullWin = !!v;
    if (hostEl && hostEl.classList) hostEl.classList.toggle('tl-full', fullWin);
    if (typeof document !== 'undefined' && document.body && document.body.classList) document.body.classList.toggle('tl-full-open', fullWin);
    refreshToolbar();
    const ed = hostEl && hostEl.querySelector ? hostEl.querySelector('.tl-editor') : null;
    if (ed && ed.focus) ed.focus({ preventScroll: true });
    setTimeout(draw);
  }

  function togglePlay() {
    if (syncTransportFromAnchor().playing) pause();
    else play();
    refreshToolbar();
  }

  function bindCanvas(cv) {
    canvas = cv;
    ctx = cv.getContext('2d');

    cv.addEventListener('mousedown', (e) => {
      if (e.button != null && e.button !== 0) return;
      // Shortcuts work when the editor is in focus: clicking on the canvas brings focus
      const ed = cv.closest ? cv.closest('.tl-editor') : null;
      if (ed && ed.focus) ed.focus({ preventScroll: true });
      const r = cv.getBoundingClientRect();
      const x = e.clientX - r.left;
      const y = e.clientY - r.top;
      const h = hit(x, y);
      const tl0 = transport.tl;
      if (h.kind === 'loopL' || h.kind === 'loopR' || h.kind === 'loopMove') {
        drag = { kind: h.kind, t0: tOf(x), s0: tl0.loop.start, e0: tl0.loop.end };
        return;
      }
      if (h.kind === 'marker') {
        // Click: go to sign; drag: move the sign (decided by releasing)
        drag = { kind: 'marker', marker: h.marker, t0: tOf(x), mt0: h.marker.t, x0: x };
        return;
      }
      if (h.kind === 'tempo') {
        // Click: select (BPM and meter in inspector); drag: move
        selection = { kind: 'tempo', index: h.index };
        multi = [];
        const base = TE().tempoList(tl0.tempo);
        drag = { kind: 'tempo', index: h.index, t0: tOf(x), tt0: tl0.tempo[h.index].t, x0: x, base,
          grid: TL().makeTempoMap(TE().removeTempoChange(base, h.index)) };
        refreshInspector();
        draw();
        return;
      }
      if (h.kind === 'ruler' && e.shiftKey) {
        // Shift+drag draws a new loop region on the ruler
        drag = { kind: 'loopNew', t0: snap(tOf(x), e.altKey) };
        return;
      }
      if (h.kind === 'ruler') {
        // Clicking the ruler is dragging: the scene updates even while paused
        transport.seek(snap(tOf(x), e.altKey));
        applyClipsAt(transport.time);
        reanchor();
        drag = { kind: 'scrub' };
        draw();
        return;
      }
      const tl = transport.tl;
      const trk = tl.tracks[h.index];
      const before = JSON.stringify(selection);
      /* The dragged item is held BY its OBJECT, not in order (#636). every
         the list is reordered on the move; a clip when the sequence is kept
         When it goes beyond its neighbor, the drag jumps to the neighbor and two clips
         were collapsing in the same place — measured: A at 2 sec, B at 5 sec.
         When they were pulled beyond, they both stayed at 8 seconds. */
      const additive = e.ctrlKey || e.metaKey || e.shiftKey;
      if ((h.kind === 'move' || h.kind === 'trimL' || h.kind === 'trimR' || h.kind === 'fade') && additive) {
        // Ctrl/Shift+click: add or subtract from selection, no moving
        toggleMulti(trk, trk.clips[h.ci]);
        drag = { kind: 'select' };
      } else if (h.kind === 'fade') {
        const c = trk.clips[h.ci];
        if (!isPicked(c)) multi = [];
        selection = { kind: 'clip', trackId: trk.id, clipId: c.id };
        drag = trk.locked ? { kind: 'select' } : { kind: 'fade', trackId: trk.id, clip: c };
      } else if (h.kind === 'move' || h.kind === 'trimL' || h.kind === 'trimR') {
        const c = trk.clips[h.ci];
        // Clicking a selected group preserves the group (group move); Clicking on another clip is the only choice
        if (!isPicked(c) || h.kind !== 'move') multi = [];
        selection = { kind: 'clip', trackId: trk.id, clipId: c.id };
        /* Group transport: primary clip scrolls according to capture, others the same
           amount. The clips on the locking piece stay in place. */
        const group = h.kind === 'move' && multi.length > 1
          ? pickedClips().filter((p) => !p.trk.locked).map((p) => ({ trackId: p.trk.id, clip: p.clip, start0: p.clip.start }))
          : null;
        // The locked piece can be selected but cannot be moved
        drag = trk.locked ? { kind: 'select' } : { kind: h.kind, trackId: trk.id, clip: c, t0: tOf(x), start0: c.start, dur0: c.dur, group };
      } else if (h.kind === 'key') {
        selection = { kind: 'key', trackId: trk.id, keyIndex: h.ki };
        drag = trk.locked ? { kind: 'select' } : { kind: 'key', trackId: trk.id, key: trk.keys[h.ki], top: RULER_H + h.index * TRACK_H + 6, bot: RULER_H + (h.index + 1) * TRACK_H - 6 };
      } else if (h.kind === 'track' && e.detail === 2 && !trk.locked) {
        /* Double-clicking an empty space adds a clip — in the automation track
           It was already like that for the key frame, it wasn't there in the clip part. */
        addClipAt(trk, snap(tOf(x), e.altKey));
        P().rerender();
        return;
      } else if (h.kind === 'autotrack' && e.detail === 2 && !trk.locked) {
        // Double click adds key to automation track
        const v = Math.max(0, Math.min(1, (h.bot - y) / (h.bot - h.top)));
        const k = { t: snap(tOf(x), e.altKey), v, curve: 'linear' };
        trk.keys.push(k);
        trk.keys.sort((a, b) => a.t - b.t);
        selection = { kind: 'key', trackId: trk.id, keyIndex: trk.keys.indexOf(k) };
        commit();
        refreshInspector();
      } else if (trk) {
        /* Clicking on the empty strip selects the part: paste and split there.
           Dragging on the clip strip initiates box selection (with Ctrl/Shift
           adding it to the existing selection). */
        const keep = additive ? pickedClips().map((p) => ({ trackId: p.trk.id, clipId: p.clip.id })) : [];
        if (!additive) multi = [];
        selection = { kind: 'track', trackId: trk.id };
        if (h.kind === 'track') drag = { kind: 'marquee', x0: x, y0: y, x1: x, y1: y, keep };
      } else {
        multi = [];
        selection = null;
      }
      if (h.kind === 'key') multi = [];
      // The auditor must show the selection: if the selection has changed, only the auditor is refreshed
      if (JSON.stringify(selection) !== before) {
        refreshInspector();
        refreshHeads();
      }
      draw();
    });

    /* The wheel zooms (Ctrl) or pans. Moment under the cursor
       zoomed in to remain stationary; otherwise zoom in
       It misses where the user is looking. Shift or horizontal wheel
       shifts in time; flat wheel page (if there is a lot of ribbon area)
       It is left to slide. */
    cv.addEventListener('wheel', (e) => {
      const cfg = tlCfg();
      const r = cv.getBoundingClientRect();
      const x = e.clientX - r.left;
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        zoomBy(e.deltaY < 0 ? 1.15 : 1 / 1.15, x);
        return;
      }
      const dx = e.shiftKey ? e.deltaY : e.deltaX;
      if (!dx) return;
      e.preventDefault();
      cfg.scroll = Math.max(0, view().scroll + dx / view().zoom);
      draw();
    }, { passive: false });

    bindWindowOnce();
  }

  /* Window listeners ONCE (#636). Each time the panel is drawn, the canvas
     reconnecting; these accumulated each time they were added —
     measured: 1 to 11 in ten redraws. Holders module status
     It reads (canvas, move, drag), so one copy is enough for them all. */
  let windowBound = false;

  function bindWindowOnce() {
    if (windowBound) return;
    windowBound = true;

    window.addEventListener('mousemove', (e) => {
      if (!drag || !canvas || !canvas.isConnected) return;
      const r = canvas.getBoundingClientRect();
      const x = e.clientX - r.left;
      const y = e.clientY - r.top;
      const tl = transport.tl;
      if (drag.kind === 'scrub') {
        transport.seek(snap(tOf(x), e.altKey));
        applyClipsAt(transport.time);
        reanchor();
      } else if (drag.kind === 'loopL' || drag.kind === 'loopR' || drag.kind === 'loopMove') {
        const len = drag.e0 - drag.s0;
        if (drag.kind === 'loopL') {
          tl.loop.start = Math.max(0, Math.min(snap(tOf(x), e.altKey), tl.loop.end - 0.05));
        } else if (drag.kind === 'loopR') {
          tl.loop.end = Math.max(snap(tOf(x), e.altKey), tl.loop.start + 0.05);
        } else {
          const ns = Math.max(0, snap(drag.s0 + tOf(x) - drag.t0, e.altKey));
          tl.loop.start = ns;
          tl.loop.end = ns + len;
        }
        drag.moved = true;
      } else if (drag.kind === 'loopNew') {
        const a = snap(tOf(x), e.altKey);
        if (Math.abs(a - drag.t0) > 0.01) {
          tl.loop = { enabled: true, start: Math.max(0, Math.min(a, drag.t0)), end: Math.max(a, drag.t0) };
          drag.moved = true;
        }
      } else if (drag.kind === 'marker') {
        // Don't let the little jitter turn clicking into dragging
        if (!drag.moved && Math.abs(x - drag.x0) < 3) return;
        drag.marker.t = snap(drag.mt0 + tOf(x) - drag.t0, e.altKey);
        drag.moved = true;
      } else if (drag.kind === 'tempo') {
        if (!drag.moved && Math.abs(x - drag.x0) < 3) return;
        /* The capture grid is from the map installed WITHOUT the drifting change:
           The change fits into the line of the tempo that preceded it. own
           map, the grid would shift with it at every step (in practice
           It sat at 10.67 instead of 10). He stays among his neighbors. */
        const raw = Math.max(0, drag.tt0 + tOf(x) - drag.t0);
        const c = tlCfg();
        const t = e.altKey ? raw : TL().snapSeconds(drag.grid, raw, c.snap, c.fps);
        tl.tempo = TL().makeTempoMap(TE().moveTempoChange(drag.base, drag.index, t));
        drag.moved = true;
      } else if (drag.kind === 'marquee') {
        drag.x1 = x;
        drag.y1 = y;
        if (Math.abs(x - drag.x0) + Math.abs(y - drag.y0) > 4) drag.moved = true;
      } else if (drag.kind === 'fade') {
        const trk = trackById(drag.trackId);
        const c = drag.clip;
        if (!trk || !trk.clips || trk.clips.indexOf(c) < 0) { drag = null; return; }
        c.fade = Math.round(Math.max(0, Math.min(c.dur, tOf(x) - c.start)) * 100) / 100;
        drag.moved = true;
      } else if (drag.kind === 'move' && drag.group) {
        // Group: relative to primary capture, all the same shift; none of them go to the left of zero
        const want = snap(drag.start0 + tOf(x) - drag.t0, e.altKey) - drag.start0;
        const d = TE().groupDelta(drag.group.map((g) => g.start0), want);
        const touched = new Set();
        for (const g of drag.group) {
          g.clip.start = g.start0 + d;
          touched.add(g.trackId);
        }
        touched.forEach((id) => TE().sortClips(trackById(id)));
        drag.moved = true;
      } else if (drag.kind === 'key') {
        const trk = trackById(drag.trackId);
        const k = drag.key;
        if (!trk || !trk.keys || trk.keys.indexOf(k) < 0) { drag = null; return; }
        k.t = snap(tOf(x), e.altKey);
        k.v = Math.max(0, Math.min(1, (drag.bot - y) / (drag.bot - drag.top)));
        /* In-place sorting: `sortKeys` sets new objects and drags
           The identity of the key was lost. */
        trk.keys.sort((a, b) => a.t - b.t);
        if (selection && selection.kind === 'key') selection.keyIndex = trk.keys.indexOf(k);
        drag.moved = true;
      } else if (drag.clip) {
        const trk = trackById(drag.trackId);
        const c = drag.clip;
        if (!trk || !trk.clips || trk.clips.indexOf(c) < 0) { drag = null; return; }
        const delta = tOf(x) - drag.t0;
        if (drag.kind === 'move') {
          c.start = snap(drag.start0 + delta, e.altKey);
        } else if (drag.kind === 'trimL') {
          const ns = snap(drag.start0 + delta, e.altKey);
          const end = drag.start0 + drag.dur0;
          c.start = Math.min(ns, end - 0.05);
          c.dur = end - c.start;
        } else {
          c.dur = Math.max(0.05, snap(drag.start0 + drag.dur0 + delta, e.altKey) - c.start);
        }
        TE().sortClips(trk);
        drag.moved = true;
      }
      draw();
    });

    window.addEventListener('mouseup', () => {
      if (!drag) return;
      const d = drag;
      drag = null;
      if (d.kind === 'scrub') return;
      if (d.kind === 'select') {
        refreshInspector();
        draw();
        return;
      }
      if (d.kind === 'marquee') {
        if (d.moved && canvas) {
          const i0 = Math.floor((Math.min(d.y0, d.y1) - RULER_H) / TRACK_H);
          const i1 = Math.floor((Math.max(d.y0, d.y1) - RULER_H) / TRACK_H);
          const found = TE().clipsInRect(transport.tl, tOf(Math.min(d.x0, d.x1)), tOf(Math.max(d.x0, d.x1)), i0, i1);
          const refs = d.keep.slice();
          for (const f of found) if (!refs.some((r) => r.clipId === f.clipId)) refs.push(f);
          if (refs.length) setMulti(refs);
          refreshInspector();
          refreshHeads();
        }
        draw();
        return;
      }
      if (d.kind === 'tempo') {
        if (d.moved) commit();
        refreshInspector();
        draw();
        return;
      }
      if (d.kind === 'marker') {
        if (!d.moved) {
          // Click: go to sign
          seek(d.marker.t);
          applyClipsAt(transport.time);
          draw();
          return;
        }
        transport.tl.markers.sort((a, b) => a.t - b.t);
      }
      if ((d.kind === 'loopL' || d.kind === 'loopR' || d.kind === 'loopMove' || d.kind === 'loopNew') && !d.moved) return;
      // However, the clip that was clicked and released did not change: the step is not added to the history (if the commit is the same, it is not added)
      commit();
      if (d.kind.indexOf('loop') === 0) {
        reanchor();
        refreshMore();
      }
      if (d.kind === 'marker') refreshMore();
      /* The inspector should show the selected item. First rebuild the canvas alone
         was being drawn: clicking on the clip selects it but the inspector says "A clip
         He kept saying "choose". */
      refreshInspector();
    });
  }

  /* The ONLY door that changes transport status. Get the transport() object and
     Calling play() directly does not refresh the anchor; panel buttons reanchor()
     It works because it calls but MIDI/OSC mappings and anything else programmatic
     the caller would break silently: the playhead would remain in place,
     visualizers would continue to look at the old anchor. */
  function play() {
    ensureTransport().play();
    reanchor();
    start();
  }
  function pause() {
    syncTransportFromAnchor();
    ensureTransport().pause();
    reanchor();
  }
  function stop() {
    ensureTransport().stop();
    lastAppliedClip.clear();
    reanchor();
  }
  function seek(t) {
    ensureTransport().seek(t);
    reanchor();
  }

  // --------------------------------------------------------------------------
  // Keyboard (#636). Only when the editor is in focus and in a text field
  // when not typing: No space should be displayed when typing name in inspector, Delete clip
  // should not delete. General shortcuts (Ctrl+K search, Esc) remain untouched.
  // --------------------------------------------------------------------------
  const SHORTCUTS = [
    ['Gap', 'Play / pause'],
    ['Home / End', 'To start / to end'],
    ['← →', 'Move the selected clip, or the playhead, one grid step (Alt: one frame)'],
    ['Ctrl+Z / Ctrl+Y', 'Undo / redo'],
    ['Ctrl+D', 'Duplicate'],
    ['S', 'Split at the playhead'],
    ['Ctrl+C / Ctrl+V', 'Copy / paste at the playhead'],
    ['Del', 'Delete'],
    ['+ / − / 0', 'Zoom in / zoom out / fit all'],
    ['M', 'Marker at the playhead'],
    ['L', 'Loop on / off'],
    ['Ctrl/Shift+click', 'Add the clip to / remove it from the selection'],
    ['Drag on an empty lane', 'Box select'],
    ['Ctrl+A', 'Select all clips'],
    ['Shift+drag on the ruler', 'Draw a loop region; drag the brace’s edges or middle'],
    ['Top-left corner of a clip', 'Drag the transition length'],
    ['F / Esc', 'Open / close full window'],
  ];

  function onEditorKey(e) {
    const tg = e.target;
    const tag = tg && tg.tagName ? tg.tagName.toLowerCase() : '';
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || (tg && tg.isContentEditable)) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key;
    let done = true;
    if (k === ' ' || k === 'Spacebar') togglePlay();
    else if (k === 'Home') { seek(0); applyClipsAt(0); draw(); }
    else if (k === 'End') { seek(TL().timelineLength(ensureTransport().tl)); draw(); }
    else if (mod && (k === 'z' || k === 'Z') && !e.shiftKey) undo();
    else if (mod && ((k === 'z' || k === 'Z') && e.shiftKey || k === 'y' || k === 'Y')) redo();
    else if (mod && (k === 'd' || k === 'D')) { if (duplicateSelection()) refreshAll(); }
    else if (mod && (k === 'c' || k === 'C')) copySelection();
    else if (mod && (k === 'v' || k === 'V')) { if (pasteAtPlayhead()) refreshAll(); }
    else if (!mod && (k === 's' || k === 'S')) { if (splitAtPlayhead()) refreshAll(); }
    else if (k === 'Delete' || k === 'Backspace') { if (deleteSelection()) refreshAll(); }
    else if (k === 'ArrowLeft' || k === 'ArrowRight') { nudge(k === 'ArrowLeft' ? -1 : 1, e.altKey); refreshInspector(); }
    else if (!mod && (k === '+' || k === '=')) zoomBy(1.25);
    else if (!mod && (k === '-' || k === '_')) zoomBy(1 / 1.25);
    else if (!mod && k === '0') fitAll();
    else if (!mod && (k === 'm' || k === 'M')) { addMarkerAtPlayhead(); refreshAll(); }
    else if (!mod && (k === 'l' || k === 'L')) { toggleLoop(); refreshToolbar(); }
    else if (mod && (k === 'a' || k === 'A')) { if (selectAllClips()) refreshAll(); }
    else if (!mod && (k === 'f' || k === 'F')) setFull(!fullWin);
    // Esc only here when right in the window; if not, it is left to general Esc
    else if (k === 'Escape' && fullWin) setFull(false);
    else done = false;
    if (done) {
      e.preventDefault();
      e.stopPropagation();
    }
  }

  const api = {
    panel,
    start,
    play,
    pause,
    stop,
    seek,
    transport: () => syncTransportFromAnchor(),
    anchor: () => clockAnchor || (window.SVShowClock ? window.SVShowClock.anchorFrom(syncTransportFromAnchor(), Date.now(), syncTransportFromAnchor().tl && syncTransportFromAnchor().tl.loop) : null),
    /* For self-testing and external inspection: being able to continue transportation without opening the panel. */
    _draw: () => draw(),
    // Editing actions (MIDI/OSC and tests the same way)
    undo,
    redo,
    split: splitAtPlayhead,
    duplicate: duplicateSelection,
    remove: deleteSelection,
    fit: fitAll,
    toggleLoop,
    selectAll: selectAllClips,
    full: (v) => setFull(v == null ? !fullWin : v),
    _select: (s) => { selection = s; multi = []; },
    _selection: () => selection,
    _multi: () => multi.slice(),
    _full: () => fullWin,
    _clipLabel: clipLabel,
    _refOptions: refOptions,
    _key: onEditorKey,
  };

  if (typeof window !== 'undefined') window.SVTimelinePanel = api;

  // --------------------------------------------------------------------------
  // Panel interface
  // --------------------------------------------------------------------------
  let toolbarRefs = null;
  let headsBox = null;
  let inspectorBox = null;
  let moreBox = null;

  function refreshMore() {
    if (!moreBox || !moreBox.isConnected) return;
    const next = moreSettings();
    moreBox.replaceWith(next);
    moreBox = next;
  }

  function panel() {
    const p = P();
    const el = p.el;
    const cfg = tlCfg();
    /* The configuration may have changed externally when the panel was redrawn
       (scene applied, settings file loaded). Refresh the model; the past too
       If it doesn't match the configuration, it starts with a new base. */
    invalidateModel();
    syncLaneH();
    const tl = ensureTransport().tl;
    history_().sync(TE().snapshot(cfg));
    if (selection && !selTrack()) selection = null;
    const host = el('div', { class: 'tl-panel' + (fullWin ? ' tl-full' : '') });
    hostEl = host;

    // --- On switch ---
    host.appendChild(
      p.row(
        'Enable Timeline',
        (() => {
          const box = el('input', { type: 'checkbox' });
          box.checked = !!cfg.enabled;
          box.addEventListener('change', () => {
            cfg.enabled = box.checked;
            if (!box.checked) {
              ensureTransport().pause();
              reanchor();
            }
            p.apply();
          });
          return el('label', { class: 'switch' }, [box, el('span', { class: 'track' })]);
        })()
      )
    );

    if (!cfg.enabled) {
      host.appendChild(
        el('div', {
          class: 'ctrl settings-io-note',
          text: 'The timeline is off. Turn it on and the playhead drives every visualizer screen together.',
        })
      );
      return host;
    }

    /* Automatic VJ also changes scene; when both are on at the same time
       They take it from each other. */
    const av = p.cfg().autovj;
    if (av && av.enabled && (av.source === 'scenes' || av.source === 'all')) {
      host.appendChild(
        el('div', {
          class: 'ctrl settings-io-note warn',
          text: 'Auto VJ changes scenes too. With both running they take the scene from each other; turning one off, or setting Auto VJ\'s source to Color Presets, is more predictable.',
        })
      );
    }

    host.appendChild(toolbar());

    // --- Editor: titles + canvas, size adjustable ---
    const cv = el('canvas', { class: 'tl-canvas' });
    headsBox = heads();
    const body = el('div', { class: 'tl-body' }, [headsBox, el('div', { class: 'tl-canvas-wrap' }, [cv])]);
    /* Height: if the user adjusted it from the handle; or by parts (at least
       three stripes, default at most) — blank below a two-part chart
       Don't leave any space. */
    const fit = RULER_H + Math.max(3, tl.tracks.length) * TRACK_H + 14;
    body.style.height = Math.max(120, Math.min(1200, Number(cfg.editorHeight) || Math.min(BODY_H + 140, fit))) + 'px';
    // The size given by the user is stored (browser's size handle)
    if (typeof ResizeObserver === 'function') {
      let last = 0;
      const ro = new ResizeObserver(() => {
        if (!body.isConnected) { ro.disconnect(); return; }
        // Right at the window, the height comes from the window; should not be stored as the user's height
        if (fullWin) { last = 0; draw(); return; }
        const hh = Math.round(body.getBoundingClientRect().height);
        if (!last) { last = hh; return; }
        if (Math.abs(hh - last) > 2) { last = hh; cfg.editorHeight = hh; draw(); }
      });
      ro.observe(body);
    }
    const editor = el('div', { class: 'tl-editor', tabindex: '0', 'aria-label': 'Timeline editor' }, [body]);
    editor.addEventListener('keydown', onEditorKey);
    editor.addEventListener('focus', () => { editorFocus = true; });
    // Loss of removed editor in redraw is not considered as loss of focus
    editor.addEventListener('blur', () => setTimeout(() => { if (editor.isConnected) editorFocus = false; }, 0));
    host.appendChild(editor);
    if (editorFocus) setTimeout(() => { if (editor.isConnected && editor.focus) editor.focus({ preventScroll: true }); }, 0);
    /* bindCanvas after the panel is placed: canvas has not entered the DOM yet
       clientWidth would return 0 and the first drawing would remain empty. With timer,
       not with requestAnimationFrame: background window not getting frame,
       canvas not connecting at all and mouse events to old (dismantled) canvas
       was looking (#636). */
    setTimeout(() => {
      bindCanvas(cv);
      draw();
      start();
    });

    /* TELL me what to do on the blank chart. First just an empty ruler
       appeared and the user was getting stuck there. */
    if (!tl.tracks.length) {
      host.appendChild(
        el('div', {
          class: 'ctrl settings-io-note',
          text: '1) Add a “Clip Track”. 2) Double-click its lane, or use “Clip at Playhead”, to place a clip. 3) Click the clip and choose which scene it plays.',
        })
      );
    } else if (tl.tracks.some((t) => t.kind === 'clip' && !t.clips.length)) {
      host.appendChild(
        el('div', {
          class: 'ctrl settings-io-note',
          text: 'This track is empty. Double-click its lane, or use “Clip at Playhead”, then click the clip and choose its scene.',
        })
      );
    }

    // --- Eklemeler ---
    const addBtn = (text, title, fn) => {
      const [ico, txt] = Array.isArray(text) ? text : ['', text];
      const b = el('button', { class: 'btn small', type: 'button', icon: ico, text: txt, title });
      b.addEventListener('click', fn);
      return b;
    };
    host.appendChild(
      el('div', { class: 'tl-actions' }, [
        addBtn(['plus', 'Clip Track'], 'A track for scene, template or color clips', () => {
          const t = TL().makeTrack({ kind: 'clip', name: tt('Track') + ' ' + (tl.tracks.length + 1) });
          tl.tracks.push(t);
          selection = { kind: 'track', trackId: t.id };
          commit();
          p.rerender();
        }),
        addBtn(['plus', 'Automation Track'], 'A curve that moves a setting over time', () => {
          const t = TL().makeTrack({ kind: 'automation', name: tt('Automation') + ' ' + (tl.tracks.length + 1) });
          tl.tracks.push(t);
          selection = { kind: 'track', trackId: t.id };
          commit();
          p.rerender();
        }),
        addBtn(['plus', 'Clip at Playhead'], 'At the playhead, on the selected (or first) clip track', () => {
          const trk = targetClipTrack();
          if (trk.locked) {
            p.toast('The track is locked.', 'warn');
            return;
          }
          addClipAt(trk, snap(ensureTransport().time, false));
          p.rerender();
        }),
        addBtn(['plus', 'Marker at Playhead'], 'A named marker at the playhead (M)', () => {
          addMarkerAtPlayhead();
          p.rerender();
        }),
      ])
    );

    // --- Selected item ---
    inspectorBox = inspector();
    host.appendChild(inspectorBox);

    // --- Settings that change infrequently ---
    moreBox = moreSettings();
    host.appendChild(moreBox);

    return host;
  }

  // --------------------------------------------------------------------------
  // toolbar
  // --------------------------------------------------------------------------
  function toolbar() {
    const p = P();
    const el = p.el;
    const cfg = tlCfg();
    const tl = ensureTransport().tl;
    const btn = (text, title, fn, cls) => {
      const [ico, txt] = Array.isArray(text) ? text : ['', text];
      const b = el('button', { class: 'btn tl-btn' + (cls ? ' ' + cls : ''), type: 'button', icon: ico, text: txt, title });
      b._ico = ico;
      b.addEventListener('click', fn);
      return b;
    };
    const group = (kids, cls) => el('div', { class: 'tl-group' + (cls ? ' ' + cls : '') }, kids);

    const playBtn = btn(['play'], 'Play / pause (Space)', () => togglePlay(), 'tl-play');
    const timeLabel = el('span', { class: 'tl-time', text: fmtClock(0) });
    const barLabel = el('span', { class: 'tl-bars', text: '1.1' });
    const loopBtn = btn(['loop'], 'Loop (L). With no region yet, uses the selected clip’s range or four bars from the playhead', () => { toggleLoop(); refreshToolbar(); });
    const followBtn = btn(['follow'], 'Follow the playhead while playing', () => {
      cfg.followPlayhead = cfg.followPlayhead === false;
      p.push(true);
      refreshToolbar();
    });
    const undoBtn = btn(['undo'], 'Undo (Ctrl+Z)', () => undo());
    const fullBtn = btn(['fullscreen'], 'Full window (F). Esc closes it', () => setFull(!fullWin));
    const redoBtn = btn(['redo'], 'Redo (Ctrl+Y)', () => redo());
    const head0 = TE().tempoList(tl.tempo)[tempoAtHead()];
    const bpmIn = numInput(head0.bpm, 1, 999, 0.1, (v) => {
      applyTempo(TE().setTempo(ensureTransport().tl.tempo, tempoAtHead(), { bpm: v }));
    }, 'tl-num-sm');
    const bpbIn = numInput(head0.beatsPerBar, 1, 16, 1, (v) => {
      applyTempo(TE().setTempo(ensureTransport().tl.tempo, tempoAtHead(), { beatsPerBar: v }));
    }, 'tl-num-xs');

    const bar = el('div', { class: 'tl-toolbar' }, [
      group([
        btn(['prev'], 'Previous marker', () => {
          const m = TL().markerBefore(ensureTransport().tl, transport.time);
          seek(m ? m.t : 0);
          applyClipsAt(transport.time);
          draw();
        }),
        btn(['stop'], 'Stop and return to start', () => { stop(); draw(); refreshToolbar(); }),
        playBtn,
        btn(['next'], 'Next marker', () => {
          const m = TL().markerAfter(ensureTransport().tl, transport.time);
          if (m) seek(m.t);
          applyClipsAt(transport.time);
          draw();
        }),
      ]),
      el('div', { class: 'tl-clock', title: 'Time · bar.beat' }, [timeLabel, barLabel]),
      /* The tempo in the playhead. I always edit the first entry first and
         was replacing the list with a single entry: from a demo file
         tempo changes were silently fading away. Changes are in the ruler (♩). */
      group([
        el('span', { class: 'tl-lbl', text: 'BPM', title: 'Tempo at the playhead. Tempo changes are on the ruler (♩)' }),
        bpmIn,
        el('span', { class: 'tl-lbl', text: '/' }),
        bpbIn,
        btn(['plus', '♩'], 'Tempo change at the playhead', () => addTempoAtHead()),
      ]),
      group([
        el('span', { class: 'tl-lbl', icon: 'magnet', title: 'Snap. Hold Alt while dragging to suspend it' }),
        select(
          [['off', 'Off'], ['bar', 'Bars'], ['beat', 'Beats'], ['half', 'Half Beat'], ['quarter', 'Quarter Beat'], ['frame', 'Square']],
          cfg.snap,
          (v) => { cfg.snap = v; p.push(true); }
        ),
      ]),
      group([loopBtn, followBtn]),
      group([
        btn('−', 'Zoom out (−)', () => zoomBy(1 / 1.25)),
        btn('+', 'Zoom in (+)', () => zoomBy(1.25)),
        btn(['fit'], 'Fit all (0)', () => fitAll()),
        btn(['lanes-less'], 'Shorter lanes', () => laneBy(-8)),
        btn(['lanes-more'], 'Taller lanes (uses the room in full window)', () => laneBy(8)),
        fullBtn,
      ]),
      group([undoBtn, redoBtn]),
    ]);

    toolbarRefs = { playBtn, loopBtn, followBtn, undoBtn, redoBtn, fullBtn, timeLabel, barLabel, bpmIn, bpbIn };
    refreshToolbar();

    /* Clock and play button on its own timer: drawing cycle alone
       It works while playing, but it should also be read while dragging. */
    const tick = setInterval(() => {
      if (!timeLabel.isConnected) {
        clearInterval(tick);
        return;
      }
      const tr = syncTransportFromAnchor();
      timeLabel.textContent = fmtClock(tr.time);
      const b = tr.bars();
      barLabel.textContent = b.bar + '.' + b.beat;
      showHeadTempo();
      const want = tr.playing ? 'pause' : 'play';
      if (playBtn._ico !== want) {
        playBtn._ico = want;
        if (window.SVIcons && playBtn.nodeType === 1) window.SVIcons.set(playBtn, want, '');
        playBtn.classList.toggle('on', tr.playing);
      }
    }, 100);
    return bar;
  }

  function refreshToolbar() {
    const r = toolbarRefs;
    if (!r || !r.playBtn.isConnected) return;
    const tl = ensureTransport().tl;
    const cfg = tlCfg();
    const on = (b, v) => { if (b.classList) b.classList.toggle('on', !!v); };
    on(r.loopBtn, tl.loop.enabled);
    on(r.followBtn, cfg.followPlayhead !== false);
    on(r.fullBtn, fullWin);
    r.undoBtn.disabled = !history_().canUndo();
    r.redoBtn.disabled = !history_().canRedo();
    showHeadTempo();
  }

  /* BPM in the header indicates the tempo in the head: the head is recording a tempo change.
     As time passes, the value also changes. While the user is typing in the field, it is not touched. */
  function showHeadTempo() {
    const r = toolbarRefs;
    if (!r || !r.bpmIn) return;
    const e = TE().tempoList(ensureTransport().tl.tempo)[tempoAtHead()];
    const busy = (n) => typeof document !== 'undefined' && document.activeElement === n;
    const bpm = String(Math.round(e.bpm * 1000) / 1000);
    const bpb = String(e.beatsPerBar);
    if (!busy(r.bpmIn) && r.bpmIn.value !== bpm) r.bpmIn.value = bpm;
    if (!busy(r.bpbIn) && r.bpbIn.value !== bpb) r.bpbIn.value = bpb;
  }

  // --------------------------------------------------------------------------
  // Track titles — flush with strips
  // --------------------------------------------------------------------------
  function heads() {
    const p = P();
    const el = p.el;
    const tl = ensureTransport().tl;
    const box = el('div', { class: 'tl-heads' });
    box.appendChild(el('div', { class: 'tl-head-ruler', text: tl.tracks.length ? tt('Tracks') : '' }));
    tl.tracks.forEach((trk) => {
      const picked = selection && selection.trackId === trk.id;
      const color = el('input', { class: 'tl-swatch', type: 'color', title: 'Track color', value: trk.color || (trk.kind === 'clip' ? '#4f8cff' : '#e11d2a') });
      color.addEventListener('change', () => { trk.color = color.value; commit(); draw(); });
      const name = el('input', { class: 'txt tl-trackname', type: 'text', value: trk.name, title: trk.name });
      name.addEventListener('change', () => {
        trk.name = name.value.trim() || trk.name;
        commit();
        refreshInspector();
      });
      const tog = (text, title, key, cls) => {
        const [ico, txt] = Array.isArray(text) ? text : ['', text];
        const b = el('button', { class: 'tl-tog ' + cls + (trk[key] ? ' on' : ''), type: 'button', icon: ico, text: txt, title, 'aria-pressed': trk[key] ? 'true' : 'false' });
        b.addEventListener('click', (e) => {
          e.stopPropagation();
          trk[key] = !trk[key];
          commit();
          refreshHeads();
          draw();
        });
        return b;
      };
      const head = el('div', { class: 'tl-head' + (picked ? ' sel' : '') + (trk.kind === 'automation' ? ' auto' : '') }, [
        color,
        el('span', { class: 'tl-kind', icon: trk.kind === 'clip' ? 'clapper' : 'wave', title: trk.kind === 'clip' ? 'Clip track' : 'Automation track' }),
        name,
        tog('M', 'Mute', 'muted', 'm'),
        tog('S', 'Solo: only soloed tracks play', 'solo', 's'),
        tog(['lock'], 'Lock: cannot be moved or deleted', 'locked', 'l'),
      ]);
      head.style.height = TRACK_H + 'px';
      // Clicking on the empty part of the title selects the track (track settings in the inspector)
      head.addEventListener('mousedown', (e) => {
        const tag = e.target && e.target.tagName ? e.target.tagName.toLowerCase() : '';
        if (tag === 'input' || tag === 'button') return;
        selection = { kind: 'track', trackId: trk.id };
        refreshHeads();
        refreshInspector();
        draw();
      });
      box.appendChild(head);
    });
    return box;
  }

  function refreshHeads() {
    if (!headsBox || !headsBox.isConnected) return;
    const next = heads();
    headsBox.replaceWith(next);
    headsBox = next;
  }

  function numInput(value, min, max, step, onChange, cls) {
    const el = P().el;
    const i = el('input', { class: 'num tl-num' + (cls ? ' ' + cls : ''), type: 'number', min: String(min), max: String(max), step: String(step) });
    i.value = String(Math.round(value * 1000) / 1000);
    i.addEventListener('change', () => {
      const v = Number(i.value);
      if (!isFinite(v)) {
        i.value = String(value);
        return;
      }
      onChange(Math.max(min, Math.min(max, v)));
    });
    return i;
  }

  function select(pairs, value, onChange) {
    const el = P().el;
    const s = el('select', { class: 'sel' });
    for (const [v, label, raw] of pairs) {
      const o = el('option', { value: v, translate: typeof raw !== 'undefined' && raw ? 'no' : 'yes', text: label });
      if (v === value) o.selected = true;
      s.appendChild(o);
    }
    s.addEventListener('change', () => onChange(s.value));
    return s;
  }

  // --------------------------------------------------------------------------
  // Inspector — selected clip, keyframe, or track
  // --------------------------------------------------------------------------
  /* Only the inspector box is being refreshed: drawing the whole panel also creates the canvas
     rebuilds, the second click of a double click also moves to the new canvas
     would fall. */
  function refreshInspector() {
    refreshToolbar();
    if (!inspectorBox || !inspectorBox.isConnected) return;
    const next = inspector();
    inspectorBox.replaceWith(next);
    inspectorBox = next;
  }

  function inspector() {
    const p = P();
    const el = p.el;
    const box = el('div', { class: 'tl-inspector' });
    // Tempo change (#636): ♩ tag on ruler
    if (selection && selection.kind === 'tempo') {
      const list = TE().tempoList(ensureTransport().tl.tempo);
      const i = selection.index;
      const e = list[i];
      if (e && i > 0) {
        const tact = (text, title, fn, cls) => {
          const [ico, txt] = Array.isArray(text) ? text : ['', text];
          const b = el('button', { class: 'btn small' + (cls ? ' ' + cls : ''), type: 'button', icon: ico, text: txt, title });
          b.addEventListener('click', fn);
          return b;
        };
        box.appendChild(el('div', { class: 'tl-insp-head', text: '♩ ' + tt('Tempo change') + ' · ' + fmtTime(e.t) }));
        const tg = el('div', { class: 'tl-insp-grid' });
        box.appendChild(tg);
        tg.appendChild(p.row('Time (s)', numInput(e.t, 0, 1e6, 0.01, (v) => applyTempo(TE().moveTempoChange(list, i, v), i))));
        tg.appendChild(p.row('BPM', numInput(e.bpm, 1, 999, 0.1, (v) => applyTempo(TE().setTempo(list, i, { bpm: v }), i))));
        tg.appendChild(p.row('Beats Per Bar', numInput(e.beatsPerBar, 1, 16, 1, (v) => applyTempo(TE().setTempo(list, i, { beatsPerBar: v }), i))));
        box.appendChild(el('div', { class: 'ctrl settings-io-note', text: 'Bars from here on are counted at this tempo. You can also drag the tag on the ruler.' }));
        box.appendChild(el('div', { class: 'tl-actions' }, [
          tact(['play', 'Go'], 'Move the playhead here', () => { seek(e.t); applyClipsAt(ensureTransport().time); draw(); }),
          tact(['trash', 'Delete'], 'Delete the tempo change (Del)', () => { deleteSelection(); }, 'danger'),
        ]));
        return box;
      }
      selection = null;
    }
    const trk = selTrack();
    if (!selection || !trk) {
      box.appendChild(el('div', { class: 'ctrl settings-io-note', text: 'Select a clip, keyframe or track. Click the editor to use the shortcuts.' }));
      box.appendChild(shortcutHelp());
      return box;
    }
    const grid = el('div', { class: 'tl-insp-grid' });
    box.appendChild(grid);
    const act = (text, title, fn, cls) => {
      const [ico, txt] = Array.isArray(text) ? text : ['', text];
      const b = el('button', { class: 'btn small' + (cls ? ' ' + cls : ''), type: 'button', icon: ico, text: txt, title });
      b.addEventListener('click', fn);
      return b;
    };

    /* Multiple selection: number, common actions and color/toggle all at once.
       Individual fields (name, source, start) are meaningless in the group. */
    if (multi.length > 1) {
      const picked = pickedClips();
      box.insertBefore(el('div', { class: 'tl-insp-head', text: picked.length + ' ' + tt('clips selected') }), grid);
      const col = el('input', { class: 'tl-swatch big', type: 'color', value: TE().clipColor(picked[0].clip, picked[0].trk) });
      col.addEventListener('change', () => { picked.forEach((q) => { if (!q.trk.locked) q.clip.color = col.value; }); commit(); draw(); });
      grid.appendChild(p.row('Color (all)', col));
      grid.appendChild(p.row('Transition (s, all)', numInput(picked[0].clip.fade, 0, 30, 0.05, (v) => { picked.forEach((q) => { if (!q.trk.locked) q.clip.fade = Math.min(v, q.clip.dur); }); commit(); draw(); })));
      box.appendChild(el('div', { class: 'tl-actions' }, [
        act(['copy', 'Duplicate'], 'Duplicate the group right after itself (Ctrl+D)', () => { if (duplicateSelection()) refreshAll(); }),
        act(['copy', 'Copy'], 'Copy the group (Ctrl+C); Ctrl+V pastes it at the playhead', () => copySelection()),
        act(['x', 'Clear Selection'], 'Back to a single selection', () => { multi = []; refreshAll(); }),
        act(['trash', 'Delete'], 'Delete the selected clips (Del)', () => { if (deleteSelection()) refreshAll(); }, 'danger'),
      ]));
      return box;
    }

    if (selection.kind === 'clip') {
      const c = selClip();
      if (!c) return box;
      box.insertBefore(el('div', { class: 'tl-insp-head', icon: TYPE_ICONS[c.type], text: clipLabel(c) }), grid);
      grid.appendChild(p.row('Clip Name', textInput(c.name, (v) => { c.name = v; commit(); draw(); })));
      grid.appendChild(
        p.row('Type', select(
          [['scene', 'Scene'], ['preset', 'Preset'], ['palette', 'Color Preset'], ['video', 'Video'], ['image', 'Image'], ['shader', 'Shader'], ['action', 'Action']],
          c.type,
          /* When the genre changes, the source list also changes; redraw. old
             clear the source, or the scene ID remains in the template area. */
          (v) => { c.type = v; c.ref = ''; commit(); refreshInspector(); draw(); }
        ))
      );
      const dp = window.SVClipDeckPanel;
      const media = c.type === 'video' || c.type === 'image' || c.type === 'shader';
      if (media && dp && dp.mediaPicker && dp.targetOptions) {
        /* The media clip uses the SAME selector and target list as the deck's slot.
           using: two copies would diverge over time. */
        const tNow = dp.resolveTarget(c.type, c.target);
        const save = (patch) => { Object.assign(c, patch); commit(); refreshInspector(); draw(); };
        grid.appendChild(p.row('Source', dp.mediaPicker(c, tNow, save)));
        const tOpts = dp.targetOptions(c.type);
        if (tOpts.length) grid.appendChild(p.row('Target', select(tOpts, tNow, (v) => save({ target: v }))));
      } else {
        grid.appendChild(p.row('Source', refPicker(c.type, c.ref, (v) => { c.ref = v; commit(); refreshInspector(); draw(); })));
      }
      grid.appendChild(p.row('Start (s)', numInput(c.start, 0, 1e6, 0.01, (v) => { c.start = v; TE().sortClips(trk); commit(); draw(); })));
      grid.appendChild(p.row('Duration (s)', numInput(c.dur, 0.05, 1e6, 0.01, (v) => { c.dur = v; commit(); draw(); })));
      // 0 = General setting on the pass; also drags from the top left corner of the clip
      grid.appendChild(p.row('Transition (s, 0 = global)', numInput(c.fade, 0, 30, 0.05, (v) => { c.fade = v; commit(); draw(); })));
      grid.appendChild(p.row('Trim In (s)', numInput(c.inPoint, 0, 1e6, 0.01, (v) => { c.inPoint = v; commit(); })));
      grid.appendChild(p.row('Speed', numInput(c.speed, 0.05, 20, 0.01, (v) => { c.speed = v; commit(); })));
      const col = el('input', { class: 'tl-swatch big', type: 'color', value: TE().clipColor(c, trk) });
      col.addEventListener('change', () => { c.color = col.value; commit(); draw(); });
      const colReset = act(['reset'], 'Take the color from the track / type', () => { c.color = ''; commit(); refreshInspector(); draw(); });
      grid.appendChild(p.row('Color', el('div', { class: 'tl-inline' }, [col, colReset])));
      if (media && dp && dp.targetOptions && !dp.targetOptions(c.type).length) {
        box.appendChild(el('div', {
          class: 'ctrl settings-io-note warn',
          text: c.type === 'image'
            ? 'An Image clip replaces the picture of an image object, and there is none yet. Add one under Scene › Image Objects.'
            : 'There is no suitable target for this type.',
        }));
      } else if (c.type === 'action') {
        box.appendChild(el('div', { class: 'ctrl settings-io-note', text: 'An action runs the same action as a MIDI or OSC mapping. Transition settings do not apply to actions.' }));
      }
      box.appendChild(el('div', { class: 'tl-actions' }, [
        act(['scissors', 'Split'], 'Split at the playhead (S)', () => { if (!splitAtPlayhead()) p.toast('The playhead is not inside this clip.', 'warn'); else refreshAll(); }),
        act(['copy', 'Duplicate'], 'A copy right after it (Ctrl+D)', () => { if (duplicateSelection()) refreshAll(); }),
        act(['copy', 'Copy'], 'To the clipboard (Ctrl+C); Ctrl+V pastes at the playhead', () => { copySelection(); p.toast('Clip copied. Ctrl+V pastes it at the playhead.', 'ok'); }),
        act(['trash', 'Delete'], 'Delete (Del)', () => { if (deleteSelection()) refreshAll(); }, 'danger'),
      ]));
      return box;
    }

    if (selection.kind === 'key' && trk.keys) {
      const k = trk.keys[selection.keyIndex];
      if (!k) return box;
      box.insertBefore(el('div', { class: 'tl-insp-head', icon: 'wave', text: trk.name + ' · ' + tt('key') + ' ' + (selection.keyIndex + 1) }), grid);
      grid.appendChild(p.row('Time (s)', numInput(k.t, 0, 1e6, 0.01, (v) => {
        k.t = v;
        trk.keys.sort((a, b) => a.t - b.t);
        selection.keyIndex = trk.keys.indexOf(k);
        commit();
        draw();
      })));
      grid.appendChild(p.row('Value (0..1)', numInput(k.v, 0, 1, 0.001, (v) => { k.v = v; commit(); draw(); })));
      const curves = (window.SVModulation && window.SVModulation.CURVE_IDS) || ['linear'];
      grid.appendChild(p.row('Segment Curve', select(curves.map((cv) => [cv, curveLabel(cv)]), k.curve, (v) => { k.curve = v; commit(); draw(); })));
      box.appendChild(el('div', { class: 'tl-actions' }, [
        act(['trash', 'Delete Keyframe'], 'Delete (Del)', () => { if (deleteSelection()) refreshAll(); }, 'danger'),
      ]));
      return box;
    }

    // Piece
    box.insertBefore(el('div', { class: 'tl-insp-head', icon: trk.kind === 'clip' ? 'clapper' : 'wave', text: trk.name }), grid);
    grid.appendChild(p.row('Track Name', textInput(trk.name, (v) => { trk.name = v || trk.name; commit(); refreshHeads(); })));
    if (trk.kind === 'automation') {
      const target = el('input', { class: 'txt', type: 'text', value: trk.target, placeholder: 'e.g. postfx.0.params.strength' });
      target.addEventListener('change', () => { trk.target = target.value.trim(); commit(); draw(); });
      grid.appendChild(p.row('Target Setting', target));
      grid.appendChild(p.row('Minimum', numInput(trk.min, -1e6, 1e6, 0.01, (v) => { trk.min = v; commit(); })));
      grid.appendChild(p.row('Maximum', numInput(trk.max, -1e6, 1e6, 0.01, (v) => { trk.max = v; commit(); })));
    }
    const i = trackIndex(trk.id);
    const move = (d) => {
      const tl = ensureTransport().tl;
      const j = i + d;
      if (j < 0 || j >= tl.tracks.length) return;
      const [t] = tl.tracks.splice(i, 1);
      tl.tracks.splice(j, 0, t);
      commit();
      p.rerender();
    };
    // The button on the end part in that direction is closed: in the past, nothing happened when pressed
    const edge = (b, d) => {
      const n = ensureTransport().tl.tracks.length;
      if (i + d < 0 || i + d >= n) { b.disabled = true; b.title = d < 0 ? 'Already at the top' : 'Already at the bottom'; }
      return b;
    };
    box.appendChild(el('div', { class: 'tl-actions' }, [
      edge(act(['arrow-up', 'Up'], 'Move the track up', () => move(-1)), -1),
      edge(act(['arrow-down', 'Down'], 'Move the track down', () => move(1)), 1),
      trk.kind === 'clip' ? act(['plus', 'Clip at Playhead'], 'On this track, at the playhead', () => {
        if (trk.locked) { p.toast('The track is locked.', 'warn'); return; }
        addClipAt(trk, snap(ensureTransport().time, false));
        p.rerender();
      }) : null,
      act(['trash', 'Delete Track'], 'The track and everything on it', async () => {
        if (!(await p.confirm('This track and everything on it will be deleted.', { danger: true, okText: 'Delete' }))) return;
        const tl = ensureTransport().tl;
        const at = tl.tracks.findIndex((t) => t.id === trk.id);
        if (at >= 0) tl.tracks.splice(at, 1);
        selection = null;
        commit();
        p.rerender();
      }, 'danger'),
    ]));
    return box;
  }

  function shortcutHelp() {
    const el = P().el;
    const box = el('details', { class: 'tl-keys' });
    box.appendChild(el('summary', { text: 'Keyboard shortcuts' }));
    const list = el('div', { class: 'tl-keys-list' });
    for (const [k, d] of SHORTCUTS) {
      list.appendChild(el('kbd', { text: k }));
      list.appendChild(el('span', { text: d }));
    }
    box.appendChild(list);
    return box;
  }

  function curveLabel(id) {
    const map = {
      linear: 'Linear', exp: 'Exponential', exp3: 'Exponential (cubic)', log: 'Logarithmic',
      scurve: 'S-Curve', ease: 'Eased', abs: 'Absolute',
    };
    return map[id] || id;
  }

  // --------------------------------------------------------------------------
  // source selector
  //
  // Waiting for the user to memorize the scene ID was not usable.
  // Those that exist are listed; If there is none, the panel SAYS this, an empty drop-down list
  // does not leave — the empty list appears to be "broken".
  // --------------------------------------------------------------------------
  function refOptions(type) {
    const cfg = P().cfg();
    if (type === 'scene') {
      return (cfg.scenes || []).map((sc) => [sc.id, sc.name || sc.id, true]);
    }
    if (type === 'preset') {
      const T = window.SVTemplates;
      if (!T) return [];
      return T.TEMPLATES.map((t) => [t.id, tt((t.group ? t.group + ' · ' : '') + t.name), true]);
    }
    if (type === 'palette') {
      const built = (window.SV.GRADIENT_PRESETS || []).map((g) => [g.name, tt(g.name), true]);
      const user = (cfg.userPresets || []).map((g) => [g.name, g.name, true]);
      return built.concat(user);
    }
    // Actions from the deck's list (MIDI/OSC actions, excluding deck actions)
    if (type === 'action') {
      const dp = window.SVClipDeckPanel;
      return dp && dp.refOptions ? dp.refOptions('action') : [];
    }
    return null; // There is no selectable list for this type
  }

  function emptyHint(type) {
    if (type === 'scene') return 'No scenes saved yet. Save one from the Scene section.';
    if (type === 'palette') return 'No color presets yet.';
    return 'There is nothing to pick for this type.';
  }

  function refPicker(type, value, onChange) {
    const el = P().el;
    const opts = refOptions(type);
    if (opts === null) {
      /* Requests video/image/shader file path; list cannot be produced. */
      const i = el('input', { class: 'txt', type: 'text', value: value || '', placeholder: 'file path or id' });
      i.addEventListener('change', () => onChange(i.value.trim()));
      return i;
    }
    if (!opts.length) {
      return el('div', { class: 'ctrl settings-io-note', text: emptyHint(type) });
    }
    const sel = el('select', { class: 'sel' });
    sel.appendChild(el('option', { value: '', text: '— select —' }));
    for (const [v, label, raw] of opts) {
      const o = el('option', { value: v, translate: typeof raw !== 'undefined' && raw ? 'no' : 'yes', text: label });
      if (v === value) o.selected = true;
      sel.appendChild(o);
    }
    sel.addEventListener('change', () => onChange(sel.value));
    return sel;
  }

  function textInput(value, onChange) {
    const i = P().el('input', { class: 'txt', type: 'text', value: value || '' });
    i.addEventListener('change', () => onChange(i.value.trim()));
    return i;
  }

  // --------------------------------------------------------------------------
  // Other settings — folded: ruler, loop borders, marks
  // --------------------------------------------------------------------------
  let moreOpen = false;

  function moreSettings() {
    const p = P();
    const el = p.el;
    const cfg = tlCfg();
    const tl = ensureTransport().tl;
    const box = el('details', { class: 'tl-more' });
    if (moreOpen) box.setAttribute('open', '');
    box.addEventListener('toggle', () => { moreOpen = !!box.open; });
    box.appendChild(el('summary', { text: 'Loop, markers and ruler' }));

    box.appendChild(
      p.row('Ruler', select(
        [['both', 'Time and Bars'], ['time', 'Time Only'], ['bars', 'Bars Only']],
        cfg.ruler,
        (v) => { cfg.ruler = v; p.push(true); draw(); }
      ))
    );

    // --- Loop region ---
    if (tl.loop.enabled && !(tl.loop.end > tl.loop.start)) {
      box.appendChild(el('div', {
        class: 'ctrl settings-io-note warn',
        text: 'The loop is not running because its end is not past its start. Use “Set End to Playhead” to give it one.',
      }));
    }
    const setLoop = (patch) => {
      tl.loop = Object.assign({}, tl.loop, patch);
      commit();
      reanchor();
      p.rerender();
    };
    box.appendChild(
      el('div', { class: 'ctrl' }, [
        el('div', { class: 'row' }, [
          el('label', { class: 'lbl', text: 'Loop Start / End' }),
          el('div', { class: 'tl-inline' }, [
            numInput(tl.loop.start, 0, 1e6, 0.01, (v) => setLoop({ start: v })),
            numInput(tl.loop.end, 0, 1e6, 0.01, (v) => setLoop({ end: v })),
            (() => {
              const b = el('button', { class: 'btn small', type: 'button', text: 'Set Start to Playhead' });
              b.addEventListener('click', () => setLoop({ start: ensureTransport().time }));
              return b;
            })(),
            /* The end should also be possible with the button: loop when end<start
               It shuts down SILENTLY and the user wonders why it is not working.
               He didn't understand. */
            (() => {
              const b = el('button', { class: 'btn small', type: 'button', text: 'Set End to Playhead' });
              b.addEventListener('click', () => setLoop({ end: ensureTransport().time }));
              return b;
            })(),
          ]),
        ]),
      ])
    );

    // --- Signs ---
    const marks = el('div', { class: 'tl-markers' });
    tl.markers.forEach((m, i) => {
      const name = el('input', { class: 'txt', type: 'text', value: m.name, placeholder: 'Marker name' });
      name.addEventListener('change', () => {
        m.name = name.value.trim();
        commit();
        draw();
      });
      const go = el('button', { class: 'btn small', type: 'button', text: '→', title: 'Jump to this marker' });
      go.addEventListener('click', () => {
        seek(m.t);
        applyClipsAt(transport.time);
        draw();
      });
      const del = el('button', { class: 'btn small danger', type: 'button', icon: 'x', title: 'Delete marker' });
      del.addEventListener('click', () => {
        tl.markers.splice(i, 1);
        commit();
        p.rerender();
      });
      marks.appendChild(
        el('div', { class: 'tl-marker-row' }, [
          numInput(m.t, 0, 1e6, 0.01, (v) => {
            m.t = v;
            tl.markers.sort((a, b) => a.t - b.t);
            commit();
            p.rerender();
          }),
          name,
          go,
          del,
        ])
      );
    });

    /* Sign generation from utterances uses the existing LRC/SRT parser; second
       one decomposer would separate from the first over time. */
    const fromLyrics = el('button', { class: 'btn small', type: 'button', text: 'Create Markers from Lyrics' });
    fromLyrics.addEventListener('click', () => {
      const cues = (p.cfg().text && p.cfg().text.lyrics && p.cfg().text.lyrics.cues) || [];
      if (!cues.length) {
        p.toast('Load an LRC or SRT file from the Text section first.', 'warn');
        return;
      }
      tl.markers = TL().markersFromCues(cues);
      commit();
      p.rerender();
      p.toast(tl.markers.length + ' markers created.', 'ok');
    });
    marks.appendChild(el('div', { class: 'tl-actions' }, [fromLyrics]));
    box.appendChild(marks);
    return box;
  }
})();
