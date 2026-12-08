/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Type inference and collapse of HLSL expressions into GLSL.

   WHY THERE IS THIS FILE:
   The translator's text transformations compile 80% of the shaders. remaining
   Almost all 20% stay for ONE reason: HLSL two different
   When you add the width vector, it silently TRIMS to the narrow one, while GLSL
   gives an error. From actual code: `uv*.3 + .01*rand_frame` — float2 on the left,
   float4 on the right. HLSL reads it as float2; GLSL says "wrong operand types" and
   The shader is not compiled at all.

   It's not possible to resolve this with text: which side is wider?
   To know, you need to know the TYPE of the expression. So it's real here
   there is a parser.

   WHY DOES IT NOT REPRODUCE THE TEXT:
   It builds the parser tree, extracts the types, and adds them only WHERE NEEDED.
   adds a throttle — leaving the rest of the source untouched. GLSL from wood
   Reproducing would bring the responsibility of writing every node correctly, and anyway
   employee would put 80% at risk. The job here is just to add what's missing.

   WHY ONLY EXPRESSIONS:
   Statement level division already works in the assembler. HLSL's idiom grammar
   Parsing also doubles the work and doesn't fix any errors. */
(function () {
  // ------------------------------------------------------------- wording

  const PUNCT = [
    '<<=', '>>=', '&&', '||', '==', '!=', '<=', '>=', '<<', '>>',
    '+ =', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '+ +', '--',
    '(', ')', '[', ']', '{', '}', ',', ';', '?', ':', '.',
    '+', '-', '*', '/', '%', '<', '>', '!', '~', '&', '|', '^', '=',
  ];

  function tokenize(src) {
    const out = [];
    let i = 0;
    while (i < src.length) {
      const c = src[i];
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r') { i++; continue; }
      if ((c >= '0' && c <= '9') || (c === '.' && src[i + 1] >= '0' && src[i + 1] <= '9')) {
        const s = i;
        while (i < src.length && /[0-9.]/.test(src[i])) i++;
        if (src[i] === 'e' || src[i] === 'E') {
          i++;
          if (src[i] === '+' || src[i] === '-') i++;
          while (i < src.length && src[i] >= '0' && src[i] <= '9') i++;
        }
        if (src[i] === 'f' || src[i] === 'F') i++;
        out.push({ k: 'num', v: src.slice(s, i), s, e: i });
        continue;
      }
      if (/[A-Za-z_]/.test(c)) {
        const s = i;
        while (i < src.length && /[A-Za-z0-9_]/.test(src[i])) i++;
        out.push({ k: 'id', v: src.slice(s, i), s, e: i });
        continue;
      }
      let hit = null;
      for (const p of PUNCT) {
        if (src.startsWith(p, i)) { hit = p; break; }
      }
      if (!hit) { i++; continue; }
      out.push({ k: 'p', v: hit, s: i, e: i + hit.length });
      i += hit.length;
    }
    return out;
  }

  // ------------------------------------------------------------------------------- parsing

  /* Priority steps, from low to high. GLSL and HLSL are the same at this point;
     An incorrect priority would put the throttling on the wrong node and carry the error. */
  const BINOPS = [
    ['||'], ['&&'], ['|'], ['^'], ['&'],
    ['==', '!='], ['<', '>', '<=', '>='], ['<<', '>>'],
    ['+', '-'], ['*', '/', '%'],
  ];

  function parse(tokens) {
    let pos = 0;
    const peek = () => tokens[pos];
    const eat = (v) => {
      const t = tokens[pos];
      if (t && t.k === 'p' && t.v === v) { pos++; return true; }
      return false;
    };

    function primary() {
      const t = peek();
      if (!t) return null;
      if (t.k === 'num') { pos++; return { k: 'num', s: t.s, e: t.e }; }
      if (t.k === 'p' && t.v === '(') {
        const open = t.s;
        pos++;
        const inner = expr();
        eat(')');
        const close = tokens[pos - 1] ? tokens[pos - 1].e : open + 1;
        return postfix({ k: 'paren', a: inner, s: open, e: close });
      }
      if (t.k === 'p' && (t.v === '-' || t.v === '+' || t.v === '!' || t.v === '~')) {
        pos++;
        const a = unary();
        return { k: 'un', op: t.v, a, s: t.s, e: a ? a.e : t.e };
      }
      if (t.k === 'id') {
        pos++;
        let node = { k: 'id', name: t.v, s: t.s, e: t.e };
        if (peek() && peek().k === 'p' && peek().v === '(') {
          pos++;
          const args = [];
          if (!(peek() && peek().k === 'p' && peek().v === ')')) {
            for (;;) {
              const a = expr();
              if (a) args.push(a);
              if (!eat(',')) break;
            }
          }
          eat(')');
          const end = tokens[pos - 1] ? tokens[pos - 1].e : t.e;
          node = { k: 'call', name: t.v, args, s: t.s, e: end };
        }
        return postfix(node);
      }
      pos++;
      return { k: 'unknown', s: t.s, e: t.e };
    }

    function postfix(node) {
      for (;;) {
        const t = peek();
        if (!t || t.k !== 'p') return node;
        if (t.v === '.') {
          const nx = tokens[pos + 1];
          if (!nx || nx.k !== 'id') return node;
          pos += 2;
          node = { k: 'member', a: node, name: nx.v, s: node.s, e: nx.e };
          continue;
        }
        if (t.v === '[') {
          pos++;
          const idx = expr();
          eat(']');
          const end = tokens[pos - 1] ? tokens[pos - 1].e : node.e;
          node = { k: 'index', a: node, i: idx, s: node.s, e: end };
          continue;
        }
        return node;
      }
    }

    function unary() { return primary(); }

    function bin(level) {
      if (level >= BINOPS.length) return unary();
      let left = bin(level + 1);
      for (;;) {
        const t = peek();
        if (!t || t.k !== 'p' || BINOPS[level].indexOf(t.v) < 0) return left;
        pos++;
        const right = bin(level + 1);
        left = { k: 'bin', op: t.v, a: left, b: right, s: left ? left.s : t.s, e: right ? right.e : t.e };
      }
    }

    function expr() {
      const c = bin(0);
      const t = peek();
      if (t && t.k === 'p' && t.v === '?') {
        pos++;
        const a = expr();
        eat(':');
        const b = expr();
        return { k: 'sel', c, a, b, s: c ? c.s : t.s, e: b ? b.e : t.e };
      }
      return c;
    }

    const root = expr();
    return root;
  }

  // ------------------------------------------------------------- tip bilgisi

  const WIDTH = { float: 1, vec2: 2, vec3: 3, vec4: 4, bool: 1 };
  const BY_WIDTH = [null, 'float', 'vec2', 'vec3', 'vec4'];

  /* Return type of built-ins. `same` returns the type of the first argument. */
  const FN = {
    tex2D: 'vec3', tex3D: 'vec3', tex2Dlod: 'vec3', tex2Dbias: 'vec3',
    texture: 'vec4', textureLod: 'vec4',
    GetBlur0: 'vec3', GetBlur1: 'vec3', GetBlur2: 'vec3', GetBlur3: 'vec3',
    GetPixel: 'vec3',
    lum: 'float', length: 'float', dot: 'float', distance: 'float',
    atan2: 'float', rsqrt: 'float',
    float: 'float', vec2: 'vec2', vec3: 'vec3', vec4: 'vec4',
    toF: 'float', toV2: 'vec2', toV3: 'vec3', toV4: 'vec4',
    hmat2: 'mat2', hmat3: 'mat3', hmat4: 'mat4',
    hmat2x3: 'mat3x2', hmat3x2: 'mat2x3',
    mul: 'mul',
    mat2: 'mat2', mat3: 'mat3', mat4: 'mat4',
    abs: 'same', normalize: 'same', saturate: 'same', frac: 'same', fract: 'same',
    floor: 'same', ceil: 'same', sqrt: 'same', exp: 'same', log: 'same',
    exp2: 'same', log2: 'same', sign: 'same',
    sin: 'same', cos: 'same', tan: 'same', asin: 'same', acos: 'same', atan: 'same',
    mix: 'same', lerp: 'same', clamp: 'same', min: 'same', max: 'same',
    /* The dialer routes min/max calls to these (the reasoning is there);
       If they are not included in the table, their results remain typeless and the narrowing becomes blunt. */
    mdMin: 'same', mdMax: 'same',
    mdPow: 'same', pow: 'same', mod: 'same', fmod: 'same',
    step: 'arg2', smoothstep: 'arg3',
    ddx: 'same', ddy: 'same', dFdx: 'same', dFdy: 'same',
    cross: 'vec3', reflect: 'same', refract: 'same',
    /* Resident names cannot be redefined in GLSL; dialer these calls
       Redirects to md* equivalents (reason in milkdrop-shader.js).
       If they do not enter the table, the result types remain "unknown" and are not collapsed.
       becomes blunt — the same error experienced with min/max. */
    mdDot: 'float', mdAll: 'bool', mdAny: 'bool',
    mdCross: 'vec3', mdReflect: 'same',
    log10: 'same',
  };

  const SWIZZLE = /^[xyzwrgbastpq]+$/;

  function typeOf(node, env) {
    if (!node) return 'unknown';
    switch (node.k) {
      case 'num': return 'float';
      case 'paren': return typeOf(node.a, env);
      case 'un': return node.op === '!' ? 'bool' : typeOf(node.a, env);
      case 'id': return env.get(node.name) || 'unknown';
      case 'index': {
        const t = typeOf(node.a, env);
        if (t === 'mat2') return 'vec2';
        if (t === 'mat3') return 'vec3';
        if (t === 'mat4') return 'vec4';
        return WIDTH[t] ? 'float' : 'unknown';
      }
      case 'member': {
        if (!SWIZZLE.test(node.name)) return 'unknown';
        const base = typeOf(node.a, env);
        if (!WIDTH[base] && base !== 'unknown') return 'unknown';
        return BY_WIDTH[node.name.length] || 'unknown';
      }
      case 'call': {
        const r = FN[node.name];
        /* OWN FUNCTION OF THE PRESET. It's not on the built-in chart; calling party
           It puts the signatures in the environment with the `fn <name>` key.

           Not knowing led to a silent error: `bool inside(...)` was no longer
           returns float and `if (inside(x))` is invalid in GLSL — but type
           Since it was "unknown", the condition narrowing was passed without touching it. */
        if (!r) {
          const u = env.get('fn ' + node.name);
          return u || 'unknown';
        }
        /* mul's return type depends on the arguments, it is not fixed:
             mul(mat, vec) / mul(vec, mat) -> type of that vector
             mul(vec, vec) -> float (dot product)
             mul(float, float) -> float
           Entering the table as 'unknown' was breaking the ORB presets:
           When the left side of the expression `mul(...) + GetBlur1(...)` remains untyped
           binary collapse doesn't work at all and vec2+vec3 as in GLSL
           was going. */
        if (r === 'mul') {
          const ma = typeOf(node.args[0], env);
          const mb = typeOf(node.args[1], env);
          const isMat = (t) => typeof t === 'string' && t.indexOf('mat') === 0;
          /* matCxR * vecC -> vecR. Since C=R in the square matrix, the vector
             its type does not change, but mat3x2 * vec3 gives vec2 AS A RESULT and
             Thinking of it as vec3 would misplace the contraction. */
          const rows = (t) => {
            const m = /^mat(\d)(?:x(\d))?$/.exec(t);
            if (!m) return 0;
            return Number(m[2] || m[1]);
          };
          const cols = (t) => {
            const m = /^mat(\d)(?:x(\d))?$/.exec(t);
            return m ? Number(m[1]) : 0;
          };
          if (isMat(ma) && !isMat(mb)) return BY_WIDTH[rows(ma)] || mb;
          if (isMat(mb) && !isMat(ma)) {
            /* vec * matCxR -> vecC. Since C=R in the square matrix, the result is
               the same as the width of the vector and the old behavior is preserved. SQUARE
               Changing WITHOUT: `mul(adjuv, rot_d2)` from real code —
               adjuv vec2, rotation matrix 3 columns, result vec3. Formerly vec2
               It was thought that `* aspect.xy` was going to GLSL without being collapsed. */
            const c = cols(mb);
            const r = rows(mb);
            return (c && r && c !== r) ? (BY_WIDTH[c] || ma) : ma;
          }
          if (isMat(ma) && isMat(mb)) return ma;
          /* Scalar side: In HLSL mul(v, k) is SCALAR PRODUCT, not dot product.
             The resulting vector remains; Saying 'float' results in `mul(uv, 1.0)`
             It narrowed it down and produced "dimension mismatch". */
          if (ma === 'float' && mb !== 'float' && mb !== 'unknown') return mb;
          if (mb === 'float' && ma !== 'float' && ma !== 'unknown') return ma;
          return 'float';
        }
        if (r === 'same') return typeOf(node.args[0], env);
        if (r === 'arg2') return typeOf(node.args[1], env);
        if (r === 'arg3') return typeOf(node.args[2], env);
        return r;
      }
      case 'sel': {
        const a = typeOf(node.a, env);
        return a !== 'unknown' ? a : typeOf(node.b, env);
      }
      case 'bin': {
        if (['==', '!=', '<', '>', '<=', '>=', '&&', '||'].indexOf(node.op) >= 0) return 'bool';
        const a = typeOf(node.a, env);
        const b = typeOf(node.b, env);
        if (a === 'unknown' || b === 'unknown') return a === 'unknown' ? b : a;
        // Matrix multiplication returns a vector; Collapse should not be applied here
        if (a.startsWith('mat') || b.startsWith('mat')) return a.startsWith('mat') ? b : a;
        const wa = WIDTH[a] || 0;
        const wb = WIDTH[b] || 0;
        if (!wa || !wb) return 'unknown';
        // HLSL rule: scalar spreads, narrower of two vectors wins
        if (wa === 1) return b === 'bool' ? 'float' : b;
        if (wb === 1) return a === 'bool' ? 'float' : a;
        return BY_WIDTH[Math.min(wa, wb)];
      }
      default: return 'unknown';
    }
  }

  // --------------------------------------------------------------- daraltma

  /* He visits the tree and collects patches only where needed.

     There are two types of patches:
       collapse `(expr).xy` — collapses the wide operand into the narrow one
       `float` to number — makes the comparison usable in arithmetic

     Patches are collected by position and applied FROM END TO TOP; reapply
     it would shift the next positions. */
  /* Established types of arguments have to agree with each other.
     HLSL is silently trimming here too: `lerp(float3, float2, t)` is there
     valid, "no matching overloaded function" in GLSL — at compile gate
     This was the largest bucket left. Scalar arguments pass untouched,
     because GLSL already recognizes the `mix(vec3, vec3, float)` format. */
  /* calls that take the bool argument SEAMLESSLY: converters, constructors, and bool
     assistants with overload. */
  const BOOL_OK = {
    float: 1, vec2: 1, vec3: 1, vec4: 1, bool: 1, bvec2: 1, bvec3: 1, bvec4: 1,
    toF: 1, toV2: 1, toV3: 1, toV4: 1, toB: 1, toI: 1,
    lerp: 1, mix: 1, mdAll: 1, mdAny: 1, all: 1, any: 1,
  };

  const MATCH_ARGS = {
    mix: 1, lerp: 1, min: 1, max: 1, mdMin: 1, mdMax: 1, clamp: 1, mdPow: 1, pow: 1,
    mod: 1, fmod: 1, dot: 1, distance: 1, cross: 1, step: 1,
    smoothstep: 1, atan: 1, reflect: 1,
  };

  function collect(node, env, patches) {
    if (!node) return;
    switch (node.k) {
      case 'paren': collect(node.a, env, patches); return;
      case 'un':
        collect(node.a, env, patches);
        /* `-(a<b)` is valid in HLSL: returns a bool number. bool in GLSL
           there is no minus. */
        if (node.op !== '!' && typeOf(node.a, env) === 'bool') {
          patches.push({ s: node.a.s, e: node.a.e, wrap: 'float' });
        }
        /* `!x` is also valid for number in HLSL (true if zero). in GLSL only
           It takes bool, so it is converted to comparison. */
        if (node.op === '!' && node.a && typeOf(node.a, env) !== 'bool') {
          patches.push({ s: node.s, e: node.e, notZero: true, inner: [node.a.s, node.a.e] });
        }
        return;
      case 'member': {
        collect(node.a, env, patches);
        /* `lum(ret).x` is valid in HLSL: the component of the scalar is itself,
           `.xxx` means spread by three. GLSL rejects both. */
        if (SWIZZLE.test(node.name) && typeOf(node.a, env) === 'float') {
          const n = node.name.length;
          patches.push({ s: node.s, e: node.e, scalarSwz: n, inner: [node.a.s, node.a.e] });
        }
        /* THE FOURTH COMPONENT is requested from vec3.

           `tex2D` intentionally returns vec3 (reason is in milkdrop-shader.js,
           selected by measurement): HLSL returns float4 and silently clips to float3
           and the overwhelming majority of presets expect three components. remaining minority
           It says `tex2D(...).ag` and GLSL says "vector field selection out of
           range," he says.

           Alpha is met with 1.0. All textures of the engine RGB: context
           Set with `alpha: false`, alpha of the feedback target
           There is no mix value of the preset transition, no alpha of the noise textures.
           So the REAL equivalent of the clipped component is 1.0 — not made up. */
        if (SWIZZLE.test(node.name) && typeOf(node.a, env) === 'vec3' &&
            /[aw]/.test(node.name)) {
          patches.push({ s: node.s, e: node.e, alfa: node.name, inner: [node.a.s, node.a.e] });
        }
        return;
      }
      case 'index': collect(node.a, env, patches); collect(node.i, env, patches); return;
      case 'call': {
        for (const a of node.args) collect(a, env, patches);
        /* bool ARGUMENT is converted to a number. HLSL makes the comparison a direct
           can pass it to a numerical function; from real code
           `saturate(mask == 1)`. GLSL doesn't have that overload and error
           It becomes "no matching overloaded function found" — which
           It is the most misleading because it is not understood what function is intended.
           one of the mistakes.

           Calls that ALREADY ACCEPT BOOL are excluded: `float(x<y)`
           re-wrapping its own argument and adding a layer with each pass
           (`float(float(float(...)))`) consumes the budget for four passes and
           It was ACTUALLY starving for needed tightening — "the fed's colorworms"
           This is exactly how it broke down, the measurement shows this as the only broken phase.
           showed. `lerp` also has bool field overloads; to wrap
           it would make them inaccessible. `toB` falls into the float version,
           So the result does not change. */
        if (!BOOL_OK[node.name]) {
          for (const a of node.args) {
            if (a && typeOf(a, env) === 'bool') {
              patches.push({ s: a.s, e: a.e, wrap: 'float' });
            }
          }
        }
        if (!MATCH_ARGS[node.name] || node.args.length < 2) return;
        let keep = 5;
        for (const a of node.args) {
          const w = WIDTH[typeOf(a, env)] || 0;
          if (w > 1 && w < keep) keep = w;
        }
        if (keep > 4) return;
        for (const a of node.args) {
          const w = WIDTH[typeOf(a, env)] || 0;
          if (w > keep) patches.push({ s: a.s, e: a.e, swz: '.' + 'xyzw'.slice(0, keep) });
        }
        return;
      }
      case 'sel': {
        collect(node.c, env, patches);
        collect(node.a, env, patches);
        collect(node.b, env, patches);
        /* The `?:` condition also has to be bool in GLSL. HLSL accepts numbers
           and presets `mask ? It says a : b`. */
        const tc = node.c ? typeOf(node.c, env) : 'unknown';
        if (node.c && tc !== 'bool' && tc !== 'unknown') {
          patches.push({
            s: node.c.s, e: node.c.e, isTrue: true,
            swz: (WIDTH[tc] || 0) > 1 ? '.x' : '',
          });
        }
        return;
      }
      case 'bin': {
        collect(node.a, env, patches);
        collect(node.b, env, patches);
        const cmp = ['==', '!=', '<', '>', '<=', '>=', '&&', '||'].indexOf(node.op) >= 0;
        if (cmp) {
          /* HLSL compares the vectors and converts the result to a single truth value.
             can download; In GLSL the comparison only exists on scalars.
             Reduced to the first component — APPROX: HLSL's rule is the whole
             looking at the components, but in these presets the comparisons are already
             a single threshold control. */
          const ta = typeOf(node.a, env);
          const tb = typeOf(node.b, env);
          const wa = WIDTH[ta] || 0;
          const wb = WIDTH[tb] || 0;
          /* `&&` and `||` ONLY take bools in GLSL; HLSL also accepted the number
             is (true if non-zero). From the actual code `gmask = gmask ||
             mask1;` — both numbers. The dialing pass was not seeing these
             and moving `bool` to float GROWED this bucket: everything with bool
             variable residual number. Both are solved in the same change. */
          if (node.op === '&&' || node.op === '||') {
            if (ta !== 'bool' && ta !== 'unknown') {
              patches.push({ s: node.a.s, e: node.a.e, isTrue: true, swz: wa > 1 ? '.x' : '' });
            }
            if (tb !== 'bool' && tb !== 'unknown') {
              patches.push({ s: node.b.s, e: node.b.e, isTrue: true, swz: wb > 1 ? '.x' : '' });
            }
            return;
          }
          // If one side is a vector, that's enough: In GLSL, comparison is only on scalars
          if (wa > 1) patches.push({ s: node.a.s, e: node.a.e, swz: '.x' });
          if (wb > 1) patches.push({ s: node.b.s, e: node.b.e, swz: '.x' });
          /* Comparing bool to number: `(a>b) == 1.0`. HLSL bool
             converts it to numbers, GLSL says "wrong operand types". */
          if (ta === 'bool' && tb !== 'bool' && tb !== 'unknown') {
            patches.push({ s: node.a.s, e: node.a.e, wrap: 'float' });
          }
          if (tb === 'bool' && ta !== 'bool' && ta !== 'unknown') {
            patches.push({ s: node.b.s, e: node.b.e, wrap: 'float' });
          }
          return;
        }
        const a = typeOf(node.a, env);
        const b = typeOf(node.b, env);
        // In arithmetic, bool is converted to number
        if (a === 'bool') patches.push({ s: node.a.s, e: node.a.e, wrap: 'float' });
        if (b === 'bool') patches.push({ s: node.b.s, e: node.b.e, wrap: 'float' });
        if (a === 'bool' || b === 'bool') return;
        if (a.startsWith && (a.startsWith('mat') || b.startsWith('mat'))) return;
        const wa = WIDTH[a] || 0;
        const wb = WIDTH[b] || 0;
        if (!wa || !wb || wa === wb) return;
        if (wa === 1 || wb === 1) return;    // scalar propagation also exists in GLSL
        const keep = Math.min(wa, wb);
        const target = wa > wb ? node.a : node.b;
        patches.push({ s: target.s, e: target.e, swz: '.' + 'xyzw'.slice(0, keep) });
        return;
      }
      default: return;
    }
  }

  /* Takes the text of an expression, adds any necessary constraints, and returns it.
     `env` name -> type map (Map). Text if something can't be parsed
     It turns AS IT IS: touching a half-understood phrase, not at all
     It's worse than not touching. */
  function narrowExpr(text, env) {
    /* A LOT OF PASSAGE. Patches can be nested: `(!sw)*ret` inside `!`i
       It converts it to comparison, outside the result into a number. in one pass
       applying both would shift the positions, so each pass
       only NON-nested patches are applied and the text is parsed again.
       Four passes are more than enough; limit vs infinite loop. */
    let out = text;
    for (let pass = 0; pass < 4; pass++) {
      const next = narrowOnce(out, env);
      if (next === out) break;
      out = next;
    }
    return out;
  }

  function narrowOnce(text, env) {
    /* Quick exit: parse if there are no signs that might require conversion.
       Period also counts — a swizzle-only expression like `rad.xxx`
       He also wanted transformation and at first he was escaping from this control. */
    /* LOGICAL AND COMPARISON OPERATORS also require conversion.
       Previously, only arithmetic signs were searched and `gmask || mask1`
       (from real code) was going through fast exit and not being parsed at all — GLSL
       It recognizes `||` only in bool, both sides are numbers. */
    if (!text || (text.indexOf('(') < 0 && !/[-+*/!.|&?<>=]/.test(text))) return text;
    let root;
    try { root = parse(tokenize(text)); } catch (e) { return text; }
    if (!root) return text;
    const patches = [];
    try { collect(root, env, patches); } catch (e) { return text; }
    if (!patches.length) return text;
    patches.sort((x, y) => y.s - x.s || y.e - x.e);
    let out = text;
    let lastS = Infinity;
    for (const p of patches) {
      // For nested patches, skip the outer one: positions would float
      if (p.e > lastS) continue;
      const seg = out.slice(p.s, p.e);
      let rep;
      if (p.notZero) rep = '(' + out.slice(p.inner[0], p.inner[1]) + ' == 0.0)';
      // Converts number to truth value: `&&`, `||` and `?:` require bool.
      else if (p.isTrue) rep = '((' + seg + ')' + (p.swz || '') + ' != 0.0)';
      else if (p.wrap) rep = p.wrap + '(' + seg + ')';
      else if (p.alfa) {
        const base = out.slice(p.inner[0], p.inner[1]);
        const bir = (ch) => (ch === 'a' || ch === 'w' ? '1.0' : '(' + base + ').' + ch);
        rep = p.alfa.length === 1 ? bir(p.alfa)
          : 'vec' + p.alfa.length + '(' +
            p.alfa.split('').map(bir).join(', ') + ')';
      } else if (p.scalarSwz) {
        const base = out.slice(p.inner[0], p.inner[1]);
        rep = p.scalarSwz === 1 ? '(' + base + ')' : 'vec' + p.scalarSwz + '(' + base + ')';
      } else rep = '(' + seg + ')' + p.swz;
      out = out.slice(0, p.s) + rep + out.slice(p.e);
      lastS = p.s;
    }
    return out;
  }

  const api = { tokenize, parse, typeOf, narrowExpr, FN, WIDTH };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.SVMilkdropHLSL = api;
})();
