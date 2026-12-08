/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Windows promise tracking.

   Manually loaded file stays: flows with the wall clock when the screen is turned on.
   If tracking is on and this machine is Windows, the clock will be set to the system media session.
   is the position (src/shared/nowplaying.js positionAt). Winding the new anchor
   brings up, pause freezes the position.

   The library text does not reside in the settings file. Pairing here is a pure
   is the function; The main process reads the file. You can't talk about the network. */
(function () {
  const TITLE_NOISE = /\b(official|video|videos|lyrics|lyric|audio|remastered|remaster|hd|4k|mv|visualiser|visualizer|deluxe|edition|explicit|radio|edit|version|topic|nightcore|slowed|reverb|extended)\b/g;
  const LINE_NOISE = /\b(official|video|videos|lyrics|lyric|audio|remastered|remaster|hd|4k|mv|visualiser|visualizer|deluxe|edition|explicit|radio|edit|version|topic|nightcore|slowed|reverb|extended|live)\b/g;
  const FOLD = {
    ı: 'i', İ: 'i', ş: 's', Ş: 's', ğ: 'g', Ğ: 'g', ü: 'u', Ü: 'u',
    ö: 'o', Ö: 'o', ç: 'c', Ç: 'c', â: 'a', Â: 'a', î: 'i', Î: 'i', û: 'u', Û: 'u',
  };

  function lyricsApi() {
    if (typeof window !== 'undefined' && window.SVLyrics) return window.SVLyrics;
    if (typeof require === 'function') {
      try { return require('./lyrics.js'); } catch (e) { return null; }
    }
    return null;
  }

  function clockApi() {
    if (typeof window !== 'undefined' && window.SVNowPlaying && window.SVNowPlaying.positionAt) {
      return window.SVNowPlaying;
    }
    if (typeof require === 'function') {
      try { return require('./nowplaying.js'); } catch (e) { return null; }
    }
    return null;
  }

  function normalize(value) {
    const folded = String(value == null ? '' : value).replace(/[ışğüöçİŞĞÜÖÇâîûÂÎÛ]/g, (ch) => FOLD[ch] || ch);
    return folded
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^the /, '');
  }

  function scrub(value, noise) {
    return normalize(value).replace(noise, ' ').replace(/\s+/g, ' ').trim();
  }

  function bigrams(s) {
    const m = new Map();
    if (!s) return m;
    if (s.length < 2) { m.set(s, 1); return m; }
    for (let i = 0; i < s.length - 1; i++) {
      const g = s.slice(i, i + 2);
      m.set(g, (m.get(g) || 0) + 1);
    }
    return m;
  }

  function dice(a, b) {
    if (!a || !b) return 0;
    if (a === b) return 1;
    const A = bigrams(a);
    const B = bigrams(b);
    let na = 0;
    let nb = 0;
    let inter = 0;
    for (const v of A.values()) na += v;
    for (const v of B.values()) nb += v;
    for (const [k, v] of A) {
      if (B.has(k)) inter += Math.min(v, B.get(k));
    }
    if (!na || !nb) return 0;
    return (2 * inter) / (na + nb);
  }

  function contains(a, b) {
    if (!a || !b) return false;
    const short = a.length <= b.length ? a : b;
    const long = a.length <= b.length ? b : a;
    return short.length >= 4 && long.indexOf(short) >= 0;
  }

  function exactOk(qTitle, qArtist, title, artist) {
    if (!qTitle || qTitle !== title) return false;
    if (!qArtist || !artist) return true;
    return qArtist === artist;
  }

  /* Mapping is called on every frame, every text layer, and every screen
     (modes/text.js). The bookcase array is replaced with a new one only when the bookcase is changed.
     changing; If the part and the mood are the same, the result is the same. Previous result with this trio
     is stored; otherwise the entire library will be normalized from scratch in each frame
     was being done (#695). */
  let lastMatch = null;
  function matchTrack(query, items, mode) {
    const title = query && query.title;
    const artist = query && query.artist;
    const m = lastMatch;
    if (m && m.items === items && m.title === title && m.artist === artist && m.mode === mode) return m.out;
    const out = matchTrackNow(query, items, mode);
    lastMatch = { items, title, artist, mode, out };
    return out;
  }

  /* The highest score wins. Exact match is always ahead of partial match.
     On a tied score, the first item in the list remains; Do not play turns. */
  function matchTrackNow(query, items, mode) {
    const qTitle = normalize(query && query.title);
    const qArtist = normalize(query && query.artist);
    if (!qTitle) return null;
    const partial = mode === 'partial';
    const qSoft = partial ? scrub(query.title, TITLE_NOISE) : qTitle;
    const list = Array.isArray(items) ? items : [];
    let best = null;
    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      if (!it) continue;
      const title = normalize(it.title);
      const artist = normalize(it.artist);
      if (!title) continue;
      let score = 0;
      let how = '';
      if (exactOk(qTitle, qArtist, title, artist)) {
        score = 3;
        how = 'exact';
      } else if (partial) {
        const soft = scrub(it.title, TITLE_NOISE);
        const titleHit = (qSoft && soft && (dice(qSoft, soft) >= 0.72 || contains(qSoft, soft)));
        let artistHit = true;
        if (qArtist && artist) artistHit = dice(qArtist, artist) >= 0.55 || contains(qArtist, artist);
        if (titleHit && artistHit) {
          score = dice(qSoft, soft);
          how = 'partial';
        }
      }
      if (!how) continue;
      if (!best || score > best.score) best = { item: it, score, how, index: i };
    }
    return best;
  }

  function systemLyrics(raw, live) {
    const text = String(raw == null ? '' : raw).replace(/^\uFEFF/, '').trim();
    if (!text || text.length > 512 * 1024) return null;
    const api = lyricsApi();
    if (api && api.parse) {
      const doc = api.parse(text);
      if (doc && (doc.format === 'lrc' || doc.format === 'srt') && doc.lines && doc.lines.length >= 2) {
        return { kind: 'timed', text };
      }
    }
    if (text.length < 2 || text.length > 180 || /\n/.test(text)) return null;
    if (/^https?:/i.test(text) || /\.(mp3|mp4|mkv|flac|wav|lrc|srt|txt)$/i.test(text)) return null;
    const meta = live || {};
    const plain = normalize(text);
    const soft = scrub(text, LINE_NOISE);
    if (!soft) return null;
    const bags = [meta.title, meta.artist, meta.album,
      (meta.artist || '') + ' ' + (meta.title || ''),
      (meta.title || '') + ' ' + (meta.artist || '')];
    for (const bag of bags) {
      const n = normalize(bag);
      if (!n) continue;
      if (n === plain || n === soft) return null;
    }
    return { kind: 'line', text };
  }

  function mediaTime(live, nowMs, positionAt) {
    if (typeof positionAt === 'function') return positionAt(live, nowMs);
    const np = clockApi();
    if (np && np.positionAt) return np.positionAt(live, nowMs);
    return 0;
  }

  /* null: no tracking. The caller returns to the wall clock and the manually loaded file.
     If time is a number, media location. time null and source manual: wall clock.
     The matching library file precedes the system session.
     If it doesn't exist, it's a timed player phrase, if it doesn't exist, it's a timeless line.
     line: timeless player line, no karaoke.
     source none: the song being played has no lyrics, a manually loaded file will not play. */
  function playback(opts) {
    const o = opts || {};
    if (!o.windows || !o.follow) return null;
    const live = o.live;
    const hasLive = !!(live && live.has && (live.title || live.artist));
    if (!hasLive) {
      return { source: 'manual', text: o.manualText || '', time: null, line: false };
    }
    const nowMs = o.nowMs == null ? Date.now() : o.nowMs;
    const hit = matchTrack(
      { title: live.title, artist: live.artist },
      o.library || [],
      o.match || 'exact'
    );
    if (hit && hit.item) {
      return {
        source: 'library',
        text: hit.item.text || '',
        time: mediaTime(live, nowMs, o.positionAt),
        line: false,
        how: hit.how,
        item: { id: hit.item.id, title: hit.item.title, artist: hit.item.artist },
      };
    }
    const sys = systemLyrics(live.subtitle, live);
    if (sys && sys.kind === 'timed') {
      return { source: 'system', text: sys.text, time: mediaTime(live, nowMs, o.positionAt), line: false };
    }
    if (sys && sys.kind === 'line') {
      return { source: 'system-line', text: sys.text, time: null, line: true };
    }
    return { source: 'none', text: '', time: null, line: false };
  }

  function guessMeta(text, filename) {
    let artist = '';
    let title = '';
    const api = lyricsApi();
    if (api && api.parse) {
      const doc = api.parse(text || '');
      const meta = (doc && doc.meta) || {};
      artist = meta.ar || meta.artist || '';
      title = meta.ti || meta.title || '';
    }
    const base = String(filename || '').replace(/\.[^.]+$/, '').trim();
    const parts = base.split(/\s+[-–—]\s+/);
    if (!artist && parts.length >= 2) artist = parts[0].trim();
    if (!title) title = (parts.length >= 2 ? parts.slice(1).join(' - ') : base).trim();
    return { artist: String(artist).slice(0, 200), title: String(title).slice(0, 200) };
  }

  /* The length of the text alone is not enough: the same length of time in the editor
     fix ([00:12.34] → [00:12.35]) was not reaching screens at all (#695).
     It is calculated only when the library is changed. */
  function textSig(s) {
    const str = String(s || '');
    let h = 0;
    for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) | 0;
    return str.length + ':' + h;
  }

  function librarySig(items) {
    const list = Array.isArray(items) ? items : [];
    let sig = String(list.length);
    for (let i = 0; i < list.length; i++) {
      const it = list[i] || {};
      sig += '\n' + (it.id || '') + '\0' + (it.artist || '') + '\0' + (it.title || '') + '\0' + textSig(it.text);
    }
    return sig;
  }

  function installLibrary(api, onItems) {
    if (typeof window === 'undefined') return;
    window.SVLyricsLib = window.SVLyricsLib || { items: [], sig: '' };
    const apply = (items) => {
      const next = Array.isArray(items) ? items : [];
      const sig = librarySig(next);
      if (sig === window.SVLyricsLib.sig) return;
      window.SVLyricsLib.sig = sig;
      window.SVLyricsLib.items = next;
      if (typeof onItems === 'function') onItems(next);
    };
    if (api && typeof api.onLyricsLib === 'function' && !window.SVLyricsLib.bound) {
      window.SVLyricsLib.bound = true;
      api.onLyricsLib(apply);
    }
    if (api && typeof api.lyricsLibSnapshot === 'function') {
      Promise.resolve(api.lyricsLibSnapshot()).then(apply).catch(() => {});
    }
  }

  const api = {
    normalize, dice, matchTrack, systemLyrics, playback, guessMeta, installLibrary, librarySig,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.SVLyricsSync = api;
})();
