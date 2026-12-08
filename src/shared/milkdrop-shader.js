/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* MilkDrop translates pixel shaders (HLSL) to WebGL2's GLSL ES 3.00.

   WHY THERE IS THIS FILE:
   82% of `.milk` presets carry a `warp` or `comp` shader.
   When these are not run, the preset opens and the equations run, but
   COLOR and TEXTURE on the screen are not what the preset wants — for the user
   This means "not working". What was fixed in #559 was loading the preset;
   What's fixed here is what it looks like.

   WHY TEXT CONVERSION AND NOT PASTOR:
   MilkDrop shader bodies are a narrow subset of HLSL: variable declaration,
   arithmetic, few builtin calls, rarely a loop. A complete HLSL
   The parser is both unnecessary for this task and introduces its own error surface.

   WHY PURE (NO GL CONTEXT):
   Thus, all 10,000 presets are stored in Node, without a graphics card.
   can be measured. But being translated does not mean COMPILED; it with GL context
   The side measures and that's the real door.

   TWO SEPARATE "UNSUPPORTED" LISTS — why:
     hard shader cannot run at all (#include: a file we don't have).
     The soft shader runs but about a detail (missing texture, noise pattern).
   Combining them into a single list would make one of them lie: because of the missing texture.
   not running the shader at all, the blur chain of the preset and all the q driven
   It also means throwing away the color mathematics — that image is about textured.
   it would be MORE distant from the image. */
(function () {
  // ---------------------------------------------------------------- helper

  /* Removes comments. Why we also delete from the output: the following transformations row
     It changes the text inside; a float3 or a half expression left in the comment
     It can corrupt the text going to the GLSL compiler. The shader's source is already
     It is in the preset file, there is no information lost. */
  function stripComments(src) {
    let out = '';
    for (let i = 0; i < src.length; i++) {
      if (src[i] === '/' && src[i + 1] === '/') {
        while (i < src.length && src[i] !== '\n') i++;
        out += '\n';
      } else if (src[i] === '/' && src[i + 1] === '*') {
        i += 2;
        while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++;
        i++;
        out += ' ';
      } else out += src[i];
    }
    return out;
  }

  /* It splits the text into two parts: the global code BEFORE `shader_body` and the body.

     The spherical part is not an empty detail: 5.4% of the presets are there
     defines the helper function (`float3 cloud(float2 uv_in) { ... }`).
     If we only took the body, those functions would be dropped, the calls in the body
     it wouldn't compile and the 457 presets would remain silently black. */
  function split(src) {
    const m = /shader_body\s*\{/.exec(src);
    if (!m) return { globals: '', body: src.trim() };
    const globals = src.slice(0, m.index).trim();
    let depth = 1;
    let i = m.index + m[0].length;
    const start = i;
    for (; i < src.length && depth > 0; i++) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}') depth--;
    }
    return { globals, body: src.slice(start, depth === 0 ? i - 1 : src.length).trim() };
  }

  // Old name; It only stands for summoners who want the body.
  function bodyOf(src) { return split(src).body; }

  /* HLSL matches number spelling to GLSL: 5 -> 5.0

     WHY IT IS REQUIRED: HLSL reads the number based on context, GLSL ES does not. a real one
     from preset: `ret *= 5;` — vec3 cannot be multiplied by int in GLSL, shader is not available at all
     It is not compiled. One missing dot leaves that preset completely black.

     THREE EXCEPTIONS, all from actual code:
       intra-identifier float3, q1, sampler_blur1, .xyz — untouchable
       exponent 1e-9 -> 1e-9.0 would be invalid — untouchable
       square brackets h[0] -> h[0.0] would be invalid — untouchable
     The last two were overlooked in my first post; both give compilation error i.e.
     those presets would remain completely black. */
  function floatify(src) {
    /* Preprocessor lines are left untouched. make `#if 1` -> `#if 1.0` GLSL
       It breaks the preprocessor: only INTEGER is accepted there. This is
       It was my own mistake that the compile gate caught — eight presets only
       That's why it wasn't compiling. */
    if (src.indexOf('#') >= 0) {
      return src.split('\n').map(function (l) {
        return /^\s*#/.test(l) ? l : floatifyLine(l);
      }).join('\n');
    }
    return floatifyLine(src);
  }

  function floatifyLine(src) {
    const ID = /[A-Za-z0-9_.]/;
    let out = '';
    let bracket = 0;
    for (let i = 0; i < src.length; i++) {
      const c = src[i];
      if (c === '[') bracket++;
      else if (c === ']') bracket = Math.max(0, bracket - 1);
      if (c < '0' || c > '9') { out += c; continue; }
      let j = i;
      while (j < src.length && src[j] >= '0' && src[j] <= '9') j++;
      const digits = src.slice(i, j);
      const before = i > 0 ? src[i - 1] : '';
      const after = j < src.length ? src[j] : '';
      // base tail: 1e9 / 1e-9 / 2.5E+3
      let isExp = false;
      if (before === 'e' || before === 'E') {
        const p = i > 1 ? src[i - 2] : '';
        isExp = /[0-9.]/.test(p);
      } else if (before === '-' || before === '+') {
        const p = i > 1 ? src[i - 2] : '';
        const q = i > 2 ? src[i - 3] : '';
        isExp = (p === 'e' || p === 'E') && /[0-9.]/.test(q);
      }
      if (bracket > 0 || isExp || (before && ID.test(before)) || (after && ID.test(after))) {
        out += digits;
      } else {
        out += digits + '.0';
      }
      i = j - 1;
    }
    return out;
  }

  // ------------------------------------------------------------ sampler'lar

  /* MilkDrop offers the same texture with different filter/wrap settings under separate names:
     like sampler_fw_main (filtered+wrap), sampler_pc_main (point+clamp).
     The texture is the same texture; so the prefix is ​​stripped and linked to a single source.
     30% of presets use these variants. */
  /* As variable name in corpus from reserved words of GLSL ES 3.00
     the ones that actually show up. It is unnecessary to list them all. */
  const RESERVED = /\b(output|input|filter|common|active|this|union|template|namespace|public|external|inline|volatile|short|long|unsigned|cast|class|enum|typedef|using|goto|asm|resource|partition|superp|varying|attribute|row_major|sizeof|restrict|sample|buffer|shared|coherent|readonly|writeonly|patch|precise|subroutine|packed|centroid|noperspective|invariant|layout|hvec2|hvec3|hvec4|fvec2|fvec3|fvec4|dvec2|dvec3|dvec4)\b/g;

  /* BUILT-IN FUNCTION names of GLSL. They are not reserved words, but preset
     Declaring a VARIABLE with the same name conflicts with the call: `float2 mod=...`
     after `mod.x` gives "field selection requires structure, vector...",
     because the compiler still thinks the name is a function. wholesale rename
     no — also breaks `mod(a,b)` calls; only those that have been NOTIFIED
     is being changed. */
  const SHADOWABLE = [
    'mod', 'length', 'distance', 'normalize', 'fract', 'sign',
    'floor', 'ceil', 'round', 'trunc', 'radians', 'degrees', 'texture',
    'transpose', 'determinant', 'inverse', 'equal', 'faceforward', 'refract',
    'smoothstep', 'clamp', 'step', 'mix', 'matrixCompMult', 'outerProduct',
  ];

  const SHADOW_TYPE = '(?:float|int|bool|vec2|vec3|vec4|mat2|mat3|mat4|mat[234]x[234])';

  /* Finds built-in names declared as VARIABLE in the text. Then `(`
     should not come — if it does, it is a function DESCRIPTION and should not be touched. */
  function shadowedNames(text) {
    const out = [];
    /* Names in MULTIPLE DECLARATIONS are also counted. Searching just after the type
       it was only capturing the FIRST name of the list; from real code
       `float3 neon, neons, col, noise, mod, mod2, stars, lg;` — `mod`
       fifth and was being overlooked, followed by `mod.z` "function name
       expected". `typesOf` already lists the declaration list to the end.
       is reading. */
    const declared = typesOf(text);
    for (const name of SHADOWABLE) {
      const decl = new RegExp('\\b' + SHADOW_TYPE + '\\s+' + name + '\\b(?!\\s*\\()');
      if (decl.test(text) || (declared.has(name) && !BUILTIN_TYPES.has(name))) out.push(name);
    }
    return out;
  }

  /* Renames names. Call format (name + parentheses) retained, back
     each remaining transition changes — so the `mod(a,b)` call remains intact
     `mod` VARIABLE becomes `mod_v`.

     The name list comes from OUTSIDE, because the declaration is in globals, usage
     can be in the body and rewriteText processes two parts separately: section
     When the decision is made, the notification in globals changes and the usage in the body is changed.
     It remained as is and the name became "undeclared identifier". */
  function renameShadowed(s, names) {
    for (const name of names || []) {
      s = s.replace(new RegExp('\\b' + name + '\\b(?!\\s*\\()', 'g'), name + '_v');
    }
    return s;
  }

  const SAMPLER_PREFIX = /^sampler_(fw|pw|fc|pc)_/;
  const KNOWN_SAMPLERS = [
    'sampler_main', 'sampler_blur1', 'sampler_blur2', 'sampler_blur3',
    'sampler_noise_lq', 'sampler_noise_lq_lite', 'sampler_noise_mq',
    'sampler_noise_hq', 'sampler_noisevol_lq', 'sampler_noisevol_hq',
  ];
  /* These are declared in `sampler3D`. Also prefixed derivatives (e.g.
     `sampler_pw_noisevol_hq`, 65 uses in corpus) should receive the same type;
     If `sampler2D` is declared, the call to `tex3D` resolves the overload.
     it would silently drop to the 2D version and z would be ignored again. */
  const VOLUME_SAMPLERS = ['sampler_noisevol_lq', 'sampler_noisevol_hq'];

  function canonSampler(name) {
    return name.replace(SAMPLER_PREFIX, 'sampler_');
  }

  // ------------------------------------------------------------------------------- foreword

  /* Type equivalents. Order matters: float3x3 must match BEFORE float3,
     Otherwise, something like vec3x3 will appear instead of mat3. */
  const TYPES = [
    ['float4x4', 'mat4'], ['float3x3', 'mat3'], ['float2x2', 'mat2'],
    /* NON-square matrices. HLSL floatRxC says "row x column", GLSL
       matCxR "column x row". So HLSL float2x3 (2 rows, 3 columns) shape
       equivalent to GLSL mat3x2 — compiled to map without knocking the name but
       It would give you a shader that draws WRONG, which is downright worse. */
    ['float2x3', 'mat3x2'], ['float3x2', 'mat2x3'],
    ['float2x4', 'mat4x2'], ['float4x2', 'mat2x4'],
    ['float3x4', 'mat4x3'], ['float4x3', 'mat3x4'],
    ['half4x4', 'mat4'], ['half3x3', 'mat3'], ['half2x2', 'mat2'],
    ['float4', 'vec4'], ['float3', 'vec3'], ['float2', 'vec2'], ['float1', 'float'],
    ['half4', 'vec4'], ['half3', 'vec3'], ['half2', 'vec2'], ['half1', 'float'],
    ['half', 'float'],
    /* Integer vectors of HLSL. Since the numbers are already drawn to float
       Their counterparts are float vectors; 18 presets that say `int2 k = ...` only
       It wasn't compiling because of this declaration. */
    ['double4', 'vec4'], ['double3', 'vec3'], ['double2', 'vec2'], ['double', 'float'],
    /* HLSL's bool and bool vectors are converted to FLOAT, not bvec.

       Presets represent bool not as a type but as a "number that holds 0 or 1".
       — HLSL freely converts bool to number in arithmetic.
       From actual code: `bool mask = cone>0;` then `!mask*domain +
       mask*refrac_uv`. In GLSL, bool has neither multiplication nor sum; to bvec
       mapping makes the type name valid, but EVERY use is incorrect
       He was leaving. Measured: 46 of the failed stages in the corpus, i.e.
       That alone was the biggest bucket.

       Converting to float is also consistent with the rest of the engine: `int` is also converted to float
       Converting, all numbers are float. Export the comparison result to float
       There is a `toF(bool)` overload to carry; `!x`, `x && y`,
       `x ? Collapse pass where it's actually logical, like a : b`
       It already converts it to number/bool. */
    ['bool4', 'vec4'], ['bool3', 'vec3'], ['bool2', 'vec2'], ['bool', 'float'],
    ['int4', 'vec4'], ['int3', 'vec3'], ['int2', 'vec2'],
    ['uint4', 'vec4'], ['uint3', 'vec3'], ['uint2', 'vec2'], ['uint', 'float'],
    /* int -> float: HLSL shuffles numbers freely, GLSL ES does not.
       `int i = 0.0` would not compile because floatify makes every number a decimal.
       Pulling everything into float keeps the two consistent; `for (float i = 0.0;
       i < 4.0; i++)` valid GLSL. The square brackets are already in floatify
       exempt, so `h[0]` is not broken. */
    ['int', 'float'],
  ];

  const Q_COUNT = 32;
  const Q_PACKS = ['_qa', '_qb', '_qc', '_qd', '_qe', '_qf', '_qg', '_qh'];
  const Q_COMP = ['x', 'y', 'z', 'w'];

  /* Variables that MilkDrop gives to the shader. GLSL unused uniform
     The compiler already throws it, so looking for which one is used
     instead, all are reported — search would mean risk of kidnapping. */
  const PREAMBLE = [
    '#version 300 es',
    'precision highp float;',
    /* In GLSL ES 3.00 the fragment shader has an IMPLICIT precision for `sampler2D`
       exists but NONE for `sampler3D`: if not declared "No precision specified"
       Compilation with falls. Measured — volume noise without this line added
       Every stage of studying was failing. */
    'precision highp sampler3D;',
    '',
    'out vec4 outColor;',
    '',
    'uniform sampler2D sampler_main;',
    'uniform sampler2D sampler_blur1;',
    'uniform sampler2D sampler_blur2;',
    'uniform sampler2D sampler_blur3;',
    'uniform sampler2D sampler_noise_lq;',
    'uniform sampler2D sampler_noise_lq_lite;',
    'uniform sampler2D sampler_noise_mq;',
    'uniform sampler2D sampler_noise_hq;',
    /* Volume noise is TRULY three-dimensional. Previously it was `sampler2D` and
       `tex3D` was throwing z: always thinking it was moving through the preset volume
       He was reading the same language. 4,287 calls in the corpus use this. */
    'uniform sampler3D sampler_noisevol_lq;',
    'uniform sampler3D sampler_noisevol_hq;',
    '',
    'uniform vec4 texsize;',
    'uniform vec4 aspect;',
    'uniform vec4 texsize_noise_lq;',
    'uniform vec4 texsize_noise_mq;',
    'uniform vec4 texsize_noise_hq;',
    'uniform vec4 texsize_noise_lq_lite;',
    // 23.8% read the extent of volume noise; If not declared it does not compile
    'uniform vec4 texsize_noisevol_lq;',
    'uniform vec4 texsize_noisevol_hq;',
    'uniform float time;',
    'uniform float fps;',
    'uniform float frame;',
    'uniform float progress;',
    'uniform float bass, mid, treb, vol;',
    'uniform float bass_att, mid_att, treb_att, vol_att;',
    'uniform vec4 rand_frame;',
    /* float4, not vec3: presets read rand_preset.w. */
    'uniform vec4 rand_preset;',
    'uniform vec4 roam_cos, roam_sin, slow_roam_cos, slow_roam_sin;',
    // Preset tint vector that MilkDrop gives to the shader
    /* `hue_shader` CHANGES ACROSS THE SCREEN in MilkDrop: four by four corners
       Separate colors are calculated and the two are mixed linearly. We are the only ones
       It was one color, so every part of the screen had the same tone.

       The corners come uniformly, the blending is done in the fragment shader.
       This is MORE than just spreading the vertex colors across the triangle mesh and leaving them to the hardware.
       correct: since the full screen is drawn with a single triangle, mesh interpolation is already done
       None, the closed format gives the full result in every pixel.

       `hue_shader` is NOT uniform, it is a file scope variable: presets
       assigning to it (`hue_shader = hue_shader*4.0 - 2.8`) and some
       reading outside the trunk. If it were uniform, the assignment would drop the compilation. */
    'uniform vec3 hue_corner[4];',
    'vec3 hue_shader;',
    'uniform vec3 blur1_min, blur1_max, blur2_min, blur2_max, blur3_min, blur3_max;',
    // GetBlurN's fallback multiplier; It puts the same value as the passage that says engine
    'uniform vec3 blur1_scale, blur2_scale, blur3_scale;',
    // q1..q32 is carried in eight vec4 in MilkDrop; The same packaging is maintained.
    'uniform vec4 _qa, _qb, _qc, _qd, _qe, _qf, _qg, _qh;',
    '',
    /* MilkDrop's mathematical constants; 5.6% of presets use it.
       TRAP: In MilkDrop M_PI_2 is 2*pi NOT pi/2. with C's M_PI_2
       shuffling and writing half splits the angle in half — a compiler thing
       It doesn't say, just the pattern returns wrong. */
    '#define M_PI 3.14159265359',
    '#define M_PI_2 6.28318530718',
    '#define M_INV_PI_2 0.159154943092',
    '#define M_INV_PI 0.318309886184',
    '',
  ];

  /* q1..q32 and uv/rad/ang/ret are declared as GLOBAL variables, #define
     not as. For two separate reasons:

     1) 4.8% of the presets WRITE `q25 = ...` in the shader. #define
        if it were this would be `_qe.x = ...` — assignment to uniform, compilation error.
     2) 5.4% of the presets define their own functions and those functions
        Must be able to see q's, sometimes uv. local variable in main
        They couldn't see.

     A global variable cannot be initialized with uniform (GLSL ES global
     wants the first value to be constant expression), so the declaration is here,
     The assignment is at the beginning of main. */
  function globalDecls() {
    const q = [];
    for (let i = 0; i < Q_COUNT; i++) q.push('q' + (i + 1));
    return [
      'float ' + q.join(', ') + ';',
      'vec2 uv, uv_orig;',
      'float rad, ang;',
      'vec3 ret;',
      '',
    ];
  }

  function qAssigns() {
    const out = [];
    for (let i = 0; i < Q_COUNT; i++) {
      out.push('  q' + (i + 1) + ' = ' + Q_PACKS[i >> 2] + '.' + Q_COMP[i & 3] + ';');
    }
    return out;
  }

  /* GLSL counterparts of HLSL incumbents.

     WHY OVERLOADING AND NOT REDAMING: Put `lerp(a,b,t)` in the text
     Converting to `mix(a,b,t)` requires counting parentheses in nested calls, and
     It's easy to make mistakes there. Defining a GLSL function with the same name
     He leaves this to the compiler: the call location never changes.

     `pow` is the exception. It already exists in GLSL and renames a built-in name
     report hides ALL forms of the builtin in some drivers; then
     `pow(vec3,vec3)` would also disappear. So `pow` calls to `mdPow`
     is being renamed. Since pow is undefined in the negative base, absolute
     getting value: what is produced here is color, NaN leaves a square black. */
  const HELPERS = [
    'float saturate(float x){ return clamp(x, 0.0, 1.0); }',
    'vec2 saturate(vec2 x){ return clamp(x, 0.0, 1.0); }',
    'vec3 saturate(vec3 x){ return clamp(x, 0.0, 1.0); }',
    'vec4 saturate(vec4 x){ return clamp(x, 0.0, 1.0); }',
    'float frac(float x){ return fract(x); }',
    'vec2 frac(vec2 x){ return fract(x); }',
    'vec3 frac(vec3 x){ return fract(x); }',
    'vec4 frac(vec4 x){ return fract(x); }',
    'float lerp(float a, float b, float t){ return mix(a, b, t); }',
    'vec2 lerp(vec2 a, vec2 b, float t){ return mix(a, b, t); }',
    'vec3 lerp(vec3 a, vec3 b, float t){ return mix(a, b, t); }',
    'vec4 lerp(vec4 a, vec4 b, float t){ return mix(a, b, t); }',
    'vec2 lerp(vec2 a, vec2 b, vec2 t){ return mix(a, b, t); }',
    'vec3 lerp(vec3 a, vec3 b, vec3 t){ return mix(a, b, t); }',
    'vec4 lerp(vec4 a, vec4 b, vec4 t){ return mix(a, b, t); }',
    // HLSL emits scalar: lerp(saturate(ret), 0.0, k) exists in real code
    'vec2 lerp(vec2 a, float b, float t){ return mix(a, vec2(b), t); }',
    'vec3 lerp(vec3 a, float b, float t){ return mix(a, vec3(b), t); }',
    'vec4 lerp(vec4 a, float b, float t){ return mix(a, vec4(b), t); }',
    'vec2 lerp(float a, vec2 b, float t){ return mix(vec2(a), b, t); }',
    'vec3 lerp(float a, vec3 b, float t){ return mix(vec3(a), b, t); }',
    'vec4 lerp(float a, vec4 b, float t){ return mix(vec4(a), b, t); }',
    /* The mixing ratio can also be vector and then the scalar end is SPREADED.
       This was the single largest error bucket in the corpus: `lerp(ret, 1.0, k)` — rejection
       float3, 1.0 scalar, k float3. HLSL fits all three together. */
    'vec2 lerp(vec2 a, float b, vec2 t){ return mix(a, vec2(b), t); }',
    'vec3 lerp(vec3 a, float b, vec3 t){ return mix(a, vec3(b), t); }',
    'vec4 lerp(vec4 a, float b, vec4 t){ return mix(a, vec4(b), t); }',
    'vec2 lerp(float a, vec2 b, vec2 t){ return mix(vec2(a), b, t); }',
    'vec3 lerp(float a, vec3 b, vec3 t){ return mix(vec3(a), b, t); }',
    'vec4 lerp(float a, vec4 b, vec4 t){ return mix(vec4(a), b, t); }',
    'vec2 lerp(float a, float b, vec2 t){ return mix(vec2(a), vec2(b), t); }',
    'vec3 lerp(float a, float b, vec3 t){ return mix(vec3(a), vec3(b), t); }',
    'vec4 lerp(float a, float b, vec4 t){ return mix(vec4(a), vec4(b), t); }',
    /* MIX RATIO CONDITION: `lerp(uv.x, 1.0, uv.x > 1.0)` in actual presets
       there is. HLSL converts bool to 1.0/0.0, GLSL does not and there is no overload
       The installation did not match. The bool equivalent of conditional selection mix. */
    'float lerp(float a, float b, bool t){ return t ? b : a; }',
    'vec2 lerp(vec2 a, vec2 b, bool t){ return t ? b : a; }',
    'vec3 lerp(vec3 a, vec3 b, bool t){ return t ? b : a; }',
    'vec4 lerp(vec4 a, vec4 b, bool t){ return t ? b : a; }',
    'vec2 lerp(vec2 a, float b, bool t){ return t ? vec2(b) : a; }',
    'vec3 lerp(vec3 a, float b, bool t){ return t ? vec3(b) : a; }',
    'vec4 lerp(vec4 a, float b, bool t){ return t ? vec4(b) : a; }',
    'vec2 lerp(float a, vec2 b, bool t){ return t ? b : vec2(a); }',
    'vec3 lerp(float a, vec3 b, bool t){ return t ? b : vec3(a); }',
    'vec4 lerp(float a, vec4 b, bool t){ return t ? b : vec4(a); }',
    'float mdPow(float a, float b){ return pow(abs(a) + 1e-9, b); }',
    'vec2 mdPow(vec2 a, vec2 b){ return pow(abs(a) + 1e-9, b); }',
    'vec3 mdPow(vec3 a, vec3 b){ return pow(abs(a) + 1e-9, b); }',
    'vec4 mdPow(vec4 a, vec4 b){ return pow(abs(a) + 1e-9, b); }',
    'vec2 mdPow(vec2 a, float b){ return pow(abs(a) + 1e-9, vec2(b)); }',
    'vec3 mdPow(vec3 a, float b){ return pow(abs(a) + 1e-9, vec3(b)); }',
    'vec4 mdPow(vec4 a, float b){ return pow(abs(a) + 1e-9, vec4(b)); }',
    /* BASE scalar, EXPONENT vector: `pow(lum(ret), float3(0.3,1.0,1.8))` in corpus
       frequent. HLSL is spreading the grassroots; keep the (vector, scalar) direction alone
       It was leaving calls unmatched. */
    'vec2 mdPow(float a, vec2 b){ return pow(vec2(abs(a) + 1e-9), b); }',
    'vec3 mdPow(float a, vec3 b){ return pow(vec3(abs(a) + 1e-9), b); }',
    'vec4 mdPow(float a, vec4 b){ return pow(vec4(abs(a) + 1e-9), b); }',
    /* Cannot overload min/max by OWN name: GLSL ES is a builtin
       prohibits redeclaring the function ("Name of a built-in
       function cannot be redeclared as function") and when I try compile
       rate dropped from 94.3% to 0%. So the calls are to mdMin/mdMax
       redirected — same pattern as pow redirecting to mdPow.

       The main thing missing is argument ORDER: GLSL gives min(genType, float)
       but min(float, genType) does not give; HLSL accepts both and
       presets say `min(.1, _qa.xyz)`. */
    'float mdMin(float a, float b){ return min(a, b); }',
    'vec2 mdMin(vec2 a, vec2 b){ return min(a, b); }',
    'vec3 mdMin(vec3 a, vec3 b){ return min(a, b); }',
    'vec4 mdMin(vec4 a, vec4 b){ return min(a, b); }',
    'vec2 mdMin(vec2 a, float b){ return min(a, b); }',
    'vec3 mdMin(vec3 a, float b){ return min(a, b); }',
    'vec4 mdMin(vec4 a, float b){ return min(a, b); }',
    'vec2 mdMin(float a, vec2 b){ return min(b, a); }',
    'vec3 mdMin(float a, vec3 b){ return min(b, a); }',
    'vec4 mdMin(float a, vec4 b){ return min(b, a); }',
    'float mdMax(float a, float b){ return max(a, b); }',
    'vec2 mdMax(vec2 a, vec2 b){ return max(a, b); }',
    'vec3 mdMax(vec3 a, vec3 b){ return max(a, b); }',
    'vec4 mdMax(vec4 a, vec4 b){ return max(a, b); }',
    'vec2 mdMax(vec2 a, float b){ return max(a, b); }',
    'vec3 mdMax(vec3 a, float b){ return max(a, b); }',
    'vec4 mdMax(vec4 a, float b){ return max(a, b); }',
    'vec2 mdMax(float a, vec2 b){ return max(b, a); }',
    'vec3 mdMax(float a, vec3 b){ return max(b, a); }',
    'vec4 mdMax(float a, vec4 b){ return max(b, a); }',
    'float atan2(float y, float x){ return atan(y, x); }',
    /* HLSL's tane2 passes genType: presets vector. From real code
       `ang1 = tane2(uvx,uvy)` — both float3. Only when there is a scalar version
       It was saying "no matching overloaded function found". */
    'vec2 atan2(vec2 y, vec2 x){ return atan(y, x); }',
    'vec3 atan2(vec3 y, vec3 x){ return atan(y, x); }',
    'vec4 atan2(vec4 y, vec4 x){ return atan(y, x); }',
    'float rsqrt(float x){ return inversesqrt(max(x, 1e-9)); }',
    'float fmod(float a, float b){ return mod(a, b); }',
    'vec2 fmod(vec2 a, vec2 b){ return mod(a, b); }',
    'vec3 fmod(vec3 a, vec3 b){ return mod(a, b); }',
    'float ddx(float x){ return dFdx(x); }',
    'float ddy(float x){ return dFdy(x); }',
    /* tex2D returns vec3 NOT vec4. HLSL returns float4 and converts to float3
       it blinks silently as it beats; GLSL doesn't clip, it says "dimension mismatch" and
       The shader is not compiled at all. In my first post it was vec4 and in the compile gate it was the most
       That was the big bucket of mistakes.

       The selection was made by counting, not guessing: 3339, which says `ret = tex2D(...)`
       There are 3423 presets that say `float3 x = tex2D(...)`; `float4 x = tex2D(...)`
       only 488 that writes, and NO presets that read the `.w`/`.a` component of the result
       no. So alpha is never used, and there is no information lost.
       The remaining 488 cases are repaired below with the vec4 wrapper. */
    'vec3 tex2D(sampler2D s, vec2 uv2){ return texture(s, uv2).xyz; }',
    // HLSL propagates scalar to vector: tex2D(s, uv.x*1.5) exists in real code
    'vec3 tex2D(sampler2D s, float u){ return texture(s, vec2(u, u)).xyz; }',
    'vec3 tex2D(sampler2D s, vec3 uv2){ return texture(s, uv2.xy).xyz; }',
    // float4 coordinate is also mentioned; HLSL trims the excess.
    'vec3 tex2D(sampler2D s, vec4 uv2){ return texture(s, uv2.xy).xyz; }',
    'vec3 tex2Dlod(sampler2D s, vec4 uv2){ return textureLod(s, uv2.xy, uv2.w).xyz; }',
    'vec3 tex2Dbias(sampler2D s, vec4 uv2){ return texture(s, uv2.xy, uv2.w).xyz; }',
    /* Three-dimensional reading USES z. Of the 4,322 `tex3D` calls in the corpus
       gives full volume noise; two-dimensional overloading though
       It remains because if a preset outside the corpus passes the 2D sampler, it used to
       The compiled shader would suddenly not compile. */
    /* Bilinear blending of four vertex colors with MilkDrop's weights
       (milkdropfs.cpp:4146-4160; same as BeatDrop in D3D9): vertex 0 x·y,
       1 (1−x)·y, 2 x·(1−y), 3 (1−x)·(1−y). x and y joining network
       Coming from SCREEN position and y ABOVE screen 1 — net `sy` at the top
       sets +1 on the line (plugin.cpp:1475-1490) — i.e. 0 top-right, 1 top-left,
       2 bottom-right, 3 bottom-left. `uv` is now the number of MilkDrop,
       0 ABOVE (inner buffers in MilkDrop direction, #580) — so y is here
       `1 − uv.y`. The location of the corners on the screen has not changed; in reference plotter
       was measured. */
    'vec3 hueAt(vec2 p){ float x = p.x; float y = 1.0 - p.y;' +
      ' return hue_corner[0] * x * y + hue_corner[1] * (1.0 - x) * y' +
      '+ hue_corner[2] * x * (1.0 - y) + hue_corner[3] * (1.0 - x) * (1.0 - y); }',
    'vec3 tex3D(sampler3D s, vec3 uv2){ return texture(s, uv2).xyz; }',
    'vec3 tex3D(sampler2D s, vec3 uv2){ return texture(s, uv2.xy).xyz; }',
    /* lum: MilkDrop's brightness assistant, 40.8% of presets are called.
       Weights are MilkDrop's own values. */
    'float lum(vec3 v){ return dot(v, vec3(0.32, 0.49, 0.29)); }',
    'float lum(vec4 v){ return dot(v.xyz, vec3(0.32, 0.49, 0.29)); }',
    'float lum(float v){ return v; }',
    /* lum(float2) ACTUALLY exists in the official preset package — "Aqua Lumens"
       lum(uv_orig) and lum(uv2*aspect.xy), "tiling the tube" lum(ret1.yx)
       writes. In HLSL, transition from narrow to wide vector is normally prohibited; fxc's
       In the old D3DX mode, it is filled with zeros and that's why these presets
       being compiled. We do the same: the blue component is considered 0.
       The alternative was for the entire preset to not work at all. */
    'float lum(vec2 v){ return dot(vec3(v, 0.0), vec3(0.32, 0.49, 0.29)); }',
    'vec3 mul(mat3 m, vec3 v){ return m * v; }',
    'vec3 mul(vec3 v, mat3 m){ return v * m; }',
    'vec2 mul(mat2 m, vec2 v){ return m * v; }',
    'vec2 mul(vec2 v, mat2 m){ return v * m; }',
    'vec4 mul(mat4 m, vec4 v){ return m * v; }',
    'vec4 mul(vec4 v, mat4 m){ return v * m; }',
    'float mul(float a, float b){ return a * b; }',
    'float mul(vec2 a, vec2 b){ return dot(a, b); }',
    'float mul(vec3 a, vec3 b){ return dot(a, b); }',
    'float mul(vec4 a, vec4 b){ return dot(a, b); }',
    /* HLSL matrix constructor fills in ROW order, GLSL in COLUMN order.
       Giving the same numbers in the same order would transpose the matrix: a rotation
       matrix rotates in the opposite direction, and you only see this when you look at the screen —
       The compiler doesn't say a word. 8.4% of presets set up matrix, this
       That's why constructors go through a separate function. */
    /* HLSL float2x3(r0, r1) takes two float3 ROWs; GLSL mat3x2 three vec2
       COLUMN. The transformation is done here. mul(m, float3) -> float2 both
       The call side never changes because it gives the same result. */
    'mat3x2 hmat2x3(vec3 r0, vec3 r1){ return mat3x2(vec2(r0.x, r1.x), vec2(r0.y, r1.y), vec2(r0.z, r1.z)); }',
    'mat2x3 hmat3x2(vec2 r0, vec2 r1, vec2 r2){ return mat2x3(vec3(r0.x, r1.x, r2.x), vec3(r0.y, r1.y, r2.y)); }',
    'vec2 mul(mat3x2 m, vec3 v){ return m * v; }',
    'vec3 mul(mat2x3 m, vec2 v){ return m * v; }',
    /* mul(vector, scalar) SCALAR PRODUCT IN HLSL. Equal width only
       `mul(uv-0.5, 1.0)` was not matching because there were overloads; interior
       It would also be wrong to fall into multiplication overload (vec2 expected,
       float would return). */
    'vec2 mul(vec2 a, float b){ return a * b; }',
    'vec3 mul(vec3 a, float b){ return a * b; }',
    'vec4 mul(vec4 a, float b){ return a * b; }',
    'vec2 mul(float a, vec2 b){ return a * b; }',
    'vec3 mul(float a, vec3 b){ return a * b; }',
    'vec4 mul(float a, vec4 b){ return a * b; }',

    /* BUILTIN NAMES: dot/all/any/cross/reflect reintroduced in GLSL
       cannot be defined ("Name of a built-in function cannot be redeclared as
       function" — trying to overload min/max may increase compilation rate by one
       had reduced it to 0% at once). Dialer calls to md* equivalents
       redirects, overloading is done here. */
    'float mdDot(float a, float b){ return a * b; }',
    'float mdDot(vec2 a, vec2 b){ return dot(a, b); }',
    'float mdDot(vec3 a, vec3 b){ return dot(a, b); }',
    'float mdDot(vec4 a, vec4 b){ return dot(a, b); }',
    'float mdDot(vec2 a, float b){ return dot(a, vec2(b)); }',
    'float mdDot(vec3 a, float b){ return dot(a, vec3(b)); }',
    'float mdDot(vec4 a, float b){ return dot(a, vec4(b)); }',
    'float mdDot(float a, vec2 b){ return dot(vec2(a), b); }',
    'float mdDot(float a, vec3 b){ return dot(vec3(a), b); }',
    'float mdDot(float a, vec4 b){ return dot(vec4(a), b); }',
    /* Different width: HLSL NIGHTERS the wide one (quietly). */
    'float mdDot(vec3 a, vec2 b){ return dot(a.xy, b); }',
    'float mdDot(vec2 a, vec3 b){ return dot(a, b.xy); }',
    'float mdDot(vec4 a, vec3 b){ return dot(a.xyz, b); }',
    'float mdDot(vec3 a, vec4 b){ return dot(a, b.xyz); }',
    'float mdDot(vec4 a, vec2 b){ return dot(a.xy, b); }',
    'float mdDot(vec2 a, vec4 b){ return dot(a, b.xy); }',

    /* In HLSL all/any works with ANY type and means "non-zero"
       is coming; GLSL's only get bvec. */
    'bool mdAll(bool a){ return a; }',
    'bool mdAll(float a){ return a != 0.0; }',
    'bool mdAll(vec2 v){ return v.x != 0.0 && v.y != 0.0; }',
    'bool mdAll(vec3 v){ return v.x != 0.0 && v.y != 0.0 && v.z != 0.0; }',
    'bool mdAll(vec4 v){ return v.x != 0.0 && v.y != 0.0 && v.z != 0.0 && v.w != 0.0; }',
    'bool mdAll(bvec2 v){ return v.x && v.y; }',
    'bool mdAll(bvec3 v){ return v.x && v.y && v.z; }',
    'bool mdAll(bvec4 v){ return v.x && v.y && v.z && v.w; }',
    'bool mdAny(bool a){ return a; }',
    'bool mdAny(float a){ return a != 0.0; }',
    'bool mdAny(vec2 v){ return v.x != 0.0 || v.y != 0.0; }',
    'bool mdAny(vec3 v){ return v.x != 0.0 || v.y != 0.0 || v.z != 0.0; }',
    'bool mdAny(vec4 v){ return v.x != 0.0 || v.y != 0.0 || v.z != 0.0 || v.w != 0.0; }',
    'bool mdAny(bvec2 v){ return v.x || v.y; }',
    'bool mdAny(bvec3 v){ return v.x || v.y || v.z; }',
    'bool mdAny(bvec4 v){ return v.x || v.y || v.z || v.w; }',

    'vec3 mdCross(vec3 a, vec3 b){ return cross(a, b); }',
    'vec3 mdCross(vec3 a, float b){ return cross(a, vec3(b)); }',
    'vec3 mdCross(float a, vec3 b){ return cross(vec3(a), b); }',
    'vec3 mdReflect(vec3 a, vec3 b){ return reflect(a, b); }',
    'vec3 mdReflect(vec3 a, float b){ return reflect(a, vec3(b)); }',
    'vec2 mdReflect(vec2 a, vec2 b){ return reflect(a, b); }',
    'vec2 mdReflect(vec2 a, float b){ return reflect(a, vec2(b)); }',
    'float mdReflect(float a, float b){ return reflect(a, b); }',

    /* log10 DOES NOT exist in GLSL — it is not built-in so it can be defined directly,
       There is no need for guidance. */
    'float log10(float x){ return log(x) * 0.4342944819; }',
    'vec2 log10(vec2 x){ return log(x) * 0.4342944819; }',
    'vec3 log10(vec3 x){ return log(x) * 0.4342944819; }',
    'vec4 log10(vec4 x){ return log(x) * 0.4342944819; }',
    'mat2 hmat2(float a, float b, float c, float d){ return mat2(a, c, b, d); }',
    'mat2 hmat2(vec2 r0, vec2 r1){ return mat2(r0.x, r1.x, r0.y, r1.y); }',
    'mat2 hmat2(vec4 v){ return mat2(v.x, v.z, v.y, v.w); }',
    'mat3 hmat3(float a, float b, float c, float d, float e, float f, float g, float h, float i){ return mat3(a, d, g, b, e, h, c, f, i); }',
    'mat3 hmat3(vec3 r0, vec3 r1, vec3 r2){ return mat3(r0.x, r1.x, r2.x, r0.y, r1.y, r2.y, r0.z, r1.z, r2.z); }',
    'mat4 hmat4(vec4 r0, vec4 r1, vec4 r2, vec4 r3){ return mat4(r0.x, r1.x, r2.x, r3.x, r0.y, r1.y, r2.y, r3.y, r0.z, r1.z, r2.z, r3.z, r0.w, r1.w, r2.w, r3.w); }',
    /* GetBlur*: Written like a function in MilkDrop, but actually separate
       are blurred copies — 71.3% of the corpus (7,379 presets; shader
       86.8% of those who carry it) want it. really
       three additional textures required; It's the drawing side's job to produce them, here
       they are only read. Scale/shift is turned back on with blurN_min/max. */
    /* BY COMPACING the blurry copy texture into the b1n/b1x range of the preset
       is being written; Here the same gap opens back. The scale is uniform, because
       This line, which reads with the transition that says, must use the same number:
       If we calculated the multiplier here, when "MilkDrop compatibility" was turned off, both of them would be
       They did not match each other, the blurry copy was read with dull brightness.

       It used to say `* blurN_max + blurN_min`. when b1n=0, b1x=1
       (default) gave the correct result, but the preset narrowed the range.
       He was taking back a number other than the one he had written. */
    'vec3 GetBlur1(vec2 u){ return texture(sampler_blur1, u).xyz * blur1_scale + blur1_min; }',
    'vec3 GetBlur2(vec2 u){ return texture(sampler_blur2, u).xyz * blur2_scale + blur2_min; }',
    'vec3 GetBlur3(vec2 u){ return texture(sampler_blur3, u).xyz * blur3_scale + blur3_min; }',
    'vec3 GetBlur0(vec2 u){ return texture(sampler_main, u).xyz; }',
    'vec3 GetPixel(vec2 u){ return texture(sampler_main, u).xyz; }',
    /* This five also takes the coordinate as float3 or scalar: presets
       It says GetPixel(GetBlur1(uv)+...) — because GetBlur1 returns float3
       The argument becomes float3 — and it says GetPixel(0.5). Both are ordinary
       HLSL: large vector TRIM, scalar SPREAD. No fabrication, HLSL's
       own conversion rules. */
    'vec3 GetBlur1(vec3 u){ return GetBlur1(u.xy); }',
    'vec3 GetBlur2(vec3 u){ return GetBlur2(u.xy); }',
    'vec3 GetBlur3(vec3 u){ return GetBlur3(u.xy); }',
    'vec3 GetBlur0(vec3 u){ return GetBlur0(u.xy); }',
    'vec3 GetPixel(vec3 u){ return GetPixel(u.xy); }',
    'vec3 GetBlur1(float u){ return GetBlur1(vec2(u, u)); }',
    'vec3 GetBlur2(float u){ return GetBlur2(vec2(u, u)); }',
    'vec3 GetBlur3(float u){ return GetBlur3(vec2(u, u)); }',
    'vec3 GetBlur0(float u){ return GetBlur0(vec2(u, u)); }',
    'vec3 GetPixel(float u){ return GetPixel(vec2(u, u)); }',
    /* HLSL silently TRIMS and SPREADS on assignment: `float3 c = tex2D(...)` float4
       reduces it to three, `float2 v = 0` spreads the zero to two. GLSL both
       doesn't, and the shader doesn't compile at all — the biggest two in the compile gate
       That was the error bucket.

       A small HLSL compiler to fix each case by extracting type from text
       It meant writing. No need: the type of the LEFT side of an assignment is already
       KNOWN from notification. It is not necessary to know the type of the right side, because
       The following overloads resolve it to the compiler. So type
       The conclusion belongs to GLSL, not us. */
    // HLSL reads the comparison as 0/1, GLSL does not: bool must also be wrapped
    /* HLSL freely switches between bool and number; GLSL ever
       It doesn't translate. Parameter/return conversions of preset functions are also
       uses these. */
    'bool toB(bool b){ return b; }',
    'bool toB(float x){ return x != 0.0; }',
    'bool toB(vec2 v){ return v.x != 0.0; }',
    'bool toB(vec3 v){ return v.x != 0.0; }',
    'bool toB(vec4 v){ return v.x != 0.0; }',
    'int toI(int i){ return i; }',
    'int toI(bool b){ return b ? 1 : 0; }',
    'int toI(float x){ return int(x); }',
    'int toI(vec2 v){ return int(v.x); }',
    'int toI(vec3 v){ return int(v.x); }',
    'int toI(vec4 v){ return int(v.x); }',
    'float toF(bool b){ return b ? 1.0 : 0.0; }',
    /* ROTATION MATRIX INSTEAD OF NUMBER. From real code: `ret.x -= rot_f3;`. HLSL
       When clipping the matrix to scalar it gets [0][0]. Matrices as `vec3[4]`
       declared (reason in translate: HLSL row indexing). */
    'float toF(vec3 m[4]){ return m[0].x; }',
    /* MULTIPLY BY THE ROTATION MATRIX. MilkDrop gives these `float4x3`: three rows
       rotation, the fourth is translation. `mul(vector, matrix)` dimension in HLSL
       When it doesn't fit, it TRIMS the matrix, so both vec2 and vec3 are valid.
       call — `mul(adjuv, rot_d2)` (adjuv float2) from actual code.
       Since the rows are arrays, multiplication is the row-by-row sum. */
    'vec3 mul(vec2 v, vec3 m[4]){ return v.x*m[0] + v.y*m[1]; }',
    'vec3 mul(vec3 v, vec3 m[4]){ return v.x*m[0] + v.y*m[1] + v.z*m[2]; }',
    'vec3 mul(vec4 v, vec3 m[4]){ return v.x*m[0] + v.y*m[1] + v.z*m[2] + v.w*m[3]; }',
    'float toF(int i){ return float(i); }',
    'vec2 toV2(bool b){ return vec2(b ? 1.0 : 0.0); }',
    'vec3 toV3(bool b){ return vec3(b ? 1.0 : 0.0); }',
    'vec4 toV4(bool b){ return vec4(b ? 1.0 : 0.0); }',
    'float toF(float x){ return x; }',
    'float toF(vec2 v){ return v.x; }',
    'float toF(vec3 v){ return v.x; }',
    'float toF(vec4 v){ return v.x; }',
    'vec2 toV2(float x){ return vec2(x); }',
    'vec2 toV2(vec2 v){ return v; }',
    'vec2 toV2(vec3 v){ return v.xy; }',
    'vec2 toV2(vec4 v){ return v.xy; }',
    'vec3 toV3(float x){ return vec3(x); }',
    'vec3 toV3(vec2 v){ return vec3(v, 0.0); }',
    'vec3 toV3(vec3 v){ return v; }',
    'vec3 toV3(vec4 v){ return v.xyz; }',
    'vec4 toV4(float x){ return vec4(x); }',
    'vec4 toV4(vec2 v){ return vec4(v, 0.0, 0.0); }',
    'vec4 toV4(vec3 v){ return vec4(v, 1.0); }',
    'vec4 toV4(vec4 v){ return v; }',
  ];

  /* THE NAMES WE PRODUCED. If the preset defines the same name itself, two definitions
     It conflicts and the shader doesn't compile at all. There are two different forms, both
     actually appeared in the corpus:

       `#define main sampler_pw_main` — the macro also calls our `void main()`
       opens, the result is "redefinition of a function" (9 stages);
       `float3 GetBlur0 (float2 uvi) {...}` — reinstall our preset helper
       defines, "function already has a body" (1 step).

     The solution is to change the name of the preset: it calls its own definition
     continues to use, so the intent of the preset is preserved. ours
     There would be no need to change them — the engine calls them from the code it generates. */
  const HELPER_NAMES = (function () {
    const set = new Set(['main', 'outColor']);
    for (const line of HELPERS) {
      const g = /^\s*\w+(?:\s*\[\s*\d*\s*\])?\s+([A-Za-z_]\w*)\s*\(/.exec(line);
      if (g) set.add(g[1]);
    }
    return set;
  })();

  /* Renames the DEFINITIONS of the preset that conflict with the names we generated.
     `renameShadowed` cannot do this: CALL with its pattern `(?!\s*\()`
     deliberately omits the format, whereas here it is exactly what needs to be changed
     definition in call form. */
  function collidingNames(text) {
    const out = [];
    const seen = new Set();
    /* Macro name: expansion is valid everywhere, even in the code we produce. */
    const mre = /^[ \t]*#[ \t]*define[ \t]+([A-Za-z_]\w*)/gm;
    let m;
    while ((m = mre.exec(text)) !== null) {
      if (HELPER_NAMES.has(m[1]) && !seen.has(m[1])) { seen.add(m[1]); out.push(m[1]); }
    }
    /* Function definition: only those that conflict with our helpers. */
    const fre = /\b(?:float|vec[234]|mat[234](?:x[234])?|void)\s+([A-Za-z_]\w*)\s*\([^()]*\)\s*\{/g;
    while ((m = fre.exec(text)) !== null) {
      if (HELPER_NAMES.has(m[1]) && !seen.has(m[1])) { seen.add(m[1]); out.push(m[1]); }
    }
    return out;
  }

  function renameColliding(s, names) {
    for (const name of names || []) {
      s = s.replace(new RegExp('\\b' + name + '\\b', 'g'), name + '_p');
    }
    return s;
  }

  /* Adds one to a function that HAS NO `return` in its body.

     From actual code: `float2 rsp (float2 uv_in) {\n}` — preset function
     He started writing and left it blank. The HLSL compiler does this with a warning.
     GLSL ES says "Function does not return a value" and closes the shader.
     It drops completely.

     Control is INTENTIONALLY narrow: "no returns". "Does it come back every way?"
     Solving the question requires a flow analysis, and the wrong answer is a working one.
     Adds rows to the shader. */
  function defaultReturns(text) {
    const re = /\b(float|vec[234]|mat[234](?:x[234])?)\s+([A-Za-z_]\w*)\s*\(([^()]*)\)\s*\{/g;
    let out = '';
    let last = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      let depth = 1;
      let i = re.lastIndex;
      for (; i < text.length && depth > 0; i++) {
        if (text[i] === '{') depth++;
        else if (text[i] === '}') depth--;
      }
      if (depth !== 0) break;                       // does not turn off: do not touch
      const body = text.slice(re.lastIndex, i - 1);
      re.lastIndex = i;
      if (/\breturn\b/.test(body)) continue;
      const zero = m[1] === 'float' ? '0.0' : m[1] + '(0.0)';
      out += text.slice(last, i - 1) + ' return ' + zero + '; ';
      last = i - 1;
    }
    return last ? out + text.slice(last) : text;
  }

  // Types of variables that MilkDrop gives to the shader and that the preset can write to
  const BUILTIN_TYPES = (function () {
    const m = new Map([
      ['ret', 'vec3'], ['uv', 'vec2'], ['uv_orig', 'vec2'],
      ['rad', 'float'], ['ang', 'float'],
    ]);
    for (let i = 1; i <= Q_COUNT; i++) m.set('q' + i, 'float');
    /* Uniforms provided by MilkDrop. Type inference without knowing these
       cannot work: vec4 of rand_frame in expression `uv*.3 + .01*rand_frame`
       If we do not know that it is, we cannot see that it needs to be narrowed. */
    for (const n of ['texsize', 'aspect', 'texsize_noise_lq', 'texsize_noise_mq',
      'texsize_noise_hq', 'texsize_noise_lq_lite', 'texsize_noisevol_lq',
      'texsize_noisevol_hq', 'rand_frame', 'roam_cos', 'roam_sin',
      'slow_roam_cos', 'slow_roam_sin', '_qa', '_qb', '_qc', '_qd',
      '_qe', '_qf', '_qg', '_qh', 'rand_preset']) m.set(n, 'vec4');
    for (const n of ['hue_shader', 'blur1_min', 'blur1_max',
      'blur2_min', 'blur2_max', 'blur3_min', 'blur3_max']) m.set(n, 'vec3');
    for (const n of ['time', 'fps', 'frame', 'progress', 'bass', 'mid', 'treb',
      'vol', 'bass_att', 'mid_att', 'treb_att', 'vol_att']) m.set(n, 'float');
    return m;
  })();

  /* The expression parser is in a separate file. Depends on script order in browser
     lazy solving to avoid: while this module is loading the other one is not yet
     may not be defined. */
  let _hl;
  function hl() {
    if (_hl !== undefined) return _hl;
    _hl = null;
    try {
      if (typeof window !== 'undefined' && window.SVMilkdropHLSL) _hl = window.SVMilkdropHLSL;
      else if (typeof require === 'function') _hl = require('./milkdrop-hlsl.js');
    } catch (e) { _hl = null; }
    return _hl;
  }

  const CAST = { float: 'toF', vec2: 'toV2', vec3: 'toV3', vec4: 'toV4' };

  /* It wraps the right side of each assignment into the type of the left side.

     When dividing into expressions, the parentheses depth is followed: `for (i=0; i<n; i++)`
     The semicolons inside are NOT statement breaks, and `i=0` there
     should not be wrapped. Curly brackets are also considered boundaries. */
  /* In the `if (x)` / `while (x)` condition HLSL accepts numbers (non-zero
     true), GLSL only takes bools. From real code: "funky illusions"
     `mask1 = ...; it says `if (mask1) { ... }` and GLSL says "boolean expression
     expected" and it doesn't compile the shader at all.

     If the type is UNKNOWN, it is left untouched: use a condition that is already bool with `!= 0.0`.
     wrapping would produce a new error. */
  function boolConds(s, types) {
    const re = /\b(if|while)\s*\(/g;
    let out = '';
    let last = 0;
    let m;
    const H = hl();
    if (!H) return s;
    while ((m = re.exec(s)) !== null) {
      let depth = 1;
      let i = re.lastIndex;
      for (; i < s.length && depth > 0; i++) {
        if (s[i] === '(') depth++;
        else if (s[i] === ')') depth--;
      }
      if (depth !== 0) break;
      const cond = s.slice(re.lastIndex, i - 1);
      let t = 'unknown';
      try { t = H.typeOf(H.parse(H.tokenize(cond)), types); } catch (e) { t = 'unknown'; }
      /* THE CONDITION IS ALSO Narrowed. Narrowing down to assignments and return only
         was being implemented; whereas HLSL's rules also apply inside the condition:
         `if (!first)` — first is a number, HLSL is comparing `!` to zero,
         GLSL "no operation '!' exists that takes an operand of type float"
         he says. This is also why conditions without wrapping (which are already bool)
         benefits, because the problem is IN the condition, not in the wrapping. */
      let fixed = cond;
      try { fixed = H.narrowExpr(cond, types); } catch (e) { fixed = cond; }
      if (t === 'bool' || t === 'unknown') {
        if (fixed === cond) { re.lastIndex = i; continue; }
        out += s.slice(last, m.index) + m[1] + ' (' + fixed + ')';
        last = i;
        re.lastIndex = i;
        continue;
      }
      out += s.slice(last, m.index) + m[1] + ' ((' + fixed + ') != 0.0)';
      last = i;
      re.lastIndex = i;
    }
    return last ? out + s.slice(last) : s;
  }

  function coerce(s, types) {
    const out = [];
    let depth = 0;
    let start = 0;
    /* LOCATION DEPENDENT SHADING.

       The table is constructed by pre-scanning all the text, i.e. the type of a name
       one for the entire text. But the preset has the same name again in the MIDDLE PLACE.
       can declare: "fractal descent" by declaring `float c;` in the external scope
       throws to it in the body, THEN reports `float2 c` in the body. a single
       Choosing a type spoiled one of the two sides — whichever I chose
       Let me choose, the measurement showed both.

       The idioms are already explored in order; from the MOMENT when the notification is seen
       is considered valid. The preceding idioms see the old type. */
    let live = types;
    /* BLOCK COVERAGE. Position dependent chart returns WHEN EXITTING the function
       If not taken, an auxiliary vernacular poisons the rest of the text:
       "fractal descent" uses `float2 c` in outer scope, a helper
       It also declares `float c` inside the function. Measured — rollback
       That's why 31 stages without it are broken, and it's all BEFORE
       was being compiled. Curly brackets add to the chart stack when opening, when closing
       is being withdrawn. */
    const kapsam = [];
    for (let i = 0; i <= s.length; i++) {
      const c = s[i];
      if (c === '(' || c === '[') depth++;
      else if (c === ')' || c === ']') depth--;
      const boundary = i === s.length || (depth === 0 && (c === ';' || c === '{' || c === '}'));
      if (!boundary) continue;
      const st = s.slice(start, i);
      out.push(fixStatement(st, live) + (i < s.length ? c : ''));
      /* MULTIPLE NOTIFICATION is also valid from the location.

         Previously, only the format `float x = ...` refreshed the table; whereas
         Presets have `float tmp, li;` written at the beginning of their functions. same name
         SEPARATE FUNCTIONS can be declared with separate types — from the actual code,
         three times in one preset: `float2 tmp`, `float tmp`, `float tmp`. beforehand
         The scanned chart has to keep a single type and curly brackets
         The last one is the last one because he sees all three at the same depth.
         was winning; The bodies of the other two were wrapped with the wrong type
         It was giving "dimension mismatch". 16 stages in the corpus.

         Here is the location based chart as it comes BEFORE notification usage
         gives the correct answer. */
      const dh = /^\s*(?:const\s+)?(float|vec2|vec3|vec4)\s+([\s\S]+)$/.exec(st);
      /* FUNCTION SIGNATURE is not a declaration: `float2 f(float2 x)` is also typed
         It looks similar, but `f` is not a variable. What separates you is your name
         followed by parenthesis — parenthesis on the first value (`c =
         rejecting (uv2-0.5)*2.0`) also broke single named declarations and
         measurement showed this as 33 decaying stages. */
      const imza = dh && (/^\s*[A-Za-z_]\w*\s*\(/.test(dh[2]) || /[{}]/.test(dh[2]));
      if (dh && !imza) {
        for (const one of splitTopCommas(dh[2])) {
          const nm = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*(?:=[\s\S]*)?$/.exec(one);
          if (!nm || live.get(nm[1]) === dh[1]) continue;
          if (live === types) live = new Map(types);
          live.set(nm[1], dh[1]);
        }
      }
      if (c === '{') {
        kapsam.push(live);
        live = new Map(live);
        /* FUNCTION PARAMETERS are written into the scope of that function.

           Preset can define the SAME NAME with two separate signatures; from real code
           (martin - massif central): `noise3(float3 uvi, float3 mod)` and
           `noise3(float2 uvi, float3 mod)`. `uvi` in pre-scanned chart
           only one type and the last one won, so the other
           Each `uvi` assignment in the body was being wrapped with the wrong type. block
           scope solves this naturally — as long as the parameters
           be included. */
        const fs = /([A-Za-z_]\w*)\s*\(([^()]*)\)\s*$/.exec(st);
        if (fs) {
          for (const p of fs[2].split(',')) {
            const pm = /^\s*(?:in|out|inout\s+)?(float|vec2|vec3|vec4)\s+([A-Za-z_]\w*)\s*$/.exec(p);
            if (pm) live.set(pm[2], pm[1]);
          }
        }
      } else if (c === '}') live = kapsam.length ? kapsam.pop() : types;
      start = i + 1;
    }
    return out.join('');
  }

  /* Divides from superordinate commas; contents in parentheses/square brackets
     The argument is separative and indivisible. */
  function splitTopCommas(text) {
    const out = [];
    let d = 0, last = 0;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (c === '(' || c === '[') d++;
      else if (c === ')' || c === ']') d--;
      else if (c === ',' && d === 0) { out.push(text.slice(last, i)); last = i + 1; }
    }
    out.push(text.slice(last));
    return out;
  }

  const DECL_HEAD = /^(\s*(?:float|int|bool|vec2|vec3|vec4|mat2|mat3|mat4|mat[234]x[234])\s+)([\s\S]*)$/;

  function fixStatement(st, types) {
    if (!st.trim() || /(^|\n)\s*#/.test(st)) return st;
    /* `const float k = 0.0;` should not be wrapped: GLSL
       He wants it to be a CONSTANT expression, `toF(...)` is a function call. */
    if (/^\s*const\b/.test(st)) return st;

    /* MULTIPLE DECLARATION AND ASSIGNMENT ARRAY WITH COMMA OPERATOR.

       `float3 ret = tex2D(sampler_main, uv).x, other = 1.0;` in HLSL
       valid: each declarator goes through implicit transformation on its own. here
       The whole phrase was looked at and when a superordinate comma was seen, it was not used at all.
       was not touched — getting it into a single wrapper like `toF(a, b)`
       That escape was correct, but incomplete because it produced an invalid call:
       In measurement, 221 stages were not compiled just for this reason.

       The best thing to do is to divide them and wrap each one separately. Type prefix in declarations
       It is temporarily stuck on the part because it determines the target type. */
    /* `return` is also narrowed. The restriction applied only to APPOINTMENTS;
       whereas HLSL's implicit rules also apply INSIDE the return statement:
       `return res * (res > 0.02);` uses bool as a number and GLSL
       It says "wrong operand types". Convert to return type (coerceUserReturns)
       It fixes the outer layer, the inside of the expression gets fixed here. */
    const rt = /^(\s*return\b)([\s\S]+)$/.exec(st);
    if (rt && rt[2].trim()) {
      const H = hl();
      if (!H) return st;
      return rt[1] + ' ' + H.narrowExpr(rt[2].trim(), types);
    }

    const parts = splitTopCommas(st);
    if (parts.length > 1) {
      const decl = DECL_HEAD.exec(st);
      if (decl) {
        const head = decl[1];
        const done = splitTopCommas(decl[2]).map((one) => {
          const fixed = fixStatement(head + one.trim(), types);
          return fixed.slice(head.length);
        });
        return head + done.join(', ');
      }
      /* COMMA OPERATOR if type is not present: `trad = q5, srad = sqrt(trad)`. Every assignment
         It finds its target type from the chart. */
      return parts.map((p) => fixStatement(p, types)).join(',');
    }
    // find parent assignment operator
    let d = 0;
    for (let i = 0; i < st.length; i++) {
      const c = st[i];
      if (c === '(' || c === '[') { d++; continue; }
      if (c === ')' || c === ']') { d--; continue; }
      if (c !== '=' || d !== 0) continue;
      if (st[i + 1] === '=') return st;                       // ==
      const p = st[i - 1];
      if (p === '=' || p === '!' || p === '<' || p === '>') return st;
      const compound = (p === '+' || p === '-' || p === '*' || p === '/');
      const lhsEnd = compound ? i - 1 : i;
      let lhs = st.slice(0, lhsEnd).trim();
      const rhs = st.slice(i + 1);
      if (!rhs.trim()) return st;
      /* THE LEFT SIDE SWIZZLE OF THE SCALE is thrown.

         In HLSL, the scalar also has a component: `float i; i.x *= k;` valid and
         It means `i *= k`. GLSL "field selection requires structure, vector,
         or interface block" it says. On the right side this is already in the collapse pass
         was resolving (`lum(ret).x`), not resolving on the left — because collapsing
         It only applies to expressions, not to the target of the assignment.

         Only ONE component is discarded: `i.xy = ...` two scalar components
         Writing means is also invalid in HLSL; It's wrong to fix it silently
         It produced images. */
      const head = st.slice(0, lhsEnd);
      const swz = /^(\s*)([A-Za-z_][A-Za-z0-9_]*)\s*\.\s*[xyzwrgba](\s*)$/.exec(head);
      if (swz && types.get(swz[2]) === 'float') {
        const yeni = swz[1] + swz[2] + swz[3];
        st = yeni + st.slice(lhsEnd);
        i -= head.length - yeni.length;
        lhs = swz[2];
      }
      const t = targetType(lhs, types);
      if (!t || !CAST[t]) return st;
      /* If there is a superordinate comma, leave it untouched. `trad = q5, srad = sqrt(trad)` a
         assignment STRING; getting it into a single wrapper is invalid like `toF(a, b)`
         was generating a call and those shaders were just because of that
         It wasn't compiling — it was an error I added. */
      if (hasTopComma(rhs)) return st;
      /* Type the right side first: HLSL has two different widths.
         It clips the vector silently, GLSL does not. This is what's left at the compile gate
         were the majority of errors and could not be resolved by text — which side
         Knowing that it is broad requires knowing the type of expression. */
      const H = hl();
      const body = H ? H.narrowExpr(rhs.trim(), types) : rhs.trim();
      return st.slice(0, i + 1) + ' ' + CAST[t] + '(' + body + ')';
    }
    return st;
  }

  /* Type of left side. If it is a notification, the type is already written; if not from the chart
     being looked after. Swizzle length narrows type: `ret.yz` vec2, `z.x` float
     — without this distinction the situation `z.x += vec3` could not be repaired.

     The left side is read from the END, not from the beginning: like `if (a==b) ret = 0.0;`
     In stems without curly brackets, the condition is placed at the beginning of the statement and
     A matching pattern did not capture these at all. */
  /* Are there any commas outside the parentheses in the expression? inside function calls
     Commas should not be counted, so depth is tracked. */
  function hasTopComma(text) {
    let d = 0;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (c === '(' || c === '[') d++;
      else if (c === ')' || c === ']') d--;
      else if (c === ',' && d === 0) return true;
    }
    return false;
  }

  function targetType(lhs, types) {
    /* ASSIGNMENT TO ARRAY ELEMENT. `vals[0] = Intrinisic(...)` — left side angular
       ends with parentheses and the pattern name below looks for it at the end, so there is no
       did not match: assignment passes without wrapping and vec3 to `float waltz[8]`
       It was written. The ELEMENT TYPE of the array is entered in the table with the key `[] <name>`
       enters — not an ordinary name, so it doesn't conflict with a variable of the same name. */
    /* Not the NOTIFICATION itself. `vec4 s[2] = { ... }` also has angular left side
       ends in parentheses, but there is no element to wrap there — the array
       ALL is assigned and `toV4(vec4[2](...))` is invalid GLSL. If it starts with type
       is notification. */
    const bildirim = /^\s*(?:const\s+)?(?:float|vec2|vec3|vec4|mat[234](?:x[234])?)\s/.test(lhs);
    const dizi = bildirim ? null
      : /(?:^|[^.\w])([A-Za-z_][A-Za-z0-9_]*)\s*\[[\s\S]*\]\s*$/.exec(lhs);
    if (dizi) return types.get('[] ' + dizi[1]) || null;
    const m = /((?:float|vec2|vec3|vec4)\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*(?:\.\s*([xyzwrgba]{1,4}))?\s*$/
      .exec(lhs);
    if (!m) return null;
    const base = m[1] ? m[1].trim() : types.get(m[2]);
    if (!base) return null;
    if (!m[3]) return base;
    return ['float', 'vec2', 'vec3', 'vec4'][m[3].length - 1];
  }

  // ------------------------------------------------------------------------------- translation

  /* `a % b` -> `mod(a, b)`.

     In GLSL ES % only exists for integers, everything is float here. at HLSL
     float is now normal; 6.6% of presets use (`if(frame%2==0)`
     etc.). It finds a plain regex operator but not OPERANDS: the one on the left
     It can be either `tex2D(a,b).x` or `(x+y)`. So it's a small browser
     He walks side to side balancing the brackets. */
  function modFix(s) {
    const ID = /[A-Za-z0-9_.]/;
    for (let guard = 0; guard < 500; guard++) {
      const i = s.indexOf('%');
      if (i < 0) break;
      /* The beginning of the left operand. One pass is not enough: `tex2D(s,uv).x` consists of three parts
         consists of (name, parenthesis, component) and in my first write the scan is in parenthesis
         stopped and split it down the middle — something like `tex2D(s,uv)mod(.x, ...)`
         was coming out. That's why it's looping UNTIL parentheses/name steps are EXHAUSTED.
         Additionally, % and * and / are combined with the same precedence and from the left; `b*c%d`
         It means (b*c)%d, not b*mod(c,d) — so the multiplication chain is also
         gathers towards the left. */
      let a = i - 1;
      for (;;) {
        while (a >= 0 && /\s/.test(s[a])) a--;
        if (a >= 0 && (s[a] === ')' || s[a] === ']')) {
          const close = s[a], open = close === ')' ? '(' : '[';
          let d = 0;
          while (a >= 0) {
            if (s[a] === close) d++;
            else if (s[a] === open) { d--; if (d === 0) break; }
            a--;
          }
          a--;
          continue;
        }
        if (a >= 0 && ID.test(s[a])) { while (a >= 0 && ID.test(s[a])) a--; continue; }
        // multiplication/division chain: one more operand taken from the left
        let k = a;
        while (k >= 0 && /\s/.test(s[k])) k--;
        if (k >= 0 && (s[k] === '*' || s[k] === '/')) { a = k - 1; continue; }
        break;
      }
      const left = s.slice(a + 1, i).trim();
      // end of right operand
      let b = i + 1;
      while (b < s.length && /\s/.test(s[b])) b++;
      if (s[b] === '-' || s[b] === '+') b++;
      if (s[b] === '(') {
        let d = 0;
        while (b < s.length) {
          if (s[b] === '(') d++;
          else if (s[b] === ')') { d--; if (d === 0) { b++; break; } }
          b++;
        }
      } else {
        while (b < s.length && ID.test(s[b])) b++;
        if (s[b] === '(') {
          let d = 0;
          while (b < s.length) {
            if (s[b] === '(') d++;
            else if (s[b] === ')') { d--; if (d === 0) { b++; break; } }
            b++;
          }
        }
      }
      const right = s.slice(i + 1, b).trim();
      // If one of the operands could not be read, delete the operator: rather than producing a broken mod()
      if (!left || !right) { s = s.slice(0, i) + ' ' + s.slice(i + 1); continue; }
      s = s.slice(0, a + 1) + 'mod(' + left + ', ' + right + ')' + s.slice(b);
    }
    return s;
  }

  /* Common text transformations: same to both global code and body
     must be implemented, otherwise the function definition and call will be in different languages.
     The assignment wrapper is NOT here: it is extracted from the two parts together
     Requires type chart. */
  /* Array initial value of HLSL: float4 samples[4] = { a,b,c,d, e,f,g,h, ... };
     GLSL ES 3.00 does not have this syntax; constructor required:
        vec4 samples[4] = vec4[4]( vec4(a,b,c,d), vec4(e,f,g,h), ... )
     HLSL allows PLAIN writing of the list — 16 for 4 float4
     scalar — and that's exactly how ORB presets are written. So drink if you have
     The curly brackets are removed and the list is regrouped according to the number of components.

     If the number does not match, the text is NOT touched: we leave a format we do not recognize in half.
     Translating gives a worse error than not translating at all. */
  function arrayInit(s) {
    const names = [];
    const re = /\b(float|vec2|vec3|vec4)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\[\s*(\d+)\s*\]\s*=\s*\{/g;
    let out = '';
    let last = 0;
    let m;
    while ((m = re.exec(s)) !== null) {
      // Count the pair of the opening curly brackets: it can also be a nested list.
      let depth = 1;
      let i = re.lastIndex;
      for (; i < s.length && depth > 0; i++) {
        if (s[i] === '{') depth++;
        else if (s[i] === '}') depth--;
      }
      if (depth !== 0) break; // not closed: do not touch
      const inner = s.slice(re.lastIndex, i - 1);
      const type = m[1];
      const count = Number(m[3]);
      const width = type === 'float' ? 1 : Number(type.slice(3));
      const items = inner.replace(/[{}]/g, ' ').split(',')
        .map((x) => x.trim()).filter((x) => x.length);
      if (items.length !== width * count) { re.lastIndex = i; continue; }
      const groups = [];
      for (let k = 0; k < count; k++) {
        const g = items.slice(k * width, (k + 1) * width);
        groups.push(width === 1 ? g[0] : type + '(' + g.join(', ') + ')');
      }
      out += s.slice(last, m.index) +
        type + ' ' + m[2] + '[' + count + '] = ' + type + '[' + count + '](' + groups.join(', ') + ')';
      last = i;
      re.lastIndex = i;
      names.push(m[2]);
    }
    s = last ? out + s.slice(last) : s;
    return names.length ? arrayIndex(s, names) : s;
  }

  /* Array index must be INTEGER in GLSL. Not in HLSL, and presets
     writes loop variable float: three presets of ORB
     It says `for(float i=0;i<4;i++) samples[i]`. Numbers are already float
     Since it is drawn, the index becomes float and the compiler writes "integer expression
     It gives "required".

     The plain integer constant is left untouched: it is both unnecessary and undeclared.
     itself (`samples[4] = ...`) should not be wrapped in that format. */
  /* Names of array declarations in the text.

     There has to be a separate pass: declaration BEFORE `shader_body`, usage
     It can be in the body and rewriteText is applied to both SEPARATELY. lonely
     Looking at arrayInit's own text didn't show the name at all in the ORB presets
     — The array was constructed correctly, its index remained float. */
  /* ---------------------------------------------------------------------
     OWN FUNCTIONS OF THE PRESET

     HLSL also does implicit conversion at the call site: parameter `float2 center`
     While writing `f(uv, 0.5, ...)` is valid, the scalar is propagated. extreme in GLSL
     Searching for download and not finding it. BIGGEST single bug bucket in the corpus
     this was it — a single template function (`uv_polar_logarithmic`) with 154 stages
     was dropping it.

     In built-ins, the solution was to add overloading; cannot be here, function
     It says preset. Fixing CALL PLACE instead: each argument
     It is translated to the declared parameter type with toF/toV2/toV3/toV4. same
     converters are also used for `return` because HLSL is there too
     converting ("function return is not matching type").
     --------------------------------------------------------------------- */
  /* bool and int are also here: HLSL `bool f(...) { return (x>1.0)*(x<7.0); }`
     accepts writing — multiplication is number, return is bool, and conversion is implicit. */
  const CONV = { float: 'toF', vec2: 'toV2', vec3: 'toV3', vec4: 'toV4', bool: 'toB', int: 'toI' };
  const FN_DEF = /\b(float|int|bool|vec2|vec3|vec4|mat2|mat3|mat4|mat[234]x[234])\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^()]*)\)\s*\{/g;
  const DECL_ARG = /^\s*(?:in|out|inout)?\s*(?:float|int|bool|vec2|vec3|vec4|mat2|mat3|mat4|mat[234]x[234]|sampler\w*)\s+[A-Za-z_]/;

  /* Extracts a signature table from function DEFINITIONS in the text. */
  function userFnSigs(text) {
    const sigs = new Map();
    FN_DEF.lastIndex = 0;
    let m;
    while ((m = FN_DEF.exec(text)) !== null) {
      const params = m[3].split(',').map((p) => p.trim()).filter(Boolean).map((p) => {
        const q = p.replace(/^(?:in|out|inout)\s+/, '');
        const t = /^([A-Za-z_][A-Za-z0-9_]*)\s+/.exec(q);
        return t ? t[1] : '';
      });
      /* If there is a parameter type that we do not know, we cannot access that function at all.
         not touched: wrong converter wrap silently wrong image
         gives, but not compiling is at least visible. */
      if (params.some((t) => !CONV[t])) continue;
      sigs.set(m[2], { ret: m[1], params: params });
    }
    return sigs;
  }

  /* Converts call arguments to parameter type. Before nested calls
     processing (recursion), the already wrapped argument is not touched a second time. */
  function coerceUserCalls(s, sigs) {
    if (!sigs || !sigs.size) return s;
    const IDCH = /[A-Za-z0-9_]/;
    let out = '';
    let i = 0;
    while (i < s.length) {
      if (!/[A-Za-z_]/.test(s[i])) { out += s[i]; i++; continue; }
      let j = i;
      while (j < s.length && IDCH.test(s[j])) j++;
      const name = s.slice(i, j);
      const sig = sigs.get(name);
      let k = j;
      while (k < s.length && /\s/.test(s[k])) k++;
      if (!sig || s[k] !== '(') { out += name; i = j; continue; }

      let d = 0, p = k, last = k + 1, closed = -1;
      const args = [];
      for (; p < s.length; p++) {
        const c = s[p];
        if (c === '(' || c === '[') d++;
        else if (c === ')' || c === ']') {
          d--;
          if (d === 0) { args.push(s.slice(last, p)); closed = p; break; }
        } else if (c === ',' && d === 1) { args.push(s.slice(last, p)); last = p + 1; }
      }
      if (closed < 0 || args.length !== sig.params.length) { out += name; i = j; continue; }
      // The definition itself: arguments are in the form "type name". It is not touched.
      if (args.some((a) => DECL_ARG.test(a))) { out += s.slice(i, closed + 1); i = closed + 1; continue; }

      const wrapped = args.map((a, n) => {
        const inner = coerceUserCalls(a, sigs).trim();
        const conv = CONV[sig.params[n]];
        if (!conv || !inner) return inner;
        if (inner.indexOf(conv + '(') === 0) return inner;
        return conv + '(' + inner + ')';
      });
      out += name + '(' + wrapped.join(', ') + ')';
      i = closed + 1;
    }
    return out;
  }

  /* Converts `return` statements to the declared return type of the function. */
  function coerceUserReturns(s, sigs) {
    if (!sigs || !sigs.size) return s;
    const edits = [];
    FN_DEF.lastIndex = 0;
    let m;
    while ((m = FN_DEF.exec(s)) !== null) {
      const sig = sigs.get(m[2]);
      const conv = sig && CONV[sig.ret];
      if (!conv) continue;
      const open = m.index + m[0].length - 1;   // body '{' position
      let d = 0, end = -1;
      for (let i = open; i < s.length; i++) {
        if (s[i] === '{') d++;
        else if (s[i] === '}') { d--; if (d === 0) { end = i; break; } }
      }
      if (end < 0) continue;
      const body = s.slice(open, end);
      const rr = /\breturn\b([^;]*);/g;
      let r;
      while ((r = rr.exec(body)) !== null) {
        const expr = r[1].trim();
        if (!expr || expr.indexOf(conv + '(') === 0) continue;
        edits.push({
          at: open + r.index,
          len: r[0].length,
          text: 'return ' + conv + '(' + expr + ');',
        });
      }
    }
    // Applying from end to end: previous edits do not shift positions.
    edits.sort((a, b) => b.at - a.at);
    for (const e of edits) s = s.slice(0, e.at) + e.text + s.slice(e.at + e.len);
    return s;
  }

  function arrayNames(text) {
    const out = [];
    const re = /\b(?:float|vec2|vec3|vec4)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\[\s*\d+\s*\]/g;
    let m;
    while ((m = re.exec(text)) !== null) if (out.indexOf(m[1]) < 0) out.push(m[1]);
    return out;
  }

  function arrayIndex(s, names) {
    for (const n of names) {
      const re = new RegExp('\\b' + n + '\\s*\\[', 'g');
      let out = '';
      let last = 0;
      let m;
      while ((m = re.exec(s)) !== null) {
        let depth = 1;
        let i = re.lastIndex;
        for (; i < s.length && depth > 0; i++) {
          if (s[i] === '[') depth++;
          else if (s[i] === ']') depth--;
        }
        if (depth !== 0) break;
        const idx = s.slice(re.lastIndex, i - 1).trim();
        if (/^\d+$/.test(idx) || /^int\s*\(/.test(idx)) { re.lastIndex = i; continue; }
        /* The index is being decimalized. `floatify` inside square brackets
           He omits it on purpose — so that `h[0]` is not corrupted. But the index is now
           It goes into `int(...)` and there it is replaced with the integer constant float.
           confusing: from real code `d[i+1]` -> `int(i+1)`, GLSL "no
           operation '+' exists ... and a right operand of type 'const int'".
           Since the plain numeric index has already been eliminated above, `h[0]`
           He never comes here. */
        out += s.slice(last, m.index) + n + '[int(' + floatifyLine(idx) + ')]';
        last = i;
        re.lastIndex = i;
      }
      if (last) s = out + s.slice(last);
    }
    return s;
  }

  function rewriteText(s) {
    /* 25.9% of presets declare their own texture variant
       (`sampler2D sampler_lichen;`). We already do this uniformly.
       we declare and non-uniform samplers are prohibited in GLSL — declaration
       Leaving it on made those presets completely uncompileable. */
    /* HLSL's `sampler_state { ... }` block: filter/wrap setting shader
       describes in the text. In GLSL, this corresponds to the texture object
       in itself; The block is thrown as is. */
    s = s.replace(/\bsampler\w*\s+sampler_[A-Za-z0-9_]+\s*=\s*sampler_state\s*\{[^}]*\}\s*;?/g, '');
    /* The name does not have to start with `sampler_`: `sampler MYSAMP;` from the actual code.
       Dropping notification Syntax error in GLSL. */
    s = s.replace(/\bsampler(2D|3D|CUBE)?\s+[A-Za-z_][A-Za-z0-9_]*\s*;/g, '');
    /* THE semicolon at the end of the body of `#define` is being removed.

       From actual code: `#define texx tex2D(sampler_manyfish,uv);` followed by
       `float3 add=texx;`. In HLSL the expansion gives `...);;` — extra blank
       idiom, harmless. In our case, the right side of the assignment is placed in the collapse wrapper.
       enters (`toV3(texx)`) and the semicolon remains INSIDE the parentheses:
       `toV3(tex2D(...););` — syntax error.

       Taking the semicolon from the body of the macro is correct in both uses:
       If used as an expression, the `;` in the call place already stands.

       THE ORDER IS IMPORTANT — it comes AFTER the texture notification cleanup. same preset
       It also says `#define smp sampler sampler_manyfish;`, so the notification
       itself is inside the macro. If the semicolon is placed before the above
       cleanup doesn't recognize it anymore and the word `sampler` leaks into the code. */
    s = s.replace(/^([ \t]*#[ \t]*define\b[^\n]*?);[ \t]*$/gm, '$1');
    // HLSL's `static` qualifier is a reserved word in GLSL (3%)
    s = s.replace(/\bstatic\b/g, ' ');
    /* Reserved words of GLSL ES. Presets because they are free in HLSL
       making these variable names: `float3 output = ...` from the actual code.
       Consistently changing the name is harmless, leaving it out breaks the compilation. */
    s = s.replace(RESERVED, function (w) { return w + '_v'; });
    /* Dropping the `const` qualifier. FIXED initial value of GLSL const
       He wants it to be an expression; Preset means you can easily place a uniform or
       comparison says: `const float sw = rand_preset.x >= .4;`. */
    s = s.replace(/\bconst\s+/g, '');
    /* MINUS OF THE ROTATION MATRIX is taken out of the product.

       From real code: `mul(sp, -rot_d2)`. Matrices as `vec3[4]`
       is declared (reasoning in translate) and an array's in GLSL
       no cons — no operator overloading, so by adding helper
       cannot be resolved. Since the product is LINEAR in the matrix, the sign is left out.
       Taking it gives exactly the same result. */
    s = s.replace(/\bmul\s*\(([^,()]+),\s*-\s*(rot_[A-Za-z0-9_]+)\s*\)/g, '(-mul($1, $2))')
      .replace(/\bmul\s*\(\s*-\s*(rot_[A-Za-z0-9_]+)\s*,([^,()]+)\)/g, '(-mul($1, $2))');
    // Matrix constructors BEFORE type mapping, otherwise float3x3( -> mat3(
    s = s.replace(/\bfloat2x3\s*\(/g, 'hmat2x3(')
      .replace(/\bfloat3x2\s*\(/g, 'hmat3x2(')
      .replace(/\bfloat2x2\s*\(/g, 'hmat2(')
      .replace(/\bfloat3x3\s*\(/g, 'hmat3(')
      .replace(/\bfloat4x4\s*\(/g, 'hmat4(')
      .replace(/\bhalf2x2\s*\(/g, 'hmat2(')
      .replace(/\bhalf3x3\s*\(/g, 'hmat3(')
      .replace(/\bhalf4x4\s*\(/g, 'hmat4(');
    /* The filter prefix is NOT stripped HERE. It used to be stripped and `sampler_pw_main`
       and `sampler_main` fall into the same uniform; 22.7% of the corpus is the same
       It read the texture with two different prefixes and got the same result in both.
       Now each spelling has its own uniform (see sampler in translate
       plan) and its own texture unit. */
    /* `int(x)` IS NOT A TYPE NAME, IT IS A CONVERSION. The following type mapping
       It converts `int` to `float` and makes this call to `float(x)` —
       so the clipping was disappearing completely. Measured: `retish[int(bass*...)]`
       The preset produces `retish[float(...)]` and GLSL produces "integer expression
       required"; 11 stages in the corpus were dropped just because of this.

       Its equivalent is not `int(` but `trunc(`: numbers everywhere in the engine are float and
       Inserting an integer type expression between lines like `float x = int(y)`
       (No implicit conversion in GLSL) would break it. `trunc` HLSL integer
       does the same thing as the transform — trims it toward zero — but float
       remains. The places used as indexes are already called `arrayIndex` as `int()`.
       It wraps with . */
    s = s.replace(/\bint\s*\(/g, 'trunc(');
    for (const t of TYPES) s = s.replace(new RegExp('\\b' + t[0] + '\\b', 'g'), t[1]);
    /* Presets sometimes write the name of the built-ins in lower case (`tex2d`).
       The HLSL compiler acknowledged this; 42 presets just for that reason
       It wasn't compiling. */
    s = s.replace(/\btex2d\b/g, 'tex2D')
      .replace(/\btex3d\b/g, 'tex3D')
      .replace(/\btex2dlod\b/g, 'tex2Dlod')
      .replace(/\btex2dbias\b/g, 'tex2Dbias')
      .replace(/\bgetblur([0-3])\b/gi, 'GetBlur$1')
      .replace(/\bgetpixel\b/gi, 'GetPixel');
    /* HLSL's matrix initial value with curly brackets: `float2x2 r = {a,b,c,d};`
       There is no such syntax in GLSL. Because it is written line by line
       goes to the hmat* constructor above. */
    s = s.replace(/\b(mat[234])\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*\{([^{}]*)\}/g,
      function (all, t, name, args) {
        return t + ' ' + name + ' = hmat' + t.slice(3) + '(' + args.trim().replace(/,\s*$/, '') + ')';
      });
    /* The same format exists in VECTORS: `float2 center = { 0.41, 0.5 };`.
       Besides the matrix rule, the fact that this is missing makes those lines syntax
       It left an error. No row/column issue in vector, constructor directly
       takes the same order. */
    s = s.replace(/\b(vec[234])\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*\{([^{}]*)\}/g,
      function (all, t, name, args) {
        return t + ' ' + name + ' = ' + t + '(' + args.trim().replace(/,\s*$/, '') + ')';
      });
    s = arrayInit(s);
    s = floatify(s);
    s = modFix(s);
    s = s.replace(/\bpow\s*\(/g, 'mdPow(');
    // The rationale is in the mdMin/mdMax block in HELPERS.
    s = s.replace(/\bmin\s*\(/g, 'mdMin(').replace(/\bmax\s*\(/g, 'mdMax(');
    /* Same reasoning: these names are also built-in and cannot be overloaded in GLSL.
       In all of them, HLSL spreads the scalar and narrows the wide vector. */
    s = s.replace(/\bdot\s*\(/g, 'mdDot(')
      .replace(/\ball\s*\(/g, 'mdAll(')
      .replace(/\bany\s*\(/g, 'mdAny(')
      .replace(/\bcross\s*\(/g, 'mdCross(')
      .replace(/\breflect\s*\(/g, 'mdReflect(');
    /* For `float4 c = tex2D(...)` I first tried two special rules: the right side
       Wrapping it with vec4, then pulling the type of the variable into vec3. both
       produced new error in compile gate — second one presets reading `c.zw`
       broke. After the following general assignment wrapper comes to both
       There is no need: `vec4 c = toV4(tex2D(...))` already works correctly.
       Removing the exception instead of adding it was the right move here. */

    return s;
  }

  /* Type chart from notifications. No scope discrimination — preset itself
     A local name in the function may shadow the same name in the body. a complete
     the parser would separate it; At worst there is a mistake here
     The wrapper is selected and that statement was not compiling anyway.

     THE TABLE SHOULD BE EXTRACTED IN TWO PARTS TOGETHER: the preset variable.
     It can be declared before `shader_body` and assigned in the body. separately
     When I looked, `ret1 = 0.0;` in the body remained untyped and could not be repaired. */
  function typesOf(text) {
    const types = new Map(BUILTIN_TYPES);
    /* Ad -> bildirildigi susulu parantez derinligi. Cakismada dis kapsam
       kazansin diye tutuluyor; gerekcesi asagida. */
    const depths = new Map();
    /* Residents are also counted in the outermost scope. If not counted, depth rule
       is not applied to them at all and is a locale name `uv` within the function,
       The type of the engine's own variables such as `ret`, `rad`
       It can change it ALL. */
    for (const k of BUILTIN_TYPES.keys()) depths.set(k, 0);
    /* Matrix declarations also enter the chart. If they don't enter `float2x2 rot`
       remains typeless, `mul(uv, rot)` also becomes typeless, and binary narrowing does not occur at all.
       not working: `mul(...) + GetBlur1(...)` statement in ORB presets
       It was going to GLSL as vec2 + vec3. */
    const dre = /\b(float|vec2|vec3|vec4|mat[234]x[234]|mat2|mat3|mat4)\s+/g;
    let dm;
    while ((dm = dre.exec(text)) !== null) {
      /* Read to the end of the notification and insert EVERY name separated by a comma into the chart.
         write Taking only the first name is possible in presets that say `float zv, zw;`
         It left the second one untyped and those lines were passed without repair. */
      /* Declaration depth: count opening and closing braces before this position. */
      let declDepth = 0;
      let parenDepth = 0;
      for (let k = 0; k < dm.index; k++) {
        const ch = text[k];
        if (ch === '{') declDepth++;
        else if (ch === '}') declDepth--;
        else if (ch === '(') parenDepth++;
        else if (ch === ')') parenDepth--;
      }
      if (declDepth < 0) declDepth = 0;
      /* The declaration IN PARENTHESES is a FUNCTION PARAMETER (or for
         title): stands outside the curly brackets in the text, so its depth
         It turns out 0 and acts like a global notification. In reality
         belongs INSIDE the function. If not corrected, a message saying `float2 f(float uv)`
         preset sets the general type of `uv` to float and EVERY `uv` in the body
         assignment was wrapped with toF and giving "dimension mismatch". */
      if (parenDepth > 0) declDepth += 1;
      let i = dre.lastIndex;
      let d = 0;
      const names = [];
      let cur = '';
      for (; i < text.length; i++) {
        const c = text[i];
        if (c === '(' || c === '[') d++;
        else if (c === ')' || c === ']') d--;
        if (d === 0 && (c === ',' || c === ';')) { names.push(cur); cur = ''; if (c === ';') break; continue; }
        /* If the END OF LINE does not end the list, it is skipped.

           Notification list can be wrapped; from real code:
             `float2 rs0, rs, rs1, dz, rsk, dz1, uv4,`
             ` Kugel1, Kugel2, Kugel3;`
           Stopping unconditionally at the end of the line left `Kugel1..3` WITHOUT TYPE and
           typeless operand is not collapsed: `(Kugel1+Kugel2+Kugel3)*.25 + ret2/4`
           It was going to GLSL as vec2 + vec3. 20 stages in the corpus.

           The stopping condition REMAINS, only collapsed: just after the comma
           The incoming line break (i.e. when `cur` is empty) is passed. Otherwise
           A line without a semicolon drags the browser to the end of the text.
           drags and was mistaken for a signature declaration like `float2 f(float2 x)`. */
        if (d === 0 && c === '\n' && !cur.trim() && names.length) continue;
        if (d === 0 && (c === '{' || c === '}' || c === '\n')) { names.push(cur); break; }
        cur += c;
      }
      for (const part of names) {
        const nm = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*(?:$|=|\[)/.exec(part);
        if (!nm) continue;
        /* If it is an array, it is NOT written to the chart.

           If the name `vec4 samples[4]` is saved as vec4, `samples[i]` will be a
           It is thought to be COMPONENT access, the result is float and collapse
           It deletes `.x` in `samples[i].x` by scalar swizzle. of ORB
           This is exactly how the three presets were broken down: `vec2(samples[i]*a,
           samples[i]*b)` gives eight components and "too many arguments"
           he said. Never knowing the type is better than knowing it here: unknown name
           It is not narrowed down and the expression remains as it is, in its correct form. */
        if (/^\s*[A-Za-z_][A-Za-z0-9_]*\s*\[/.test(part)) continue;
        /* In the conflict, the notification in the EXTERNAL scope wins.

           No full scope resolution, but curly bracket depth is a cheap option
           approach: name declared INSIDE a function, same name outside
           It should not overshadow what has been declared. "fractal descent" in external scope
           `float c;` is declared and used, also inside a helper function
           declares `float2 c`; outside assignment toV2 when the inside wins
           It was wrapped with and gave a size discrepancy.

           Measured: "last one wins" 99.9%, "first one wins" 99.4% — i.e.
           It is necessary to decide IN DEPTH, not in order. */
        const prevDepth = depths.get(nm[1]);
        if (prevDepth !== undefined && prevDepth < declDepth) continue;
        depths.set(nm[1], declDepth);
        types.set(nm[1], dm[1]);
      }
    }
    return types;
  }

  /* Moves the initial values in global declarations to the beginning of main.

     GLSL ES wants a global initial value to be a CONSTANT expression; if preset
     It says `float2 sunpos = float2(sin(time), 0);` — time is a uniform.
     The notification remains in place, the account is moved to main. */
  /* Name -> type of uniforms in PREAMBLE. It is read from the source that the list
     There is no need to hold it manually in a second place. */
  const UNIFORM_TYPES = (function () {
    const m = {};
    for (const line of PREAMBLE) {
      const g = /^uniform\s+(\w+)\s+(\w+)\s*;/.exec(line);
      if (g && g[1].indexOf('sampler') !== 0) m[g[2]] = g[1];
    }
    return m;
  })();

  /* Presets WRITE to the uniform.

     In MilkDrop, values such as rand_preset, hue_shader are fixed to the shader.
     comes, but HLSL releases the assignment to global and presets do this.
     uses: "Flowercraft" says hue_shader = (hue_shader*4.0)-2.8,
     "gimme color (Bubble Spinner Mix)" casts to rand_preset. uniform in GLSL
     read-only, assignment line was completely dropping compilation — preset at all
     It wasn't visible.

     Uniform's NAME IS NOT CHANGED: the engine binds them by name
     (getUniformLocation), if the name changes the value never arrives and the shader is compiled
     but draws it wrong — silent error. Instead the name in the body is a local
     It is replaced by a copy, and the copy is seeded from the uniform. uniform
     It remains as is, the assignment now goes to the local variable. */
  function aliasWrittenUniforms(texts) {
    const decls = [];
    const seed = [];
    const joined = texts.join('\n');
    for (const name of Object.keys(UNIFORM_TYPES)) {
      /* Appointment? `x = `, `x += `, `x.rgb = ` count; `x == `, `x >= `,
         `x != ` does not count — the preset that says comparison is much larger. */
      const write = new RegExp('\\b' + name + '\\b\\s*(?:\\.[xyzwrgba]+\\s*)?(?:[-+*/]?=)(?!=)');
      if (!write.test(joined)) continue;
      const local = name + '_w';
      decls.push(UNIFORM_TYPES[name] + ' ' + local + ';');
      seed.push('  ' + local + ' = ' + name + ';');
      const every = new RegExp('\\b' + name + '\\b', 'g');
      for (let i = 0; i < texts.length; i++) texts[i] = texts[i].replace(every, local);
    }
    return { decls, seed };
  }

  function hoistGlobals(text) {
    const decls = [];
    const prologue = [];
    let depth = 0;
    let paren = 0;
    let start = 0;
    /* Divides from superordinate commas. `float a = f(x,y), b = 2.0;` two SEPARATE
       notification; commas inside parentheses are argument separator, here
       If they are split, the expression splits in half. */
    const splitDeclarators = (s) => {
      const out = [];
      let d = 0, last = 0;
      for (let i = 0; i < s.length; i++) {
        const c = s[i];
        if (c === '(' || c === '[') d++;
        else if (c === ')' || c === ']') d--;
        else if (c === ',' && d === 0) { out.push(s.slice(last, i)); last = i + 1; }
      }
      out.push(s.slice(last));
      return out;
    };

    const flush = (chunk, end) => {
      const st = chunk.trim();
      if (!st) return;
      /* If the type list is kept narrow, the remaining declarations will be global in scope.
         It stays with the initial non-constant value and GLSL rejects it:
         `mat3x2 tst = hmat2x3(ts,t);` from real code. */
      const head = /^(float|int|bool|vec2|vec3|vec4|mat2|mat3|mat4|mat2x3|mat3x2|mat2x4|mat4x2|mat3x4|mat4x3)\s+([\s\S]+)$/
        .exec(st);
      if (depth !== 0 || end !== ';' || !head) {
        decls.push(st + (end || ''));
        return;
      }
      const type = head[1];
      const parts = splitDeclarators(head[2]);
      const made = [];
      for (const p of parts) {
        const one = p.trim();
        if (!one) continue;
        /* Array declaration (`arr[4] = ...`) is left as is: name
           Splitting destroys the index, hoist is not required. */
        const dm = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([\s\S]+)$/.exec(one);
        if (dm) { made.push({ name: dm[1], init: dm[2].trim() }); continue; }
        const nm = /^([A-Za-z_][A-Za-z0-9_]*)$/.exec(one);
        if (nm) { made.push({ name: nm[1], init: '' }); continue; }
        made.length = 0;               // form we do not recognize: touch
        break;
      }
      if (!made.length) { decls.push(st + (end || '')); return; }
      /* IF MULTIPLE DECLARATIONS ARE NOT PASTED: in the past, only the first name was declared,
         the rest was assigned to the prologue — `float a = 1.0, b = q1;`
         It was making b an "undeclared identifier". */
      for (const v of made) {
        decls.push(type + ' ' + v.name + ';');
        if (v.init) prologue.push('  ' + v.name + ' = ' + v.init + ';');
      }
    };
    for (let i = 0; i <= text.length; i++) {
      const c = text[i];
      if (c === '(' || c === '[') paren++;
      else if (c === ')' || c === ']') paren--;
      else if (c === '{') { depth++; continue; }
      else if (c === '}') { depth--; }
      /* THE PREPROCESSOR LINE IS A PIECE OF ITSELF.

         `#define` does not end with a semicolon, so the browser uses it as a
         It was adding to the same track as the NEXT notification. compound piece now
         It doesn't fit the "starts with type" pattern and the notification is NOT hoisted:
         from real code `#define sat saturate` + `static const float2 pix =
         texsize.zw;` — the two combined together make `pix` uniform in global scope
         It remains with an initial value that reads and GLSL "global variable initializers
         "must be constant expressions," he says. There are exactly 19 stages in the corpus.
         That's why it was falling.

         The end of a line is also considered a boundary; If the track starts with `#`. */
      const preproc = paren === 0 && depth === 0 && c === '\n' &&
        text.slice(start, i).trim().charAt(0) === '#';
      const boundary = i === text.length || preproc ||
        (paren === 0 && depth === 0 && c === ';') ||
        (paren === 0 && depth === 0 && c === '}');
      if (!boundary) continue;
      flush(text.slice(start, i), c);
      start = i + 1;
    }
    return { decls: decls.join('\n'), prologue };
  }

  // For tests and single-threaded use: transform, then wrap assignments
  function rewrite(s) {
    let t = rewriteText(s);
    t = renameShadowed(t, shadowedNames(t));
    return coerce(t, typesOf(t));
  }

  /* Converts a MilkDrop shader to a full GLSL ES 3.00 fragment shader.

     If the returned `hard` is not empty, the shader should NOT be run. If `soft` is not empty
     it runs but there is something about in it; calling it to the user
     He knows so he can say it. `extraSamplers` in the drawing side "also named
     tie a tissue,” he says. */
  function translate(src, opts) {
    const o = opts || {};
    const hard = [];
    const soft = [];
    const extraSamplers = [];
    const raw = String(src || '');
    if (!raw.trim()) return { glsl: '', hard, soft, extraSamplers, empty: true };

    const clean = stripComments(raw);
    const parts = split(clean);
    if (!parts.body.trim() && !parts.globals.trim()) {
      return { glsl: '', hard, soft, extraSamplers, empty: true };
    }

    const all = parts.globals + '\n' + parts.body;

    /* GLSL ES 3.00's preprocessor includes #if / #ifdef / #else / #endif / #define
       It already supports it and these are the ones used in the corpus. Back to #include
       It remains: he wants another file, we don't have that file. */
    if (/^\s*#\s*include/m.test(all)) hard.push('#include');

    /* Unknown textures: preset wants its own image file and those files are
       It does NOT come in preset packages (not a single image in the corpus). Shader
       instead of not running at all, the noise texture is connected: the preset
       blur chain, color math driven by q and every remaining line
       continues to work. Pattern wrong, structure right — and that's in 'soft'
       It is visible because it is written. */
    /* Rotation matrices used by the preset. Not all, but those who passed alone
       is reported (justification is in place). */
    const rotUniforms = [];
    const rotSeen = new Set();
    const rotRe = /\brot_(?:s|d|f|vf|uf|rand)[1-4]\b/g;
    let rm;
    while ((rm = rotRe.exec(all)) !== null) {
      if (rotSeen.has(rm[0])) continue;
      rotSeen.add(rm[0]);
      rotUniforms.push(rm[0]);
    }
    /* Spin speeds not measured from MilkDrop's source, by class
       approximated; That's why it stays on 'soft'. */
    if (rotUniforms.length) soft.push('Approximate rotation matrix: ' + rotUniforms.join(', '));

    /* SAMPLER PLAN — each SPELL gets its own uniform, not its canonical name.

       MilkDrop creates the same texture with different names with different filter/wrap settings.
       offers: `sampler_fw_main` filtered+recursive, `sampler_pc_main`
       point+interlocked. Previously prefix is stripped and all into ONE uniform
       was connecting.

       The measurement showed how large this was: **22.7%** of the corpus
       reading the same texture with DIFFERENT presets — so those presets are two separate
       He wrote the sample and got the same result in both cases. alone
       `sampler_pw_main` occurs in 6,310 places and is point-sampled.
       he wanted; It was given filtered.

       Measured upper limit: one preset requires at most SIX discrete units
       (three out of 10,332 presets). 0–9 fixed units of built-ins,
       10–15 remain here; WebGL2's minimum warranty of 16 units
       It fits perfectly. The drawing side still asks for the limit at runtime.
       If it exceeds it, it falls into the canonical unit. */
    const samplerPlan = [];
    const planSeen = new Set();
    const userSeen = new Set();
    const re = /\bsampler_[A-Za-z0-9_]+/g;
    let m;
    while ((m = re.exec(all)) !== null) {
      const name = m[0];
      if (planSeen.has(name)) continue;
      planSeen.add(name);
      const canon = canonSampler(name);
      const user = KNOWN_SAMPLERS.indexOf(canon) < 0;
      /* Unknown textures: preset wants its own image file. User
         If it doesn't show a texture pack, noise is bound instead — shader
         instead of not running at all, because the preset's blur chain is driven by q
         color math and every remaining line continues to work.
         The pattern is wrong, the structure is right—and that's because it's written in 'soft'
         appears. */
      if (user && !userSeen.has(canon)) {
        userSeen.add(canon);
        soft.push('Noise substituted for texture: ' + canon);
        extraSamplers.push(canon);
      }
      const pm = SAMPLER_PREFIX.exec(name);
      // Built-in without prefix: uses its own fixed unit, does not enter the plan.
      if (!pm && !user) continue;
      samplerPlan.push({
        name,
        canon,
        /* The first letter of the prefix is filter (p=point, f=filtered), the second is wrapping
           (w=repeat, c=locked). If there is no prefix, MilkDrop's default is:
           filtered + repeated. */
        filter: pm ? (pm[1][0] === 'p' ? 'nearest' : 'linear') : 'linear',
        wrap: pm ? (pm[1][1] === 'w' ? 'repeat' : 'clamp') : 'repeat',
        user,
      });
    }

    /* SIZE OF USER TEXTURE (`texsize_<name>`).

       MilkDrop binds its own line to the preset; Presets are also fully
       it says like this — from actual code:
         `float4 texsize_lichen;   // auto-binds; .xy = (w,h); .zw = (1/w,1/h)`

       In our case, this line remained an ordinary global, that is, its value was ZERO.
       Measured: `texsize_lichen` in 74 places in the corpus, ~180 total users
       There is texture size reading. A dividing by zero or scaling by zero
       preset doesn't give errors, it draws incorrectly silently — compile measurement also does this
       can't see it, because the notification is valid GLSL.

       The preset's own declaration is deleted and replaced with uniform: if it remains
       There would be a global overshadowing the uniform and the value would still remain zero. */
    const texSizeNames = [];
    for (const p of samplerPlan) {
      if (!p.user) continue;
      const nm = 'texsize_' + p.canon.slice('sampler_'.length);
      if (texSizeNames.indexOf(nm) >= 0) continue;
      if (!new RegExp('\\b' + nm + '\\b').test(all)) continue;
      texSizeNames.push(nm);
    }

    const pair = [parts.globals ? rewriteText(parts.globals) : '', rewriteText(parts.body)];
    if (texSizeNames.length) {
      const dropDecl = new RegExp(
        '\\b(?:vec4|vec3|vec2|float)\\s+(?:' + texSizeNames.join('|') + ')\\s*;', 'g');
      pair[0] = pair[0].replace(dropDecl, '');
      pair[1] = pair[1].replace(dropDecl, '');
    }
    /* Array indexes are wrapped knowing two parts TOGETHER: declaration
       In globals, usage can be in the body. What is already wrapped up again
       not wrapped (arrayIndex `int(` does not touch if seen). */
    /* Shadowed established names are found by scanning TWO SECTIONS TOGETHER:
       The notification can be in globals, the usage can be in the body. Decision per episode
       When given, the declaration in globals changes and the usage in the body is the same.
       remains and the name becomes "undeclared identifier" — the measurement changes this to 50 new
       showed it as an error. */
    /* Preset definitions (macro or function) that CONFLICT with the names we generate
       being renamed; The justification for `collidingNames` is spot on. two parts
       crawling together: description in globals, usage in body. */
    const collide = collidingNames(pair[0] + '\n' + pair[1]);
    if (collide.length) {
      pair[0] = renameColliding(pair[0], collide);
      pair[1] = renameColliding(pair[1], collide);
    }
    // Return is added to preset functions whose body is left empty.
    pair[0] = defaultReturns(pair[0]);
    pair[1] = defaultReturns(pair[1]);
    const shadow = shadowedNames(pair[0] + '\n' + pair[1]);
    if (shadow.length) {
      pair[0] = renameShadowed(pair[0], shadow);
      pair[1] = renameShadowed(pair[1], shadow);
    }
    /* Signatures of preset functions are also collected in TWO SECTIONS:
       definition in globals, call in body. */
    const sigs = userFnSigs(pair[0] + '\n' + pair[1]);
    if (sigs.size) {
      pair[0] = coerceUserReturns(coerceUserCalls(pair[0], sigs), sigs);
      pair[1] = coerceUserReturns(coerceUserCalls(pair[1], sigs), sigs);
    }
    /* VECTOR COMPONENT also requires integer index. `retish[i]` `i` in HLSL
       float works though, not in GLSL — and it's not an ARRAY,
       a vec3. Vector/matrix names are also included next to the array names;
       Since `arrayIndex` is numeric and does not touch the index which is already `int(`
       Normal usage such as `ret.x` is not affected. */
    const vecNames = [];
    for (const [k, v] of typesOf(pair[0] + '\n' + pair[1])) {
      if (/^(?:vec[234]|mat[234](?:x[234])?)$/.test(v) && !BUILTIN_TYPES.has(k)) vecNames.push(k);
    }
    const arrays = arrayNames(pair[0] + '\n' + pair[1]).concat(vecNames);
    if (arrays.length) {
      pair[0] = arrayIndex(pair[0], arrays);
      pair[1] = arrayIndex(pair[1], arrays);
    }
    const alias = aliasWrittenUniforms(pair);
    const gRaw = pair[0];
    const bRaw = pair[1];
    const types = typesOf(gRaw + '\n' + bRaw);
    /* The conflict is based on the declaration of the EXTERNAL section: the body renames the same name.
       If he declares it, coerce already makes it valid from where he sees it.
       The body's win in the previously scanned chart means the PREVIOUS score on the body.
       It was wrapping assignments with the wrong type. */
    if (gRaw) for (const [k, v] of typesOf(gRaw)) if (!BUILTIN_TYPES.has(k)) types.set(k, v);
    /* The type of the nickname is entered into the table manually: its declaration is not in the text but `mid`
       It's sitting inside, so typesOf can't see it. If you don't see it, your assignment is right.
       side is not clipped and `rand_preset_w = vec4(...)` "dimension mismatch"
       gives — hitting the next error while solving the uniform error. */
    for (const d of alias.decls) {
      const g = /^(\w+)\s+(\w+);$/.exec(d);
      if (g) types.set(g[2], g[1]);
    }
    /* User texture dimensions are also entered into the chart manually:
       We just deleted them, so typesOf can't see them. if he doesn't see
       There is no narrowing in an expression like `uv * texsize_lichen.zw`. */
    for (const n of texSizeNames) types.set(n, 'vec4');
    /* The RETURN TYPE of the preset's own functions is also included in the table,
       with the switch `fn <name>` — not an ordinary name, or a name of the same name
       would conflict with the variable. If type inference doesn't know these, `if (inside(x))`
       In a condition like this, you can't see that the return is a number and don't narrow it down.
       It is not done. */
    for (const [name, sig] of sigs) types.set('fn ' + name, sig.ret);
    /* ROTATION MATRICES enter type inference as MATRIX. Notifications
       `vec3 rot_d2[4]` — HLSL's `float4x3`, i.e. three columns and four rows.
       If it is not in the table, `mul(adjuv, rot_d2)` remains untyped and the result is vec3.
       does not appear to be the case: `mul(...)*aspect.xy` is passed uncollapsed. */
    for (const n of rotUniforms) types.set(n, 'mat3x4');
    /* The ELEMENT TYPE of the arrays is entered with the key `[] <name>`; `targetType`
       This solves the assignment to an array element. The name ITSELF to the chart
       not included — reason in `typesOf`: `samples[i]` is a component
       was thought to have access. */
    {
      const dre2 = /\b(float|vec2|vec3|vec4)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\[\s*\d+\s*\]/g;
      let am;
      while ((am = dre2.exec(gRaw + '\n' + bRaw)) !== null) types.set('[] ' + am[2], am[1]);
    }
    const hoisted = gRaw ? hoistGlobals(boolConds(coerce(gRaw, types), types)) : { decls: '', prologue: [] };
    const body = boolConds(coerce(bRaw, types), types);

    /* The inputs of the two stages are NOT the SAME and mixing is silently wrong
       gives the image:

       drawing on the warp network. `uv` is the DISTORTED coordinate of the node,
             `uv_orig` intact, interpolated from node at rad/ang
             is coming. Recalculating these from uv in fragment shader
             would be to ignore the degradation.
       comp fullscreen quadrant. There rad/ang over two triangles
             not amenable to interpolation (radius is non-linear), so
             It is calculated per pixel. */
    const stage = o.stage === 'warp' ? 'warp' : 'comp';
    /* Per-node alpha of the `vBlend` PRESET PASS (#560, item 4).
       MilkDrop overlaps two presets on the same network during migration.
       draws it and determines which alpha will appear at which pixel.
       says. 1 when there is no transition, so the output is completely opaque.

       There are two phases: warp from the network, comp from the nodes of the same network.
       is taking. But putting it in warp would leave the transition incomplete — merge
       The preset containing the shader (85%) would still be cut hard. */
    const ins = stage === 'warp'
      ? ['in vec2 vUV;', 'in vec2 vUVOrig;', 'in float vRad;', 'in float vAng;',
        'in float vBlend;', '']
      : ['in vec2 vUV;', 'in float vBlend;', ''];
    /* Each spelling in the plan is declared as its own uniform. residents
       Unprefixed versions are already available in PREAMBLE; Here only derivatives and
       user textures appear. */
    const decl = samplerPlan
      .map((p) => 'uniform ' + (VOLUME_SAMPLERS.indexOf(p.canon) >= 0 ? 'sampler3D' : 'sampler2D') +
        ' ' + p.name + ';')
      .concat(texSizeNames.map((n) => 'uniform vec4 ' + n + ';'));
    /* ROTATION Matrices (rot_s/d/f/vf/uf/rand 1..4).

       MilkDrop gives them as `float4x3`: three rows one rotation
       matrix, the fourth row is a random offset. Presets are almost
       it just reads as a LINE — a soft changing string like `rot_d1[1].x`
       as a source of random numbers.

       That's why `vec3[4]` is declared and not a matrix: in GLSL `m[i]` is a
       It gives COLUMN, in HLSL it gives row. Declaring mat3x4 would compile the shader
       but `[1].x` reads another component and does not error — silently false
       image. Indexing in array format is exactly the same as HLSL.

       Only USED names are reported: reporting all twenty-four
       96 vec3 means uniform and is at the lower limit of WebGL2 (224 vectors)
       getting dangerously close — NOTHING on a low-end GPU
       The preset would not compile. */
    const rotDecl = rotUniforms.map((n) => 'uniform vec3 ' + n + '[4];');
    const head = PREAMBLE
      .concat(ins)
      .concat(decl, decl.length ? [''] : [])
      .concat(rotDecl, rotDecl.length ? [''] : [])
      .concat(globalDecls(), HELPERS, ['']);
    const mid = alias.decls.concat(alias.decls.length ? [''] : [])
      .concat(hoisted.decls ? hoisted.decls.split('\n').concat(['']) : []);
    const main = ['void main() {']
      .concat(qAssigns(), stage === 'warp' ? [
        '  uv = vUV;',
        '  uv_orig = vUVOrig;',
        '  rad = vRad;',
        '  ang = vAng;',
        '  hue_shader = hueAt(uv);',
        '  ret = vec3(0.0);',
        '',
      ] : [
        '  uv = vUV;',
        '  uv_orig = vUV;',
      ].concat(o.acc ? [
        /* Values in MilkDrop's aggregation network (#580; plugin.cpp,
           UvToMathSpace): p = (2u − 1, 2v − 1) × (aspX, aspY);
           rad = |p| / |(aspX, aspY)| — 1 at corners; ang = tane2(py, px)
           In the range 0..2π, aspect scaled. rad in warp network (vRad, vAng)
           NOT normalized and ang −π..π — the two phases are also different in MilkDrop.
           There was no divisor in the previous formula (1.15 in the corner on widescreen), ang
           was aspectless and −π..π; 1,276 compositing shaders in the corpus
           It reads rad or ang. The direction of v (0 or 1 at the top) is distinct and clear
           one question: ang's sign is attached to it. */
        '  { vec2 p = (uv * 2.0 - 1.0) * aspect.xy;',
        '    rad = length(p) / length(aspect.xy);',
        '    ang = atan(p.y, p.x);',
        '    if (ang < 0.0) ang += 6.2831853071796; }',
      ] : [
        /* rad/ang Polar coordinate relative to the center in MilkDrop. aspect
           correction is applied, otherwise the circles will become ellipses on the wide screen.
           Old formula with harmony off. */
        '  rad = length((uv - 0.5) * aspect.xy) * 2.0;',
        '  ang = atan(uv.y - 0.5, uv.x - 0.5);',
      ]).concat([
        '  hue_shader = hueAt(uv);',
        '  ret = vec3(0.0);',
        '',
      ]))
      // global initial values of the preset: uniform here so they can be read
      /* Uniform copies must be seeded first of all: both the preset itself
         Both the globals and the body can read them. */
      .concat(alias.seed, alias.seed.length ? [''] : [])
      .concat(hoisted.prologue, hoisted.prologue.length ? [''] : [])
      .concat(body.split('\n').map((l) => '  ' + l))
      .concat(['', /* The output is TRIMMED. MilkDrop's buffers are integers and range from 0..1
         is getting enough; presets rely on this saturation to create lines like `ret *= 5`
         writes. In our case, when the buffer switches to half floating point, that satisfaction disappears.
         removed and the values grow indefinitely in the feedback loop and
         drowned in one color. Clipping while preserving the fine pitch of floating point
         It prevents overflow. */
      /* ALFA comes from node, not constant 1: two in preset pass
         preset is drawn on the same target and its mixture is this alpha
         continues. When there is no transition, all nodes carry 1, so the result is
         exactly the same as before. */
      '  outColor = vec4(clamp(ret, 0.0, 1.0), vBlend);', '}']);

    return {
      glsl: head.concat(mid, main).join('\n'),
      hard,
      soft,
      /* `extraSamplers` For notification purposes ONLY: which user textures
         says it is requested (panel note, metering counter). Binding completely
         via `samplerPlan` — same textures there with `user: true`
         It already exists, with spellings and filtering settings. both
         If it had been binding, it would have remained unclear which one was authorized. */
      extraSamplers,
      samplerPlan,
      texSizeNames,
      rotUniforms,
      empty: false,
      stage: stage,
    };
  }

  const api = {
    translate, stripComments, split, bodyOf, floatify, canonSampler,
    rewrite, KNOWN_SAMPLERS,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.SVMilkdropShader = api;
})();
