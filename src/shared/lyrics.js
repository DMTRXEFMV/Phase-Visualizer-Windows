/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Lyric timing — LRC and SRT.

   Both formats carry timed text, but they think differently. LRC one
   It tells you when the LINE STARTS and the line continues until the next one;
   advanced LRC also carries the time of words WITHIN the line, karaoke
   This is where the emphasis comes from. SRT gives the start AND end of each entry,
   So the spaces may clearly remain empty.

   The parser reduces both to the same internal structure:

     { start, end, text, words: [{ t, text }] }

   So the player makes a single call and the format difference becomes invisible.

   Have to be tolerant: BOM, CRLF, missing milliseconds in real files,
   extra spaces, bad lines, and garbage at the end of the file. a solid
   The parser would reject most of the files available to the user. */
(function () {
  const clean = (s) => String(s == null ? '' : s).replace(/^﻿/, '').replace(/\r\n?/g, '\n');

  /* LRC timestamp: [mm:ss.xx] or [mm:ss:xx] or [mm:ss]
     Milliseconds can be two or three digits; Both are visible. */
  function lrcTime(mm, ss, frac) {
    const m = parseInt(mm, 10) || 0;
    const s = parseFloat(ss) || 0;
    let f = 0;
    if (frac != null && frac !== '') {
      const digits = String(frac).length;
      f = (parseInt(frac, 10) || 0) / Math.pow(10, digits);
    }
    return m * 60 + s + f;
  }

  function parseLRC(text) {
    const src = clean(text);
    const meta = {};
    const lines = [];
    const TAG = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
    const WORD = /<(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?>/g;

    for (const raw of src.split('\n')) {
      const line = raw.trim();
      if (!line) continue;

      // Header: [ti:...], [ar:...], [offset:...]
      const m = /^\[([a-zA-Z#]+):(.*)\]$/.exec(line);
      if (m && !/^\d+$/.test(m[1])) {
        meta[m[1].toLowerCase()] = m[2].trim();
        continue;
      }

      // A line can have multiple timestamps (repetition of the same phrase)
      TAG.lastIndex = 0;
      const stamps = [];
      let hit;
      let end = 0;
      while ((hit = TAG.exec(line))) {
        if (hit.index !== end) break; // tags only at the beginning of the line
        stamps.push(lrcTime(hit[1], hit[2], hit[3]));
        end = TAG.lastIndex;
      }
      if (!stamps.length) continue;

      const body = line.slice(end);
      // Advanced LRC: inline word tenses
      const words = [];
      WORD.lastIndex = 0;
      let last = 0;
      let wm;
      let plain = '';
      while ((wm = WORD.exec(body))) {
        const chunk = body.slice(last, wm.index);
        if (chunk) {
          if (words.length) words[words.length - 1].text += chunk;
          else plain += chunk;
        }
        words.push({ t: lrcTime(wm[1], wm[2], wm[3]), text: '' });
        last = WORD.lastIndex;
      }
      const tail = body.slice(last);
      if (words.length) words[words.length - 1].text += tail;
      else plain += tail;

      const full = (plain + words.map((w) => w.text).join('')).trim();
      for (const t of stamps) {
        lines.push({ start: t, end: 0, text: full, words: words.map((w) => ({ t: w.t, text: w.text })) });
      }
    }

    lines.sort((a, b) => a.start - b.start);
    // LRC does not carry an end: each line lasts until the next begins
    for (let i = 0; i < lines.length; i++) {
      lines[i].end = i + 1 < lines.length ? lines[i + 1].start : lines[i].start + 5;
    }
    const offset = parseFloat(meta.offset);
    if (isFinite(offset) && offset !== 0) {
      // In LRC the offset is in milliseconds and its SIGN IS REVERSED: positive offset
      // takes the word early.
      const d = -offset / 1000;
      for (const l of lines) {
        l.start += d;
        l.end += d;
        for (const w of l.words) w.t += d;
      }
    }
    return { meta, lines, format: 'lrc' };
  }

  // SRT: sequence number / "00:00:01,000 --> 00:00:04,000" / text lines
  function parseSRT(text) {
    const src = clean(text);
    const lines = [];
    const RANGE = /(\d{1,3}):(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*(\d{1,3}):(\d{2}):(\d{2})[,.](\d{1,3})/;
    const blocks = src.split(/\n\s*\n/);
    for (const block of blocks) {
      const rows = block.split('\n').map((r) => r.trim()).filter(Boolean);
      if (!rows.length) continue;
      let i = 0;
      if (/^\d+$/.test(rows[0])) i = 1;
      const m = RANGE.exec(rows[i] || '');
      if (!m) continue;
      const toSec = (h, mm, ss, ms) =>
        (parseInt(h, 10) || 0) * 3600 + (parseInt(mm, 10) || 0) * 60 +
        (parseInt(ss, 10) || 0) + (parseInt(ms, 10) || 0) / Math.pow(10, String(ms).length);
      const start = toSec(m[1], m[2], m[3], m[4]);
      const end = toSec(m[5], m[6], m[7], m[8]);
      const body = rows.slice(i + 1).join(' ')
        // Simple formatting tags common in SRT are discarded
        .replace(/<[^>]*>/g, '')
        .replace(/\{[^}]*\}/g, '')
        .trim();
      if (!body) continue;
      lines.push({ start, end, text: body, words: [] });
    }
    lines.sort((a, b) => a.start - b.start);
    return { meta: {}, lines, format: 'srt' };
  }

  // Understand format from content — instead of relying on file extension
  function parse(text) {
    const src = clean(text);
    if (/-->/.test(src)) return parseSRT(src);
    if (/\[\d{1,3}:\d{1,2}/.test(src)) return parseLRC(src);
    // Timeless plain text: every line is a promise, no timing
    const lines = src.split('\n').map((s) => s.trim()).filter(Boolean)
      .map((t, i) => ({ start: i * 3, end: i * 3 + 3, text: t, words: [] }));
    return { meta: {}, lines, format: 'plain' };
  }

  /* Search over time.

     Binary search is used: displaying a word on the screen one search per frame
     Meaning and lyrics files can be several hundred lines. linear scan
     It would work, but it would take up unnecessary space from the frame budget.

     Return: { index, line, progress, wordIndex } — index -1 if none. */
  function at(doc, time, offset) {
    const lines = (doc && doc.lines) || [];
    if (!lines.length) return { index: -1, line: null, progress: 0, wordIndex: -1 };
    const t = time + (offset || 0);
    let lo = 0;
    let hi = lines.length - 1;
    let idx = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lines[mid].start <= t) { idx = mid; lo = mid + 1; } else hi = mid - 1;
    }
    if (idx < 0) return { index: -1, line: null, progress: 0, wordIndex: -1 };
    const line = lines[idx];
    if (t > line.end) return { index: -1, line: null, progress: 0, wordIndex: -1 };
    const span = Math.max(1e-6, line.end - line.start);
    const progress = Math.max(0, Math.min(1, (t - line.start) / span));

    // Karaoke: locate the current word.
    let wordIndex = -1;
    if (line.words && line.words.length) {
      for (let i = 0; i < line.words.length; i++) {
        if (line.words[i].t <= t) wordIndex = i; else break;
      }
    }
    return { index: idx, line, progress, wordIndex };
  }

  // Shift entire timing (manual sync correction)
  function shift(doc, seconds) {
    if (!doc) return doc;
    for (const l of doc.lines) {
      l.start += seconds;
      l.end += seconds;
      for (const w of l.words) w.t += seconds;
    }
    return doc;
  }

  // Write back corrected file (as LRC)
  function toLRC(doc) {
    const pad = (n, w) => String(Math.floor(n)).padStart(w, '0');
    const stamp = (t) => {
      const s = Math.max(0, t);
      return '[' + pad(s / 60, 2) + ':' + pad(s % 60, 2) + '.' + pad((s % 1) * 100, 2) + ']';
    };
    const out = [];
    for (const k of Object.keys((doc && doc.meta) || {})) out.push('[' + k + ':' + doc.meta[k] + ']');
    for (const l of (doc && doc.lines) || []) out.push(stamp(l.start) + l.text);
    return out.join('\n');
  }

  const api = { parse, parseLRC, parseSRT, at, shift, toLRC };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.SVLyrics = api;
})();
