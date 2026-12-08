/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* MILKDROP PRESET EDITOR — text side (#578). Interface: admin/milkdrop-editor.js.

   Splits a .milk file into editable blocks,
   writes back to the file, binds the errors to the PRESET LINE, and sets the main values
   Reads and writes (zoom, warp, rotation, fade, echo).

   The file is read the same way MilkDrop reads it (shared/milkdrop.js
   `parseMilkMd2`): lines of code as `per_frame_1`, `per_frame_2`…
   numbered and MilkDrop starts at 1 and stops at the first MISSING number; in between
   The ones after the gap do not exist for him. The editor doesn't show them either and
   When writing back, the lines are numbered continuously from 1.

   EVERYTHING WRITTEN IS IN THE FILE'S OWN FORM. To lines outside the block
   (title, wave and shape parameters, unknown keys)
   not touched; A block is written to its place in the file. Line break format
   (CRLF or LF) is protected.

   Equation rows stick in MilkDrop WITHOUT ANYTHING IN BETWEEN
   (not the end-of-line separator, `;` separates the statements). Editor lines
   writes as it is; two lines snapping together to form a single name in MilkDrop
   and it appears in the error list. */
(function () {
  // Code blocks: id, key prefix in file, shader
  const MAIN_BLOCKS = [
    { id: 'per_frame_init', prefix: 'per_frame_init_' },
    { id: 'per_frame', prefix: 'per_frame_' },
    { id: 'per_pixel', prefix: 'per_pixel_' },
    { id: 'warp', prefix: 'warp_', shader: true },
    { id: 'comp', prefix: 'comp_', shader: true },
  ];
  const WAVE_PARTS = ['init', 'per_frame', 'per_point'];
  const SHAPE_PARTS = ['init', 'per_frame'];
  /* Recognized slot: 16 (#567) in MilkDrop 3 rules. How many slots can a file contain?
     READ separate question — `slots` of `read` and `write`: in MilkDrop 2 rule
     4, and lines beyond 4 are left untouched. */
  const SLOTS = 16;

  function blockDefs() {
    const out = MAIN_BLOCKS.slice();
    for (let i = 0; i < SLOTS; i++) {
      for (const p of WAVE_PARTS) out.push({ id: 'wave_' + i + '_' + p, prefix: 'wave_' + i + '_' + p, wave: i });
    }
    for (let i = 0; i < SLOTS; i++) {
      for (const p of SHAPE_PARTS) out.push({ id: 'shape_' + i + '_' + p, prefix: 'shape_' + i + '_' + p, shape: i });
    }
    return out;
  }
  const BLOCKS = blockDefs();
  const BLOCK_BY_ID = {};
  for (const b of BLOCKS) BLOCK_BY_ID[b.id] = b;

  /* Main values: MilkDrop's file key (literal) and
     its name in equations. For the intervals slider; value range in file
     If it is outside, the slider does not trim that value, it just shows it. */
  const VALUES = [
    { id: 'zoom', key: 'zoom', name: 'zoom', min: 0.5, max: 1.5, step: 0.001, dflt: 1 },
    { id: 'warp', key: 'warp', name: 'warp', min: 0, max: 5, step: 0.01, dflt: 1 },
    { id: 'rot', key: 'rot', name: 'rot', min: -1, max: 1, step: 0.001, dflt: 0 },
    { id: 'decay', key: 'fDecay', name: 'decay', min: 0.5, max: 1, step: 0.001, dflt: 0.98 },
    { id: 'echoZoom', key: 'fVideoEchoZoom', name: 'echo_zoom', min: 0.5, max: 3, step: 0.001, dflt: 1 },
    { id: 'echoAlpha', key: 'fVideoEchoAlpha', name: 'echo_alpha', min: 0, max: 1, step: 0.01, dflt: 0 },
  ];

  /* Rows with separators. MilkDrop LF the file line by line
     reads until (fgets); CR only ends the VALUE, not the line — only
     The key after a CR does not exist for him. CRLF and LF in the corpus
     There are files with mixed text. Moved by separator line so that it is not touched
     keep it the same line byte by byte. */
  function splitKeep(text) {
    const s = String(text == null ? '' : text);
    const out = [];
    let last = 0;
    for (let i = s.indexOf('\n'); i >= 0; i = s.indexOf('\n', last)) {
      const cr = i > last && s.charCodeAt(i - 1) === 13;
      out.push({ text: s.slice(last, cr ? i - 1 : i), sep: cr ? '\r\n' : '\n' });
      last = i + 1;
    }
    if (last < s.length) out.push({ text: s.slice(last), sep: '' });
    return out;
  }
  const splitLines = (text) => splitKeep(text).map((x) => x.text);
  // Newline separator: most used in the file
  const eolOf = (text) => {
    const s = String(text || '');
    const crlf = (s.match(/\r\n/g) || []).length;
    const lf = (s.match(/\n/g) || []).length - crlf;
    return crlf >= lf && crlf > 0 ? '\r\n' : '\n';
  };
  // Key: line start to '=' or space (like MilkDrop's index)
  const keyOf = (line) => { const m = /^([^\s=]+)[ =]/.exec(line); return m ? m[1] : null; };
  // Value: up to end of line or first CR (as far as MilkDrop reads)
  const valueOf = (line) => { const m = /^[^\s=]+[ =]([^\r]*)/.exec(line); return m ? m[1] : ''; };

  // Engine: the page in the browser, the module itself in Node (tests)
  const engine = () => (typeof window !== 'undefined' && window.SVMilkdrop)
    || (typeof require === 'function' ? require('./milkdrop.js') : null);

  /* Reads the file: { blocks: { id: [line, …] }, values: { id: number|null } }.
     Blocks are the lines that MilkDrop reads (the engine's `parseMilkMd2`: from 1
     to the first missing number, which the search found on the duplicate number). of the line
     the leading backstrip (MilkDrop's insignia) is not shown; shader
     It is added to the lines while writing back. */
  function read(source, slots) {
    const lines = splitLines(source);
    const M = engine();
    const raw = {};
    if (M && M.parseMilkMd2) M.parseMilkMd2(String(source == null ? '' : source), null, raw, slots === 16 ? 16 : 4);
    const blocks = {};
    for (const b of BLOCKS) blocks[b.id] = (raw[b.prefix] || []).slice();
    const values = {};
    for (const v of VALUES) {
      let found = null;
      for (const l of lines) {
        const k = keyOf(l);
        if (k && k.toLowerCase() === v.key.toLowerCase()) {
          const n = parseFloat(valueOf(l));
          found = isFinite(n) ? n : null;
          break;
        }
      }
      values[v.id] = found;
    }
    return { blocks, values };
  }

  // Which block does a line belong to (regardless of its number); otherwise null
  function blockOfLine(line) {
    const k = keyOf(line);
    if (!k) return null;
    for (const b of BLOCKS) {
      if (k.length > b.prefix.length && k.slice(0, b.prefix.length) === b.prefix && /^\d+$/.test(k.slice(b.prefix.length))) {
        /* The `per_frame_` prefix would also hold `per_frame_init_1`: from number
           There must be only one number first, not `init_1`. */
        return b.id;
      }
    }
    return null;
  }

  /* Number text: six digits (%f of MilkDrop), trailing zeros
     is rolled up to its own number of digits or at least three. value no
     The time is not shortened: 1.2345 is written as 1.2345 even though there are three digits in the file. */
  const numText = (n, like) => {
    const m = like ? /\.(\d+)/.exec(like) : null;
    const keep = m ? Math.min(6, Math.max(3, m[1].length)) : 3;
    let s = (Math.abs(n) < 1e-12 ? 0 : n).toFixed(6);
    const dot = s.indexOf('.');
    while (s.length - dot - 1 > keep && s.endsWith('0')) s = s.slice(0, -1);
    return s;
  };

  /* Writes the edited blocks and values to the file. `blocks` not given
     The block remains as it is in the file (without renumbering). a block
     It replaces the FIRST line in the file; if there is none in the file: wave and
     shape code after its own parameters, others at the end of the file,
     MilkDrop's own order. */
  function write(source, blocks, values, slots) {
    const eol = eolOf(source);
    const items = splitKeep(source);
    /* Only CHANGED blocks are written: the same block is in the given block file.
       It remains with its lines, location and number (file byte by byte).
       keep it the same; According to MilkDrop's search, the order is irrelevant anyway). */
    const now = read(source, slots);
    const want = {};
    for (const id in (blocks || {})) {
      if (!BLOCK_BY_ID[id]) continue;
      const a = blocks[id] || [];
      const b = now.blocks[id] || [];
      if (a.length !== b.length || a.some((x, i) => x !== b[i])) want[id] = a;
    }
    const out = [];
    const placed = new Set();
    const lineOf = (b, v, i) => ({ text: b.prefix + (i + 1) + '=' + (b.shader ? '`' : '') + v, sep: eol });
    /* He puts a line in between. If the file does not end with a line break (separator of the last element
       empty) keep ending like this: that element gets separator, new last element
       He doesn't take it. */
    const insert = (at, chunk) => {
      if (!chunk.length) return;
      const prev = out[at - 1];
      if (prev && prev.sep === '' ) { prev.sep = eol; chunk[chunk.length - 1].sep = ''; }
      out.splice(at, 0, ...chunk);
    };
    for (const it of items) {
      const id = blockOfLine(it.text);
      if (id && Object.prototype.hasOwnProperty.call(want, id)) {
        if (!placed.has(id)) {
          const b = BLOCK_BY_ID[id];
          const chunk = want[id].map((v, i) => lineOf(b, v, i));
          // If the block is empty, the separator of the new line should not be lost.
          if (chunk.length) chunk[chunk.length - 1].sep = it.sep;
          out.push(...chunk);
          placed.add(id);
        }
        continue;
      }
      out.push({ text: it.text, sep: it.sep });
    }
    // Dosyada olmayan bloklar
    for (const b of BLOCKS) {
      if (placed.has(b.id) || !Object.prototype.hasOwnProperty.call(want, b.id) || !want[b.id].length) continue;
      const own = b.wave !== undefined ? 'wavecode_' + b.wave + '_' : b.shape !== undefined ? 'shapecode_' + b.shape + '_' : '';
      let at = -1;
      if (own) {
        for (let i = 0; i < out.length; i++) {
          const k = keyOf(out[i].text);
          if (k && k.indexOf(own) === 0) at = i;
          // The same wave/shape is also added to the previously written lines of code.
          const id = blockOfLine(out[i].text);
          const d = id && BLOCK_BY_ID[id];
          if (d && ((b.wave !== undefined && d.wave === b.wave) || (b.shape !== undefined && d.shape === b.shape))) at = i;
        }
      }
      insert(at >= 0 ? at + 1 : out.length, want[b.id].map((v, i) => lineOf(b, v, i)));
      placed.add(b.id);
    }
    // Values: in place of existing line, or before first line of code
    for (const v of VALUES) {
      if (!values || values[v.id] === undefined || values[v.id] === null) continue;
      const n = Number(values[v.id]);
      if (!isFinite(n)) continue;
      // The row of the constant value is as is (not `fDecay=0.9` or `0.900`)
      if (now.values[v.id] !== null && now.values[v.id] === n) continue;
      const hit = out.findIndex((l) => { const k = keyOf(l.text); return k && k.toLowerCase() === v.key.toLowerCase(); });
      if (hit >= 0) {
        out[hit].text = v.key + '=' + numText(n, valueOf(out[hit].text));
      } else {
        let at = out.findIndex((l) => blockOfLine(l.text) !== null);
        if (at < 0) at = out.length;
        insert(at, [{ text: v.key + '=' + numText(n), sep: eol }]);
      }
    }
    return out.map((l) => l.text + l.sep).join('');
  }

  // ------------------------------------------------------------------ hatalar

  /* It combines a block of equations the same way MilkDrop does, and each
     It keeps track of which line the character comes from. Comment gets cut line by line
     (`//` and `\\`, MilkDrop's pronunciation), the lines stick. */
  function glue(lines) {
    let text = '';
    const lineAt = [];
    lines.forEach((l, i) => {
      const a = l.indexOf('//');
      const b = l.indexOf('\\\\');
      const cut = a < 0 ? b : b < 0 ? a : Math.min(a, b);
      const s = cut < 0 ? l : l.slice(0, cut);
      text += s;
      for (let k = 0; k < s.length; k++) lineAt.push(i);
    });
    return { text, lineAt };
  }

  /* Divides into statements at top-level `;`s (brackets and square brackets)
     contents are part of the statement: MilkDrop turns them into a sequence operation).
     Each statement: line of text and the first filled character. */
  function statements(lines) {
    const { text, lineAt } = glue(lines);
    const out = [];
    let depth = 0;
    let start = 0;
    const flush = (end) => {
      const s = text.slice(start, end);
      const lead = s.length - s.replace(/^\s+/, '').length;
      if (s.trim()) out.push({ text: s, line: lineAt[start + lead] !== undefined ? lineAt[start + lead] : 0 });
    };
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (c === '(' || c === '[') depth++;
      else if ((c === ')' || c === ']') && depth > 0) depth--;
      else if (c === ';' && depth === 0) { flush(i); start = i + 1; }
    }
    flush(text.length);
    return out;
  }

  // The first function name called in the statement that the engine does not recognize; otherwise ''
  function unknownCall(text, M, md2) {
    if (!M || typeof M.callNames !== 'function') return '';
    const known = new Set(M.callNames(!!md2).map((n) => String(n).toLowerCase()));
    const re = /([A-Za-z_][A-Za-z0-9_]*)\s*\(/g;
    let m;
    while ((m = re.exec(text))) {
      if (!known.has(m[1].toLowerCase())) return m[1];
    }
    return '';
  }

  // Parenthesis balance: the first parenthesis that remains open or closes extra
  function balance(text) {
    let depth = 0;
    for (const c of text) {
      if (c === '(' || c === '[') depth++;
      else if (c === ')' || c === ']') { if (--depth < 0) return 'paren-close'; }
    }
    return depth > 0 ? 'paren-open' : '';
  }

  /* Errors of equation blocks: { block, line (from 0), code, detail, text }.
     Each statement is parsed individually, the error goes to the line where that statement starts.
     is written and the PRESET text of the statement is given — the engine's preprocessed
     code (`_set(…)`) is not. `code`: 'paren-open' | 'paren-close' | 'parse';
     Shorthand for the `detail` parser in 'parse'. `md2` MilkDrop reading
     (concordance on): there a single incorrect statement drops the entire block; this too
     It is said with `code: 'dropped'` and `line: -1`. */
  function diagnose(blocks, M, md2) {
    const out = [];
    if (!M || !M.parse) return out;
    for (const b of BLOCKS) {
      if (b.shader) continue;
      const lines = (blocks && blocks[b.id]) || [];
      if (!lines.length) continue;
      let bad = 0;
      for (const st of statements(lines)) {
        const text = st.text.trim().replace(/\s+/g, ' ').slice(0, 90);
        const par = balance(st.text);
        if (par) {
          bad++;
          out.push({ block: b.id, line: st.line, code: par, detail: '', text });
          continue;
        }
        let errs = [];
        try {
          const r = M.parse(st.text, md2 ? { md2: true } : undefined);
          errs = (r && r.errors) || [];
        } catch (e) {
          errs = [String((e && e.message) || e)];
        }
        if (errs.length) {
          bad++;
          const unknown = unknownCall(st.text, M, md2);
          if (unknown) {
            out.push({ block: b.id, line: st.line, code: 'unknown-func', detail: unknown, text });
            continue;
          }
          // Parser's word; The generated code behind is discarded
          const detail = String(errs[0]).split(' — ')[0].replace(/\s*\(line \d+[^)]*\)/, '').trim();
          out.push({ block: b.id, line: st.line, code: 'parse', detail, text });
        }
      }
      if (bad && md2) out.push({ block: b.id, line: -1, code: 'dropped', detail: '', text: '' });
    }
    return out;
  }

  // Names of assignments in the tree (including compound assignments)
  function assignedNames(node, into) {
    if (!node || typeof node !== 'object') return into;
    if (Array.isArray(node)) { for (const n of node) assignedNames(n, into); return into; }
    if (node.k === 'assign' && node.name) into.add(String(node.name).toLowerCase());
    for (const k in node) {
      const v = node[k];
      if (v && typeof v === 'object') assignedNames(v, into);
    }
    return into;
  }

  // Is there a place on the tree where this name is READ?
  function readsName(node, name) {
    if (!node || typeof node !== 'object') return false;
    if (Array.isArray(node)) return node.some((n) => readsName(n, name));
    if (node.k === 'var' && String(node.name).toLowerCase() === name) return true;
    for (const k in node) {
      const v = node[k];
      if (v && typeof v === 'object' && readsName(v, name)) return true;
    }
    return false;
  }
  // First assignment of this name: { relative } — calculates value from itself
  function firstAssign(node, name) {
    if (!node || typeof node !== 'object') return null;
    if (Array.isArray(node)) {
      for (const n of node) { const r = firstAssign(n, name); if (r) return r; }
      return null;
    }
    if (node.k === 'assign' && String(node.name).toLowerCase() === name) {
      return { relative: !!node.compound || readsName(node.v, name) };
    }
    for (const k in node) {
      const v = node[k];
      if (v && typeof v === 'object') { const r = firstAssign(v, name); if (r) return r; }
    }
    return null;
  }

  /* Which main value preset's equations rewrite in each frame:
     { valueId: { block, line, relative } } — first line. MilkDrop every
     At the beginning of the frame, it returns these values to those in the file and with per_frame
     per_pixel then writes; It doesn't stay after the first frame that init writes.
     `relative`: the value is calculated from itself (`zoom = zoom*1.01`, `+=`) —
     The value in the file is where the account starts; if not (`zoom = 1.007 + …`)
     The value in the file never reaches the image. */
  function overrides(blocks, M, md2) {
    const out = {};
    if (!M || !M.parse) return out;
    for (const id of ['per_frame', 'per_pixel']) {
      const lines = (blocks && blocks[id]) || [];
      for (const st of statements(lines)) {
        let ast;
        try { ast = M.parse(st.text, md2 ? { md2: true } : undefined); } catch (e) { continue; }
        for (const v of VALUES) {
          if (out[v.id]) continue;
          const a = firstAssign(ast, v.name);
          if (a) out[v.id] = { block: id, line: st.line, relative: a.relative };
        }
      }
    }
    return out;
  }

  /* Maps the GLSL compiler line to the shader line of the preset. translator
     rewrites lines (numbers, types, samplers), i.e. line
     The number does not hold directly; The row with the most common symbols is selected.
     -1 if none are similar enough. */
  function nearestLine(srcLines, glslLine) {
    const toks = (s) => new Set(String(s || '').replace(/\/\/.*$/, '').match(/[A-Za-z_][A-Za-z0-9_]*/g) || []);
    const g = toks(glslLine);
    if (!g.size) return -1;
    let best = -1;
    let score = 0;
    (srcLines || []).forEach((l, i) => {
      const s = toks(l);
      if (!s.size) return;
      let common = 0;
      for (const t of s) if (g.has(t)) common++;
      const sc = common / Math.max(s.size, g.size);
      if (sc > score) { score = sc; best = i; }
    });
    return score >= 0.5 ? best : -1;
  }

  // Lines from the compiler log: `ERROR: 0:123: …`
  function glslErrors(log) {
    const out = [];
    for (const l of String(log || '').split(/\r?\n/)) {
      const m = /^\s*ERROR:\s*\d+:(\d+):\s*(.*)$/.exec(l);
      if (m) out.push({ line: +m[1], message: m[2].trim() });
      else if (/ERROR/.test(l)) out.push({ line: 0, message: l.trim() });
    }
    return out;
  }

  const api = {
    BLOCKS, VALUES, SLOTS, read, write, blockOfLine, statements, diagnose, overrides,
    nearestLine, glslErrors, assignedNames,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.SVMdEdit = api;
})();
