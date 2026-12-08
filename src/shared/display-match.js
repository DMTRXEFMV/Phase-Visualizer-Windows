/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Snaps the saved screen selection to connected screens.

   Electron's display ID is not persistent: Windows does not show up when the display is reattached.
   another number when the driver is updated or the port is changed
   gives. Only when you look at the ID, the registered election becomes empty and
   "Open Visualization" was silently doing nothing.

   The trace of each screen is also stored along with the selection (position, size, is it primary).
   If the ID is not found, the screen is searched again with this trace:
     1.same location and size,
     2. same size and same primacy, if there is only one candidate,
     3. If same size, single candidate.
   If all else fails and there is a selection in the record, the primary screen is selected;
   The user wanted to open it on one screen. If there is no record (first boot), again
   primary screen. Since the list is empty in the default configuration,
   empty" is kept by a separate flag (chosen): if the user touched the boxes
   and if he removed all of them the empty list remains empty. */
(function () {
  function printOf(d) {
    const b = (d && d.bounds) || {};
    const s = (d && d.size) || b;
    return {
      x: Number(b.x) || 0, y: Number(b.y) || 0,
      w: Number(s.width) || 0, h: Number(s.height) || 0,
      primary: !!(d && d.isPrimary),
    };
  }

  function savedIds(saved) {
    if (!saved || typeof saved !== 'object') return null;
    if (Array.isArray(saved.ids)) {
      if (saved.ids.length) return saved.ids.map(Number);
      // In the old record, the list may be empty but filled with only one ID.
      return saved.id != null ? [Number(saved.id)] : [];
    }
    if (saved.id != null) return [Number(saved.id)];
    return null;
  }

  function primaryOf(displays) {
    return displays.find((d) => d && d.isPrimary) || displays[0] || null;
  }

  function matchPrint(p, displays, taken) {
    if (!p) return null;
    const free = displays.filter((d) => d && taken.indexOf(d.id) < 0);
    const same = (d) => { const q = printOf(d); return q.w === p.w && q.h === p.h; };
    const exact = free.find((d) => { const q = printOf(d); return same(d) && q.x === p.x && q.y === p.y; });
    if (exact) return exact;
    const sized = free.filter(same);
    const prim = sized.filter((d) => printOf(d).primary === !!p.primary);
    if (prim.length === 1) return prim[0];
    if (sized.length === 1) return sized[0];
    return null;
  }

  /* { ids, changed } — changed: a different list appeared than the one in the record,
     The caller should update the configuration. */
  function resolve(saved, displays) {
    const list = Array.isArray(displays) ? displays.filter(Boolean) : [];
    const want = savedIds(saved);
    const prim = primaryOf(list);
    const deliberate = !!(saved && saved.chosen === true);
    if (want === null || (!want.length && !deliberate)) return { ids: prim ? [prim.id] : [], changed: !!prim };
    if (!want.length) return { ids: [], changed: false };
    const prints = saved && saved.prints && typeof saved.prints === 'object' ? saved.prints : {};
    const out = [];
    for (const id of want) {
      if (list.some((d) => d.id === id)) {
        if (out.indexOf(id) < 0) out.push(id);
        continue;
      }
      const hit = matchPrint(prints[String(id)], list, out);
      if (hit && out.indexOf(hit.id) < 0) out.push(hit.id);
    }
    if (!out.length && prim) out.push(prim.id);
    const changed = out.length !== want.length || out.some((id, i) => id !== want[i]);
    return { ids: out, changed };
  }

  /* Trace of selected screens with ID key. */
  function prints(ids, displays) {
    const out = {};
    (ids || []).forEach((id) => {
      const d = (displays || []).find((x) => x && x.id === id);
      if (d) out[String(id)] = printOf(d);
    });
    return out;
  }

  const api = { resolve, prints, printOf };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.SVDisplayMatch = api;
})();
