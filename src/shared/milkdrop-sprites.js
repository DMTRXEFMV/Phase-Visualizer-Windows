/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* MILKDROP SPRITES (#577) — `milk_img.ini`.

   MilkDrop 2 draws hand-summoned images during the show: each
   an image, initialization code running once, code running every frame, and a
   defined in `milk_img.ini` with color key; K + with two digit number
   is being started. This file is the pure part — reading the ini, up to 16
   keeping the sprites in the slots, running their code, and setting up the quadrant.
   The drawing is in the engine (modes/milkdrop.js), the files and commands are in the main process.

   Behavior taken from MilkDrop 2's source and its own documentation (example
   descriptions of milk_img.ini) were first written in our own words, the code is
   Established from recipe; No rows were retrieved from the source. Document the source
   Where there is conflict, the source is valid, it is written one by one below.

   The equation language runs through the same compiler as the presets (shared/
   milkdrop.js): same functions, same security — no preset text
   string is not executed as code. */
(function () {
  /* Up to 16 sprites simultaneously; numbers 00..99. */
  const SLOTS = 16;

  // Readable variables: each QR code is written BEFORE it is executed.
  const INPUTS = ['time', 'frame', 'fps', 'progress', 'bass', 'mid', 'treb',
    'bass_att', 'mid_att', 'treb_att'];

  /* The beginning of read/write variables. PERMANENT from frame to frame: each
     The frame is not reset, the code sees what it writes once in the next frame.
     `burn` starts at 1: sprites follow feedback by default
     leaving. */
  const DEFAULTS = {
    x: 0.5, y: 0.5, sx: 1, sy: 1, repeatx: 1, repeaty: 1,
    rot: 0, flipx: 0, flipy: 0,
    r: 1, g: 1, b: 1, a: 1,
    blendmode: 0, done: 0, burn: 1,
  };

  // ==========================================================================
  // milk_img.ini
  // ==========================================================================
  /* Two-digit string in the format Number "07"; 0..99 or non-number
     null. */
  function spriteNum(n) {
    const v = typeof n === 'string' && /^\s*\d{1,2}\s*$/.test(n) ? parseInt(n, 10)
      : (Number.isInteger(n) ? n : NaN);
    if (!(v >= 0 && v <= 99)) return null;
    return v < 10 ? '0' + v : String(v);
  }

  /* INI integer. Windows' reader is hexadecimal with `0x` prefix, otherwise
     reads tens and stops where the number ends; no value or
     default if unreadable. The color key is `0xRRGGBB` in the document.
     is being written. */
  function iniInt(v, def) {
    if (typeof v !== 'string') return def;
    const s = v.trim();
    let m = /^0x([0-9a-f]+)/i.exec(s);
    if (m) return parseInt(m[1], 16) >>> 0;
    m = /^[+-]?\d+/.exec(s);
    return m ? parseInt(m[0], 10) : def;
  }

  /* Comment on line: after `//` or `\\`, to end of line. MilkDrop
     He considers both as comments; The compiler only recognizes the first one. */
  function stripComment(line) {
    const a = line.indexOf('//');
    const b = line.indexOf('\\\\');
    const cut = a < 0 ? b : (b < 0 ? a : Math.min(a, b));
    return cut < 0 ? line : line.slice(0, cut);
  }

  /* Reads `milk_img.ini`.

     Return: { defs: Map<"07", def>, errors: [] }. Description:
       { num, img, colorkey, init, code, desc }

     Rules:
       - chapter name `[img07]`, case does not matter; from the first title
         everything before (long description of sample file) is ignored;
       - keys are also case insensitive; If the same key is written twice, FIRST
         valid (so is Windows' reader);
       - Comment line starting with `;`; quotes if the value is in double quotes
         is thrown away;
       - `init_1`, `init_2`, ... and `code_1`, `code_2`, ... starting from 1
         Reading up to the FIRST MISSING number — in the file with spaces in between
         The aftermath is unreadable, also on MilkDrop. A blank line is not "missing";
       - color key first, formerly `colorkey_lo`, then `colorkey`:
         If both are present, the new one is valid. Default 0 (black);
       - If `img` is empty, the definition is still listed but cannot be initialized. */
  function parseImgIni(text) {
    const defs = new Map();
    const errors = [];
    const sections = new Map();
    let cur = null;
    const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      const t = raw.trim();
      if (!t || t[0] === ';') continue;
      const h = /^\[\s*([^\]]*?)\s*\]/.exec(t);
      if (h) {
        const m = /^img(\d{1,2})$/i.exec(h[1]);
        const num = m ? spriteNum(m[1]) : null;
        if (num) {
          cur = sections.get(num);
          if (!cur) { cur = new Map(); sections.set(num, cur); }
        } else {
          cur = null;
        }
        continue;
      }
      if (!cur) continue;
      const eq = raw.indexOf('=');
      if (eq <= 0) continue;
      const key = raw.slice(0, eq).trim().toLowerCase();
      if (!key || cur.has(key)) continue;
      let val = raw.slice(eq + 1).trim();
      if (val.length >= 2 && val[0] === '"' && val[val.length - 1] === '"') val = val.slice(1, -1);
      cur.set(key, val);
    }
    const block = (s, prefix) => {
      const out = [];
      for (let n = 1; s.has(prefix + n); n++) out.push(stripComment(s.get(prefix + n)));
      return out.join('\n');
    };
    for (const [num, s] of sections) {
      let ck = iniInt(s.get('colorkey_lo'), 0);
      ck = iniInt(s.get('colorkey'), ck);
      const def = {
        num,
        img: s.get('img') || '',
        colorkey: (ck >>> 0) & 0xFFFFFF,
        init: block(s, 'init_'),
        code: block(s, 'code_'),
        desc: s.get('desc') || '',
      };
      if (!def.img) errors.push(num + ': image is missing');
      defs.set(num, def);
    }
    return { defs, errors };
  }

  // ==========================================================================
  // Yuvalar ve kod
  // ==========================================================================
  class SpriteSet {
    /* M: API (compile, Pool) exported by shared/milkdrop.js. */
    constructor(M) {
      this.M = M;
      this.slots = new Array(SLOTS).fill(null);
      this.launches = 0; // startup order: newest / oldest from here
      /* MilkDrop 2 fit (#580): sprite code also uses MilkDrop's expression
         It runs with its compiler. The key shared by the compiled code; engine
         It says (setAccurate) in every frame. Internal function names (`_aboeq` …)
         When the sprite is initialized, it is recognized according to the current value. */
      this.mode = { md2: true };
    }

    setAccurate(on) { this.mode.md2 = on !== false; }

    count() { return this.slots.reduce((n, s) => n + (s ? 1 : 0), 0); }

    /* Initializes the sprite, returning its slot (-1: failed to initialize).

       o: { seed, time, frame, key? }
         seed — The seed of `rand`. Same sprite on multiple screens
                 It comes with an initialization command to see random numbers.
         time, frame — current time and frame of the engine; sprite's `time` and
                 `frame` is counted accordingly.
         key — the ID of the image (the engine shares the texture accordingly).

       Slot: first empty slot; empty or the OLDEST initialized one is discarded and replaced
       passing ("smallest starting frame" in MilkDrop; in the same frame
       lower numbered slot if they are initialized). */
    launch(def, o) {
      if (!def || !def.img) return -1;
      const opt = o || {};
      let slot = this.slots.indexOf(null);
      if (slot < 0) {
        slot = 0;
        for (let i = 1; i < SLOTS; i++) {
          if (this.slots[i].startFrame < this.slots[slot].startFrame) slot = i;
        }
      }
      const M = this.M;
      const pool = new M.Pool();
      /* Sequence: all variables zero (new pool), outputs to default,
         then initialization code ONCE. Read variables are currently zero —
         In MilkDrop, the initialization code does not see frame inputs either. */
      for (const k of INPUTS) pool.set(k, 0);
      for (const k of Object.keys(DEFAULTS)) pool.set(k, DEFAULTS[k]);
      const seed = (Number(opt.seed) >>> 0) || 1;
      const eel = { mode: this.mode, md2Funcs: this.mode.md2 };
      const init = M.compile(def.init || '', pool, Object.assign({ seed }, eel));
      const code = M.compile(def.code || '', pool, Object.assign({ seed: (seed ^ 0x9e3779b9) >>> 0 || 1 }, eel));
      init.run(pool.values);
      this.slots[slot] = {
        num: def.num,
        key: opt.key || def.img,
        colorkey: (Number(def.colorkey) >>> 0) & 0xFFFFFF,
        pool,
        code,
        startTime: Number(opt.time) || 0,
        startFrame: Number(opt.frame) || 0,
        order: ++this.launches,
        warn: [init.error, code.error].filter(Boolean).join(' · '),
      };
      return slot;
    }

    kill(slot) { if (slot >= 0 && slot < SLOTS) this.slots[slot] = null; }

    // ALL sprites with number `num` (MilkDrop: SHIFT+K + two digits)
    killNum(num) {
      const n = spriteNum(num);
      for (let i = 0; i < SLOTS; i++) if (this.slots[i] && this.slots[i].num === n) this.slots[i] = null;
    }

    killAll() { this.slots.fill(null); }

    // DELETE: last started; SHIFT+DELETE: most recently started
    killNewest() { this._killBy((a, b) => a.order > b.order); }
    killOldest() { this._killBy((a, b) => a.order < b.order); }
    _killBy(better) {
      let pick = -1;
      for (let i = 0; i < SLOTS; i++) {
        const s = this.slots[i];
        if (s && (pick < 0 || better(s, this.slots[pick]))) pick = i;
      }
      if (pick >= 0) this.slots[pick] = null;
    }

    /* One frame: runs each sprite's code in slot order and draws
       Returns the list. The sprite that says `done` is in the list of this frame.
       IT TAKES (it is drawn for the last time, printed if desired) and then it is thrown away.

       inp: { time, frame, fps, progress, bass, mid, treb, bass_att,
              mid_att, treb_att } — that frame of the engine. */
    step(inp) {
      const out = [];
      for (let i = 0; i < SLOTS; i++) {
        const s = this.slots[i];
        if (!s) continue;
        const P = s.pool;
        P.set('time', (Number(inp.time) || 0) - s.startTime);
        P.set('frame', (Number(inp.frame) || 0) - s.startFrame);
        for (const k of ['fps', 'progress', 'bass', 'mid', 'treb', 'bass_att', 'mid_att', 'treb_att']) {
          P.set(k, Number(inp[k]) || 0);
        }
        s.code.run(P.values);
        const d = readOutputs(P);
        d.slot = i;
        d.num = s.num;
        d.key = s.key;
        d.colorkey = s.colorkey;
        out.push(d);
        if (d.done) this.slots[i] = null;
      }
      return out;
    }
  }

  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const fin = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d);

  /* Outputs leading to drawing: Interlocked with MilkDrop's borders.
     Position and size ±1000, repeat 0.01..100, color and alpha 0..1, blend
     mode integer 0..4 (truncating, not rounding). */
  function readOutputs(P) {
    const g = (k) => fin(P.get(k), DEFAULTS[k]);
    return {
      x: clamp(g('x'), -1000, 1000), y: clamp(g('y'), -1000, 1000),
      sx: clamp(g('sx'), -1000, 1000), sy: clamp(g('sy'), -1000, 1000),
      rot: g('rot'),
      flipx: g('flipx') !== 0, flipy: g('flipy') !== 0,
      repeatx: clamp(g('repeatx'), 0.01, 100), repeaty: clamp(g('repeaty'), 0.01, 100),
      blendmode: clamp(Math.trunc(g('blendmode')), 0, 4),
      r: clamp(g('r'), 0, 1), g: clamp(g('g'), 0, 1), b: clamp(g('b'), 0, 1), a: clamp(g('a'), 0, 1),
      done: g('done') !== 0,
      burn: g('burn') !== 0,
    };
  }

  // ==========================================================================
  // quadrilateral
  // ==========================================================================
  /* The four corners of the sprite are in GL clipping space (y UP): top left, top right,
     bottom left, bottom right — TRIANGLE_STRIP sequence. Each vertex [x, y, u, v].

     The calculation is done on MilkDrop's screen plane: x left to right, y
     FROM TOP to bottom -1..1 (document: "x 0 on the left, y 0 on top"). probe y
     It is turned and switched to GL.

       1. vertices (±sx, ±sy); flipx swaps x's, flipy swaps rows;
       2. Aspect of the picture: in the wide picture the y's are multiplied by h/w, in the long picture
          In the picture x's are divided by h/w;
       3. rotation (x cos − y sin, x sin + y cos) — positive angle in this plane
          CLOCKWISE on the screen. Document "π/2 90° counterclockwise"
          says; formula of the source, time in one orientation where the image appears flat
          It gives direction. The source is valid;
       4th translation: center (2x − 1, 2y − 1);
       5. Aspect of the screen, AFTER offset: y's with W/H in wide screen
          multiplying, x's divided by W/H on narrow screen — size screen
          According to its WIDTH, it remains square by pixel. The location is also
          scaling: vertical range visible on widescreen
          y ∈ [0.5 − 0.5·H/W, 0.5 + 0.5·H/W], 0.22..0.78 at 16:9. of the document
          "y 0 above, 1 below" is only correct on a square screen; Even at 4:3
          y = 0 extends from the top of the screen. The source is valid.

     CONSCIOUS DEVIATION: MilkDrop is a 4:3 feedback texture here
     makes a third correction that assumes and undoes, but
     In each frame, it performs the application only in the last frame. Sprites on widescreen
     It was stretched by (W/H)/(4/3) times vertically, but the feedback trace was not stretched.
     The feedback buffer is the same aspect as the window; Neither of them are implemented.

     Texture: (0,0) (1,0) (0,1) (1,1) of the corners, the top line of the image is the rectangle
     on the upper edge. Again from the center: u = (u0 − 0.5)·repeatx + 0.5. */
  function spriteQuad(d, imgW, imgH, W, H) {
    const X = [-d.sx, d.sx, -d.sx, d.sx];
    const Y = [-d.sy, -d.sy, d.sy, d.sy];
    if (d.flipx) { X[0] = d.sx; X[1] = -d.sx; X[2] = d.sx; X[3] = -d.sx; }
    if (d.flipy) { Y[0] = d.sy; Y[1] = d.sy; Y[2] = -d.sy; Y[3] = -d.sy; }
    const ar = imgW > 0 && imgH > 0 ? imgH / imgW : 1;
    for (let k = 0; k < 4; k++) {
      if (ar < 1) Y[k] *= ar; else X[k] /= ar;
    }
    const c = Math.cos(d.rot), s = Math.sin(d.rot);
    const cx = d.x * 2 - 1, cy = d.y * 2 - 1;
    const A = W > 0 && H > 0 ? W / H : 1;
    const U = [0, 1, 0, 1], V = [0, 0, 1, 1];
    const out = new Float32Array(16);
    for (let k = 0; k < 4; k++) {
      let x = X[k] * c - Y[k] * s + cx;
      let y = X[k] * s + Y[k] * c + cy;
      if (A > 1) y *= A; else x /= A;
      out[k * 4] = x;
      out[k * 4 + 1] = -y;
      out[k * 4 + 2] = (U[k] - 0.5) * d.repeatx + 0.5;
      out[k * 4 + 3] = (V[k] - 0.5) * d.repeaty + 0.5;
    }
    return out;
  }

  /* Vertex color and blend of blend modes. Color = texture × vertex color.

       0 blend vertex (r,g,b), alpha a — ignoring ALPHA of texture;
                  src·α + dst·(1−α)
       1 decal corner (r·a, g·a, b·a), no blend: replaces target
       2 additive vertices (r·a, g·a, b·a); src+dst
       3 srccolor corner white, r/g/b/a neutral; src·src + dst·(1−src)
       4 colorkey vertex (r,g,b), alpha tap alpha × a; src·α + dst·(1−α)

     The vertex color is reduced to 8 bits by MilkDrop rounding (truncation); values
     It is already clamped to 0..1. `texAlpha`: shader texture alpha
     Should he use it? */
  function spriteColor(d, M) {
    const cn = M && M.colorNorm ? M.colorNorm : (v) => v;
    switch (d.blendmode) {
      case 1:
        return { mode: 1, color: [cn(d.r * d.a), cn(d.g * d.a), cn(d.b * d.a), 1], blend: null, texAlpha: false };
      case 2:
        return { mode: 2, color: [cn(d.r * d.a), cn(d.g * d.a), cn(d.b * d.a), 1], blend: 'add', texAlpha: false };
      case 3:
        return { mode: 3, color: [1, 1, 1, 1], blend: 'srccolor', texAlpha: false };
      case 4:
        return { mode: 4, color: [cn(d.r), cn(d.g), cn(d.b), cn(d.a)], blend: 'alpha', texAlpha: true };
      default:
        return { mode: 0, color: [cn(d.r), cn(d.g), cn(d.b), cn(d.a)], blend: 'alpha', texAlpha: false };
    }
  }

  /* Color key: pixels whose color is EXACTLY equal to the key when loading the image
     becomes transparent black (0,0,0,0). Key applied in EVERY mode — MilkDrop
     gives the key in the installation, not in the mod; default key black
     Since there is no visible difference in modes 0-3. The image's own alpha
     (PNG) remains in place. `px`: RGBA bytes, changing in place.
     Returns: the number of pixels that become transparent. */
  function applyColorKey(px, key) {
    const kr = (key >>> 16) & 0xFF, kg = (key >>> 8) & 0xFF, kb = key & 0xFF;
    let n = 0;
    for (let i = 0; i < px.length; i += 4) {
      if (px[i] === kr && px[i + 1] === kg && px[i + 2] === kb) {
        px[i] = 0; px[i + 1] = 0; px[i + 2] = 0; px[i + 3] = 0;
        n++;
      }
    }
    return n;
  }

  // ==========================================================================
  // Command queue of the page
  // ==========================================================================
  /* The main process sends start/delete commands to the page; every page
     MilkDrop engine (a page can have multiple MilkDrop layers)
     He reads from the same tail, where he left off. The tail is kept short:
     if an engine doesn't boot for a long time (context loss) its oldest commands
     might miss — sprites are an immediate part of the show, not its past.
     `SVMdSpriteSeq` number of last command: newly installed engine from there
     It starts and does not play old songs. */
  const QUEUE_MAX = 64;

  function enqueue(cmd) {
    if (typeof window === 'undefined' || !cmd || !(cmd.id > 0)) return false;
    const q = window.SVMdSpriteQueue || (window.SVMdSpriteQueue = []);
    if (cmd.id <= (window.SVMdSpriteSeq || 0)) return false;
    q.push(cmd);
    if (q.length > QUEUE_MAX) q.splice(0, q.length - QUEUE_MAX);
    window.SVMdSpriteSeq = cmd.id;
    return true;
  }

  function listen(bridge) {
    if (typeof window === 'undefined' || !bridge || typeof bridge.onMdSprite !== 'function') return false;
    if (window.__svMdSpriteListen) return true;
    window.__svMdSpriteListen = true;
    bridge.onMdSprite((cmd) => enqueue(cmd));
    return true;
  }

  // ==========================================================================
  // MilkDrop's keys
  // ==========================================================================
  /* MilkDrop's sprite keys in the visualizer window:
       K sprite mode; two digits START that number
       SHIFT+K delete mode; two digits DELETE the entire number
       * clears entered digits
       DELETE (in sprite mode) deletes the newest
       SHIFT+DELETE (in sprite mode) deletes oldest
       CTRL+SHIFT+DELETE (in sprite mode) deletes all
       CTRL+K deletes all
       ESC exits mode
     MilkDrop only accepted top-line numbers for the household; here
     The number keypad is also mentioned (the name of the key is the same).

     Pure: enters state and key, exits new state and command (if any).
     st: { mode: '' | 'launch' | 'kill', digits: '' }
     k: { key, shift, ctrl }
     Return: { st, cmd, used } — `used` is the time the key was consumed (the window's own
     shortcut, e.g. shutdown via ESC, then it shouldn't work). */
  function spriteKey(st, k) {
    const s = st && st.mode ? { mode: st.mode, digits: st.digits || '' } : { mode: '', digits: '' };
    const key = String((k && k.key) || '');
    const lower = key.toLowerCase();
    const shift = !!(k && k.shift), ctrl = !!(k && k.ctrl);
    const idle = { mode: '', digits: '' };
    if (lower === 'k') {
      if (ctrl) return { st: idle, cmd: { op: 'all' }, used: true };
      return { st: { mode: shift ? 'kill' : 'launch', digits: '' }, cmd: null, used: true };
    }
    if (!s.mode) return { st: s, cmd: null, used: false };
    if (key === 'Escape') return { st: idle, cmd: null, used: true };
    if (key === '*') return { st: { mode: s.mode, digits: '' }, cmd: null, used: true };
    if (key === 'Delete' && s.mode === 'launch') {
      const op = ctrl && shift ? 'all' : shift ? 'oldest' : 'newest';
      return { st: { mode: s.mode, digits: '' }, cmd: { op }, used: true };
    }
    if (/^[0-9]$/.test(key)) {
      const digits = s.digits + key;
      if (digits.length < 2) return { st: { mode: s.mode, digits }, cmd: null, used: true };
      return { st: idle, cmd: { op: s.mode === 'kill' ? 'kill' : 'launch', num: digits }, used: true };
    }
    return { st: s, cmd: null, used: false };
  }

  const api = { SLOTS, INPUTS, DEFAULTS, spriteNum, iniInt, stripComment, parseImgIni, SpriteSet,
    readOutputs, spriteQuad, spriteColor, applyColorKey, QUEUE_MAX, enqueue, listen, spriteKey };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.SVMilkdropSprites = api;
})();
