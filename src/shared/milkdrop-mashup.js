/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* MILKDROP MIX (#579) — a new preset from parts of presets in the library.

   WHAT IT DOES (in our own words; MilkDrop 2's code was not read): MilkDrop 2
   can build a preset from parts of other presets — parts or
   It is chosen randomly or the preset from which each piece will come is determined individually.
   being selected. The mix here builds on the same idea in its own way: six
   track, each ENTIRELY from a preset.

     look: fade, gamma, echo, flags, main wave, edges,
              motion vectors, points
     motion — motion: per_frame_init, per_frame, per_pixel equations and
              zoom, rot, cx, cy, dx, dy, warp, sx, sy, fWarpAnimSpeed,
              fWarpScale, fZoomExponent
     waves — custom waves (wavecode_*, wave_N_*)
     shapes — custom shapes (shapecode_*, shape_N_*)
     warp — warp shader (warp_N)
     comp — compositing shader (comp_N) and blur ranges
              (b1n..b3x, b1ed): GetBlur's scale comes from them and
              compositing shader reads blur most

   THE LINES ARE COPIED AS IS, WITHOUT CHANGING THEIR NUMBERING. every key
   belonging exactly to a part; All lines of a song are from the same preset
   Since it comes, the numbers are already continuous in themselves. List of keys
   counted from the corpus (10,332 files, 86 title keys); an unknown
   title key goes to view.

   Version lines are not copied but rewritten: MilkDrop 2 shader
   it only reads if PSVERSION_WARP/PSVERSION_COMP is greater than zero, so that
   The values must be those of the preset that gives the shader.

   The link between parts is NOT and cannot be preserved: the shader of one preset is
   It may be reading the q variables written by the square equations of a preset.
   That's the nature of the mix; Same goes for MilkDrop 2. */
(function () {
  /* The rule version is in the id (idOf). Changing the TEXT of the same recipe
     every rule change increases this, which was recorded under the old rule
     Do not overwrite the file of a mix.
     1: first rules (#579).
     2: shader fragment follows MilkDrop's phase rule (#580) — version
        If a 0 is read in MilkDrop, a 0 is also written in the shader mix; 2 in 1
        It was written and the engine was drawing that shader.
     3: release lines and part tests as read by MilkDrop (#580) —
        case sensitive, if typed twice MilkDrop finds:
        The shader of a transmitter written `PSVERSION_comp=3` is written as 2, not 3. */
  const VERSION = 3;
  const SLOTS = ['look', 'motion', 'waves', 'shapes', 'warp', 'comp'];
  // Shader part can be "none": fixed path of the view (echo, gamma, flags) then it works
  const NONE = '';

  const MOTION_KEYS = new Set([
    'zoom', 'rot', 'cx', 'cy', 'dx', 'dy', 'warp', 'sx', 'sy',
    'fwarpanimspeed', 'fwarpscale', 'fzoomexponent',
  ]);
  const BLUR_KEYS = new Set(['b1n', 'b2n', 'b3n', 'b1x', 'b2x', 'b3x', 'b1ed']);
  const VERSION_KEYS = new Set(['milkdrop_preset_version', 'psversion', 'psversion_warp', 'psversion_comp']);

  /* Part of the key. Order matters: per_frame_init_N before per_frame_N
     must be tested; `wave_N_` is separated from `wave_r` in the header by a number; `warp_N`
     shader, flat `warp` motion. */
  function slotOf(key) {
    const k = String(key).trim().toLowerCase();
    if (VERSION_KEYS.has(k)) return 'version';
    if (/^per_frame_init_\d+$/.test(k) || /^per_frame_\d+$/.test(k) ||
        /^per_pixel_\d+$/.test(k) || /^per_vertex_\d+$/.test(k) || MOTION_KEYS.has(k)) return 'motion';
    if (/^wavecode_\d+_/.test(k) || /^wave_\d+_(init|per_frame|per_point)\d+$/.test(k)) return 'waves';
    if (/^shapecode_\d+_/.test(k) || /^shape_\d+_(init|per_frame)\d+$/.test(k)) return 'shapes';
    if (/^warp_\d+$/.test(k)) return 'warp';
    if (/^comp_\d+$/.test(k) || BLUR_KEYS.has(k)) return 'comp';
    return 'look';
  }

  /* Version lines as ENGINE reads (#580): `readVersions`,
     First reads of MilkDrop's Import — case sensitive,
     If typed twice, the value MilkDrop finds is `%d`. With engine adaption on
     reads the file with this rule; The phase decision of the mixture should be the same.
     If the engine is not installed (this module alone) old scan: major/minor
     case-insensitive, the last one if the entire value is a number. */
  let ENGINE = null;
  const engine = () => {
    if (ENGINE) return ENGINE;
    if (typeof window !== 'undefined' && window.SVMilkdrop && window.SVMilkdrop.readVersions) {
      ENGINE = window.SVMilkdrop;
    } else if (typeof module !== 'undefined' && typeof require === 'function') {
      try { ENGINE = require('./milkdrop.js'); } catch (e) { ENGINE = null; }
    }
    return ENGINE;
  };
  const numVal = (raw) => {
    const n = parseFloat(raw);
    return isFinite(n) && /^[\s\-+.0-9eE]+$/.test(raw) ? n : NaN;
  };

  // Only version lines, without parsing the text (for candidate testing)
  function versionsOf(text) {
    const E = engine();
    if (E && E.readVersions) return E.readVersions(String(text == null ? '' : text));
    const ver = {};
    const re = /^[ \t]*(milkdrop_preset_version|psversion_warp|psversion_comp|psversion)[ \t]*=(.*)$/gmi;
    let m;
    while ((m = re.exec(text)) !== null) ver[m[1].toLowerCase()] = numVal(m[2].replace(/\s+$/, ''));
    return ver;
  }

  /* Breaks the text into parts. Unequal rows and section headings
     falls down (the parser doesn't read them either). Return: track -> rows and
     values of version lines. */
  function split(text) {
    const out = { look: [], motion: [], waves: [], shapes: [], warp: [], comp: [] };
    for (const raw of String(text == null ? '' : text).split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line[0] === '[') continue;
      const eq = line.indexOf('=');
      if (eq < 0) continue;
      const key = line.slice(0, eq).trim().toLowerCase();
      const slot = slotOf(key);
      // Version lines are not copied but rewritten in the mix
      if (slot === 'version') continue;
      /* The line is trimmed at both ends: that's how the parser reads the line.
         Shader indentation AFTER backquote is not affected by clipping. */
      out[slot].push(line);
    }
    return { lines: out, ver: versionsOf(text) };
  }

  /* Is there a part — AS THE engine READS THE FILE with compliance on (#580):
     The reading of MilkDrop (`parseMilkMd2`) is case sensitive,
     The numbered code ends in the first missing number, in the key written twice
     MilkDrop found. Because the blend copies the rows as they are
     A line that MilkDrop does not read in the transmitter is not read in the mix; it
     That part of the preset should be ignored.

       motion — a block of equations that is not empty after comments are removed
       waves/shapes — an enabled (non-zero) block
       warp/comp — in the engine's phase rule, that phase is drawn with shaders:
         version is greater than zero and its text is not empty

     ~0.2 ms per read candidate (measured in corpus) and final text in cache:
     Six tracks of a preset are one reading. If the motor is not installed (this module
     standalone) old text tests. */
  let lastText = null;
  let lastRead = null;
  function has(text, slot) {
    if (slot === 'look') return true;
    const s = String(text == null ? '' : text);
    const E = engine();
    if (!E || !E.parseMilkMd2) {
      if (slot === 'warp' || slot === 'comp') return hasLine(s, slot) && stageVersion(versionsOf(s), slot) > 0;
      return hasLine(s, slot);
    }
    if (s !== lastText) { lastText = s; lastRead = E.parseMilkMd2(s); }
    const f = lastRead;
    if (slot === 'motion') return !!(f.init.trim() || f.perFrame.trim() || f.perPixel.trim());
    if (slot === 'waves' || slot === 'shapes') {
      const re = slot === 'waves' ? /^wavecode_\d+_enabled$/ : /^shapecode_\d+_enabled$/;
      return Object.keys(f.params).some((k) => re.test(k) && f.params[k] !== 0);
    }
    return E.stagePlan(f)[slot] === 'shader';
  }

  function hasLine(text, slot) {
    if (slot === 'look') return true;
    const s = String(text == null ? '' : text);
    let re;
    if (slot === 'motion') re = /^[ \t]*(per_frame_init_\d+|per_frame_\d+|per_pixel_\d+|per_vertex_\d+)[ \t]*=(.*)$/gmi;
    else if (slot === 'waves') re = /^[ \t]*wavecode_\d+_enabled[ \t]*=(.*)$/gmi;
    else if (slot === 'shapes') re = /^[ \t]*shapecode_\d+_enabled[ \t]*=(.*)$/gmi;
    else if (slot === 'warp') re = /^[ \t]*warp_\d+[ \t]*=(.*)$/gmi;
    else if (slot === 'comp') re = /^[ \t]*comp_\d+[ \t]*=(.*)$/gmi;
    else return false;
    let m;
    /* Explicit blocks with LAST value per key: same key twice in file
       can pass (`shapecode_2_enabled=1` in the corpus, then `=0`) and
       the parser keeps the last one. */
    const last = new Map();
    while ((m = re.exec(s)) !== null) {
      const v = m[m.length - 1];
      if (slot === 'motion') {
        // Parser discards line comment: line with only comment is considered empty
        if (v.replace(/\/\/.*$/, '').trim()) return true;
      } else if (slot === 'waves' || slot === 'shapes') {
        last.set(m[0].slice(0, m[0].indexOf('=')).trim().toLowerCase(), v);
      } else if (v.replace(/^`/, '').trim()) {
        return true;
      }
    }
    for (const v of last.values()) {
      const n = parseFloat(v);
      if (isFinite(n) && n !== 0 && /^[\s\-+.0-9eE]+$/.test(v)) return true;
    }
    return false;
  }

  /* MilkDrop's version of a stage is defined by MilkDrop's rule (#580;
     its counterpart in the engine is shared/milkdrop.js `md2Versions`, test both
     comparing): If MILKDROP_PRESET_VERSION does not exist or is less than 200
     0, PSVERSION at exactly 200 (or 2), above PSVERSION_WARP/_COMP
     (or 2). The text of the phase with version 0 is in both MilkDrop and the engine
     not readable. */
  function stageVersion(ver, slot) {
    const int = (v, d) => (typeof v === 'number' && isFinite(v) ? Math.trunc(v) : d);
    const pv = int(ver.milkdrop_preset_version, 100);
    if (pv < 200) return 0;
    if (pv === 200) return int(ver.psversion, 2);
    return int(ver['psversion_' + slot], 2);
  }

  /* Shader version of a part to be written: 0 if there is no shader line, 0 if there is
     the version of the preset that issued it at that stage — an unreadable version in MilkDrop
     The shader remains unreadable in the mix as well. Only `warp_N`/`comp_N`
     lines are looked at: blur ranges in the joining piece are also
     mistaking them for shaders in a preset that has no shaders, 308 MilkDrop
     The version line was writing for a shader that was not preset 1 (measurement). */
  function shaderVersion(parts, slot) {
    const re = slot === 'warp' ? /^warp_\d+[ \t]*=/i : /^comp_\d+[ \t]*=/i;
    if (!parts.lines[slot].some((l) => re.test(l) && l.slice(l.indexOf('=') + 1).replace(/^`/, '').trim())) return 0;
    return stageVersion(parts.ver, slot);
  }

  /* Writes the mixture. `donors`: part -> preset text. for warp and comp
     NONE ('') means "no shader"; from the preset of an undefined part view
     is coming. */
  function compose(donors) {
    const d = donors || {};
    const look = split(d.look);
    /* NONE blank text: blank text has no parts, i.e. "no shaders" separate
       He doesn't want a branch. The undefined part is from the preset of the view. */
    const parts = {};
    for (const slot of SLOTS) {
      const t = d[slot];
      parts[slot] = slot === 'look' || t === undefined || t === null ? look : split(t);
    }
    const warpV = shaderVersion(parts.warp, 'warp');
    const compV = shaderVersion(parts.comp, 'comp');
    const lines = [];
    /* Release lines are from those who provide the shader. If neither is present and your view
       If there are version lines in the preset, its values are preserved: single
       The mixture created from the preset gives itself exactly. */
    const lookHasVer = look.ver.milkdrop_preset_version > 0;
    if (warpV || compV || lookHasVer) {
      const ps = Math.max(warpV, compV) || look.ver.psversion || 2;
      lines.push('MILKDROP_PRESET_VERSION=' + (look.ver.milkdrop_preset_version > 0 ? look.ver.milkdrop_preset_version : 201));
      lines.push('PSVERSION=' + ps);
      lines.push('PSVERSION_WARP=' + warpV);
      lines.push('PSVERSION_COMP=' + compV);
    }
    lines.push('[preset00]');
    for (const slot of SLOTS) {
      for (const l of parts[slot].lines[slot]) lines.push(l);
    }
    return lines.join('\n') + '\n';
  }

  // --------------------------------------------------------------------
  // Tarif, kimlik, ad, aday
  // --------------------------------------------------------------------
  function hashString(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  // Single text of recipe: piece order fixed, "none" empty string
  const recipeKey = (r) => SLOTS.map((s) => s + ':' + (r && typeof r[s] === 'string' ? r[s] : '')).join('|');

  /* Identification from recipe: save the same mixture twice a second copy
     He doesn't let go. The version is in the ID, because if the part rules change it's the same recipe
     gives another text and the old record should not be overwritten. Two separate summaries
     (64 bit) keeps conflict at bay. */
  function idOf(recipe) {
    const k = recipeKey(recipe);
    const a = hashString(k).toString(16).padStart(8, '0');
    const b = hashString('mix:' + k + ':' + k.length).toString(16).padStart(8, '0');
    return 'md_mix' + VERSION + '_' + a + b;
  }

  const WORD = { tr: 'Blend', en: 'Mash-up' };
  const short = (s, n) => {
    const t = String(s || '').trim();
    return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t;
  };

  /* Name: the names of the presets that give words and parts (the first three separate names,
     abbreviated). In the interface language; It does not enter the source. `nameOf(id)` preset
     gives its display name (the resident name can be translated).

     Separator ": ", " · " not: translation " · " divides the text it sees into parts
     It translates separately and "Mixture" is in the dictionary ("Blend", layer mixture).
     A mixture saved in the Turkish interface will be displayed as "Blend · ..." in the English interface.
     It was read. The name remains intact as the name of the preset itself. */
  function nameFor(recipe, nameOf, lang) {
    const seen = new Set();
    const names = [];
    for (const s of SLOTS) {
      const id = recipe[s];
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const n = short(nameOf ? nameOf(id) : id, 22);
      if (n) names.push(n);
      if (names.length === 3) break;
    }
    return (WORD[lang === 'en' ? 'en' : 'tr']) + ': ' + names.join(' × ');
  }

  /* A random candidate with a piece. The list can be tens of thousands of presets:
     Instead of filtering, it randomly taps and tests, at most `tries` times. `avoid`
     The current preset in that piece should change when it is re-taken. If can't find
     null. */
  function pick(list, slot, rand, avoid, tries) {
    const L = Array.isArray(list) ? list : [];
    if (!L.length) return null;
    const r = typeof rand === 'function' ? rand : Math.random;
    const n = Math.max(1, tries || 400);
    let fallback = null;
    for (let i = 0; i < n; i++) {
      const p = L[Math.floor(r() * L.length)];
      if (!p || typeof p.source !== 'string' || !has(p.source, slot)) continue;
      if (p.id !== avoid) return p;
      fallback = p;
    }
    /* If random touch is not found (part of the preset is very sparse) list
       It is being screened from the beginning: if there is a candidate, make sure they are found. */
    for (const p of L) {
      if (p && typeof p.source === 'string' && p.id !== avoid && has(p.source, slot)) return p;
    }
    return fallback;
  }

  const api = {
    VERSION, SLOTS, NONE, slotOf, split, has, compose, recipeKey, idOf, nameFor, pick,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.SVMdMix = api;
})();
