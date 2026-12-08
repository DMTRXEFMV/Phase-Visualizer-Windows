/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* MilkDrop preset panel.

   Presets are not in the settings file, but in the same repository as the Studio presets
   (userData/presets) is kept: a `.milk` file can be tens of kilobytes
   and settings.json is rewritten with every slider movement.

   The main job of the panel is to take the packages in. Hundreds of MilkDrop preset packages
   It consists of files; adding one by one would be unusable, so multiselect
   is supported and compilation errors are collected during import.
   showing — a broken preset shouldn't silently give you a blank screen. */
(function () {
  const P = () => window.SVPanel;
  const SP = () => window.SVScenePanels;

  let loaded = false;
  let loading = false;
  let presets = [];
  let filter = '';
  /* Filter for list (#576): 'all' | 'fav' | 'tag:<key>', and author
     (folded key, all if blank). It merges with the search. */
  let showSel = 'all';
  let authorSel = '';
  let busy = '';
  let listScroll = 0;
  /* How many images are in the texture folder. null = not asked yet.
     Path alone is not enough: user selects the folder correctly but incorrectly
     may have pointed to the folder and the number gives it away immediately. */
  let texCount = null;
  let texAsked = false;
  /* Sprite file (#577): list is removed from the main process when the file changes or
     Again with "Refresh". `sprFor` is the file from which the list is read. */
  let sprList = null;
  let sprFor = null;

  /* BUILT-INS ARE IN THE CODE, NOT IN THE REPOSITORY (shared/presets-milkdrop.js). to the warehouse
     if they were copied the user could delete them, a version upgrade would require a second copy
     He could have left. The list comes together here: established first, then
     user's own packages. */
  function builtins() {
    const L = window.SVMilkdropBuiltins;
    return Array.isArray(L) ? L : [];
  }

  /* Preset NAME is also undergoing translation: the names of the built-ins are registered in i18n,
     So they appear in English on the English interface. User's own
     Since the name in the package is not in the dictionary, it is returned as is — a preset
     its name is its own name, not the interface text. */
  const tr = (s) => (window.SVI18n && window.SVI18n.t ? window.SVI18n.t(s) : s);

  // Names of MilkDrop 3 extensions (shared/milkdrop.js `md3Features`, #567)
  const FMT_LABELS = {
    slots: '5th–16th wave/shape slot',
    slot4: '5th slot (MilkDrop 2 ignores it)',
    q64: 'q33–q64',
    wavemode: 'wave mode 8 and above (MilkDrop 2 takes the remainder)',
    fft: 'get_fft in a shader',
    mouse: 'mouse in a shader',
  };
  // MilkDrop 3's hard transition modes (README; threshold and delay from there)
  const MD3_CUTS = [
    ['md3-1', 'MilkDrop 3 · 1: bass > 1.5, at least 0.2 s'],
    ['md3-2', 'MilkDrop 3 · 2: treble > 2.9, at least 0.5 s'],
    ['md3-3', 'MilkDrop 3 · 3: treble > 2.9, at least 1 s'],
    ['md3-4', 'MilkDrop 3 · 4: treble > 2.9, at least 3 s; treble > 8 at once'],
    ['md3-5', 'MilkDrop 3 · 5: treble > 2.9, at least 5 s'],
    ['md3-6', 'MilkDrop 3 · 6: bass > 1.5'],
  ];

  /* If the panel was drawn before the list arrived, it should be redrawn when the list arrived.
     At startup, `init` requests the list without a callback; panel while that request is ongoing
     If it is drawn (since `loading` is true), it does not make a second request,
     i.e. list, ◀/▶ and lock will not work until the next setting change.
     It wasn't visible. Reproduced in an isolated copy: application opens
     does not open. When I switch to the Scene tab, the panel appears with only import buttons.
     drawn. */
  let staleRender = false;

  /* ONE LIST (#574). The panel used to want its own copy
     (`listPresets`); `SVPresets` list maintained by admin.js has changed
     It is already up to date with its publication. Second copy hundreds of MB in 10,347 presets
     (measured: panel 631 MB). If the common list is not ready (opening
     first memory, tests) old way. */
  function fromStore() {
    const S = window.SVPresets;
    if (!S || typeof S.ready !== 'function' || !S.ready() || typeof S.user !== 'function') return false;
    presets = builtins().concat(S.user().filter((p) => p && p.kind === 'milkdrop'));
    loaded = true;
    return true;
  }

  // Saved/deleted immediately to common list: broadcast is already coming, both give the same result
  function adoptDelta(delta) {
    const S = window.SVPresets;
    if (S && typeof S.applyDelta === 'function' && typeof S.ready === 'function' && S.ready()) S.applyDelta(delta);
  }

  function refresh(cb) {
    if (fromStore()) {
      if (cb) cb();
      else if (staleRender) { staleRender = false; P().rerender(); }
      return;
    }
    if (!window.api || !window.api.listPresets || loading) return;
    loading = true;
    const done = () => {
      if (cb) cb();
      else if (staleRender) { staleRender = false; P().rerender(); }
    };
    window.api.listPresets().then((list) => {
      loading = false;
      loaded = true;
      const mine = (list || []).filter((p) => p.kind === 'milkdrop');
      presets = builtins().concat(mine);
      done();
    }).catch(() => {
      loading = false;
      loaded = true;
      presets = builtins();
      done();
    });
  }

  /* SEARCH AND FILTER (#576). Search in name, author and tags; `#tag`
     and the words `author:` are only there. Display name also searched:
     The names of the built-ins are translated in the English interface. */
  function visible(cfg) {
    const L = LB();
    if (!L) {
      const f = filter.trim().toLowerCase();
      return f ? presets.filter((p) => (p.name || '').toLowerCase().includes(f)) : presets;
    }
    const tag = showSel.indexOf('tag:') === 0 ? showSel.slice(4) : '';
    return L.filter(presets, {
      query: filter, show: tag ? 'tag' : showSel, tag, author: authorSel, nameOf: tr,
    }, cfg && cfg.milkdropLibrary);
  }

  /* Favorite and tag writing: same pattern as ratings (`setRating`), a new
     The map is assigned to the library and the configuration is sent. */
  function setFavorite(id, on) {
    const L = LB();
    const cfg = P().cfg();
    if (!L || !id) return;
    const lib = library(cfg);
    lib.favorites = L.withFavorite(lib, id, on);
    P().apply();
  }

  /* PACKAGE (#576). Exported: own presets VISIBLE in the list — filter
     "favorites" or just them if it's a tag — favorite, tag and
     with their points. Builtins don't come in: they're already there in every installation.
     During import, presets receive a new identity and the records are transferred to that identity.
     folding (shared/milkdrop-library.js `mergeEntries`). */
  async function exportPack(cfg) {
    const IS = window.SVPresets;
    const L = LB();
    if (!IS || !IS.makePack || !window.api || !window.api.exportJson) {
      P().toast(tr('Export is not available.'), 'err');
      return;
    }
    const list = visible(cfg).filter((p) => p && !p.builtin);
    if (!list.length) {
      P().toast(tr('The list shows none of your own presets to export.'), 'err');
      return;
    }
    const lib = cfg.milkdropLibrary;
    const data = IS.makePack(list, { name: 'MilkDrop' }, L ? (p) => L.packEntry(lib, p.id) : null);
    const r = await window.api.exportJson('milkdrop-presetler.svpack', data);
    if (r && r.ok) P().toast(list.length + ' ' + tr('presets written to the pack.'), 'ok');
  }

  /* LIBRARY IMPORT (#574): ZIP, folder, and on-machine. TWO
     PHASE: the scan brings a summary (how many presets, how many textures, how many MB, what
     will be skipped); Once confirmed, the main process copies. nothing without asking
     not copied. If `libBusy` is in progress, the status text is `libFound` on the machine.
     were found, was the search `libSearchDone` able to look at all the candidates,
     `libResult` summary of the last import. */
  let libBusy = '';
  let libFound = null;
  let libSearchDone = true;
  let libResult = '';
  let libListening = false;
  // Numbers are separated by language: 9.795 / 9.795
  const loc = () => (window.SVI18n && window.SVI18n.locale === 'en' ? 'en' : 'ru-RU');
  const fmt = (s, vars) => tr(s).replace(/\{(\w+)\}/g, (m, k) => {
    if (!vars || !(k in vars)) return m;
    return typeof vars[k] === 'number' ? vars[k].toLocaleString(loc()) : String(vars[k]);
  });
  const mb = (b) => (Math.round(((+b || 0) / 1048576) * 10) / 10).toLocaleString(loc());

  const LIB_ERR = {
    NOT_ZIP: 'The ZIP could not be read: it is damaged or not a ZIP.',
    CORRUPT: 'The ZIP could not be read: it is damaged or not a ZIP.',
    READ_FAILED: 'The ZIP could not be read: it is damaged or not a ZIP.',
    TOO_MANY_ENTRIES: 'The ZIP has too many entries.',
    TOO_BIG: 'The source is too large (over 2 GB).',
    NO_PLAN: 'This scan is no longer valid; scan again.',
  };
  const libError = (code) => tr(LIB_ERR[code] || 'Could not import.');

  function libSetBusy(text) {
    libBusy = text;
    const n = typeof document !== 'undefined' && document.getElementById('mdLibProgress');
    if (n) n.textContent = text;
  }

  function listenLibrary() {
    if (libListening || !window.api || !window.api.onMilkdropLibraryProgress) return;
    libListening = true;
    const PH = { read: 'Reading: {a}/{b}', save: 'Saving: {a}/{b}', textures: 'Textures: {a}/{b}' };
    window.api.onMilkdropLibraryProgress((p) => {
      if (!p || !libBusy) return;
      libSetBusy(fmt(PH[p.phase] || 'Importing…', { a: p.done, b: p.total }));
    });
  }

  // Summary shown before approval: what to add, what to skip
  function libSummaryText(s) {
    const lines = [fmt('“{label}”: {p} presets, {t} textures, {mb} MB.', { label: s.label, p: s.presets, t: s.textures, mb: mb(s.bytes) })];
    if (s.loose) lines.push(fmt('Of the {n} images next to the presets, only the ones the presets ask for are copied.', { n: s.loose }));
    const k = s.skipped || {};
    if (k.milk2) lines.push(fmt('{n} .milk2 files (MilkDrop 3 double presets) are not supported and will be skipped.', { n: k.milk2 }));
    if (k.tooLarge || k.textureTooLarge) lines.push(fmt('{n} files exceed the size limit and will be skipped.', { n: (k.tooLarge || 0) + (k.textureTooLarge || 0) }));
    if (k.encrypted || k.unsupported) lines.push(fmt('{n} encrypted or unsupported ZIP entries will be skipped.', { n: (k.encrypted || 0) + (k.unsupported || 0) }));
    if (k.empty) lines.push(fmt('{n} empty preset files will be skipped.', { n: k.empty }));
    if (s.complete === false) lines.push(tr('The scan stopped early: too many files; what was found will be imported.'));
    if (s.tags && control(P().cfg()).importFolderTags !== false) lines.push(fmt('{n} folder names will become tags.', { n: s.tags }));
    return lines.join(' ');
  }

  // Result of last import
  function libResultText(r) {
    const lines = [fmt('{a} presets added, {d} duplicates skipped.', { a: r.added || 0, d: r.duplicates || 0 })];
    if (r.failed) lines.push(fmt('{f} presets could not be read or saved.', { f: r.failed }));
    const t = r.textures || {};
    if (t.copied) lines.push(fmt('{c} textures copied.', { c: t.copied }));
    if (t.same) lines.push(fmt('{s} textures were already there.', { s: t.same }));
    if (t.conflicts) lines.push(fmt('{k} texture names clashed with a different existing texture; the existing one was kept.', { k: t.conflicts }));
    if (r.skipped && r.skipped.milk2) lines.push(fmt('{n} .milk2 files were skipped (MilkDrop 3 double presets).', { n: r.skipped.milk2 }));
    if (r.skipped && r.skipped.empty) lines.push(fmt('{n} empty preset files were skipped.', { n: r.skipped.empty }));
    if (r.skipped && r.skipped.invalid) lines.push(fmt('{n} files are not MilkDrop presets and were skipped.', { n: r.skipped.invalid }));
    return lines.join(' ');
  }

  /* The library that the search did not have enough time to count as missing: all before approval
     scanned, the confirmation shows the actual numbers and there are no incomplete imports.
     The new summary replaces the one in the list (though not approved). scanning from the beginning
     `searchCut` does not carry; If it gets stuck at the limit (very large folder) it is normal
     Approval is passed, there is no cycle. */
  async function rescanFirst(s) {
    if (!window.api || !window.api.rescanMilkdropLibrary) { P().toast(tr('Import is not available.'), 'err'); return null; }
    libSetBusy(tr('Scanning…'));
    P().rerender();
    let r = null;
    try { r = await window.api.rescanMilkdropLibrary(s.token); } catch (e) { r = null; }
    libSetBusy('');
    if (!r || !r.ok) { P().toast(libError(r && r.error), 'err'); P().rerender(); return null; }
    if (libFound) libFound = libFound.map((x) => (x.token === s.token ? r : x));
    return r;
  }

  async function confirmAndImport(s) {
    if (s && s.searchCut) {
      s = await rescanFirst(s);
      if (!s) return;
    }
    if (!s || !s.presets) { P().toast(tr('There are no MilkDrop presets in this source.'), 'err'); P().rerender(); return; }
    if (s.tooBig) { P().toast(libError('TOO_BIG'), 'err'); P().rerender(); return; }
    const msg = libSummaryText(s) + ' ' + tr('Presets with the same name and content are skipped; files are copied into the app’s own folder. Continue?');
    if (!(await P().confirm(msg, { okText: tr('Import') }))) { P().rerender(); return; }
    listenLibrary();
    libResult = '';
    libSetBusy(tr('Importing…'));
    P().rerender();
    let r = null;
    try { r = await window.api.importMilkdropLibrary(s.token); } catch (e) { r = null; }
    libSetBusy('');
    if (!r || !r.ok) { P().toast(libError(r && r.error), 'err'); P().rerender(); return; }
    // Removes from the found list: do not recommend the same library twice
    if (libFound) libFound = libFound.filter((x) => x.token !== s.token);
    /* Saved presets come with a change broadcast; labels and texture
       set the counter here (the setting is sent from the copy on the panel). */
    const cfg = P().cfg();
    const lib = library(cfg);
    const L = LB();
    const tagged = (r.saved || []).filter((x) => x && x.tag);
    if (L && tagged.length && control(cfg).importFolderTags !== false) lib.tags = L.addTags(lib, tagged);
    if (r.textures && r.textures.copied) lib.textureRev = (+lib.textureRev || 0) + 1;
    libResult = libResultText(r);
    P().apply();
  }

  async function pickLibrary(kind) {
    if (!window.api || !window.api.pickMilkdropLibrary) { P().toast(tr('Import is not available.'), 'err'); return; }
    libSetBusy(tr('Scanning…'));
    P().rerender();
    let r = null;
    try { r = await window.api.pickMilkdropLibrary(kind); } catch (e) { r = null; }
    libSetBusy('');
    if (!r || !r.ok) {
      P().rerender();
      if (!r || !r.canceled) P().toast(libError(r && r.error), 'err');
      return;
    }
    await confirmAndImport(r);
  }

  async function discoverLibraries() {
    if (!window.api || !window.api.discoverMilkdropLibraries) { P().toast(tr('Import is not available.'), 'err'); return; }
    libFound = null;
    libSetBusy(tr('Searching this computer…'));
    P().rerender();
    let r = null;
    try { r = await window.api.discoverMilkdropLibraries(); } catch (e) { r = null; }
    libSetBusy('');
    libFound = (r && r.ok && Array.isArray(r.libraries)) ? r.libraries : [];
    libSearchDone = !(r && r.complete === false);
    P().rerender();
  }

  /* THUMBNAILS (#575). The thumbnail of each cell in the grid view is the main
     comes from the process: IDs of visible cells are requested, ready
     The key to what happened turns right away, the rest is revealed as the event unfolds. visual
     `sv-thumb://t/<key>.webp`. View (list/grid) this
     Viewer's choice: writing to browser storage, not settings.
       thumbKeys: id → key ('' = failed to draw); between drawings
       remains. Recording when the preset is changed or deleted (change broadcast),
       When the texture folder or imported textures are changed, they all fall out.
     Holding cell with stripes, non-scratchable dashed border: both black
     should appear separate from a thumbnail — ~9% of presets are actually black
     It starts. */
  const VIEW_KEY = 'sv-md-view';
  let viewMode = (() => {
    try { return localStorage.getItem(VIEW_KEY) === 'grid' ? 'grid' : 'list'; } catch (e) { return 'list'; }
  })();
  const thumbKeys = new Map();
  const thumbWanted = new Set();
  let thumbTexSig = null;
  let thumbObserver = null;
  let thumbTimer = null;
  let thumbListening = false;
  // If there is no IntersectionObserver, the desired first number of cells
  const THUMB_FIRST = 24;
  const thumbUrl = (key) => 'sv-thumb://t/' + key + '.webp';

  function setView(v) {
    viewMode = v === 'grid' ? 'grid' : 'list';
    try { localStorage.setItem(VIEW_KEY, viewMode); } catch (e) { /* Storage unavailable: keep this preference for the current session. */ }
  }

  function listenThumbs() {
    if (thumbListening || !window.api) return;
    thumbListening = true;
    if (window.api.onMilkdropThumb) {
      window.api.onMilkdropThumb((t) => {
        if (!t || typeof t.id !== 'string') return;
        // Key got old while waiting (textures changed): reinstall with new key
        if (t.stale) { thumbKeys.delete(t.id); paintThumb(thumbBox(t.id), undefined); wantThumb(t.id); return; }
        setThumb(t.id, t.ok ? String(t.key || '') : '');
      });
    }
    if (window.api.onPresetsDelta) {
      window.api.onPresetsDelta((d) => {
        for (const p of (d && d.upsert) || []) if (p && p.id) thumbKeys.delete(p.id);
        for (const id of (d && d.remove) || []) thumbKeys.delete(id);
      });
    }
  }

  function thumbBox(id) {
    if (typeof document === 'undefined') return null;
    const root = (document.getElementById && document.getElementById('sections')) || document;
    if (!root || !root.querySelectorAll) return null;
    for (const b of root.querySelectorAll('.md-thumb-box')) if (b.getAttribute('data-id') === id) return b;
    return null;
  }

  // Cell's state: key (visual), '' (could not be drawn), or undefined (pending)
  function paintThumb(box, key) {
    if (!box) return;
    const img = box.querySelector && box.querySelector('img');
    box.classList.remove('pending', 'failed');
    if (key) {
      if (img && img.getAttribute('src') !== thumbUrl(key)) img.setAttribute('src', thumbUrl(key));
      box.removeAttribute('title');
      return;
    }
    if (img) img.removeAttribute('src');
    box.classList.add(key === '' ? 'failed' : 'pending');
    box.setAttribute('title', tr(key === '' ? 'The thumbnail could not be drawn' : 'Preparing thumbnail…'));
  }

  function setThumb(id, key) {
    thumbKeys.set(id, key);
    paintThumb(thumbBox(id), key);
  }

  function wantThumb(id) {
    if (!id) return;
    thumbWanted.add(id);
    clearTimeout(thumbTimer);
    thumbTimer = setTimeout(flushThumbs, 80);
  }

  async function flushThumbs() {
    thumbTimer = null;
    const ids = Array.from(thumbWanted);
    thumbWanted.clear();
    if (!ids.length || !window.api || !window.api.milkdropThumbs) return;
    listenThumbs();
    let r = null;
    try { r = await window.api.milkdropThumbs(ids); } catch (e) { r = null; }
    if (!r || !r.ok || !r.ready) return;
    for (const id of Object.keys(r.ready)) setThumb(id, String(r.ready[id] || ''));
  }

  /* The observer is reconstructed with each drawing: panel nodes are reconfigured from scratch.
     creates. Visible cells (with some margin) are desired; the main process is the same
     draws the key once, returns the cached one immediately — so
     Re-requiring each cell with each drawing is a cheap and externally changing method.
     This is how the texture is noticed. */
  function watchThumbs(grid) {
    if (thumbObserver) { try { thumbObserver.disconnect(); } catch (e) { /* Ignore cleanup failure. */ } thumbObserver = null; }
    const boxes = grid && grid.querySelectorAll ? Array.from(grid.querySelectorAll('.md-thumb-box')) : [];
    if (typeof IntersectionObserver !== 'function') {
      boxes.slice(0, THUMB_FIRST).forEach((b) => wantThumb(b.getAttribute('data-id')));
      return;
    }
    thumbObserver = new IntersectionObserver((entries) => {
      for (const en of entries) if (en.isIntersecting) wantThumb(en.target.getAttribute('data-id'));
    }, { root: grid, rootMargin: '160px 0px' });
    boxes.forEach((b) => thumbObserver.observe(b));
  }

  /* WINDOWED LIST (#635). Rows that appear alone above this number
     (and a few lines on either side) in the DOM; two spaces above and below
     The box keeps the scroll bar at its actual size. Same with the grid:
     The number of columns is measured from CSS `auto-fill`, the space box is all
     It spans columns, so the first cell of the window is always at the beginning of the row. */
  const WINDOW_MIN = 200;
  const WINDOW_PAD = 6;

  function windowList(list, items, make, grid, activeIdx) {
    const el = P().el;
    const gap = grid ? 6 : 2;
    const st = { pitch: grid ? 104 : 28, cols: 1, r0: -1, r1: -1, nodes: new Map() };
    const top = el('div', { class: 'md-spacer' });
    const bottom = el('div', { class: 'md-spacer' });
    list.appendChild(top);
    list.appendChild(bottom);
    const rows = () => Math.ceil(items.length / st.cols);

    const draw = (force, at) => {
      const h = list.clientHeight || (grid ? 420 : 300);
      const s = at == null ? list.scrollTop : at;
      const r0 = Math.max(0, Math.floor(s / st.pitch) - WINDOW_PAD);
      const r1 = Math.min(rows(), Math.ceil((s + h) / st.pitch) + WINDOW_PAD);
      if (!force && r0 === st.r0 && r1 === st.r1) return;
      st.r0 = r0;
      st.r1 = r1;
      while (top.nextSibling && top.nextSibling !== bottom) list.removeChild(top.nextSibling);
      // The remaining rows in the window are not re-established: focus and thumbnail remain in place
      const keep = new Map();
      const end = Math.min(items.length, r1 * st.cols);
      for (let i = r0 * st.cols; i < end; i++) {
        const n = st.nodes.get(i) || make(items[i]);
        keep.set(i, n);
        list.insertBefore(n, bottom);
      }
      st.nodes = keep;
      top.style.height = (r0 * st.pitch) + 'px';
      bottom.style.height = (Math.max(0, rows() - r1) * st.pitch) + 'px';
      if (grid) watchThumbs(list);
    };

    // Row spacing and column count from drawn rows: true if the guess doesn't work
    const measure = () => {
      const kids = [];
      for (let n = top.nextSibling; n && n !== bottom; n = n.nextSibling) kids.push(n);
      if (!kids.length) return false;
      const y0 = kids[0].offsetTop;
      let cols = 1;
      if (grid) while (cols < kids.length && kids[cols].offsetTop === y0) cols++;
      const next = kids[cols];
      const pitch = next ? next.offsetTop - y0 : kids[0].offsetHeight + gap;
      if (!(pitch > 0)) return false;
      const changed = cols !== st.cols || Math.abs(pitch - st.pitch) > 0.5;
      st.cols = cols;
      st.pitch = pitch;
      return changed;
    };

    // Scrolling according to the active preset: if not visible, it is moved to the nearest edge
    const scrollFor = (s) => {
      if (activeIdx < 0) return s;
      const h = list.clientHeight || 0;
      const y = Math.floor(activeIdx / st.cols) * st.pitch;
      if (y < s) return y;
      if (h && y + st.pitch > s + h) return y + st.pitch - h;
      return s;
    };

    draw(true, listScroll);
    setTimeout(() => {
      if (!list.isConnected) return;
      for (let k = 0; k < 3 && measure(); k++) draw(true, listScroll);
      list.scrollTop = scrollFor(listScroll);
      listScroll = list.scrollTop;
      draw(true);
      if (measure()) draw(true);
      /* In case of direct scrolling: the window only opens when the spacing changes.
         It's rebuilding, it's cheap. When connected to requestAnimationFrame
         When the window was in the background, the drawing never appeared and the list remained empty. */
      list.addEventListener('scroll', () => draw(false));
      if (typeof ResizeObserver === 'function') {
        const ro = new ResizeObserver(() => {
          if (!list.isConnected) { ro.disconnect(); return; }
          if (measure()) draw(true);
          else draw(false);
        });
        ro.observe(list);
      }
    }, 0);
  }

  async function importPack() {
    const IS = window.SVPresets;
    const L = LB();
    if (!IS || !IS.readImported || !window.api || !window.api.importShaderText || !window.api.savePresets) {
      P().toast(tr('Import is not available.'), 'err');
      return;
    }
    const r = await window.api.importShaderText();
    if (!r || !r.ok) {
      if (r && r.error === 'FILE_TOO_LARGE') P().toast(tr('File too large (over 2 MB).'), 'err');
      return;
    }
    let data = null;
    try { data = JSON.parse(r.text); } catch (e) { data = null; }
    const read = data ? IS.readImported(data) : { ok: false };
    if (!read.ok) {
      P().toast(tr('The pack could not be read (.svpack or .svpreset expected).'), 'err');
      return;
    }
    const res = await window.api.savePresets(read.presets);
    const saved = (res && res.saved) || [];
    adoptDelta({ upsert: saved });
    if (L) L.adopt(library(P().cfg()), read.library, saved);
    refresh(() => {
      P().apply();
      P().toast(saved.length + ' ' + tr('presets imported.'), 'ok');
    });
  }

  function setTags(id, input) {
    const L = LB();
    const cfg = P().cfg();
    if (!L || !id) return;
    const lib = library(cfg);
    const before = JSON.stringify(L.tagsOf(lib, id));
    lib.tags = L.withTags(lib, id, input);
    if (JSON.stringify(L.tagsOf(lib, id)) !== before) P().apply();
  }

  /* cfg.visualizer.type does not set the scene WHEN layer stack is ON:
     resolve() in layers.js only looks at cfg.layers if the list is full.
     So selecting preset from the panel did not change anything — user
     clicks, the scene remains the same (#560, item 8).

     Solution without breaking the semantics of the stack: add the visualizer layer to MilkDrop
     translate The rest of the layers (background, text, images) are
     It remains like; It only changes which engine draws it. such a layer
     Otherwise one is added because the selection needs to be visible.

     The text and "now playing" layers also carry kind='visualizer' but
     They are not visualizers; translating them into the user's text
     would delete it. */
  const OVERLAY_TYPES = ['text', 'nowplaying'];

  function pointStackAtMilkdrop(cfg) {
    const L = window.SVLayers;
    if (!L || !L.stackOn || !L.stackOn(cfg)) return;
    if (!Array.isArray(cfg.layers) || !cfg.layers.length) return;
    const vis = cfg.layers.filter(
      (l) => l && l.kind === 'visualizer' && OVERLAY_TYPES.indexOf(l.type) < 0);
    if (vis.length) {
      /* If there is more than one visualizer layer, only the first one is translated:
         To translate all of them, you can destroy the composition created by the user with just one click.
         would. */
      vis[0].type = 'milkdrop';
      if (vis[0].settings && vis[0].settings.visualizer) {
        vis[0].settings.visualizer.type = 'milkdrop';
      }
      vis[0].enabled = true;
      vis[0].muted = false;
      return;
    }
    cfg.layers.push({
      id: 'ly_vis_md', name: 'MilkDrop', kind: 'visualizer', type: 'milkdrop',
      enabled: true, settings: {},
    });
  }

  function load(cfg, p) {
    cfg.milkdrop = cfg.milkdrop || window.SV.defaultConfig().milkdrop;
    cfg.milkdrop.presetId = p ? p.id : '';
    cfg.milkdrop.name = p ? p.name : '';
    cfg.milkdrop.source = p ? p.source : '';
    // Each selection is reshuffled and loaded; "cut now" opens this in `go'
    control(cfg).cutTo = '';
    // Let the scene pass to the MilkDrop engine, otherwise the upload will be invisible
    cfg.visualizer.type = 'milkdrop';
    pointStackAtMilkdrop(cfg);
  }

  const CY = () => window.SVMilkdropCycle;

  /* TWO BLOCKS THAT DO NOT BELONG TO THE STAGE (defaults.js). Scene recording and template
     It completely replaces the `milkdrop` block; points, lock and "now
     cut" had stopped there, a scene transition would have erased them. */
  function library(cfg) {
    const l = cfg.milkdropLibrary || (cfg.milkdropLibrary = {});
    if (!l.ratings || typeof l.ratings !== 'object') l.ratings = {};
    if (!l.favorites || typeof l.favorites !== 'object') l.favorites = {};
    if (!l.tags || typeof l.tags !== 'object') l.tags = {};
    return l;
  }
  // Favorites, tags, author, search and pool (#576)
  const LB = () => window.SVMilkdropLibrary;
  function control(cfg) {
    return cfg.milkdropControl || (cfg.milkdropControl = { locked: false, cutTo: '' });
  }
  const ratingsOf = (cfg) => (cfg && cfg.milkdropLibrary && cfg.milkdropLibrary.ratings) || null;

  /* HISTORY (#569) in the panel because "back" is a user action and manual selection
     It goes to all windows from here. The recording is performed by the visualizer at ~30 Hz.
     from the meter message: the selections of automatic switching and hard switching are also
     entering (admin.js → `noteLive`). */
  let hist = null;
  function history() {
    if (!hist && CY() && CY().History) hist = new (CY().History)(64);
    return hist;
  }

  // Same format as the engine's manual selection key (modes/milkdrop.js `_manualKey`)
  const manualKey = (md) => (md.presetId || '') + '|' + (md.source || '').length;

  /* Preset CURRENTLY on the screen: if the last message of the visualizer is fresh and SAME
     If it's above the manual selection, it's the one he chose, if not, it's the setting. */
  function liveId(md) {
    const F = window.SVMdFollow;
    if (F && F.id && F.base === manualKey(md) && (performance.now() - F.at) < 1500) return F.id;
    return md.presetId || '';
  }

  // Same rule as randomization engine: based on score, except currently seen
  function randomPick(cfg, md) {
    const C = CY();
    if (!C) return presets[(Math.random() * presets.length) | 0];
    const ratings = ratingsOf(cfg);
    const w = md.useRatings === false ? null : (p) => C.ratingOf(p, ratings);
    return C.pick(presets, liveId(md), 'random', Math.random, w);
  }

  /* `cut`: load without interfering (#570, "cut now"). The engine selects this manually.
     reads from itself: `milkdropControl.cutTo` of the newly selected preset
     If it's identity, that transition doesn't interfere. `load` field is cleared with every selection,
     So the next ordinary selection is again confused with the time in the setting. */
  function go(cfg, p, cut) {
    if (!p) return;
    load(cfg, p);
    if (cut) control(cfg).cutTo = p.id;
    const h = history();
    if (h) h.note(p.id);
    P().apply();
  }

  const byId = (id) => presets.find((p) => p.id === id);
  /* The name OSC is searched throughout the library. The list that appears is filtered; table
     It can also call the preset hidden in the search box. */
  function byName(name) {
    const want = String(name || '').trim().toLocaleLowerCase();
    if (!want) return null;
    return presets.find((p) => p && String(p.name || '').trim().toLocaleLowerCase() === want) || null;
  }

  /* MANUFACTURER (#579). Like manual selection WITHOUT SAVING the produced preset
     loading: same path, i.e. layer stack returning to MilkDrop, past
     He enters and all the windows see. Because his identity is not on the list
     score, favorite and tag off (all three ask for `byId`), ◀/▶ past
     skips the record, drags the list step from the beginning of the list. */
  function preview(p) {
    if (!p || typeof p.id !== 'string' || !p.id || typeof p.source !== 'string') return false;
    go(P().cfg(), p);
    return true;
  }

  /* EDITOR (#578). Each fix is ​​a new version of the preset; WITHOUT INTERFERENCE
     (result appears immediately) and loads WITHOUT WRITING TO HISTORY — each key
     The beat does not leave a record on ◀/▶. Panel not redrawn: typed
     the textbox would lose focus and cursor. */
  function previewEdit(p) {
    if (!p || typeof p.id !== 'string' || !p.id || typeof p.source !== 'string') return false;
    const cfg = P().cfg();
    load(cfg, p);
    control(cfg).cutTo = p.id;
    P().push(true);
    return true;
  }

  /* Saved preset IMMEDIATELY to the list. Another card does the recording; change
     The list remains stale until the broadcast arrives, the stars of the on-screen preview
     and the favorite button would appear closed throughout a drawing. */
  function adopt(saved) {
    if (!saved || !saved.id) return;
    adoptDelta({ upsert: [saved] });
    refresh(() => P().rerender());
  }

  /* List step according to the preset ON THE DISPLAY: if automatic switching has progressed
     "next" is the next of what is currently seen, not the manual selection in the setting.
     (And in MilkDrop, `m_nCurrentPreset` holds what is shown). */
  function stepList(cfg, md, dir, cut) {
    if (!presets.length) return;
    const i = presets.findIndex((p) => p.id === liveId(md));
    const j = ((i < 0 ? 0 : i + dir) % presets.length + presets.length) % presets.length;
    go(cfg, presets[j], cut);
  }

  /* ◀ and ▶ scrolling through the HISTORY (#569): what is shown on the screen is automatically
     Including the transition's picks. Step corresponding to a deleted preset
     is skipped. If history is empty, previous in the list; If there is nothing ahead
     new one by order — random by score. */
  function navBack(cfg, md) {
    const h = history();
    for (let id = h && h.back(); id; id = h.back()) {
      const p = byId(id);
      if (p) { go(cfg, p); return; }
    }
    stepList(cfg, md, -1);
  }

  function navForward(cfg, md, cut) {
    const h = history();
    for (let id = h && h.forward(); id; id = h.forward()) {
      const p = byId(id);
      if (p) { go(cfg, p, cut); return; }
    }
    if (md.autoOrder === 'random') go(cfg, randomPick(cfg, md), cut);
    else stepList(cfg, md, 1, cut);
  }

  /* CONTROLLER ACTIONS (#570). MIDI and OSC pass here (control.js
     `runAction`), i.e. the same as the history, point weight and lock buttons.
     "Cut now" MilkDrop's H key: next preset, without interference
     (`LoadRandomPreset(0.0f)`). The score plays one full step and is at 0..5
     remains; A score like 3.5 from the file first decreases to a whole number?
     also comes out. Return: has anything been done? */
  /* The operating system's request to "reduce activity" (#581). Panel is the same
     on the machine; It redraws itself when the setting changes. */
  let rmq = null;
  function osReducedMotion() {
    if (!rmq && typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      rmq = window.matchMedia('(prefers-reduced-motion: reduce)');
      const re = () => { try { P().rerender(); } catch (e) { /* Panel unavailable. */ } };
      if (rmq.addEventListener) rmq.addEventListener('change', re);
      else if (rmq.addListener) rmq.addListener(re);
    }
    return !!(rmq && rmq.matches);
  }

  /* SPRITES (#577). The command goes to the main process, from there to each engine; panel
     It only tells the result (if there is an error). */
  const SPRITE_ERR = {
    NO_FILE: 'No sprite file chosen',
    NOT_FILE: 'milk_img.ini could not be read',
    READ_FAILED: 'milk_img.ini could not be read',
    TOO_LARGE: 'The file is too large',
    BAD_NUM: 'The number must be between 00 and 99',
    NOT_DEFINED: 'This number is not defined in milk_img.ini',
    NO_IMG: 'The img= line is empty',
    BAD_PATH: 'Image path not accepted: a full path needs its drive letter, otherwise the path is relative to the ini file’s folder',
    UNSUPPORTED: 'Unsupported image format (JPG, PNG, BMP, GIF, WebP)',
    NOT_FOUND: 'Image not found',
  };
  const spriteErr = (code) => tr(SPRITE_ERR[code] || 'The sprite could not be launched');

  /* The list request is left to the next task: `P().apply()`
     draws it, THEN sends the setting. If asked right away the main process would be new
     It doesn't know the selected file yet, it reads the old one. IPC of the same page
     messages are processed sequentially; The setting arrives first. */
  function loadSprites(file) {
    if (!window.api || !window.api.milkdropSprites) return;
    sprFor = file;
    setTimeout(() => {
      window.api.milkdropSprites().then((r) => {
        if (sprFor !== file) return;
        sprList = r || null;
        P().rerender();
      }).catch(() => {});
    }, 0);
  }

  async function spriteCmd(req) {
    if (!window.api || !window.api.milkdropSprite) return false;
    const r = await window.api.milkdropSprite(req);
    if (r && !r.ok) P().toast((r.num ? r.num + ': ' : '') + spriteErr(r.error));
    return !!(r && r.ok);
  }

  /* Controller targets (control.js): each defined and instantiable sprite
     an action. The list is from the last reading on the panel. */
  function spriteTargets() {
    const list = sprList && Array.isArray(sprList.sprites) ? sprList.sprites : [];
    return list.filter((s) => !s.error).map((s) => ({
      action: 'mdSprite:' + s.num,
      label: 'MilkDrop · Sprite' + s.num + (s.desc || s.img ? ' · ' + (s.desc || s.img) : ''),
    }));
  }

  function act(name) {
    const cfg = P().cfg();
    const md = cfg.milkdrop || (cfg.milkdrop = window.SV.defaultConfig().milkdrop);
    // Sprite actions do not depend on presets: they work even when the preset list is empty
    if (name.indexOf('Sprite') === 0) {
      if (name === 'SpriteNewest') spriteCmd({ op: 'newest' });
      else if (name === 'SpriteOldest') spriteCmd({ op: 'oldest' });
      else if (name === 'SpriteAll') spriteCmd({ op: 'all' });
      else if (name.indexOf('Sprite:') === 0) spriteCmd({ op: 'launch', num: name.slice(7) });
      else return false;
      return true;
    }
    if (name === 'Lock') {
      const c = control(cfg);
      c.locked = c.locked !== true;
      P().apply();
      return true;
    }
    if (!presets.length) return false;
    if (name === 'Next') navForward(cfg, md);
    else if (name === 'Prev') navBack(cfg, md);
    else if (name === 'Random') go(cfg, randomPick(cfg, md));
    else if (name === 'Cut') navForward(cfg, md, true);
    else if (name === 'RateUp' || name === 'RateDown') {
      const id = liveId(md);
      const p = byId(id);
      const C = CY();
      if (!p || !C) return false;
      /* The step is removed from the ACTIVE score: in the file in the preset without points.
         from the score. "Increase" should never make a preset less frequent —
         This would be the case if a preset written as 5 in the file was reduced to 1 from an empty star. */
      const r = C.ratingOf(p, ratingsOf(cfg));
      setRating(id, name === 'RateUp' ? Math.min(5, Math.floor(r) + 1) : Math.max(0, Math.ceil(r) - 1));
    } else if (name === 'Favorite') {
      // On-screen preset enters or exits favorites (#576)
      const L = LB();
      const id = liveId(md);
      if (!L || !byId(id)) return false;
      setFavorite(id, !L.isFavorite(cfg.milkdropLibrary, id));
    } else {
      return false;
    }
    return true;
  }

  /* SCORE STARS — on-screen preset. Automatic transition preset
     the panel is not redrawn when I change it (focus would be lost); stars
     It is refreshed on the spot. 0 separate button: will not come up at all in random order
     It doesn't mean "no points". */
  let starsFor = null;
  function fillStars(wrap, cfg) {
    const el = P().el;
    const C = CY();
    const id = liveId(cfg.milkdrop || {});
    starsFor = id;
    wrap.textContent = '';
    const p = presets.find((x) => x.id === id);
    if (!p || !C) {
      wrap.appendChild(el('span', { class: 'dim-hint', text: '—' }));
      return;
    }
    /* ONLY THE SCORE YOU GIVEN IS SEEN AS A STAR (#587).
       Unrated preset appears empty; the file's own `fRating`
       It does not move to the stars. It was previously moved and no points were awarded.
       preset came with five stars — 95% of the corpus says 5 in the file —
       In other words, when I gave one point and moved to another preset, the stars appeared "broken".

       SELECTION IS NOT AFFECTED BY THIS, on purpose: random order no points awarded
       presette continues to use the score in the file (`C.ratingOf`,
       MilkDrop's rule: plugin.cpp:5795-5796). Display to selection
       changing the weight to "equalize" the library's author-given
       would quietly disrupt the distribution by points. */
    const mine = ratingsOf(cfg);
    const own = mine && Object.prototype.hasOwnProperty.call(mine, id) && isFinite(Number(mine[id]))
      ? Math.max(0, Math.min(5, Number(mine[id]))) : null;
    wrap.classList && wrap.classList.toggle('md-unrated', own === null);
    for (let k = 0; k <= 5; k++) {
      const on = own !== null && (k === 0 ? own === 0 : k <= own);
      wrap.appendChild(el('button', {
        class: 'md-star' + (k === 0 ? ' md-star0' : '') + (on ? ' on' : ''),
        type: 'button', title: String(k),
        text: k === 0 ? '0' : '',
        icon: k === 0 ? '' : (on ? 'star-fill' : 'star'),
        onclick: () => setRating(id, k),
      }));
    }
  }

  function setRating(id, k) {
    const cfg = P().cfg();
    const lib = library(cfg);
    const next = Object.assign({}, lib.ratings);
    next[id] = k;
    lib.ratings = next;
    P().apply();
  }

  function syncStars() {
    const wrap = document.getElementById('mdStars');
    const cfg = P() && P().cfg && P().cfg();
    if (wrap && cfg && cfg.milkdrop) fillStars(wrap, cfg);
    const fav = document.getElementById('mdFav');
    if (fav && cfg && cfg.milkdrop) fillFav(fav, cfg);
    /* Label box not refreshing while typing: auto switch user
       He would delete what he wrote and put the labels of another preset. */
    const box = document.getElementById('mdTagsBox');
    const typing = box && document.activeElement && box.contains(document.activeElement);
    if (box && cfg && cfg.milkdrop && !typing) fillTags(box, cfg);
  }

  /* FAVORITES AND TAGS OF THE ON-SCREEN PRESET (#576). like stars
     refreshes what's on the screen and what's on the spot; The texts are translated here because
     The refresh comes after the DOM translator. */
  function fillFav(btn, cfg) {
    const L = LB();
    const id = liveId(cfg.milkdrop || {});
    const ok = !!(L && byId(id));
    const on = ok && L.isFavorite(cfg.milkdropLibrary, id);
    setIcon(btn, on ? 'star-fill' : 'star', tr(on ? 'Favourite' : 'Add to Favourites'));
    btn.className = 'btn ghost small md-fav-live' + (on ? ' on' : '');
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    btn.disabled = !ok;
  }

/* Item whose icon changes with status (#665). If there are no SVIcons (fake DOM of tests)
     writing only; The icon name remains in the node. */
  function setIcon(n, icon, text) {
    if (window.SVIcons && n.nodeType === 1) return window.SVIcons.set(n, icon, text);
    n.textContent = text || '';
    n.icon = icon || '';
    return n;
  }

  function fillTags(box, cfg) {
    const el = P().el;
    const L = LB();
    const id = liveId(cfg.milkdrop || {});
    box.textContent = '';
    box.setAttribute('data-for', id);
    if (!L || !byId(id)) {
      box.appendChild(el('span', { class: 'dim-hint', text: '—' }));
      return;
    }
    const lib = cfg.milkdropLibrary;
    const mine = L.tagsOf(lib, id);
    box.appendChild(el('input', {
      class: 'p-in md-tags-in', type: 'text', value: mine.join(', '),
      placeholder: tr('comma-separated: calm, dance'),
      'aria-label': tr('Tags'),
      /* The written label goes to the preset of the BOX: while the box is being written
         Since it is not refreshed (`syncStars`) this is the preset —
         Although automatic switching changes what is on the screen in the meantime. */
      onchange: (e) => { setTags(id, e.target.value); },
      onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); },
      onblur: () => {
        // If the preset on the screen has changed while typing, the box now returns to it.
        setTimeout(() => {
          const b = document.getElementById('mdTagsBox');
          const c = P().cfg();
          if (b && c && c.milkdrop && b.getAttribute('data-for') !== liveId(c.milkdrop)) fillTags(b, c);
        }, 0);
      },
    }));
    /* Existing tags are added and removed with one click: in the comma box
       The browser's suggestion list would only serve the first tag. */
    const known = L.tagCounts(presets, lib);
    if (known.length) {
      const wrap = el('span', { class: 'md-tagchips' });
      for (const t of known.slice(0, 40)) {
        const on = mine.some((m) => L.fold(m) === t.key);
        wrap.appendChild(el('button', {
          class: 'md-tagchip' + (on ? ' on' : ''), type: 'button', text: '#' + t.name,
          'aria-pressed': on ? 'true' : 'false',
          title: tr(on ? 'Remove from this preset' : 'Add to this preset'),
          onclick: () => setTags(id, on ? mine.filter((m) => L.fold(m) !== t.key) : mine.concat([t.name])),
        }));
      }
      box.appendChild(wrap);
    }
  }

  /* MEASUREMENT STATUS (#571) — what the visualizer says; number and text separate
     in nodes, because the translation dictionary matches the full text. message alone
     When it changes, it is rewritten: ~30 Hz comes. */
  let lastBars = null;
  let lastBarsKey = '';
  function fillBarStatus(wrap, info) {
    const el = P().el;
    const tt = (s) => (window.SVI18n && window.SVI18n.t ? window.SVI18n.t(s) : s);
    wrap.textContent = '';
    if (!info) {
      wrap.appendChild(el('span', { text: tt('The bar counter shows here while the visualizer is open.') }));
      return;
    }
    if (info.noTempo || !info.bpm) {
      wrap.appendChild(el('span', { text: tt('No tempo found: bars cannot be counted, so changes fall back to time.') }));
      return;
    }
    wrap.appendChild(el('span', { class: 'md-num', text: info.bpm + ' BPM · ' + info.count + '/' + info.of + ' ' }));
    wrap.appendChild(el('span', { text: tt('bars') }));
  }

  /* Gauge message (admin.js): the preset that the visualizer is currently drawing.
     Stale message before manual selection is discarded because `base` does not match —
     Otherwise, the preset just released would enter the past as a new record. */
  function noteLive(mp) {
    const bars = mp && mp.bars ? mp.bars : null;
    const key = bars ? [bars.bpm, bars.count, bars.of, bars.noTempo].join('|') : '';
    if (key !== lastBarsKey) {
      lastBarsKey = key;
      lastBars = bars;
      const bs = document.getElementById('mdBarStatus');
      if (bs) fillBarStatus(bs, lastBars);
    }
    const cfg = P() && P().cfg && P().cfg();
    const md = cfg && cfg.milkdrop;
    if (!md || !mp || mp.base !== manualKey(md)) return;
    const id = mp.id || md.presetId || '';
    const h = history();
    if (h) h.note(id);
    if (id !== starsFor) syncStars();
  }

  function panel() {
    const el = P().el;
    const cfg = P().cfg();
    const md = cfg.milkdrop || (cfg.milkdrop = window.SV.defaultConfig().milkdrop);
    const rerender = () => P().apply();
    const nodes = [];

    // Common list updated with change release (#574): from it in every drawing
    if (!fromStore()) {
      if (!loaded && !loading) {
        refresh(() => P().rerender());
      } else if (!loaded) {
        staleRender = true;
      }
    }

    // Durum
    /* When automatic switching is on, the preset on the screen is NOT IN SETTING: the selection is set to the setting.
       not written (shared/milkdrop-cycle.js). The name is based on the visualizer's ~30 Hz
       updating in-place with meter message (admin.js); `data-cfg` that message
       The name to return to when you say "the preset in the setting is being drawn". Texts here
       is being translated because the update comes after the DOM translator. */
    const tt = (s) => (window.SVI18n && window.SVI18n.t ? window.SVI18n.t(s) : s);
    const current = md.name ? md.name : tt(md.source ? 'Untitled' : 'Built-in default');
    const lf = window.SVMdFollow;
    const live = lf && lf.id && (performance.now() - lf.at) < 1500 ? (lf.name || tt('Untitled')) : null;
    nodes.push(P().row('Loaded Preset', el('span', {
      id: 'mdLiveName', class: 'md-cur', 'data-cfg': current, text: live || current,
    })));
    /* SCORE (#569). The preset starts with its own `fRating`; given score
       is written to the settings. Random order weighted by score. */
    const stars = el('span', { id: 'mdStars', class: 'md-stars' });
    fillStars(stars, cfg);
    nodes.push(P().row('Rating', stars));
    /* FAVORITES AND TAGS (#576) — on-screen preset. Settings, preset
       It is written depending on your identity; The preset file is not touched. */
    const favBtn = el('button', { id: 'mdFav', type: 'button', onclick: () => act('Favorite') });
    fillFav(favBtn, cfg);
    nodes.push(P().row('Favourite', favBtn));
    const tagsBox = el('span', { id: 'mdTagsBox', class: 'md-tagsbox' });
    fillTags(tagsBox, cfg);
    nodes.push(P().row('Tags', tagsBox));

    // Verification: build status of installed preset
    if (md.source && window.SVMilkdrop) {
      try {
        // With the rule the visualizer will read (#580: MilkDrop's with compliance on)
        const p = new window.SVMilkdrop.Preset(md.source, { accurate: md.accurate !== false });
        /* Number and text in SEPARATE nodes. i18n dictionary text nodes
           matches exactly, so a combined text like '3 errors'
           it would never match and it would remain in Turkish on the English interface —
           This is exactly what it looks like in the screenshot in #559. */
        const st = el('span', { class: p.errors.length ? 'md-err' : 'md-ok' });
        if (p.errors.length) {
          st.appendChild(el('span', { icon: 'warning' }));
          st.appendChild(el('span', { class: 'md-num', text: String(p.errors.length) + ' ' }));
          st.appendChild(el('span', { text: 'errors' }));
        } else {
          st.appendChild(el('span', { icon: 'check' }));
          st.appendChild(el('span', {
            class: 'md-num',
            text: String(p.cFrame.statements + p.cPixel.statements + p.cInit.statements) + ' ',
          }));
          st.appendChild(el('span', { text: 'statements compiled' }));
        }
        nodes.push(P().row('Compilation', st));
        /* `monitor` — the preset's own debug probe. Render input
           not; The writer wants to put it into his equation and see its value. in corpus
           It says 4,489 presets (43.4%) and those lines will not be processed unless they are read.
           he was dead. ID is fixed, value says sound meter message ~30 Hz —
           the panel is not redrawn, otherwise the focus in the adjustment fields
           would disappear. Writing "—" means "preset was not written at all"; one that says 0
           preset shows 0.0000. */
        const mval = window.SVMdMonitor;
        nodes.push(P().row('monitor', el('span', {
          id: 'mdMonitorVal', class: 'md-num',
          text: (mval === null || mval === undefined) ? '—' : Number(mval).toFixed(4),
        })));
        if (p.errors.length) {
          nodes.push(el('div', { class: 'studio-note md-errbox', text: p.errors.join('\n') }));
        }
      } catch (e) {
        nodes.push(P().row('Compilation', el('span', { class: 'md-err', text: String(e.message || e) })));
      }
    }

    /* QUALITY SETTINGS (#560, items 1 and 7). Both are a visible balance:
       network density represents the squareness of meandering warps, and internal resolution represents fine
       It determines the sharpness of the shapes. Costs differ — ag
       linear, resolution SQUARE — that's why they are adjusted individually. */
    const selOf = (pairs, value, onChange) => {
      const sel = el('select', { class: 'sel' });
      for (const [v, label] of pairs) {
        const o = el('option', { value: String(v), text: label });
        if (String(v) === String(value)) o.selected = true;
        sel.appendChild(o);
      }
      sel.addEventListener('change', () => { onChange(sel.value); rerender(); });
      return sel;
    };

    nodes.push(P().row('Mesh Density', selOf([
      [24, '24x18 (fastest)'],
      [32, '32x24 (MilkDrop default)'],
      [48, '48x36'],
      [64, '64x48 (recommended)'],
      [96, '96x72'],
      [128, '128x96 (smoothest)'],
    ], md.mesh || 64, (v) => { md.mesh = Number(v); })));

    nodes.push(P().row('Internal Resolution', selOf([
      [0.75, '0.75x (low-powered machine)'],
      [1, '1x (canvas size)'],
      [1.5, '1.5x'],
      [2, '2x (sharpest)'],
    ], md.renderScale == null ? 1 : md.renderScale, (v) => { md.renderScale = Number(v); })));

    /* Migration MilkDrop's double pipeline: the old preset is not a freeze frame,
       It continues to run with its own equations and shaders. 1.7 and 2.7
       MilkDrop's own defaults (user pass/self
       transition). */
    nodes.push(P().row('Preset Transition', selOf([
      [0, 'Off (hard cut)'],
      [0.8, '0.8 seconds'],
      [1.7, '1.7 seconds (MilkDrop)'],
      [2.7, '2.7 seconds (MilkDrop automatic)'],
      [5, '5 seconds'],
    ], md.blendTime == null ? 1.7 : md.blendTime, (v) => { md.blendTime = Number(v); })));

    /* LINE DRAWING. MilkDrop line with shifted copies
       thickens; There is thickness, but the edge of the staircase remains.
       The smoothed road draws the line as a strip and its edge becomes a texel.
       extinguishes it inside. The "light protected" option is left by the old path.
       targets light (measured: ±12%), i.e. brightness of presets
       It stays in place. "Actual thickness" is physically accurate but
       wave-carrying presets become visibly fainter.

       The setting drives all THREE lines: wave, shape border, and motion
       vectors. If it were applied only to the wave, a soft image would appear in the same frame.
       The wave and a jagged border stood side by side. */
    nodes.push(P().row('Line Rendering', selOf([
      ['smooth', 'Anti-aliased (brightness preserved)'],
      ['thin', 'Anti-aliased (true width)'],
      ['milkdrop', 'MilkDrop (fattened by offset redraws)'],
    ], md.lineStyle || 'smooth', (v) => { md.lineStyle = String(v); })));

    /* FLASH LIMITATION. MilkDrop doesn't have it; added for accessibility.
       There are names in the corpus like "Definitly Not For The Epileptic"; the author of
       He knows what he's doing, everyone watching doesn't. Measured: presets
       90% are below the threshold and are not affected at all. */
    nodes.push(P().row('Flash Limiting', selOf([
      [1, 'On (cut seizure risk)'],
      [0, 'Off (raw output)'],
    ], md.flashLimit === false ? 0 : 1, (v) => { md.flashLimit = Number(v) === 1; })));

    nodes.push(el('div', {
      class: 'studio-note dim-hint',
      text: 'The criterion is WCAG 2.3.1\'s general flash: a change in relative luminance greater than 0.10, more than three times a second. Measured: 90% of presets stay under that threshold and are untouched; the limiting engages only on the remaining 10%, and even there it scales rather than clips — a flash ten times over the threshold gets through at a tenth. The limit is held per second, not per frame: 0.10 per frame at 30 fps, 0.05 on a 60 Hz display — just as strict on a high-refresh screen.',
    }));

    /* REDUCE MOVEMENT (#581). The operating system reduces movement
       The flash limiter stays on when you want it to, and the volume rises sharply.
       There is no transition and transitions take a long time. The panel says why and
       The user can override in both directions. Setting show,
       not of the scene (`milkdropControl`). */
    {
      const ctl = control(cfg);
      const rm = ctl.reduceMotion === 'on' || ctl.reduceMotion === 'off' ? ctl.reduceMotion : 'system';
      nodes.push(P().row('Reduce Motion', selOf([
        ['system', 'Follow the system'],
        ['on', 'Always'],
        ['off', 'Off (even if the system asks)'],
      ], rm, (v) => { ctl.reduceMotion = String(v); })));
      const sys = osReducedMotion();
      const on = rm === 'on' || (rm === 'system' && sys);
      const st = el('span', { class: on ? 'md-ok' : 'dim-hint' });
      st.appendChild(el('span', {
        text: on
          ? (rm === 'on' ? 'On — by this setting' : 'On — the operating system asks for reduced motion')
          : (rm === 'off' && sys ? 'Off — the system asks for it, overridden here'
            : rm === 'off' ? 'Off' : 'Off — the operating system does not ask for it'),
      }));
      nodes.push(P().row('Status', st));
      if (on) {
        nodes.push(el('div', {
          class: 'studio-note',
          text: 'The flash limiter stays on, there are no hard cuts on a rise in the sound, and transitions last 5 seconds. A manual "cut now" still cuts. Video export follows this setting ("Always") only, not the system’s.',
        }));
      }
    }

    /* LIGHT COLORS (#589). The lights match the colors of the background or theme.
       was getting it, not MilkDrop's. The choice here is Lighting
       Shortcut to Color Source in the section: When MilkDrop is selected, the previous
       The source is hidden, when you return it comes back. */
    const light = cfg.lighting || (cfg.lighting = {});
    nodes.push(P().row('Light Colors', selOf([
      [0, 'Source set in Lighting'],
      [1, 'MilkDrop picture (live)'],
    ], light.paletteSource === 'milkdrop' ? 1 : 0, (v) => {
      if (Number(v) === 1) {
        if (light.paletteSource !== 'milkdrop') light.paletteSourceSaved = light.paletteSource || 'background';
        light.paletteSource = 'milkdrop';
      } else if (light.paletteSource === 'milkdrop') {
        const back = light.paletteSourceSaved;
        light.paletteSource = back && back !== 'milkdrop' ? back : 'background';
      }
    })));
    nodes.push(el('div', {
      class: 'studio-note dim-hint',
      text: 'With the MilkDrop picture selected, the lights take their color from the current frame: the picture is cut into eight slices from left to right and the color of each slice\'s bright areas is read about 30 times a second; the order of the lights follows the order of the slices. The lighting mode still sets the brightness from the audio. Works with Dynamic Lighting, OpenRGB and Art-Net; with no MilkDrop in the scene it falls back to the background colors.',
    }));
    if (light.paletteSource === 'milkdrop' && !light.enabled
        && !(cfg.openrgb && cfg.openrgb.enabled) && !(cfg.artnet && cfg.artnet.enabled)) {
      nodes.push(el('div', {
        class: 'studio-note md-err',
        text: 'No light output is on: turn on Dynamic Lighting, OpenRGB or Art-Net in the Lighting section.',
      }));
    }

    /* MILKDROP COMPATIBILITY. Measurable alignment errors of the engine have been corrected and
       corrected values default. The key only returns VALUES
       — shaders, textures and texture units are the same in both cases;
       This leaves a single code path and a single test surface. */
    nodes.push(P().row('MilkDrop Fidelity', selOf([
      [1, 'On (MilkDrop values)'],
      [0, 'Off (the engine’s earlier approximation)'],
    ], md.accurate === false ? 0 : 1, (v) => { md.accurate = Number(v) === 1; })));

    nodes.push(el('div', {
      class: 'studio-note dim-hint',
      text: 'When on, the engine uses MilkDrop’s own values: the lattice scales of the noise textures, volume noise that really is three-dimensional, the hue shift that varies across the screen, the correct blur scale and edge darkening, the mesh transform built in MilkDrop’s own order (vertical direction, aspect, radius and angle), the warp ripple’s own scale and speed, waveform smoothing, volume-driven waveform alpha, the real amplitude and spectrum source of custom waves, the outer and inner borders, and the centre darkening. Off restores the engine’s earlier approximate values; presets run either way, only the picture differs.',
    }));

    /* FORMAT (#567). Separate axis from compliance: which MilkDrop's file rules.
       When switching to MilkDrop 2, the hard transition modes of MilkDrop 3 are hidden;
       If there is one selected, it reverts to MilkDrop 2. */
    nodes.push(P().row('Preset Format', selOf([
      ['auto', 'Automatic'],
      ['md2', 'MilkDrop 2'],
      ['md3', 'MilkDrop 3'],
    ], md.format === 'md2' || md.format === 'md3' ? md.format : 'auto', (v) => {
      md.format = String(v);
      if (md.format === 'md2' && /^md3-/.test(md.hardCut || '')) md.hardCut = 'md2';
    })));
    const liveFmt = (() => {
      try {
        const M = window.SVMilkdrop;
        return M && M.md3Features && md.source ? M.md3Features(md.source) : [];
      } catch (e) { return []; }
    })();
    nodes.push(el('div', {
      class: 'studio-note dim-hint',
      text: 'MilkDrop 3 rules mean 16 custom wave and shape slots and q1–q64; MilkDrop 2 has four slots each and q1–q32. Automatic inspects each preset as it loads and reads it with MilkDrop 3 rules if it uses the 5th and later slots, q33–q64, or get_fft and mouse in a shader. MilkDrop 3’s .milk2 double presets are read: the two presets are drawn mixed with the file’s pattern and at the file’s point (sprite sections are not yet supported). The 8 new simple waveforms, new transitions and get_fft in shaders are not here yet: nothing describes them.',
    }));
    if (liveFmt.length) {
      nodes.push(el('div', {
        class: 'studio-note',
        text: tr('The selected preset uses MilkDrop 3 extensions') + ': ' + liveFmt.map((f) => tr(FMT_LABELS[f] || f)).join(', '),
      }));
    }

    nodes.push(el('div', {
      class: 'studio-note dim-hint',
      text: 'Both presets run during a transition: their frame equations, warp meshes and shaders all run at once, and different parts of the screen turn over to the new preset at different times. It costs close to exactly twice as much: at 1280x720 with the default mesh of 64 the frame goes from 2.7 ms to 5.2 ms, which is 31% of a 60 fps budget. At the densest mesh (96) it is 67%.',
    }));

    nodes.push(el('div', {
      class: 'studio-note dim-hint',
      text: 'The cost of the internal resolution grows with the square of the factor: at 2x, four times the pixels are processed. The mesh density costs linearly, but the preset equations run again at every node.',
    }));

    /* TEXTURE PACK (#560 item 2). Presets organize their own images by name.
       wants; Preset packages do not bring those images. folder
       If it is not shown, noise is connected instead — the preset works but the pattern
       it would be wrong. */
    if (md.textureDir && !texAsked && window.api && window.api.milkdropTextures) {
      texAsked = true;
      window.api.milkdropTextures().then((r) => {
        texCount = (r && Array.isArray(r.names)) ? r.names.length : 0;
        P().rerender();
      }).catch(() => { texCount = 0; });
    }
    /* A plain container: `P().row` already sets up its own `.row`, the second
       It would inherit the flex rule and push two buttons to either end. */
    const texRow = el('span', {}, [
      el('button', {
        class: 'btn', type: 'button', icon: 'image', text: 'Choose Texture Folder',
        onclick: async () => {
          if (!window.api || !window.api.pickMilkdropTextures) {
            P().toast('Choosing a texture folder is not available.');
            return;
          }
          const r = await window.api.pickMilkdropTextures();
          if (!r || !r.ok) return;
          md.textureDir = r.dir;
          texCount = r.count;
          texAsked = true;
          rerender();
          P().rerender();
        },
      }),
    ]);
    if (md.textureDir) {
      texRow.appendChild(el('button', {
        class: 'btn', type: 'button', text: 'Remove',
        onclick: () => {
          md.textureDir = '';
          texCount = null;
          texAsked = false;
          rerender();
          P().rerender();
        },
      }));
    }
    nodes.push(P().row('Texture Pack', texRow));
    {
      /* Number and text in SEPARATE nodes: the i18n dictionary separates text nodes one-to-one
         matching, a combined text would remain in Turkish in the English interface. */
      const st = el('span', { class: md.textureDir ? 'md-ok' : 'md-err' });
      if (!md.textureDir) {
        st.appendChild(el('span', { text: 'Not chosen — noise is used in place of the preset’s own texture' }));
      } else if (texCount === null) {
        st.appendChild(el('span', { text: 'Reading…' }));
      } else if (texCount === 0) {
        st.className = 'md-err';
        st.appendChild(el('span', { text: 'There are no image files in this folder' }));
      } else {
        st.appendChild(el('span', { class: 'md-num', text: String(texCount) + ' ' }));
        st.appendChild(el('span', { text: 'images found' }));
      }
      nodes.push(P().row('Status', st));
    }
    nodes.push(el('div', {
      class: 'studio-note dim-hint',
      text: 'MilkDrop presets ask for their textures by name: a preset writing sampler_worms looks for worms.jpg in the folder. Preset packs do not ship these images; point this at the textures folder of your MilkDrop installation. Without a folder the preset still runs, only that texture is replaced with noise.',
    }));

    /* SPRITES (#577): MilkDrop's milk_img.ini file. File show
       agent does not change with the scene (`milkdropControl`). */
    {
      const ctl = control(cfg);
      const sFile = typeof ctl.spriteFile === 'string' ? ctl.spriteFile : '';
      if (sFile && sprFor !== sFile) loadSprites(sFile);
      if (!sFile && sprFor) { sprList = null; sprFor = null; }
      const sprRow = el('span', {}, [
        el('button', {
          class: 'btn', type: 'button', icon: 'image', text: 'Choose milk_img.ini',
          onclick: async () => {
            if (!window.api || !window.api.pickMilkdropSprites) {
              P().toast('Choosing a sprite file is not available.');
              return;
            }
            const r = await window.api.pickMilkdropSprites();
            if (!r || !r.ok) { if (r && r.error) P().toast(spriteErr(r.error)); return; }
            ctl.spriteFile = r.file;
            sprFor = null;
            rerender();
          },
        }),
      ]);
      if (sFile) {
        sprRow.appendChild(el('button', {
          class: 'btn', type: 'button', text: 'Refresh',
          onclick: () => { sprFor = null; P().rerender(); },
        }));
        sprRow.appendChild(el('button', {
          class: 'btn', type: 'button', text: 'Remove',
          onclick: () => { ctl.spriteFile = ''; sprList = null; sprFor = null; rerender(); },
        }));
      }
      nodes.push(P().row('Sprite File', sprRow));
      const st = el('span', { class: sFile && sprList && !sprList.error ? 'md-ok' : 'md-err' });
      if (!sFile) {
        st.appendChild(el('span', { text: 'Not chosen' }));
      } else if (!sprList) {
        st.appendChild(el('span', { text: 'Reading…' }));
      } else if (sprList.error) {
        st.appendChild(el('span', { text: spriteErr(sprList.error) }));
      } else {
        st.appendChild(el('span', { class: 'md-num', text: String(sprList.sprites.length) + ' ' }));
        st.appendChild(el('span', { text: 'sprites defined' }));
      }
      nodes.push(P().row('Status', st));
      if (sFile && sprList && !sprList.error && sprList.sprites.length) {
        const list = el('div', { class: 'md-sprites' });
        for (const s of sprList.sprites) {
          const bad = !!s.error;
          list.appendChild(el('div', { class: 'md-sprite' + (bad ? ' md-sprite-bad' : '') }, [
            el('span', { class: 'md-num', text: s.num }),
            el('span', { class: 'md-sprite-name', text: s.desc || s.img || '—' }),
            bad ? el('span', { class: 'md-err', text: spriteErr(s.error) }) : null,
            el('button', {
              class: 'btn ghost', type: 'button', icon: 'play', title: tr('Launch'), disabled: bad,
              onclick: () => spriteCmd({ op: 'launch', num: s.num }),
            }),
            el('button', {
              class: 'btn ghost', type: 'button', icon: 'stop', title: tr('Remove every sprite with this number'),
              onclick: () => spriteCmd({ op: 'kill', num: s.num }),
            }),
          ].filter(Boolean)));
        }
        nodes.push(list);
        nodes.push(el('div', { class: 'row' }, [
          el('button', { class: 'btn', type: 'button', text: 'Remove Newest', onclick: () => spriteCmd({ op: 'newest' }) }),
          el('button', { class: 'btn', type: 'button', text: 'Remove Oldest', onclick: () => spriteCmd({ op: 'oldest' }) }),
          el('button', { class: 'btn', type: 'button', text: 'Remove All', onclick: () => spriteCmd({ op: 'all' }) }),
        ]));
      }
      nodes.push(el('div', {
        class: 'studio-note dim-hint',
        text: 'A sprite is an image drawn over the MilkDrop picture and moved by its own code. Choose MilkDrop’s milk_img.ini file; image paths are relative to that file’s folder. MilkDrop’s keys work in the visualizer window too: K and two digits launch, SHIFT+K and two digits remove every sprite with that number, and in sprite mode DELETE removes the newest, SHIFT+DELETE the oldest, CTRL+K all of them. Every screen shows the same sprite; sprites are not part of video export.',
      }));
    }

    // import
    nodes.push(el('div', { class: 'row' }, [
      el('button', {
        class: 'btn', type: 'button', icon: busy ? '' : 'folder-open', text: busy || 'Add .milk Files',
        disabled: !!busy,
        onclick: async () => {
          if (!window.api || !window.api.importMilk) { P().toast('Import is not available.'); return; }
          busy = 'Reading…';
          P().rerender();
          try {
            const r = await window.api.importMilk();
            if (!r || !r.ok) { busy = ''; P().rerender(); return; }
            const M = window.SVMilkdrop;
            const items = [];
            let bad = 0;
            for (const f of r.files) {
              const parsed = M ? new M.Preset(f.text, { name: f.name, accurate: md.accurate !== false }) : null;
              if (parsed && parsed.errors.length) bad++;
              items.push({
                id: 'md_' + Math.random().toString(36).slice(2, 10),
                kind: 'milkdrop',
                name: f.name,
                source: f.text,
                updatedAt: Date.now(),
              });
            }
            if (items.length && window.api.savePresets) {
              const res = await window.api.savePresets(items);
              adoptDelta({ upsert: (res && res.saved) || [] });
            }
            busy = '';
            refresh(() => {
              P().rerender();
              P().toast(items.length + ' presets added' +
                (bad ? ' (' + bad + ' compile warnings)' : '') +
                (r.skipped ? ' — ' + r.skipped + ' files skipped' : ''));
            });
          } catch (e) {
            busy = '';
            P().rerender();
            P().toast('Import failed: ' + (e.message || e));
          }
        },
      }),
      el('button', {
        class: 'btn ghost', type: 'button', text: 'Back to Default',
        onclick: () => { load(cfg, null); rerender(); },
      }),
    ]));
    // Paket (#576): favori, etiket ve puanlar presetlerle birlikte
    nodes.push(el('div', { class: 'row' }, [
      el('button', {
        class: 'btn ghost', type: 'button', icon: 'box', text: 'Pack What Is Shown',
        title: 'Writes your own presets shown in the list to one file, with their favourites, tags and ratings',
        onclick: () => exportPack(cfg),
      }),
      el('button', {
        class: 'btn ghost', type: 'button', icon: 'import', text: 'Import Pack',
        title: 'Adds a .svpack pack with its favourites, tags and ratings',
        onclick: () => importPack(),
      }),
    ]));
    /* LIBRARY (#574): ZIP package, folder, or file on the machine
       library Showing what to add first, no unapproved duplicates. */
    nodes.push(el('div', { class: 'row' }, [
      el('button', {
        class: 'btn ghost', type: 'button', icon: 'archive', text: 'Import from ZIP Pack', disabled: !!libBusy,
        onclick: () => pickLibrary('zip'),
      }),
      el('button', {
        class: 'btn ghost', type: 'button', icon: 'folder', text: 'Import from Folder', disabled: !!libBusy,
        onclick: () => pickLibrary('folder'),
      }),
      el('button', {
        class: 'btn ghost', type: 'button', icon: 'search', text: 'Search This Computer', disabled: !!libBusy,
        title: 'Looks for MilkDrop libraries in the usual install folders and in Desktop, Downloads, Documents and Music',
        onclick: () => discoverLibraries(),
      }),
    ]));
    nodes.push(P().row('Folder Names', selOf([
      [1, 'Make tags'],
      [0, 'Don’t make tags'],
    ], control(cfg).importFolderTags === false ? 0 : 1, (v) => { control(cfg).importFolderTags = Number(v) === 1; })));
    if (libBusy) nodes.push(el('div', { id: 'mdLibProgress', class: 'studio-note', text: libBusy }));
    if (libResult) nodes.push(el('div', { class: 'studio-note md-ok', text: libResult }));
    if (libFound) {
      if (!libFound.length) {
        nodes.push(el('div', {
          class: 'studio-note dim-hint',
          text: 'No MilkDrop library was found in the usual install folders or in Desktop, Downloads, Documents and Music.',
        }));
      } else {
        const box = el('div', { class: 'md-libs' });
        for (const s of libFound) {
          /* If the search time is not enough, the numbers are lower limit ("+"); never
             If it is not counted, this is said. It is all scanned before importing. */
          const vars = { p: s.presets, t: s.textures, mb: mb(s.bytes) };
          const count = !s.searchCut ? fmt('{p} presets · {t} textures · {mb} MB', vars)
            : s.presets ? fmt('{p}+ presets · {t}+ textures · {mb}+ MB', vars) : tr('not counted');
          box.appendChild(el('div', { class: 'md-lib' }, [
            el('span', { class: 'md-lib-name', text: s.label, title: s.where || '' }),
            el('span', { class: 'md-lib-count', text: count }),
            el('button', {
              class: 'btn ghost tiny', type: 'button', text: tr('Import'), disabled: !!libBusy,
              onclick: () => confirmAndImport(s),
            }),
          ]));
        }
        nodes.push(P().row('Libraries Found', box));
        if (libFound.some((s) => s.searchCut)) {
          nodes.push(el('div', {
            class: 'studio-note dim-hint',
            text: 'The search ran out of time before it could count some libraries (+ or “not counted”); they are scanned in full before importing.',
          }));
        }
      }
      if (!libSearchDone) {
        nodes.push(el('div', {
          class: 'studio-note dim-hint',
          text: 'The search reached its time limit and some folders were not checked. If your library is not listed, choose it with “Import from Folder”.',
        }));
      }
    }
    nodes.push(el('div', {
      class: 'studio-note dim-hint',
      text: 'A ZIP pack, a folder or a library found on this computer: what will be added is shown first, and nothing is copied until you confirm. Nested folders and textures are included; presets with the same name and content are skipped. Textures go into the app’s own folder and are looked up after the texture folder you chose. No preset pack ships with the app. .milk2 (MilkDrop 3 double preset) files are added too.',
    }));

    // Search
    if (presets.length > 6) {
      nodes.push(P().row('Search', el('input', {
        class: 'p-in md-search', type: 'search', value: filter,
        placeholder: 'name, author or #tag',
        /* The filter redraws the panel, meaning this input node is deleted and
           It is replaced by a new one. Focus went with it: user
           He had to click on the box again after each letter.
           We find the new node and put the focus and cursor location back. */
        oninput: (e) => {
          filter = e.target.value;
          const caret = e.target.selectionStart;
          P().rerender();
          // Search only at the root where panels are drawn: document-wide, ahead
          // if a second sample was drawn it would focus on the wrong box
          const root = document.getElementById('sections') || document;
          const again = root.querySelector('.md-search');
          if (!again) return;
          again.focus();
          try { again.setSelectionRange(caret, caret); } catch (_) { /* browser that does not support */ }
        },
      })));
      /* THE FILTER AND THE WRITER (#576). Setting the view, not the scene: select
         It doesn't send configuration, it just redraws the panel. numbers
         inside the option, so the text is translated here. */
      const L = LB();
      if (L) {
        const lib = library(cfg);
        const viewSel = (pairs, value, onChange) => {
          const sel = el('select', { class: 'sel' });
          for (const [v, label] of pairs) {
            const o = el('option', { value: String(v), text: label });
            if (String(v) === String(value)) o.selected = true;
            sel.appendChild(o);
          }
          sel.addEventListener('change', () => { onChange(sel.value); listScroll = 0; P().rerender(); });
          return sel;
        };
        const tags = L.tagCounts(presets, lib);
        if (showSel.indexOf('tag:') === 0 && !tags.some((t) => 'tag:' + t.key === showSel)) showSel = 'all';
        const favN = presets.reduce((n, p) => n + (L.isFavorite(lib, p.id) ? 1 : 0), 0);
        nodes.push(P().row('Show', viewSel([
          ['all', tr('All Files') + ' (' + presets.length + ')'],
          ['fav', tr('Favourites') + ' (' + favN + ')'],
        ].concat(tags.map((t) => ['tag:' + t.key, '#' + t.name + ' (' + t.count + ')'])),
        showSel, (v) => { showSel = String(v); })));
        const authors = L.authorCounts(presets);
        if (authorSel && !authors.some((a) => a.key === authorSel)) authorSel = '';
        if (authors.length > 1) {
          nodes.push(P().row('Author', viewSel([['', tr('All authors')]]
            .concat(authors.map((a) => [a.key, a.name + ' (' + a.count + ')'])),
          authorSel, (v) => { authorSel = String(v); })));
        }
      }
    }

    /* LAYOUT (#575): list or grid with thumbnails. Select configuration
       It doesn't send it, it just redraws the panel. */
    const viewSel = el('select', { class: 'sel' });
    for (const [v, label] of [['list', 'List'], ['grid', 'Grid']]) {
      const o = el('option', { value: v, text: tr(label) });
      if (v === viewMode) o.selected = true;
      viewSel.appendChild(o);
    }
    viewSel.addEventListener('change', () => { setView(viewSel.value); listScroll = 0; P().rerender(); });
    nodes.push(P().row('Layout', viewSel));
    const grid = viewMode === 'grid';

    // List or grid
    const list = el('div', {
      class: grid ? 'md-grid' : 'md-list',
      onscroll: (e) => { listScroll = e.target.scrollTop; },
    });
    /* Search and filter lines are hidden in the preset; an invisible filter
       Don't let it silently narrow down the list (even when it gets down to 6 after deletion). */
    if (presets.length <= 6) { filter = ''; showSel = 'all'; authorSel = ''; }
    const vis = visible(cfg);
    const LBn = LB();
    const libNow = library(cfg);
    const keepScroll = () => {
      const box = document.querySelector(grid ? '.md-grid' : '.md-list');
      if (box) listScroll = box.scrollTop;
    };
    const removePreset = async (p) => {
      if (!(await P().confirm('"' + (p.name || p.id) + '" delete?'))) return;
      if (window.api.deletePreset) await window.api.deletePreset(p.id);
      adoptDelta({ remove: [p.id] });
      if (md.presetId === p.id) load(cfg, null);
      // His score, favorites and tags are gone too (#576): ID never comes back
      if (LBn) Object.assign(library(cfg), LBn.forget(library(cfg), p.id));
      refresh(() => rerender());
    };
    if (grid) {
      // If the texture folder or imported textures have changed, all keys will be old.
      const tsig = (md.textureDir || '') + '#' + (+libNow.textureRev || 0);
      if (thumbTexSig !== null && thumbTexSig !== tsig) thumbKeys.clear();
      thumbTexSig = tsig;
      listenThumbs();
    }
    if (!vis.length) {
      list.appendChild(el('div', {
        class: 'studio-note',
        /* The list is never empty anymore — the incumbents are always there; this
           The branch appears only if the built-in module could not be loaded. */
        text: presets.length
          ? 'No preset matches the search.'
          : 'The preset list could not be loaded. You can add the .milk files from a MilkDrop pack — they can all be selected at once.',
      }));
    }
    const makeItem = (p) => {
      const active = md.presetId === p.id;
      // Favorite and tags (#576): one-click star, tags next to name
      const fav = !!(LBn && LBn.isFavorite(libNow, p.id));
      const favBtn = LBn ? el('button', {
        class: 'md-fav' + (fav ? ' on' : ''), type: 'button', icon: fav ? 'star-fill' : 'star',
        title: fav ? 'Remove from favourites' : 'Add to favourites',
        'aria-pressed': fav ? 'true' : 'false',
        onclick: () => { keepScroll(); setFavorite(p.id, !fav); },
      }) : null;
      if (grid) {
        /* Cell: thumbnail, name, star and delete (in user preset).
           If the image of a key whose file is gone cannot be uploaded, it is requested again. */
        const key = thumbKeys.get(p.id);
        const img = el('img', {
          alt: '', draggable: 'false',
          onerror: () => {
            if (!thumbKeys.get(p.id)) return;
            thumbKeys.delete(p.id);
            paintThumb(thumbBox(p.id), undefined);
            wantThumb(p.id);
          },
        });
        if (key) img.setAttribute('src', thumbUrl(key));
        const box = el('div', { class: 'md-thumb-box', 'data-id': p.id }, [img]);
        paintThumb(box, key);
        return el('div', { class: 'md-cell' + (active ? ' active' : '') }, [
          el('button', {
            class: 'md-cell-main', type: 'button', title: (p.name || p.id),
            onclick: () => { keepScroll(); load(cfg, p); rerender(); },
          }, [box, el('span', { class: 'md-cell-name', text: (p.name || p.id) })]),
          favBtn,
          p.builtin ? null : el('button', {
            class: 'btn ghost tiny danger md-cell-del', type: 'button', icon: 'x', title: 'Delete',
            onclick: () => removePreset(p),
          }),
        ]);
      }
      const tags = LBn ? LBn.tagsOf(libNow, p.id) : [];
      return el('div', { class: 'md-item' + (active ? ' active' : '') }, [
        favBtn,
        el('button', {
          class: 'md-name', type: 'button', text: (p.name || p.id),
          onclick: () => { keepScroll(); load(cfg, p); rerender(); },
        }),
        tags.length ? el('span', { class: 'md-tagline', text: tags.map((t) => '#' + t).join(' ') }) : null,
        /* The built-in DOES NOT have a delete button: `deletePreset` as it has no file
           couldn't find it, and the line would come back on the next refresh —
           we would be showing the user a button that doesn't work. */
        p.builtin
          ? el('span', { class: 'md-builtin', text: 'built-in', title: 'Built-in Presets' })
          : el('button', {
            class: 'btn ghost tiny danger', type: 'button', icon: 'x', title: 'Delete',
            onclick: () => removePreset(p),
          }),
      ]);
    };
    /* NO LIMITS (#635). Each line is drawn in the small list; alone in big
       visible window (see `windowList`) — in a 10k library every
       Installing thousands of rows on click would stop the panel. */
    const activeIdx = vis.findIndex((p) => p.id === md.presetId);
    if (vis.length > WINDOW_MIN) {
      windowList(list, vis, makeItem, grid, activeIdx);
    } else {
      vis.forEach((p) => list.appendChild(makeItem(p)));
      if (listScroll > 0) {
        setTimeout(() => {
          list.scrollTop = listScroll;
          const active = list.querySelector(grid ? '.md-cell.active' : '.md-item.active');
          if (active) active.scrollIntoView({ block: 'nearest' });
        }, 0);
      }
      if (grid) setTimeout(() => watchThumbs(list), 0);
    }
    nodes.push(list);
    if (grid) {
      nodes.push(el('div', {
        class: 'studio-note dim-hint',
        text: 'A thumbnail shows the first two seconds of a preset, drawn with the demo sound from a black screen. Each preset is drawn once and kept, and drawn again when it changes.',
      }));
    }

    // Navigation and automatic switching
    if (presets.length > 1) {
      // Buttons and controller actions the same way (see `act`)
      const back = () => navBack(cfg, md);
      const forward = () => navForward(cfg, md);
      /* LOCK (#568). Just like MilkDrop, only auto switch and hard
         stops the passage; manual selection works. Remaining time after unlocking
         It counts from where it left off (shared/milkdrop-cycle.js). */
      const locked = control(cfg).locked === true;
      nodes.push(el('div', { class: 'row' }, [
        el('button', { class: 'btn ghost', type: 'button', icon: 'chevron-left', text: 'Previous', onclick: back }),
        el('button', { class: 'btn ghost', type: 'button', text: 'Next', onclick: forward }, [el('span', { class: 'svi-after', icon: 'chevron-right' })]),
        el('button', {
          class: 'btn ghost', type: 'button', icon: 'dice', text: 'Random',
          onclick: () => go(cfg, randomPick(cfg, md)),
        }),
        el('button', {
          id: 'mdLock', class: 'btn ghost' + (locked ? ' md-locked' : ''), type: 'button',
          icon: locked ? 'lock' : 'unlock', text: locked ? 'Locked' : 'Lock',
          title: 'Stops auto advance and hard cuts; choosing a preset by hand still works',
          'aria-pressed': locked ? 'true' : 'false',
          onclick: () => { control(cfg).locked = !locked; rerender(); },
        }),
      ]));
      /* RANGE UNIT (#571). Scale interval music's own grid: transition
         It starts on the first beat of the measure. Labels: Auto VJ's
         the same, because they say the same thing. */
      const bars = md.autoNextUnit === 'bars';
      nodes.push(P().row('Interval Unit', selOf([
        ['seconds', 'Seconds'],
        ['bars', 'Bars'],
      ], bars ? 'bars' : 'seconds', (v) => { md.autoNextUnit = String(v); })));
      if (bars) {
        nodes.push(SP().miniSlider('Auto Advance', () => (md.autoNextBars == null ? 8 : md.autoNextBars), (v) => { md.autoNextBars = Math.round(v); }, {
          min: 0, max: 64, step: 1, fmt: (v) => (v > 0 ? Math.round(v) + ' ' + tt('bars') : tt('off')),
        }));
        /* Status comes from visualizer (admin.js → `noteLive`): panel's
           own tempo estimation looks at another sound and gets another BPM
           he would say. */
        const bs = el('div', { id: 'mdBarStatus', class: 'studio-note' });
        fillBarStatus(bs, lastBars);
        nodes.push(bs);
      } else {
        nodes.push(SP().miniSlider('Auto Advance', () => md.autoNext || 0, (v) => { md.autoNext = Math.round(v); }, {
          min: 0, max: 120, step: 1, fmt: (v) => (v > 0 ? Math.round(v) + ' ' + tt('s') : tt('off')),
        }));
      }
      /* RANDOM SHARE. The next pass adds a period of 0..share to the interval;
         The share is drawn once per preset. MilkDrop's default is 16 sec
         10 sec allotment to the interval. With range off and in measure mode — range
         gives music — no meaning, not shown. */
      if (!bars && (md.autoNext || 0) > 0) {
        nodes.push(SP().miniSlider('Random Spread', () => md.autoNextRand || 0, (v) => { md.autoNextRand = Math.round(v); }, {
          min: 0, max: 30, step: 1, fmt: (v) => (v > 0 ? '+ 0–' + Math.round(v) + ' ' + tt('s') : tt('none')),
        }));
      }
      /* WHEN THE PART IS CHANGED (#582). Now Plays when you see a new song
         The next preset is according to the Transition Sequence below. from timer
         independent; The lock stops this too. */
      nodes.push(P().row('On Track Change', selOf([
        [0, 'Do nothing'],
        [1, 'Go to the next preset'],
      ], md.trackAdvance === true ? 1 : 0, (v) => { md.trackAdvance = Number(v) === 1; })));
      nodes.push(P().row('Advance Order', selOf([
        ['sequential', 'Sequential'],
        ['random', 'Random'],
      ], md.autoOrder === 'random' ? 'random' : 'sequential', (v) => { md.autoOrder = String(v); })));
      /* SELECTION BY SCORE (#569). The default in MilkDrop is on; when off
         random sequence equally likely. It only makes sense in random order. */
      if (md.autoOrder === 'random') {
        nodes.push(P().row('By Rating', selOf([
          [1, 'On (as in MilkDrop)'],
          [0, 'Off (equal chance)'],
        ], md.useRatings === false ? 0 : 1, (v) => { md.useRatings = Number(v) === 1; })));
      }
      /* POOL (#576). Automatic transition—timer, hard transition, track
         change — can only select from favorites or a tag.
         The selection is saved with the scene (`milkdrop.autoFrom`/`autoTag`). by hand
         ◀/▶/🎲 and the selection goes to all presets from the list. */
      const LP = LB();
      if (LP) {
        const lib = library(cfg);
        const tags = LP.tagCounts(presets, lib);
        const favN = presets.reduce((n, p) => n + (LP.isFavorite(lib, p.id) ? 1 : 0), 0);
        const cur = LP.poolOf(md);
        /* The chosen tag matches its most frequent spelling; no preset
           If there is nothing left, the selection still appears (with 0), but it does not silently return to "all". */
        const hit = cur.from === 'tag' ? tags.find((t) => t.key === LP.fold(cur.tag)) : null;
        const value = cur.from === 'tag' ? 'tag:' + (hit ? hit.name : cur.tag) : cur.from;
        const pairs = [
          ['all', tr('All presets')],
          ['favorites', tr('Favourites') + ' (' + favN + ')'],
        ].concat(tags.map((t) => ['tag:' + t.name, '#' + t.name + ' (' + t.count + ')']));
        if (cur.from === 'tag' && !hit) pairs.push([value, '#' + cur.tag + ' (0)']);
        nodes.push(P().row('Pool', selOf(pairs, value, (v) => {
          const s = String(v);
          if (s.indexOf('tag:') === 0) { md.autoFrom = 'tag'; md.autoTag = s.slice(4); } else { md.autoFrom = s === 'favorites' ? 'favorites' : 'all'; md.autoTag = ''; }
        })));
        const n = cur.from === 'all' ? presets.length : LP.pool(presets, md, lib).length;
        if (cur.from !== 'all') {
          nodes.push(el('div', {
            class: 'studio-note dim-hint',
            text: 'The pool limits auto advance only: the timer, hard cuts and track changes pick from it alone. Previous, Next, Random and picking from the list reach every preset.',
          }));
        }
        if (cur.from !== 'all' && n < 2) {
          nodes.push(el('div', {
            class: 'studio-note',
            text: n ? 'The pool holds one preset; auto advance is waiting. Add favourites or tag presets.'
              : 'The pool is empty; auto advance is waiting. Add favourites or tag presets.',
          }));
        }
      }
      /* HARD PASS (#568). New preset without interference when the sound suddenly rises.
         MilkDrop 2's rule and defaults; It starts OFF there too. */
      /* MilkDrop 3's modes (#567) are hidden in the MilkDrop 2 format. */
      const cuts = [['off', 'Off'], ['md2', 'MilkDrop 2 (loudness jump)']]
        .concat(md.format === 'md2' ? [] : MD3_CUTS);
      const cutNow = cuts.some((c) => c[0] === md.hardCut) ? md.hardCut : 'off';
      nodes.push(P().row('Hard Cut', selOf(cuts, cutNow, (v) => { md.hardCut = String(v); })));
      if (/^md3-/.test(cutNow)) {
        nodes.push(el('div', {
          class: 'studio-note dim-hint',
          text: 'MilkDrop 3’s modes: when bass or treble, each against its own long average, crosses the threshold and at least that long has passed since the last change, the next preset loads without a blend. Thresholds and delays come from MilkDrop 3’s own description. Mode 6 loading a particular preset on very loud bass and mode 7 adding an effect are not here, as neither is described.',
        }));
      }
      if (md.hardCut === 'md2') {
        nodes.push(SP().miniSlider('Hard Cut Threshold',
          () => (md.hardCutThreshold == null ? 2.5 : md.hardCutThreshold),
          (v) => { md.hardCutThreshold = Math.round(v * 10) / 10; },
          { min: 1, max: 6, step: 0.1, fmt: (v) => (+v).toFixed(1) }));
        nodes.push(SP().miniSlider('Threshold Recovery',
          () => (md.hardCutHalfLife == null ? 60 : md.hardCutHalfLife),
          (v) => { md.hardCutHalfLife = Math.round(v); },
          { min: 5, max: 240, step: 5, fmt: (v) => Math.round(v) + ' ' + tt('s') }));
        nodes.push(el('div', {
          class: 'studio-note dim-hint',
          text: 'When bass, mid and treble, each against its own long average, together exceed three times the threshold, the preset changes with no blend. The threshold doubles on every cut and then returns to its base, so a run of bursts does not become a run of cuts. The rule and the defaults are MilkDrop 2\'s (2.5 and 60 s); as there, the threshold\'s excess falls to a quarter by the end of the recovery time.',
        }));
      }
      /* DISPLAYS (#585). Default: selection first visualizer window
         other windows, Spout/Syphon and web output follow.
         Setting the setup, not the scene: in `milkdropControl`, when the scene changes
         Do not open and close automatically. */
      nodes.push(P().row('Displays', selOf([
        [0, 'Same preset on all'],
        [1, 'Each display picks its own'],
      ], control(cfg).independent === true ? 1 : 0, (v) => { control(cfg).independent = Number(v) === 1; })));
      nodes.push(el('div', {
        class: 'studio-note dim-hint',
        text: 'With the same preset on all, the first visualizer window makes the pick — or the Spout/Syphon window if there is none, or this preview if neither is open — and the other windows, Spout/Syphon and the web output show the same preset with the same transition. If each display picks its own, auto advance and hard cuts run separately on each; in random order every display shows a different preset. Either way the preview follows the first window.',
      }));
      nodes.push(el('div', {
        class: 'studio-note dim-hint',
        text: 'Auto advance runs on the visualizer\'s own clock: it keeps going while the panel is closed or covered by the visualizer. The preset it moves to is not written to the settings; the Loaded Preset row shows what is on screen right now. In random order the preset currently showing is never picked. Each transition takes as long as the Preset Transition setting above.',
      }));
      nodes.push(el('div', {
        class: 'studio-note dim-hint',
        text: 'The timing is MilkDrop 2\'s: the interval starts counting once the transition has finished, and the random spread is drawn once per preset. The lock stops auto advance and hard cuts; when released, the remaining time carries on from where it stopped.',
      }));
      if (bars) {
        nodes.push(el('div', {
          class: 'studio-note dim-hint',
          text: 'In bars the tempo is estimated from the visualizer\'s own audio; the BPM lock and tap tempo are the setting in Tempo & Auto VJ. A change starts on the first beat of a bar and its transition is rounded to whole beats, so it ends on a beat. With no tempo found, the preset changes every twice as many seconds as bars, and at least every 4 seconds.',
        }));
      }
      nodes.push(el('div', {
        class: 'studio-note dim-hint',
        text: 'The stars show only the rating you gave; a preset you have not rated looks empty and, in random order, is picked by the fRating value in its own file (or 3). In random order a preset comes up in proportion to its rating, and a preset rated 0 never comes up — MilkDrop 2\'s rule. The rating you give is written to the settings; the preset file is not touched. Previous and Next walk the history of what was shown, including what auto advance picked.',
      }));
    }

    nodes.push(el('div', {
      class: 'studio-note dim-hint',
      text: 'The equation blocks (per_frame, per_pixel) and the HLSL warp/composite shaders of MilkDrop 2 presets really run: all 16,346 shader stages in a 10,332-preset corpus compile. Shapes, waves, the blur chain and motion vectors are drawn; user textures, which preset files do not ship, are substituted with noise unless a texture pack is chosen.',
    }));

    return el('div', { class: 'md-panel' }, nodes);
  }

  /* Sprite list also at launch: target list of controller mapping
     (control.js) Let the MilkDrop panel see the sprites without opening it at all. */
  function init() {
    refresh();
    const cfg = P() && P().cfg && P().cfg();
    const f = cfg && cfg.milkdropControl && cfg.milkdropControl.spriteFile;
    if (typeof f === 'string' && f) loadSprites(f);
  }

  /* load and pointStackAtMilkdrop are also exposed for tests: preset
     where the voter ACTUALLY changes the scene, without setting up the panel's interface
     so that he can be tested. */
  /* Mix (#579) pulls its tracks from here: those that APPEAR in the list, i.e.
     Search and filter are valid there too. An unsaved preview is in the list
     It never provides parts because it is not available. `presetById` in the entire list
     is looking for: A mixture from the past can be retrieved even if the filter changes. */
  const visibleList = () => visible(P().cfg());
  window.SVMilkdropPanel = {
    panel, init, refresh, load, pointStackAtMilkdrop, noteLive, liveId, history, act, fillStars,
    spriteTargets, preview, previewEdit, adopt, visibleList, presetById: byId, presetByName: byName, go,
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = window.SVMilkdropPanel;
  }
})();
