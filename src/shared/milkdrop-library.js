/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* MilkDrop library (#576): favorites, tags, author and search.
 *
 * WHERE IS IT STANDING
 * Favorites and tags are user-generated, they belong to the preset itself.
 *not: In SETTINGS, like #569's points, depends on preset ID
 * (`milkdropLibrary.favorites`: id → true, `milkdropLibrary.tags`:
 *id → array). The preset file is not touched; bookshelf block scene
 It is not a * key, so it does not disappear when the scene changes.
 *
 * HOW IT GOES IN THE PACKAGE
 * IDs are not the same on the opposite side: import creates a new ID for each preset
 * returns (`SVPresets.readImported`). So the bundle id → value map
 * not, each preset has a `library` field in its own record (favorite,
 * tags, score) and the import folds it into the new ID. field preset
 * cannot be written to the file.
 *
 * AUTHOR
 * There is no author field in the MilkDrop preset file; names mostly
 * "Author - Title" ("Flexi, martin + geiss - ..."). Author while searching
 * derived from the name, not written to disk: migration for presets on disk
 * is not required and the reimported preset finds the same author. your registration
 * Valid if its `author` field is full (built-ins). */
(function () {
  const MAX_TAGS = 16;
  const MAX_TAG_LEN = 32;
  // Composite dot (minimum of I): constructed from code instead of escaping
  const COMBINING_DOT = new RegExp(String.fromCharCode(0x307), 'g');

  /* Comparison key. There is no difference between upper/lowercase letters and Turkish I/ı, İ/i:
     "LIGHT" and "light" are the same label, "INFINITY" and "infinity" are the same name.
     The visible text remains as is; just pairing with this. */
  function fold(s) {
    return String(s == null ? '' : s)
      .toLowerCase()
      .replace(COMBINING_DOT, '')
      .replace(/ı/g, 'i')
      .replace(/\s+/g, ' ')
      .trim();
  }

  const own = (o, k) => !!o && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k);
  /* ID that can be the map key. Records also come from file (package);
     The key corresponding to the object's own fields is not written. */
  const safeKey = (id) => typeof id === 'string' && id !== '' &&
    id !== '__proto__' && id !== 'constructor' && id !== 'prototype';

  /* Author(s). Multiple authors are separated by `+`, `&` or commas; letter
     The piece that does not contain ("001 - ...") is not counted as an author. */
  function authorsOf(p) {
    if (!p) return [];
    let src = typeof p.author === 'string' ? p.author.trim() : '';
    if (!src) {
      const m = /^\s*(.+?)\s+-\s+\S/.exec(String(p.name || ''));
      if (!m) return [];
      src = m[1];
    }
    const out = [];
    const seen = new Set();
    for (const part of src.split(/\s*(?:\+|&|,)\s*/)) {
      const a = part.trim();
      if (!a || !/\p{L}/u.test(a)) continue;
      const k = fold(a);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(a);
    }
    return out;
  }

  /* Tag input: comma (or semicolon, line) delimited text
     or series. Leading `#` is discarded, same tag once, up to 16 tags
     and 32 characters per tag. */
  function normTags(input) {
    const raw = Array.isArray(input) ? input : String(input == null ? '' : input).split(/[,;\n]/);
    const out = [];
    const seen = new Set();
    for (const t of raw) {
      if (typeof t !== 'string' && typeof t !== 'number') continue;
      let s = String(t).replace(/\s+/g, ' ').trim().replace(/^#+/, '').trim();
      if (s.length > MAX_TAG_LEN) s = s.slice(0, MAX_TAG_LEN).trim();
      const k = fold(s);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      out.push(s);
      if (out.length >= MAX_TAGS) break;
    }
    return out;
  }

  function isFavorite(lib, id) {
    return !!lib && own(lib.favorites, id) && lib.favorites[id] === true;
  }

  function tagsOf(lib, id) {
    return lib && own(lib.tags, id) && Array.isArray(lib.tags[id]) ? normTags(lib.tags[id]) : [];
  }

  /* The changes return a NEW map; The caller throws it into the library
     (same pattern as the panel's rating spelling, milkdrop-panel.js `setRating`). */
  function withFavorite(lib, id, on) {
    const fav = Object.assign({}, lib && lib.favorites);
    if (!safeKey(id)) return fav;
    if (on) fav[id] = true;
    else delete fav[id];
    return fav;
  }

  function withTags(lib, id, input) {
    const all = Object.assign({}, lib && lib.tags);
    if (!safeKey(id)) return all;
    const t = normTags(input);
    if (t.length) all[id] = t;
    else delete all[id];
    return all;
  }

  /* Bulk tag (#574, folder names on import): for each `{ id, tag }`
     label is added, map is copied ONE time — one by one in 10 thousand presets
     `withTags` would copy the map 10 thousand times. */
  function addTags(lib, pairs) {
    const all = Object.assign({}, lib && lib.tags);
    for (const pr of Array.isArray(pairs) ? pairs : []) {
      if (!pr || !safeKey(pr.id) || !pr.tag) continue;
      const t = normTags((Array.isArray(all[pr.id]) ? all[pr.id] : []).concat([pr.tag]));
      if (t.length) all[pr.id] = t;
    }
    return all;
  }

  /* Remove a deleted preset’s rating, favorite marker and tags together. */
  function forget(lib, id) {
    const drop = (o) => {
      const c = Object.assign({}, o);
      delete c[id];
      return c;
    };
    return { ratings: drop(lib && lib.ratings), favorites: drop(lib && lib.favorites), tags: drop(lib && lib.tags) };
  }

  /* SEARCH. The query is space separated words and ALL must match. `#tag`
     (or `tag:`, `tag:`) only in tags, `author:` (or
     `author:`) is only looking for authors; plain word in name, authors and
     on labels. Match part match: shrinks as you type. */
  function parseQuery(q) {
    const terms = [];
    for (const w of String(q == null ? '' : q).split(/\s+/)) {
      if (!w) continue;
      let m;
      if (w[0] === '#') {
        if (w.length > 1) terms.push({ in: 'tag', v: fold(w.slice(1)) });
      } else if ((m = /^(?:yazar|author):(.*)$/i.exec(w))) {
        if (m[1]) terms.push({ in: 'author', v: fold(m[1]) });
      } else if ((m = /^(?:etiket|tag):(.*)$/i.exec(w))) {
        if (m[1]) terms.push({ in: 'tag', v: fold(m[1].replace(/^#+/, '')) });
      } else {
        terms.push({ in: 'any', v: fold(w) });
      }
    }
    return terms.filter((t) => t.v);
  }

  /* `nameOf`: the name displayed in the panel (translating the built-in name); search
     both in it and in the name on the record. */
  function matches(p, terms, lib, nameOf) {
    if (!terms.length) return true;
    const names = [fold(p.name || p.id)];
    if (typeof nameOf === 'function') names.push(fold(nameOf(p.name || p.id)));
    const authors = authorsOf(p).map(fold);
    const tags = tagsOf(lib, p.id).map(fold);
    const inName = (v) => names.some((n) => n.includes(v));
    const inList = (arr, v) => arr.some((x) => x.includes(v));
    return terms.every((t) => {
      if (t.in === 'tag') return inList(tags, t.v);
      if (t.in === 'author') return inList(authors, t.v);
      return inName(t.v) || inList(authors, t.v) || inList(tags, t.v);
    });
  }

  /* Filter of the list. `show`: 'all' | 'fav' | 'tag' (+ `tag`), `author`
     author (full, folded comparison), `query` searchtext. */
  function filter(list, opts, lib) {
    const o = opts || {};
    const terms = parseQuery(o.query);
    const tagK = o.show === 'tag' ? fold(o.tag) : '';
    const authorK = o.author ? fold(o.author) : '';
    return (Array.isArray(list) ? list : []).filter((p) => {
      if (!p) return false;
      if (o.show === 'fav' && !isFavorite(lib, p.id)) return false;
      if (o.show === 'tag' && !tagsOf(lib, p.id).some((t) => fold(t) === tagK)) return false;
      if (authorK && !authorsOf(p).some((a) => fold(a) === authorK)) return false;
      return matches(p, terms, lib, o.nameOf);
    });
  }

  /* AUTOMATIC PASS POOL. `md.autoFrom`: 'all' (default) |
     'favorites' | 'tag' (+ `md.autoTag`). The order is that of the list; if the pool is empty
     the loop says this because of itself (EMPTY, ALONE). */
  function poolOf(md) {
    const from = md && (md.autoFrom === 'favorites' || md.autoFrom === 'tag') ? md.autoFrom : 'all';
    return { from, tag: from === 'tag' && md && typeof md.autoTag === 'string' ? md.autoTag : '' };
  }

  function pool(list, md, lib) {
    const o = poolOf(md);
    const arr = Array.isArray(list) ? list : [];
    if (o.from === 'all') return arr;
    if (o.from === 'favorites') return arr.filter((p) => p && isFavorite(lib, p.id));
    const k = fold(o.tag);
    if (!k) return [];
    return arr.filter((p) => p && tagsOf(lib, p.id).some((t) => fold(t) === k));
  }

  /* Counts for selectors: labels and writers, folded key
     Grouped by alphabetical order. The visible form is the most frequently written. */
  function counted(pairs) {
    const by = new Map();
    for (const [shown, key] of pairs) {
      let e = by.get(key);
      if (!e) { e = { key, count: 0, forms: new Map() }; by.set(key, e); }
      e.count++;
      e.forms.set(shown, (e.forms.get(shown) || 0) + 1);
    }
    const out = [];
    for (const e of by.values()) {
      let best = '';
      let n = -1;
      for (const [f, c] of e.forms) if (c > n) { best = f; n = c; }
      out.push({ name: best, key: e.key, count: e.count });
    }
    return out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  }

  function tagCounts(list, lib) {
    const pairs = [];
    for (const p of Array.isArray(list) ? list : []) {
      if (p) for (const t of tagsOf(lib, p.id)) pairs.push([t, fold(t)]);
    }
    return counted(pairs);
  }

  function authorCounts(list) {
    const pairs = [];
    for (const p of Array.isArray(list) ? list : []) {
      if (p) for (const a of authorsOf(p)) pairs.push([a, fold(a)]);
    }
    return counted(pairs);
  }

  /* PACKAGE. The section that records each preset during export: this is the only one
     what the user has given and if any. */
  function packEntry(lib, id) {
    const e = {};
    if (isFavorite(lib, id)) e.favorite = true;
    const t = tagsOf(lib, id);
    if (t.length) e.tags = t;
    const r = lib && own(lib.ratings, id) ? Number(lib.ratings[id]) : NaN;
    if (isFinite(r)) e.rating = Math.max(0, Math.min(5, r));
    return Object.keys(e).length ? e : null;
  }

  /* What comes on import (`new ID → record`) to the library. From file
     validating because they arrived: favorite only `true`, tags are cleared,
     score 0..5 points. Return: new `ratings`, `favorites`, `tags` maps. */
  function mergeEntries(lib, entries) {
    const ratings = Object.assign({}, lib && lib.ratings);
    const favorites = Object.assign({}, lib && lib.favorites);
    const tags = Object.assign({}, lib && lib.tags);
    let n = 0;
    for (const id of Object.keys(entries || {})) {
      const e = entries[id];
      if (!safeKey(id) || !e || typeof e !== 'object') continue;
      let any = false;
      if (e.favorite === true) { favorites[id] = true; any = true; }
      const t = normTags(Array.isArray(e.tags) ? e.tags : []);
      if (t.length) { tags[id] = t; any = true; }
      const r = typeof e.rating === 'number' ? e.rating : NaN;
      if (isFinite(r)) { ratings[id] = Math.max(0, Math.min(5, r)); any = true; }
      if (any) n++;
    }
    return { ratings, favorites, tags, count: n };
  }

  /* Last step of import (MilkDrop panel and Studio common): alone
     Records of ACTUALLY recorded presets are stored in the library — cannot be saved
     Do not leave any trace of the preset in the settings. `entries` `SVPresets.readImported`
     `library` is the presets returned by the `saved` record. `lib` in place
     updating; Return: How many presets have been recorded? */
  function adopt(lib, entries, saved) {
    if (!lib || typeof lib !== 'object') return 0;
    const ids = new Set((Array.isArray(saved) ? saved : []).map((p) => p && p.id).filter(Boolean));
    const pick = {};
    for (const id of Object.keys(entries || {})) if (ids.has(id)) pick[id] = entries[id];
    const m = mergeEntries(lib, pick);
    lib.ratings = m.ratings;
    lib.favorites = m.favorites;
    lib.tags = m.tags;
    return m.count;
  }

  const api = {
    MAX_TAGS, MAX_TAG_LEN, fold, authorsOf, normTags, isFavorite, tagsOf, withFavorite, withTags, addTags, forget,
    parseQuery, matches, filter, poolOf, pool, tagCounts, authorCounts, packEntry, mergeEntries, adopt,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.SVMilkdropLibrary = api;
})();
