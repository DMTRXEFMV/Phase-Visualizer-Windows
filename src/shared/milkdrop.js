/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Interpreter of the MilkDrop preset language.

   In 2.1, only CONSTANT parameters of `.milk` files were read and this
   It clearly said so. The job here is to get the actual content of the preset — the equation
   blocks — to actually run them.

   Four parts:

     1. Tokenize — separates the source text into tokens
     2. Parse — builds syntax tree with precedence rules
     3. Compile — turns the tree into a JS closure
     4. Variable pool — q1..q32, t1..t8, regNN and preset variables

   WHY COMPILE:
   Walking the tree pixel by pixel is unacceptably slow. `per_pixel`
   runs the block 1728 times per frame on a 48x36 mesh; on the tree walk
   Each node means one virtual call. In the compiled closing, the same work is done plainly.
   It comes down to arithmetic.

   SECURITY:
   Nothing from the preset text is COPIED into the generated JS. Identifiers
   converted to pool indices (P[12]), the numbers are reformatted. So
   the code executed is always the code produced by this file; the preset
   A string from its content is never treated as code.

   Language is derived from ns-eel: no case discrimination, `//` comment line
   opens, expressions are separated by `;`, assignment is an expression and returns its value. */
(function () {
  // ==========================================================================
  // lexicalizer
  // ==========================================================================
  /* megabuf/gmegabuf: MilkDrop's scratch memories.

     Memory is kept in blocks of 4096 entries, one block being the first
     separates when typed: admin panel preset in each drawing
     It creates a new Preset to verify compilation and per preset
     allocating megabytes was unacceptable. Unwritten input is 0.

     By index and limit mode (memKey, #580):
       • old rule when closed: `x | 0`, 0..1.048.575 (MEM_MAX);
       • on MilkDrop's: indis trunc(x + 0.00001) — MilkDrop indise
         adds and trims the proximity margin (asm `_asm_megabuf`: fadd
         closefact; fistp), that is, a calculation like 2.9999999 is the 3rd eye, −1 is
         It finds eye 0. megabuf 0..8.388.607 (NSEEL_RAM_BLOCKS ×
         NSEEL_RAM_ITEMSPERBLOCK = 128 × 65.536); outside reads 0, what is written
         is beating. gmegabuf is a single 2^20 array and the index Wraps it
         (nseel-ram.c __NSEEL_RAMAllocGMEM: `w & (NSEEL_SHARED_GRAM_SIZE −
         1)`; MilkDrop does not give its virtual machines a separate block of GRAM). */
  const MEM_MAX = 1048576;
  const MD2_MEM_MAX = 8388608;
  const GMEM_MASK = 0xFFFFF;
  function makeMem() {
    const blocks = [];
    return {
      // k: integer index, max: limit (excluding)
      get(k, max) {
        if (!(k >= 0 && k < max)) return 0;
        const b = blocks[k >>> 12];
        return b ? b[k & 4095] : 0;
      },
      set(k, v, max) {
        if (!(k >= 0 && k < max)) return v;
        let b = blocks[k >>> 12];
        if (!b) b = blocks[k >>> 12] = new Float64Array(4096);
        b[k & 4095] = v;
        return v;
      },
      clear() { blocks.length = 0; },
    };
  }
  // gmegabuf COMMON among presets: Same with MilkDrop.
  const GMEM = makeMem();

  /* reg00..reg99: a single PROCESS-WIDE string in ns-eel2
     (nseel-eval.c `nseel_globalregs[100]`; name regardless of case
     "reg" + two digits). per VM — per_frame, per_pixel, per wave
     and shape, two presets in transition — the same face sees the eye and neither
     does not reset. It's like this when harmony is on; old rule when closed: every pool
     own reg (Pool.persistent). Kip is read while running, key
     When rotated, it changes in the same frame. */
  const REGS = new Float64Array(100);
  const REG_RE = /^reg\d\d$/;

  /* Loop limit: Maximum PER CALL of `loop` and `while` in ns-eel2
     1,048,576 tours (ns-eel.h NSEEL_LOOPFUNC_SUPPORT_MAXLEN; asm
     nseel_asm_repeat / _repeatwhile). This limit also applies when compliance is on;
     engine's budget per run (loopBudget / loopBudgetMd2)
     It also stands to prevent freezing. */
  const LOOP_CAP = 1048576;
  // Turns a shape can spend in a frame with all its instances when harmony is on
  const SHAPE_FRAME_LOOPS = 4194304;
  /* Resets shared memories (gmegabuf, regs). MilkDrop has never done this
     doesn't do it; to isolate measurement and testing presets from each other
     calling. */
  function resetGlobals() {
    GMEM.clear();
    REGS.fill(0);
  }

  const PUNCT = [
    '<<', '>>', '<=', '>=', '==', '!=', '&&', '||',
    '+ =', '-=', '*=', '/=', '%=',
    '+', '-', '*', '/', '%', '^', '(', ')', ',', ';', '=', '<', '>', '&', '|', '!',
  ];

  function tokenize(src) {
    const s = String(src == null ? '' : src);
    const out = [];
    let i = 0;
    let line = 1;
    while (i < s.length) {
      const c = s[i];
      if (c === '\n') { line++; i++; continue; }
      if (c === ' ' || c === '\t' || c === '\r') { i++; continue; }
      // Yorumlar
      if (c === '/' && s[i + 1] === '/') {
        while (i < s.length && s[i] !== '\n') i++;
        continue;
      }
      if (c === '/' && s[i + 1] === '*') {
        i += 2;
        while (i < s.length && !(s[i] === '*' && s[i + 1] === '/')) { if (s[i] === '\n') line++; i++; }
        i += 2;
        continue;
      }
      // Number
      if ((c >= '0' && c <= '9') || (c === '.' && s[i + 1] >= '0' && s[i + 1] <= '9')) {
        let j = i;
        while (j < s.length && ((s[j] >= '0' && s[j] <= '9') || s[j] === '.')) j++;
        // exponential notation
        if (s[j] === 'e' || s[j] === 'E') {
          let k = j + 1;
          if (s[k] === '+' || s[k] === '-') k++;
          if (s[k] >= '0' && s[k] <= '9') {
            j = k;
            while (j < s.length && s[j] >= '0' && s[j] <= '9') j++;
          }
        }
        const num = parseFloat(s.slice(i, j));
        out.push({ t: 'num', v: isFinite(num) ? num : 0, line });
        i = j;
        continue;
      }
      // descriptive
      if (/[A-Za-z_]/.test(c)) {
        let j = i;
        while (j < s.length && /[A-Za-z0-9_.]/.test(s[j])) j++;
        // The language does not discriminate between uppercase and lowercase letters
        out.push({ t: 'id', v: s.slice(i, j).toLowerCase(), line });
        i = j;
        continue;
      }
      // operator
      let hit = null;
      for (const p of PUNCT) {
        if (s.startsWith(p, i)) { hit = p; break; }
      }
      if (hit) {
        out.push({ t: 'op', v: hit, line });
        i += hit.length;
        continue;
      }
      // Unrecognizable character: can be garbage bytes in presets, skip
      i++;
    }
    out.push({ t: 'eof', v: '', line });
    return out;
  }

  // ==========================================================================
  // Built-in functions
  //
  // All true to description and IN EXTREME CASES DO NOT PRODUCE NaN. a preset
  // It is normal to write log(0); Producing NaN would turn the entire frame black, whereas
  // MilkDrop itself persists with a finite value in these cases.
  // ==========================================================================
  const FUNCS = {
    sin: [1, (a) => Math.sin(a)],
    cos: [1, (a) => Math.cos(a)],
    tan: [1, (a) => { const v = Math.tan(a); return isFinite(v) ? v : 0; }],
    asin: [1, (a) => Math.asin(Math.max(-1, Math.min(1, a)))],
    acos: [1, (a) => Math.acos(Math.max(-1, Math.min(1, a)))],
    atan: [1, (a) => Math.atan(a)],
    atan2: [2, (a, b) => Math.atan2(a, b)],
    abs: [1, (a) => Math.abs(a)],
    sqr: [1, (a) => a * a],
    sqrt: [1, (a) => Math.sqrt(Math.abs(a))],
    pow: [2, (a, b) => { const v = Math.pow(a, b); return isFinite(v) ? v : 0; }],
    exp: [1, (a) => { const v = Math.exp(a); return isFinite(v) ? v : 0; }],
    log: [1, (a) => (a > 0 ? Math.log(a) : 0)],
    log10: [1, (a) => (a > 0 ? Math.log10(a) : 0)],
    int: [1, (a) => Math.floor(a)],
    floor: [1, (a) => Math.floor(a)],
    ceil: [1, (a) => Math.ceil(a)],
    frac: [1, (a) => a - Math.floor(a)],
    min: [2, (a, b) => (a < b ? a : b)],
    max: [2, (a, b) => (a > b ? a : b)],
    sign: [1, (a) => (a > 0 ? 1 : a < 0 ? -1 : 0)],
    rand: [1, null],     // carries condition, special in compiler
    while: [1, null],    // repeat until the expression returns zero; limited by budget
    exec2: [2, null],    // executes both, returns the value of the SECOND
    exec3: [3, null],    // executes all three, returns the value of the THIRD
    assign: [2, null],   // assign(variable, value) — calling format of assignment
    megabuf: [1, null],  // scratch memory, private (writable) in the compiler
    gmegabuf: [1, null], // same, but common between presets
    bnot: [1, (a) => (a === 0 ? 1 : 0)],
    bor: [2, (a, b) => (a !== 0 || b !== 0 ? 1 : 0)],
    band: [2, (a, b) => (a !== 0 && b !== 0 ? 1 : 0)],
    equal: [2, (a, b) => (a === b ? 1 : 0)],
    above: [2, (a, b) => (a > b ? 1 : 0)],
    below: [2, (a, b) => (a < b ? 1 : 0)],
    if: [3, null],       // short circuit, special in compiler
    sigmoid: [2, (a, b) => {
      const t = 1 + Math.exp(-a * b);
      return t !== 0 ? 1 / t : 0;
    }],
  };

  /* INTERNAL FUNCTIONS OF MilkDrop 2 (#580). MilkDrop 2's expression compiler
     (Nullsoft's ns-eel2; nseel-compiler.c fnTable1 in the BeatDrop copy
     name translation nseel-eval.c) operators are also called named functions
     The callable holds: `_aboeq(a, b)` means `a >= b`. Three presets in the corpus
     It was calling `_aboeq` and the engine was skipping them as "unknown function".
     D3D11 fork (jecassis) expressions rewritten by projectM
     evaluates with the library; Here is Nullsoft where the presets are written.
     The compiler is monitored. Compiles only when harmony is on — old when off
     behavior (unknown function) stops.

     `_and` and `_or` are NOT `band`/`bor`: they are `&&` and `||` itself —
     they don't calculate the right side unless necessary (the compiler uses these two functions
     It installs it in a separate way along with the loop). `band`/`bor` is two
     The side is always calculating. `_mem`/`_gmem` Internal name of `megabuf`/`gmegabuf`.

     Values ​​map to existing operators; assignment formats
     (`_set(x, v)`, `_addop(x, v)` …) whose first argument is a variable
     It compiles like `x = v`, `x += v` …. */
  const MD2_FUNCS = {
    _if: 'if', _and: '&&', _or: '||', _not: 'bnot', _equal: 'equal', _noteq: '!=',
    _below: '<', _above: '>', _beleq: '<=', _aboeq: '>=', _mod: '%',
  };
  const MD2_ASSIGN_FUNCS = {
    _set: null, _addop: '+', _subop: '-', _mulop: '*', _divop: '/', _modop: '%',
    _orop: '|', _andop: '&', _powop: '^',
  };
  const MD2_MEM = { _mem: 'megabuf', _gmem: 'gmegabuf' };
  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

  /* MilkDrop's accuracy and fairness tests with a margin of proximity
     (NSEEL_CLOSEFACTOR = 0.00001; ns-eel-int.h): absolute value of
     the number below it is "wrong", the difference between the two numbers below it is "equal".
       • `if`, `!`/`bnot`, `&&`, `||`, `while`: |x| >= numerator is true
         (asm: fabs; fcomp closefact);
       • `band`/`bor` functions: |x| > numerator is correct — they are borderline different
         (C: `fabs(a) > g_closefact`);
       • `==`/`equal`: |a − b| < numerator equal; `!=` inverse;
       • `<`, `>`, `<=`, `>=`, `above`, `below`: literal.
     In NaN the x87 benchmark returns "out of order" and sets the C0 bit:
     NaN is considered false, equality with NaN is true. Valid when compliance is on;
     old one-on-one tests while closed. The switch is at work
     Since it can be translated, the decision is not in the compilation but in the call: the preset shares
     The `mode` object is updated with the key (Preset.accurate). */
  const CLOSE = 0.00001;
  const T_MD2 = (v) => v >= CLOSE || v <= -CLOSE;
  const T_STRICT = (v) => v > CLOSE || v < -CLOSE;
  const EQ_MD2 = (a, b) => { const d = a - b; return !(d >= CLOSE || d <= -CLOSE); };

  /* INFINITY, NaN AND OVERFLOW (#580). MilkDrop 2's expression engine (Nullsoft
     ns-eel2) produces 32-bit x87 code; rules COMPILED from it
     measured with the comparison tool (milkdrop-tools/eelref: same expressions, same
     inputs, two engines). It used to be written "MilkDrop gives infinite";
     measurement showed something else:
       • Operations raw: 1/0 = infinity, 0/0 = NaN, log(−1) = NaN, asin(2) = NaN.
         The intermediate values flow like this: min(1/0, 5) = 5, above(1/0, 3) = 1.
       • clearing STRAIGHT ASSIGNMENT (asm-nseel-x86-msvc.c nseel_asm_assign): exponent
         Value with field 0 (zero, subnormal) or 7FF (infinity, NaN) is 0
         is being written. Compound assignments (`+=`, `/=` …, _op functions) raw writes:
         `q /= 0` leaves infinity.
       • The code runs in rounding mode towards zero (GLUE_CALL_CODE
         `_RC_CHOP`): overflow multiply/add/exp/pow not infinite ±DBL_MAX
         gives. Division by zero and pole (log(0), pow(0, −1)) are again infinite.
       • x87 comparison "unordered" in NaN: `<`, `>`, above, below TRUE;
         `<=`, `>=` FALSE. min(NaN, 1) = NaN but min(1, NaN) = 1; max
         on the contrary; sign(NaN) = −1.
       • fsin/fcos |x| >= leaves the argument unchanged at 2^63, fptan
         It gives NaN.
     Only when harmony is on; old protected values ​​when powered off. */
  const DBL_MAX = Number.MAX_VALUE;
  const DBL_MIN = 2.2250738585072014e-308;
  const TWO63 = 9223372036854775808;
  // Cleaning of flat assignment: zero/subnormal and infinity/NaN → 0 (−0 becomes +0)
  const SAN = (v) => (v - v === 0 ? (v < DBL_MIN && v > -DBL_MIN ? 0 : v) : 0);
  // Infinite OVERFLOW from finite inputs: ±DBL_MAX in clipping mode
  const OVF = (v, a, b) => ((v === Infinity || v === -Infinity) && a - a === 0 && b - b === 0
    ? (v > 0 ? DBL_MAX : -DBL_MAX) : v);
  /* CROPPING MODE (#580). Rounding mode "toward zero" in MilkDrop code x87
     running while (GLUE_CALL_CODE `_RC_CHOP`); The result of each operation is closest to the nearest
     It is not rounded towards zero. Last bit difference in most places, but to integer
     appears on dial: 0.3·50 14.999999999999998 in MilkDrop, `int` 14
     (waves written `int(value1*50)`, `(100*value1)%7` in the corpus). JavaScript
     rounds to the nearest; distance of the result from the exact value with the error term (in addition
     TwoSum is involved in multiplication (Dekker division) and the result is away from zero
     If rounded, one digit is reduced to zero. Only `+ − · /`. */
  const SPLIT = 134217729; // 2^27 + 1
  const F64 = new Float64Array(1);
  const U32 = new Uint32Array(F64.buffer);
  const LO = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1 ? 0 : 1;
  const HI = 1 - LO;
  /* Decrease the size by one digit (the sign is preserved).

     Single multiplication of regular numbers: exact multiplication for v = m·2^e (1 ≤ m < 2)
     v − m·2^(e−53), i.e. half and all of (2^(e−52)) one digit of v
     between below; Never round to the nearest number
     takes away. When m = 1 (power of two) the lower gap is half width and
     Multiplication is exactly that number. In subnormals the range is constant, the product goes back to v
     would roll: there with lice. Typed array path per_pixel's hottest
     (half of each multiplication is rounded away from zero); of both
     It is tested in the test that it gives the same result for every input. */
  const CHOP_K = 1 - 2 ** -53;
  const toZero = (v) => (v >= 4.450147717014403e-308 || v <= -4.450147717014403e-308 ? v * CHOP_K : toZeroBits(v));
  const toZeroBits = (v) => {
    F64[0] = v;
    if (U32[LO] === 0) { U32[LO] = 0xFFFFFFFF; U32[HI] -= 1; } else U32[LO] -= 1;
    return F64[0];
  };
  // a·b − p, exact (p = a·b rounded to the nearest)
  const prodErr = (a, b, p) => {
    let t = SPLIT * a;
    const ah = t - (t - a), al = a - ah;
    t = SPLIT * b;
    const bh = t - (t - b), bl = b - bh;
    return ((ah * bh - p) + ah * bl + al * bh) + al * bl;
  };
  // If the error is in the opposite direction of the result, the result has been rounded away from zero.
  const chop = (v, err) => (err !== 0 && v !== 0 && (err > 0) !== (v > 0) ? toZero(v) : v);
  const ADD_MD2 = (a, b) => {
    const s = a + b;
    if (s - s !== 0) return OVF(s, a, b);
    const bb = s - a;
    return chop(s, (a - (s - bb)) + (b - bb));
  };
  const SUB_MD2 = (a, b) => ADD_MD2(a, -b);
  const MUL_MD2 = (a, b) => {
    const p = a * b;
    if (p - p !== 0) return OVF(p, a, b);
    return chop(p, prodErr(a, b, p));
  };
  // Dividing by zero pole: infinity or NaN remains
  const DIV_MD2 = (a, b) => {
    if (b === 0) return a / b;
    const q = a / b;
    if (q - q !== 0) return OVF(q, a, b);
    if (q === 0) return q;
    // Remainder r = a − q·b exact; full episode q + r/b
    const pq = q * b;
    const r = (a - pq) - prodErr(q, b, pq);
    return r === 0 ? q : chop(q, (r > 0) === (b > 0) ? 1 : -1);
  };
  // C's pow: pow(1, NaN) = 1, pow(−1, ±∞) = 1 (JavaScript gives NaN)
  const POW_MD2 = (a, b) => {
    if (a === 1 || b === 0) return 1;
    if (a === -1 && (b === Infinity || b === -Infinity)) return 1;
    const v = Math.pow(a, b);
    return a !== 0 ? OVF(v, a, b) : v;
  };
  const EXP_MD2 = (a) => { const v = Math.exp(a); return v === Infinity && a !== Infinity ? DBL_MAX : v; };
  /* fsqrt in clipping mode (square root of absolute value in `sqrt` MilkDrop):
     If s² exactly exceeds the input, s is rounded up one digit */
  const SQRT_MD2 = (a) => {
    const x = Math.abs(a);
    const s = Math.sqrt(x);
    if (s - s !== 0 || s === 0) return s;
    const p = s * s;
    return (p - x) + prodErr(s, s, p) > 0 ? toZero(s) : s;
  };
  const LT_MD2 = (a, b) => !(a >= b);
  const GT_MD2 = (a, b) => !(a <= b);
  /* invsqrt: fast inverse square root (asm nseel_asm_invsqrt). Input to float32
     landing in clipping mode (it's FLT_MAX that doesn't fit), constant 0x5f3759df and
     single Newton step: y · (1.5 − 0.5 · x · y²). */
  const F32 = new Float32Array(1);
  const I32 = new Int32Array(F32.buffer);
  const INVSQRT_MD2 = (x) => {
    F32[0] = x;
    // Math.around rounds to the nearest; size cannot be exceeded in crop mode
    if (x - x === 0 && Math.abs(F32[0]) > Math.abs(x)) I32[0] -= 1;
    const y0 = (I32[0] = 0x5f3759df - (I32[0] >> 1), F32[0]);
    /* Each step is in clipping mode (fmul, fmul, fmul, fadd, fmul). base of x87
       wide range: intermediate value does not overflow, if it does, the result goes down to DBL_MAX */
    const t = MUL_MD2(MUL_MD2(MUL_MD2(x, -0.5), y0), y0);
    const v = MUL_MD2(ADD_MD2(t, 1.5), y0);
    return v - v === 0 ? v : OVF((x * -0.5 * y0 * y0 + 1.5) * y0, x, 0);
  };
  const FUNCS_MD2 = {
    sin: (a) => (a >= TWO63 || a <= -TWO63 ? (a - a === 0 ? a : NaN) : Math.sin(a)),
    cos: (a) => (a >= TWO63 || a <= -TWO63 ? (a - a === 0 ? a : NaN) : Math.cos(a)),
    tan: (a) => (a >= TWO63 || a <= -TWO63 ? NaN : Math.tan(a)),
    asin: (a) => Math.asin(a),
    acos: (a) => Math.acos(a),
    pow: POW_MD2,
    exp: EXP_MD2,
    log: (a) => Math.log(a),
    log10: (a) => Math.log10(a),
    sqr: (a) => MUL_MD2(a, a),
    sqrt: SQRT_MD2,
    min: (a, b) => (b < a ? b : a),
    max: (a, b) => (a > b ? a : b),
    sign: (a) => (a > 0 ? 1 : a === 0 ? 0 : -1),
    above: (a, b) => (GT_MD2(a, b) ? 1 : 0),
    below: (a, b) => (LT_MD2(a, b) ? 1 : 0),
    // C: t = 1 + exp(−x·c); |t| > pay ise 1/t
    sigmoid: (x, c) => { const t = 1 + Math.exp(-x * c); return t > CLOSE || t < -CLOSE ? 1 / t : 0; },
    invsqrt: INVSQRT_MD2,
  };

  /* Converting to 32 bit integer with x87 `fistp`. MilkDrop without running code
     first sets the rounding mode to TRIM (nseel-compiler.c GLUE_CALL_CODE:
     `_controlfp(_RC_CHOP, _MCW_RC)`), i.e. clipping towards zero; does not fit
     value and NaN gives "indefinite integer": −2^31. */
  const FIST = (x) => {
    const t = Math.trunc(x);
    return t >= -2147483648 && t <= 2147483647 ? t : -2147483648;
  };

  /* REST OF MilkDrop (`%`, `%=`, `_mod`): both sides
     goes down to the exact part and division is unsigned — the result is never negative
     (asm-nseel-x86-msvc.c nseel_asm_mod: fabs; fistp; div). −7 3% at MilkDrop
     1, −1 in JavaScript. The value that does not fit is −2^31, which becomes 2^31 without a sign.
     If the divisor is 0, it is 0. */
  const MOD_MD2 = (a, b) => {
    const ub = FIST(Math.abs(b)) >>> 0;
    return ub === 0 ? 0 : (FIST(Math.abs(a)) >>> 0) % ub;
  };

  // Memory index and limit: that of MilkDrop with compliance on (see makeMem)
  const memKey = (x, md2, g) => (!md2 ? x | 0 : g ? FIST(x + CLOSE) & GMEM_MASK : FIST(x + CLOSE));
  const memMax = (md2, g) => (md2 && !g ? MD2_MEM_MAX : MEM_MAX);

  /* Bit operators (`&`, `|`, `&=`, `|=`): MilkDrop is a two-sided 64-bit full
     converts to number (nseel_asm_and/or: fistp qword in clipping mode).
     Same result as JavaScript's `|0` with value fitting 32 bits — way faster
     remains; 64 bit if it doesn't fit. 64-bit value and NaN −2^63 that won't fit. */
  const I64_MIN = -9223372036854775808;
  const toI64 = (x) => {
    const t = Math.trunc(x);
    return t >= I64_MIN && t < -I64_MIN ? BigInt(t) : BigInt(I64_MIN);
  };
  const fits32 = (x) => x > -2147483649 && x < 2147483648;
  const AND_MD2 = (a, b) => (fits32(a) && fits32(b) ? (a | 0) & (b | 0)
    : Number(BigInt.asIntN(64, toI64(a) & toI64(b))));
  const OR_MD2 = (a, b) => (fits32(a) && fits32(b) ? (a | 0) | (b | 0)
    : Number(BigInt.asIntN(64, toI64(a) | toI64(b))));

  // ==========================================================================
  // parser
  // ==========================================================================
  /* Priority, low to high. ns-eel order:
       ||  → && → |  → & → compare → + - → * / % → ^ */
  const BIN = [
    ['||'], ['&&'], ['|'], ['&'],
    ['==', '!=', '<', '>', '<=', '>='],
    ['+', '-'], ['*', '/', '%'],
  ];
  // ==========================================================================
  // MILKDROP 2'S EXPRESSION FRONT (#580)
  //
  // With fit turned on, the equations run through MilkDrop 2's compiler (Nullsoft ns-eel2;
  // BeatDrop copy 53d83ee, nseel-compiler.c preprocessCode, nseel-eval.c,
  // nseel-lextab.c) is read as it reads. His BEHAVIOR is ours
  // The version established with our code; Compiling each rule compared to the real thing
  // verified (milkdrop-tools/eelref: same statement, two engines):
  //
  // 1. PREPROCESSOR. Grammar only `+ - * / & |`, single sign, call and
  // knows parentheses. The remaining operators are called at the text level.
  // being translated; The limit of the operand is found BY SCANING THE TEXT:
  // `a = x` → `_set(a, x)`, left side first other than letter/digit/`_`/`.`
  // back up to character, right side forward up to `, ) ;`;
  // `+= -= *= /= %= |= &= ^=` same format (`_addop` …);
  // `== != < > <= >= && ||` left side `: ( , ; ? Back to %`, right
  // Advance the right operand to comma, closing parenthesis, colon, question mark, semicolon, && or ||.
  //                  (`_equal`, `_below` …);
  // `%` and `^` left side is single term, right side is after first name/number
  // until operator(`_mod`, `pow`);
  //       `!x` → `_not(x)`, `c ? a : b` → `_if(c, a, b)`, `x[i]` → `_mem(x+i)`;
  // `$pi $e $phi $x1F $A'` to number.
  // The measured "priorities" result in: `-2^2` = −4, `3*-7%4` = −9,
  //     `1<2<3` = 1<(2<3), `7%3^2` = (7%3)^2, `g = 1 + b*b = 7` =
  //     g = 1 + b*(b = 7).
  // 2. If `;` is followed by letters, numbers, `( _ ! $` in parentheses, `%`
  // (array in grammar: both sides work, the value of the right one is returned),
  // If not, there is a space: `(k;; * 3)` = k*3.
  // 3. `;` statement separator at the top. If even one statement fails to compile, BLOCK
  // It falls COMPLETELY (MilkDrop gives a "preset faulty" warning and closes that block).
  // not running, state.cpp RecompileExpressions).
  // 4. Numbers: integer without dots trimmed to 32 bits (atoi: 3000000000 →
  // 2147483647); exponent unsigned in dotted (`1.5e2` = 150, `1.5e-2` =
  // `1.5e` − 2 = −0.5); exponent without dot (`1e3`) and `0x1F` error.
  // 5. Names are not case-sensitive; a function name without parentheses
  // error if (`rot*sin*cos(t)`) is used.
  // ==========================================================================
  const md2Sp = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\v' || c === '\f';
  const md2Al = (c) => {
    if (!c) return false;
    const k = c.charCodeAt(0);
    return (k >= 48 && k <= 57) || (k >= 65 && k <= 90) || (k >= 97 && k <= 122);
  };
  const md2Dig = (c) => !!c && c >= '0' && c <= '9';
  const MD2_PRE_LISTS = ['', ':(,;?%', ',):?;', ',);', ',);', ''];
  // [first character, second character, left scan, right scan, generated]
  const MD2_PRE_OPS = [
    ['+', '=', 0, 3, '_addop'], ['-', '=', 0, 3, '_subop'], ['%', '=', 0, 3, '_modop'],
    ['|', '=', 0, 3, '_orop'], ['&', '=', 0, 3, '_andop'], ['/', '=', 0, 3, '_divop'],
    ['*', '=', 0, 3, '_mulop'], ['^', '=', 0, 3, '_powop'],
    ['=', '=', 1, 2, '_equal'], ['<', '=', 1, 2, '_beleq'], ['>', '=', 1, 2, '_aboeq'],
    ['<', '', 1, 2, '_below'], ['>', '', 1, 2, '_above'], ['!', '=', 1, 2, '_noteq'],
    ['|', '|', 1, 2, '_or'], ['&', '&', 1, 2, '_and'],
    ['=', '', 0, 3, '_set'], ['%', '', 0, 0, '_mod'], ['^', '', 0, 0, 'pow'],
    ['[', '', 0, 5, '['], ['!', '', -1, 0, '!'], ['?', '', 1, 4, '?'],
  ];

  function md2Pre(src) {
    const s = String(src);
    const n = s.length;
    let out = '';
    let i = 0;
    let depth = 0;
    while (i < n) {
      const c0 = s[i];
      // Yorumlar
      if (c0 === '/' && s[i + 1] === '/') {
        i += 2;
        while (i < n && s[i] !== '\n') i++;
        continue;
      }
      if (c0 === '/' && s[i + 1] === '*') {
        i += 2;
        while (i < n && !(s[i] === '*' && s[i + 1] === '/')) i++;
        if (i < n) i += 2;
        continue;
      }
      // Sabitler
      if (c0 === '$') {
        const a = s[i + 1] || '', b = s[i + 2] || '', d = s[i + 3] || '';
        if (a === 'x' || a === 'X') {
          let j = i + 2, v = 0;
          while (j < n && /[0-9a-fA-F]/.test(s[j])) { v = Math.min(4294967295, v * 16 + parseInt(s[j], 16)); j++; }
          out += String(v);
          i = j;
          continue;
        }
        if (a === '\'' && b && d === '\'') { out += String(s.charCodeAt(i + 2) & 255); i += 4; continue; }
        if ((a === 'p' || a === 'P') && (b === 'i' || b === 'I')) { out += '3.141592653589793'; i += 3; continue; }
        if (a === 'e' || a === 'E') { out += '2.71828183'; i += 2; continue; }
        if ((a === 'p' || a === 'P') && (b === 'h' || b === 'H') && (d === 'i' || d === 'I')) { out += '1.61803399'; i += 4; continue; }
      }
      let c = s[i++];
      if (md2Sp(c)) c = ' ';
      if (c === '(') depth++;
      else if (c === ')') { depth--; if (depth < 0) depth = 0; }
      else if (c === ';' && depth > 0) {
        // `;` in parentheses: string operator if the post is a term, otherwise a space
        let p = i, cs = 0, nc = '';
        while (p < n) {
          nc = s[p];
          if (!cs && nc === '/') { if (s[p + 1] === '/') cs = 1; else if (s[p + 1] === '*') cs = 2; }
          if (cs === 1 && nc === '\n') cs = 0;
          else if (cs === 2 && nc === '*' && s[p + 1] === '/') { p++; cs = 0; }
          else if (!cs && !md2Sp(nc)) break;
          p++;
        }
        if (p >= n) nc = '';
        c = nc && (md2Al(nc) || nc === '(' || nc === '_' || nc === '!' || nc === '$') ? '%' : ' ';
      } else if (!md2Sp(c) && !md2Al(c)) {
        let op = null;
        for (const o of MD2_PRE_OPS) {
          if (c === o[0] && (!o[1] || s[i] === o[1])) { op = o; break; }
        }
        if (op) {
          const [, second, lscan, rscan, fn] = op;
          // Left side: backwards in output
          let lhs = null;
          if (lscan >= 0) {
            const list = MD2_PRE_LISTS[lscan];
            let lp = out.length - 1, lsc = 0;
            while (lp >= 0) {
              const ch = out[lp];
              if (ch === ')') lsc++;
              else if (ch === '(') { lsc--; if (lsc < 0) break; }
              else if (!lsc) {
                if (!list) {
                  if (!md2Sp(ch) && !md2Al(ch) && ch !== '_' && ch !== '.') break;
                } else if (list.indexOf(ch) >= 0) break;
              }
              lp--;
            }
            lhs = out.slice(lp + 1);
            out = out.slice(0, lp + 1);
          }
          if (second) i++;
          // Right side: forward at source
          const list = MD2_PRE_LISTS[rscan];
          let rp = i, rsc = 0, qc = 0, cs = 0, had = false, br = 0;
          while (rp < n) {
            const ch = s[rp];
            if (!cs && ch === '/') { if (s[rp + 1] === '/') cs = 1; else if (s[rp + 1] === '*') cs = 2; }
            if (cs === 1 && ch === '\n') cs = 0;
            else if (cs === 2 && ch === '*' && s[rp + 1] === '/') { rp++; cs = 0; }
            else if (!cs) {
              if (ch === '(') { had = true; rsc++; }
              else if (ch === ')') { rsc--; if (rsc < 0) break; }
              else if (!rsc) {
                if (ch === ';' || ch === ',') break;
                if (!rscan) {
                  if (ch === ':') break;
                  if (!md2Sp(ch) && !md2Al(ch) && ch !== '_' && ch !== '.' && had) break;
                  if (md2Al(ch) || ch === '_') had = true;
                } else if (rscan === 2 && ((ch === '|' && s[rp + 1] === '|') || (ch === '&' && s[rp + 1] === '&'))) {
                  break;
                } else if (rscan === 3 || rscan === 4) {
                  if (ch === ':') qc--; else if (ch === '?') qc++;
                  if (qc < 3 - rscan) break;
                } else if (rscan === 5) {
                  if (ch === '[') br++; else if (ch === ']') br--;
                  if (br < 0) break;
                }
                if (list.indexOf(ch) >= 0) break;
              }
            }
            rp++;
          }
          const rhs = md2Pre(s.slice(i, rp));
          i = rp;
          if (fn === '[') {
            const lp = (lhs || '').replace(/^\s+/, '');
            const rr = rhs.replace(/^\s+/, '');
            if (/^gmem(\s|$)/i.test(lp)) out += '_gmem(' + (rhs ? rhs : '0');
            else if (rr && rr !== '0') out += '_mem((' + lp + ')+(' + rr + ')';
            else out += '_mem(' + lp;
            if (s[i] === ']') i++;
          } else if (fn === '!') {
            out += '_not(' + rhs;
          } else if (fn === '?') {
            // Split right side from top level ':'
            let k = 0, par = 0, q = 1;
            for (; k < rhs.length; k++) {
              const ch = rhs[k];
              if (ch === '?') q++;
              else if (ch === ':') q--;
              else if (ch === '(') par++;
              else if (ch === ')') par--;
              if (par < 0) break;
              if (!par && !q && ch === ':') break;
            }
            const yes = rhs.slice(0, k).replace(/^\s+/, '');
            const no = (k < rhs.length ? rhs.slice(k + 1) : '').replace(/^\s+/, '');
            out += '_if(' + (lhs || '') + ',' + (yes || '0') + ',' + (no || '0');
          } else {
            out += fn + '(' + (lhs || '') + ',' + rhs;
          }
          c = ')';
        }
      }
      out += c;
    }
    return out;
  }

  // ns-eel2's function table (nseel-compiler.c fnTable1) and name translation (nseel-eval.c)
  const MD2_ALIAS = {
    if: '_if', bnot: '_not', assign: '_set', equal: '_equal', below: '_below', above: '_above',
    megabuf: '_mem', gmegabuf: '_gmem', int: 'floor',
  };
  const MD2_ARITY = {
    _if: 3, _and: 2, _or: 2, loop: 2, while: 1, _not: 1, _equal: 2, _noteq: 2, _below: 2, _above: 2,
    _beleq: 2, _aboeq: 2, _set: 2, _mod: 2, _mulop: 2, _divop: 2, _orop: 2, _andop: 2, _addop: 2,
    _subop: 2, _modop: 2, _powop: 2, sin: 1, cos: 1, tan: 1, asin: 1, acos: 1, atan: 1, atan2: 2,
    sqr: 1, sqrt: 1, pow: 2, exp: 1, log: 1, log10: 1, abs: 1, min: 2, max: 2, sign: 1, rand: 1,
    floor: 1, ceil: 1, invsqrt: 1, sigmoid: 2, band: 2, bor: 2, exec2: 2, exec3: 3, _mem: 1, _gmem: 1,
  };
  const MD2_CMP = { _equal: 'equal', _noteq: '!=', _below: '<', _above: '>', _beleq: '<=', _aboeq: '>=' };
  const MD2_OPS = { _mulop: '*', _divop: '/', _orop: '|', _andop: '&', _addop: '+', _subop: '-', _modop: '%', _powop: '^' };

  /* Grammar of preprocessed text: `|` < `&` < `+ -` < `* / %` < single
     sign, all from left; `%` where string (see md2Pre, item 2). */
  function md2Tokens(src) {
    const out = [];
    const s = src;
    let i = 0;
    while (i < s.length) {
      const c = s[i];
      if (md2Sp(c)) { i++; continue; }
      // Number in `.` alone: atof(".") = 0 (there are presets with `.-.4` in the corpus)
      if (md2Dig(c) || c === '.') {
        let j = i;
        while (md2Dig(s[j])) j++;
        if (s[j] === '.') {
          j++;
          while (md2Dig(s[j])) j++;
          if (s[j] === 'e' || s[j] === 'E') { j++; while (md2Dig(s[j])) j++; }
          out.push({ t: 'num', v: parseFloat(s.slice(i, j)) || 0 });
        } else {
          // atoi: overflow value 2^31 − 1
          const v = parseInt(s.slice(i, j), 10);
          out.push({ t: 'num', v: v > 2147483647 ? 2147483647 : v });
        }
        i = j;
        continue;
      }
      if (md2Al(c) || c === '_') {
        let j = i;
        while (j < s.length && (md2Al(s[j]) || s[j] === '_')) j++;
        out.push({ t: 'id', v: s.slice(i, j).toLowerCase() });
        i = j;
        continue;
      }
      if ('+ -*/%&|(),'.indexOf(c) >= 0) { out.push({ t: 'op', v: c }); i++; continue; }
      throw new SyntaxError(`Unexpected '${c}'`);
    }
    out.push({ t: 'eof', v: '' });
    return out;
  }

  function md2Statement(src) {
    const toks = md2Tokens(src);
    let pos = 0;
    const peek = () => toks[pos];
    const isOp = (v) => toks[pos].t === 'op' && toks[pos].v === v;
    const expect = (v) => {
      if (!isOp(v)) throw new SyntaxError(`'${v}' expected; found '${toks[pos].v || 'son'}'`);
      pos++;
    };
    const LEVELS = [['|'], ['&'], ['+', '-'], ['*', '/', '%']];
    function level(k) {
      if (k >= LEVELS.length) return unary();
      let left = level(k + 1);
      while (peek().t === 'op' && LEVELS[k].indexOf(peek().v) >= 0) {
        const op = peek().v;
        pos++;
        const right = level(k + 1);
        if (op === '%') left = { k: 'seq', list: (left.k === 'seq' ? left.list : [left]).concat([right]) };
        else left = { k: 'bin', op, a: left, b: right };
      }
      return left;
    }
    function unary() {
      if (isOp('-')) { pos++; return { k: 'un', op: '-', a: unary() }; }
      if (isOp('+')) { pos++; return unary(); }
      return primary();
    }
    function primary() {
      const tk = peek();
      if (tk.t === 'num') { pos++; return { k: 'num', v: tk.v }; }
      if (isOp('(')) { pos++; const e = level(0); expect(')'); return e; }
      if (tk.t === 'id') {
        pos++;
        const name = MD2_ALIAS[tk.v] || tk.v;
        const arity = own(MD2_ARITY, name) ? MD2_ARITY[name] : 0;
        if (!arity) return { k: 'var', name: tk.v };
        // Function name: brackets required
        expect('(');
        const args = [level(0)];
        while (isOp(',')) { pos++; args.push(level(0)); }
        expect(')');
        if (args.length !== arity) throw new SyntaxError(`'${tk.v}' ${arity} arguments required; ${args.length} supplied`);
        return md2Call(name, args);
      }
      throw new SyntaxError(`Unexpected '${tk.v || 'son'}'`);
    }
    const e = level(0);
    if (peek().t !== 'eof') throw new SyntaxError(`Unexpected '${peek().v}'`);
    return e;
  }

  // Translates the calls generated by the preprocessor into the engine's nodes
  function md2Call(name, args) {
    const [a, b] = args;
    const memOf = (x) => (x.k === 'call' && (x.name === 'megabuf' || x.name === 'gmegabuf') ? x : null);
    if (name === '_set' || own(MD2_OPS, name)) {
      const op = MD2_OPS[name] || '';
      if (a.k === 'var') {
        return op ? { k: 'assign', name: a.name, compound: true, v: { k: 'bin', op, a, b } }
          : { k: 'assign', name: a.name, v: b };
      }
      const m = memOf(a);
      if (m) return { k: 'bufset', buf: m.name, i: m.args[0], compound: op, v: b };
      /* Non-variable left side (`0 = x`, `1 = 9` produced by the preprocessor):
         MilkDrop writes to a temporary location and returns the value */
      return op ? { k: 'bin', op, a, b } : { k: 'tmpset', v: b };
    }
    if (own(MD2_CMP, name)) {
      const to = MD2_CMP[name];
      return to === 'equal' ? { k: 'call', name: 'equal', args } : { k: 'bin', op: to, a, b };
    }
    if (name === '_and') return { k: 'bin', op: '&&', a, b };
    if (name === '_or') return { k: 'bin', op: '||', a, b };
    if (name === '_mod') return { k: 'bin', op: '%', a, b };
    if (name === '_not') return { k: 'call', name: 'bnot', args };
    if (name === '_if') return { k: 'call', name: 'if', args };
    if (name === '_mem') return { k: 'call', name: 'megabuf', args };
    if (name === '_gmem') return { k: 'call', name: 'gmegabuf', args };
    if (name === 'loop') return { k: 'loop', n: a, body: [b] };
    return { k: 'call', name, args };
  }

  /* MilkDrop reading a block: preprocessing, splitting into statements, each statement
     decomposition. If even one statement fails, `errors` is returned full and
     The compiler drops the block entirely. */
  function md2Parse(src) {
    const stmts = [];
    const errors = [];
    let pre;
    try { pre = md2Pre(src); } catch (e) { pre = ''; errors.push(String((e && e.message) || e)); }
    for (const part of pre.split(';')) {
      if (!part.trim()) continue;
      try { stmts.push(md2Statement(part)); } catch (e) {
        errors.push(String((e && e.message) || e) + ' — ' + part.trim().slice(0, 60));
      }
    }
    stmts.errors = errors;
    stmts.md2 = true;
    return stmts;
  }

  /* `popts.md2`: Parse with MilkDrop 2's own frontend (md2Parse, #580).
     Below is the old parser used when harmony was off. */
  function parse(src, popts) {
    if (popts && popts.md2) return md2Parse(src);
    const toks = tokenize(src);
    let pos = 0;
    const peek = () => toks[pos];
    const isOp = (v) => toks[pos].t === 'op' && toks[pos].v === v;
    const eat = (v) => { if (isOp(v)) { pos++; return true; } return false; };
    const expect = (v) => {
      if (!eat(v)) throw new SyntaxError(`'${v}' expected (line ${toks[pos].line}, found '${toks[pos].v}')`);
    };

    function primary() {
      const tk = peek();
      if (tk.t === 'num') { pos++; return { k: 'num', v: tk.v }; }
      if (tk.t === 'op' && tk.v === '(') {
        pos++;
        const e = seqExpr();
        expect(')');
        return e;
      }
      if (tk.t === 'op' && (tk.v === '-' || tk.v === '+' || tk.v === '!')) {
        pos++;
        const e = unary();
        if (tk.v === '+') return e;
        return { k: 'un', op: tk.v, a: e };
      }
      if (tk.t === 'id') {
        pos++;
        if (isOp('(')) {
          pos++;
          /* loop(number, expression, expression, …) — The loop form of ns-eel. body
             It is separated by a semicolon, NOT a comma, and ends with parentheses,
             that is, it cannot be parsed like an ordinary call. */
          if (tk.v === 'loop') {
            const n = expr();
            if (!eat(',')) {
              throw new SyntaxError(`',' expected for 'loop' (line ${peek().line})`);
            }
            const body = [];
            while (!isOp(')') && peek().t !== 'eof') {
              if (eat(';') || eat(',')) continue;
              const before = pos;
              body.push(expr());
              // If expr() did not proceed, we would enter an infinite loop
              if (pos === before) break;
            }
            expect(')');
            return { k: 'loop', n, body };
          }
          const args = [];
          if (!isOp(')')) {
            do { args.push(seqExpr()); } while (eat(','));
          }
          expect(')');
          /* assign(x, v) is the call form of assignment. The left side is a variable
             should be; Anything else is treated as an ordinary call and arity
             is placed under control. */
          if (tk.v === 'assign' && args.length === 2 && args[0] && args[0].k === 'var') {
            return { k: 'assign', name: args[0].name, v: args[1] };
          }
          // Only the table's own names: inherited names like "constructor" are not functions
          const def = own(FUNCS, tk.v) ? FUNCS[tk.v] : null;
          if (!def) throw new SyntaxError(`Unknown function '${tk.v}' (line ${tk.line})`);
          if (def[0] !== args.length) {
            throw new SyntaxError(`'${tk.v}' ${def[0]} arguments required; ${args.length} supplied (line ${tk.line})`);
          }
          return { k: 'call', name: tk.v, args };
        }
        return { k: 'var', name: tk.v };
      }
      throw new SyntaxError(`Unexpected '${tk.v || 'end of file'}' (line ${tk.line})`);
    }

    function unary() { return primary(); }

    // Exponentiation joins from the right and binds more tightly than single minus
    function power() {
      let left = unary();
      if (isOp('^')) {
        pos++;
        const right = power();
        return { k: 'bin', op: '^', a: left, b: right };
      }
      return left;
    }

    function binary(level) {
      if (level >= BIN.length) return power();
      let left = binary(level + 1);
      for (;;) {
        const tk = peek();
        if (tk.t !== 'op' || BIN[level].indexOf(tk.v) < 0) break;
        pos++;
        const right = binary(level + 1);
        left = { k: 'bin', op: tk.v, a: left, b: right };
      }
      return left;
    }

    /* ';' in parentheses constructs a STATEMENT SERIES; they all work, the last one
       returns the value. usual in ns-eel: something like `if (c, a = 1; b = 2, ...)`
       There can be more than one assignment within a branch. One that does not support this
       The parser rejects a significant portion of the actual presets. */
    function seqExpr() {
      const list = [expr()];
      while (isOp(';')) {
        // Consecutive ';' is an empty phrase; frequent in real presets.
        while (eat(';')) { /* empty */ }
        if (isOp(')') || isOp(',') || peek().t === 'eof') break;
        const before = pos;
        list.push(expr());
        if (pos === before) break;
      }
      return list.length === 1 ? list[0] : { k: 'seq', list };
    }

    function expr() {
      const start = pos;
      /* Memory write: megabuf(i) = expression
         In MilkDrop's expression language, megabuf() returns a INDICATOR, so
         can stand on the left side of the assignment. Assign to call in the rest of the language
         there is no; so it only opens for these two names. */
      const memOf = (v) => (v === 'megabuf' || v === 'gmegabuf' ? v : '');
      if (peek().t === 'id' && memOf(peek().v)
          && toks[pos + 1] && toks[pos + 1].t === 'op' && toks[pos + 1].v === '(') {
        const buf = memOf(peek().v);
        pos += 2;
        const idx = expr();
        const nxt = toks[pos + 1];
        const COMP = ['+ =', '-=', '*=', '/=', '%='];
        if (isOp(')') && nxt && nxt.t === 'op' && (nxt.v === '=' || COMP.indexOf(nxt.v) >= 0)) {
          const op = nxt.v;
          pos += 2;
          // Composite assignment can also be made to memory: gmegabuf(n+1) *= 0.9
          return { k: 'bufset', buf, i: idx, compound: op === '=' ? '' : op[0], v: expr() };
        }
        // It's not an assignment: reparse it as an ordinary read call
        pos = start;
      }
      /* Compound assignment: `zoom -= 0.03` ==> `zoom = zoom - 0.03`
         No separate node type is required; wrapping the right side in binary operation
         enough and everything else (closing generation) works just as well. */
      if (peek().t === 'id' && toks[pos + 1] && toks[pos + 1].t === 'op'
          && ['+ =', '-=', '*=', '/=', '%='].indexOf(toks[pos + 1].v) >= 0) {
        const name = peek().v;
        const op = toks[pos + 1].v[0];
        pos += 2;
        return { k: 'assign', name, compound: true, v: { k: 'bin', op, a: { k: 'var', name }, b: expr() } };
      }
      // Assignment: left side must be a single variable
      if (peek().t === 'id' && toks[pos + 1] && toks[pos + 1].t === 'op' && toks[pos + 1].v === '=') {
        const name = peek().v;
        pos += 2;
        return { k: 'assign', name, v: expr() };
      }
      pos = start;
      return binary(0);
    }

    /* Statement-level error recovery.
       It's not right to lose the ENTIRE preset because of one bad line;
       There are 10,347 real presets available and all the broken ones were edited manually.
       residue (`0 = 0.01*rand(..)`, expression starting with operator, nested
       two key rows). Broken statement is skipped, the rest works — but error
       CANNOT BE SWALLOWED: It is carried to the compiler via `errors` and then to the panel. */
    const stmts = [];
    const errors = [];
    while (peek().t !== 'eof') {
      if (eat(';')) continue;
      const before = pos;
      try {
        stmts.push(expr());
      } catch (e) {
        errors.push(String((e && e.message) || e));
        if (pos === before) pos++;   // ilerlemeyi garanti et
        // Skip bad statement: next ';' at depth 0 or end of file
        let depth = 0;
        while (peek().t !== 'eof') {
          const t = peek();
          if (t.t === 'op' && t.v === '(') depth++;
          else if (t.t === 'op' && t.v === ')') depth = Math.max(0, depth - 1);
          else if (t.t === 'op' && t.v === ';' && depth === 0) { pos++; break; }
          pos++;
        }
        continue;
      }
      if (!eat(';') && peek().t !== 'eof') {
        /* ';' in MilkDrop presets often forgotten and original
           The interpreter allows this. Acting tough in the real world
           It would be to reject most of the presets. */
        continue;
      }
    }
    stmts.errors = errors;
    return stmts;
  }

  // ==========================================================================
  // Derleyici
  // ==========================================================================
  /* Variable pool.

     Identifiers are converted to an index and only `P[12]` is used in the generated code.
     appears in the format . No strings from the preset text are copied into the code. */
  class Pool {
    constructor() {
      this.index = new Map();
      this.names = [];
      this.values = new Float64Array(0);
      /* megabuf pool, that is, the virtual machine. It stays in the pool because init
         with per_frame are compiled separately but on the same machine in MilkDrop
         runs and sees the same memory. SEPARATE machine on per_pixel MilkDrop:
         in its own pool (pvPool) with its own megabuf when harmony is on; harmony
         When closed, it shares the old pool with the main pool. */
      this.mem = makeMem();
      /* Persistent registers throughout the frame — preserved on reset.
         It is used only when harmony is off; When on, the regs are in REGS. */
      this.persistent = new Set();
      for (let i = 0; i < 100; i++) {
        const n = 'reg' + (i < 10 ? '0' + i : i);
        this.persistent.add(n);
      }
    }
    id(name) {
      let i = this.index.get(name);
      if (i === undefined) {
        i = this.names.length;
        this.index.set(name, i);
        this.names.push(name);
        const next = new Float64Array(this.names.length);
        next.set(this.values);
        this.values = next;
      }
      return i;
    }
    get(name) {
      const i = this.index.get(name);
      return i === undefined ? 0 : this.values[i];
    }
    /* Has the island EVER been touched? `get` returns 0 with unknown name and this equation
       correct behavior while running — Undefined variable also in MilkDrop
       is zero. But it is difficult to distinguish between "preset wrote zero" and "preset wrote nothing".
       There are required places: `monitor` indicator is one of them, it is empty
       Showing 0 where it should be shown would be wrong information. */
    has(name) { return this.index.has(name); }
    set(name, v) {
      /* The index must be taken FIRST.

         Writing `this.values[this.id(name)] = v` silently works incorrectly:
         JavaScript evaluates the array reference BEFORE the index expression,
         whereas id() while adding a new variable replaces values with a larger array
         IT IS CHANGING. The write then goes to the old array that was discarded and the value
         disappears. */
      const i = this.id(name);
      this.values[i] = Number(v) || 0;
    }
    // Reset non-persistent variables (when new preset is loaded)
    reset() {
      for (let i = 0; i < this.names.length; i++) {
        if (!this.persistent.has(this.names[i])) this.values[i] = 0;
      }
    }
  }

  /* Turns a node into a CLOSURE that returns its value when called.

     Why closing and not text: JavaScript source used to be generated here
     It was being compiled with `new Function`. Content-Security-Policy of the page
     Since it didn't contain `unsafe-eval` the browser was blocking it and there was NO preset
     was not working (#559). Instead of relaxing CSP, we removed eval altogether.

     Second and more insidious gain: the old `callExpr` function produced the name
     was pasting into the text. Whitelist code injection in parser
     was blocking, but inherited properties like `FUNCS['constructor']`
     he could infiltrate there; You can also use them only by checking the number of arguments.
     Coincidentally, his elimination was saving. There is no text to paste at closing.

     Speed: branching is done once at COMPILE time, not every frame. per_pixel
     Running on every node of the 40x30 network — ~76k per second at 60fps
     evaluation; Leaving the switch inside would be the most expensive mistake here. */
  function emit(node, pool, cx) {
    switch (node.k) {
      case 'num': {
        const v = isFinite(node.v) ? node.v : 0;
        return () => v;
      }
      case 'var': {
        const i = pool.id(node.name);
        if (REG_RE.test(node.name)) {
          const r = +node.name.slice(3), mode = cx.mode;
          return (P) => (mode.md2 ? REGS[r] : P[i]);
        }
        return (P) => P[i];
      }
      case 'assign': {
        const i = pool.id(node.name);
        const rhs = emit(node.v, pool, cx);
        const F = cx.F, mode = cx.mode;
        /* When compliance is on, plain assignment clears (SAN), compound assignment writes raw
           (see SAN, #580); when closed both keep finite as before. */
        const W = node.compound ? (v) => (mode.md2 ? v : F(v)) : (v) => (mode.md2 ? SAN(v) : F(v));
        if (REG_RE.test(node.name)) {
          const r = +node.name.slice(3);
          return (P) => {
            const v = W(rhs(P));
            if (mode.md2) REGS[r] = v; else P[i] = v;
            return v;
          };
        }
        return (P) => (P[i] = W(rhs(P)));
      }
      case 'tmpset': {
        // Assignment to non-variable (`0 = x`): value is cleared and returned, not written
        const rhs = emit(node.v, pool, cx);
        const F = cx.F, mode = cx.mode;
        return (P) => (mode.md2 ? SAN(rhs(P)) : F(rhs(P)));
      }
      case 'un': {
        const a = emit(node.a, pool, cx);
        if (node.op === '-') return (P) => -a(P);
        if (node.op === '!') {
          const mode = cx.mode;
          return (P) => { const v = a(P); return (mode.md2 ? !T_MD2(v) : v === 0) ? 1 : 0; };
        }
        return a;
      }
      case 'seq': {
        const list = node.list.map((x) => emit(x, pool, cx));
        const n = list.length;
        return (P) => {
          let v = 0;
          for (let i = 0; i < n; i++) v = list[i](P);
          return v;
        };
      }
      case 'loop': {
        const n = emit(node.n, pool, cx);
        const body = node.body.map((b) => emit(b, pool, cx));
        const budget = cx.budget, mode = cx.mode;
        const len = body.length;
        /* Budget: can write loop(10000, …) in a preset per_pixel. your network
           At 60fps on node 1271, that's 762 million operations per frame —
           the application freezes. The budget is reset at every run() call and the block's
           It is given according to HOW MANY TIMES you run (see Preset). Loop if exceeded
           is cut; The preset looks wrong but the application lives on. */
        return (P) => {
          let k = n(P) | 0;
          if (k < 0) k = 0;
          if (mode.md2 && k > LOOP_CAP) k = LOOP_CAP;
          for (let i = 0; i < k; i++) {
            if (--budget.n < 0) break;
            for (let j = 0; j < len; j++) body[j](P);
          }
          return 0;
        };
      }
      case 'bufset': {
        const g = node.buf === 'gmegabuf';
        const mem = g ? GMEM : pool.mem;
        const i = emit(node.i, pool, cx);
        const v = emit(node.v, pool, cx);
        const F = cx.F, mode = cx.mode;
        if (!node.compound) {
          return (P) => {
            const md2 = mode.md2;
            return mem.set(memKey(i(P), md2, g), md2 ? SAN(v(P)) : F(v(P)), memMax(md2, g));
          };
        }
        /* In compound assignment, the index is evaluated ONCE: `megabuf(n=n+1) *= 2`
           If an index with side effects like this were studied twice, it would be tested in two different eyes.
           He could read and write. The operator is also selected here at compile time.
           It writes raw when harmony is on (see SAN). */
        const D = cx.D, MM = cx.M, op = node.compound;
        const apply = op === '+' ? (a, b) => (mode.md2 ? ADD_MD2(a, b) : a + b)
          : op === '-' ? (a, b) => (mode.md2 ? SUB_MD2(a, b) : a - b)
            : op === '*' ? (a, b) => (mode.md2 ? MUL_MD2(a, b) : a * b)
              : op === '/' ? (a, b) => D(a, b)
                : (a, b) => MM(a, b);
        return (P) => {
          const md2 = mode.md2, max = memMax(md2, g);
          const k = memKey(i(P), md2, g);
          const r = apply(mem.get(k, max), v(P));
          return mem.set(k, md2 ? r : F(r), max);
        };
      }
      case 'bin':
        return binExpr(node, pool, cx);
      case 'call':
        return callExpr(node, pool, cx);
      default:
        return () => 0;
    }
  }


  /* LEAF OPERAND: a plain variable (except regs — they are
     not in the pool) or a number. `leafOf` returns the index or constant. */
  function leafOf(node, pool) {
    if (node.k === 'num') return { v: isFinite(node.v) ? node.v : 0 };
    if (node.k === 'var' && !REG_RE.test(node.name)) return { i: pool.id(node.name) };
    return null;
  }

  /* LEAFY CLOSURES FOR `+ − ·` (#621, general velocity). per_pixel per network
     node and more than half of the operands are either a plain variable or
     da number; each was a separate closing call (`(P) => P[i]`). here
     The variable is read directly from the array and the number is read from the constant. Conclusion and reading
     The order is the same as the general way: left variable right in MilkDrop reading (late)
     read AFTER the statement (pointer order, see binExpr), in the old reading
     before. Situations with two constants or two expressions are left to the general rule. */
  function arithLeaf(op, a, b, A, B, cx) {
    const md = cx.mode, late = cx.md2Ast;
    const shape = (A ? (A.i !== undefined ? 'v' : 'n') : 'e') + (B ? (B.i !== undefined ? 'v' : 'n') : 'e');
    const ai = A && A.i !== undefined ? A.i : 0, bi = B && B.i !== undefined ? B.i : 0;
    const av = A && A.i === undefined ? A.v : 0, bv = B && B.i === undefined ? B.v : 0;
    switch (op + shape) {
      case '+ ev': return (P) => { const x = a(P), y = P[bi]; return md.md2 ? ADD_MD2(x, y) : x + y; };
      case '+ ve': return late
        ? (P) => { const y = b(P), x = P[ai]; return md.md2 ? ADD_MD2(x, y) : x + y; }
        : (P) => { const x = P[ai], y = b(P); return md.md2 ? ADD_MD2(x, y) : x + y; };
      case '+ vv': return (P) => { const x = P[ai], y = P[bi]; return md.md2 ? ADD_MD2(x, y) : x + y; };
      case '+ en': return (P) => { const x = a(P); return md.md2 ? ADD_MD2(x, bv) : x + bv; };
      case '+ ne': return (P) => { const y = b(P); return md.md2 ? ADD_MD2(av, y) : av + y; };
      case '+ vn': return (P) => { const x = P[ai]; return md.md2 ? ADD_MD2(x, bv) : x + bv; };
      case '+ nv': return (P) => { const y = P[bi]; return md.md2 ? ADD_MD2(av, y) : av + y; };
      case '-ev': return (P) => { const x = a(P), y = P[bi]; return md.md2 ? SUB_MD2(x, y) : x - y; };
      case '-ve': return late
        ? (P) => { const y = b(P), x = P[ai]; return md.md2 ? SUB_MD2(x, y) : x - y; }
        : (P) => { const x = P[ai], y = b(P); return md.md2 ? SUB_MD2(x, y) : x - y; };
      case '-vv': return (P) => { const x = P[ai], y = P[bi]; return md.md2 ? SUB_MD2(x, y) : x - y; };
      case '-en': return (P) => { const x = a(P); return md.md2 ? SUB_MD2(x, bv) : x - bv; };
      case '-ne': return (P) => { const y = b(P); return md.md2 ? SUB_MD2(av, y) : av - y; };
      case '-vn': return (P) => { const x = P[ai]; return md.md2 ? SUB_MD2(x, bv) : x - bv; };
      case '-nv': return (P) => { const y = P[bi]; return md.md2 ? SUB_MD2(av, y) : av - y; };
      case '*ev': return (P) => { const x = a(P), y = P[bi]; return md.md2 ? MUL_MD2(x, y) : x * y; };
      case '*ve': return late
        ? (P) => { const y = b(P), x = P[ai]; return md.md2 ? MUL_MD2(x, y) : x * y; }
        : (P) => { const x = P[ai], y = b(P); return md.md2 ? MUL_MD2(x, y) : x * y; };
      case '*vv': return (P) => { const x = P[ai], y = P[bi]; return md.md2 ? MUL_MD2(x, y) : x * y; };
      case '*en': return (P) => { const x = a(P); return md.md2 ? MUL_MD2(x, bv) : x * bv; };
      case '*ne': return (P) => { const y = b(P); return md.md2 ? MUL_MD2(av, y) : av * y; };
      case '*vn': return (P) => { const x = P[ai]; return md.md2 ? MUL_MD2(x, bv) : x * bv; };
      case '*nv': return (P) => { const y = P[bi]; return md.md2 ? MUL_MD2(av, y) : av * y; };
      default: return null;
    }
  }

  function binExpr(node, pool, cx) {
    let a = emit(node.a, pool, cx);
    let b = emit(node.b, pool, cx);
    if (node.op === '+' || node.op === '-' || node.op === '*') {
      const A = leafOf(node.a, pool), B = leafOf(node.b, pool);
      const f = (A || B) && arithLeaf(node.op, a, b, A, B, cx);
      if (f) return f;
    }
    /* Pointer sequence (#580 in MilkDrop reading). ns-eel is a simple variable
       gives it as a INDICATOR to the transaction and reads its value at transaction time; other
       The operand has already been calculated at that time. `b*(b = 7)` in MilkDrop
       7·7 = 49 (eelref: `g = 1 + b*b = 7` → 50). Left operand variable, right
       If it is a calculated expression, the right is calculated first. Shorted `&&`/`||`
       Except: there the right side doesn't work unless necessary. */
    if (cx.md2Ast && node.op !== '&&' && node.op !== '||' && node.a.k === 'var'
        && node.b.k !== 'var' && node.b.k !== 'num') {
      const a0 = a, b0 = b;
      let cb = 0;
      a = (P) => { cb = b0(P); return a0(P); };
      b = () => cb;
    }
    const F = cx.F, md = cx.mode;
    switch (node.op) {
      // Bleed ±DBL_MAX with fit on (clipping mode, see OVF)
      case '+': return (P) => { const x = a(P), y = b(P); return md.md2 ? ADD_MD2(x, y) : x + y; };
      case '-': return (P) => { const x = a(P), y = b(P); return md.md2 ? SUB_MD2(x, y) : x - y; };
      case '*': return (P) => { const x = a(P), y = b(P); return md.md2 ? MUL_MD2(x, y) : x * y; };
      // Division by zero: 0 when off, infinity/NaN when on as in MilkDrop (see D)
      case '/': { const D = cx.D; return (P) => D(a(P), b(P)); }
      case '%': { const M = cx.M; return (P) => M(a(P), b(P)); }
      case '^': return (P) => { const x = a(P), y = b(P); return md.md2 ? POW_MD2(x, y) : F(Math.pow(x, y)); };
      // With closeness margin (CLOSE) when harmony is on
      case '==': {
        const mode = cx.mode;
        return (P) => { const x = a(P), y = b(P); return (mode.md2 ? EQ_MD2(x, y) : x === y) ? 1 : 0; };
      }
      case '!=': {
        const mode = cx.mode;
        return (P) => { const x = a(P), y = b(P); return (mode.md2 ? !EQ_MD2(x, y) : x !== y) ? 1 : 0; };
      }
      // `<` and `>` with NaN are TRUE on x87 (see LT_MD2); `<=`, `>=` literal
      case '<': return (P) => { const x = a(P), y = b(P); return (md.md2 ? LT_MD2(x, y) : x < y) ? 1 : 0; };
      case '>': return (P) => { const x = a(P), y = b(P); return (md.md2 ? GT_MD2(x, y) : x > y) ? 1 : 0; };
      case '<=': return (P) => (a(P) <= b(P) ? 1 : 0);
      case '>=': return (P) => (a(P) >= b(P) ? 1 : 0);
      /* && and || Short-circuits like in JavaScript: right side
         DO NOT CALL unless necessary. So was the old generated code; containing assignment
         a right side would make a difference between the two behaviors. */
      case '&&': {
        const mode = cx.mode;
        return (P) => ((mode.md2 ? T_MD2(a(P)) && T_MD2(b(P)) : a(P) !== 0 && b(P) !== 0) ? 1 : 0);
      }
      case '||': {
        const mode = cx.mode;
        return (P) => ((mode.md2 ? T_MD2(a(P)) || T_MD2(b(P)) : a(P) !== 0 || b(P) !== 0) ? 1 : 0);
      }
      // Bit operators round to integers; 64 bit with compatibility on (AND_MD2)
      case '&': {
        const mode = cx.mode;
        return (P) => (mode.md2 ? AND_MD2(a(P), b(P)) : (a(P) | 0) & (b(P) | 0));
      }
      case '|': {
        const mode = cx.mode;
        return (P) => (mode.md2 ? OR_MD2(a(P), b(P)) : (a(P) | 0) | (b(P) | 0));
      }
      default: return () => 0;
    }
  }

  /* FREQUENT FUNCTIONS AT THEIR OWN CALL POINTS (#621, general speed). on the public road
     all single-argument functions share the same closing text; V8 o
     At the point, sin, cos, abs... it sees all of them and does not enter the call into the line.
     A separate text for each function, a single target for each. Called functions
     the same as those on the general road; However, the call has a different place. */
  function hotCall(name, a, f0, fm, mode) {
    const x = a[0], y = a[1];
    const key = a.length === 1 ? name : a.length === 2 ? name + '/2' : '';
    if (fm && f0) {
      switch (key) {
        case 'sin': return (P) => (mode.md2 ? fm(x(P)) : f0(x(P)));
        case 'cos': return (P) => (mode.md2 ? fm(x(P)) : f0(x(P)));
        case 'asin': return (P) => (mode.md2 ? fm(x(P)) : f0(x(P)));
        case 'acos': return (P) => (mode.md2 ? fm(x(P)) : f0(x(P)));
        case 'sqr': return (P) => (mode.md2 ? fm(x(P)) : f0(x(P)));
        case 'sqrt': return (P) => (mode.md2 ? fm(x(P)) : f0(x(P)));
        case 'sign': return (P) => (mode.md2 ? fm(x(P)) : f0(x(P)));
        case 'pow/2': return (P) => (mode.md2 ? fm(x(P), y(P)) : f0(x(P), y(P)));
        case 'min/2': return (P) => (mode.md2 ? fm(x(P), y(P)) : f0(x(P), y(P)));
        case 'max/2': return (P) => (mode.md2 ? fm(x(P), y(P)) : f0(x(P), y(P)));
        case 'above/2': return (P) => (mode.md2 ? fm(x(P), y(P)) : f0(x(P), y(P)));
        case 'below/2': return (P) => (mode.md2 ? fm(x(P), y(P)) : f0(x(P), y(P)));
        default: return null;
      }
    }
    const f = f0 || fm;
    switch (key) {
      case 'abs': return (P) => f(x(P));
      case 'int': return (P) => f(x(P));
      case 'atan': return (P) => f(x(P));
      case 'atan2/2': return (P) => f(x(P), y(P));
      default: return null;
    }
  }

  function callExpr(node, pool, cx) {
    const name = node.name;
    const a = node.args.map((x) => emit(x, pool, cx));
    const mode = cx.mode;
    // if() should short circuit: side effects of calculating both branches
    // would run (assignments) by mistake
    if (name === 'if') {
      const c = a[0], t = a[1], f = a[2];
      return (P) => ((mode.md2 ? T_MD2(c(P)) : c(P) !== 0) ? t(P) : f(P));
    }
    /* Functions that test correctness and equality with closeness margin when compliance is on
       (CLOSE). band/bor calculates both sides ALL — && and || short like
       they don't circuit; their borders are also different from them (T_STRICT). */
    if (name === 'equal') {
      const x = a[0], y = a[1];
      return (P) => { const u = x(P), v = y(P); return (mode.md2 ? EQ_MD2(u, v) : u === v) ? 1 : 0; };
    }
    if (name === 'bnot') {
      const x = a[0];
      return (P) => { const u = x(P); return (mode.md2 ? !T_MD2(u) : u === 0) ? 1 : 0; };
    }
    if (name === 'band') {
      const x = a[0], y = a[1];
      return (P) => { const u = x(P), v = y(P); return (mode.md2 ? T_STRICT(u) && T_STRICT(v) : u !== 0 && v !== 0) ? 1 : 0; };
    }
    if (name === 'bor') {
      const x = a[0], y = a[1];
      return (P) => { const u = x(P), v = y(P); return (mode.md2 ? T_STRICT(u) || T_STRICT(v) : u !== 0 || v !== 0) ? 1 : 0; };
    }
    if (name === 'rand') {
      const R = cx.R, n = a[0];
      return (P) => R(n(P));
    }
    if (name === 'while') {
      /* ns-eel's while: executes the statement, repeats UNTIL ZERO IS RETURNED.
         There is no guarantee that it will end — stopping is a problem. The budget is here
         It's not a decoration, it's the only reason why the app doesn't freeze. */
      const body = a[0];
      const budget = cx.budget;
      return (P) => {
        for (let it = 0; ; it++) {
          if (mode.md2 && it >= LOOP_CAP) break;
          if (--budget.n < 0) break;
          const v = body(P);
          if (mode.md2 ? !T_MD2(v) : v === 0) break;
        }
        return 0;
      };
    }
    if (name === 'exec2' || name === 'exec3') {
      // All work, returning the value of the LAST one — same meaning as array expression
      const n = a.length;
      return (P) => {
        let v = 0;
        for (let i = 0; i < n; i++) v = a[i](P);
        return v;
      };
    }
    if (name === 'megabuf' || name === 'gmegabuf') {
      const g = name === 'gmegabuf';
      const mem = g ? GMEM : pool.mem;
      const i = a[0];
      return (P) => {
        const md2 = mode.md2;
        return mem.get(memKey(i(P), md2, g), memMax(md2, g));
      };
    }
    /* The parser has already validated the name against the whitelist (unknown name
       throws SyntaxError), here it is solved directly from that table: working
       No instant search by name. */
    const def = own(FUNCS, name) ? FUNCS[name] : null;
    const f0 = def && def[1];
    /* Raw C/x87 behavior of MilkDrop with compatability on (FUNCS_MD2, see SAN);
       those that are protected when closed. invsqrt only parses when harmony is on. */
    const fm = own(FUNCS_MD2, name) ? FUNCS_MD2[name] : null;
    const hot = hotCall(name, a, f0, fm, mode);
    if (hot) return hot;
    const f = fm && f0 ? (...v) => (mode.md2 ? fm : f0)(...v) : (f0 || fm);
    if (!f) return () => 0;
    // We specialize by number of arguments: apply/propagate allocates array on each call
    /* Two separate call points: changing target at one point (`(md2 ? fm : f0)(…)`)
       Prevents V8 from inlining and is expensive per-pixel */
    if (fm && f0 && a.length === 1) { const x = a[0]; return (P) => (mode.md2 ? fm(x(P)) : f0(x(P))); }
    if (fm && f0 && a.length === 2) { const x = a[0], y = a[1]; return (P) => (mode.md2 ? fm(x(P), y(P)) : f0(x(P), y(P))); }
    if (a.length === 1) { const x = a[0]; return (P) => f(x(P)); }
    if (a.length === 2) { const x = a[0], y = a[1]; return (P) => f(x(P), y(P)); }
    if (a.length === 3) { const x = a[0], y = a[1], z = a[2]; return (P) => f(x(P), y(P), z(P)); }
    return (P) => f.apply(null, a.map((g) => g(P)));
  }

  /* Compiles a block of equations.

     Return: { run(P), pool, error } — if there is an error, run still runs but there is no
     It doesn't do anything. A broken preset should not stop the application; what's going on
     Just telling the user is enough.

     opts.mode: { md2 } — MilkDrop 2 compatibility (#580). Closures EVERY
       It's reading ON CALL, so it recompiles when the switch is flipped
       It is not necessary. If not given, old behavior.
     opts.md2Funcs: Recognize MilkDrop's internal function names (`_aboeq` …).
       Since the decision is made at the time of separation, these names are changed when the switch is turned.
       The preset using is being re-established (readingsDiffer). */
  function compile(src, pool, opts) {
    const p = pool || new Pool();
    const o = opts || {};
    let stmts;
    try {
      stmts = parse(src, { md2: !!o.md2Funcs });
    } catch (e) {
      return { run: () => {}, pool: p, error: String(e.message || e), statements: 0 };
    }
    /* Skipped statements are reported as errors — the preset still works, but
       for the panel to show this. Running silently may not cause any harm to the user.
       He would hide the reason for an apparent scene. */
    const skipped = (stmts.errors || []).slice();
    /* BLOCK if even one statement fails to compile in MilkDrop's reading (md2Parse)
       Dropping ENTIRELY — MilkDrop does not run that block at all (state.cpp
       RecompileExpressions: No code when NSEEL_code_compile returns NULL).
       In the past, people were being rescued, one by one; What's wrong with parsers?
       Since it decomposes, dropping it entirely would also drop the correct blocks. anymore
       parser is the same as MilkDrop's: on 10,757 unique blocks of the corpus
       Whether it is compiled or not is the same in both engines (eelref). */
    if (stmts.md2 && skipped.length) {
      return {
        run: () => 0, pool: p, statements: 0, skipped: skipped.length, dropped: true,
        error: 'Block not compiled (MilkDrop does not execute it either): ' + skipped.join(' | '),
        resetSeed: () => {},
      };
    }
    const mode = o.mode || { md2: false };
    // Assistants are given to the closing from outside; free in generated code
    // There is no identifier.
    const F = (v) => (isFinite(v) ? v : 0);
    // Raw division with harmony on (division by zero infinity/NaN; assignment clears — SAN)
    const D = (a, b) => (mode.md2 ? DIV_MD2(a, b) : b === 0 ? 0 : F(a / b));
    // Remainder: MilkDrop's (MOD_MD2) with compliance on, checked when off
    const M = (a, b) => {
      if (mode.md2) return MOD_MD2(a, b);
      const bi = b | 0;
      return bi === 0 ? 0 : (a | 0) % bi;
    };
    /* rand(n). Seeded, because offline export is frame by frame
       It needs to be repeatable.

       MilkDrop's with matching turned on: NOT INTEGER, 0 to max(1, floor(n))
       a decimal number between (nseel-cfunc.c nseel_int_rand:
       `genrand_int32() * (1.0 / 0xFFFFFFFF) * x`). branch that gives integers
       It depends on NSEEL_EEL1_COMPAT_MODE and both MilkDrop code bases use it
       does not open; That's why `int(rand(4))`, which is common in the corpus, exists. generator
       In our (MilkDrop's Mersenne Twister), the spacing and dispersion are the same.
       Old behavior when off: 0..n−1 integer. */
    let seed = (o.seed || 12345) >>> 0;
    const R = (n) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      if (mode.md2) {
        const x = Math.floor(n);
        return seed * (1 / 4294967295) * (x < 1 ? 1 : x);
      }
      const k = Math.max(1, Math.floor(n) || 1);
      return (seed / 4294967296) * k | 0;
    };

    /* Auxiliary closures are given here. R excludes the seed
       For resetSeed it also works afterwards. */
    const budget = { n: 0 };
    const cx = { F, D, M, R, budget, mode, md2Ast: !!stmts.md2 };
    const LOOP_BUDGET = Math.max(0, Number(o.loopBudget) || 65536);
    // Budget with fit on (same as not): Close to what MilkDrop allows
    const LOOP_BUDGET_MD2 = Math.max(0, Number(o.loopBudgetMd2) || LOOP_BUDGET);

    let prog;
    try {
      /* The expression's value is not used (discarding the run return); Every idiom used to be
         It was wrapped in a closure that kept its result finite — a waste of time per node.
         call (#621, general speed). */
      prog = stmts.map((st) => emit(st, p, cx));
    } catch (e) {
      return { run: () => {}, pool: p, error: 'derleme: ' + String(e.message || e), statements: 0 };
    }

    return {
      pool: p,
      error: skipped.length
        ? skipped.length + ' statements skipped: ' + skipped.join(' | ')
        : '',
      skipped: skipped.length,
      statements: stmts.length,
      resetSeed: (sd) => { seed = (sd || 12345) >>> 0; },
      /* cap: the budget for this run cannot be greater than this (sum of squares of the figure).
         Return: the tour spent. */
      run: (P, cap) => {
        const V = P || p.values;
        const b = mode.md2 ? LOOP_BUDGET_MD2 : LOOP_BUDGET;
        const start = cap !== undefined && cap < b ? cap : b;
        budget.n = start;
        try {
          for (let i = 0; i < prog.length; i++) prog[i](V);
        } catch (e) { /* runtime error should not drop the frame */ }
        return start - Math.max(0, budget.n);
      },
    };
  }

  // ==========================================================================
  // .milk file parser
  // ==========================================================================
  /* MilkDrop preset file is INI-like but inconsistent: rows of equations
     with numbered keys like `per_frame_1=`, `per_frame_2=`
     are written and need to be combined in order; sometimes the keys are big
     it is lettered; The file may end up in garbage. Being discriminating and tolerant
     have to — the strict one would reject most real-world files. */
  function parseMilk(text) {
    const lines = String(text == null ? '' : text).split(/\r?\n/);
    const params = {};
    const blocks = {};
    const warpShader = [];
    const compShader = [];
    const waves = {};
    const shapes = {};

    const push = (map, key, idx, value) => {
      (map[key] = map[key] || []).push({ idx, value });
    };

    for (const raw of lines) {
      const line = raw.trim();
      if (!line || line[0] === '[') continue;
      const eq = line.indexOf('=');
      if (eq < 0) continue;
      const key = line.slice(0, eq).trim().toLowerCase();
      const value = line.slice(eq + 1);

      // Numbered rows of equations
      let m = /^per_frame_init_(\d+)$/.exec(key);
      if (m) { push(blocks, 'per_frame_init', +m[1], value); continue; }
      m = /^per_frame_(\d+)$/.exec(key);
      if (m) { push(blocks, 'per_frame', +m[1], value); continue; }
      m = /^per_pixel_(\d+)$/.exec(key);
      if (m) { push(blocks, 'per_pixel', +m[1], value); continue; }
      m = /^per_vertex_(\d+)$/.exec(key);
      if (m) { push(blocks, 'per_pixel', +m[1], value); continue; } // synonym
      m = /^warp_(\d+)$/.exec(key);
      if (m) { warpShader.push({ idx: +m[1], value }); continue; }
      m = /^comp_(\d+)$/.exec(key);
      if (m) { compShader.push({ idx: +m[1], value }); continue; }

      // Custom waves/shapes
      m = /^wave_(\d+)_(init|per_frame|per_point)(\d+)$/.exec(key);
      if (m) {
        const w = (waves[+m[1]] = waves[+m[1]] || {});
        push(w, m[2], +m[3], value);
        continue;
      }
      m = /^shape_(\d+)_(init|per_frame)(\d+)$/.exec(key);
      if (m) {
        const sh = (shapes[+m[1]] = shapes[+m[1]] || {});
        push(sh, m[2], +m[3], value);
        continue;
      }

      // Numeric or textual parameter
      const n = parseFloat(value);
      params[key] = isFinite(n) && /^[\s\-+.0-9eE]+$/.test(value) ? n : value.trim();
    }

    /* Numbered lines join WITHOUT PUTTING ANYTHING IN BETWEEN. MilkDrop long
       cuts the equations at a fixed character limit and the truncated symbol
       can pass through the middle: `...above(Treb,t` + `reb_Att))))...`. intercede
       Putting a line break will split that symbol in half and the preset cannot be parsed.
       Statements are separated by `;`, and the end of a line is only considered a space.
       For this merge does not change anything else. */
    /* Joining numbered rows can be broken in both DIRECTIONS and
       case cannot be distinguished at the word level:

         abutting -> `...above(Treb,t` + `reb_Att)` = `treb_Att` TRUE
         affix -> `...bass_att` + `chng=sin(..)` = `bass_attchng` FALSE

       Discerning result: what is true is distinguished, what is false
       cannot be separated. So it is concatenated first, if it cannot be parsed the line
       The form combined with the ending is tried. If both are not possible, concatenated
       the form rotates; Let the error message belong to the primary comment. */
    const joinWith = (arr, sep) => (arr || []).slice().sort((a, b) => a.idx - b.idx)
      /* BEFORE line comment and line by line: single after concatenation
         `//` swallows all subsequent keys and the block is silently executed.
         ejaculates. It was measured — 630 of 10,347 presets were discharged like this. */
      .map((x) => String(x.value).replace(/\/\/.*$/, ''))
      .join(sep);
    /* parse doesn't throw anymore (there is statement level recovery), so
       merge selection looks at the NUMBER of errors. */
    const parses = (t) => { try { return parse(t).errors.length === 0; } catch (e) { return false; } };
    /* Shader blocks are HLSL, not equations. The above join them
       NOT APPLICABLE: the equation parser will never accept HLSL
       The concatenated format is selected each time and the lines are merged.
       Shaders preserve line structure and pass comments to their compiler.
       leaves. */
    const joinShader = (arr) => (arr || []).slice()
      .sort((a, b) => a.idx - b.idx)
      /* MilkDrop backquotes each shader line: warp_1=`ret = ...
         The backquote is not part of the line, it is MilkDrop's carriage return;
         If it is not stripped, it goes to the GLSL compiler as an invalid symbol. */
      .map((x) => String(x.value).replace(/^`/, ''))
      .join('\n');
    const join = (arr) => {
      const glued = joinWith(arr, '');
      if (!arr || arr.length < 2 || parses(glued)) return glued;
      const lined = joinWith(arr, '\n');
      return parses(lined) ? lined : glued;
    };
    const joinBlocks = (map) => {
      const out = {};
      for (const k in map) out[k] = join(map[k]);
      return out;
    };

    /* Block NUMBER is protected. Preset only selects wave 0 and 3.
       can define; putting them into the array in order and counting the positions in the array,
       `wavecode_3_*` parameters of that wave with `wavecode_1_*`
       would match — the color and number of samples would come from another wave. */
    const wavesOut = [];
    for (const k of Object.keys(waves).sort((a, b) => a - b)) {
      const o = joinBlocks(waves[k]);
      o.index = +k;
      wavesOut.push(o);
    }
    const shapesOut = [];
    for (const k of Object.keys(shapes).sort((a, b) => a - b)) {
      const o = joinBlocks(shapes[k]);
      o.index = +k;
      shapesOut.push(o);
    }

    return {
      params,
      init: join(blocks.per_frame_init),
      perFrame: join(blocks.per_frame),
      perPixel: join(blocks.per_pixel),
      warpShader: joinShader(warpShader),
      compShader: joinShader(compShader),
      waves: wavesOut,
      shapes: shapesOut,
    };
  }

  /* READING OF MILKDROP 2 (#580). When compatibility is on, the preset file is
     reading (`readMilk`); When closed, the `parseMilk` above remains.

     MilkDrop first converts the file into a directory line by line (state.cpp
     _GetLineByName; The D3D9 version of BeatDrop is the same): the NAME of the line goes to the first `=`, the first
     The part up to the space or the end of the line, VALUE is after that.
     Then it searches for the keys in their OWN order (CState::Import, CWave::Import,
     CShape::Import): first to the line immediately following the previous read
     He looks, if not, he scans from the beginning. Differences from our parser —
     It appears in 25 of the corpus' 10,332 presets:
      - key case sensitive (`PSVERSION_comp` not read);
      - the name of the indented line is empty, not readable at all; `key value` (with space)
        read, `key = value` not read (value starts with `=`);
      - the next or FIRST occurrence in the twice-written key, not the last;
      - integer keys `%d`: `textured=0.05` 0, `bBrighten=0.5` 0;
        floats `%f`: leading number, `.975;` 0.975; if there is no number
        the key is considered unread;
      - numbered lines of code end in the first missing number, reverse in the first line
        quotes are omitted in every line of code;
      - comments and lines to end of line with `//` and `\\` in equation lines
        It pastes WITHOUT ANYTHING IN BETWEEN, preserving the space at the end of the line
        (ReadCode, StripLinefeedCharsAndComments). Our parser
        If the conjoined form does not parse, it is concatenated with a line break.
     The unreadable key does NOT exist after all; The engine gives the default.

     Don'ts: MilkDrop reads the bytes, the engine gets the decoded text.
     It counts the 0xFF byte as the end of file, and any value exceeding 251 characters is stored in the directory.
     Splitting bytes on a second line rules; verbatim in deciphered text
     cannot be installed and has no effect on any files in the corpus. Values double
     remains: MilkDrop converts to float, difference is less than 1e-7. uncompilable
     a block falls in its entirety in MilkDrop; When harmony is clear, we also have (see.
     md2Parse and compile): parser is now the same as MilkDrop's, corpus
     Whether or not it is compiled into the 10,757 unique block is the same for both engines. */
  function md2Index(text) {
    const s = String(text == null ? '' : text);
    const N = s.length;
    const names = [];
    const vals = [];
    let i = 0;
    while (i < N) {
      // Name: to end of line, space, or '='
      let j = i;
      while (j < N) {
        const c = s.charCodeAt(j);
        if (c === 13 || c === 10 || c === 32 || c === 61) break;
        j++;
      }
      if (j >= N) break;
      const stop = s.charCodeAt(j);
      let next = j + 1;
      if (stop === 61 || stop === 32) {
        names.push(s.slice(i, j));
        // Value read in search: to end of line
        let e = next;
        while (e < N && s.charCodeAt(e) !== 13 && s.charCodeAt(e) !== 10) e++;
        vals.push(s.slice(next, e));
        // Index swallows the rest of the line up to LF (fgets)
        const lf = s.indexOf('\n', next);
        next = lf < 0 ? N : lf + 1;
      }
      // Leftover line breaks
      while (next < N && (s.charCodeAt(next) === 13 || s.charCodeAt(next) === 10)) next++;
      i = next;
    }
    /* Search: first the line after the previous reading, otherwise from the beginning.
       A missing key does not disrupt the sequence. */
    let line = 0;
    const find = (name) => {
      if (!(line < names.length && names[line] === name)) {
        const k = names.indexOf(name);
        if (k < 0) return null;
        line = k;
      }
      return vals[line++];
    };
    return { find };
  }

  // %d: leading spaces, signs and numbers; %f: leading number in C locale
  const md2Int = (v) => {
    const m = /^[ \t\n\v\f\r]*([+-]?\d+)/.exec(v);
    return m ? parseInt(m[1], 10) : null;
  };
  const md2Float = (v) => {
    const m = /^[ \t\n\v\f\r]*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/.exec(v);
    return m ? parseFloat(m[1]) : null;
  };

  /* Version lines, in the order and rule that MilkDrop reads in Import —
     These are the first reads of the file, so `parseMilkMd2` also reads these exact values.
     finds it. Mixes (milkdrop-mashup.js) take the same rule from here. */
  function readVersions(text, idx) {
    const ix = idx || md2Index(text);
    const out = {};
    const I = (k) => {
      const v = ix.find(k);
      const n = v === null ? null : md2Int(v);
      if (n !== null) out[k.toLowerCase()] = n;
    };
    I('MILKDROP_PRESET_VERSION');
    const ver = typeof out.milkdrop_preset_version === 'number' ? out.milkdrop_preset_version : 100;
    if (ver === 200) I('PSVERSION');
    else if (ver > 200) { I('PSVERSION_WARP'); I('PSVERSION_COMP'); }
    return out;
  }

  /* If `seen` is given, every key sought (in lower case) is written there.
     If `raw` is given, the lines of each code block are the ones MilkDrop finds
     in order and without pasting, there with the prefix (`raw['per_frame_']`):
     editor (#578) shows the block with the same lines that MilkDrop sees —
     Which of the duplicate numbers he chooses depends on the order of the call. */
  function parseMilkMd2(text, seen, raw, slots) {
    /* Wave and shape slot: MilkDrop 2 in 4 (md_defines.h
       MAX_CUSTOM_WAVES/SHAPES), 16 in MilkDrop 3 mode (#567). reading at 4
       The order and search position are the same as before. */
    const SLOTS = slots === 16 ? 16 : 4;
    const ix = md2Index(text);
    const params = readVersions(text, ix);
    const put = (k, parse) => {
      if (seen) seen.add(k.toLowerCase());
      const v = ix.find(k);
      const n = v === null ? null : parse(v);
      if (n !== null) params[k.toLowerCase()] = n;
    };
    const I = (...keys) => keys.forEach((k) => put(k, md2Int));
    const F = (...keys) => keys.forEach((k) => put(k, md2Float));
    const code = (prefix) => {
      const out = [];
      for (let n = 1; ; n++) {
        const v = ix.find(prefix + n);
        if (v === null) break;
        out.push(v.charAt(0) === '`' ? v.slice(1) : v);
      }
      if (raw) raw[prefix] = out.slice();
      return out;
    };
    // Equation: line by line comment breaks, lines stick
    const eq = (lines) => lines.map((l) => {
      const a = l.indexOf('//');
      const b = l.indexOf('\\\\');
      const cut = a < 0 ? b : b < 0 ? a : Math.min(a, b);
      return cut < 0 ? l : l.slice(0, cut);
    }).join('');

    // Genel
    F('fRating', 'fDecay', 'fGammaAdj', 'fVideoEchoZoom', 'fVideoEchoAlpha');
    I('nVideoEchoOrientation', 'bRedBlueStereo', 'bBrighten', 'bDarken', 'bSolarize', 'bInvert');
    F('fShader', 'b1n', 'b2n', 'b3n', 'b1x', 'b2x', 'b3x', 'b1ed');
    // Dalga
    I('nWaveMode', 'bAdditiveWaves', 'bWaveDots', 'bWaveThick', 'bModWaveAlphaByVolume', 'bMaximizeWaveColor');
    F('fWaveAlpha', 'fWaveScale', 'fWaveSmoothing', 'fWaveParam', 'fModWaveAlphaStart', 'fModWaveAlphaEnd',
      'wave_r', 'wave_g', 'wave_b', 'wave_x', 'wave_y',
      'nMotionVectorsX', 'nMotionVectorsY', 'mv_dx', 'mv_dy', 'mv_l', 'mv_r', 'mv_g', 'mv_b');
    I('bMotionVectorsOn');
    F('mv_a');
    const waves = [];
    for (let i = 0; i < SLOTS; i++) {
      const k = (n) => 'wavecode_' + i + '_' + n;
      I(k('enabled'), k('samples'), k('sep'), k('bSpectrum'), k('bUseDots'), k('bDrawThick'), k('bAdditive'));
      F(k('scaling'), k('smoothing'), k('r'), k('g'), k('b'), k('a'));
      const w = { index: i };
      const init = code('wave_' + i + '_init');
      const frame = code('wave_' + i + '_per_frame');
      const point = code('wave_' + i + '_per_point');
      if (init.length) w.init = eq(init);
      if (frame.length) w.per_frame = eq(frame);
      if (point.length) w.per_point = eq(point);
      if (init.length || frame.length || point.length) waves.push(w);
    }
    const shapes = [];
    for (let i = 0; i < SLOTS; i++) {
      const k = (n) => 'shapecode_' + i + '_' + n;
      I(k('enabled'), k('sides'), k('additive'), k('thickOutline'), k('textured'), k('num_inst'));
      F(k('x'), k('y'), k('rad'), k('ang'), k('tex_ang'), k('tex_zoom'), k('r'), k('g'), k('b'), k('a'),
        k('r2'), k('g2'), k('b2'), k('a2'), k('border_r'), k('border_g'), k('border_b'), k('border_a'));
      const s = { index: i };
      const init = code('shape_' + i + '_init');
      const frame = code('shape_' + i + '_per_frame');
      if (init.length) s.init = eq(init);
      if (frame.length) s.per_frame = eq(frame);
      if (init.length || frame.length) shapes.push(s);
    }
    // Hareket
    F('zoom', 'rot', 'cx', 'cy', 'dx', 'dy', 'warp', 'sx', 'sy');
    I('bTexWrap', 'bDarkenCenter');
    F('fWarpAnimSpeed', 'fWarpScale', 'fZoomExponent',
      'ob_size', 'ob_r', 'ob_g', 'ob_b', 'ob_a', 'ib_size', 'ib_r', 'ib_g', 'ib_b', 'ib_a');
    const init = eq(code('per_frame_init_'));
    const perFrame = eq(code('per_frame_'));
    const perPixel = eq(code('per_pixel_'));
    const warpShader = code('warp_').join('\n');
    const compShader = code('comp_').join('\n');
    return { params, init, perFrame, perPixel, warpShader, compShader, waves, shapes };
  }

  // Reading by compatibility key: MilkDrop's when on, legacy parser when off
  const readMilk = (text, accurate, slots) => (accurate === false ? parseMilk(text) : parseMilkMd2(text, null, null, slots));

  /* MILKDROP 3 EXTENSIONS (#567). Which MilkDrop 3 extension of a preset?
     uses: 'slots' (5th–16th wave or shape slot enabled or coded),
     'slot4' (slot 5 only, i.e. number 4), 'q64' (q33–q64 in equations),
     'wavemode' (nWaveMode 8 and above), 'fft' and 'mouse' (get_fft in shader,
     get_fft_hz, mouse.x…). Recipe from MilkDrop 3's own description
     (README): 16 shapes and waves, q1–q64, 16 simple waveforms, in shader
     FFT and mouse; There is no access to the code of those features, only their names.

     Automatic mode (`md3Auto`) MD3 only 'slots', 'q64', 'fft' and 'mouse'
     counting. 14 of the corpus' 10,347 presets plug into the other two, and
     all MilkDrop 2 period file: 7 slot 4 open or
     it says coded (162 files carry the key to that slot), 5 of which are 8 and above
     It says wave mode. MilkDrop 2 was ignoring both (slot 4's
     beyond is not readable; mode `8%`) — that's what its authors see. */
  const MD3_AUTO = ['slots', 'q64', 'fft', 'mouse'];
  function md3Features(text) {
    const out = new Set();
    for (const raw of String(text == null ? '' : text).split('\n')) {
      const l = raw.replace(/\r$/, '');
      let m = /^(wavecode|shapecode)_(\d+)_enabled[ =]\s*([+-]?\d+)/i.exec(l);
      if (m && +m[2] >= 4 && +m[2] < 16 && +m[3] !== 0) out.add(+m[2] === 4 ? 'slot4' : 'slots');
      m = /^(wave|shape)_(\d+)_(?:init|per_frame|per_point)\d+[ =](.*)$/i.exec(l);
      if (m && +m[2] >= 4 && +m[2] < 16 && m[3].replace(/\/\/.*$/, '').trim()) out.add(+m[2] === 4 ? 'slot4' : 'slots');
      m = /^(?:per_frame_init_|per_frame_|per_pixel_|wave_\d+_(?:init|per_frame|per_point)|shape_\d+_(?:init|per_frame))\d+[ =](.*)$/i.exec(l);
      if (m && /(^|[^a-z0-9_])q(3[3-9]|[45]\d|6[0-4])(?![a-z0-9_])/i.test(m[1].replace(/\/\/.*$/, ''))) out.add('q64');
      m = /^nWaveMode[ =]\s*([+-]?\d+)/.exec(l);
      if (m && +m[1] >= 8) out.add('wavemode');
      m = /^(?:warp|comp)_\d+[ =](.*)$/i.exec(l);
      if (m) {
        const c = m[1].replace(/\/\/.*$/, '');
        if (/\bget_fft(?:_hz)?\s*\(/.test(c)) out.add('fft');
        if (/\bmouse\s*\.\s*[xyzw]/.test(c)) out.add('mouse');
      }
    }
    return Array.from(out);
  }
  const md3Auto = (text) => md3Features(text).some((f) => MD3_AUTO.indexOf(f) >= 0);
  // Format setting and text → is this preset read with MilkDrop 3 rules
  function isMd3(format, text) {
    if (format === 'md3') return true;
    if (format === 'md2') return false;
    return md3Auto(text);
  }

  /* Do the two readings differ in something the ENGINE USE in this file? harmony
     When the key is turned, it only then resets the engine preset.
     (equation case starts from the beginning); If it does not decompose, the preset remains in place.
     Compared to:
      - stage versions, as output by the engine (`md2Versions`) — raw
        `PSVERSION` line is not: MilkDrop does not read it unless the version is 200
        and most of the files are written anyway;
      - numeric keys that the engine reads from the file: MilkDrop's keys
        and frame variable names (the old parser might use a header like `decay=`
        He was also reading the line);
      - equations without spaces, shaders with line breaks trimmed: MilkDrop
        preserves the trailing space, the old parser was trimming it;
      - text is the same if MilkDrop's internal function names (`_aboeq` …) are present in the code
        However, COMPILE is different: those names are recognized only when harmony is on.
     Comparison without a space means that a space at the end of a line separates two symbols.
     may miss the situation he reserved; that preset will be correct the next time it is loaded.
     It is read, but when the key is turned, it remains with the old reading. */
  const MD2_READ_KEYS = new Set();
  function readingsDiffer(text) {
    const a = parseMilk(text);
    const b = parseMilkMd2(text);
    if (!MD2_READ_KEYS.size) {
      // All keys that MilkDrop is looking for (all are also searched in an empty file)
      parseMilkMd2('', MD2_READ_KEYS);
      for (const k of PF_RESET) MD2_READ_KEYS.add(k);
    }
    const eqs = (f) => JSON.stringify([f.init, f.perFrame, f.perPixel,
      (f.waves || []).map((w) => [w.index, w.init, w.per_frame, w.per_point]),
      (f.shapes || []).map((s) => [s.index, s.init, s.per_frame])].map(function strip(x) {
      return Array.isArray(x) ? x.map(strip) : typeof x === 'string' ? x.replace(/\s+/g, '') : x;
    }));
    const shaders = (f) => [f.warpShader, f.compShader].map((s) => String(s || '').replace(/[ \t]+$/gm, '')).join('\u0000');
    if (eqs(a) !== eqs(b) || shaders(a) !== shaders(b)) return true;
    const code = (f) => [f.init, f.perFrame, f.perPixel]
      .concat(...(f.waves || []).map((w) => [w.init, w.per_frame, w.per_point]),
        ...(f.shapes || []).map((s) => [s.init, s.per_frame])).join('\n');
    /* Compatibility also changes parsing (#580): internal function names, invsqrt,
       priority and association direction. Instead of guessing, the code is parsed into two modes
       comparing trees — it only works when the switch is turned. */
    const tree = (src, md2) => {
      const st = parse(src, { md2 });
      return JSON.stringify({ st, e: st.errors || [] });
    };
    for (const src of [code(a), code(b)]) {
      if (tree(src, false) !== tree(src, true)) return true;
    }
    if (JSON.stringify(md2Versions(a.params)) !== JSON.stringify(md2Versions(b.params))) return true;
    // Version keys do not exist in this set (readVersions does not save): they are compared above
    for (const k of MD2_READ_KEYS) {
      const va = typeof a.params[k] === 'number' ? a.params[k] : undefined;
      const vb = typeof b.params[k] === 'number' ? b.params[k] : undefined;
      if (va !== vb) return true;
    }
    return false;
  }

  /* The executable version of a preset.

     When the preset is loaded it compiles the blocks, once per frame, per_frame,
     Runs per_pixel once per network node and the results are readable
     Returns a structure. */

  /* Framewide inputs moved to custom wave/shape pools. list single
     lies in the ground: an unmoved name remains silently zeroed in the subblock and
     preset doesn't move at all — it doesn't give any errors. */
  /* Name in preset header -> name in equations. MilkDrop separates these two
     and presets use both: `nWaveMode=2` in the header,
     `wave_mode = 3` in per_frame. */
  const PARAM_ALIAS = [
    /* Framewide image settings. When `fDecay` is missed the result is silent
       but big: the engine couldn't find the name `decay` and went back to its default of 0.98
       was falling, but the preset had written 0.5. The image accumulates rather than fades
       and in a few seconds it was saturated with white. */
    ['fdecay', 'decay'],
    /* bTexWrap: texture addressing mode of warp transition. MilkDrop's default
       In the ON and reference package, 61% of the presets are used on. when off
       The image coming out from the edge does not enter back, the screen goes blank and the preset
       It looks like it's "done". */
    ['btexwrap', 'wrap'],
    /* `b1ed` in file, `blur1_edge_darken` in equation language. None in the corpus
       preset does not write from the equation, but a preset that reads both
       should find — MilkDrop binds the two to the same variable. */
    ['b1ed', 'blur1_edge_darken'],
    ['fgammaadj', 'gamma'],
    ['fvideoechoalpha', 'echo_alpha'],
    ['fvideoechozoom', 'echo_zoom'],
    ['nvideoechoorientation', 'echo_orient'],
    ['bdarkencenter', 'darken_center'],
    ['bbrighten', 'brighten'],
    ['bdarken', 'darken'],
    ['bsolarize', 'solarize'],
    ['binvert', 'invert'],
    /* fZoomExponent: exponent of zoom BY RADIUS. engine network
       standing in the middle of his transformation — `pow(zoom, pow(zoomexp, rad*2-1))`.
       There was no mapping: the file says `fZoomExponent`, the equation language is
       It reads `zoomexp`. The value not reached is `captureBase` `|| 1`
       It falls to its backup, so the zoom was not changing AT ALL from the center to the edge.
       In the corpus, 3,826 presets (37.0%) write a different exponent than the default. */
    ['fzoomexponent', 'zoomexp'],
    ['fwarpanimspeed', 'warpanimspeed'],
    ['fwarpscale', 'warpscale'],
    ['fshader', 'fshader'],
    ['nwavemode', 'wave_mode'],
    ['bwavedots', 'wave_usedots'],
    ['bwavethick', 'wave_thick'],
    ['badditivewaves', 'wave_additive'],
    ['bmaximizewavecolor', 'wave_brighten'],
    ['fwavealpha', 'wave_a'],
    ['fwavescale', 'wave_scale'],
    /* fWaveParam: second parameter of waveforms — in equation language
       Its name is `wave_mystery`. The engine is already READing `wave_mystery` from the file
       The value that came was not attached to it at all. 1/2/3/5. This is in waveforms
       the number changes the form itself; 3,484 presets (33.7%) from scratch
       It writes a different value. */
    ['fwaveparam', 'wave_mystery'],
    ['fwavesmoothing', 'wave_smoothing'],
    ['bmodwavealphabyvolume', 'wave_modalpha'],
    ['fmodwavealphastart', 'wave_modalpha_start'],
    ['fmodwavealphaend', 'wave_modalpha_end'],
    /* MOTION VECTORS. The grid is open in 92% of the presets in the corpus, but
       `mv_a` determines visibility: 8.6% have something greater than zero in the file
       alpha writes, 5.7% opens and closes in per_frame. Name in title
       The name in the equations is different here too — nMotionVectorsX / mv_x. */
    ['nmotionvectorsx', 'mv_x'],
    ['nmotionvectorsy', 'mv_y'],
    ['bmotionvectorson', 'mv_on'],
  ];

  /* ESTABLISHED NAMES RESET TO THE SQUARE PRESS.

     entire frame BEFORE MilkDrop runs per_frame on each frame
     reloads variables FROM preset FILE
     (`LoadPerFrameEvallibVars`). That is, the value that per_frame writes to `zoom`
     he is kicked out at the end of the frame; The next frame is again with the value in the file.
     It's starting.

     Since the pool was permanent in our case, this never happened: `zoom = zoom*1.01`
     A preset that says overlaps the previous one in each frame and zoom
     He was running away rationally.

     The q variables have the biggest impact: MilkDrop q1..q32
     It takes back the value left by per_frame_init in the frame, because q's
     COMMUNICATION channel between the overall frame and per_pixel/shape/wave,
     not persistent repository (persistent repository `reg00..reg99`). 2,015 in corpus
     preset (%19.5) accumulation like `q1 = q1 + ...` in per_frame
     writes: In MilkDrop this gives the SAME result in every frame, in our case
     He was angry. Comparison: only 193 using `reg`
     preset (1.9%) — that is, the preset that writes the accumulation with q and puts it into MilkDrop's
     He writes assuming that it has been reset.

     The list is from MilkDrop's own `LoadPerFrameEvallibVars` body
     taken verbatim; preset AUTHOR'S own variables (atime, beat, zm
     etc.) are NOT in the list and do not reset — they also remain in MilkDrop.

     `monitor` is out on purpose: MilkDrop it after every per_frame
     captures it again and carries it to the next frame, meaning the pool's natural
     his behavior is already correct. */
  const PF_RESET = [
    // 1. Piksel hareketini etkileyenler
    'zoom', 'zoomexp', 'rot', 'warp', 'cx', 'cy', 'dx', 'dy', 'sx', 'sy',
    // 2. Etkilemeyenler
    'decay', 'wave_a', 'wave_r', 'wave_g', 'wave_b', 'wave_x', 'wave_y',
    'wave_mystery', 'wave_mode',
    'ob_size', 'ob_r', 'ob_g', 'ob_b', 'ob_a',
    'ib_size', 'ib_r', 'ib_g', 'ib_b', 'ib_a',
    'mv_x', 'mv_y', 'mv_dx', 'mv_dy', 'mv_l', 'mv_r', 'mv_g', 'mv_b', 'mv_a',
    'echo_zoom', 'echo_alpha', 'echo_orient',
    'wave_usedots', 'wave_thick', 'wave_additive', 'wave_brighten',
    'darken_center', 'gamma', 'wrap', 'invert', 'brighten', 'darken', 'solarize',
    /* MilkDrop equation names blur1_min/blur1_max correspond to pool/file keys b1n/b1x. Only one corpus preset references the equation names, so no additional alias mapping is installed; reset still uses pool keys. */
    'b1n', 'b1x', 'b2n', 'b2x', 'b3n', 'b3x', 'b1ed',
  ];

  /* MILKDROP'S DEFAULTS for built-in names that the file does NOT write
     (state.cpp CState::Default and Import; #580). The natural beginning of the pool
     0 and reset per frame o It was writing 0 back every frame: fDecay does not write
     a preset leaves no trace (0.98 in MilkDrop), no fGammaAdj
     it comes out at half brightness (2.0 on MilkDrop). If the engine is not written "
     0.98" control wasn't working either: reset name to pool every frame
     The name always appeared "var" because it was written.

     `mv_a` also ends in 0 in MilkDrop: 0 otherwise `bMotionVectorsOn`
     is translated (state.cpp:1402), but then `mv_a` is read.

     0 if `wave_r/g/b/x/y` is not written, NOT 1 and 0.5 of CState::Default:
     Import reads them with the current value of `rot` by default
     (`GetFastFloat("wave_r", m_fRot.eval(-1), f)`, state.cpp:1389-1393;
     BeatDrop's D3D9 version 1368-1372 is the same) and since `rot` is not read yet
     That value is Default's 0. So a file that does not write these keys
     The wave is black on MilkDrop and is in the corner. No files in the corpus
     It does not skip, our incumbents and manufacturer also write (#580).

     When harmony is on, this table is valid, when it is off, the old base is valid. */
  const MD2_PF_DEFAULTS = {
    zoom: 1, zoomexp: 1, rot: 0, warp: 1, cx: 0.5, cy: 0.5, dx: 0, dy: 0, sx: 1, sy: 1,
    decay: 0.98, wave_a: 0.8, wave_r: 0, wave_g: 0, wave_b: 0, wave_x: 0, wave_y: 0,
    wave_mystery: 0, wave_mode: 0,
    ob_size: 0.01, ob_r: 0, ob_g: 0, ob_b: 0, ob_a: 0,
    ib_size: 0.01, ib_r: 0.25, ib_g: 0.25, ib_b: 0.25, ib_a: 0,
    mv_x: 12, mv_y: 9, mv_dx: 0, mv_dy: 0, mv_l: 0.9, mv_r: 1, mv_g: 1, mv_b: 1, mv_a: 0,
    echo_zoom: 2, echo_alpha: 0, echo_orient: 0,
    wave_usedots: 0, wave_thick: 0, wave_additive: 0, wave_brighten: 1,
    darken_center: 0, gamma: 2, wrap: 1, invert: 0, brighten: 0, darken: 0, solarize: 0,
    b1n: 0, b1x: 1, b2n: 0, b2x: 1, b3n: 0, b3x: 1, b1ed: 0.25,
  };

  const NUM_Q = 32;

  /* t1..t8 — OWN INTERMEDIATE VARIABLES OF WAVE AND SHAPE BLOCKS.

     The error we fixed for q1..q32 (see PF_RESET) is one layer below.
     wife MilkDrop blocks the wave/shape `per_frame` in each frame.
     JUST BEFORE running set t1..t8 back to the value left by `per_init`
     writes:

         for (int vi = 0; vi < NUM_T_VAR; vi++)
             *var_pf_t[vi] = m_wave[i].t_values_after_init_code[vi];

     (milkdropfs.cpp:2331 for wave, 2288 for shape.)

     We continued to carry it. The difference is only self-accumulating
     appears in spellings — like `t3 = t3 + 0.01` — and there is a big: value
     It grows unlimitedly, overlapping the previous one with each frame, in MilkDrop
     Each frame starts from the same place. 1,805 preset (17.4%) waves in the corpus
     block, 1,139 (11.0%) write t in the figure block; 149 (1.4%)
     It says cumulatively.

     FIGURES reset PER SAMPLE, not per frame: MilkDrop
     calls the loader separately for each instance with the `instance` parameter
     (milkdropfs.cpp:2150). So one sample intermediates the previous one.
     It doesn't take over.

     The per_point side also does not and should not be reset: MilkDrop
     It seeds `var_pp_t` from `var_pf_t` ONCE per frame (2421), i.e.
     t accumulates along the points. In our case, they are already the same pool, so
     This behavior is inherently correct — it only reduces inter-frame leakage.
     It was necessary to close. */
  const NUM_T = 8;
  const T_NAMES = ['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8'];
  const captureT = (pool) => {
    const out = new Array(NUM_T);
    for (let i = 0; i < NUM_T; i++) out[i] = pool.get(T_NAMES[i]) || 0;
    return out;
  };
  const restoreT = (pool, base) => {
    if (!base) return;
    for (let i = 0; i < NUM_T; i++) pool.set(T_NAMES[i], base[i]);
  };

  /* Inputs moved per frame to SUBBLOCKS (custom wave and shape).

     In MilkDrop 2 each wave and shape has its OWN virtual machine and
     only recorded names (state.cpp:405-500): time, frame, fps,
     progression, three bands and three averages — plus the block's own variables
     q1..q32. `vol`, `vol_att`, `meshx/meshy`, `aspectx/aspecty` and
     `pixelsx/pixelsy` IS NOT REGISTERED there: if a wave reads these it will
     sees the value on the machine — 0 if not, 0 between frames if so
     your own value.

     The engine was copying these from the keyframe pool every frame. text
     47 presets that read the scan in a wave or shape without assigning `vol`
     It counts, but it does not know the order of reading and assignment. This is the entire corpus
     By running the switch on and off with the equation machine, waves and shapes are produced.
     19 presets whose output REALLY varies when compared frame by frame
     (0.18%) and the reason is the same in all of them: the square equations
     variable (`vol = (bass+mid+treb)*0.55`), shape it
     reading from assignment (`rad = sin(bass+vol)`). The shape is your own in MilkDrop
     sees the 0 on his machine, and we see the value of the square equations.
     he was seeing. Aliases have no visible effect on subblocks in the corpus.
     Old behavior with compliance off: SHARED_LEGACY is also carried over. */
  const SHARED_VARS = [
    'time', 'frame', 'fps', 'progress',
    'bass', 'mid', 'treb', 'bass_att', 'mid_att', 'treb_att',
    /* The mouse is our add-on — there is no mouse in MilkDrop 2, so it will comply
       There is no behavior. It is moved to the lower blocks so that a drawing with the mouse
       wave can be written. */
    'mouse_x', 'mouse_y', 'mouse_down',
  ];
  const SHARED_LEGACY = ['vol', 'vol_att', 'meshx', 'meshy', 'aspectx', 'aspecty', 'pixelsx', 'pixelsy'];

  /* Frame inputs to per_pixel's OWN VM (#580).

     MilkDrop runs per_pixel on a separate machine (state.cpp:214
     `m_pv_eel`). That machine does not see the variables of the square equations;
     It only takes:
       • this list — once per frame, per_frame BEFORE RUN
         (milkdropfs.cpp:619-634, execution 638-641): per_frame `bass`
         Even if it changes, per_pixel sees the value of the file/audio;
       • q1..q32 — after per_frame END (649-650);
       • zoom..sy — values dropped by per_frame at each node
         (1651-1660), x, y, rad, ang are also the knot itself.
     Its own variables and megabuf remain throughout the frames. The mouse is ours
     Our plugin: It goes here as well as it goes to the subblocks. */
  const PV_IN = ['time', 'fps', 'frame', 'progress', 'bass', 'mid', 'treb', 'bass_att', 'mid_att',
    'treb_att', 'meshx', 'meshy', 'pixelsx', 'pixelsy', 'aspectx', 'aspecty',
    'mouse_x', 'mouse_y', 'mouse_down'];

  /* Those going to the wave per_point's OWN virtual machine (#580; state.cpp:220
     `m_pp_eel`, variables 424-454). Per_frame variables of the wave
     does not see; this list is the per_frame code of the wave BEFORE RUNNING, q1..q32 and
     Copying AFTER t1..t8 (milkdropfs.cpp:2405-2421). per point
     sample, value1, value2, x, y and color are also set (wavePoint). */
  const PP_IN = ['time', 'fps', 'frame', 'progress', 'bass', 'mid', 'treb', 'bass_att', 'mid_att',
    'treb_att', 'mouse_x', 'mouse_y', 'mouse_down'];

  // The network node's inputs and action variables are in the order `pixel` writes
  const PIX_NAMES = ['x', 'y', 'rad', 'ang', 'zoom', 'zoomexp', 'rot', 'warp', 'cx', 'cy', 'dx', 'dy', 'sx', 'sy'];

  class Preset {
    constructor(text, opts) {
      const o = opts || {};
      /* "MilkDrop compatibility" key. The visualizer adjusts its own setting for each frame.
         writes here; which frame variables the subblocks see
         selects (see SHARED_LEGACY). The rule by which the file was READ
         o selects (#580, `readMilk`) — reading is done once at installation and
         remains in `readAcc`; visualizer if the switch is subsequently turned
         If the two readings diverge, it re-establishes the preset.

         All compiled code (main blocks, waves, shapes) uses `_mode`
         shares; When the key is typed, it is also translated (`accurate`
         accessor), i.e. MilkDrop tests of expressions in the same frame
         It's changing. */
      this._mode = { md2: true };
      this.accurate = o.accurate !== false;
      this.readAcc = this.accurate;
      /* FORMAT (#567): 'md2' | 'md3' | 'auto'. A separate from `accurate`
         axis: 16 wave and shape slots and q1–q64 in MilkDrop 3 rules.
         From the preset text in automatic (`md3Auto`). Once in installation; setting
         When it changes, the visualizer rebuilds the preset. */
      this.format = o.format === 'md2' || o.format === 'md3' ? o.format : 'auto';
      this.md3 = isMd3(this.format, text);
      this.slots = this.md3 ? 16 : 4;
      this._nq = this.md3 ? 64 : NUM_Q;
      this.file = readMilk(text, this.accurate, this.slots);
      this.pool = new Pool();
      this.errors = [];
      // `psetname` is not a key that MilkDrop reads; from text for name
      const pname = /^[ \t]*psetname[ \t]*=(.*)$/im.exec(String(text == null ? '' : text));
      this.name = o.name || (pname ? pname[1].trim() : '') || '';

      /* MilkDrop defaults. The file may not specify these and the repository
         natural start 0; 0 after clipping would mean BLACK. on MilkDrop
         unspecified wave color is white. */
      this.pool.set('wave_r', 1);
      this.pool.set('wave_g', 1);
      this.pool.set('wave_b', 1);
      this.pool.set('wave_a', 1);
      /* LOCATION OF THE WAVE ON THE SCREEN. The natural start of the pool is 0 and 0 in MilkDrop
         left/bottom edge means: the wave would slide off the screen. of MilkDrop
         The default is medium. */
      this.pool.set('wave_x', 0.5);
      this.pool.set('wave_y', 0.5);
      this.pool.set('wave_brighten', 1);
      this.pool.set('wave_scale', 1);
      /* Motion vectors. 1 if length multiplier is not specified: MilkDrop
         This is the default and if it remained 0, the vectors would be drawn with zero length.
         it was not visible at all. Color white, alpha 0 — that is, unless the preset explicitly requests it
         they are not visible, like with MilkDrop. */
      this.pool.set('mv_l', 1);
      this.pool.set('mv_r', 1);
      this.pool.set('mv_g', 1);
      this.pool.set('mv_b', 1);
      this.pool.set('mv_a', 0);
      this.pool.set('mv_x', 16);
      this.pool.set('mv_y', 12);
      /* Blur scales. MilkDrop's default is 0 and 1; natural pool
         start is 0 for both and `b1x = 0` means "fuzzy copy"
         multiply by zero", i.e. every line in the preset's shader that reads GetBlur
         falls to black. The preset that does not write should see the default. */
      for (const b of ['b1', 'b2', 'b3']) {
        this.pool.set(b + 'n', 0);
        this.pool.set(b + 'x', 1);
      }
      /* EDGE BLACKING. MilkDrop's default is 0.25 and the corpus has 1,544
         preset (14.9%) does not write this key at all — the pool's natural
         If the beginning was 0, there would be no dimming in those presets, whereas
         its authors were seeing the default. */
      this.pool.set('b1ed', 0.25);
      // MilkDrop's default wrapping is ON
      this.pool.set('wrap', 1);
      // The fixed parameters of the preset enter the pool as initial values.
      for (const k in this.file.params) {
        const v = this.file.params[k];
        if (typeof v === 'number') this.pool.set(k, v);
      }

      /* File names and EQUATION names are different: `nWaveMode` in preset header
         but in per_frame the same thing is read as `wave_mode` and
         is being written. If we do not set up mapping, the waveform in the file will lose its thickness and
         cumulative drawing setting never reaches the engine — they all remain zero,
         So each preset draws the same thin single line. */
      for (const [from, to] of PARAM_ALIAS) {
        const v = this.file.params[from];
        if (typeof v === 'number') this.pool.set(to, v);
      }

      /* bMotionVectorsOn A compatibility key for OLD presets, a separate
         not runtime flag: MilkDrop sets it to `mv_a` at load time
         (0 if 0, 1 otherwise) and if there is also `mv_a` in the file, it
         crushes. The engine puts it on a separate name called `mv_on` and no one
         He wasn't reading.

         It has 86 presets in the corpus and NONE of them have `mv_a` — so those 86
         This is the only source for. 82 are off (with our default of 0 anyway
         was correct), 4 of them were ON and in them the motion vectors were not drawn at all.

         The order is important: if the file has its own `mv_a`, it is not touched. */
      if (typeof this.file.params.bmotionvectorson === 'number'
        && typeof this.file.params.mv_a !== 'number') {
        this.pool.set('mv_a', this.file.params.bmotionvectorson === 0 ? 0 : 1);
      }

      /* The loop budget is based on HOW MANY TIMES the block is run: init once,
         per_frame 60 times per second, per_pixel on 1271 nodes of the network, i.e.
         ~76 thousand times per second. A single fixed budget would either overwhelm init or
         It would freeze the app on per_pixel. init and square with harmony on
         blocks wider than MilkDrop's call limit (loopBudgetMd2):
         ~1.07 million rounds in five preset init in corpus, one figure in frame
         It requires ~103k rounds. Budget per node and point are the same — MilkDrop's
         call limit there would freeze the app. */
      const eel = this._eel();
      this.cInit = compile(this.file.init, this.pool, Object.assign({ seed: o.seed, loopBudget: 1048576, loopBudgetMd2: 4194304 }, eel));
      this.cFrame = compile(this.file.perFrame, this.pool, Object.assign({ seed: o.seed, loopBudget: 65536, loopBudgetMd2: 1048576 }, eel));
      this.cPixel = compile(this.file.perPixel, this.pool, Object.assign({ seed: o.seed, loopBudget: 1024 }, eel));
      /* When compliance is on, per_pixel is in its own pool (PV_IN). Same code twice
         compiling: closings compiling the indices and megabuf of the repository
         It connects instantly and the switch can be turned while running. Errors
         from the same text, counting once. */
      this.pvPool = new Pool();
      this.cPixelMd2 = compile(this.file.perPixel, this.pvPool, Object.assign({ seed: o.seed, loopBudget: 1024 }, eel));
      for (const c of [this.cInit, this.cFrame, this.cPixel]) {
        if (c.error) this.errors.push(c.error);
      }
      this.initialised = false;

      /* Reset base: after the pool is populated from file and defaults
         THEN, init is retrieved before running. In MilkDrop, init also has these names.
         What he writes is already overwritten in the first frame. */
      this._pfBase = {};
      for (const k of PF_RESET) this._pfBase[k] = this.pool.get(k);
      /* When compliance is on, base: the value written by the file, the name it does not write
         MilkDrop's default. The file can be named either by its own name or
         It says (PARAM_ALIAS) with the header name; `mv_a` into `bMotionVectorsOn`
         It also gives. */
      const fromFile = new Set();
      for (const k of PF_RESET) if (typeof this.file.params[k] === 'number') fromFile.add(k);
      for (const [from, to] of PARAM_ALIAS) if (typeof this.file.params[from] === 'number') fromFile.add(to);
      if (typeof this.file.params.bmotionvectorson === 'number') fromFile.add('mv_a');
      this._pfBaseMd2 = {};
      for (const k of PF_RESET) {
        this._pfBaseMd2[k] = fromFile.has(k) || !(k in MD2_PF_DEFAULTS) ? this._pfBase[k] : MD2_PF_DEFAULTS[k];
      }
      this._qInit = null;

      /* Custom waves and shapes. Figures in the reference preset package
         48%, 32% of the waves are used: the engine does not draw them,
         It was the single biggest reason why those presets looked completely different on the screen.
         The parser was already extracting the blocks, there was no one compiling it. */
      this.waves = this._collect('wavecode', this.file.waves).map((w) => this._buildWave(w, o));
      this.shapes = this._collect('shapecode', this.file.shapes).map((s) => this._buildShape(s, o));
    }

    get accurate() { return this._acc; }
    set accurate(v) {
      this._acc = v !== false;
      this._mode.md2 = this._acc;
    }

    /* Compilation options: shared `mode` and internal names. Decision of internal names
       Included with READ (`readAcc`) — both once during installation;
       When the switch is turned, it re-establishes the visualizer preset. */
    _eel() { return { mode: this._mode, md2Funcs: this.readAcc !== false }; }

    /* It sums the block numbers together from EQUATIONS and PARAMETERS.

       Just looking at blocks of equations is not enough: a shape is completely
       It can be defined with `shapecode_0_*` parameters and is a single equation.
       It may not move the line. MilkDrop draws it again — a fixed polygon
       as. Deriving from the equation dropped these figures altogether. */
    _collect(prefix, blocks) {
      const byIdx = new Map();
      for (const b of (blocks || [])) byIdx.set(b.index || 0, b);
      const re = new RegExp('^' + prefix + '_(\\d+)_');
      for (const k in this.file.params) {
        const m = re.exec(k);
        if (!m) continue;
        const i = +m[1];
        if (!byIdx.has(i)) byIdx.set(i, { index: i });
      }
      /* No more than number of slots (#567): MilkDrop 2 out of 4, MilkDrop 3
         16. Old reader (fit off) all numbers in rules
         was collecting, and in the 7 corpus presets that opened slot 4, MilkDrop
         A shape or wave that he had never drawn before was being drawn. */
      return Array.from(byIdx.keys()).filter((i) => i >= 0 && i < this.slots)
        .sort((a, b) => a - b).map((i) => byIdx.get(i));
    }

    /* To read block parameters: names like `wavecode_2_r` preset
       It stands in the plain parameter dictionary. */
    _sub(prefix, idx, name, dflt) {
      const v = this.file.params[prefix + '_' + idx + '_' + name];
      return typeof v === 'number' ? v : dflt;
    }

    _buildWave(w, o) {
      const i = w.index || 0;
      const g = (n, d) => this._sub('wavecode', i, n, d);
      const pool = new Pool();
      const wave = {
        index: i,
        enabled: g('enabled', 0) !== 0,
        // MilkDrop is limited to 512 samples; There's nothing more in the file, what's the point?
        samples: Math.max(2, Math.min(512, Math.round(g('samples', 512)))),
        sep: Math.max(0, Math.round(g('sep', 0))),
        spectrum: g('bspectrum', 0) !== 0,
        useDots: g('busedots', 0) !== 0,
        thick: g('bdrawthick', 0) !== 0,
        additive: g('badditive', 0) !== 0,
        scaling: g('scaling', 1),
        smoothing: g('smoothing', 0.5),
        r: g('r', 1), g: g('g', 1), b: g('b', 1), a: g('a', 1),
        pool,
        initialised: false,
      };
      /* per_point runs samples×60 times per second; budget per_pixel
         With the same logic, it is given per block. */
      const eel = this._eel();
      wave.cInit = compile(w.init || '', pool, Object.assign({ seed: o.seed, loopBudget: 65536, loopBudgetMd2: 4194304 }, eel));
      wave.cFrame = compile(w.per_frame || '', pool, Object.assign({ seed: o.seed, loopBudget: 65536, loopBudgetMd2: 1048576 }, eel));
      wave.cPoint = compile(w.per_point || '', pool, Object.assign({ seed: o.seed, loopBudget: 1024 }, eel));
      /* When compliance is on, per_point is in its own pool, with its own megabuf (PP_IN);
         Like per_pixel it compiles twice. */
      wave.ppPool = new Pool();
      wave.cPointMd2 = compile(w.per_point || '', wave.ppPool, Object.assign({ seed: o.seed, loopBudget: 1024 }, eel));
      for (const c of [wave.cInit, wave.cFrame, wave.cPoint]) {
        if (c.error) this.errors.push('wave ' + i + ': ' + c.error);
      }
      return wave;
    }

    _buildShape(s, o) {
      const i = s.index || 0;
      const g = (n, d) => this._sub('shapecode', i, n, d);
      const pool = new Pool();
      const shape = {
        index: i,
        enabled: g('enabled', 0) !== 0,
        // MilkDrop keeps the number of edges between 3..100
        sides: Math.max(3, Math.min(100, Math.round(g('sides', 4)))),
        additive: g('additive', 0) !== 0,
        thickOutline: g('thickoutline', 0) !== 0,
        textured: g('textured', 0) !== 0,
        instances: Math.max(1, Math.min(1024, Math.round(g('num_inst', 1)))),
        base: {
          x: g('x', 0.5), y: g('y', 0.5), rad: g('rad', 0.1), ang: g('ang', 0),
          tex_ang: g('tex_ang', 0), tex_zoom: g('tex_zoom', 1),
          r: g('r', 1), g: g('g', 1), b: g('b', 1), a: g('a', 1),
          r2: g('r2', 0), g2: g('g2', 0), b2: g('b2', 0), a2: g('a2', 0),
          border_r: g('border_r', 1), border_g: g('border_g', 1),
          border_b: g('border_b', 1), border_a: g('border_a', 0.1),
          /* `thick` THICKNESS OF THE BORDER and INPUT-OUTPUT in MilkDrop:
             state.cpp:496 saves it as `var_pf_thick ... // i/o`,
             In other words, the per_frame code of the shape can also be written (15 presets in the corpus).
             writes). `thickOutline` in the file is just the INITIAL value.

             This is why it stays in `base`: shapeFrame pools the base
             writes and reads back after per_frame, i.e. input-output
             behavior comes for free from here. leaving it in the title 15
             He would draw the preset incorrectly. */
          thick: g('thickoutline', 0) !== 0 ? 1 : 0,
          /* INPUT-OUTPUT in `sides`, `textured` and `additive` (state.cpp:
             491, 492, 495). The value in the file is just the beginning; your shape
             The per_frame code specifies the number of edges, whether they are textured, and
             It can change the additive drawing frame by frame. 53 in corpus
             preset `additive`, 8 preset `textured`, 4 preset `sides`
             writes. They stand as raw numbers: interlocking and integer
             flip AFTER per_frame in MilkDrop. */
          sides: g('sides', 4),
          textured: g('textured', 0),
          additive: g('additive', 0),
        },
        pool,
        initialised: false,
      };
      /* MilkDrop's shape colors, if no file written (state.cpp:619-626):
         inner color is RED (1,0,0), outer color is GREEN and transparent (0,1,0,0).
         Our old base was white and black. The only difference is that the file skips
         in colors — none of the 15,982 open shapes in the corpus are missed. harmony
         when on this base is valid (shapeFrame; #580). */
      shape.baseMd2 = Object.assign({}, shape.base, { g: g('g', 0), b: g('b', 0), g2: g('g2', 1) });
      const eel = this._eel();
      shape.cInit = compile(s.init || '', pool, Object.assign({ seed: o.seed, loopBudget: 65536, loopBudgetMd2: 4194304 }, eel));
      shape.cFrame = compile(s.per_frame || '', pool, Object.assign({ seed: o.seed, loopBudget: 65536, loopBudgetMd2: 1048576 }, eel));
      for (const c of [shape.cInit, shape.cFrame]) {
        if (c.error) this.errors.push('shape ' + i + ': ' + c.error);
      }
      return shape;
    }

    /* It moves frame-wide entries in the main pool to the pool of the subblock.

       WHY SEPARATE POOL: In MilkDrop, each wave and shape has its own t1..t8
       there is; Using a single pool allows two waves to mediate each other.
       It would cause crushing. WHY COPY: presets
       It continues with its variables and audio inputs, so these should be shared. */
    _shareInto(pool) {
      const P = this.pool;
      /* Time and sound: MilkDrop converts waves and shapes from their source
         gives (milkdropfs.cpp LoadCustomWavePerFrameEvallibVars,
         LoadCustomShapePerFrameEvallibVars) modified by main per_frame
         not from value. Values BEFORE per_frame with fit on
         reading — snapshot taken by per_pixel (PV_IN all
         contains). 3 presets in the corpus, write one of them in per_frame
         It reads in a wave or way. */
      const S = this.accurate !== false ? this.pvPool : P;
      for (const k of SHARED_VARS) pool.set(k, S.get(k));
      if (this.accurate === false) for (const k of SHARED_LEGACY) pool.set(k, P.get(k));
      // q left by per_frame when fit is on; Current state of the pool when closed
      const q = this.accurate !== false ? this._qFrame : null;
      for (let i = 1; i <= this._nq; i++) pool.set('q' + i, q ? q[i - 1] : P.get('q' + i));
    }

    // Runs the square equations of a custom wave. false: will not be drawn.
    waveFrame(w) {
      if (!w || !w.enabled) return false;
      const P = w.pool;
      this._shareInto(P);
      P.set('r', w.r); P.set('g', w.g); P.set('b', w.b); P.set('a', w.a);
      /* In `samples`, it returns to the value in the file at each frame.
         (milkdropfs.cpp:2338). A writable input: preset in per_frame
         It can play the number of dots with sound, but the beginning is always a file. */
      P.set('samples', w.samples);
      if (!w.initialised) {
        w.cInit.run(P.values);
        w.initialised = true;
        w._tInit = captureT(P);
      }
      restoreT(P, w._tInit);
      const V = w.ppPool;
      for (const k of PP_IN) V.set(k, P.get(k));
      w.cFrame.run(P.values);
      for (let i = 1; i <= this._nq; i++) V.set('q' + i, P.get('q' + i));
      for (let i = 1; i <= 8; i++) V.set('t' + i, P.get('t' + i));
      /* POINT COUNT is read AFTER per_frame. MilkDrop:
             nSamples = (int)*var_pf_samples;
             nSamples = std::min(512, nSamples);
         (milkdropfs.cpp:2424). Reading beforehand the value written by the preset
         he would ignore it; 196 presets (1.9%) in the corpus say this.

         The lower bound is NOT trimmed, it is eliminated at the drawing stage — at MilkDrop
         like this: `nSamples >= 2`, `>= 1` in dot mode. Here to 2
         rolling would draw a preset that says "don't draw any". */
      const n = Math.floor(P.get('samples'));
      w.frameSamples = isFinite(n) ? Math.min(512, Math.max(0, n)) : 0;
      /* The color of the points starts from these values at EVERY POINT
         (milkdropfs.cpp:2475-2478). After running square equations
         received: This is the color of the wave in that frame. */
      w._ppColor = { r: P.get('r'), g: P.get('g'), b: P.get('b'), a: P.get('a') };
      return true;
    }

    /* A single point of the wave. sample 0..1; value1/value2 left and right channel.
       `out` IS REUSED on each call: per frame for 512 points
       Separating 512 objects was unacceptable. */
    wavePoint(w, sample, v1, v2, out) {
      const md2 = this._mode.md2;
      const P = md2 ? w.ppPool : w.pool;
      P.set('sample', sample);
      P.set('value1', v1);
      P.set('value2', v2);
      /* EVERY POINT starts from its own seed (milkdropfs.cpp:2470-2478):
         x and y are from the wave's own sample (`0.5 + value`), and color is from the wave's own sample (`0.5 + value`).
         from its color in that frame. Engine x to the order of the example, y to 0.5
         It was drying and the color was not seeding at all:
           • A block that does not write x or y (blocks 63 and 98 in the corpus, blocks 58 and 84
             preset) a straight line or ramp instead of a waveform
             he was seeing;
           • a block that derives the color from its value (such as `a = a * 0.9`;
             4,371 blocks, 1,811 presets, 17.5%) ACCUMULATED along points
             — In MilkDrop, each dot starts from the same color.
         When harmony is off, old seeds remain. */
      const acc = this.accurate !== false;
      P.set('x', acc ? 0.5 + v1 : sample);
      P.set('y', acc ? 0.5 + v2 : 0.5);
      if (acc && w._ppColor) {
        P.set('r', w._ppColor.r); P.set('g', w._ppColor.g);
        P.set('b', w._ppColor.b); P.set('a', w._ppColor.a);
      }
      (md2 ? w.cPointMd2 : w.cPoint).run(P.values);
      const o = out || {};
      o.x = P.get('x'); o.y = P.get('y');
      o.r = P.get('r'); o.g = P.get('g'); o.b = P.get('b'); o.a = P.get('a');
      return o;
    }

    /* Square equations of a single example of a shape. MilkDrop num_inst times
       he runs and the 'instance' changes with each run; shapes in this way
       It can build a ring or grid with a single block. */
    shapeFrame(s, instance, out) {
      if (!s || !s.enabled) return null;
      const P = s.pool;
      this._shareInto(P);
      const b = this.accurate !== false && s.baseMd2 ? s.baseMd2 : s.base;
      for (const k in b) P.set(k, b[k]);
      P.set('instance', instance);
      P.set('num_inst', s.instances);
      if (!s.initialised) {
        s.cInit.run(P.values);
        s.initialised = true;
        s._tInit = captureT(P);
      }
      restoreT(P, s._tInit);
      /* The square equation of the shape runs per sample (up to 1024). harmony
         budget per run when on is at MilkDrop's call limit; a single
         The total amount a shape can spend in a frame is also limited.
         (SHAPE_FRAME_LOOPS), otherwise a preset returned on each instance
         It would freeze the application. The biggest need in the corpus is ~103 thousand tours. */
      if (this._mode.md2) {
        if (instance === 0 || s._loopLeft === undefined) s._loopLeft = SHAPE_FRAME_LOOPS;
        s._loopLeft -= s.cFrame.run(P.values, Math.max(0, s._loopLeft));
      } else {
        s.cFrame.run(P.values);
      }
      const o = out || {};
      for (const k in b) o[k] = P.get(k);
      return o;
    }

    /* Shortcut to variables in the pool. Regs are not in the pool when harmony is on,
       in the common REGS sequence. */
    get(name) {
      if (this._mode.md2 && name.charCodeAt(0) === 114 && REG_RE.test(name)) return REGS[+name.slice(3)];
      return this.pool.get(name);
    }
    set(name, v) {
      if (this._mode.md2 && name.charCodeAt(0) === 114 && REG_RE.test(name)) REGS[+name.slice(3)] = Number(v) || 0;
      else this.pool.set(name, v);
    }

    /* Per frame: write input variables, init (once) and per_frame
       run inputs: { time, fps, frame, bass, mid, treb, bass_att, ... } */
    frame(inputs) {
      const P = this.pool;
      if (inputs) for (const k in inputs) P.set(k, inputs[k]);
      /* per_pixel's inputs BEFORE per_frame (PV_IN). keyframe
         Since it can be turned in the middle, it is filled regardless of the tense. */
      const V = this.pvPool;
      for (const k of PV_IN) V.set(k, P.get(k));
      const base = this.accurate ? this._pfBaseMd2 : this._pfBase;
      if (!this.initialised) {
        /* MilkDrop also loads builtin names before running init
           (state.cpp RecompileExpressions: LoadPerFrameEvallibVars, then
           init): init should see MilkDrop's defaults. */
        if (this.accurate) for (const k of PF_RESET) P.set(k, base[k]);
        this.cInit.run(P.values);
        this.initialised = true;
        /* "post-init" value of q's: the point where each frame starts.
           Run the MilkDrop init code once while the preset is loading
           It stores q1..q32 right here. */
        this._qInit = new Array(this._nq);
        for (let i = 0; i < this._nq; i++) this._qInit[i] = P.get('q' + (i + 1)) || 0;
      }
      /* Built-in frame variables return to the value in the file at each frame —
         Including the first frame, because MilkDrop also reloads after init.
         Detailed rationale next to PF_RESET. */
      for (const k of PF_RESET) P.set(k, base[k]);
      if (this._qInit) for (let i = 0; i < this._nq; i++) P.set('q' + (i + 1), this._qInit[i]);
      this.cFrame.run(P.values);
      /* SQUARE value of q's before running per_pixel. MilkDrop per_frame
         copies q1..q32 to a separate set of sockets when finished
         (milkdropfs.cpp:649-650) and the per_vertex code writes that copy;
         waves and shapes read what per_frame left off
         (plugin.cpp:2317 and its counterpart). We have only one pool: network
         155 presets (1.5%) with q written in their nodes are drawn in the same square.
         He was transferring the value left by the knots into waves and shapes. */
      if (!this._qFrame) this._qFrame = new Array(this._nq);
      for (let i = 0; i < this._nq; i++) this._qFrame[i] = P.get('q' + (i + 1));
      for (let i = 0; i < this._nq; i++) V.set('q' + (i + 1), this._qFrame[i]);
      return P;
    }

    /* Per mesh node: write x, y, rad, ang, run per_pixel and move
       variables are read. Return object IS REUSED EVERY CALL —
       Allocating 1728 objects per frame for 1728 nodes was unacceptable. */
    pixel(x, y, rad, ang, out) {
      /* per_pixel's own pool with fit on: square equations
         He does not see the variables, and what he writes is based on square equations and equations.
         does not leak into the drawing (PV_IN). */
      const md2 = this._mode.md2;
      const P = md2 ? this.pvPool : this.pool;
      /* Names not searched per node (#621, overall speed): per frame in 64x48 mesh
         ~3,200 nodes meant 24 name searches each. indexes pool
         It is taken once and does not change; When a new name is added to the array
         Since it can change, it is read from the pool with every call. Written values
         Same as `Pool.set`: 0 if non-number or NaN. */
      const I = md2 ? (this._pixMd2 || (this._pixMd2 = PIX_NAMES.map((n) => P.id(n))))
        : (this._pixOld || (this._pixOld = PIX_NAMES.map((n) => P.id(n))));
      const V = P.values;
      const B = this._base;
      V[I[0]] = +x || 0;
      V[I[1]] = +y || 0;
      V[I[2]] = +rad || 0;
      V[I[3]] = +ang || 0;
      // Defaults are reestablished on each node; presets rely on these
      // `zoom_base` is an old loophole of the engine; Not available on MilkDrop, no one using it in the corpus
      V[I[4]] = +(md2 ? B.zoom : (P.get('zoom_base') || B.zoom)) || 0;
      V[I[5]] = +B.zoomexp || 0;
      V[I[6]] = +B.rot || 0;
      V[I[7]] = +B.warp || 0;
      V[I[8]] = +B.cx || 0;
      V[I[9]] = +B.cy || 0;
      V[I[10]] = +B.dx || 0;
      V[I[11]] = +B.dy || 0;
      V[I[12]] = +B.sx || 0;
      V[I[13]] = +B.sy || 0;
      (md2 ? this.cPixelMd2 : this.cPixel).run(V);
      const o = out || {};
      o.zoom = V[I[4]];
      o.zoomexp = V[I[5]];
      o.rot = V[I[6]];
      o.warp = V[I[7]];
      o.cx = V[I[8]];
      o.cy = V[I[9]];
      o.dx = V[I[10]];
      o.dy = V[I[11]];
      o.sx = V[I[12]];
      o.sy = V[I[13]];
      return o;
    }

    // Frame-wide values of motion variables after per_frame
    captureBase() {
      const P = this.pool;
      /* Center 0 A VALID value: the center of rotation and tension is at the corner.
         `|| 0.5` moved it to the middle; cx or 84 preset titles in the corpus
         cy says 0 (#580). When compliance is on the default already comes from the base
         (MD2_PF_DEFAULTS), i.e. 0 written alone. 0 in zoom, sx and sy
         Dividing by zero on MilkDrop too — they still have protection. */
      const acc = this.accurate;
      this._base = {
        zoom: P.get('zoom') || 1,
        zoomexp: P.get('zoomexp') || 1,
        rot: P.get('rot'),
        warp: P.get('warp'),
        cx: acc ? P.get('cx') : (P.get('cx') || 0.5),
        cy: acc ? P.get('cy') : (P.get('cy') || 0.5),
        dx: P.get('dx'),
        dy: P.get('dy'),
        sx: P.get('sx') || 1,
        sy: P.get('sy') || 1,
      };
      return this._base;
    }
  }

  /* Reduces the color channel to the drawable range.

     A separate function, because MilkDrop sets the rule, not the plotter — and here
     error occurred twice: `v || 1` treats a valid ZERO as "unspecified"
     It was converting it to 1 (a yellow preset turned out white), while the upper limit was nothing.
     There was no (a value like 13 would saturate the white). Both of them are just on the screen
     It is visible when you look; so the rule remains in a testable place. */
  function clampColor(v) {
    if (typeof v !== 'number' || !isFinite(v)) return 1;
    return v < 0 ? 0 : v > 1 ? 1 : v;
  }

  /* MilkDrop's PEAK COLOR conversion — `COLOR_NORM` (milkdropfs.cpp:37):

         #define COLOR_NORM(x) (((int)(x * 255) & 0xFF) / 255.0f)

     IT DOES NOT CLAMP, IT WRAPS ACCORDING TO 256. A preset that produces the equation 1.5
     He draws .494 on MilkDrop, not 1.0; He draws 0.996 producing 2.0.
     Negatives also wrap: `(int)` trims towards zero and `&0xFF` wraps two
     gives the complement result, i.e. −0.5 → 0.506.

     The engine was clamping. The difference is only at values outside [0,1), but
     big there: an overflow color turns into ANOTHER COLOR in MilkDrop,
     For us it was going white. Measured — 3,818 of 10,347 presets (36.9%)
     produces a significantly different value without docking at least once,
     2,055 (19.9%) go above 1.4.

     `Math.trunc` instead of `(int)`: towards zero at `|0` in JavaScript
     trunc but wraps inputs exceeding 2^31, `Math.trunc`
     does not exceed — then `&0xFF` already narrows it down.

     WHERE TO APPLY: Anywhere MilkDrop says top color — figure
     fill and border, custom wave, default wave, motion
     vectors and `decay`. It does NOT apply to the color produced by the shaders; they
     It doesn't go through the 8-bit vertex color path. */
  function colorNorm(v) {
    if (typeof v !== 'number' || !isFinite(v)) return 1;
    return ((Math.trunc(v * 255) & 0xFF)) / 255;
  }

  /* OUTER and INNER BORDER geometry (#580; milkdropfs.cpp:3226-3284).
     Ribbon in clipping space (−1..1, UNCORRECTED for aspect): outer ring
     `1 − ob` to `1`, inner ring `1 − ob − ib` to `1 − ob`. Each edge is one
     trapezoid (inner corner, outer corner, outer corner, inner corner), the other three edges are 90°
     rotated; Two triangles with trapezoidal MilkDrop's fan. Thickness
     not limited: a minus thickness inverted strip (inside the outer strip
     overlapping), 1's top trapezoids overlapping each other in the middle. To the public only
     If RAW transparency exceeds 0.001, before color wrapping (colorNorm).
     Return: [{ ring: 0 outer | 1 inside, verts: 24 dots }]. */
  function borderRings(ob, ib, obA, ibA) {
    const out = [];
    const rings = [[0, obA, 1 - ob, 1], [1, ibA, 1 - ob - ib, 1 - ob]];
    for (const [ring, a, i0, o0] of rings) {
      if (!(a > 0.001) || !isFinite(i0) || !isFinite(o0)) continue;
      let q = [[i0, i0], [o0, o0], [o0, -o0], [i0, -i0]];
      const verts = [];
      for (let side = 0; side < 4; side++) {
        for (const j of [0, 1, 2, 0, 2, 3]) verts.push(q[j].slice());
        q = q.map(([x, y]) => [-y, x]);
      }
      out.push({ ring, verts });
    }
    return out;
  }

  // ==========================================================================
  // MilkDrop 2's stage selection and fixed path details (#580)
  // ==========================================================================
  /* Primary source: jecassis/foo_vis_milk2 5b44cea (Nullsoft's code),
     Also compared to D3D9 in BeatDrop 53d83ee for fixed path.
     Here are the RULES learned from the source; The code is ours.

     STAGE IS SELECTED FROM THE VERSION, NOT FROM THE TEXT (state.cpp:1328-1348,
     milkdropfs.cpp:921-924). MilkDrop can only display the shader of a stage
     If the stage's version is greater than zero it uses:
       MILKDROP_PRESET_VERSION none or less than 200 -> both 0
       exactly 200 -> PSVERSION (or 2) for both
       201 and above -> PSVERSION_WARP / PSVERSION_COMP (or 2)
     Even if the text of the stage with version 0 is present, it is not read, it draws a fixed path.
     MilkDrop ON LOADING for phase with version greater than zero but no text
     writes a shader and embeds the values in the file: o preset
     What the square equations write to gamma, reverb and flags is ignored.
     Reading integers with `sscanf("%d")`: down a fractional value
     is being clipped. */
  function md2Versions(params) {
    const p = params || {};
    const int = (v, d) => (typeof v === 'number' && isFinite(v) ? Math.trunc(v) : d);
    const pv = int(p.milkdrop_preset_version, 100);
    if (pv < 200) return { preset: pv, warp: 0, comp: 0 };
    if (pv === 200) {
      const v = int(p.psversion, 2);
      return { preset: pv, warp: v, comp: v };
    }
    return { preset: pv, warp: int(p.psversion_warp, 2), comp: int(p.psversion_comp, 2) };
  }

  /* Path per stage: 'shader' (preset's text), 'generated' (MilkDrop's
     embedded shader) or 'fixed' (shaderless)
     fixed path). `file` parseMilk output. */
  function stagePlan(file) {
    const f = file || {};
    const v = md2Versions(f.params);
    const pick = (ver, text) => (ver > 0 ? (String(text || '').trim() ? 'shader' : 'generated') : 'fixed');
    return { warp: pick(v.warp, f.warpShader), comp: pick(v.comp, f.compShader), versions: v };
  }

  /* Embedded values are from file, with MilkDrop's defaults
     (state.cpp CState::Default): decay 0.98, gamma 2.0, echo convergence
     2.0, echo transparency 0, direction 0, texture wrapping on. Float numbers 32 bit
     read (`%f` to a float); Math.around before rounding — 0.975
     In float it is 0.97500002 and "%.2f" says it is 0.98, double is 0.97. */
  const f32 = (v, d) => Math.fround(typeof v === 'number' && isFinite(v) ? v : d);
  const i32 = (v, d) => (typeof v === 'number' && isFinite(v) ? Math.trunc(v) : d);

  // Warp phase with version but no text (plugin.cpp GenWarpPShaderText)
  function genWarpText(params) {
    const p = params || {};
    const wrap = i32(p.btexwrap, 1) !== 0;
    return [
      'shader_body',
      '{',
      '    ret = tex2D(' + (wrap ? 'sampler_main' : 'sampler_fc_main') + ', uv).xyz;',
      '    ret *= ' + f32(p.fdecay, 0.98).toFixed(2) + ';',
      '}',
    ].join('\n');
  }

  /* Merge phase with version but no text (plugin.cpp
     GenCompPShaderText). Sequence: reverb or flat sample, gamma multiplier, tone,
     then four flags — as they appear in the shader: square root, square,
     4c(1-c), 1-c. Direction does not see `%4` here: 5 translates both axes. */
  function genCompText(params) {
    const p = params || {};
    const alpha = f32(p.fvideoechoalpha, 0);
    const zoom = f32(p.fvideoechozoom, 2);
    const orient = i32(p.nvideoechoorientation, 0);
    const gamma = f32(p.fgammaadj, 2).toFixed(2);
    const hue = f32(p.fshader, 0);
    const on = (k) => i32(p[k], 0) !== 0;
    const out = ['shader_body', '{'];
    if (alpha > 0.001) {
      const ox = orient % 2 !== 0 ? -1 : 1;
      const oy = orient >= 2 ? -1 : 1;
      out.push('    float2 uv_echo = (uv - 0.5)*' + Math.fround(1 / zoom).toFixed(3) + '*float2(' + ox + ',' + oy + ') + 0.5;');
      out.push('    ret = lerp(tex2D(sampler_main, uv).xyz, tex2D(sampler_main, uv_echo).xyz, ' + alpha.toFixed(2) + ');');
    } else {
      out.push('    ret = tex2D(sampler_main, uv).xyz;');
    }
    out.push('    ret *= ' + gamma + ';');
    if (hue >= 1) out.push('    ret *= hue_shader;');
    else if (hue > 0.001) out.push('    ret *= ' + Math.fround(1 - hue).toFixed(2) + ' + ' + hue.toFixed(2) + '*hue_shader;');
    if (on('bbrighten')) out.push('    ret = sqrt(ret);');
    if (on('bdarken')) out.push('    ret *= ret;');
    if (on('bsolarize')) out.push('    ret = ret*(1-ret)*4;');
    if (on('binvert')) out.push('    ret = 1 - ret;');
    out.push('}');
    return out.join('\n');
  }

  /* Reverb direction of fixed path (milkdropfs.cpp:3888, BeatDrop 4066):
     `(int)echo_orient % 4` — In C, it is truncated to zero and the remainder
     takes the sign of the divisor; If x-axis `%2` is non-zero, y-axis
     If the value is 2 or above, it is converted. So -1 converts x, like 1 in 5.
     Rotation: 1 = x, 2 = y, 3 = both. */
  function echoFlipBits(v) {
    const o = Math.trunc(Number(v) || 0) % 4;
    return (o % 2 !== 0 ? 1 : 0) | (o >= 2 ? 2 : 0);
  }

  /* CORNER WEIGHTS OF FIXED JOINT (#580; milkdropfs.cpp:3907-4003,
     BeatDrop's D3D9 version is 4090-4180 (same).

     MilkDrop covers the image with a textured rectangle on a fixed path SEVERAL TIMES.
     draws: the first one writes, the rest adds on. Corner color of each drawing
     (gamma of that drawing) × (margin of layer) × (tone color) and vertex color
     path, i.e. COLOR_NORM: trimmed to bytes, anything exceeding 1
     The value falling into minus is WELLING. Result on screen

       main texture × Σ color of main drawings + echo texture × Σ color of echo drawings

     and this function returns the two sums per vertex. When tone is in [0,1]
     total gamma × numerator × tone trimmed to bytes; If `fShader` is above 1
     the tone goes to minus and wrapping turns it to another color (in the corpus
     It says 16 presets `fShader=10` in the fixed path).

     - Echo on (transparency > 0.001): two layers, main `1 − a`, echo `a`
       with its share. Each is drawn once; if gamma is above 0.001
       `(int)(gamma − 0.0001)` once again, the gamma of the last iteration is the fractional part.
       So gamma below 1 is NOT applied with reverb AT ALL.
     - Reverb off: `(int)(gamma − 0.001) + 1` transition, gamma of last
       remaining If gamma is below −0.999, there is no transition, no quadrant is drawn
       (we have black).

     MilkDrop rounds the 8-bit buffer after each draw; here
     The total is rolled once. The account is float32, like in MilkDrop.
     `shade`: 12 numbers, row of corners on the screen bottom-left, bottom-right, top-left,
     top-right (MilkDrop's rectangle v3[0..3]; v0's texture coordinate tv = 1,
     bottom of image). If `out` is given, the arrays will be reused.
     is being used. */
  function fixedCompWeights(gamma, echoAlpha, shade, out) {
    const f = Math.fround;
    const g = f(Number(gamma) || 0);
    const a = f(Number(echoAlpha) || 0);
    const main = out && out.main ? out.main.fill(0) : new Float32Array(12);
    const echo = out && out.echo ? out.echo.fill(0) : new Float32Array(12);
    // COLOR_NORM float32'de: (int)(x * 255) & 0xFF
    const cn = (x) => (Math.trunc(f(x * 255)) & 0xFF) / 255;
    const draw = (dst, k) => { for (let i = 0; i < 12; i++) dst[i] += cn(f(k * shade[i])); };
    /* Full multiples are truncated at 256: every non-zero drawing is at least 1/255
       adds, so after 255 floors the channel is already saturated. */
    const MAX_DRAWS = 256;
    const echoOn = a > 0.001;
    if (echoOn) {
      for (let layer = 0; layer < 2; layer++) {
        const mix = layer === 1 ? a : f(1 - a);
        const dst = layer === 1 ? echo : main;
        draw(dst, mix);
        if (g > 0.001) {
          const n = Math.trunc(f(g - f(0.0001)));
          for (let r = Math.max(0, n - MAX_DRAWS); r < n; r++) {
            draw(dst, f((r === n - 1 ? f(g - n) : 1) * mix));
          }
        }
      }
    } else {
      const n = Math.trunc(f(g - f(0.001))) + 1;
      for (let p = Math.max(0, n - MAX_DRAWS); p < n; p++) draw(main, p === n - 1 ? f(g - p) : 1);
    }
    return { main, echo, echoOn };
  }

  /* MilkDrop 3 DOUBLE PRESET (.milk2, #567).

     The file contains two complete presets ([PRESET1_BEGIN]..[PRESET1_END] and 2) and
     how to blend the two at the beginning: pattern (blending_pattern: side,
     plasma...), where the mixture stops (blending_progress 0..1), direction and five
     random number. Afterwards, optional sprite sections. form is real
     Read from MilkDrop 3.x files; The source of MilkDrop 3 is not live,
     i.e. the MEANING of the mix (which random number goes to what)
     Our comment: This is MilkDrop 2's transition patterns (RandomizeBlendPattern)
     It is fixed with numbers and the transition is stopped at that point.

     Null if not double preset. */
  function parseMilk2(text) {
    const s = String(text || '');
    if (s.indexOf('[PRESET1_BEGIN]') < 0 || s.indexOf('[PRESET2_BEGIN]') < 0) return null;
    const section = (n) => {
      const a = s.indexOf('[PRESET' + n + '_BEGIN]');
      const b = s.indexOf('[PRESET' + n + '_END]', a);
      if (a < 0 || b < 0) return null;
      return s.slice(a + ('[PRESET' + n + '_BEGIN]').length, b).replace(/^\r?\n/, '');
    };
    const p1 = section(1);
    const p2 = section(2);
    if (!p1 || !p2) return null;
    const head = s.slice(0, s.indexOf('[PRESET1_BEGIN]'));
    const field = (k) => {
      const m = new RegExp('^\\s*' + k + '\\s*=\\s*(.*?)\\s*$', 'mi').exec(head);
      return m ? m[1] : null;
    };
    const num = (k, d) => {
      const v = parseFloat(field(k));
      return isFinite(v) ? v : d;
    };
    const nameOf = (t) => {
      const m = /^\s*NAME\s*=\s*(.*?)\s*$/mi.exec(t);
      return m ? m[1] : '';
    };
    const random = [];
    for (let i = 1; i <= 5; i++) random.push(Math.max(0, Math.min(1, num('random_' + i, 0.5))));
    return {
      pattern: String(field('blending_pattern') || 'plasma').toLowerCase(),
      progress: Math.max(0, Math.min(1, num('blending_progress', 0.5))),
      direction: num('blending_direction', 1) < 0 ? -1 : 1,
      random,
      presets: [p1, p2],
      names: [nameOf(p1), nameOf(p2)],
      // Sprite sections are linked to MilkDrop 3's own image folder; For now he is considered alone
      sprites: (s.match(/\[SPRITE\d+_BEGIN\]/g) || []).length,
    };
  }

  /* Two sources of the same length are also different. engine switch alone
     Looking at the length, the preset written by MCP remained on the screen.
     The engine prevents the same string reference from being rehashed in every frame.
     He keeps the result himself. */
  function sourceTag(src) {
    const s = src || '';
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    return (h >>> 0).toString(36) + ':' + s.length;
  }

  const api = { tokenize, parse, compile, Pool, FUNCS, parseMilk, Preset, parseMilk2, sourceTag,
    clampColor, colorNorm, borderRings, md2Versions, stagePlan, genWarpText, genCompText, md3Features, md3Auto, isMd3,
    echoFlipBits, fixedCompWeights, parseMilkMd2, readMilk, readVersions, readingsDiffer,
    resetGlobals,
    /* Callable function names (lowercase): ns-eel2 with compatability on
       table and name translation, legacy table and custom formats when closed.
       The editor can use the unknown name instead of the parser's internal word.
       says (shared/milkdrop-edit.js). */
    callNames: (md2) => (md2
      ? Object.keys(MD2_ARITY).concat(Object.keys(MD2_ALIAS))
      : Object.keys(FUNCS).concat(['if', 'loop', 'while', 'megabuf', 'gmegabuf', 'exec2', 'exec3', 'rand',
        'equal', 'bnot', 'band', 'bor'])),
    // For solo tests: two ways of cropping aids (see toZero)
    _chop: { toZero, toZeroBits, MUL_MD2, ADD_MD2 } };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.SVMilkdrop = api;
})();
