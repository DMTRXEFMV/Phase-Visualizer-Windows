/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* MilkDrop engine — warp mesh, preset shaders, blur chain and compositing.

   src/shared/milkdrop.js runs the preset LANGUAGE, src/shared/milkdrop-shader.js
   converts preset SHADERS to GLSL; here two are real pixels
   is transforming.

   Frame order of MilkDrop — order matters, same preset in another row
   looks completely different:

     1. `per_frame` runs once: framewide movement (zoom, rot, warp, dx...).
     2. `per_pixel` runs on EVERY NODE of the warp network; previous node
        The square determines what to sample.
     3. WARP TRANSITION: the previous frame is passed through this distorted network. Preset is a warp
        If it carries the shader, the color comes from there; fixed path only
        Applies decay.
     4. The waveform and plots go on top of this buffer.
     5. BLUR CHAIN: three stages of blur copy are produced from the buffer.
     6. COMP PASS: full screen. If there is a preset comp shader, use that to create the final image.
        determines; Otherwise the fixed path applies gamma, brightness and video echo.

   The "flow" of the image comes from the feedback in step 3: each frame
   It's a slightly distorted version of the previous one, and the distortion accumulates. So two textures
   switching between (ping-pong) — reading from one texture and returning to the same texture
   Writing is undefined behavior.

   WHY BLUR CHAIN IS A SEPARATE COST: 71.3% of the corpus is `GetBlur1..3`
   calling. These are not functions, they are individually blurred TEXTURES.
   When they are not connected, the shader compiles without errors but samples black —
   In other words, the preset appears to be "working" but gives a completely different appearance. */
(function () {
  /* Reference frame rate used by MilkDrop presets. Per-frame values such as decay are scaled against this rate. */
  const REF_FPS = 30;

  /* Frequency of the warp network. MilkDrop's default is 32x24, "high quality"
     setting 48x36. When the network is sparse, distortion is linear between nodes.
     is filled by interpolation and appears angular in curved warps.
     64x48 fixes this noticeably; cost per_pixel
     increasing by the number of nodes. */
  const MESH_X_DEFAULT = 64;
  const MESH_Y_DEFAULT = 48;
  // MilkDrop's never-assigned `m_fRandStart[4]` (phase of hue color, #580)
  const HUE_RAND_START = [0, 0, 0, 0];
  /* Network frequencies that may come from the setting. MilkDrop also has its own list
     Like this: aspect ratio 4:3 is fixed, only density changes. */
  const MESH_STEPS = [24, 32, 48, 64, 96, 128];
  /* per node: aPos(2) aUV(2) aUVOrig(2) aRad(1) aAng(1) aBlend(1)
     `aBlend` per-node alpha of preset pass; 1 when there is no transition. */
  const VSTRIDE = 9;

  /* UPPER LIMIT OF PRESET TRANSITION. MilkDrop's own defaults are 1.7 sec
     (when user switches) and 2.7 sec (when switched by itself); lair
     A longer file can also be given. 5 seconds covers that range as well
     as well as being paid for running the equations of TWO presets throughout the pass.
     limits the price. */
  const BLEND_MAX = 5;

  // Pixels of noise textures, [legacy, compatible] — once per page (`_buildNoise`)
  const NOISE_PIXELS = [null, null];

  /* LOSS OF CONTEXT (#572). When the driver is reset or the GPU process crashes
     WebGL context is going away; browser but page `webglcontextlost`
     If it rejects the event (preventDefault), it tries to return it. this period
     If it doesn't come back in — the browser gave up or was lost manually
     If desired - a new context is established on a new canvas. In the new context
     If it cannot be received (GPU process has not started yet), the second period is intermittent.
     trying again; Trying it in every frame would mean a canvas in every frame. */
  const RESTORE_WAIT_MS = 3000;
  const CONTEXT_RETRY_MS = 2000;
  /* In automatic switching, the next preset is selected this far before the change and
     Compiling in plan (#573). Measured: Background compilation of 900 presets
     the median lasted 2-3 frames, the longest lasting 39 frames (~0.65 sec); one second
     It gives almost all of them a margin of depletion before replacement. */
  const PREFETCH_S = 1;
  /* Sprite initialization waits this long for its image (#577); if he doesn't come
     is falling. The image comes from the main process via IPC or broadcast server and
     It can be up to 16 MB. */
  const SPRITE_WAIT_MS = 5000;
  /* Names of individual GL objects the engine constructs: after loss
     `_forgetGL` forgets these. tests/milkdrop-context-loss.test.js
     compares the list to what the engine ACTUALLY builds at source —
     If a new object is not added and written here, the dead context will remain after the loss.
     It would be drawn with the object and the screen would remain silently incomplete. */
  const GL_NAMES = [
    'vao', 'vbo', 'ibo', 'quadVao', 'quadVbo', 'lineVao', 'lineVbo', 'aaVao', 'aaVbo',
    'shapeTexVao', 'shapeTexVbo', 'spriteVao', 'spriteVbo',
    'warpFixed', 'compFixed', 'blurProg', 'lineProg', 'aaProg', 'shapeTexProg', 'flashProg', 'spriteProg',
  ];

  /* Squared variables NUMERICALLY SHIXED IN PASS.

     MilkDrop runs the per_frame of both presets in the pass, then
     Compare each variable that DOES NOT AFFECT PIXEL MOVEMENT with a cosine curve.
     mixes and writes to the pool of the new preset. Those who influence the movement
     (zoom, rot, cx, dx, sx, warp...) NONE here: they are two separate UV networks
     generates and the mixing happens at the network level — mixing the numbers
     It would give a completely different movement.

     The list is taken from MilkDrop's own body (`RunPerFrameEquations`).
     Our names in the pool are: blur ranges b1n/b1x, edge obfuscation
     b1ed. */
  const BLEND_LERP = [
    'decay', 'wave_a', 'wave_r', 'wave_g', 'wave_b', 'wave_x', 'wave_y',
    'wave_mystery',
    'ob_size', 'ob_r', 'ob_g', 'ob_b', 'ob_a',
    'ib_size', 'ib_r', 'ib_g', 'ib_b', 'ib_a',
    'mv_x', 'mv_y', 'mv_dx', 'mv_dy', 'mv_l', 'mv_r', 'mv_g', 'mv_b', 'mv_a',
    'echo_zoom', 'echo_alpha', 'gamma',
    'b1n', 'b2n', 'b3n', 'b1x', 'b2x', 'b3x', 'b1ed',
  ];

  /* Variables that SKIP ON PASS: because they are logical or integers
     intermediate values are meaningless. Halfway through (`snap`) they switch from old to new.
     `wave_mode` is not listed at all in MilkDrop — it neither mixes nor skips,
     The new preset is valid directly. */
  const BLEND_SNAP = [
    'echo_orient', 'wave_usedots', 'wave_thick', 'wave_additive',
    'wave_brighten', 'darken_center', 'wrap', 'invert', 'brighten',
    'darken', 'solarize',
  ];

  /* Mesh vertex shader. Locations fixed with layout(location=): same VAO
     under the compiled warp program of both the fixed path and the preset
     is used and attribute positions should not shift from program to program. */
  const MESH_VERT = `#version 300 es
precision highp float;
layout(location=0) in vec2 aPos;
layout(location=1) in vec2 aUV;
layout(location=2) in vec2 aUVOrig;
layout(location=3) in float aRad;
layout(location=4) in float aAng;
layout(location=5) in float aBlend;
out vec2 vUV;
out vec2 vUVOrig;
out float vRad;
out float vAng;
out float vBlend;
void main(){
  /* INTERNAL BUMPERS IN THE DIRECTION OF MilkDrop (D3D): row 0 TOP of image
     (#580). Network nodes are set up in GL order (parent node y = +1, v ≈ 1);
     here it is translated ONCE: the parent node writes to row 0 and from v ≈ 0
     is reading. So the uv the preset sees is the same number as the MilkDrop (above
     0), the shape and waves are in the correct place with MilkDrop's own formula (y·−2+1)
     is falling. Measured on the reference plotter (MilkDrop 2 compiled from BeatDrop). */
  vUV = vec2(aUV.x, 1.0 - aUV.y);
  vUVOrig = vec2(aUVOrig.x, 1.0 - aUVOrig.y);
  vRad = aRad;
  vAng = aAng;
  vBlend = aBlend;
  gl_Position = vec4(aPos.x, -aPos.y, 0.0, 1.0);
}`;

  /* MERGE NETWORK (#560, item 4).

     The merge transition used to be a single full-screen triangle. Preset delay
     requires a different mixing ratio in DIFFERENT PARTS of the screen and
     A changing value cannot be carried per node in a single triangle.

     NETWORK WARP ITSELF: same VAO, same buffer, same directory — new
     there is no buffer. The difference is just which attribute means what:
     here the undisturbed coordinate (`aUVOrig`) is used for the location, i.e.
     a flat grid in screen space. MilkDrop also combines merging into a 32x24
     draws on the grid and transfers the transition alpha from the warp network to two linear
     reads interpolated; Using the same network eliminates that interpolation altogether.
     makes it redundant — the alpha is already on the node itself. */
  const COMP_MESH_VERT = `#version 300 es
precision highp float;
layout(location=0) in vec2 aPos;
layout(location=2) in vec2 aUVOrig;
layout(location=5) in float aBlend;
out vec2 vUV;
out float vBlend;
void main(){
  /* Drawing on screen: position remains in GL layout, reading in MilkDrop direction
     from the inner buffer — top of the screen v = 0 (like MilkDrop's aggregation network). */
  vUV = vec2(aUVOrig.x, 1.0 - aUVOrig.y);
  vBlend = aBlend;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

  // Fixed warp path: only dimming if the preset does not carry shaders (MD1 presets)
  const WARP_FIXED_FRAG = `#version 300 es
precision highp float;
in vec2 vUV;
in vec2 vUVOrig;
in float vRad;
in float vAng;
in float vBlend;
out vec4 outColor;
uniform sampler2D uPrev;
uniform float uDecay;
void main(){
  outColor = vec4(texture(uPrev, vUV).rgb * uDecay, vBlend);
}`;

  const QUAD_VERT = `#version 300 es
precision highp float;
layout(location=0) in vec2 aPos;
out vec2 vUV;
void main(){
  vUV = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

  /* FLASH LIMITING — stopping flashing that poses a risk of seizure.

     MilkDrop doesn't have it; A deliberate addition. projectM's #947 and #742 are the same
     He's been keeping the thing open for years and no engine has figured it out. in corpus
     Like "Definitly Not For The Epileptic" and "Seizure-Inducing...RMX"
     there are names; The writers know what they're doing, not everyone watching does.

     CRITERIA WCAG 2.3.1 definition of "global flash": IN RELATIVE BRIGHTNESS (BT.709)
     more than three changes per second and greater than 0.10. The threshold is not estimated
     We chose it by measuring — the largest square spacing in the 70-preset seeded section.
     average brightness jump:

         71.4% below 0.02 90.0% UNDER 0.10
         4.3% 0.10-0.20 5.8% above 0.20
         7.1% exceed 0.10 3+ times per second <- these are the target

     So the 0.10 threshold leaves nine-tenths of the presets untouched; commissioned
     it only goes in where a standard calls it "risky." of default
     That's why it's open: it costs almost nothing, the benefit is accessibility.

     HOW: adjust the AVERAGE brightness of the frame to be displayed compared to the previous one
     If the change exceeds the threshold, the frame is blended back to the previous one —
     `k = threshold / change`. If the change is below the threshold `k = 1`, i.e. the image
     The bit is exactly the same. PROPORTION, not clipping: doubling the threshold
     a flash exceeds it by half, and a flash exceeds it by a factor of ten, by a tenth.

     The average texture is read from the smallest stage of the MIPMAP chain:
     the hardware's own box filter, i.e. the true average. to a small copy
     Downloading in one pass seems cheaper but linear filtering only
     2x2 averages, so 1024 scattered samples — beat the average by a few percent
     gives noisily and incorrectly adjusts the limiter around the threshold.
     It can trigger. Full-size mipmap is one-third the size of full-screen fill;
     It is only produced when the feature is on anyway. */
  const FLASH_FRAG = `#version 300 es
precision highp float;
uniform sampler2D uCur;
uniform sampler2D uPrev;
uniform float uThresh;
in vec2 vUV;
out vec4 outColor;
float lum(vec3 c){ return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
void main(){
  vec3 cur = texture(uCur, vUV).rgb;
  vec3 prv = texture(uPrev, vUV).rgb;
  /* Smallest mipmap step = average of the entire frame. Stage number
     purposely too large: GLSL clamps it to the smallest available, i.e.
     This line remains correct even though the size of the small copy changes. */
  float mCur = lum(textureLod(uCur, vec2(0.5), 24.0).rgb);
  float mPrv = lum(textureLod(uPrev, vec2(0.5), 24.0).rgb);
  float d = abs(mCur - mPrv);
  float k = d > uThresh ? uThresh / d : 1.0;
  outColor = vec4(mix(prv, cur, k), 1.0);
}`;

  /* Fixed join path. In MilkDrop, fGammaAdj is not an EXPONENT but a MULTIPLIER:
     Preset authors put values like 1.6 to brighten the image.
     We used to have pow(c, 1/gamma) here; It was polishing but its curve was different
     and it lightened the dark tones more than the preset wanted. */
  const COMP_FIXED_FRAG = `#version 300 es
precision highp float;
in vec2 vUV;
in float vBlend;
out vec4 outColor;
uniform sampler2D uSrc;
uniform float uGamma;      // old form
uniform float uEchoAlpha;  // the share of echo in the old form; MilkDrop format only has "echo"
uniform float uEchoZoom;
uniform int uEchoOrient;
uniform vec4 uFx;          // brighten, darken, solarize, invert
uniform float uFxMd2;      // 1: Formats of MilkDrop 2's fixed path (#580)
/* MilkDrop format: vertex weights of two layers, vertex order ON SCREEN
   bottom-left, bottom-right, top-left, top-right. Each corner of the drawings of that layer
   sum of colors — in gamma, numerator, and hue color (M.fixedCompWeights). */
uniform vec3 uWMain[4];
uniform vec3 uWEcho[4];
/* MilkDrop's quadrilateral TWO TRIANGLES (strip v0 v1 v2 v3): common edge
   from bottom-right to top-left. Vertex color is linear, double within each triangle.
   non-linear — the average of 1 and 2 in the middle, not the four corners.
   v0 to v1 BOTTOM (#580): clipping y's +1 but texture coordinates
   tv = 1, i.e. bottom row of the image (milkdropfs.cpp:4154-4155); drawing
   transform transforms y. Measured on reference plotter. */
vec3 quad(vec3 w[4]) {
  // Vertex weights according to screen position, y at the bottom of the screen 1 (vUV.y)
  float x = vUV.x, y = vUV.y;
  if (y >= x) return (y - x) * w[0] + x * w[1] + (1.0 - y) * w[2];
  return y * w[1] + (1.0 - x) * w[2] + (x - y) * w[3];
}
vec2 echoUV() {
  vec2 e = (vUV - 0.5) / max(0.001, uEchoZoom) + 0.5;
  if (uEchoOrient == 1 || uEchoOrient == 3) e.x = 1.0 - e.x;
  if (uEchoOrient == 2 || uEchoOrient == 3) e.y = 1.0 - e.y;
  return e;
}
void main(){
  vec3 c;
  if (uFxMd2 > 0.5) {
    /* MilkDrop 2: the image is drawn several times by multiplying it by the corner color and
       collected (milkdropfs.cpp:3907-4003). Gamma, numerator of echo and four
       vertex color (fShader) in weights, bytes per draw
       wrapped up. */
    c = texture(uSrc, vUV).rgb * quad(uWMain);
    if (uEchoAlpha > 0.001) c += texture(uSrc, echoUV()).rgb * quad(uWEcho);
  } else {
    c = texture(uSrc, vUV).rgb;
    if (uEchoAlpha > 0.001) c = mix(c, texture(uSrc, echoUV()).rgb, uEchoAlpha);
    c *= uGamma;
  }
  c = clamp(c, 0.0, 1.0);
  /* MilkDrop's MD1 era fixed effects. These are before the shader
     It's left over from the versions, but most of the old presets are still used; in your absence
     Those presets did not show the contrast that the author wanted.

     MilkDrop 2'S HARD PATH blends them into a white rectangle
     transitions (milkdropfs.cpp:4010-4080, BeatDrop's D3D9
     state is the same as 4200-4285): before polishing, turn it over and square it and
     it converts again, i.e. 1-(1-c)^2 — NOT the square root, it's the shader path's
     form; solarize d(1-d) then adds itself, so 2c(1-c) — 4c(1-c)
     not. Darkening c^2 and inversion 1-c are the same both ways. fixed path
     All presets without shaders: 2,128 in corpus, 410 in polishing,
     solarize is on on the 83rd. Old style with harmony off. */
  if (uFx.x > 0.5) c = uFxMd2 > 0.5 ? 1.0 - (1.0 - c) * (1.0 - c) : sqrt(c);
  if (uFx.y > 0.5) c = c * c;
  if (uFx.z > 0.5) c = uFxMd2 > 0.5 ? 2.0 * c * (1.0 - c) : c * (1.0 - c) * 4.0;
  if (uFx.w > 0.5) c = 1.0 - c;
  outColor = vec4(clamp(c, 0.0, 1.0), vBlend);
}`;

  // Separable Gaussian: two passes horizontal and vertical, 5 beats with linear sampling
  /* BLUR CORE IS NOW UNIFORM.

     First, there was a narrow Gaussian with five constants. The core of MilkDrop
     both wider and in horizontal/vertical transitions DIFFERENT: horizontal quadruple
     tap, two vertical pairs. Moving the kernel to uniform does two things at once.
     solves it — we can use different taps depending on the transition and "MilkDrop compatibility"
     The switch only changes the VALUES, not the shader.

     `uScale`/`uBias` fits the b1n/b1x range of the preset into the texture; while reading
     `GetBlurN` opens the same range back. Landscape like MilkDrop with compliance on
     is applied to the transition and both transitions saturate to 0..1 (`uSat`, #580);
     old way when off: vertical toggle, without clipping. */
  const BLUR_FRAG = `#version 300 es
precision highp float;
in vec2 vUV;
out vec4 outColor;
uniform sampler2D uSrc;
uniform vec2 uStep;
uniform vec4 uW;         // weights of four tap pairs
uniform vec4 uD;         // dort cift tapin uzakligi (kaynak teksel)
uniform float uCenter;   // center tap weight (zero in MilkDrop)
uniform float uNorm;     // toplami 1'e getiren bolen
uniform float uScale;
uniform float uBias;
uniform vec3 uEdge;      // kenar karartma: (1-b1ed, b1ed, 5.0); kapaliyken (1,0,5)
uniform float uSat;      // 1: clamp the result to [0,1], matching the 8-bit MilkDrop target (#580)
void main(){
  vec3 c = texture(uSrc, vUV).rgb * uCenter;
  for (int i = 0; i < 4; i++) {
    vec2 o = uStep * uD[i];
    c += (texture(uSrc, vUV + o).rgb + texture(uSrc, vUV - o).rgb) * uW[i];
  }
  /* Edge darkening compensates for clamped blur samples. A square-root distance confines darkening to the edge; uEdge.z controls its reach. The factor becomes one beyond the configured edge region. */
  float e = min(min(vUV.x, vUV.y), 1.0 - max(vUV.x, vUV.y));
  e = sqrt(max(e, 0.0));
  e = uEdge.x + uEdge.y * clamp(e * uEdge.z, 0.0, 1.0);
  vec3 r = (c * uNorm * uScale + uBias) * e;
  outColor = vec4(uSat > 0.5 ? clamp(r, 0.0, 1.0) : r, 1.0);
}`;

  /* MilkDrop's eight-weight symmetrical core is assembled in pairs.

     Why even: two adjacent texels with a single linear-filtered reading
     can be purchased; distance shifts with the weight ratio. eight weight four
     It goes down to reading, the result is the same.

     Horizontal migration uses all four pairs, vertical uses two pairs — also in MilkDrop
     it is. The divisor of the two comes to the same number (0.5/18.3 = 1/36.6); this one
     It's not a coincidence, they are two different groupings of the same weight total. */
  const BLUR_KERNEL = (() => {
    const w = [4.0, 3.8, 3.5, 2.9, 1.9, 1.2, 0.7, 0.3];
    const pair = (a, b) => w[a] + w[b];
    const hW = [pair(0, 1), pair(2, 3), pair(4, 5), pair(6, 7)];
    const hD = [
      0 + (2 * w[1]) / hW[0],
      2 + (2 * w[3]) / hW[1],
      4 + (2 * w[5]) / hW[2],
      6 + (2 * w[7]) / hW[3],
    ];
    const v1 = w[0] + w[1] + w[2] + w[3];
    const v2 = w[4] + w[5] + w[6] + w[7];
    return {
      h: {
        w: hW, d: hD, center: 0,
        norm: 0.5 / (hW[0] + hW[1] + hW[2] + hW[3]),
      },
      v: {
        w: [v1, v2, 0, 0],
        d: [0 + (2 * (w[2] + w[3])) / v1, 2 + (2 * (w[6] + w[7])) / v2, 0, 0],
        center: 0,
        norm: 1 / ((v1 + v2) * 2),
      },
      /* The previous narrow Gaussian of the engine is written in the same format. key
         Both passes use it when closed — that's how it used to be. */
      legacy: {
        w: [0.3162162162, 0.0702702703, 0, 0],
        d: [1.3846153846, 3.2307692308, 0, 0],
        center: 0.2270270270,
        norm: 1,
      },
    };
  })();

  /* Size ratios of fuzzy stages. Horizontal and vertical transition at every level
     It writes in a SEPARATE dimension: in the first level, it goes down to the horizontal half and the vertical quadrant.
     In our case, they were both half, that is, the first stage had twice the solution of MilkDrop.
     It remained in the spotlight and the "blurry" copy was not blurry enough. */
  const BLUR_RATIOS = [[0.5, 0.25], [0.125, 0.125], [0.0625, 0.0625]];
  const BLUR_RATIOS_LEGACY = [[0.5, 0.5], [0.25, 0.25], [0.125, 0.125]];

  /* WAVE SOFTENING — `SmoothWave` by MilkDrop (milkdropfs.cpp:2341).

     Just before drawing it samples the wave one more time: each consecutive point
     It puts a dot BETWEEN the pair, so the number of dots doubles.
     The location of the waypoint is the weighted average of four neighbors:

         (-0.15 p[i-1] + 1.15 p[i] + 1.15 p[i+1] - 0.15 p[i+2]) / 2

     The sum of the weights is 2, and that's the divisor. NEGATIVE COEFFICIENTS AT THE END ARE IMPORTANT:
     It's not an average, it's a slightly sharpening interpolation —
     It keeps the bend of the curve like Catmull-Rom does. flat average
     If we had taken (0, 0.5, 0.5, 0), the wave would fade out as it softened.

     There wasn't any in the engine: it created the waves with the raw dots given by the preset.
     We were drawing them, so they looked like broken lines. 11,884 in corpus
     7,798 (65.6%) of active custom wave block and default wave drawer
     4,654 presets (45.0%) are affected.

     Ends are COPYING, not extending: `i_below` at 0 at first point,
     `i_above2` hangs at endpoint n-1. Even in a closed circle
     MilkDrop doesn't wrap — wave mode 0's own blending does that job anyway
     doing.

     Color is NOT interpolated: the waypoint reproduces the color of its left neighbor exactly.
     gets (`COPY_COLOR(vo[j+1], vi[i])`). Color already per dot
     If it's changing, it creates a cascade, but that's what MilkDrop does.

     `src` and `dst` must be SEPARATE arrays — the read is forward-looking. */
  const SMOOTH_C = [-0.15, 1.15, 1.15, -0.15];
  /* 512 raw points -> 2*(512-1)+1 = 1023. Two in split wave (mod 6-7)
     the piece is softened individually and the total becomes SMALLER, so this
     The border covers every situation. */
  const SMOOTH_MAX = 1023;
  const SMOOTH_INV = 1 / (SMOOTH_C[0] + SMOOTH_C[1] + SMOOTH_C[2] + SMOOTH_C[3]);
  const VSTRIDE_LINE = 6;   // x, y, r, g, b, a
  function smoothWave(src, n, dst, srcOff, dstOff) {
    const S = VSTRIDE_LINE;
    const so = (srcOff || 0) * S, dof = (dstOff || 0) * S;
    if (n < 2) {
      for (let k = 0; k < n * S; k++) dst[dof + k] = src[so + k];
      return n;
    }
    const c1 = SMOOTH_C[0], c2 = SMOOTH_C[1], c3 = SMOOTH_C[2], c4 = SMOOTH_C[3];
    let j = 0, iBelow = 0;
    for (let i = 0; i < n - 1; i++) {
      const iAbove = i + 1;
      const iAbove2 = Math.min(n - 1, i + 2);
      const a = so + iBelow * S, b = so + i * S;
      const c = so + iAbove * S, e = so + iAbove2 * S;
      const o = dof + j * S;
      // Dot i as it is
      for (let k = 0; k < S; k++) dst[o + k] = src[b + k];
      // Interleaved dot: location weighted, color from left neighbor
      dst[o + S] = (c1 * src[a] + c2 * src[b] + c3 * src[c] + c4 * src[e]) * SMOOTH_INV;
      dst[o + S + 1] = (c1 * src[a + 1] + c2 * src[b + 1] +
        c3 * src[c + 1] + c4 * src[e + 1]) * SMOOTH_INV;
      for (let k = 2; k < S; k++) dst[o + S + k] = src[b + k];
      iBelow = i;
      j += 2;
    }
    const last = so + (n - 1) * S, o = dof + j * S;
    for (let k = 0; k < S; k++) dst[o + k] = src[last + k];
    return j + 1;
  }

  /* DOT SIZE (#580). If `gl_PointSize` is not written, point size in WebGL
     undefined; In Windows (ANGLE) dots were not appearing at all — in dot mode
     The waves were not visible. Size comes from caller with MilkDrop's rule
     (`_strip`), lower limit 1. */
  const LINE_VERT = `#version 300 es
precision highp float;
layout(location=0) in vec2 aPos;
layout(location=1) in vec4 aCol;
uniform float uPointSize;
out vec4 vCol;
void main(){
  vCol = aCol;
  gl_Position = vec4(aPos, 0.0, 1.0);
  gl_PointSize = max(1.0, uPointSize);
}`;

  const LINE_FRAG = `#version 300 es
precision highp float;
in vec4 vCol;
out vec4 outColor;
void main(){ outColor = vCol; }`;

  /* ANTI-ALISTED LINE.

     `gl.LINE_STRIP` draws single grains and jags on each drive;
     `lineWidth` in WebGL is fixed to 1 in most drivers. That's why the engine crosses the line
     was making it thicker with shifted copies — there is thickness but the edge
     still stairs, and in the additive mix, each copy is a layer more light
     leaving.

     The path here draws the line as a STRIP: from each point to both sides
     A triangular strip opened to half-width, and fragment shader
     It calculates coverage based on the distance from the center line. Edge is a texel
     fading in, i.e. true anti-aliasing — multisampling
     without requiring, since the target buffer is not multisampled.

     `vSide` across the strip -1..+1. Distance `|vSide| * uExt` texel;
     coverage docking at 0..1 with `uHalf - distance + 0.5`.

     STRIP IS ONE TEXEL WIDE THAN HALF WIDTH (`uExt = uHalf + 1`) and
     this is mandatory: coverage is hard at 0.5 on the edge if it ended at full half width
     would be cut off - there would be no softening and the light left would be incomplete.
     A one-dimensional margin leaves room for softening and completes the integral of coverage.
     It makes `2 * uHalf`, which is what the light protection calculation is based on.

     Half-width cannot go below 0.5: if it were, the line would be completely
     would disappear, whereas MilkDrop's monolithic streak would also disappear in at least one
     leaves a text.

     `uGain` LIGHT PROTECTION multiplier. The old way draw N times and light N times
     was leaving; The strip leaves as much as its width. equate the two
     for the shader multiplies the alpha by `N/width`. without this
     Each preset carrying a wave would fade out visibly.

     In additive mixture alpha CAN and should EXCEED 1: target semi-floating
     dot does not clamp at `SRC_ALPHA, ONE`. In transparent mixture, 1
     exceeding alpha reduces `ONE_MINUS_SRC_ALPHA` to negative and below
     would output the image, so it's docking there — `uMax` these two
     separates the situation. */
  /* Measured correction of the light protection coefficient. Rationale and measurement
     numbers in `_aaStrip`, where used. */
  const AA_TRIM = 0.86;

  /* Flash threshold: WCAG 2.3.1's "general flash" criterion, 0.10 in relative brightness.
     Measurement and justification next to FLASH_FRAG. */
  const FLASH_THRESH = 0.10;

  /* THRESHOLD DEPENDS ON TIME, NOT THE SQUARE (#588). Change between 0.10 frames
     measured as and the corpus tool draws frames in 1/30 sec steps
     (scripts/milkdrop-render-rate.js), so what is measured is 3.0 per second
     a rate of brightness change. A fixed threshold per frame per second is
     0.10 x fps means: as the refresh rate of the screen increases, the limitation loosens.

     Measured, with a preset that goes full black and white 3 times per second: period
     per swing in the 74 Hz window while it was 0.714 in the preview (45 fps)
     It was 1,000 — the flash was going through without dimming; 0.980 at 60 Hz, web
     .918 at debut. Threshold is now proportional to frame time: still at 30fps
     0.10, 0.04 at 74 Hz. DOES NOT EXCEED 0.10 on slower frames — slow
     The limitation on the screen does not loosen, at best it gets tighter. */
  const FLASH_RATE = FLASH_THRESH * 30;

  // Threshold of this frame: proportional to frame duration, not exceeding 0.10.
  function flashThreshold(step) {
    return Math.min(FLASH_THRESH, FLASH_RATE * (step > 0 ? step : 1 / 60));
  }

  /* PRESET SEED (#585). The same preset creates two separate images in two windows.
     gave: four numbers of `rand_preset` and transition pattern (direction, plasma,
     circle) was being pulled from `Math.random` in each window. Now both
     It derives from the SEED of the preset change. Seed leader in automatic migration
     He chooses and goes with the choice to those who follow; seeds in hand selection
     from the choice itself (the setting is the same for everyone), so it's still the same.

     Generator xorshift32, same family as noise textures. zero seed
     stuck at zero; so it is converted to a constant value. first few releases
     It is thrown away because it is close to the seed. */
  function seededRandom(seed) {
    let s = (seed >>> 0) || 0x9e3779b9;
    const next = () => {
      s ^= s << 13; s >>>= 0;
      s ^= s >> 17;
      s ^= s << 5; s >>>= 0;
      return (s >>> 8) / 16777216;
    };
    for (let i = 0; i < 4; i++) next();
    return next;
  }

  /* Light color (#589): preserves hue and saturation and fills the brightest channel
     is pulling. The brightness of the light is determined by the light mode sound; of the image
     Being darker should not fade its color. My nearly black slice remains black:
     To brighten the tone of the noise would be to match the color. */
  function vividHex(r, g, b) {
    const m = Math.max(r, g, b);
    if (!(m >= 8)) return '#000000';
    const k = 255 / m;
    const h = (v) => Math.min(255, Math.round(v * k)).toString(16).padStart(2, '0');
    return '#' + h(r) + h(g) + h(b);
  }

  /* Divides the reduced frame (RGBA, w x h) into `cols` slices from left to right; my tongue
     color average weighted by the square of the brightness (see sampleColors).
     Line order is unimportant — GL reading is bottom to top, 2D reading is top to bottom. */
  function colorSlices(d, w, h, cols) {
    const out = new Array(cols);
    for (let k = 0; k < cols; k++) {
      const x0 = Math.floor((k * w) / cols);
      const x1 = Math.max(x0 + 1, Math.floor(((k + 1) * w) / cols));
      let r = 0, g = 0, b = 0, wsum = 0;
      for (let y = 0; y < h; y++) {
        for (let px = x0; px < x1; px++) {
          const o = (y * w + px) * 4;
          const m = Math.max(d[o], d[o + 1], d[o + 2]);
          const wt = m * m;
          r += d[o] * wt; g += d[o + 1] * wt; b += d[o + 2] * wt; wsum += wt;
        }
      }
      out[k] = wsum > 0 ? vividHex(r / wsum, g / wsum, b / wsum) : '#000000';
    }
    return out;
  }

  /* Reduces the RGBA frame to `W x H` by area averaging. GL reading mip
     comes from level (e.g. 120x67 at 1080p); threshold of light color and
     weight adjusted to 64x16 reduction, thinner grid dark
     It would change the light by pushing the small detail in the frame above the threshold. */
  function boxResample(d, w, h, W, H) {
    const out = new Uint8Array(W * H * 4);
    for (let ty = 0; ty < H; ty++) {
      const y0 = Math.floor((ty * h) / H);
      const y1 = Math.max(y0 + 1, Math.floor(((ty + 1) * h) / H));
      for (let tx = 0; tx < W; tx++) {
        const x0 = Math.floor((tx * w) / W);
        const x1 = Math.max(x0 + 1, Math.floor(((tx + 1) * w) / W));
        let r = 0, g = 0, b = 0, n = 0;
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            const o = (y * w + x) * 4;
            r += d[o]; g += d[o + 1]; b += d[o + 2]; n++;
          }
        }
        const o = (ty * W + tx) * 4;
        out[o] = Math.round(r / n); out[o + 1] = Math.round(g / n); out[o + 2] = Math.round(b / n); out[o + 3] = 255;
      }
    }
    return out;
  }

  // 32-bit seed from string (FNV-1a): seed of hand selection.
  function hashSeed(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h >>> 0;
  }

  /* ZERO FULL BUMPER (Found in #575). RESET a new target texture
     leaving; The following `clear` is not trusted. Measured: on the same GPU
     when drawing another MilkDrop context and the processor is busy, the newly allocated
     display of that context even though the feedback buffer has been cleared
     — the preset drawn by the visualizer window, small
     his artwork leaked into a preset that was supposed to be black (13 out of 24 drawings). Back
     feeding grows and maintains this residue. Same condition when separated by zero
     0 out of 24. Loading data from drawing state (scissors, mask, view)
     not affected; cleaning is affected.

     The buffer is not written at all, so it can be shared between instances; most
     grows to larger target (8MB at 1920x1080). Window size
     Reseparating any size as it drifted would produce garbage. */
  let zeroBuf = new ArrayBuffer(0);
  function zeroPixels(gl, w, h, format, type) {
    const comps = format === gl.RGB ? 3 : 4;
    const n = w * h;
    let bytes;
    let make;
    if (type === gl.UNSIGNED_INT_2_10_10_10_REV) { bytes = n * 4; make = (b) => new Uint32Array(b, 0, n); }
    else if (type === gl.HALF_FLOAT) { bytes = n * comps * 2; make = (b) => new Uint16Array(b, 0, n * comps); }
    else if (type === gl.FLOAT) { bytes = n * comps * 4; make = (b) => new Float32Array(b, 0, n * comps); }
    else { bytes = n * comps; make = (b) => new Uint8Array(b, 0, n * comps); }
    if (zeroBuf.byteLength < bytes) zeroBuf = new ArrayBuffer(bytes);
    return make(zeroBuf);
  }

  const AALINE_VERT = `#version 300 es
precision highp float;
layout(location=0) in vec2 aPos;
layout(location=1) in float aSide;
layout(location=2) in vec4 aCol;
out float vSide;
out vec4 vCol;
void main(){
  vSide = aSide;
  vCol = aCol;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

  const AALINE_FRAG = `#version 300 es
precision highp float;
uniform float uHalf;
uniform float uExt;
uniform float uGain;
uniform float uMax;
in float vSide;
in vec4 vCol;
out vec4 outColor;
void main(){
  float d = abs(vSide) * uExt;
  float cov = clamp(uHalf - d + 0.5, 0.0, 1.0);
  float a = vCol.a * cov * uGain;
  outColor = vec4(vCol.rgb, clamp(a, 0.0, uMax));
}`;

  /* TEXTURED SHAPES (shapecode_N_textured=1).

     40.3% of presets are used and in 12.1% the shape will fill the screen
     as big as Draw these shapes without texture in a SOLID COLOR rectangle.
     was translating: The screen is pure white because its color is mostly white
     was remaining, and that was the entire "exploded" class in measurement.

     MilkDrop uses the shape like a WINDOW on top of the previous frame:
     The center is scaled to the middle of the texture and the radius is scaled to tex_zoom.
     corresponds to the radius; tex_ang returns instantiation. Your result shape
     is multiplied by its own color. */
  /* PRESET GATE (#560, item 4) — MilkDrop's DOUBLE PIPELINE.

     When the preset is changed, the old preset does not exist: its object is the compiled warp and
     compositing shaders and its own clock live through the transition. every
     BOTH presets run per_frame and per_vertex in the frame, two UV
     The network comes out and that network is mixed with a ramp per node. in kind
     the ramp becomes the ALPHA of the node; shaders of two presets to the same target.
     Over and over, it is drawn with alpha.

     WHAT'S NOT IMPORTANT: a second feedback buffer and a second
     blur chain. The old note here is "dual pipeline two targets
     double and two blur chains,” the source said.
     says, MilkDrop tampons are ONE. The two things that happen in the transition are equations and
     shaders.

     There used to be a frozen frame here: the last image of the previous preset
     He was taken into a tissue and breathing on it. It was not distinguishable during short passages.
     But in long passages the old image remained, because it really remained.

     There are three separate curves: numerical variables cosine, net and alpha RAW
     progress, raw progress in shape/wave alpha multiplier. */
  const SHAPE_TEX_VERT = `#version 300 es
precision highp float;
layout(location=0) in vec2 aPos;
layout(location=1) in vec4 aCol;
layout(location=2) in vec2 aUV;
out vec4 vCol;
out vec2 vUV;
void main(){
  vCol = aCol;
  vUV = aUV;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

  const SHAPE_TEX_FRAG = `#version 300 es
precision highp float;
in vec4 vCol;
in vec2 vUV;
out vec4 outColor;
uniform sampler2D uSrc;
void main(){ outColor = texture(uSrc, vUV) * vCol; }`;

  /* SPRITES (#577, shared/milkdrop-sprites.js). Four corners in one color:
     color and blend mode come with a single type of variable. Color = texture × corner
     color; tap alpha × corner alpha in alpha mode 4, in others
     corner alpha alone — MilkDrop ignores texture alpha in mode 0. */
  const SPRITE_VERT = `#version 300 es
precision highp float;
layout(location=0) in vec2 aPos;
layout(location=1) in vec2 aUV;
uniform float uYSign;
out vec2 vUV;
void main(){
  vUV = aUV;
  // +1 to screen, −1 to internal buffer (burn) in direction of MilkDrop (#580)
  gl_Position = vec4(aPos.x, aPos.y * uYSign, 0.0, 1.0);
}`;

  const SPRITE_FRAG = `#version 300 es
precision highp float;
in vec2 vUV;
out vec4 outColor;
uniform sampler2D uTex;
uniform vec4 uCol;
uniform float uTexAlpha;
void main(){
  vec4 t = texture(uTex, vUV);
  outColor = vec4(t.rgb * uCol.rgb, mix(1.0, t.a, uTexAlpha) * uCol.a);
}`;

  /* Variables given to the shader of the preset. It stands in one place because both
     Both the location cache and the upload derive from this list; divide into two
     A forgotten name would silently remain at zero. */
  /* THE HIGHEST BLUR LEVEL THAT THE PRESET ACTUALLY READS.

     MilkDrop does not produce all fuzzy copies; only once in that frame
     It goes up to the highest stage the shader binds:

         int passes = std::min(NUM_BLUR_TEX, m_nHighestBlurTexUsedThisFrame * 2);

     (milkdropfs.cpp:1410. There are two transitions per stage — horizontal and vertical —
     `*2` comes from there. When the counter binds a shader blur texture
     rising (3695) and resetting at the end of `BlurPasses()` (1568).)

     We were running six passes of three levels in each frame. your corpus
     28.7% do not read `GetBlur` at all, meaning they have 6 out of 6 passes.
     goes to waste; In total, 29,168 (47.0%) of 62,082 passes are unnecessary.

     SEARCH IN THE TEXT OF THE PRESET ITSELF, NOT IN THE translated GLSL: `GetBlur1..3`
     helpers always stand in the provisioning, i.e. in the output
     `sampler_blur1` was visible for every preset and elimination was never activated.
     He wouldn't enter. The texture name itself is also searched because preset `GetBlurN`
     Instead, it can sample tissue directly.

     STAGE CASCADE: A preset that reads 3 must also produce 1 and 2,
     because each level derives from the previous one. Therefore the number returned is EN
     HIGH stage and all the way up to that stage is produced — MilkDrop's
     `highest *2` says exactly this.

     PREFIXED NAME IS ALSO COUNTED (`sampler_pw_blur3`): translation it into canonical
     It reduces it to `sampler_blur3`, so the texture is actually read. in corpus
     There are no examples, but the price of missing out is an unproduced stage.
     to sample, that is, black—a silent and elusive bug. */
  const BLUR_REF = /(?:getblur|sampler_(?:(?:fw|pw|fc|pc)_)?blur)([123])/gi;
  function blurLevelOf(text) {
    if (!text) return 0;
    let hi = 0, m;
    BLUR_REF.lastIndex = 0;
    while ((m = BLUR_REF.exec(text)) !== null) {
      const lv = +m[1];
      if (lv > hi) hi = lv;
    }
    return hi;
  }

  const SAMPLER_UNITS = [
    ['sampler_main', 0],
    ['sampler_blur1', 1],
    ['sampler_blur2', 2],
    ['sampler_blur3', 3],
    ['sampler_noise_lq', 4],
    ['sampler_noise_lq_lite', 5],
    ['sampler_noise_mq', 6],
    ['sampler_noise_hq', 7],
    ['sampler_noisevol_lq', 8],
    ['sampler_noisevol_hq', 9],
  ];

  class MilkdropMode {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      /* RESTORE at stage transition (layers.js beginTransition). this one
         simulation: feedback trace, running preset and auto switch
         counter starts from zero on a new instance. */
      this.keepAcrossTransitions = true;
      this.gl2 = document.createElement('canvas');
      this.gl = null;
      this.preset = null;
      this.presetKey = '';
      this.error = '';
      this.shaderNote = '';
      this.time = 0;
      this.frameNo = 0;
      this.presetTime = 0;
      this._pix = {};
      /* Context loss (#572): null = context intact; otherwise the moment of loss
         and whether the browser returns it. */
      this._lost = null;
      /* Preset compiled in background (#573): { key, job } — waiting for change;
         `early` is the next in the automatic transition, it is prepared in advance. */
      this._pending = null;
      // Canvas size of the last opaque square; Looking at `covers()`
      this._coverW = 0;
      this._coverH = 0;
      /* Sprites (#577): installed on first command. Commands common to the page
         from queue(`SVMdSpriteQueue`); After the engine is INSTALLED
         — a rebuilt engine at scene change
         Do not replay the initializations. Textures by image ID. */
      this.sprites = null;
      this._spriteTex = new Map();
      this._spriteSeq = (typeof window !== 'undefined' && window.SVMdSpriteSeq) || 0;
      this._spriteWait = []; // Commands whose turn has come but are waiting for their picture
      this._spriteIn = null;
      this.meshX = MESH_X_DEFAULT;
      this.meshY = MESH_Y_DEFAULT;
      /* Mouse case (#560, item 5). MilkDrop to equations mouse_x/mouse_y
         (0..1) and mouse_down gives; preset writers interactive scenes
         He uses it for. NONE of the presets in the corpus read,
         So there is no visible gain from here; value, user'S OWN
         in the presets he wrote. */
      this.mouse = { x: 0.5, y: 0.5, down: 0 };
      this._mouseBound = false;
      /* PRESET PASS. The old preset has its own object, its own shaders and
         continues to LIVE through the transition on its own clock; feedback
         The tampon is ONE - same with MilkDrop. */
      this.oldPreset = null;
      this.oldWarpPreset = null;
      this.oldCompPreset = null;
      this.oldRandPreset = null;
      this.oldTime = 0;
      this.oldPresetTime = 0;
      this.blendProg = 0;
      this.blendDur = 0;
      this.blendA = null;
      this.blendC = null;
      this.blendDirty = false;
    }

    /* Listeners connect to the CANVAS, not the window: visualizer
       Even if the canvas is full screen, it can also be in a layer and a window can be displayed.
       The coordinate would be wrong in the second case. */
    _bindMouse() {
      if (this._mouseBound || !this.canvas || !this.canvas.addEventListener) return;
      this._mouseBound = true;
      const c = this.canvas;
      const at = (e) => {
        const r = c.getBoundingClientRect ? c.getBoundingClientRect() : null;
        if (!r || !r.width || !r.height) return;
        this.mouse.x = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
        /* MilkDrop's screen coordinate is increasing DOWN; in the browser
           it is, so there is no translation. */
        this.mouse.y = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
      };
      c.addEventListener('mousemove', at);
      c.addEventListener('mousedown', (e) => { at(e); this.mouse.down = 1; });
      c.addEventListener('mouseup', () => { this.mouse.down = 0; });
      c.addEventListener('mouseleave', () => { this.mouse.down = 0; });
    }

    /* Network frequency comes from the setting. When changed, corners, index buffer and
       vertex array must be RE-built: size of all from number of ag
       is derived, and continuing to use the old one would overwhelm the series. */
    _applyMesh(cfg) {
      const want = (cfg && cfg.milkdrop && cfg.milkdrop.mesh) || MESH_X_DEFAULT;
      let mx = MESH_STEPS.indexOf(Math.round(want)) >= 0 ? Math.round(want) : MESH_X_DEFAULT;
      const my = Math.max(4, Math.round(mx * 0.75));
      if (mx === this.meshX && my === this.meshY) return false;
      this.meshX = mx;
      this.meshY = my;
      if (this.gl && this.vao) {
        const gl = this.gl;
        gl.deleteVertexArray(this.vao);
        gl.deleteBuffer(this.vbo);
        gl.deleteBuffer(this.ibo);
        this.vao = null;
        this._buildMesh();
      }
      return true;
    }

    resize() {}

    // ----------------------------------------------------------------- GL
    _compile(type, src) {
      const gl = this.gl;
      const o = gl.createShader(type);
      gl.shaderSource(o, src);
      gl.compileShader(o);
      if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) {
        const log = gl.getShaderInfoLog(o) || 'shader';
        gl.deleteShader(o);
        return { ok: false, log };
      }
      return { ok: true, sh: o };
    }

    _link(vs, fs) {
      const gl = this.gl;
      const a = this._compile(gl.VERTEX_SHADER, vs);
      if (!a.ok) return { ok: false, log: a.log };
      const b = this._compile(gl.FRAGMENT_SHADER, fs);
      if (!b.ok) { gl.deleteShader(a.sh); return { ok: false, log: b.log }; }
      const p = gl.createProgram();
      gl.attachShader(p, a.sh);
      gl.attachShader(p, b.sh);
      gl.linkProgram(p);
      gl.deleteShader(a.sh);
      gl.deleteShader(b.sh);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
        const log = gl.getProgramInfoLog(p) || 'link';
        gl.deleteProgram(p);
        return { ok: false, log };
      }
      return { ok: true, prog: p };
    }

    /* PRESET COMPILATION IN THREE STEPS (#573): start, ready, finish.

       Measured (scripts/milkdrop-switch-cost.js, 900 preset, 1280x720):
       preset change frame is 17 ms away from the neighboring frame at median, ~119 ms at worst
       long and 60% of the changes dropped a frame for that reason alone;
       14-15 ms of frame GL compilation and linking. `_link` status immediately
       Because it ASKED, the drawing thread was waiting until the compilation finished.

       Compilation continues in the background when `KHR_parallel_shader_compile` is present;
       The situation is not expected unless asked. `_linkReady` looks without waiting,
       `_linkEnd` retrieves the result only when it is ready. `_linkReady` if there is no extension
       always expects true and `_linkEnd` just like the old `_link` — the behavior is the same. */
    _linkBegin(vsSrc, fsSrc) {
      const gl = this.gl;
      const vs = gl.createShader(gl.VERTEX_SHADER);
      gl.shaderSource(vs, vsSrc);
      gl.compileShader(vs);
      const fs = gl.createShader(gl.FRAGMENT_SHADER);
      gl.shaderSource(fs, fsSrc);
      gl.compileShader(fs);
      const p = gl.createProgram();
      gl.attachShader(p, vs);
      gl.attachShader(p, fs);
      gl.linkProgram(p);
      return { p, vs, fs };
    }

    _linkReady(h) {
      const ext = this._parallel;
      return !ext || this.gl.getProgramParameter(h.p, ext.COMPLETION_STATUS_KHR) === true;
    }

    _linkEnd(h) {
      const gl = this.gl;
      const ok = gl.getProgramParameter(h.p, gl.LINK_STATUS);
      let log = '';
      if (!ok) {
        // First the logs of the shaders themselves: binding error is mostly from them
        if (!gl.getShaderParameter(h.vs, gl.COMPILE_STATUS)) log = gl.getShaderInfoLog(h.vs) || 'shader';
        else if (!gl.getShaderParameter(h.fs, gl.COMPILE_STATUS)) log = gl.getShaderInfoLog(h.fs) || 'shader';
        else log = gl.getProgramInfoLog(h.p) || 'link';
      }
      gl.deleteShader(h.vs);
      gl.deleteShader(h.fs);
      if (!ok) { gl.deleteProgram(h.p); return { ok: false, log }; }
      return { ok: true, prog: h.p };
    }

    /* LOSS OF CONTEXT (#572).

       Driver reset, GPU process crash, or a long night
       Installing GPU takes away context: all programs, textures and
       tampons go with it. Nothing was resting and layer by layer
       The app would remain black until I reopened it.

       Listeners appear on the off-screen canvas (`gl2`), where the OWNER of the context
       Not on 2D canvas. `preventDefault` condition: without it browser context is not available at all
       It doesn't return it and `webglcontextrestored` never comes.

       The context we DROP BY ITSELF is not counted: `dispose` the context knowingly
       lossy (Chromium's active context limit); he lost back
       If desired, a discarded example could be resurrected.

       If the context of an abandoned canvas is later restored (to the new canvas
       (if the browser returned the old one after it was passed) immediately
       is left: otherwise, a context that no one draws will be considered effective.
       it would continue and fill the boundary to the detriment of the living layers. */
    _watchContext(canvas, gl) {
      if (!canvas || !canvas.addEventListener) return;
      canvas.addEventListener('webglcontextlost', (e) => {
        if (this._disposed || canvas !== this.gl2) return;
        if (e && e.preventDefault) e.preventDefault();
        if (!this._lost) this._lost = { at: performance.now(), restored: false };
      });
      canvas.addEventListener('webglcontextrestored', () => {
        if (this._disposed || canvas !== this.gl2) {
          const ext = gl.getExtension('WEBGL_lose_context');
          if (ext) ext.loseContext();
          return;
        }
        if (this._lost) this._lost.restored = true;
      });
    }

    /* At the beginning of frame: true if the context is intact. Restore browser if lost
       If you give it, it will be on the SAME canvas. If it does not, it will be on a NEW canvas when the time expires.
       It is set up from scratch. Nothing is drawn while waiting: on visible canvas
       the last frame remains and the preset clock stops — when it comes back,
       It drives from the ground. */
    _recover() {
      const gl = this.gl;
      /* If the event is missed, the context itself says it. preventDefault on this path
         may not have been called, so the browser won't return: when time expires
         Moving on to a new canvas. */
      if (!this._lost && gl && gl.isContextLost && gl.isContextLost()) {
        this._lost = { at: performance.now(), restored: false };
      }
      const L = this._lost;
      if (!L) return true;
      if (L.restored && gl && !gl.isContextLost()) {
        this._forgetGL();
        this._lost = null;
        this.recoveries = (this.recoveries || 0) + 1;
        this.recoveredBy = 'restored';
        return true;
      }
      if (performance.now() - L.at < RESTORE_WAIT_MS) return false;
      this._forgetGL();
      this.gl = null;
      this.gl2 = document.createElement('canvas');
      this._lost = null;
      this.recoveries = (this.recoveries || 0) + 1;
      this.recoveredBy = 'new-canvas';
      return true;
    }

    /* Objects of lost context are invalid: no need to delete, no need to delete
       Working doesn't do anything either. Names are forgotten that `_initGL` and lazy
       constructors (targets, flash, noise, user textures, preset
       shaders) all over again in the new context.

       JS SIDE REMAINS AS IS: preset object, equation pool (q
       variables, the state held by the preset), clock, automatic switching
       counter. The CONTENTS of the feedback buffer were in GPU memory and
       gone; preset starts flowing again from a black pad. lonely
       presets that filter the existing image (textured shapes, edge finding comp)
       It may remain dark for a while — this is not repair, but relief from loss.

       An incomplete preset transition is considered COMPLETE: the old preset
       Instead of recompiling the shaders, the new preset is applied directly. */
    _forgetGL() {
      for (const k of GL_NAMES) this[k] = null;
      this.targets = null;
      this.blur = null;
      this.flash = null;
      this.noise = null;
      this.samplers = null;
      this.userTex = {};
      this.warpPreset = null;
      this.compPreset = null;
      this.oldPreset = null;
      this.oldWarpPreset = null;
      this.oldCompPreset = null;
      this.oldRandPreset = null;
      this.blendProg = 0;
      this._fmt = null;
      this._staticFail = false;
      this._shadersLost = true;
      // Preset compiled in background was in dead context: request restarts
      this._pending = null;
      this._parallel = null;
      /* Sprite textures are also gone; the sprites THEMSELVES (their codes, variables,
         hours) remains, the textures are requested again in the next frame.
         The duration of pending initializations is reset in the new context.
         begins: they would fall immediately in the hour before the loss. */
      this._spriteTex = new Map();
      this.locSprite = null;
      if (this._spriteWait) for (const w of this._spriteWait) w.at = 0;
      // The texture, buffer, and fence of the light color readout were also in dead context (#621)
      this._rb = null;
    }

    _initGL(W, H) {
      /* "MilkDrop compatible" switch. Default is ON; if unknown (measurement
         (those that call like a harness) are still considered open because the correct one is
         it. The off state returns the previous approximate values ​​of the engine. */
      const acc = this._wantAcc !== false;
      if (!this.gl) {
        this.gl2.width = W;
        this.gl2.height = H;
        const gl = this.gl2.getContext('webgl2', {
          alpha: false, antialias: false, preserveDrawingBuffer: true,
        });
        if (!gl) {
          this.error = 'WebGL2 is missing. Update your graphics driver. If the driver does not provide WebGL2, MilkDrop cannot run on this display.';
          this._noCtxAt = performance.now();
          return false;
        }
        this.gl = gl;
        this._noCtxAt = 0;
        this._watchContext(this.gl2, gl);
      }
      /* FIXED RESOURCES: on initial installation and after context is restored
         (#572) — `_forgetGL` forgets names, reinstalls them here.
         A fixed shader that cannot be compiled is not retried every frame. */
      if (!this.warpFixed) {
        if (this._staticFail) return false;
        const gl = this.gl;
        /* Compiling in background (#573). Here, because when the context comes back
           extension must be requested again: object before loss is invalid. */
        this._parallel = gl.getExtension('KHR_parallel_shader_compile') || null;
        const warp = this._link(MESH_VERT, WARP_FIXED_FRAG);
        const comp = this._link(COMP_MESH_VERT, COMP_FIXED_FRAG);
        const blur = this._link(QUAD_VERT, BLUR_FRAG);
        const line = this._link(LINE_VERT, LINE_FRAG);
        const aal = this._link(AALINE_VERT, AALINE_FRAG);
        const fls = this._link(QUAD_VERT, FLASH_FRAG);
        if (fls.ok) {
          this.flashProg = fls.prog;
          this.locFlash = {
            uCur: gl.getUniformLocation(fls.prog, 'uCur'),
            uPrev: gl.getUniformLocation(fls.prog, 'uPrev'),
            uThresh: gl.getUniformLocation(fls.prog, 'uThresh'),
          };
        }
        const shtex = this._link(SHAPE_TEX_VERT, SHAPE_TEX_FRAG);
        if (!warp.ok || !comp.ok || !blur.ok || !line.ok || !aal.ok || !shtex.ok) {
          this.error = (warp.log || comp.log || blur.log || line.log ||
                        aal.log || shtex.log || 'shader');
          this._staticFail = true;
          return false;
        }
        this.aaProg = aal.prog;
        this.locAA = {
          uHalf: gl.getUniformLocation(aal.prog, 'uHalf'),
          uExt: gl.getUniformLocation(aal.prog, 'uExt'),
          uGain: gl.getUniformLocation(aal.prog, 'uGain'),
          uMax: gl.getUniformLocation(aal.prog, 'uMax'),
        };
        this.shapeTexProg = shtex.prog;
        this.locShapeTexSrc = gl.getUniformLocation(shtex.prog, 'uSrc');
        this.warpFixed = warp.prog;
        this.compFixed = comp.prog;
        this.blurProg = blur.prog;
        this.lineProg = line.prog;
        this.locLine = { uPointSize: gl.getUniformLocation(line.prog, 'uPointSize') };

        this.locWarpFixed = {
          uPrev: gl.getUniformLocation(this.warpFixed, 'uPrev'),
          uDecay: gl.getUniformLocation(this.warpFixed, 'uDecay'),
        };
        this.locComp = {
          uSrc: gl.getUniformLocation(this.compFixed, 'uSrc'),
          uGamma: gl.getUniformLocation(this.compFixed, 'uGamma'),
          uEchoAlpha: gl.getUniformLocation(this.compFixed, 'uEchoAlpha'),
          uEchoZoom: gl.getUniformLocation(this.compFixed, 'uEchoZoom'),
          uEchoOrient: gl.getUniformLocation(this.compFixed, 'uEchoOrient'),
          uFx: gl.getUniformLocation(this.compFixed, 'uFx'),
          uFxMd2: gl.getUniformLocation(this.compFixed, 'uFxMd2'),
          uWMain: gl.getUniformLocation(this.compFixed, 'uWMain[0]'),
          uWEcho: gl.getUniformLocation(this.compFixed, 'uWEcho[0]'),
        };
        this.locBlur = {
          uSrc: gl.getUniformLocation(this.blurProg, 'uSrc'),
          uStep: gl.getUniformLocation(this.blurProg, 'uStep'),
          uW: gl.getUniformLocation(this.blurProg, 'uW'),
          uD: gl.getUniformLocation(this.blurProg, 'uD'),
          uCenter: gl.getUniformLocation(this.blurProg, 'uCenter'),
          uNorm: gl.getUniformLocation(this.blurProg, 'uNorm'),
          uScale: gl.getUniformLocation(this.blurProg, 'uScale'),
          uBias: gl.getUniformLocation(this.blurProg, 'uBias'),
          uEdge: gl.getUniformLocation(this.blurProg, 'uEdge'),
          uSat: gl.getUniformLocation(this.blurProg, 'uSat'),
        };

        this._buildMesh();
        this._buildQuad();
        this._buildLine();
        this._buildNoise(acc);
        this._buildSamplers();
      }

      const gl = this.gl;
      if (this.gl2.width !== W || this.gl2.height !== H) {
        this.gl2.width = W;
        this.gl2.height = H;
        this._disposeTargets();
      }
      /* If the key is changed, the SIZE of the blurred stages changes; size
         Change requires reestablishing goals. */
      if (this.blur && this._blurAcc !== acc) this._disposeTargets();
      if (!this.targets) {
        this.targets = [this._makeTarget(W, H), this._makeTarget(W, H)];
        this.cur = 0;
        /* Blur levels are getting smaller and smaller: so is MilkDrop. shrink
           It is both cheap and gives a wider blur with a single pass.

           Horizontal and vertical transition writes to a SEPARATE dimension (`tmp` is horizontal, `out`
           target of the vertical). In the first stage, horizontal halves and vertical quarters
           coming down; Keeping it equal sets that level at twice the resolution of MilkDrop.
           He was leaving.

           Dimensions rounded to powers of 16 (x) and 4 (y): MilkDrop's
           own alignment. With the switch closed, the odds are down to the old three halvings.
           rotates — the alignment is there in both, it's just a few pixels. */
        this.blur = [];
        const ratios = acc ? BLUR_RATIOS : BLUR_RATIOS_LEGACY;
        const bsize = (r) => {
          const x = Math.floor((Math.max(W * r, 16) + 3) / 16) * 16;
          const y = Math.floor((Math.max(H * r, 16) + 3) / 4) * 4;
          return [x, y];
        };
        for (let i = 0; i < 3; i++) {
          const hs = bsize(ratios[i][0]);
          const vs = bsize(ratios[i][1]);
          this.blur.push({
            w: vs[0], h: vs[1],           // step size seen by the preset
            hw: hs[0], hh: hs[1],
            tmp: this._makeTarget(hs[0], hs[1]),
            out: this._makeTarget(vs[0], vs[1]),
          });
        }
        this._blurAcc = acc;
        /* MIPMAP + ANISOTROPIC STRAIN in turbid levels. This is the preset
           It reads the tissues by spreading them across its own warp network; a single layer texture
           It sizzles on receding surfaces. Mipmap is rewritten every frame.
           is being generated (at the end of `_buildBlur`), otherwise the texture will remain INCOMPLETE and
           It reads black — so it goes with the flag. */
        const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
        this._blurMip = true;
        for (const b of this.blur) {
          gl.bindTexture(gl.TEXTURE_2D, b.out.tex);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
          if (aniso) {
            gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT,
              gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT));
          }
          gl.generateMipmap(gl.TEXTURE_2D);
        }
        gl.bindTexture(gl.TEXTURE_2D, null);
      }
      return true;
    }

    /* The shape of the feedback buffer.

       8-bit integer is not enough in this loop: each frame reads the previous one and
       rewrites, so the quantization error accumulates PER FRAME. decay
       An 8-bit step with a value of 0.97 is swallowed in a few frames and
       Visible stripes remain in dark tones. Half floating point this
       eliminates it completely. If there is no plugin, it is reduced to 8 bits —
       The image is as good as before, not worse. */
    /* FORMAT OF THE FEEDBACK BUFFER — and why it's NOT FLOATING POINT.

       MilkDrop's buffer is an 8-bit integer, so each write is in the range [0,1]
       IT'S CLOSING. Its entire engine is based on this: blur chain
       fits the range to [0,1] with scale/bias and opens it back with `GetBlurN`,
       `decay` multiplies that docked value at each frame.

       We were using RGBA16F — for less banding. But half floating
       point DOES NOT interlock and shapes drawn with additive blending are unlimited
       It accumulates. We measured: raw values of the feedback buffer at 40 frames
       It was going up to 65504, the ceiling of the semi-float
       (`Stahlregen & Geiss - Witchcraft`, `YES - Daydreamer`). from him
       then each shader reading `sampler_main` will be filled with astronomical numbers
       It works and the preset fires. Closing the stages one by one
       found: source FIGURE drawing, largest value when closing shapes
       It goes down to 1.0.

       RGB10_A2 normalized: docks like MilkDrop, but channel
       gives 10 bits per head, not 8 — four times the size of MilkDrop
       tenderness. Banding justification is satisfied, docking semantics
       it's coming back. That's exactly what projectM's #895 wants.

       ALPHA 2 BIT and that's okay: our mix functions get the source alpha
       (`SRC_ALPHA`), not the target's. Alpha channel of the buffer
       There is no place to study.

       If the driver does not accept RGB10_A2 as frame buffer, switch to RGBA8
       is being deducted — MilkDrop's own depth, so the worst case is with it
       equalize. */
    _colorFormat() {
      if (this._fmt) return this._fmt;
      const gl = this.gl;
      this._fmt = this._fmtWorks(gl.RGB10_A2, gl.UNSIGNED_INT_2_10_10_10_REV)
        ? { internal: gl.RGB10_A2, type: gl.UNSIGNED_INT_2_10_10_10_REV }
        : { internal: gl.RGBA8, type: gl.UNSIGNED_BYTE };
      return this._fmt;
    }

    /* Can the format really be drawn? Just because `texImage2D` is successful
       Assuming is not enough: the texture is created but the frame buffer is missing
       and the screen goes silently black. */
    _fmtWorks(internal, type) {
      const gl = this.gl;
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, internal, 4, 4, 0, gl.RGBA, type, null);
      const fb = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE
        && gl.getError() === gl.NO_ERROR;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.deleteFramebuffer(fb);
      gl.deleteTexture(tex);
      return ok;
    }

    _makeTarget(w, h, fmt) {
      const gl = this.gl;
      const f = fmt || this._colorFormat();
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      /* It is separated by zero, not `null` (see `zeroPixels`). Alignment 1:
         The RGB line may not be a multiple of 4. */
      const format = f.format || gl.RGBA;
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, f.internal, w, h, 0, format, f.type, zeroPixels(gl, w, h, format, f.type));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const fb = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return { tex, fb, w, h };
    }

    _buildMesh() {
      const gl = this.gl;
      const n = this.meshX + 1;
      this.vao = gl.createVertexArray();
      this.vbo = gl.createBuffer();
      this.ibo = gl.createBuffer();
      this.verts = new Float32Array(n * (this.meshY + 1) * VSTRIDE);
      const idx = new Uint32Array(this.meshX * this.meshY * 6);
      let k = 0;
      for (let j = 0; j < this.meshY; j++) {
        for (let i = 0; i < this.meshX; i++) {
          const a = j * n + i;
          idx[k++] = a; idx[k++] = a + 1; idx[k++] = a + n;
          idx[k++] = a + 1; idx[k++] = a + n + 1; idx[k++] = a + n;
        }
      }
      this.indexCount = idx.length;
      const S = VSTRIDE * 4;
      gl.bindVertexArray(this.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
      gl.bufferData(gl.ARRAY_BUFFER, this.verts, gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, S, 0);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, S, 8);
      gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 2, gl.FLOAT, false, S, 16);
      gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 1, gl.FLOAT, false, S, 24);
      gl.enableVertexAttribArray(4); gl.vertexAttribPointer(4, 1, gl.FLOAT, false, S, 28);
      gl.enableVertexAttribArray(5); gl.vertexAttribPointer(5, 1, gl.FLOAT, false, S, 32);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
      gl.bindVertexArray(null);
    }

    _buildQuad() {
      const gl = this.gl;
      this.quadVao = gl.createVertexArray();
      this.quadVbo = gl.createBuffer();
      const d = new Float32Array([-1, -1, 3, -1, -1, 3]);   // single big triangle
      gl.bindVertexArray(this.quadVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.quadVbo);
      gl.bufferData(gl.ARRAY_BUFFER, d, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
      gl.bindVertexArray(null);
    }

    _buildLine() {
      const gl = this.gl;
      this.lineVao = gl.createVertexArray();
      this.lineVbo = gl.createBuffer();
      this.lineData = new Float32Array(512 * 6);
      /* SMOOTHED OUTPUT IN SEPARATE ARRAY AND TWICE LARGE: `smoothWave` each
         Since he puts a dot between the pair, 512 dots becomes 1023.
         Source and target must be separate — read forward two points
         He looks at it, if we had written it on the spot, it would have crushed the points that have not been read yet. */
      this.waveData = new Float32Array(SMOOTH_MAX * 6);
      gl.bindVertexArray(this.lineVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.lineVbo);
      /* VBO is divided according to the HIGHEST probability. Separating by `lineData`
         would be a silent error: a `bufferSubData` exceeding its capacity
         Depending on the driver, it either does not write at all or gives INVALID_VALUE, in both cases
         Only a SHORT wave appears on the screen — it does not appear to be an error. */
      gl.bufferData(gl.ARRAY_BUFFER, this.waveData, gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 24, 0);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 24, 8);
      gl.bindVertexArray(null);

      /* SEPARATE buffer for anti-aliased stripe: TWO vertices per point
         (opened), pos(2) side(1) col(4) = 7 floats per vertex
         period. Worst case is a smoothed closed curve: SMOOTH_MAX
         dot plus one more dot to close the strip. */
      this.aaVao = gl.createVertexArray();
      this.aaVbo = gl.createBuffer();
      this.aaData = new Float32Array((SMOOTH_MAX + 1) * 2 * 7);
      gl.bindVertexArray(this.aaVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.aaVbo);
      gl.bufferData(gl.ARRAY_BUFFER, this.aaData, gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 28, 0);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 28, 8);
      gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 28, 12);
      gl.bindVertexArray(null);

      /* SEPARATE buffer for textured shapes: pos(2) col(4) uv(2) per node.
         Sharing the same buffer would require changing the step width and
         In each case, a new notification would have to be made. */
      this.shapeTexVao = gl.createVertexArray();
      this.shapeTexVbo = gl.createBuffer();
      this.shapeTexData = new Float32Array(512 * 8);
      gl.bindVertexArray(this.shapeTexVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.shapeTexVbo);
      gl.bufferData(gl.ARRAY_BUFFER, this.shapeTexData, gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 32, 0);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 32, 8);
      gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 32, 24);
      gl.bindVertexArray(null);
    }

    /* Noise textures. 61% of presets want it.

       KNOWLEDGELY: MilkDrop images certain noise with its own setup
       distributes; We don't have them and we can't distribute them. Here with a seed generator
       Tissues are produced at the same SCALE and with the same structure. The pattern is exactly the same
       not, but much closer than an unattached (black) tissue — and the seed
       Since it is fixed, it gives the same result every time it is opened. */
    _buildNoise(accurate) {
      const gl = this.gl;
      this._dropNoise();
      let seed = 0x9e3779b9;
      const rnd = () => {
        seed ^= seed << 13; seed >>>= 0;
        seed ^= seed >> 17;
        seed ^= seed << 5; seed >>>= 0;
        return (seed >>> 8) / 16777216;
      };

      /* It fills BETWEEN the lattice points on a single axis.

         `step` is the index step of a texel on the axis to be filled, `n` o
         The number of texels on the axis, `lines` is the number of each line perpendicular to the axis.
         starting index. Three axes call the same body: per axis
         Copying would mean correcting the same mistake in three places.

         Non-linear CUBIC interpolation: at lattice points that are linear
         breaks the derivative and in magnified noise it breaks the grid pattern
         appears as . */
      const interpAxis = (px, step, n, zoom, lines) => {
        const row = new Float32Array(n * 4);
        for (const start of lines) {
          /* Copying line first: source mesh points when writing in place
             Even if it was not corrupted, the filled texel would be below the next intermediate value.
             would have input. */
          for (let i = 0; i < n; i++) {
            for (let c = 0; c < 4; c++) row[i * 4 + c] = px[(start + i * step) * 4 + c] / 255;
          }
          for (let i = 0; i < n; i++) {
            const f = i % zoom;
            if (f === 0) continue;
            const g = i - f;                       // bottom cage point
            const t = f / zoom;
            for (let c = 0; c < 4; c++) {
              const y0 = row[((g - zoom + n) % n) * 4 + c];
              const y1 = row[(g % n) * 4 + c];
              const y2 = row[((g + zoom) % n) * 4 + c];
              const y3 = row[((g + zoom * 2) % n) * 4 + c];
              const a0 = y3 - y2 - y0 + y1;
              const a1 = y0 - y1 - a0;
              const a2 = y2 - y0;
              const v = ((a0 * t + a1) * t + a2) * t + y1;
              px[(start + i * step) * 4 + c] = (v < 0 ? 0 : (v > 1 ? 1 : v)) * 255;
            }
          }
        }
      };

      /* Lattice noise: `zoom` random points at one-time intervals,
         with cubic interpolation between them. `zoom=1` means pure random.

         Value range MilkDrop's own range: zoomed
         216 in the textures, 256 in the other, and half the range is added on top.
         The total can exceed 255 and wraps the byte as it is written — this is a
         It's not an oversight, it's MilkDrop's behavior; presets to that distribution
         Written accordingly. */
      const lattice = (nx, ny, nz, zoom) => {
        const px = new Uint8Array(nx * ny * nz * 4);
        const range = zoom > 1 ? 216 : 256;
        const half = range >> 1;
        for (let i = 0; i < px.length; i++) px[i] = Math.floor(rnd() * range) + half;
        if (zoom > 1) {
          const lines = [];
          // X: lattice along y and z lines
          for (let z = 0; z < nz; z += zoom) {
            for (let y = 0; y < ny; y += zoom) lines.push((z * ny + y) * nx);
          }
          interpAxis(px, 1, nx, zoom, lines);
          // Y: in the lattice z slices, along each x column that is now occupied
          lines.length = 0;
          for (let z = 0; z < nz; z += zoom) {
            for (let x = 0; x < nx; x++) lines.push(z * ny * nx + x);
          }
          interpAxis(px, nx, ny, zoom, lines);
          if (nz > 1) {
            lines.length = 0;
            for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) lines.push(y * nx + x);
            interpAxis(px, nx * ny, nz, zoom, lines);
          }
        }
        return px;
      };

      /* OLD manufacturer — with “MilkDrop compatible” turned off. evenly distributed
         randomness, `smooth` is the average of 3x3 neighbors. There is no cage structure,
         so mq and hq were the SAME as each other; your key is off
         Its state gives back the image of that day. */
      const boxed = (nx, ny, nz, smooth) => {
        const px = new Uint8Array(nx * ny * nz * 4);
        for (let i = 0; i < px.length; i++) px[i] = Math.floor(rnd() * 256);
        if (!smooth) return px;
        const src = px.slice();
        const at = (x, y, z) => (((z + nz) % nz * ny + (y + ny) % ny) * nx + (x + nx) % nx) * 4;
        for (let z = 0; z < nz; z++) {
          for (let y = 0; y < ny; y++) {
            for (let x = 0; x < nx; x++) {
              for (let c = 0; c < 4; c++) {
                let s = 0, n = 0;
                for (let dz = (nz > 1 ? -1 : 0); dz <= (nz > 1 ? 1 : 0); dz++) {
                  for (let dy = -1; dy <= 1; dy++) {
                    for (let dx = -1; dx <= 1; dx++) {
                      s += src[at(x + dx, y + dy, z + dz) + c];
                      n++;
                    }
                  }
                }
                px[((z * ny + y) * nx + x) * 4 + c] = s / n;
              }
            }
          }
        }
        return px;
      };

      const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
      const upload = (size, depth, px) => {
        const tex = gl.createTexture();
        const tgt = depth > 1 ? gl.TEXTURE_3D : gl.TEXTURE_2D;
        gl.bindTexture(tgt, tex);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        if (depth > 1) {
          gl.texImage3D(tgt, 0, gl.RGBA8, size, size, depth, 0, gl.RGBA, gl.UNSIGNED_BYTE, px);
        } else {
          gl.texImage2D(tgt, 0, gl.RGBA8, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, px);
        }
        /* MIPMAP + ANISOTROPIC FILTER (#560, item 1). noise textures
           When dropped on a receding web, multiple
           sample needed; Without mipmap, remote areas sizzle. Cost
           on installation only: textures are generated once. */
        gl.generateMipmap(tgt);
        gl.texParameteri(tgt, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        gl.texParameteri(tgt, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        // Noise textures are sampled REPEATLY; preset to clamp aside
        // would leave a visible border in the pattern
        gl.texParameteri(tgt, gl.TEXTURE_WRAP_S, gl.REPEAT);
        gl.texParameteri(tgt, gl.TEXTURE_WRAP_T, gl.REPEAT);
        if (depth > 1) gl.texParameteri(tgt, gl.TEXTURE_WRAP_R, gl.REPEAT);
        if (aniso) {
          gl.texParameterf(tgt, aniso.TEXTURE_MAX_ANISOTROPY_EXT,
            gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT));
        }
        gl.bindTexture(tgt, null);
        return { tex, size, target: tgt };
      };

      /* The scales are MilkDrop's own scales. Previously mq and hq are the SAME
         It was produced with parameters; Preset requiring two separate textures
         It also had the same pattern. */
      const two = (size, zoom, smooth) => (accurate ? lattice(size, size, 1, zoom) : boxed(size, size, 1, smooth));
      /* Volume noise in both modes TRUE 3D: key values
         It changes, not the structure. In the past, 64x64 was two dimensional and
         `tex3D` was throwing z. */
      const three = (size, zoom, smooth) => (accurate ? lattice(size, size, size, zoom) : boxed(size, size, size, smooth));

      /* PIXELS ARE PRODUCED ONCE (#621, overall speed). Each producer
         starting from the same seed in the call, so the output is on each MilkDrop instance
         same; but on every layer installation (Automatic VJ MilkDrop
         on return) was being generated from scratch in JS: ~45 ms of the establishment frame
         (measured at 130 ms frame). Produced once per page
         hiding; Loading to the GPU is done again in every context. sequence
         the same as before — the flow of the generator depends on it. */
      const slot = accurate ? 1 : 0;
      const px = NOISE_PIXELS[slot] || (NOISE_PIXELS[slot] = {
        lq: two(256, 1, false),
        lqLite: two(32, 1, false),
        mq: two(256, 4, true),
        hq: two(256, 8, true),
        volLq: three(32, 1, false),
        volHq: three(32, 4, true),
      });
      this.noise = {
        lq: upload(256, 1, px.lq),
        lqLite: upload(32, 1, px.lqLite),
        mq: upload(256, 1, px.mq),
        hq: upload(256, 1, px.hq),
        volLq: upload(32, 32, px.volLq),
        volHq: upload(32, 32, px.volHq),
      };
      this._noiseAcc = !!accurate;
    }

    _dropNoise() {
      const gl = this.gl;
      if (!this.noise || !gl) { this.noise = null; return; }
      for (const k in this.noise) {
        const n = this.noise[k];
        if (n && n.tex) gl.deleteTexture(n.tex);
      }
      this.noise = null;
    }

    /* Sampler OBJECTS for filter/wrap variants.

       Why not texture parameter: same texture (mostly `sampler_main`)
       It is intended to be read both pointwise and filtered in the same frame. texture
       The object's own `texParameteri` state is odd; for two different readings
       Two different tissue copies would be required. Sampler object is connected to the UNIT,
       In other words, a single texture can be read from two units with two different settings.

       CAUTION: a sampler object connected to a volume
       CRUSHES parameters. That's why it never connects to volume 0 —
       `_bindMain` sets the wrapping there from the `wrap` setting of the preset and
       He would die silently. */
    _buildSamplers() {
      const gl = this.gl;
      const make = (filter, wrap) => {
        const s = gl.createSampler();
        const f = filter === 'nearest' ? gl.NEAREST : gl.LINEAR;
        const w = wrap === 'clamp' ? gl.CLAMP_TO_EDGE : gl.REPEAT;
        gl.samplerParameteri(s, gl.TEXTURE_MIN_FILTER, f);
        gl.samplerParameteri(s, gl.TEXTURE_MAG_FILTER, f);
        gl.samplerParameteri(s, gl.TEXTURE_WRAP_S, w);
        gl.samplerParameteri(s, gl.TEXTURE_WRAP_T, w);
        return s;
      };
      this.samplers = {
        'linear|repeat': make('linear', 'repeat'),
        'linear|clamp': make('linear', 'clamp'),
        'nearest|repeat': make('nearest', 'repeat'),
        'nearest|clamp': make('nearest', 'clamp'),
      };
      /* Detachable unit range. Fixed units of 0–9 built-ins.
         Measurement: one preset requires at most six derivatives, so 10–15 is enough
         and it fits perfectly within WebGL2's minimum guarantee of 16. The border again
         is also asked from the driver — it cannot be a driver below the minimum, but
         If there is a higher one, more is used. */
      this.unitMax = Math.min(32, gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS) || 16);
    }

    /* Flash limiting toggle. Order:

       1. Reduce raw frame to 32x32 and produce mipmap — smallest step whole
          average of the square.
       2. Draw delimiter ON SCREEN: raw frame, previous displayed frame,
          and two averages.
       3. Copy screen to `prev` — what the next frame will compare
          It must be the SHOWN frame and not the RAW frame, otherwise a flashing
          The preset stops halfway again with each frame and the limitation is never set.
          does not converge.
       4. Trade your average copies.

       `copyTexSubImage2D` is a full size copy but remains within the GPU;
       Before drawing the alternative to the screen, draw it on an intermediate texture and then draw it on the screen.
       It would be drawing again, so another full screen drawing. */
    _flashPass(gl, fl, GW, GH, step) {
      const L = this.locFlash;
      // 1. mipmap chain for average of this frame
      gl.bindTexture(gl.TEXTURE_2D, fl.raw.tex);
      gl.generateMipmap(gl.TEXTURE_2D);

      // 2. limiter, directly to the screen
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, GW, GH);
      gl.disable(gl.BLEND);
      gl.useProgram(this.flashProg);
      gl.bindVertexArray(this.quadVao);
      gl.uniform1i(L.uCur, 0);
      gl.uniform1i(L.uPrev, 1);
      gl.uniform1f(L.uThresh, flashThreshold(step));
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, fl.raw.tex);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, fl.prev.tex);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindVertexArray(null);

      /* 3. Save the SHOWN frame — not the raw frame. Comparison
         measure the change on the screen; If we compared it to the raw frame, it would burn
         a fading preset reproduces the same jump in every frame,
         the constraint does not converge at all and the display continues to fade at half amplitude
         would. With this, the series overlaps the previous one and the amplitude
         It really comes down to the brink. */
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, fl.prev.tex);
      gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, GW, GH);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.bindTexture(gl.TEXTURE_2D, null);
    }

    /* Flash limit targets are set ON REQUEST.

       Not a single texture is separated when closed: three full size at 1920x1080
       The target is 25 MB and someone who doesn't use the feature shouldn't pay for it.

       `lum` copies 32x32: searched number is a single average, full size mipmap
       There would be a real filler cost per frame to produce. both
       are used interchangeably — one is the average of this square, the other is a
       the previous one. */
    _ensureFlash(W, H) {
      const gl = this.gl;
      if (this.flash && this.flash.w === W && this.flash.h === H) return this.flash;
      if (this.flash) {
        const kill = (t) => { if (t) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fb); } };
        kill(this.flash.raw); kill(this.flash.prev);
      }
      /* Both are RGB8, NOT a feedback format — and NO ALPHA.

         `prev` is populated with `copyTexSubImage2D` from the screen. Context
         It is installed with `alpha: false`, meaning that the default framebuffer
         NO alpha channel; copying a component that is not in the source to the target
         INVALID_OPERATION. We measured: GL error 1282 per frame on RGBA8 target,
         RGB8 is clean. `raw` is also in the same format, both have the same sensitivity
         compare. 8 bits are enough here: they are used for feedback.
         It does not enter, it goes directly to the screen. */
      const disp = { internal: gl.RGB8, format: gl.RGB, type: gl.UNSIGNED_BYTE };
      this.flash = {
        w: W, h: H,
        raw: this._makeTarget(W, H, disp),
        prev: this._makeTarget(W, H, disp),
      };
      /* MIPMAP FILTER CONDITION: the average is read from the smallest level and
         `_makeTarget` leaves textures flat LINEAR. If they had stayed like that
         `textureLod` would give rank 0 and the "average" would be a single texel
         would happen — the delimiter would look at a completely wrong number.

         The chain is generated once here, which is the mipmap of `prev` in the first frame.
         Don't miss it; An incomplete chain texture is undefined at each sampling.
         It is read. */
      for (const t of [this.flash.raw, this.flash.prev]) {
        gl.bindTexture(gl.TEXTURE_2D, t.tex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        gl.generateMipmap(gl.TEXTURE_2D);
      }
      gl.bindTexture(gl.TEXTURE_2D, null);
      return this.flash;
    }

    _disposeTargets() {
      const gl = this.gl;
      if (!gl) return;
      const kill = (t) => { if (t) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fb); } };
      if (this.targets) { this.targets.forEach(kill); this.targets = null; }
      if (this.blur) { this.blur.forEach((b) => { kill(b.out); kill(b.tmp); }); this.blur = null; }
      if (this.flash) {
        kill(this.flash.raw); kill(this.flash.prev);
        this.flash = null;
      }
    }

    // ------------------------------------------------------------- preset
    /* AUTOMATIC SWITCH. The rules are in `shared/milkdrop-cycle.js` and are testable;
       Here we just give the list and the time.

       The selection is NOT written to the SETTINGS. If it were written, each pass is a configuration dispatch,
       there would be a synchronous rewrite of settings.json on each submit —
       With source `.milk`, every two seconds. preset in setting
       it remains the one the user last selected MANUALLY; What is the engine at that moment?
       It says what it has drawn with `presetName()` and the panel shows it. */
    /* MEASUREMENT (#571): beat information only when the pitch unit is the measure. tempo
       extrapolated from the visualizer's OWN voice: Auto VJ's
       on the panel, and the panel's loop stops when the visualizer covers it —
       This is the reason why automatic switching was on the engine side.
       (shared/milkdrop-cycle.js). Clock motor step: offline out
       In streaming, measurements are counted in video time.

       BPM lock and number of beats in the measure are adjusted from Auto VJ's setting.
       (`autovj.bpmLock`, `autovj.beatsPerBar`) — on purpose: app's only
       That's the tempo lock, tap tempo is also written there. Two separate BPM on screen
       Having it locked would mean two different tempos. */
    _beat(audio, cfg, step) {
      const md = cfg.milkdrop || {};
      const TM = typeof window !== 'undefined' && window.SVTempo;
      if (md.autoNextUnit !== 'bars' || !TM || !TM.Tempo) { this._tempo = null; return null; }
      if (!this._tempo) { this._tempo = new TM.Tempo(); this._tempoT = 0; }
      const tp = this._tempo;
      const av = cfg.autovj || {};
      const bpb = Math.round(Number(av.beatsPerBar));
      tp.beatsPerBar = bpb >= 1 && bpb <= 16 ? bpb : 4;
      const lock = Math.round(Number(av.bpmLock)) || 0;
      if (lock > 0) { if (tp.locked !== lock) tp.setLock(lock); } else if (tp.locked) tp.setLock(0);
      this._tempoT += step;
      tp.update(audio, this._tempoT, step);
      return { bpm: tp.bpm || 0, onBar: tp.onBar(), beatsPerBar: tp.beatsPerBar };
    }

    _autoCycle(cfg, step, audio) {
      const C = typeof window !== 'undefined' && window.SVMilkdropCycle;
      const PR = typeof window !== 'undefined' && window.SVPresets;
      if (!C || !PR || !PR.byKind) return;
      if (!this.cycle) this.cycle = new C.Cycle();
      /* The list is built ONLY when needed: `byKind`
         copies and filters presets, and a single MilkDrop package contains hundreds of
         It brings preset. With autoswitch off—this is the default—every
         In a square frame an array of hundreds of elements would be constructed. */
      const listOf = () => PR.byKind('milkdrop');
      /* Has the part changed (#582) — also asked while watching: an engine watching
         When you become a leader later, do not trigger a change that has already passed. */
      const trackNew = this._trackChanged();
      /* FOLLOWING THE LEADER. If each screen ran a separate counter, it would run in random order.
         it would show different presets and the panel would show which one was live.
         he couldn't say. ONE engine makes the choice: the first visualizer
         window, otherwise the Spout/Syphon window, or otherwise the panel
         preview. The selection goes to the main process with the message that it measures ~30 Hz and
         from there to other windows, Spout/Syphon and web output
         Distributed as `SVMdFollow` (#585); The preview is watching in any case.
         When "Each screen chooses itself" is on, the main process does not distribute.

         When the message is interrupted, the viewer returns to his own counter and continues until that moment.
         continues from the preset it followed. That's why when the leader closes
         no leap: the new leader wins the last election of the old, with the same seed,
         It shows. This variable is never written in the exporter.

         Must match `base`: immediately after manual selection, an old
         It could be a message. Watching it blends the new preset back into the old one,
         The next message is new again — two passes on the screen in a row.
         However, an election made on top of the election with the SAME hand is being watched. */
      const FOLLOW_MS = 1500;
      const F = typeof window !== 'undefined' && window.SVMdFollow;
      if (F && F.base === (this._manualKey || '') && (performance.now() - F.at) < FOLLOW_MS) {
        this.cycle.reset();
        /* The leader prepares the next one in advance and the follower prepares it (#573);
           The list is searched only when the next one changes. */
        if (F.next && F.next !== this._nextSeen && this._compileAsync()) {
          this._nextSeen = F.next;
          const n = listOf().find((x) => x && x.id === F.next);
          if (n) this._prefetch(n);
        }
        if (!F.id) { this.autoPick = null; return; }
        if (this.autoPick && this.autoPick.id === F.id) return;
        const f = listOf().find((x) => x && x.id === F.id);
        /* It makes the hard transition without interference in the preview: visualizer cuts
           If the preview blended, the two would look different for a second. */
        if (f) {
          this.autoPick = {
            // Source not listed in web output (#574): Requests `_ensurePreset`
            id: f.id, name: f.name || '', source: f.source || '', lazy: !!f.lazy && !f.source, cut: !!F.cut,
            blend: typeof F.blend === 'number' ? F.blend : null,
            // Leader's seed: same rand_preset and same migration pattern (#585)
            seed: Number.isInteger(F.seed) ? F.seed : null,
          };
        }
        return;
      }
      /* The list is created if the timer or hard transition is on; both
         There's no point in setting up an array of hundreds of elements per frame when it's off. */
      const md = this._cycleMd(cfg);
      const o = C.normalize(md);
      const beat = this._beat(audio, cfg, step);
      this._barsOf = o.bars;
      /* POOL (#576): auto switch only from favorites or a tag
         can choose. The filter is where the list is set up, i.e. the scheduler, hard
         Migration, part replacement, and precompilation see the same pool. pool
         If it is empty or a single preset, the loop says this for its own reason (EMPTY,
         ALONE). Points and favorites are based on the show, not the stage (see
         `_cycleMd`). */
      const lib = cfg.milkdropLibrary || {};
      const LB = typeof window !== 'undefined' && window.SVMilkdropLibrary;
      const poolList = () => (LB ? LB.pool(listOf(), md, lib) : listOf());
      const list = o.seconds > 0 || o.bars > 0 || o.hardCut !== 'off' ? poolList() : [];
      const cur = this.autoPick ? this.autoPick.id : ((cfg.milkdrop && cfg.milkdrop.presetId) || '');
      /* Hard transition looks at the bands of the PREVIOUS frame: analysis of this frame
         It is done after the preset is loaded. Cutting in MilkDrop, from analysis
         It appears on the screen on the next load — that is, one frame later. */
      let p = this.cycle.step(step, md, list, cur, this._rel, lib.ratings, beat);
      /* WHEN THE TRACK CHANGE (#582) next preset. Only the LEADER chooses —
         the audience proceeded to the leader's choice above; each screen on its own
         If it were, #585's "same preset on every screen" would be broken. List
         may not have been set when the timer was off; It is only established at that moment. */
      if (!p && trackNew && o.onTrack) p = this.cycle.onTrack(md, list.length ? list : poolList(), cur, lib.ratings);
      /* PRECOMPILE THE NEXT ONE (#573). Loop one second before change
         makes the next selection and the engine renders its shaders in the background.
         compiles; When the time comes, the compilation is finished and the change - measurement
         on the beat in the mode — comes without waiting. Only hard transition
         If it is on, the remaining time is counted as zero: the next one is always kept ready,
         The cut comes without waiting. */
      if (!p && list.length > 1 && this._compileAsync() && this.cycle.remaining(md) < PREFETCH_S) {
        const u = this.cycle.upcoming(md, list, cur, lib.ratings);
        if (u) this._prefetch(u);
      }
      if (p) {
        this.autoPick = {
          id: p.id, name: p.name || '', source: p.source || '', lazy: !!p.lazy && !p.source, cut: this.cycle.cut,
          blend: this.cycle.blend,
          /* This is the seed of the election (#585). It goes to the audience with the choice;
             it's not pulling from the loop's own random flow, the sequence selection
             Don't be affected by this. */
          seed: (Math.random() * 4294967296) >>> 0,
        };
      }
    }

    /* REDUCE MOVEMENT (#581). The operating system reduces movement
       when you want (`prefers-reduced-motion: reduce`; on Windows
       Accessibility › Visual effects › Animation effects off) flash
       The limiter remains open, there is no harsh transition in the rise of the sound and
       Transitions take a long time. `milkdropControl.reduceMotion`:
         'system' — monitor system (default)
         'on' — decrease even if the system does not want it to
         'off' — throttle (override) even if the system requests it
       'system' in export and measurement scripts (`SVMilkdropSync`)
       not enforced: a video depends on the accessibility setting of the machine that produced it.
       should not be connected. 'on' is the user's choice, valid there too. */
    _reducedMotion(cfg) {
      const mode = cfg && cfg.milkdropControl && cfg.milkdropControl.reduceMotion;
      if (mode === 'off') return false;
      if (mode === 'on') return true;
      if (typeof window === 'undefined' || window.SVMilkdropSync === true) return false;
      if (this._rmq === undefined) {
        this._rmq = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
      }
      return !!(this._rmq && this._rmq.matches);
    }

    /* SETTING SEEN BY THE LOOP. The key and points are the show, not the scene:
       Not in the `milkdrop` block, but in the two blocks next to it (defaults.js). lock
       It is given to the loop as part of `md`. When reducing movement (#581)
       There is no cut in the rise of the sound and the cycle is with the long passage of the engine
       plans: the life of the preset begins with the transition (MilkDrop), complete on the screen
       The display time remains as set, and 'progress' follows the same plan.
       You get to 1. It's not written into the setting itself; object only when necessary
       being copied. */
    _cycleMd(cfg) {
      const ctl = cfg.milkdropControl || {};
      let md = ctl.locked === true ? Object.assign({}, cfg.milkdrop, { locked: true }) : cfg.milkdrop;
      if (this._reduced) md = Object.assign({}, md, { hardCut: 'off', blendTime: BLEND_MAX });
      return md;
    }

    /* TRACK PLAYING (#582): Has a new track started? ID title, artist
       and album. The first piece seen is not counted as a change (it appears when the application is opened).
       track already playing); in the empty state — the space between two pieces is new
       not a piece, and if the same piece continues after the gap, there is no change.
       There is no Now Playing in the exporter: it is not triggered at all. */
    _trackChanged() {
      const st = typeof window !== 'undefined' && window.SVNowLive && window.SVNowLive.state;
      const key = st && st.has && st.title ? [st.title, st.artist || '', st.album || ''].join('\n') : '';
      if (!key) return false;
      const prev = this._trackKey;
      this._trackKey = key;
      return prev !== undefined && prev !== key;
    }

    /* The preset drawn at that moment. `id: null` = auto switch has not selected anything,
       The preset in the setting (selected manually) is drawn. `base` which hand selection
       The preview we're on distinguishes this from the corny message.
       Status of `bars` measurement mode; The panel shows the size counter from here,
       not from his own tempo estimate — two separate estimates, two separate BPMs
       he would say. */
    livePreset() {
      const a = this.autoPick;
      const tp = this._tempo;
      return {
        id: a ? a.id : null, name: a ? (a.name || '') : null, base: this._manualKey || '',
        cut: !!(a && a.cut),
        blend: a && typeof a.blend === 'number' ? a.blend : null,
        seed: a && Number.isInteger(a.seed) ? a.seed : null,
        // Precompiled next (#573): viewers are also preparing it
        next: this._pending && this._pending.early ? this._pending.id : null,
        bars: tp && this.cycle ? {
          bpm: Math.round(tp.bpm || 0), count: this.cycle.barCount, of: this._barsOf || 0,
          noTempo: this.cycle.reason === 'NOTEMPO',
        } : null,
      };
    }

    _ensurePreset(cfg) {
      const c = cfg.milkdrop || {};
      /* HAND SELECTION AUTOMATIC CRUSHES. When the user selects a preset from the list
         identity in the setting changes; At that moment, the automatic selection is released and the counter
         is reset, otherwise the preset it has selected will not even continue until the next tick.
         He might not have stopped.
         In addition to the length, the key also carries the summary of the resource: the same
         A new text (MCP record) of length is refreshed on the screen. seed
         it still comes from identity and length; randomness when summary changes
         Don't splash. */
      const MD = window.SVMilkdrop;
      const tagOf = (slot, text) => {
        const t = text || '';
        const srcKey = slot + 'Src';
        const tagKey = slot + 'Tag';
        if (this[srcKey] === t) return this[tagKey];
        this[srcKey] = t;
        this[tagKey] = (MD && MD.sourceTag) ? MD.sourceTag(t) : String(t.length);
        return this[tagKey];
      };
      const man = (c.presetId || '') + '|' + (c.source || '').length;
      if (man !== this._manualKey) {
        this._manualKey = man;
        this.autoPick = null;
        if (this.cycle) this.cycle.reset();
      }
      const a = this.autoPick;
      /* SELECTION FROM ROAD (#574, web out): list MilkDrop
         carries its presets without resources; The source is requested with the ID and until it arrives
         The preset (and the ongoing transition) on the screen continues to be drawn until */
      if (a && a.lazy) {
        const s = this._lazySource(a.id);
        if (s === null) return;
        // Failed to retrieve (deleted, no server): leaving selection instead of falling to default
        if (!s) { this.autoPick = null; return; }
        a.source = s;
        a.lazy = false;
      }
      const baseKey = a
        ? (a.id + '|' + (a.source || '').length + '#' + tagOf('a', a.source))
        : (man + '#' + tagOf('m', c.source));
      /* MILKDROP 3 DOUBLE PRESET (.milk2, #567): loaded in two stages.
         Stage 1 sets up the first preset with a hard transition; 2nd stage to second
         TRANSITION starts and the transition is frozen where the file says it is.
         So compiling two presets, two hours and mix per node
         it goes through the same path of ordinary passage. The second stage is the first
         It starts when the shaders are ready (next frame). */
      const rawSrc = (a ? a.source : c.source) || defaultSource();
      const dbl = MD && MD.parseMilk2 ? MD.parseMilk2(rawSrc) : null;
      if (dbl) {
        const d = this._double;
        if (!d || d.key !== baseKey) this._double = { key: baseKey, stage: 1, info: dbl };
        else if (d.stage === 1 && this.presetKey === baseKey + '#1' && this.preset && !this._pending) d.stage = 2;
      } else {
        this._double = null;
      }
      const stage = dbl ? this._double.stage : 0;
      const key = stage === 1 ? baseKey + '#1' : baseKey;
      if (key === this.presetKey && this.preset) {
        /* If the selection is undone while compiling, half-work is thrown away (#573). beforehand
           compiled NEXT remains: it awaits change. */
        if (this._pending && !this._pending.early) { this._dropJob(this._pending.job); this._pending = null; }
        return;
      }
      /* TRANSITION only starts with a REAL change: the previous one on first load.
         There is no such thing as preset.

         The previous preset and its COMPILED shaders are moved to the old slot;
         old programs live through the transition and only `_dropOld` them
         deletes. Migration must occur BEFORE the new preset is installed — after
         If it were, the old preset would be lost.

         THE NEW SLOT IS IMMEDIATELY EMPTYED and this condition: the two spaces contain the SAME object
         shows, `_buildPresetShaders` is the first thing to do
         It calls `_releasePresetProgs()` and deletes `this.warpPreset.prog`.
         If we had not emptied the programs of the old preset at the very beginning of the transition,
         would be deleted; `useProgram` in a deleted program INVALID_OPERATION
         It doesn't connect ANYTHING, so the drawing of the old preset is at that moment.
         It was done with another connected program. Old preset on the screen
         its color would still be visible — but not from its shader, but from the feedback
         from the mark left on his bumper. */
      /* Hard transition does not interfere: MilkDrop it with `LoadRandomPreset(0.0f)`
         loading (milkdropfs.cpp:891). Say "cut now" manually (#570): panel
         writes the ID of the new selection to `milkdropControl.cutTo`. */
      const cutTo = cfg.milkdropControl && cfg.milkdropControl.cutTo;
      /* A tracker that reduces movement (#581; e.g. web browser on another machine)
         exit) also shows the leader's harsh transition. */
      const cutNow = a ? (a.cut && !this._reduced) : (!!cutTo && cutTo === c.presetId);
      /* In meter mode, the loop rounds the time to the full beat (#571); in that election
         That is used, not the time in the setting. */
      const want = a && typeof a.blend === 'number' ? a.blend : +c.blendTime || 0;
      /* Transition while reducing travel (#581) LONG: limit of the motor. by hand
         "cut now" is a clear command, it stays; spontaneous hard transition
         is already closed in the loop. */
      const bt = stage === 1 ? 0 : stage === 2 ? 1
        : cutNow ? 0 : (this._reduced ? BLEND_MAX : Math.max(0, Math.min(BLEND_MAX, want)));
      /* Seed of change (#585): in automatic selection, the voter (leader window or
         also monitored) gives, in manual selection from the selection itself. */
      const seedIdent = a ? (a.id + '|' + (a.source || '').length) : ((c.presetId || '') + '|' + (c.source || '').length);
      const seed = a && Number.isInteger(a.seed) ? a.seed >>> 0 : hashSeed(stage === 1 ? seedIdent + '#1' : seedIdent);
      const src = stage ? this._double.info.presets[stage - 1] : rawSrc;
      /* THE OLD PRESET REMAINS UNTIL THE NEW PRESET IS READY (#573).

         The compilation starts in the background and ends with this frame: on the screen
         The running preset (and the running transition, if any) continues to be drawn.
         Change — including the start of transition — but with a schedule of two phases
         It is done when it is ready; so the transition is a half compiled one
         It starts not with a preset, but with a ready-made preset. Wait a few frames.

         SYNCHRONOUS REMAINING STATES: first load (nothing else to show
         none, waiting means a blank screen), drivers without the extension
         and offline jobs (`SVMilkdropSync`): a preset on export
         It doesn't depend on the speed of the compilation in which frame it appears, it's the same job.
         should give the video; measurement scripts also with previous runs
         must remain comparable. */
      let job = null;
      if (this._compileAsync()) {
        const P = this._pending;
        if (!P || P.key !== key) {
          if (P) this._dropJob(P.job);
          this._pending = { key, job: this._beginStages(src) };
          return;
        }
        /* The job of an orphaned change in the precompiled sequence: next
           precompiling shouldn't throw it away. */
        P.early = false;
        if (!this._stagesReady(P.job)) return;
        job = P.job;
        this._pending = null;
      }
      this._dropOld();
      if (this.presetKey && this.preset && bt > 0) {
        this.oldPreset = this.preset;
        this.oldWarpPreset = this.warpPreset;
        this.oldCompPreset = this.compPreset;
        this.warpPreset = null;
        this.compPreset = null;
        this.oldRandPreset = this.randPreset;
        this.oldTime = this.time;
        this.oldPresetTime = this.presetTime;
        this.blendProg = 0;
        this.blendDur = bt;
        this.blendDirty = true;
        // Crossing pattern from a separate stream of the same seed
        this._blendSeed = (seed ^ 0x85ebca6b) >>> 0;
      }
      /* The second stage of the double preset: the transition never ends, the mix is
         It stands at point and the pattern is from the file. As for another preset
         (stage 0) they both get up. */
      if (stage === 2 && this.oldPreset) {
        this.blendFrozen = this._double.info.progress;
        this.blendProg = this.blendFrozen;
        this._blendForced = this._double.info;
        this.blendDirty = true;
      } else if (stage !== 2) {
        this.blendFrozen = null;
        this._blendForced = null;
      }
      this.presetKey = key;
      const M = window.SVMilkdrop;
      if (!M) { this.error = 'MilkDrop engine is unavailable'; this.preset = null; this._dropJob(job); return; }
      /* Hiding source: shaders from it after context loss (#572)
         It is recompiled, without touching the preset object. */
      this._presetSrc = src;
      /* Reading file by compatibility key (#580): MilkDrop when open
         with reading (`readMilk`), with the old parser when off. to default
         not released — Preset's default is on. */
      this.preset = new M.Preset(src, { seed: 1234, accurate: this._wantAcc !== false, format: this._wantFmt });
      this.error = this.preset.errors.join(' | ');
      this.frameNo = 0;
      this.presetTime = 0;
      /* rand_preset float4 in MilkDrop: fixed FOUR random per preset
         number Keeping the tip compiles on presets that read `rand_preset.w`
         was dropping ("vector field selection out of range"). numbers
         from the seed of change: the same choice, the same four numbers on every screen. */
      const R = seededRandom(seed);
      this.randPreset = [R(), R(), R(), R()];
      this._buildPresetShaders(src, job);
    }

    /* Background compilation only: extension exists, there is nothing to be maintained on the screen
       preset exists and the job is not offline (see `_ensurePreset`). */
    _compileAsync() {
      if (!this._parallel || !this.gl || !this.preset || !this.presetKey) return false;
      return !(typeof window !== 'undefined' && window.SVMilkdropSync === true);
    }

    /* PREVIOUSLY starts the compilation of the next preset (#573). One that lasts
       the compilation of change remains untouched; to the preset on the screen. change
       As for `_ensurePreset`, it finds this job ready and uses it, another
       If the preset comes, the job is started. */
    /* WHEN RESOURCES ARE REQUIRED (#574). MilkDrop presets are listed in the web output
       unsourced (publish server `publicPresets`): a collection of 10,347 presets
       The library was sending 116 MB to each client with each exchange. Source
       is requested with your ID and when it arrives, it is written to the record in the list - again
       not wanted. return: source; null if the request is on the way; if not received ''. */
    _lazySource(id) {
      const S = typeof window !== 'undefined' && window.SVPresets;
      const p = S && typeof S.get === 'function' ? S.get(id) : null;
      if (p && typeof p.source === 'string' && p.source) return p.source;
      const api = typeof window !== 'undefined' && window.api;
      if (!api || typeof api.milkdropPresetSource !== 'function') {
        /* Preset without welding but no bridge to ask for. Only web out today
           receives an unsourced list; choice if one day gets another page
           It should not be left silently, it should appear once in the console. */
        if (!this._srcWarned) {
          this._srcWarned = true;
          if (typeof console !== 'undefined' && console.warn) console.warn('[milkdrop] Preset has no source and the source bridge is unavailable: ' + id);
        }
        return '';
      }
      const box = this._srcReq || (this._srcReq = new Map());
      const r = box.get(id);
      if (r) return r.done ? r.source : null;
      const rec = { done: false, source: '' };
      box.set(id, rec);
      Promise.resolve(api.milkdropPresetSource(id)).then((s) => {
        rec.done = true;
        rec.source = typeof s === 'string' ? s : '';
        if (p && rec.source) p.source = rec.source;
      }, () => { rec.done = true; });
      return null;
    }

    _prefetch(p) {
      /* Source not listed in web output (#574): first job of precompiling
         requesting the resource; As for the compilation source at the next opportunity. */
      if (p.lazy && !p.source) {
        const s = this._lazySource(p.id);
        if (s === null) return;
        p = Object.assign({}, p, { source: s });
      }
      const text = p.source || '';
      let tag = this._preTag;
      if (this._preSrc !== text) {
        const MD = window.SVMilkdrop;
        this._preSrc = text;
        tag = this._preTag = (MD && MD.sourceTag) ? MD.sourceTag(text) : String(text.length);
      }
      const key = p.id + '|' + text.length + '#' + tag;
      if (key === this.presetKey) return;
      const P = this._pending;
      if (P && (!P.early || P.key === key)) return;
      if (P) this._dropJob(P.job);
      this._pending = { key, id: p.id, early: true, job: this._beginStages(p.source || '') };
    }

    /* It ends the migration and releases the programs of the old preset.
       Programs are deleted here, not in `_buildPresetShaders`: that's where
       it looks only at the NEW nest and the old nest is drawn across the passage. */
    /* The compatibility key also selects the rule by which the file is READ (#580):
       when it's on it reads MilkDrop, when it's off it's the old parser. reading
       It is done while setting the preset (`readAcc`). When the key is turned two
       If the reading is decomposed in this file, the preset is re-established — equation
       The situation starts from the beginning, if it continues, the transition is stopped and the stages are
       re-establishing; If it does not decompose, only the sign is updated. beforehand
       An established preset is also captured here. Return: reinstalled? */
    /* FORMAT (#567) is also here: MilkDrop 2 / 3 setting is changed and this preset
       If the rule (slot and q number) by which it is read changes, the preset is re-set.
       is being established; If it does not change (A preset MD2 is automatically counted as MD2).
       It stays in place when you switch to the setting). */
    _syncReading() {
      const wantAcc = this._wantAcc !== false;
      if (!this._presetSrc || !this.preset) return false;
      const M = window.SVMilkdrop;
      const fmt = this._wantFmt || 'auto';
      // Called on every frame: text not scanned if setting and reading are the same
      if (this.preset.readAcc === wantAcc && this.preset.format === fmt) return false;
      const fmtMoved = !!M.isMd3 && M.isMd3(fmt, this._presetSrc) !== !!this.preset.md3;
      if (this.preset.readAcc === wantAcc && !fmtMoved) { this.preset.format = fmt; return false; }
      if (fmtMoved || (this.preset.readAcc !== wantAcc && M.readingsDiffer && M.readingsDiffer(this._presetSrc))) {
        this._dropOld();
        this.preset = new M.Preset(this._presetSrc, { seed: 1234, accurate: wantAcc, format: fmt });
        this.error = this.preset.errors.join(' | ');
        this._stagesAcc = null;
        return true;
      }
      this.preset.readAcc = wantAcc;
      return false;
    }

    _dropOld() {
      const gl = this.gl;
      if (gl) {
        if (this.oldWarpPreset && this.oldWarpPreset.prog) gl.deleteProgram(this.oldWarpPreset.prog);
        if (this.oldCompPreset && this.oldCompPreset.prog) gl.deleteProgram(this.oldCompPreset.prog);
      }
      this.oldPreset = null;
      this.oldWarpPreset = null;
      this.oldCompPreset = null;
      this.oldRandPreset = null;
      this.blendProg = 0;
    }

    /* It translates and compiles the preset's warp/comp shaders.

       A stage that does not compile falls into the FIXED PATH, the preset is not rejected altogether:
       Its comp still flows correctly with a preset warp that doesn't compile. reason
       It stops in `shaderNote` because it "works" to silently fall into the fixed path
       It means appearing and giving a completely different image. */
    _buildPresetShaders(src, job) {
      const gl = this.gl;
      const T = window.SVMilkdropShader;
      this._releasePresetProgs();
      this.warpPreset = null;
      this.compPreset = null;
      this.shaderNote = '';
      this._shadersLost = false;
      // The rule that selects stages depends on the compliance key (#580): re-established when changed
      this._stagesAcc = job ? job.acc : this._wantAcc !== false;
      if (!gl || !T || !this.preset) { this._dropJob(job); return; }
      /* If there is a job prepared in the background, then it should be started now and run immediately.
         finishing — the old synchronous way, with the same steps. */
      const j = job || this._beginStages(src);
      this._stagesAcc = j.acc;
      const notes = [];
      this.warpPreset = this._finishStage(j.warp, notes);
      this.compPreset = this._finishStage(j.comp, notes);
      this.shaderNote = notes.join(' | ');
    }

    /* It TRANSLATING two stages and STARTING their compilation, not waiting for the result.
       The translation error never goes to compile; The note is carried in stages so that
       Let `shaderNote` install in the same order as before (warp first, then comp). */
    _beginStages(src) {
      const T = window.SVMilkdropShader;
      const M = window.SVMilkdrop;
      /* When compliance is on, the stage is selected by MilkDrop's rule: VERSION, not text
         (shared/milkdrop.js `stagePlan`, #580). Stage with version 0
         the text is unreadable; MilkDrop to the stage with version but no text
         The values in the file written during the installation are given to the embedded shader.
         Old rule when off: shader if there is text. `acc` is carried here
         When the key is changed, the stages are re-established. */
      const acc = this._wantAcc !== false;
      const job = { warp: null, comp: null, acc };
      if (!this.gl || !T || !M) return job;
      // Stages are read with the same rule as the preset (#580)
      const parsed = M.readMilk ? M.readMilk(src, acc) : M.parseMilk(src);
      let fl = parsed;
      if (acc && M.stagePlan) {
        const plan = M.stagePlan(parsed);
        const text = (stage, own) => (plan[stage] === 'shader' ? own
          : plan[stage] === 'generated' ? (stage === 'warp' ? M.genWarpText(parsed.params) : M.genCompText(parsed.params))
            : '');
        fl = { warpShader: text('warp', parsed.warpShader), compShader: text('comp', parsed.compShader) };
      }
      const begin = (text, stage) => {
        if (!text || !text.trim()) return null;
        let r;
        try { r = T.translate(text, { stage, acc }); } catch (e) { return { note: stage + ': translation error' }; }
        if (r.empty) return null;
        if (r.hard.length) return { note: stage + ': ' + r.hard.join(', ') };
        return { stage, text, r, h: this._linkBegin(stage === 'warp' ? MESH_VERT : COMP_MESH_VERT, r.glsl) };
      };
      job.warp = begin(fl.warpShader, 'warp');
      job.comp = begin(fl.compShader, 'comp');
      return job;
    }

    _stagesReady(job) {
      const ok = (st) => !st || !st.h || this._linkReady(st.h);
      return ok(job.warp) && ok(job.comp);
    }

    /* Gets the result of the compilation. The uncompiled phase falls into the FIXED PATH,
       preset is not rejected altogether (see `_buildPresetShaders`). */
    _finishStage(st, notes) {
      if (!st) return null;
      if (st.note) { notes.push(st.note); return null; }
      const lk = this._linkEnd(st.h);
      st.h = null;
      if (!lk.ok) { notes.push(st.stage + ': derlenmedi'); return null; }
      const r = st.r;
      // Preset's OWN text, not translated GLSL (see BLUR_REF)
      const text = st.text;
      if (r.soft.length) notes.push(st.stage + ': ' + r.soft.length + ' approximate textures');
      const plan = this._assignUnits(r.samplerPlan);
      return {
        prog: lk.prog,
        locs: this._presetLocs(lk.prog, plan, r.rotUniforms, r.texSizeNames),
        plan,
        rot: r.rotUniforms || [],
        blurLevel: blurLevelOf(text),
      };
    }

    /* Deletes programs for a job that will not be used: selection while compilation is in progress
       changed, rolled back, or the sample was discarded. */
    _dropJob(job) {
      const gl = this.gl;
      if (!job || !gl) return;
      for (const st of [job.warp, job.comp]) {
        if (!st || !st.h) continue;
        gl.deleteShader(st.h.vs);
        gl.deleteShader(st.h.fs);
        gl.deleteProgram(st.h.p);
        st.h = null;
      }
    }

    /* COsine CURVE OF TRANSITION (MilkDrop: CosineInterp).

       A linear progression, a jump at the beginning and end of the transition
       leaving; The cosine curve resets the derivative at both ends, so the transition
       It softens as it begins and ends.

       There are THREE SEPARATE CURVES and they should not be confused: numerical
       variables represent this curve, UV/alpha mix RAW progress of the network, figure
       and the alpha multiplier of the waves also uses the raw progression.
       It's the same with MilkDrop. */
    _cosMix() {
      return 0.5 - 0.5 * Math.cos(Math.PI * this.blendProg);
    }

    /* It shuffles frame variables that DO NOT affect pixel movement and
       writes to the pool of the new preset. MilkDrop does exactly this; to the pool
       safe to write, because at the beginning of each frame the built-in names in the file
       returns to its values.

       The logical ones don't interfere, they JUMP. Jump point normally
       0.5 but it shifts if only ONE SIDE has a compositing shader:
       The side with the shader already has those logical effects within itself.
       applies, so the keys to the fixed path are used throughout the entire pass.
       should stay on the other side. */
    _blendScalars() {
      const P = this.preset, O = this.oldPreset;
      if (!P || !O) return;
      const mix = this._cosMix();
      const inv = 1 - mix;
      for (const k of BLEND_LERP) P.set(k, mix * P.get(k) + inv * O.get(k));
      if (mix < this._snapPoint()) for (const k of BLEND_SNAP) P.set(k, O.get(k));
    }

    /* The point where logical variables jump in the transition (milkdropfs.cpp
       667-721, `m_fSnapPoint`): normally 0.5; only one side
       -0.01 or 1.01 if there is a compositing shader — that's the side with the shader
       it exerts its effects within itself. */
    _snapPoint() {
      const newComp = !!this.compPreset;
      const oldComp = !!this.oldCompPreset;
      if (oldComp && !newComp) return -0.01;
      if (!oldComp && newComp) return 1.01;
      return 0.5;
    }

    /* THE INPUTS OF THE CONSTANT JOIN are defined by MilkDrop 2's rule (#580;
       milkdropfs.cpp:3885-4010, BeatDrop 4064-4175 same):
       - MilkDrop's default if gamma and reverb convergence are not in the file
         2.0 (CState::Default); In our case, it decreased to 1, that is, a gamma-free
         preset was outputting at half brightness (default is now
         based on shared/milkdrop.js MD2_PF_DEFAULTS);
       - direction `(int)echo_orient % 4` (shared/milkdrop.js `echoFlipBits`);
       - gamma returns raw: transitions that draw the image by stacking it on top of each other and
         corner weights not to be applied below 1 with echo
         (shared/milkdrop.js `fixedCompWeights`);
       - PASS has echo on both sides (transparency above 0.01) and
         If the directions are different, repeat with the OLD direction up to the echo hop point.
         fades out, then reappears with a new direction — direction suddenly
         not returning. The values ​​in the compared FILE are; MilkDrop to them too
         He looks at what the equations say, not what the equations say. Transparency of the new side
         file value (`m_fVideoEchoAlpha.eval`), which is MIXED through the pass.
         value at the beginning of the transition on the old side: echo off in the new preset
         However, the mixed value exceeds 0.01 and the old echo fades out again.
         goes (in the initial state of #580, it goes to the raw value of the new preset).
         was looked at and the echo suddenly returned). */
    _fixedCompInputs(Pp) {
      const M = window.SVMilkdrop;
      /* Gamma and convergence from the pool: MilkDrop in the name the file does not write
         The default is already there at the beginning of the frame (shared/milkdrop.js
         MD2_PF_DEFAULTS), it is that value that is confused in the transition. */
      let alpha = Pp.get('echo_alpha') || 0;
      const zoom = Pp.get('echo_zoom');
      let orient = M.echoFlipBits(Pp.get('echo_orient'));
      const O = this.oldPreset;
      if (O && this.blendProg < 1) {
        const na = this._fileVal('fvideoechoalpha', 0);
        const oa = this._fileOf(O, 'fvideoechoalpha', 0);
        const no = Math.trunc(this._fileOf(Pp, 'nvideoechoorientation', 0));
        const oo = Math.trunc(this._fileOf(O, 'nvideoechoorientation', 0));
        if (na > 0.01 && oa > 0.01 && no !== oo) {
          const ci = this._cosMix();
          if (this.blendProg < this._snapPoint()) {
            // Integer in old direction file, without seeing `%4`
            orient = (oo % 2 !== 0 ? 1 : 0) | (oo >= 2 ? 2 : 0);
            alpha *= 1 - 2 * ci;
          } else {
            alpha *= 2 * ci - 1;
          }
        }
      }
      return { alpha, zoom, orient, gamma: Pp.get('gamma') };
    }

    /* Settings READ FROM FILE, WITHOUT FRAME VARIABLE — `fShader`,
       `fWaveScale`, `fWaveSmoothing`, `fModWaveAlphaStart/End`,
       `fWarpScale`, `fWarpAnimSpeed`, `bModWaveAlphaByVolume`. MilkDrop
       does not open them into equations: the value written by the code with the same name is a
       It remains as a user variable. `key` is the file's lowercase letter.
       key; `dflt` if not written, i.e. MilkDrop's default. at 0
       a value: where `|| There is no 1.

       `_fileOf` gives a single preset. `_fileVal` old and new in transition
       LINEAR between the value of the preset, mixed with raw progress —
       MilkDrop's mixable numbers are like this (`CBlendableFloat::eval`,
       state.cpp:1933-1953), no cosine curve. those who do not interfere
       (`fWarpAnimSpeed`, logical settings) new from the beginning of the transition
       preset: MilkDrop replaces them instantly (state.cpp
       StartBlendFrom). */
    _fileOf(P, key, dflt) {
      const v = P && P.file && P.file.params ? P.file.params[key] : undefined;
      return typeof v === 'number' && isFinite(v) ? v : dflt;
    }

    _fileVal(key, dflt) {
      const cur = this._fileOf(this.preset, key, dflt);
      const O = this.oldPreset;
      if (!O || !(this.blendProg < 1)) return cur;
      const p = Math.max(0, Math.min(1, this.blendProg));
      return this._fileOf(O, key, dflt) * (1 - p) + cur * p;
    }

    /* MilkDrop's rotation matrices: rot_s/d/f/vf/uf/rand 1..4.

       MilkDrop gives these `float4x3` — a rotation matrix of three rows,
       The fourth line is a random offset. Presets are almost alone
       reads as a line (`rot_d1[1].x`), i.e. a smoothly changing
       They use it as a source of random numbers.

       The class name says ROTATION SPEED: s is constant, d is drifting slowly,
       f/vf/uf is getting faster and faster, rand is random again every frame.
       Speeds are not measured from the MilkDrop source, what the class name says
       chosen in order of size — so the translation marks this as `soft`
       It reports as.

       Seed fixed PER PRESET: same presets same matrices on every boot
       so that he can see. The only class that re-randomizes per frame is `rand`. */
    _rotRows(name) {
      if (!this._rotBuf) this._rotBuf = new Map();
      let buf = this._rotBuf.get(name);
      if (!buf) { buf = new Float32Array(12); this._rotBuf.set(name, buf); }

      const cls = /^rot_([a-z]+)[1-4]$/.exec(name);
      const kind = cls ? cls[1] : 'd';
      const SPEED = { s: 0, d: 0.07, f: 0.4, vf: 1.1, uf: 2.7, rand: 0 };
      const speed = SPEED[kind] !== undefined ? SPEED[kind] : 0.07;

      /* A fixed starting angle triplet derived from name + preset seed.
         Randomness needs to depend on ADA: rot_d1 and rot_d2 are the same
         values, the preset's two separate random sources are combined into one source.
         falls and the pattern repeats. */
      let h = (this.randPreset && this.randPreset[0] ? this.randPreset[0] * 4096 : 1) | 0;
      for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) | 0;
      const frac = (x) => x - Math.floor(x);
      const seed = (k) => frac(Math.abs(Math.sin(h * 0.0001 + k * 12.9898)) * 43758.5453);

      const t = kind === 'rand' ? Math.random() * 1000 : this.time * speed;
      const ax = seed(1) * 6.2831853 + t;
      const ay = seed(2) * 6.2831853 + t * 0.83;
      const az = seed(3) * 6.2831853 + t * 1.17;

      const cx = Math.cos(ax), sx = Math.sin(ax);
      const cy = Math.cos(ay), sy = Math.sin(ay);
      const cz = Math.cos(az), sz = Math.sin(az);
      // Z * Y * X respectively combined rotation; It is written line by line.
      buf[0] = cy * cz;
      buf[1] = cz * sx * sy - cx * sz;
      buf[2] = cx * cz * sy + sx * sz;
      buf[3] = cy * sz;
      buf[4] = cx * cz + sx * sy * sz;
      buf[5] = -cz * sx + cx * sy * sz;
      buf[6] = -sy;
      buf[7] = cy * sx;
      buf[8] = cx * cy;
      // Fourth line: Offset in MilkDrop reads presets as random numbers.
      buf[9] = seed(4);
      buf[10] = seed(5);
      buf[11] = seed(6);
      return buf;
    }

    /* Gives a texture unit to each type in the plan.

       Derivatives start at 10. If the unit runs out, the CANONICAL unit is deducted —
       so old behavior: texture correct, straining approx. leave unattached
       no: an unmounted sampler reads unit 0 (`sampler_main`),
       It compiles, draws something reasonable, and gives no errors. */
    _assignUnits(plan) {
      const canonUnit = {};
      for (const s of SAMPLER_UNITS) canonUnit[s[0]] = s[1];
      let next = SAMPLER_UNITS.length;
      const max = this.unitMax || 16;
      return (plan || []).map((p) => {
        let unit;
        if (next < max) unit = next++;
        // User texture has no canonical counterpart: it falls into the noise unit.
        else unit = canonUnit[p.canon] !== undefined ? canonUnit[p.canon] : 4;
        return { name: p.name, canon: p.canon, filter: p.filter, wrap: p.wrap, user: p.user, unit };
      });
    }

    _presetLocs(prog, plan, rot, texSizes) {
      const gl = this.gl;
      const L = {};
      const u = (n) => gl.getUniformLocation(prog, n);
      for (const s of SAMPLER_UNITS) L[s[0]] = u(s[0]);
      /* The location list and the binding list are the SAME list. Had it been kept separate
         A forgotten spelling in one of them read unit 0 and silently made a mistake.
         He used to draw. */
      L._plan = (plan || []).map((p) => ({ p, loc: u(p.name) }));
      // User texture sizes (such as `texsize_worms`)
      L._texSize = (texSizes || []).map((n) => ({ name: n, loc: u(n) }));
      /* Dizi uniformunun konumu ILK ELEMANIN adiyla alinir. */
      L._rot = (rot || []).map((n) => ({ name: n, loc: u(n + '[0]') }));
      // Four corner colors; `hue_shader` is no longer uniform, it is calculated from them.
      L.hue_corner = u('hue_corner[0]');
      for (const n of [
        'texsize', 'aspect', 'texsize_noise_lq', 'texsize_noise_mq', 'texsize_noise_hq',
        'texsize_noise_lq_lite', 'texsize_noisevol_lq', 'texsize_noisevol_hq',
        'time', 'fps', 'frame', 'progress',
        'bass', 'mid', 'treb', 'vol', 'bass_att', 'mid_att', 'treb_att', 'vol_att',
        'rand_frame', 'rand_preset', 'roam_cos', 'roam_sin', 'slow_roam_cos', 'slow_roam_sin',
        'blur1_min', 'blur1_max', 'blur2_min', 'blur2_max', 'blur3_min', 'blur3_max',
        'blur1_scale', 'blur2_scale', 'blur3_scale',
        '_qa', '_qb', '_qc', '_qd', '_qe', '_qf', '_qg', '_qh',
      ]) L[n] = u(n);
      return L;
    }

    /* FOUR CORNER COLOR. MilkDrop adds a color to the four corners of each square in separate phases.
       calculates — on fixed path (milkdropfs.cpp:3857-3884) and shader
       on the road (4122-4140) same formula — and color with `amt` ratio towards white
       It's confusing. CAGIRAN gives the rate, because there are two different ways:
       - path with shader ALWAYS 1: Does MilkDrop use "shaders"
         we don't know" and gives the exact color to `hue_shader` (4122, BeatDrop
         4318); `fShader` multipliers only on the merge text it writes.
         52c7391 (#560) applied the ratio here as well and set the `fShader` to 0.
         914 preset was losing color (#580);
       - fixed path: preset's `fShader` IN FILE, mixed linearly in transition
         (`_fileVal`); If below 0.001 the color is not calculated at all, corners
         remains white.
       The ratio does not dock: above 1 the color goes below 0.5, minus and
       In the fixed path COLOR_NORM wraps it (M.fixedCompWeights).
       The row in the array is only the NUMBER of the corner; position on the screen in two ways
       gives itself and is also separate in MilkDrop: 0 in the quadrant of the fixed path
       bottom-left, 0 top-right in shader's `hueAt`. When compliance is off, the motor
       old single color.

       NO RANDOM PHASE (#580). `m_fRandStart[]` in the formula is not present in MilkDrop.
       not assigned: the primary source doesn't even have `Randomize()` to populate it,
       Defined in BeatDrop but never called; four in global `CPlugin`
       The number is also 0. Colors depend only on the time of the session. preset here
       random numbers were added as phases: the color does not match MilkDrop's at all.
       It didn't hold and the 0..1 range was only one radian of the loop.
       Measured on the reference plotter (MilkDrop 2 compiled from BeatDrop). */
    _hueCorners(amt, t) {
      const accurate = this._wantAcc !== false;
      const rs = HUE_RAND_START;
      const hc = this._hueBuf || (this._hueBuf = new Float32Array(12));
      for (let i = 0; i < 4; i++) {
        let r, g, b;
        if (accurate && !(amt > 0.001)) {
          r = 1; g = 1; b = 1;
        } else if (accurate) {
          const k = i;
          r = 0.6 + 0.3 * Math.sin(t * 30 * 0.0143 + 3 + k * 21 + rs[3]);
          g = 0.6 + 0.3 * Math.sin(t * 30 * 0.0107 + 1 + k * 13 + rs[1]);
          b = 0.6 + 0.3 * Math.sin(t * 30 * 0.0129 + 6 + k * 9 + rs[2]);
          const mx = Math.max(r, g, b) || 1;
          r = 0.5 + 0.5 * (r / mx);
          g = 0.5 + 0.5 * (g / mx);
          b = 0.5 + 0.5 * (b / mx);
          r = r * amt + (1 - amt);
          g = g * amt + (1 - amt);
          b = b * amt + (1 - amt);
        } else {
          r = 0.5 + 0.5 * Math.sin(t * 0.31);
          g = 0.5 + 0.5 * Math.sin(t * 0.31 + 2.09);
          b = 0.5 + 0.5 * Math.sin(t * 0.31 + 4.19);
        }
        hc[i * 3] = r; hc[i * 3 + 1] = g; hc[i * 3 + 2] = b;
      }
      return hc;
    }

    _releasePresetProgs() {
      const gl = this.gl;
      if (!gl) return;
      if (this.warpPreset && this.warpPreset.prog) gl.deleteProgram(this.warpPreset.prog);
      if (this.compPreset && this.compPreset.prog) gl.deleteProgram(this.compPreset.prog);
    }

    /* Loads all MilkDrop variables into the preset's shader.

       The position of the unused uniform is null and gl.uniform* is null
       silently doing nothing; So which preset uses what?
       no need to search. */
    _setPresetUniforms(L, ctx) {
      const gl = this.gl;
      // "MilkDrop compatibility" key; below selects only VALUES.
      const accurate = this._wantAcc !== false;
      for (const s of SAMPLER_UNITS) if (L[s[0]]) gl.uniform1i(L[s[0]], s[1]);
      /* Filter variants and user textures get their own units.
         This loop traverses the SAME list as the loop in `_bindTextures`: a
         If the position of the text was not adjusted and its texture was not connected (or vice versa), it would be
         sampler would read volume 0, compile, and silently draw the wrong one. */
      for (const e of L._plan) if (e.loc) gl.uniform1i(e.loc, e.p.unit);
      /* Size of the user texture. The preset has its own `float4 texsize_x;`
         line is deleted in translation; If it remained, the value we wrote here would be
         there would be a global that shades and remains zero. */
      for (const e of (L._texSize || [])) {
        if (!e.loc) continue;
        const s = this._texSizeFor(e.name);
        gl.uniform4f(e.loc, s[0], s[1], s[2], s[3]);
      }
      /* Rotation matrices: four vec3 rows each. */
      for (const r of (L._rot || [])) {
        if (r.loc) gl.uniform3fv(r.loc, this._rotRows(r.name));
      }

      const set4 = (n, a, b, c, d) => { if (L[n]) gl.uniform4f(L[n], a, b, c, d); };
      const set3 = (n, a, b, c) => { if (L[n]) gl.uniform3f(L[n], a, b, c); };
      const set1 = (n, a) => { if (L[n]) gl.uniform1f(L[n], a); };

      set4('texsize', ctx.w, ctx.h, 1 / ctx.w, 1 / ctx.h);
      /* `aspect.xy` INTERNAL pair of MilkDrop (≤ 1), `.zw` inverses. equation
         To think that they are the same because 'aspectx' in the language is the opposite of this
         It was doing both swapping and inversion in the shader. */
      set4('aspect', ctx.aspX, ctx.aspY, 1 / ctx.aspX, 1 / ctx.aspY);
      const nz = (o, n) => set4(n, o.size, o.size, 1 / o.size, 1 / o.size);
      nz(this.noise.lq, 'texsize_noise_lq');
      nz(this.noise.mq, 'texsize_noise_mq');
      nz(this.noise.hq, 'texsize_noise_hq');
      nz(this.noise.lqLite, 'texsize_noise_lq_lite');
      nz(this.noise.volLq, 'texsize_noisevol_lq');
      nz(this.noise.volHq, 'texsize_noisevol_hq');

      /* SHADER TIME IS DIFFERENT FROM EQUAL TIME.

         In the language of the equation, 'time' is the time since the application was opened and
         It remains that way. In Shader, MilkDrop has been working since the beginning of the preset.
         It gives and wraps at 10,000. Engine time to apply to both
         was giving.

         It has two consequences. The first is phase: a preset that says `sin(time)`
         In MilkDrop, it starts from the same place every time you open it, so we
         From a place that depends on how long it's been open. Second is precision:
         `float` in shader loses large numbers of resolution, one day
         The animation was cascading in an installation that was left open.
         This is exactly what Sarma is for. */
      /* The clock is from CTX, not from `this`: old at the time of migration
         The shader of the preset is also drawn and its clock is changed from its own start.
         counting. Using `this.presetTime` will phase the old preset into the new one.
         It depends on the age of the preset. */
      const pTime = ctx.presetTime;
      const P = ctx.P || this.preset;
      const rand = ctx.rand || this.randPreset || [0, 0, 0, 0];
      const shTime = accurate
        ? pTime - Math.floor(pTime / 10000) * 10000
        : ctx.time;
      set1('time', shTime);
      set1('fps', ctx.fps);
      set1('frame', ctx.frame);
      set1('progress', ctx.progress);
      set1('bass', ctx.bass); set1('mid', ctx.mid); set1('treb', ctx.treb);
      set1('bass_att', ctx.bass_att); set1('mid_att', ctx.mid_att); set1('treb_att', ctx.treb_att);
      set1('vol', ctx.vol); set1('vol_att', ctx.vol_att);
      set4('rand_frame', Math.random(), Math.random(), Math.random(), Math.random());
      set4('rand_preset', rand[0], rand[1], rand[2], rand[3]);

      /* roam/hue: MilkDrop generates these from its internal roaming oscillations.
         Their counterparts here are in the same CHARACTER (slow, unrelated four phases)
         but it's not exactly the same. */
      const t = ctx.time;
      /* ROAM. The four components circulate at four SEPARATE speeds and the presets are
         It says according to the difference: `roam_cos.x` is a slow oscillation, `.w` is a fast one.
         a vibration. In our case, the frequencies were 0.3/0.7/1.1/1.5 —
         very close, meaning all four gave almost the same number and
         Presets written as "mix slow and fast" were coming out flat.

         The range was also wrong: MilkDrop gives 0..1, we give -1..1. sign
         A changing multiplier could reverse the direction of the preset. */
      /* Frequencies and PHASEs are MilkDrop's own numbers. In the previous round
         these were taken from the COMMENT line in the shader header ("~0.3,
         ~1.3, ~5, ~20") — approximate values, and there was no phase at all.
         Four phaseless components give 1 at t = 0; on MilkDrop
         Four of them start from different places and the presets are written with this difference. */
      const RO = accurate ? [0.329, 1.293, 5.070, 20.051] : [0.3, 0.7, 1.1, 1.5];
      const ROP = accurate ? [1.2, 3.9, 2.5, 5.4] : [0, 0, 0, 0];
      const SRO = accurate ? [0.0050, 0.0085, 0.0133, 0.0217] : [0.05, 0.09, 0.13, 0.17];
      const SROP = accurate ? [2.7, 5.3, 4.5, 3.8] : [0, 0, 0, 0];
      const half = (f) => (accurate ? 0.5 + 0.5 * f : f);
      const rc = (i) => half(Math.cos(t * RO[i] + ROP[i]));
      const rs = (i) => half(Math.sin(t * RO[i] + ROP[i]));
      const sc = (i) => half(Math.cos(t * SRO[i] + SROP[i]));
      const ss = (i) => half(Math.sin(t * SRO[i] + SROP[i]));
      set4('roam_cos', rc(0), rc(1), rc(2), rc(3));
      set4('roam_sin', rs(0), rs(1), rs(2), rs(3));
      set4('slow_roam_cos', sc(0), sc(1), sc(2), sc(3));
      set4('slow_roam_sin', ss(0), ss(1), ss(2), ss(3));

      /* HUE_SHADER four corner colors. It changes across the screen; used to be single
         color and the preset that says `ret *= hue_shader` will set the whole screen in the same tone.
         He was painting. Separate phase (i*21, i*13, i*9) corners per corner
         separates them from each other, dividing them into the largest component saturates the color
         — if we didn't divide, all four would approach grey-white.

         WHEN the switch is OFF, the SAME color goes to all four corners: the structure is the same
         remains (again four corners, same shader), only values
         It gives the old monochrome behavior of the engine.

         Ratio ALWAYS 1, regardless of preset `fShader`: MilkDrop
         It gives the exact color to the shader and it is up to the shader whether to use it or not.
         leaving (milkdropfs.cpp:4122). It is also calculated at the pass. */
      if (L.hue_corner) gl.uniform3fv(L.hue_corner, this._hueCorners(1, t));

      /* The preset itself can read these uniforms (as `b1n`/`b1x`
         writes and reads back as `blur1_min` in the shader; six presets in the corpus
         doing so). MilkDrop's defaults if preset is not written
         already 0 and 1.

         `blurN_scale` The rollback multiplier of GetBlurN. Compatibility ON written by
         pass squeezes the value into the range, here the same range is returned
         turning on — round trip unit, gain is the full resolution of RGBA8
         Use in a narrow range. Raw value of the transition that says WHEN OFF
         and the old `* max + min` reading of the engine is preserved. */
      const bkey = ['', 'b1', 'b2', 'b3'];
      for (let i = 1; i <= 3; i++) {
        const mn = P.get(bkey[i] + 'n');
        const mx = P.get(bkey[i] + 'x');
        const lo = isFinite(mn) ? mn : 0;
        const hi = isFinite(mx) ? mx : 1;
        set3('blur' + i + '_min', lo, lo, lo);
        set3('blur' + i + '_max', hi, hi, hi);
        const sc = accurate ? hi - lo : hi;
        set3('blur' + i + '_scale', sc, sc, sc);
      }

      const q = (i) => P.get('q' + i) || 0;
      const packs = ['_qa', '_qb', '_qc', '_qd', '_qe', '_qf', '_qg', '_qh'];
      for (let p = 0; p < 8; p++) {
        set4(packs[p], q(p * 4 + 1), q(p * 4 + 2), q(p * 4 + 3), q(p * 4 + 4));
      }
    }

    /* Binds the source texture of the warp transition according to the `wrap` setting of the preset.

       In MilkDrop this is ON by default and most of the presets are on
       It uses: The image coming out from one side enters back from the opposite side.
       When we leave it off, the content flows from the screen, leaving only a single row.
       pixel smearing remains and the preset seems to be "done" in a few seconds
       appeared to be — this was the error the user reported. */
    /* `snap`: What threshold is `wrap` compared to? Fixed on warp path
       MilkDrop uses the migration's jump point (milkdropfs.cpp:1785):
       −0.01 only if the old preset has a compositing shader (always wrapping),
       Only if you have a new one, 1.01 (it doesn't wrap at all). 0.5 with no transition. */
    _bindMain(tex, snap) {
      const gl = this.gl;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      const t = typeof snap === 'number' ? snap : 0.5;
      const w = this.preset && this.preset.get('wrap') > t ? gl.REPEAT : gl.CLAMP_TO_EDGE;
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, w);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, w);
    }

    /* USER TEXTURES (#560 item 2).

       Preset requests its own image according to ADA: `sampler_worms` texture
       It is looking for `worms.jpg` in the folder. Preset packages those images
       (there is not a single image file in the corpus), the user's own
       It should point to the `textures` folder in the MilkDrop installation.

       Loading is ASYNCHRONOUS and the drawing loop cannot wait: until the texture arrives
       The noise stays connected, when it arrives it silently takes its place. If there is no file
       stays in the noise — old behavior. This is important: hard failure,
       would turn 1,748 false-but-working presets black today. */
    _ensureTextureLib(cfg) {
      const dir = (cfg.milkdrop && cfg.milkdrop.textureDir) || '';
      /* Textures of imported packages (#574)
         in the folder; each import increments the counter and the list is rewritten.
         is wanted. Even if the folder is not selected, those textures are used. */
      const rev = (cfg.milkdropLibrary && +cfg.milkdropLibrary.textureRev) || 0;
      const key = dir + '#' + rev;
      if (key === this._texDir) return;
      this._texDir = key;
      this._texNames = [];
      /* Token increases with each folder change: requests in flight are returned
         It is understood from this that they are no longer valid when they return. folder
         changing and placing an image from the old one is a silent process.
         There would be confusion. */
      const token = (this._texToken = (this._texToken || 0) + 1);
      this._dropUserTextures();
      this._texWanted = null;
      this._texListing = false;
      const api = typeof window !== 'undefined' ? window.api : null;
      if ((!dir && !rev) || !api || !api.milkdropTextures) return;
      this._texListing = true;
      this._texBusy(1);
      Promise.resolve(api.milkdropTextures()).then((r) => {
        // If the folder has changed in the meantime, the incoming list is outdated.
        if (token !== this._texToken) return;
        this._texNames = (r && Array.isArray(r.names)) ? r.names : [];
        /* Squares drawn before the list arrives are cached as "no file".
           He may have written; Those records are now wrong. If not cleaned, tissue
           Even though the folder was selected, the preset would remain in noise. */
        this._dropUserTextures();
        this._texListing = false;
        /* While the list is waiting, the desired textures are requested IMMEDIATELY, the next
           without waiting for the frame. Measured: first TWO frames of export
           was noise (one for list, one for file); now only the first one.
           File request counter increments before the list decreases, i.e. pending
           The exporter waits until the file arrives. */
        const want = this._texWanted;
        this._texWanted = null;
        if (want) for (const b of want) this._userTexture('sampler_' + b);
      }).catch(() => {}).then(() => {
        if (token === this._texToken) this._texListing = false;
        this._texBusy(-1);
      });
    }

    /* TISSUE REQUESTS IN FLIGHT (#586). Live window not waiting: texture
       It makes noise until it arrives. The exporter can wait and
       should wait — what he promises is "same job, same video bit by bit" and
       If the speed of the disk depends on which frame the texture is placed in, that promise will be broken.
       The counter also counts the list request: filename before the list arrives.
       cannot be resolved. Every desire must be met with success or failure ONCE.
       falling; If it remained pending, the export would be stuck. */
    _texBusy(d) {
      this._texLoads = Math.max(0, (this._texLoads || 0) + d);
      if (this._texLoads === 0 && this._texWait) {
        const w = this._texWait;
        this._texWait = null;
        for (const f of w) f();
      }
    }

    texturesPending() {
      return this._texLoads || 0;
    }

    whenTexturesSettled() {
      if (!this._texLoads) return Promise.resolve();
      return new Promise((res) => { (this._texWait || (this._texWait = [])).push(res); });
    }

    _dropUserTextures() {
      const gl = this.gl;
      if (this.userTex && gl) {
        for (const k in this.userTex) {
          const t = this.userTex[k];
          if (t && t.tex) gl.deleteTexture(t.tex);
        }
      }
      this.userTex = {};
    }

    /* Maps the preset name to the file in the folder. MilkDrop does not write extensions and
       It does not separate case. */
    _texFileFor(base) {
      const want = String(base || '').toLowerCase();
      for (const f of (this._texNames || [])) {
        const dot = f.lastIndexOf('.');
        if ((dot < 0 ? f : f.slice(0, dot)).toLowerCase() === want) return f;
      }
      return '';
    }

    /* `sampler_rand00` … `rand15`: MilkDrop RANDOMLY them from the folder
       It connects to a selected texture. Measured: uses 242 presets in the corpus.

       Selection is determined per preset and per slot, not per frame — frame
       Choosing it on its own would mean a different image in every frame. your last name
       suffixes Relevance filter in MilkDrop (`rand00_smalltiled` only
       selects from those starting with `smalltiled`); It is also implemented. */
    _randomTextureFor(slot) {
      const names = this._texNames || [];
      if (!names.length) return '';
      const m = /^rand(\d\d)(?:_(.+))?$/.exec(slot);
      if (!m) return '';
      const pref = (m[2] || '').toLowerCase();
      const pool = pref
        ? names.filter((f) => f.toLowerCase().startsWith(pref))
        : names.slice();
      if (!pool.length) return '';
      /* Seed preset ID + slot number: same preset every time
         It takes the texture, different slots different texture. */
      let h = 2166136261;
      const key = (this.presetKey || '') + '|' + slot;
      for (let i = 0; i < key.length; i++) {
        h ^= key.charCodeAt(i);
        h = Math.imul(h, 16777619) >>> 0;
      }
      return pool[h % pool.length];
    }

    /* It requests the user texture and caches it. Return value CURRENT
       case: self if the texture is ready, null otherwise (the caller falls into noise). */
    _userTexture(canon) {
      const base = canon.slice('sampler_'.length);
      if (!this.userTex) this.userTex = {};
      const hit = this.userTex[base];
      if (hit !== undefined) return hit;
      this.userTex[base] = null;              // request sent, waiting
      const api = typeof window !== 'undefined' ? window.api : null;
      if (!api || !api.milkdropTexture) return null;
      /* First the file whose NAME matches exactly, then the random slot. Order conscious:
         If there is actually a file called `rand00.png` in the folder, it wins.
         The slot does not choose randomly. Explicit file must defeat implicit selection. */
      const file = this._texFileFor(base) || this._randomTextureFor(base);
      if (!file) {
        // If the list has not arrived yet, the name cannot be resolved; You will be asked when the list arrives.
        if (this._texListing) (this._texWanted || (this._texWanted = new Set())).add(base);
        return null;
      }
      const token = this._texToken;
      this._texBusy(1);
      let open = true;
      const settle = () => { if (open) { open = false; this._texBusy(-1); } };
      Promise.resolve(api.milkdropTexture(file)).then((r) => {
        /* In the application, the image comes from IPC as the data: address; web
           output an address on the broadcast server (same origin, canvas
           does not get dirty). Both can be the source of the image. */
        const src = r && (r.url || r.dataUrl);
        if (!src || token !== this._texToken || !this.gl) { settle(); return; }
        const img = new Image();
        img.onload = () => {
          try { this._placeUserTexture(base, img, token); } finally { settle(); }
        };
        img.onerror = settle;
        img.src = src;
      }).catch(settle);
      return null;
    }

    /* It loads the incoming image to the GPU and puts it in the cache. */
    _placeUserTexture(base, img, token) {
      const gl = this.gl;
      if (!gl || token !== this._texToken) return;
      /* Won't load when context is lost (#572): in lost context
         `createTexture` would return null and be cached as "this texture does not exist";
         Since it was not wanted again, the preset would read black instead of texture. */
      if (gl.isContextLost && gl.isContextLost()) return;
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, img);
      /* Texture object's own parameters: filter/wrap already attached to the volume
         coming from the bound sampler object, these are only a reasonable
         start. */
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
      gl.bindTexture(gl.TEXTURE_2D, null);
      /* A second request for the same texture may be in flight: cache
         The list is cleared when it arrives and a pending request "did not arrive"
         finds his record deleted. If the second one wins, the first one
         the texture would fall off the map but remain on the GPU. */
      if (this.userTex[base] && this.userTex[base].tex) { gl.deleteTexture(tex); return; }
      this.userTex[base] = { tex, w: img.naturalWidth, h: img.naturalHeight };
    }

    /* From the canonical sampler name to the texture that name reads. User texture
       If the file doesn't exist yet, it gets noisy — the translation makes this a `soft` note
       It already reports as . */
    _texFor(canon, mainTex) {
      switch (canon) {
        case 'sampler_main': return mainTex;
        case 'sampler_blur1': return this.blur[0].out.tex;
        case 'sampler_blur2': return this.blur[1].out.tex;
        case 'sampler_blur3': return this.blur[2].out.tex;
        case 'sampler_noise_lq': return this.noise.lq.tex;
        case 'sampler_noise_lq_lite': return this.noise.lqLite.tex;
        case 'sampler_noise_mq': return this.noise.mq.tex;
        case 'sampler_noise_hq': return this.noise.hq.tex;
        case 'sampler_noisevol_lq': return this.noise.volLq.tex;
        case 'sampler_noisevol_hq': return this.noise.volHq.tex;
        default: {
          const u = this._userTexture(canon);
          return u ? u.tex : this.noise.lq.tex;
        }
      }
    }

    /* Texture TARGET of the canonical name. Volume noise is 3D, the rest is 2D. wrong
       connecting to the target appears to work silently, leaving empty tissue on that volume.
       would make it read — not a mistake, black. */
    _targetFor(canon) {
      const gl = this.gl;
      return (canon === 'sampler_noisevol_lq' || canon === 'sampler_noisevol_hq')
        ? gl.TEXTURE_3D : gl.TEXTURE_2D;
    }

    /* for `texsize_<name>` (width, height, 1/w, 1/y). Preset this
       It reads and addresses the texture with texel precision; REALLY committed
       The size of the tissue should be given. If there is noise, the size of the noise
       is the correct answer — giving the size of the image is a non-existent preset.
       It would lead to address the texels. */
    _texSizeFor(name) {
      const base = name.slice('texsize_'.length);
      const u = this.userTex ? this.userTex[base] : null;
      const w = (u && u.w) ? u.w : this.noise.lq.size;
      const h = (u && u.h) ? u.h : this.noise.lq.size;
      return [w, h, 1 / w, 1 / h];
    }

    _bindTextures(mainTex, L) {
      const gl = this.gl;
      const bind = (unit, tex, target) => {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(target || gl.TEXTURE_2D, tex);
      };
      this._bindMain(mainTex);
      bind(1, this.blur[0].out.tex);
      bind(2, this.blur[1].out.tex);
      bind(3, this.blur[2].out.tex);
      bind(4, this.noise.lq.tex);
      bind(5, this.noise.lqLite.tex);
      bind(6, this.noise.mq.tex);
      bind(7, this.noise.hq.tex);
      bind(8, this.noise.volLq.tex, gl.TEXTURE_3D);
      bind(9, this.noise.volHq.tex, gl.TEXTURE_3D);

      /* Filter variants and user textures. Sampler object TO UNIT
         It is attached and affects every tissue in that unit as long as it remains attached;
         so the separable range is CLEARED first in each frame. One
         the bond remaining from the previous preset, the same unit of the new preset is transferred to another
         Using set would silently give incorrect sampling. */
      const plan = (L && L._plan) || [];
      for (let unit = SAMPLER_UNITS.length; unit < (this.unitMax || 16); unit++) {
        gl.bindSampler(unit, null);
        /* Both targets are abandoned. The previous preset adds volume to this unit.
           If the noise stopped and now the same unit is read in two dimensions,
           The old 3D link would remain suspended in the unit. */
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, null);
        gl.bindTexture(gl.TEXTURE_3D, null);
      }
      for (const e of plan) {
        // Sampler object does not connect to a derivative that falls on a canonical unit: that unit
        // the resident's own unit and crushing it there would disrupt the other reading.
        if (e.p.unit < SAMPLER_UNITS.length) continue;
        bind(e.p.unit, this._texFor(e.p.canon, mainTex), this._targetFor(e.p.canon));
        gl.bindSampler(e.p.unit, this.samplers[e.p.filter + '|' + e.p.wrap] || null);
      }
      gl.activeTexture(gl.TEXTURE0);
    }

    // ----------------------------------------------------------------- draw
    draw(audio, cfg, t, dt) {
      if (this._disposed) return;
      const W = this.canvas.width;
      const H = this.canvas.height;
      /* The feedback surface is CANVAS SIZE.

         Verified by looking at source: MilkDrop's internal texture size setting
         defaults to -1, i.e. "auto=same as window". half first
         We were using resolution (blurring every edge and blurring
         was accumulating in the feedback loop), then I tried constant 1024 —
         Neither is what MilkDrop does.

         Upper limit for performance only: per_pixel mesh and six additional renders
         target becomes more expensive with resolution. */
      const cap = (cfg.milkdrop && cfg.milkdrop.maxSize) || 1920;
      /* IC RESOLUTION MULTIPLIER (#560, item 1). above 1 first big
         It is rendered and written on the canvas by enlarging it; edges and fine shapes
         It becomes evident on 1440p/4K screens. The cost is the SQUARE of the multiplier,
         so the upper limit remains at maxSize: the multiplier is on a large screen
         If it exceeds the limit, the sc below is already throttling it back. */
      const rs = Math.max(0.5, Math.min(2, +(cfg.milkdrop && cfg.milkdrop.renderScale) || 1));
      const RW = W * rs;
      const RH = H * rs;
      const sc = Math.min(1, cap / Math.max(1, Math.max(RW, RH)));
      const GW = Math.max(64, Math.round(RW * sc));
      const GH = Math.max(64, Math.round(RH * sc));
      this._applyMesh(cfg);
      this._bindMouse();
      this._wantAcc = !(cfg.milkdrop && cfg.milkdrop.accurate === false);
      // MilkDrop 2 / 3 format (#567): axis separate from harmony
      this._wantFmt = (cfg.milkdrop && cfg.milkdrop.format) || 'auto';
      /* LINE DRAWING. `smooth` is anti-aliased and replaces what the old way left off.
         protects the light; `thin` actual thickness, no light protection;
         `milkdrop` MilkDrop's own scroll bolding, rule
         in the caller's `md` plan (pass count as in MilkDrop).
         Unrecognized value falls to default — a typo in the setting
         It should not destroy the lines. */
      const ls = cfg.milkdrop && cfg.milkdrop.lineStyle;
      this._lineStyle = (ls === 'thin' || ls === 'milkdrop') ? ls : 'smooth';
      /* Flash limitation DEFAULT ON. We measured: 90% of the presets are above the threshold
         remains under it and is not affected at all; Only WCAG is involved
         What he calls risky is at 7.1%. The one who wants to turn it off turns it off from the setting.
         Cannot turn off while reducing motion (#581). */
      this._reduced = this._reducedMotion(cfg);
      this._flashLimit = this._reduced || !(cfg.milkdrop && cfg.milkdrop.flashLimit === false);
      /* Context loss (#572): not drawn, visible while waiting for it to come back
         The last frame remains on the canvas. If no context was received (the GPU process
         if not removed) at trial intervals, not every frame. */
      if (!this._recover()) return;
      if (!this.gl && this._noCtxAt) {
        if (performance.now() - this._noCtxAt < CONTEXT_RETRY_MS) { this._fallback(W, H); return; }
        this.gl2 = document.createElement('canvas');
        this._noCtxAt = 0;
      }
      if (!this._initGL(GW, GH)) { this._fallback(W, H); return; }
      /* If the key has changed while drawing, the noise textures will be reused.
         Generating: PARAMETERS of the generator have changed, the textures have not changed. */
      if (this.noise && this._noiseAcc !== this._wantAcc) this._buildNoise(this._wantAcc);
      this._ensureTextureLib(cfg);
      const step = Math.min(0.05, dt || 0.016);
      /* Automatic transition BEFORE _ensurePreset: that frame is selected
         The preset must be loaded in the same frame, otherwise the transition would be delayed by one frame. */
      this._autoCycle(cfg, step, audio);
      this._ensurePreset(cfg);
      if (!this.preset) { this._fallback(W, H); return; }
      /* If the context is restored (#572) the shaders of the working preset are new
         It is recompiled in context. Preset OBJECT remains the same: equation
         The pool, the q variables, and the clock are driven from where the loss occurred.
         `_buildPresetShaders` flag if the preset has already changed in the meantime
         there it drops it and here it doesn't compile a second time. */
      this._syncReading();
      /* Even if the harmony switch is turned: it depends on which rule chooses the stages.
         connected (#580). */
      if ((this._shadersLost || this._stagesAcc !== (this._wantAcc !== false)) && this._presetSrc) {
        this._buildPresetShaders(this._presetSrc);
      }
      /* The compatibility key also determines which frame variables the subblocks see.
         selects (shared/milkdrop.js, SHARED_LEGACY). Each frame is written:
         The key may change while drawing is in progress, and the old preset in the transition may also change.
         should follow the same rule. */
      this.preset.accurate = this._wantAcc !== false;
      if (this.oldPreset) this.oldPreset.accurate = this.preset.accurate;

      const gl = this.gl;
      this.time += step;
      this.presetTime += step;
      this.frameNo++;

      /* The wave data of the frame is prepared HERE, before the tapes:
         MilkDrop's frame order first alignment, then audio parsing
         (pluginshell.cpp:833-835 → plugin.cpp:3401). Bands aligned
         Since it reads from the channel, the order is important. */
      this._frameWaves(audio);

      /* MilkDrop bands are not ABSOLUTE amplitudes, but rather long-term averages.
         RATIO is expected as: 1.0 means "usual level".

         With "MilkDrop compatibility" turned on, the odds are from MilkDrop'S OWN chain
         coming (`MilkdropBands`: aligned waveform, own FFT,
         own bands and averages). When off or time data
         otherwise old way: visualizer's tapes with `MilkdropAudio`
         converted to ratio. The state of the unused road is discarded; key
         When it reopens, the minutes will be recorded again, not with the previous averages.
         Let it start by seeding.

         TAPES READ LEFT CHANNEL: MilkDrop presents its own analysis
         It does it via `fWaveform[0]` (plugin.cpp:6875-6884), so
         left channel AFTER alignment. Here is the average of two channels
         and its unaligned state was read. If there is no aligner (old source)
         The byte array path remains. */
      const MDA = window.SVMilkdropAudio;
      const tbA = audio.timeBytes;
      let a;
      if (this._wantAcc !== false && tbA && tbA.length >= MDA.SPEC_IN) {
        this._audioNorm = null;
        if (!this._bands) this._bands = new MDA.MilkdropBands();
        a = this._bands.update(step, this._waves ? this._waves.left : tbA);
      } else {
        this._bands = null;
        if (!this._audioNorm) this._audioNorm = new MDA.MilkdropAudio();
        a = this._audioNorm.update(step, {
          bass: audio.bass, mid: audio.mid, treb: audio.treble,
        });
      }
      /* The values that the hard transition looks at BEFORE SENSITIVITY: MilkDrop condition
         It installs with `imm_rel` (milkdropfs.cpp:888), that is, what the presets see.
         at raw rate. The sensitivity slider should not change the threshold silently;
         The threshold has its own setting. */
      this._rel = { bass: a.bass, mid: a.mid, treb: a.treb };

      /* Precision DOES NOT multiply the ratio directly: scaling the input also multiplies the average
         scales and ratio remain unchanged. Instead, DEVIATION from normal
         is enlarged so that 1.0 = normal contract is not broken.
         At the default of 0.7, MilkDrop's deviations turn out to be 30% smaller;
         MilkDrop's own response is at 1. */
      const sens = (cfg.visualizer && cfg.visualizer.sensitivity) || 1;
      const gain = (r) => Math.max(0, 1 + (r - 1) * sens);
      const bass = gain(a.bass), mid = gain(a.mid), treb = gain(a.treb);
      const bassA = gain(a.bass_att), midA = gain(a.mid_att), trebA = gain(a.treb_att);

      /* ASPECT. MilkDrop keeps this in TWO SEPARATE formats and you need both.

         The pair he uses inside is always 1 or below: on widescreen
         `aspX = 1`, `aspY = H/W`. The coordinates of the network are `rad` and `ang`.
         It is calculated in pairs. This double plus in the `aspect` going to the shader
         inverses (`.zw`).

         `aspectx`/`aspecty` in equation language is their INVERSE — MilkDrop
         In the source it says `var_pf_aspectx = m_fInvAspectX`. So
         On the wide screen, the preset sees `aspectx = 1`, `aspecty = W/H`.

         In our case, both of them were SWAPED: the larger number went to `aspectx`.
         was given. Not inverse, swap — a preset that says `aspectx*x`
         was applying the correction to the wrong axis. 11.2% of the corpus is in the equation,
         25.7% read aspect in shader. */
      const aspX = GH > GW ? GW / GH : 1;
      const aspY = GW > GH ? GH / GW : 1;
      this._aspX = aspX; this._aspY = aspY;
      const accAsp = this._wantAcc !== false;
      const aspectx = accAsp ? 1 / aspX : (GW >= GH ? GW / GH : 1);
      const aspecty = accAsp ? 1 / aspY : (GW >= GH ? 1 : GH / GW);

      /* `progress` in MilkDrop 2 meaning: what is the PLANNED life of the preset?
         passed (shared/milkdrop-cycle.js). Old preset in transition
         Sees the SAME value: MilkDrop's two states are one of the plugin's
         Feeding it with start/end pair (milkdropfs.cpp:476, 3710).
         Old placeholder when harmony is off. 23 preset equations in the corpus
         reading; 10 for "deflate in the last 1% before transition"
         (`above(progress, 0.99)`), which the placeholder repeats every ten seconds.
         It was triggering. */
      const accProg = this._wantAcc !== false;
      const progress = accProg
        ? (this.cycle ? this.cycle.progress(this._cycleMd(cfg)) : 0)
        : (this.presetTime * 0.1) % 1;
      const fpsNow = 1 / Math.max(1e-3, step);
      const inputs = {
        time: this.time,
        frame: this.frameNo,
        fps: fpsNow,
        bass, mid, treb,
        bass_att: bassA, mid_att: midA, treb_att: trebA,
        progress,
        meshx: this.meshX, meshy: this.meshY,
        mouse_x: this.mouse.x, mouse_y: this.mouse.y, mouse_down: this.mouse.down,
        aspectx, aspecty,
        /* pixelsx/pixelsy: pixel size of the output. He wasn't in the pool, so
           reading preset was seeing zero — wanting to divide by one pixel
           The line went to infinity. It reads 178 presets (1.7%) in the corpus. */
        pixelsx: GW, pixelsy: GH,
      };
      this.preset.frame(inputs);
      const base = this.preset.captureBase();

      /* TRANSITION: the square equations of the old preset also work. own time and
         with its own progression — MilkDrop also keeps the two states on separate clocks.
         It feeds. Then the variables that DON'T move are shuffled and the new
         It is written to the preset pool; movers at the network level
         gets involved. */
      if (this.oldPreset) {
        this.oldTime += step;
        this.oldPresetTime += step;
        if (this.blendFrozen != null) this.blendProg = this.blendFrozen;
        else this.blendProg += step / Math.max(1e-3, this.blendDur);
        if (this.blendProg >= 1) {
          this._dropOld();
        } else {
          const oi = Object.assign({}, inputs, {
            time: this.oldTime,
            progress: accProg ? progress : (this.oldPresetTime * 0.1) % 1,
          });
          this.oldPreset.frame(oi);
          this.oldPreset.captureBase();
          this._blendScalars();
        }
      }

      /* Readable variables of sprites (#577): same bands as preset and
         frame rate. `progress` is the progress of the transition, NOT the life of the preset —
         MilkDrop gives the sprite the progress of the blend (the documentation says "preset
         progress"; source is valid). 1: MilkDrop last when no blend
         The value is slightly above 1. */
      this._spriteIn = {
        time: this.time, frame: this.frameNo, fps: fpsNow,
        progress: this.oldPreset ? this.blendProg : 1,
        bass, mid, treb, bass_att: bassA, mid_att: midA, treb_att: trebA,
      };

      this._buildWarpMesh();

      const src = this.targets[this.cur];
      const dst = this.targets[1 - this.cur];
      this.cur = 1 - this.cur;

      const ctx = {
        w: GW, h: GH, aspectx, aspecty, aspX, aspY,
        time: this.time, fps: fpsNow, frame: this.frameNo,
        progress,
        presetTime: this.presetTime, P: this.preset, rand: this.randPreset,
        bass, mid, treb, bass_att: bassA, mid_att: midA, treb_att: trebA,
        /* `vol` and `vol_att` IN SHADER. include.fx:62 and :66
           Defined as `_c3.w` and `_c4.w`; milkdropfs.cpp:3732-3733 o
           fills the component like this:
               0.3333f * (mdsound.imm_rel[0], mdsound.imm_rel[1], mdsound.imm_rel[2])
           Inside the parentheses is a COMMA OPERATOR and returns only the last term: i.e.
           In MilkDrop, shader `vol` is 0.3333 × treb, `vol_att` is 0.3333 ×
           treb_att — not the average of three bands. It's a mistake, but that's the presets
           written and adjusted by value: 96 presets (0.93%) in the corpus in the shader
           It reads `vol` or `vol_att`. It is exactly the same when the harmony is on; when off
           old average. In the equation language `vol` there is none in MilkDrop — there
           Author's own variable. */
        vol: this._wantAcc !== false ? 0.3333 * treb : (bass + mid + treb) / 3,
        vol_att: this._wantAcc !== false ? 0.3333 * trebA : (bassA + midA + trebA) / 3,
      };
      const oldCtx = this.oldPreset ? Object.assign({}, ctx, {
        time: this.oldTime,
        progress: accProg ? progress : (this.oldPresetTime * 0.1) % 1,
        presetTime: this.oldPresetTime,
        P: this.oldPreset,
        rand: this.oldRandPreset || this.randPreset,
      }) : null;

      // --- 3RD WARP TRANSITION
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.verts);
      gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fb);
      gl.viewport(0, 0, GW, GH);
      gl.disable(gl.BLEND);
      /* TWO DRAWINGS IN THE PAST: first the old preset MAT, then the new preset knot
         with alpha on top. The result is `old*(1-a) + new*a`.

         MilkDrop's four-state branch is the same here, with two states
         SECOND DRAWING: NO: mix if neither of them have warp shader
         It's already happening in the UVs of the network, a second matte drawing on top of it
         It would just be a waste to do so. */
      const bothFixed = !this.warpPreset && (!oldCtx || !this.oldWarpPreset);
      if (oldCtx && !bothFixed) {
        this._drawWarpPass(gl, src, this.oldWarpPreset, oldCtx, step);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        this._drawWarpPass(gl, src, this.warpPreset, ctx, step);
        gl.disable(gl.BLEND);
      } else {
        this._drawWarpPass(gl, src, this.warpPreset, ctx, step);
      }

      /* --- 4. BLUR CHAIN: source `src`, i.e. completed PREVIOUS frame
         image — shapes, waves, and waves drawn in that frame on top of the warp
         including borders.

         MilkDrop calls `BlurPasses()` after warp but as source
         It gives the INPUT of the warp, not its OUTPUT; this is his own comment
         says (milkdropfs.cpp:1479-1481):
             // Note: Warped blit just rendered from VS0 to VS1.
             SetTexture(0, (i == 0) ? m_lpVS[0] : m_lpBlur[i - 1]);
         Buffers are traded at the END of frame (1149-1151), so
         `m_lpVS[0]` is the last frame of the previous frame. We have `this.cur` every
         it rotates at frame, so `src` is exactly that buffer — the textured shapes
         the same source (`_shapeSrcTex`) from which it is fed.

         Previously we were giving `dst.tex`: the content has the same shapes but
         once it was TOO warp'd. The result is powerful zoom or rotation
         In the presets that carry the bloom, it does not stay in place but moves along the flow.
         It was to drift away and fade to the point of decay. 71.3% of the corpus GetBlur
         Because he reads it, the impact is wide.

         Position does not and should not change: warp transition BEFORE this line
         Because the warp shader is blurry produced in the previous frame
         samples the textures, the comp shader what is produced in this frame.
         The delay in MilkDrop is exactly the same (1021 warp, 1058 blur, 1099
         comp).

         HOW MANY TIPS: only as many living shaders read. MilkDrop
         counter warp's use in THIS frame, comp's use in the PREVIOUS frame
         carries the combination; While running a single preset, both are the same preset.
         For this means `max(warp, comp)`. He goes through four stages in transition,
         All are taken into account. */
      this._buildBlur(src.tex, this._blurNeed());

      /* --- 5. Drawings above warp. MilkDrop's order: shapes first,
         then custom waves, lastly default waveform. The sequence appears:
         An additive shape cannot destroy the wave drawn after it. */
      gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fb);
      gl.viewport(0, 0, GW, GH);
      /* Wave samples ONCE per frame, before drawings: custom
         The waves are drawn twice for two presets in the pass. alignment
         itself is advanced at the beginning of the frame, before the tapes. */
      /* FROM FILE with scale and anti-aliasing fit on, linear blending in transition
         (milkdropfs.cpp:909-912): MilkDrop does not open them into equations and
         If it is not written, it uses 1 to 0.75. Reading from the pool softens
         It gave 0 in the file that did not write. */
      const accW = this._wantAcc !== false;
      this._waveSamples(audio,
        accW ? this._fileVal('fwavescale', 1) : this.preset.get('wave_scale'),
        accW ? this._fileVal('fwavesmoothing', 0.75) : this.preset.get('wave_smoothing'));
      /* Textured shapes sample the PREVIOUS frame. The goal we are writing now
         read undefined behavior: writing to the same texture while reading from the same texture
         It gives garbage that varies depending on the driver. MilkDrop also has the shape sampler_main
         It feeds from the frame that is input to the warp. */
      this._shapeSrcTex = src.tex;
      /* SHAPES and WAVES are drawn from BOTH presets in the pass, their alphas
         scaling with progress: new preset `progress`, old preset
         `1 - progress`. In MilkDrop, `alpha_mult` is exactly this and RAW
         It uses progression, not cosine curve.

         Sequence old-first: at the end of the transition, the shapes of the new preset are on top
         remains. */
      if (oldCtx) {
        this._drawShapes(gl, GW, GH, this.oldPreset, 1 - this.blendProg);
        this._drawCustomWaves(gl, audio, this.oldPreset, 1 - this.blendProg);
      }
      this._drawShapes(gl, GW, GH, this.preset, oldCtx ? this.blendProg : 1);
      this._drawCustomWaves(gl, audio, this.preset, oldCtx ? this.blendProg : 1);
      /* The DEFAULT WAVE is also drawn ONE time in the transition and this is MilkDrop's
         its own behavior: its color, its alpha, its position and its mystery.
         scrambled values, `wave_mode` is not scrambled.

         INTENTIONALLY MISSING: If the wave MODE of two presets is different, MilkDrop
         transforming the shape node by node (`its = 2` puts v2 into v1
         resampling to the number of points and shuffling the positions). him
         we don't — if the modes are different, the new preset mode is used during the transition.
         it seems. Size: only if the wave mode of two presets is different and
         only during the transition period. */
      this._drawWaveModes(gl, GW, GH);
      // Motion vectors: after drawings, before compositing.
      this._drawMotionVectors(gl, GW, GH);
      /* Center blackout and borders LATEST: This is MilkDrop's turn too.
         If they were drawn before, the waves and shapes would be covered up. */
      this._drawDarkenCenter(gl, GW, GH);
      this._drawBorders(gl);

      /* --- 6. COMP PASS.

         Directly to the screen with flash limitation OFF; to an intermediate tissue when open,
         because it has to compare the bounding frame with the previous frame
         and cannot read the screen. One additional pass in closed state, one additional
         There is no texture — those who do not use the feature do not pay for it. */
      const fl = (this._flashLimit && this.flashProg) ? this._ensureFlash(GW, GH) : null;
      gl.bindFramebuffer(gl.FRAMEBUFFER, fl ? fl.raw.fb : null);
      gl.viewport(0, 0, GW, GH);
      gl.disable(gl.BLEND);
      /* Same as in warp: if neither has a compositing shader, only one
         drawing is sufficient because all inputs of the fixed path (gamma, echo,
         polishing keys) already mixed values. */
      const compBothFixed = !this.compPreset && (!oldCtx || !this.oldCompPreset);
      if (oldCtx && !compBothFixed) {
        this._drawCompPass(gl, dst, this.oldCompPreset, oldCtx);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        this._drawCompPass(gl, dst, this.compPreset, ctx);
        gl.disable(gl.BLEND);
      } else {
        this._drawCompPass(gl, dst, this.compPreset, ctx);
      }

      /* SPRITES (#577) ON TOP of the merged image — on MilkDrop
         Final drawing of the square. BEFORE flash limiter: a flashing
         Let sprites also pass without constraint (#588). Those with 'nose' open also
         `dst`, that is, the warp source of the next frame, is pressed. */
      this._drawSprites(gl, dst, fl ? fl.raw.fb : null, GW, GH);

      if (fl) this._flashPass(gl, fl, GW, GH, step);

      const c = this.ctx;
      c.clearRect(0, 0, W, H);
      c.imageSmoothingEnabled = true;
      c.drawImage(this.gl2, 0, 0, W, H);
      this._coverW = W;
      this._coverH = H;
    }

    /* Layer stack asks (#560, item 8): last frame covers entire canvas
       Did it cover it opaque? If it is covered, it is futile to draw the underlying layers.
       The copied context is `alpha:false`, so every successful frame is opaque.
       Blank if the canvas has been resized since that frame (canvas size
       is cleared when written); `_fallback` half if the engine could not be installed
       It leaves a transparent text. It doesn't cover either of them. */
    covers() {
      const c = this.canvas;
      return !this._disposed && !!c && c.width > 0 && this._coverW === c.width && this._coverH === c.height;
    }

    /* A single warp drawing. If the preset has a shader, use it with it, otherwise it is fixed.
       way — these two can be mixed in transition (old preset
       It has a shader, the new one doesn't seem to have one) and so does MilkDrop.

       Network buffer loaded by CALLER: both sketches have the same nodes
       because the UVs are already mixed. */
    _drawWarpPass(gl, src, prog, ctx, step) {
      if (prog) {
        gl.useProgram(prog.prog);
        this._bindTextures(src.tex, prog.locs);
        this._setPresetUniforms(prog.locs, ctx);
      } else {
        gl.useProgram(this.warpFixed);
        // Wrap threshold jump point (#580) on transition, 0.5 with compliance off
        this._bindMain(src.tex, this.oldPreset && this._wantAcc !== false ? this._snapPoint() : 0.5);
        gl.uniform1i(this.locWarpFixed.uPrev, 0);
        /* `decay` now matches fDecay in the file. Couldn't find it before
           It dropped to 0.98; A preset reading 0.5 was accumulating instead of ending.

           FRAME RATE CORRECTION: MilkDrop applies the decay to the PRESS frame and
           It does not correct according to frame rate. Presets were also at ~30 fps of that period
           written. Using the same number at 60 fps will slow down twice per second.
           leaves the image much darker than the preset intended —
           We saw by measuring. Scaling the base in squared time, units per second
           It makes the amount independent of the frame rate.

           LATE DECAY IS ALWAYS read from the new preset pool: there
           The standing value is already a mixture of two presets (MilkDrop is also a single preset).
           uses mixed decay). */
        /* passes COLOR_NORM in `decay` (milkdropfs.cpp:1795) — a
           Because it is carried as the top color. It does not clamp, it WRAPS:
           `decay = 50.95` by `Syst3mFailur - satanic ring V2`
           It gets 0.753 on MilkDrop, not 1.0. We were clamping it to 1, so
           That preset never went out. 36 presets (0.3%) in the corpus are like this. */
        const decay = window.SVMilkdrop.colorNorm(this.preset.get('decay'));
        /* A VALID VALUE OF ZERO: means "leave no trace". here
           `decay > 0 ? decay: It was 0.98 and considered zero as "not found"
           It was turning into a heavy scar. The special feature of the pool distinguishes the two:
           There is 1 preset in the corpus that NEVER mentions decay (default is 0.98
           right), there are 225 presets (2.17%) that eventually go down to zero and they
           They were getting the marks they didn't want. */
        const yazdi = this.preset.pool.has('decay');
        const raw = yazdi ? Math.max(0, Math.min(1, decay)) : 0.98;
        const fps = 1 / Math.max(1e-3, step);
        gl.uniform1f(this.locWarpFixed.uDecay, Math.pow(raw, REF_FPS / Math.max(1, fps)));
      }
      gl.bindVertexArray(this.vao);
      gl.drawElements(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_INT, 0);
      gl.bindVertexArray(null);
    }

    /* A single assembly drawing. WARP NETWORK instead of fullscreen triangle
       used: the mixing ratio of the transition varies per node and is
       It cannot be moved in a triangle. When there is no transition, the alpha of all nodes is 1, i.e.
       The result is exactly the same as before — only instead of three corners, it's a mesh size.
       triangle is drawn. */
    _drawCompPass(gl, dst, prog, ctx) {
      if (prog) {
        gl.useProgram(prog.prog);
        this._bindTextures(dst.tex, prog.locs);
        this._setPresetUniforms(prog.locs, ctx);
      } else {
        gl.useProgram(this.compFixed);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, dst.tex);
        gl.uniform1i(this.locComp.uSrc, 0);
        /* The inputs of the fixed path are also taken from the NEW preset pool during migration.
           is coming; the values there are already by `_blendScalars`
           has been confused or omitted. */
        const Pp = this.preset;
        const acc = this._wantAcc !== false;
        if (acc) {
          const f = this._fixedCompInputs(Pp);
          /* Here are the four corner colors: MilkDrop full screen rectangle
             draws with colors (milkdropfs.cpp:3857-3884, 3940-3946).
             Of the 2,128 presets in the corpus that do not have a comp shader, 631 were created from scratch.
             It says a big `fShader`. Ratio FROM FILE, linear on pass
             by mixing; color array shared buffer, immediate weights
             transforms (COLOR_NORM, M.fixedCompWeights per drawing). */
          const shade = this._hueCorners(this._fileVal('fshader', 0), this.time);
          const w = window.SVMilkdrop.fixedCompWeights(f.gamma, f.alpha, shade,
            this._compW || (this._compW = { main: new Float32Array(12), echo: new Float32Array(12) }));
          gl.uniform3fv(this.locComp.uWMain, w.main);
          gl.uniform3fv(this.locComp.uWEcho, w.echo);
          gl.uniform1f(this.locComp.uEchoAlpha, w.echoOn ? 1 : 0);
          gl.uniform1f(this.locComp.uEchoZoom, f.zoom);
          gl.uniform1i(this.locComp.uEchoOrient, f.orient);
        } else {
          const gamma = Pp.get('gamma') || 1;
          gl.uniform1f(this.locComp.uGamma, gamma > 0 ? gamma : 1);
          gl.uniform1f(this.locComp.uEchoAlpha, Pp.get('echo_alpha') || 0);
          gl.uniform1f(this.locComp.uEchoZoom, Pp.get('echo_zoom') || 1);
          gl.uniform1i(this.locComp.uEchoOrient, Math.round(Pp.get('echo_orient') || 0));
        }
        gl.uniform4f(this.locComp.uFx,
          Pp.get('brighten') ? 1 : 0, Pp.get('darken') ? 1 : 0,
          Pp.get('solarize') ? 1 : 0, Pp.get('invert') ? 1 : 0);
        if (this.locComp.uFxMd2) gl.uniform1f(this.locComp.uFxMd2, acc ? 1 : 0);
      }
      gl.bindVertexArray(this.vao);
      gl.drawElements(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_INT, 0);
      gl.bindVertexArray(null);
    }

    /* MOTION VECTORS (nMotionVectorsX/Y + mv_*).

       MilkDrop draws a grid of small lines representing the warp field:
       from each grid point to where that point SAMPLES from the previous frame
       a straight line. These lines, which make the flow visible, are used in some presets.
       visual signature.

       The grid is open in 92% of the presets in the corpus, but its visibility is `mv_a`
       determines: 8.6% write alpha greater than zero in the file, 5.7%
       It opens and closes in per_frame. They were not scratched at all on the engine.

       Order: AFTER drawing, BEFORE assembling — same with MilkDrop,
       that is, the vectors enter the feedback buffer and in subsequent frames
       they flow and fade away. Drawing after merging helps feed them back
       they would leave out and disappear without a trace. */
    /* bDarkenCenter — slightly darkens the RIGHT CENTER of the screen.

       It leaves 711 presets (6.9%) open in the corpus and the engine never does this.
       He wasn't reading. Its job is small but specific: converging towards the center.
       In presets, the image accumulates in the middle and becomes saturated with white, this is the dimming.
       undoes the buildup. Missing "midpoint" in open presets
       appears as "too bright".

       The shape is MilkDrop's own shape: a half-size 0.05 lozenge,
       alpha 3/32 black in the center, alpha 0 in the four corners. So a hard
       not a stain, but a shadow fading from the center. Aspect correction to X
       It is applied so that it does not distort on the wide screen. */
    _drawDarkenCenter(gl, GW, GH) {
      const P = this.preset;
      if (!P || this._wantAcc === false) return;
      if (!(P.get('darken_center') > 0)) return;
      const aspY = GW > GH ? GH / GW : 1;
      const h = 0.05;
      const d = this.lineData;
      // center + four corners + return to first corner = six-node fan
      const pts = [[0, 0], [-h * aspY, 0], [0, -h], [h * aspY, 0], [0, h], [-h * aspY, 0]];
      for (let i = 0; i < pts.length; i++) {
        const k = i * 6;
        d[k] = pts[i][0]; d[k + 1] = pts[i][1];
        d[k + 2] = 0; d[k + 3] = 0; d[k + 4] = 0;
        d[k + 5] = i === 0 ? 3 / 32 : 0;
      }
      gl.useProgram(this.lineProg);
      gl.bindVertexArray(this.lineVao);
      this._blend(gl, false);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.lineVbo);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, d, 0, pts.length * 6);
      gl.drawArrays(gl.TRIANGLE_FAN, 0, pts.length);
      gl.bindVertexArray(null);
      gl.disable(gl.BLEND);
    }

    /* OUTER and INSIDE BORDER — `ob_*` and `ib_*`.

       99.7% of presets carry these values ​​in their files; 3,100 of them
       (30.0%) a visible outer border, 1,575 (15.2%) a visible inner border
       wants, 3,906 presets (37.8%), including those driven from per_frame.
       The engine was not scratching at all.

       The ring is drawn as four trapezoids, forming a single large rectangle.
       not the smaller one on top: a miter cut at the corners, that is, a transparent one.
       Nowhere in the border is blended twice.

       The inner border starts where the outer one ends: both are from the edge
       If he measured it, the inner border would be hidden under the outer one.

       Thickness is the screen's own proportion on each axis — that's the case with MilkDrop. wide
       side stripes on screen are physically thicker than top/bottom
       visible; add aspect correction leave MilkDrop here
       it would be. */
    _drawBorders(gl) {
      const P = this.preset;
      if (!P || this._wantAcc === false) return;
      /* The border color is also passed through COLOR_NORM (milkdropfs.cpp:3245-3248):
         not clamping, but wrapping according to 256. */
      const cn = window.SVMilkdrop.colorNorm;
      /* MilkDrop's geometry (milkdropfs.cpp:3226-3284, #580): ribbon
         in clipping space from `1 − thickness` to `1` (inner border
         through: `1 − ob − ib` to `1 − ob`), with miter cut on four edges
         four trapezoids; thicknesses are not limited and the threshold is RAW transparency
         (a > 0.001, before color wrapping). Previous drawing thickness set to 0..1
         it squints, skips the minus thickness, and wraps the threshold in transparency
         was implementing: per_frame produces when running the corpus 30 frames
         outer border in 31 presets and inner border minus thickness in 13 presets
         (a visible strip on the inside with minus thickness overlapping the outer strip),
         Threshold difference in 29 cases, thickness exceeding 1 in 7 cases (strips in the middle, top
         overlapping) was coming out. */
      const rings = window.SVMilkdrop.borderRings(+P.get('ob_size'), +P.get('ib_size'), +P.get('ob_a'), +P.get('ib_a'));
      let used = false;
      const d = this.lineData;
      for (const r of rings) {
        const c = r.ring === 0
          ? [cn(P.get('ob_r')), cn(P.get('ob_g')), cn(P.get('ob_b')), cn(P.get('ob_a'))]
          : [cn(P.get('ib_r')), cn(P.get('ib_g')), cn(P.get('ib_b')), cn(P.get('ib_a'))];
        let n = 0;
        for (const [x, y] of r.verts) {
          const k = n * 6;
          d[k] = x; d[k + 1] = y;
          d[k + 2] = c[0]; d[k + 3] = c[1]; d[k + 4] = c[2]; d[k + 5] = c[3];
          n++;
        }
        if (!used) {
          gl.useProgram(this.lineProg);
          gl.bindVertexArray(this.lineVao);
          this._blend(gl, false);
          used = true;
        }
        gl.bindBuffer(gl.ARRAY_BUFFER, this.lineVbo);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, d, 0, n * 6);
        gl.drawArrays(gl.TRIANGLES, 0, n);
      }
      if (used) {
        gl.bindVertexArray(null);
        gl.disable(gl.BLEND);
      }
    }

    _drawMotionVectors(gl, GW, GH) {
      const P = this.preset;
      if (!P) return;
      const a = +P.get('mv_a');
      if (!isFinite(a) || a <= 0.002) return;
      const acc = this._wantAcc !== false;
      const rawX = +P.get('mv_x'), rawY = +P.get('mv_y');
      /* THE NUMBER IS TRUMPED AND THE FRACTIONAL PART ENTERS THE RANGE (milkdropfs.cpp:
         1187-1192): `mv_x = 12.5` means twelve columns, but columns
         It fits into a half-spaced offset grille. Upper limits are also
         separately: 64 on X, 48 on Y. The engine rolls and puts them both at 64
         was cutting. */
      let NX = acc ? Math.trunc(rawX) : Math.round(rawX);
      let NY = acc ? Math.trunc(rawY) : Math.round(rawY);
      let fdx = acc ? rawX - NX : 0;
      let fdy = acc ? rawY - NY : 0;
      if (NX > 64) { NX = 64; fdx = 0; }
      if (NY > (acc ? 48 : 64)) { NY = acc ? 48 : 64; fdy = 0; }
      if (!(NX >= 1) || !(NY >= 1)) return;
      if (!(fdx >= 0)) fdx = 0; else if (fdx > 1) fdx = 1;
      if (!(fdy >= 0)) fdy = 0; else if (fdy > 1) fdy = 1;
      // The shortest trace is a texel (milkdropfs.cpp:1225): visible even in a static field
      const minLen = 1 / Math.max(1, GW);
      const len = +P.get('mv_l');
      const dx0 = +P.get('mv_dx') || 0;
      const dy0 = +P.get('mv_dy') || 0;
      /* milkdropfs.cpp:1235-1238 — all four channels of motion vector
         It passes COLOR_NORM. */
      const cn = window.SVMilkdrop.colorNorm;
      const r = cn(P.get('mv_r')), g = cn(P.get('mv_g')), b = cn(P.get('mv_b'));
      const al = cn(a);
      const L = isFinite(len) ? len : 1;

      const v = this.verts;
      const n = this.meshX + 1;
      /* It reads the warp at the grid point from the mesh with binarized interpolation.
         Getting the nearest node, vectors in sparse grids from the network
         It shows steps. */
      const sampleUV = (x, y, out) => {
        const fx = Math.max(0, Math.min(this.meshX, x * this.meshX));
        const fy = Math.max(0, Math.min(this.meshY, y * this.meshY));
        const i0 = Math.min(this.meshX - 1, Math.floor(fx));
        const j0 = Math.min(this.meshY - 1, Math.floor(fy));
        const tx = fx - i0, ty = fy - j0;
        const o00 = (j0 * n + i0) * VSTRIDE;
        const o10 = (j0 * n + i0 + 1) * VSTRIDE;
        const o01 = ((j0 + 1) * n + i0) * VSTRIDE;
        const o11 = ((j0 + 1) * n + i0 + 1) * VSTRIDE;
        const mix = (p, q, t) => p + (q - p) * t;
        out[0] = mix(mix(v[o00 + 2], v[o10 + 2], tx), mix(v[o01 + 2], v[o11 + 2], tx), ty);
        out[1] = mix(mix(v[o00 + 3], v[o10 + 3], tx), mix(v[o01 + 3], v[o11 + 3], tx), ty);
      };

      const d = this.lineData;
      const uv = this._mvUV || (this._mvUV = [0, 0]);
      let count = 0;
      const push = (x, y) => {
        const k = count * 6;
        d[k] = x * 2 - 1;
        d[k + 1] = this._toClipY(y);
        d[k + 2] = r; d[k + 3] = g; d[k + 4] = b; d[k + 5] = al;
        count++;
      };

      gl.useProgram(this.lineProg);
      gl.bindVertexArray(this.lineVao);
      this._blend(gl, false);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.lineVbo);
      /* When the buffer is full, it is EMPTYED, not cut: a 64x48 grid 3072
         It means vector and line buffer is 512 nodes. Cut the grill
         he would only draw his top lane. */
      const flush = () => {
        if (count < 2) { count = 0; return; }
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, d, 0, count * 6);
        /* Vectors are also inflated. MilkDrop DOES NOT THICKEN THEM
           (milkdropfs.cpp:1314, a single LINELIST drawing), but its own
           The line that has a texel in its buffer is also a texel in our buffer.
           PIXELS remained — a quarter of what MilkDrop saw at 1920 width
           one Compensation is for resolution, not `thick`; multiplier 1.
           884 presets (8.6%) draw motion vectors in the corpus. */
        this._strip(gl, gl.LINES, d, count, -1, GW, GH, 1, { its: 1 });
        count = 0;
      };
      for (let j = 0; j < NY; j++) {
        /* GRID MilkDrop's grid: (j + 0.25) / (NY + fraction + 0.25 - 1)
           (milkdropfs.cpp:1244, 1256). from one side of the screen to the other
           lying down; The engine was located in the middle of the cells, so the area was half
           The cell was pulled in and the gaps were different. of MilkDrop
           `fy` is from bottom to top, ours is from top to bottom: here is the translation. */
        const fy = acc ? (j + 0.25) / (NY + fdy + 0.25 - 1) - dy0 : 0;
        if (acc && !(fy > 0.0001 && fy < 0.9999)) continue;
        const y = acc ? 1 - fy : (j + 0.5) / NY + dy0;
        for (let i = 0; i < NX; i++) {
          const fx = acc ? (i + 0.25) / (NX + fdx + 0.25 - 1) + dx0 : 0;
          if (acc && !(fx > 0.0001 && fx < 0.9999)) continue;
          const x = acc ? fx : (i + 0.5) / NX + dx0;
          if (!acc && (x < 0 || x > 1 || y < 0 || y > 1)) continue;
          sampleUV(x, y, uv);
          if (!isFinite(uv[0]) || !isFinite(uv[1])) continue;
          let ex, ey;
          if (acc) {
            /* FROM THE VECTOR POINT TOWARDS WHERE THE CONTENT OF THAT POINT CAME
               (milkdropfs.cpp:1265-1289): MilkDrop reverse emission point
               and scales the difference with `mv_l` and from a texel
               If it is short, it lengthens it. The engine was MIRRORING the difference, so
               the whole area was facing the opposite direction. MilkDrop itself mirrors
               tried and CLOSED: on line milkdropfs.cpp:1266
               `//fx2 = fx*2 - fx2;` was exactly what the engine drew. */
            let ddx = (uv[0] - x) * L;
            let ddy = (uv[1] - y) * L;
            const len = Math.sqrt(ddx * ddx + ddy * ddy);
            if (len > minLen) {
              // as it is
            } else if (len > 1e-8) {
              const k = minLen / len;
              ddx *= k; ddy *= k;
            } else {
              ddx = minLen; ddy = minLen;
            }
            ex = x + ddx; ey = y + ddy;
          } else {
            ex = x + (x - uv[0]) * L;
            ey = y + (y - uv[1]) * L;
          }
          if (!isFinite(ex) || !isFinite(ey)) continue;
          if (count + 2 > 512) flush();
          push(x, y);
          push(ex, ey);
        }
      }
      flush();
      gl.bindVertexArray(null);
      gl.disable(gl.BLEND);
    }

    /* Warp network: running per_pixel on each node and resetting the node from the previous frame
       It becomes clear what to sample. */
    /* MilkDrop's VERTICAL AXIS and ours are opposite.

       MilkDrop node transform in a space with v-axis flowing from TOP TO DOWN
       doing: `y = 0` top of screen. Our texture axis is OpenGL's own
       axis, `v = 0` at the bottom. Both spaces are internally consistent
       No errors were appearing for — only `dy`, `cy` and direction of rotation
       He was looking through the mirror.

       MEASURED: fixed shape at center, `dy = +0.02`, no other
       no movement. In our engine, the center of gravity of the track is 0.294 (up),
       It was going to 0.602 (down) with `dy = -0.02`. MilkDrop's algebra
       says the opposite: the sample point shifts with `v -= dy` and v is from above
       positive `dy` moves the image DOWN because it is down.

       In the corpus, 48.8% of the presets use `dy` or `cy`, and 49.5% use `dy` or `cy`.
       It writes a non-zero `rot` — the mirror also reverses the direction of rotation.

       The correction stops at two BOUNDARIES: `y` that goes into the equations and `y` that goes out to the texture.
       `v`. The transformation remains as it is, because it is in the MilkDrop space.
       After passing it is already working in the correct space. Shapes, waves and
       motion vectors were ALREADY correct on this axis (`_toClipY`); upside down
       only cried. */
    /* ESTABLISHES the network — twice if there is a switch.

       MilkDrop applies the per_vertex equations to BOTH PRESETS during migration.
       runs, produces two UV meshes and shuffles those meshes per node
       (`ComputeGridAlphaValues`). The mixing ratio depends on the node's own ramp.
       comes: `mix2 = a * advance + c`, clamped to 0..1. Same rate node
       It is also written as ALFASI and the shaders of the two presets are written with that alpha on top.
       is drawn on top.

       So a second feedback buffer or a second blur
       NO chain: MilkDrop also has a single tampon. Two things happen in transition
       equations and shaders, not targets. */
    _buildWarpMesh() {
      this._warpMeshPass(this.preset, this.time, 0);
      if (this.oldPreset) {
        this._ensureBlendPattern();
        this._warpMeshPass(this.oldPreset, this.oldTime, 1);
      }
    }

    _warpMeshPass(P, clock, rep) {
      const n = this.meshX + 1;
      const v = this.verts;
      const acc = this._wantAcc !== false;
      const bA = this.blendA, bC = this.blendC;
      const prog = this.blendProg;

      /* WARP VIBRATION — MilkDrop's own coefficients.

         There were four constants here (5, 3, 4, 2) and two constants in the preset file.
         The setting could not be read at all. The frequencies of the pattern in MilkDrop are FIXED
         NOT: all four are driven by cosines oscillating at their own speed,
         that is, the pattern reweaves itself over time. With constant coefficients
         What comes out is a single standing wave pattern.

         `fWarpScale` returns the SIZE of the pattern (multiplied by its inverse: large
         scale = sparse wave), time in `fWarpAnimSpeed`. in corpus
         8,265 presets (79.9%) on a scale other than the default, 4,556
         (44.0%) write at a different speed — so neither is an exception,
         rule

         Preserving division to zero: There is a preset that says `fWarpScale = 0`
         could happen, and an infinite frequency would multiply the entire network.

         BOTH VALUES ARE FROM THE FILE and THE NEW preset, in the transition the network of the old preset is
         for (#580): MilkDrop frequencies are repeated once per frame, from the new state
         calculates and applies it to both networks (milkdropfs.cpp:1591-1597). speed
         does not interfere (a flat number), the scale interferes linearly. 0 a speed:
         4 presets in the corpus say `fWarpAnimSpeed=0` and stop the pattern;
         `|| 1` was moving it again. */
      const wSpeed = acc ? this._fileOf(this.preset, 'fwarpanimspeed', 1) : 1;
      const wScaleRaw = acc ? this._fileVal('fwarpscale', 1) : 1;
      const wScale = Math.abs(wScaleRaw) < 1e-4 ? 1e-4 : wScaleRaw;
      const warpTime = clock * wSpeed;
      const wsi = 1 / wScale;
      const wf0 = 11.68 + 4.0 * Math.cos(warpTime * 1.413 + 10);
      const wf1 = 8.77 + 3.0 * Math.cos(warpTime * 1.113 + 7);
      const wf2 = 10.54 + 3.0 * Math.cos(warpTime * 1.233 + 3);
      const wf3 = 11.49 + 4.0 * Math.cos(warpTime * 0.933 + 5);
      for (let j = 0; j <= this.meshY; j++) {
        for (let i = 0; i <= this.meshX; i++) {
          const u = i / this.meshX;
          const w = j / this.meshY;
          const cx0 = u * 2 - 1;
          const cy0 = w * 2 - 1;
          let rad, ang, su, sv, fv;

          if (acc) {
            /* MilkDrop's node transformation, in its own order.

               `rad` DOES NOT SCAL: Exceeds 1 at corner in MilkDrop (square
               up to √2 on the screen). We multiply it by 0.7071 and get it to 1.
               was docking, i.e. `pow(zoom, pow(zoomexp, rad*2-1))`
               the upper half of the base was not used at all — the zoom was towards the edge
               It was weak due to its opening. in `ang` (-π, π]
               It remains within the range; Shifting to 0..2π makes `ang`i an integer
               It was shifting presets that used a non-existent multiplier.
               The node in the exact center is fixed at 0, otherwise, tane2 is there
               It gives a random direction based on the grid frequency.

               IN ASPECT transformation: applied at the beginning and returned at the end
               being taken. Steps in between (stretch, warp, rotation, translation)
               so it works in a square space and on widescreen it is circle
               The apartment is staying. In the engine, the aspect was not entering the network at all.

               ORDER was also different: zoom not around the center SCREEN
               IN THE MIDDLE, then stretch, warp, rotation, translation.
               In the engine, zoom and rotation have been replaced, and warp is at the end.
               was discarded — in presets using `rot` and `cx/cy` together
               The result was completely different.

               Vertical translation is now in the formula itself (`-y`), a separate
               NO step `1 - w`; If both were present, flip twice
               applied and the image would be turned upside down. */
            const ax = this._aspX || 1;
            const ay = this._aspY || 1;
            rad = Math.sqrt(cx0 * cx0 * ax * ax + cy0 * cy0 * ay * ay);
            ang = (i === (this.meshX >> 1) && j === (this.meshY >> 1))
              ? 0 : Math.atan2(cy0 * ay, cx0 * ax);

            const p = P.pixel(cx0 * 0.5 * ax + 0.5, cy0 * -0.5 * ay + 0.5,
              rad, ang, this._pix);

            const zoomExp = p.zoomexp === 0 ? 1 : p.zoomexp;
            const zoom = p.zoom === 0 ? 1 : p.zoom;
            const z = Math.pow(zoom, Math.pow(zoomExp, rad * 2 - 1)) || 1;
            const zi = 1 / z;
            const cx = p.cx;
            const cy = p.cy;
            su = cx0 * ax * 0.5 * zi + 0.5;
            sv = cy0 * -ay * 0.5 * zi + 0.5;

            const sx = p.sx === 0 ? 1 : p.sx;
            const sy = p.sy === 0 ? 1 : p.sy;
            su = (su - cx) / sx + cx;
            sv = (sv - cy) / sy + cy;

            const wr = p.warp * 0.0035;
            if (wr !== 0) {
              su += wr * Math.sin(warpTime * 0.333 + wsi * (cx0 * wf0 - cy0 * wf3));
              sv += wr * Math.cos(warpTime * 0.375 - wsi * (cx0 * wf2 + cy0 * wf1));
              su += wr * Math.cos(warpTime * 0.753 - wsi * (cx0 * wf1 - cy0 * wf2));
              sv += wr * Math.sin(warpTime * 0.825 + wsi * (cx0 * wf0 + cy0 * wf3));
            }

            const du = su - cx;
            const dv = sv - cy;
            const ca = Math.cos(p.rot);
            const sa = Math.sin(p.rot);
            su = du * ca - dv * sa + cx;
            sv = du * sa + dv * ca + cy;

            su -= p.dx;
            sv -= p.dy;

            // en-boyu geri al
            su = (su - 0.5) / ax + 0.5;
            sv = (sv - 0.5) / ay + 0.5;

            // MilkDrop's v-axis is top-down, ours is bottom-up
            fv = 1 - sv;
          } else {
            /* The old approach of the engine — line by line with the switch closed
               old one "Simplify" two paths by looking at the new path
               brings them closer together and takes away the meaning of the key. */
            rad = Math.min(1, Math.hypot(cx0, cy0) * 0.7071);
            ang = Math.atan2(cy0, cx0);
            if (ang < 0) ang += Math.PI * 2;
            const p = P.pixel(u, w, rad, ang, this._pix);
            const zoomExp = p.zoomexp === 0 ? 1 : p.zoomexp;
            const zoom = p.zoom === 0 ? 1 : p.zoom;
            const z = Math.pow(zoom, Math.pow(zoomExp, rad * 2 - 1)) || 1;
            const cx = p.cx;
            const cy = p.cy;
            su = (u - cx) / z + cx;
            sv = (w - cy) / z + cy;
            const ca = Math.cos(p.rot);
            const sa = Math.sin(p.rot);
            const du = su - cx;
            const dv = sv - cy;
            su = du * ca - dv * sa + cx;
            sv = du * sa + dv * ca + cy;
            const sx = p.sx === 0 ? 1 : p.sx;
            const sy = p.sy === 0 ? 1 : p.sy;
            su = (su - cx) / sx + cx;
            sv = (sv - cy) / sy + cy;
            su -= p.dx;
            sv -= p.dy;
            const wr = p.warp * 0.0035;
            if (wr !== 0) {
              su += wr * Math.sin(warpTime * 0.333 + cx0 * 5 + cy0 * 3);
              sv += wr * Math.cos(warpTime * 0.375 - cx0 * 3 + cy0 * 5);
              su += wr * Math.cos(warpTime * 0.753 - cx0 * 4 - cy0 * 2);
              sv += wr * Math.sin(warpTime * 0.825 + cx0 * 2 - cy0 * 4);
            }
            fv = sv;
          }

          const nv = j * n + i;
          const o = nv * VSTRIDE;
          const su2 = isFinite(su) ? su : u;
          const fv2 = isFinite(fv) ? fv : w;
          if (rep === 0) {
            v[o] = cx0;
            v[o + 1] = cy0;
            v[o + 2] = su2;
            v[o + 3] = fv2;
            v[o + 4] = u;
            v[o + 5] = w;
            v[o + 6] = rad;
            v[o + 7] = ang;
            v[o + 8] = 1;
          } else {
            /* The second pass calculates the OLD preset and overwrites the NEW one.
               It's confusing. When `mix2` is 0, the node is entirely the old preset.
               in the network, 1 while new; slope and slide of the ramp
               It gives `blendA`/`blendC`, i.e. the pattern of the transition.

               rad/ang is not confused: they are both GEOMETRY of the node,
               independent of preset. MilkDrop also calculates them once and
               He uses the same one in both passes. */
            let m2 = bA[nv] * prog + bC[nv];
            m2 = m2 < 0 ? 0 : m2 > 1 ? 1 : m2;
            v[o + 2] = v[o + 2] * m2 + su2 * (1 - m2);
            v[o + 3] = v[o + 3] * m2 + fv2 * (1 - m2);
            v[o + 8] = m2;
          }
        }
      }
    }

    /* TRANSITION PATTERN (MilkDrop: RandomizeBlendPattern).

       The transition does not happen everywhere at the same time: one area of the screen is separated from another
       first returning to the new preset and what makes MilkDrop's transition recognizable
       this. Two numbers are kept per node — slope `a` and offset `c` — and
       The mixture comes out as `a * progress + c`.

       There are three patterns and the FOURTH (everywhere at once) is on MilkDrop
       cannot be selected ONLY: the note in the source indicates that a uniform mixture
       Since it runs the shader on every pixel, it's half speed.
       says. That's why it says `1 + random%3`.

       `band` width of the TRANSITION ZONE of the pattern: if it is small, there will be a sharp
       If the border is large, it is a smooth transition. */
    _ensureBlendPattern() {
      const n = (this.meshX + 1) * (this.meshY + 1);
      if (!this.blendDirty && this.blendA && this.blendA.length === n) return;
      this.blendDirty = false;
      if (!this.blendA || this.blendA.length !== n) {
        this.blendA = new Float32Array(n);
        this.blendC = new Float32Array(n);
      }
      const A = this.blendA, C = this.blendC;
      const gx = this.meshX, gy = this.meshY;
      const ax = this._aspX || 1, ay = this._aspY || 1;
      /* From the seed of pattern change (#585): same transition on every screen. network
         The same pattern occurs even if the size changes and the pattern is rebuilt in the middle of the pass.
         pattern appears. */
      /* Double preset (#567) from pattern file: side = directional erase, plasma =
         plasma, radial/circle/zoom = circular. Initial parameters of the pattern
         from the random numbers of the file in order, the rest from the seed. which
         our own interpretation of what the number goes to (no MilkDrop 3 source). */
      const F = this._blendForced;
      const seeded = seededRandom(this._blendSeed || 1);
      let fi = 0;
      const R = F ? () => (fi < F.random.length ? F.random[fi++] : seeded()) : seeded;
      const FORCED = { side: 1, wipe: 1, plasma: 2, radial: 3, circle: 3, zoom: 3 };
      const type = F ? (FORCED[F.pattern] || 2) : 1 + Math.floor(R() * 3);
      if (type === 1) {
        // Directional wiping: a tape running at a random angle
        const ang = R() * 6.28;
        const vx = Math.cos(ang), vy = Math.sin(ang);
        const band = 0.1 + 0.2 * R();
        const inv = 1 / band;
        let k = 0;
        for (let y = 0; y <= gy; y++) {
          const fy = (y / gy) * ay;
          for (let x = 0; x <= gx; x++) {
            const fx = (x / gx) * ax;
            let t = (fx - 0.5) * vx + (fy - 0.5) * vy + 0.5;
            t = (t - 0.5) / Math.SQRT2 + 0.5;
            A[k] = inv * (1 + band);
            C[k] = -inv + inv * t;
            k++;
          }
        }
      } else if (type === 2) {
        // Plasma: a disordered field produced by midpoint displacement
        const band = 0.12 + 0.13 * R();
        const inv = 1 / band;
        C.fill(0);
        C[0] = R();
        C[gx] = R();
        C[gy * (gx + 1)] = R();
        C[gy * (gx + 1) + gx] = R();
        this._genPlasma(0, gx, 0, gy, 0.25, R);
        let mn = C[0], mx = C[0];
        for (let i = 0; i < n; i++) { if (C[i] < mn) mn = C[i]; if (C[i] > mx) mx = C[i]; }
        const mul = mx > mn ? 1 / (mx - mn) : 1;
        for (let i = 0; i < n; i++) {
          const t = (C[i] - mn) * mul;
          A[i] = inv * (1 + band);
          C[i] = -inv + inv * t;
        }
      } else {
        // Circular: inside out or outside in
        const band = 0.02 + 0.14 * R() + 0.34 * R();
        const inv = 1 / band;
        const dir = F ? F.direction : (R() < 0.5 ? -1 : 1);
        let k = 0;
        for (let y = 0; y <= gy; y++) {
          const dy = (y / gy - 0.5) * ay;
          for (let x = 0; x <= gx; x++) {
            const dx = (x / gx - 0.5) * ax;
            let t = Math.sqrt(dx * dx + dy * dy) * 1.41421;
            if (dir === -1) t = 1 - t;
            A[k] = inv * (1 + band);
            C[k] = -inv + inv * t;
            k++;
          }
        }
      }
    }

    /* Diamond-square (midpoint displacement). Starting from the corners
       It divides the step into two and produces noise with decreasing amplitude towards the middle points.
       He adds; This is the source of MilkDrop's plasma migration. */
    _genPlasma(x0, x1, y0, y1, dt, R) {
      const C = this.blendC;
      const n = this.meshX + 1;
      const ax = this._aspX || 1, ay = this._aspY || 1;
      const midx = (x0 + x1) >> 1, midy = (y0 + y1) >> 1;
      let t00 = C[y0 * n + x0], t01 = C[y0 * n + x1];
      let t10 = C[y1 * n + x0], t11 = C[y1 * n + x1];
      const jit = (m) => (R() * 2 - 1) * dt * m;
      if (y1 - y0 >= 2) {
        if (x0 === 0) C[midy * n + x0] = 0.5 * (t00 + t10) + jit(ay);
        C[midy * n + x1] = 0.5 * (t01 + t11) + jit(ay);
      }
      if (x1 - x0 >= 2) {
        if (y0 === 0) C[y0 * n + midx] = 0.5 * (t00 + t01) + jit(ax);
        C[y1 * n + midx] = 0.5 * (t10 + t11) + jit(ax);
      }
      if (y1 - y0 >= 2 && x1 - x0 >= 2) {
        t00 = C[midy * n + x0];
        t01 = C[midy * n + x1];
        t10 = C[y0 * n + midx];
        t11 = C[y1 * n + midx];
        C[midy * n + midx] = 0.25 * (t00 + t01 + t10 + t11) + jit(1);
        const d = dt * 0.5;
        this._genPlasma(x0, midx, y0, midy, d, R);
        this._genPlasma(midx, x1, y0, midy, d, R);
        this._genPlasma(x0, midx, midy, y1, d, R);
        this._genPlasma(midx, x1, midy, y1, d, R);
      }
    }

    /* Three levels of blurred copy. Each level is half the size of the previous one and
       horizontal+vertical goes through two passes: separable Gaussian in two passes
       It does as much work as the square of a single-pass core. */
    /* Write-read scale per stage.

       MilkDrop compresses the blurry copy into the b1n/b1x range of the preset.
       hides: All 8-bit texture is used within a narrow range.
       The interval of the second and third stage is equal to the interval of the PREVIOUS stage.
       It is given accordingly, because the input is that texture that has already been compressed.

       Dividing to zero is protected: There is a preset that says b1n and b1x are equal
       could happen, and an infinite scale would turn the entire square white. */
    _blurScaleBias(acc) {
      const out = [[1, 0], [1, 0], [1, 0]];
      if (!acc || !this.preset) return out;
      const key = ['b1', 'b2', 'b3'];
      const mn = [], mx = [];
      for (let i = 0; i < 3; i++) {
        const a = this.preset.get(key[i] + 'n');
        const b = this.preset.get(key[i] + 'x');
        mn.push(isFinite(a) ? a : 0);
        mx.push(isFinite(b) ? b : 1);
      }
      const safe = (d) => (Math.abs(d) < 1e-6 ? 1e-6 : d);
      let sc = 1 / safe(mx[0] - mn[0]);
      out[0] = [sc, -mn[0] * sc];
      for (let i = 1; i < 3; i++) {
        const span = safe(mx[i - 1] - mn[i - 1]);
        const lo = (mn[i] - mn[i - 1]) / span;
        const hi = (mx[i] - mn[i - 1]) / span;
        sc = 1 / safe(hi - lo);
        out[i] = [sc, -lo * sc];
      }
      return out;
    }

    /* The number of stages that should be produced in this frame. old during transition
       The stages of the preset are also drawn, they are also counted. */
    _blurNeed() {
      const lv = (p) => (p && p.blurLevel) || 0;
      return Math.max(lv(this.warpPreset), lv(this.compPreset),
        lv(this.oldWarpPreset), lv(this.oldCompPreset));
    }

    _buildBlur(srcTex, need) {
      const gl = this.gl;
      const acc = this._wantAcc !== false;
      /* If `need` is not given, all - silently forgetting the caller is WRONG
         It doesn't mean the image, it just means the old cost. */
      const levels = typeof need === 'number'
        ? Math.max(0, Math.min(this.blur.length, need)) : this.blur.length;
      if (levels === 0) return;
      gl.useProgram(this.blurProg);
      gl.uniform1i(this.locBlur.uSrc, 0);
      gl.bindVertexArray(this.quadVao);
      gl.activeTexture(gl.TEXTURE0);
      const L = this.locBlur;
      const setK = (k) => {
        gl.uniform4f(L.uW, k.w[0], k.w[1], k.w[2], k.w[3]);
        gl.uniform4f(L.uD, k.d[0], k.d[1], k.d[2], k.d[3]);
        gl.uniform1f(L.uCenter, k.center);
        gl.uniform1f(L.uNorm, k.norm);
      };
      const setSB = (sc, bi) => {
        gl.uniform1f(L.uScale, sc);
        gl.uniform1f(L.uBias, bi);
      };
      /* Apply darkening only to the first vertical pass. Repeating it at every blur level creates thick black lines along the top and left edges. In the corpus, 7094 presets (68.6%) specify a positive value; 1544 (14.9%) omit it and use the default 0.25. */
      const ed = acc ? Math.max(0, Math.min(1,
        this.preset ? (this.preset.get('b1ed') || 0) : 0)) : 0;
      const setEdge = (on) => {
        if (!L.uEdge) return;
        if (on) gl.uniform3f(L.uEdge, 1 - ed, ed, 5.0);
        else gl.uniform3f(L.uEdge, 1, 0, 5.0);
      };
      const sb = this._blurScaleBias(acc);
      const kH = acc ? BLUR_KERNEL.h : BLUR_KERNEL.legacy;
      const kV = acc ? BLUR_KERNEL.v : BLUR_KERNEL.legacy;
      /* Tape distances are in pixels of the SOURCE texture. horizontal and vertical
         Since the targets are now different sizes, the step depends on the target.
         incalculable: multiplying the target's nuclei per rank
         silently it would expand or contract. */
      const t0 = this.targets ? this.targets[0] : null;
      let input = srcTex;
      let iw = (t0 && t0.w) || 1;
      for (let i = 0; i < levels; i++) {
        const b = this.blur[i];
        gl.bindFramebuffer(gl.FRAMEBUFFER, b.tmp.fb);
        gl.viewport(0, 0, b.hw, b.hh);
        gl.bindTexture(gl.TEXTURE_2D, input);
        gl.uniform2f(L.uStep, 1 / iw, 0);
        setK(kH);
        /* SCALE IS IN HORIZONTAL TRANSITION and both transitions are SATURATED (#580). MilkDrop
           applies the min/max of the stage in horizontal transition (blur1_ps.fx) and
           writes the result to an 8-bit target: brightness out of range
           clipping to 0..1 BEFORE vertical blur. our goals
           half floating point; in the clipping shader. Narrowing the range
           (b1n > 0 or b1x < 1 …) and blur in 246 corpus presets reading
           That's why the blurry copy of the bright edges spread too much.
           Old way with harmony off: scale vertical, no clipping. */
        setSB(acc ? sb[i][0] : 1, acc ? sb[i][1] : 0);
        if (L.uSat) gl.uniform1f(L.uSat, acc ? 1 : 0);
        setEdge(false);
        gl.drawArrays(gl.TRIANGLES, 0, 3);

        gl.bindFramebuffer(gl.FRAMEBUFFER, b.out.fb);
        gl.viewport(0, 0, b.w, b.h);
        gl.bindTexture(gl.TEXTURE_2D, b.tmp.tex);
        gl.uniform2f(L.uStep, 0, 1 / b.hh);
        setK(kV);
        setSB(acc ? 1 : sb[i][0], acc ? 0 : sb[i][1]);
        setEdge(i === 0);
        gl.drawArrays(gl.TRIANGLES, 0, 3);

        input = b.out.tex;
        iw = b.w;
      }
      gl.bindVertexArray(null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      /* MIPMAP (#560, item 1). AFTER the frame buffer is removed
         Generating: mipmap while the texture is still associated to a linked target
         Producing is a gray area that varies per driver. `out` only
         levels — these are the textures that the preset reads; `tmp` search result and
         It is only read once at full resolution. */
      if (this._blurMip) {
        // The mipmap of the discontinued stage is also unnecessary: no one reads it.
        for (let i = 0; i < levels; i++) {
          gl.bindTexture(gl.TEXTURE_2D, this.blur[i].out.tex);
          gl.generateMipmap(gl.TEXTURE_2D);
        }
        gl.bindTexture(gl.TEXTURE_2D, null);
      }
    }

    /* MilkDrop's own formula (milkdropfs.cpp:2300, 2613: y·−2+1). interior
       buffer in MilkDrop direction (line 0 = top of image, #580), i.e. −1
       top: y of the shape and wave appears as 0 at the bottom and 1 at the top, as in the document.
       First the buffer was in the GL direction and this formula makes every shape, every wave vertical.
       was mirroring; measured on the reference plotter. */
    _toClipY(y) { return 1 - 2 * y; }

    _blend(gl, additive) {
      /* Anti-aliasing path selects alpha ceiling accordingly: must add
         1 can be exceeded in a mixture, but not in a transparent mixture. */
      this._aaAdditive = !!additive;
      gl.enable(gl.BLEND);
      if (additive) gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
      else gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    }

    /* Custom shapes. In the reference preset package, 48% use them.

       Each shape is a spectrum of triangles: center color (r,g,b,a), edge color
       (r2,g2,b2,a2). These two colors are intentionally separate in MilkDrop — most presets
       It leaves the center opaque and the edge transparent, resulting in a soft stain.
       Equating the two would turn the shapes into flat disks. */
    /* `P` is the shapes of which preset, `am` is the alpha multiplier: during transition
       The shapes of the two presets are drawn and how much of each one is determined.
       This multiplier says what will appear (MilkDrop: `alpha_mult`). transition
       1 when absent, so the multiplier is not visible. */
    _drawShapes(gl, GW, GH, preset, am) {
      const P = preset || this.preset;
      if (!P || !P.shapes || !P.shapes.length) return;
      const aMul = typeof am === 'number' ? Math.max(0, Math.min(1, am)) : 1;
      if (aMul <= 0.002) return;
      const d = this.lineData;
      /* Aspect correction is applied to X, not Y — and so is MilkDrop.
         Increasing Y also makes the circle a circle, but does not change the meaning of the radius.
         replaces: `rad` ratio of screen HEIGHT in MilkDrop, and
         Presets have chosen their values accordingly. If we scale from Y, it is wide
         All shapes appear larger on the screen. */
      const aspY = GW > GH ? GH / GW : 1;
      /* MilkDrop initializes the polygon by rotating it a quarter turn. a four-sided
         That's why the shape looks like a BAKLAVA, not a square; if we remove it it is low
         All shapes with edges are rotated 45 degrees. */
      const ANG0 = Math.PI * 0.25;
      const acc = this._wantAcc !== false;
      const out = this._shapeOut || (this._shapeOut = {});
      gl.useProgram(this.lineProg);
      gl.bindVertexArray(this.lineVao);
      for (const s of P.shapes) {
        if (!s.enabled) continue;
        for (let inst = 0; inst < s.instances; inst++) {
          const o = P.shapeFrame(s, inst, out);
          if (!o) continue;
          const rad = +o.rad;
          if (!isFinite(rad) || rad <= 0) continue;
          const cxp = +o.x * 2 - 1;
          const cyp = this._toClipY(+o.y);
          if (!isFinite(cxp) || !isFinite(cyp)) continue;
          const ang0 = +o.ang || 0;
          /* NUMBER OF EDGES, TEXTURE and ADDITIONAL DRAW after per_frame
             reading (milkdropfs.cpp:2171-2173, 2176, 2205): all three
             input-output variable. The engine was getting all three from the file, so
             Presets that changed frame by frame were frozen at the initial value. MilkDrop
             It cuts the number of sides with `(int)` and clamps it to 3..100. */
          let n = s.sides;
          let textured = s.textured;
          let additive = s.additive;
          if (acc) {
            n = Math.trunc(+o.sides);
            if (!(n >= 3)) n = 3; else if (n > 100) n = 100;
            const tx = Math.trunc(+o.textured), ad = Math.trunc(+o.additive);
            textured = isFinite(tx) && tx !== 0;
            additive = isFinite(ad) && ad !== 0;
          }
          /* milkdropfs.cpp:2185-2192. IN `alpha_mult` COLOR_NORM:
             First it is multiplied, then it reduces to 8 bits. outside make pass
             would give another alpha during. */
          const cn = window.SVMilkdrop.colorNorm;
          const c1 = [cn(o.r), cn(o.g), cn(o.b), cn((+o.a || 0) * aMul)];
          const c2 = [cn(o.r2), cn(o.g2), cn(o.b2), cn((+o.a2 || 0) * aMul)];

          if (textured) {
            /* TEXTURED: the shape is a window on top of the previous frame. center
               fits in the middle of the texture, edge points according to tex_zoom
               to a scaled radius; tex_ang returns instantiation. Color
               It MULTIPLYS the tissue, not replaces it. */
            const td = this.shapeTexData;
            const tz = Math.abs(+o.tex_zoom) > 1e-4 ? +o.tex_zoom : 1;
            const ta = +o.tex_ang || 0;
            td[0] = cxp; td[1] = cyp;
            td[2] = c1[0]; td[3] = c1[1]; td[4] = c1[2]; td[5] = c1[3];
            td[6] = 0.5; td[7] = 0.5;
            /* TEXTURE WINDOW DOES NOT CARRY THE ANGLE OF THE SHAPE and the aspect ratio in X
               There is a fix (milkdropfs.cpp:2198-2200):
                 tu = 0.5 + 0.5·cos(t·2π + tex_ang + π/4) / tex_zoom · aspectY
                 tv = 0.5 + 0.5·sin(t·2π + tex_ang + π/4) / tex_zoom
               The motor also added the angle (`ang`) to the texture angle: when the shape rotates
               The image it sampled was also rotating, whereas in MilkDrop the shape rotates
               but the window remains in place. 64.1% of the corpus is textured shape
               drawing; of which 4,981 blocks (3,388 presets, 32.8%) were built from scratch.
               uses a different angle or writes the angle frame by frame.
               There was no aspect correction either: having a window at 16:9
               It was 1/0.5625 times wider than required. */
            for (let i = 0; i <= n; i++) {
              const th = ang0 + ANG0 + (i / n) * Math.PI * 2;
              const tth = acc ? ANG0 + (i / n) * Math.PI * 2 + ta : th + ta;
              const k = (i + 1) * 8;
              td[k] = cxp + Math.cos(th) * rad * aspY;
              td[k + 1] = cyp + Math.sin(th) * rad;
              td[k + 2] = c2[0]; td[k + 3] = c2[1]; td[k + 4] = c2[2]; td[k + 5] = c2[3];
              /* Inner buffer in MilkDrop direction (line 0 on top, #580): position
                 The texture is also MilkDrop's own formula, there is no sign translation. */
              td[k + 6] = 0.5 + 0.5 * Math.cos(tth) / tz * (acc ? aspY : 1);
              td[k + 7] = 0.5 + 0.5 * Math.sin(tth) / tz;
            }
            this._blend(gl, additive);
            gl.useProgram(this.shapeTexProg);
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, this._shapeSrcTex);
            gl.uniform1i(this.locShapeTexSrc, 0);
            gl.bindVertexArray(this.shapeTexVao);
            gl.bindBuffer(gl.ARRAY_BUFFER, this.shapeTexVbo);
            gl.bufferSubData(gl.ARRAY_BUFFER, 0, td, 0, (n + 2) * 8);
            gl.drawArrays(gl.TRIANGLE_FAN, 0, n + 2);
            // Border line solid color: returning to the program.
            gl.useProgram(this.lineProg);
            gl.bindVertexArray(this.lineVao);
          } else {
            // center + n edge points + closure = fan
            d[0] = cxp; d[1] = cyp;
            d[2] = c1[0]; d[3] = c1[1]; d[4] = c1[2]; d[5] = c1[3];
            for (let i = 0; i <= n; i++) {
              const th = ang0 + ANG0 + (i / n) * Math.PI * 2;
              const k = (i + 1) * 6;
              d[k] = cxp + Math.cos(th) * rad * aspY;
              d[k + 1] = cyp + Math.sin(th) * rad;
              d[k + 2] = c2[0]; d[k + 3] = c2[1]; d[k + 4] = c2[2]; d[k + 5] = c2[3];
            }
            this._blend(gl, additive);
            gl.bindBuffer(gl.ARRAY_BUFFER, this.lineVbo);
            gl.bufferSubData(gl.ARRAY_BUFFER, 0, d, 0, (n + 2) * 6);
            gl.drawArrays(gl.TRIANGLE_FAN, 0, n + 2);
          }

          // Borderline: separate pass with MilkDrop border_* colors
          const ba = cn((+o.border_a || 0) * aMul);   // milkdropfs.cpp:2235-2238
          if (ba > 0.002) {
            for (let i = 0; i < n; i++) {
              const th = ang0 + ANG0 + (i / n) * Math.PI * 2;
              const k = i * 6;
              d[k] = cxp + Math.cos(th) * rad * aspY;
              d[k + 1] = cyp + Math.sin(th) * rad;
              d[k + 2] = cn(o.border_r); d[k + 3] = cn(o.border_g);
              d[k + 4] = cn(o.border_b); d[k + 5] = ba;
            }
            gl.bufferSubData(gl.ARRAY_BUFFER, 0, d, 0, n * 6);
            /* THE BORDER IS NOW INFLATABLE. MilkDrop border also looks like a wave
               thickens (milkdropfs.cpp:2247-2259): `its = thick ? 4 : 1`
               and four drawings slide into the corners of a single 2x2 square,
               so the linear thickness is double — the multiplier is 2, not 4.

               In our case, `thick` never reached the engine: the border was always single.
               drawing, and there was no resolution compensation either. 1920 wide
               We've got the line with a texel on MilkDrop's 512 bumper
               It was drawn at a quarter thickness. 2,961 shape blocks in the corpus
               (1,821 presets, 17.6%) draw borders; 425 of them
               (309 presets, 3.0%) `thickOutline` also wants it. */
            /* In MilkDrop format: four passes if bold (milkdropfs.cpp:2371). */
            this._strip(gl, gl.LINE_LOOP, d, n, -1, GW, GH, o.thick ? 2 : 1,
              { its: o.thick ? 4 : 1 });
          }
        }
      }
      gl.bindVertexArray(null);
      gl.disable(gl.BLEND);
    }

    /* Custom waves. In the reference package, 32% use it.

       It runs per_point for each point and x/y/color comes from there; so
       These are not "waveforms" but freeforms that the preset draws with the audio data.
       curves. Drawing a solid line would lose all of these presets. */
    /* `P` and `am`: as in the figures — the waves of the two presets are also present in the transition
       is drawn and the alpha multiplier gives how much of which appears. */
    _drawCustomWaves(gl, audio, preset, am) {
      const P = preset || this.preset;
      if (!P || !P.waves || !P.waves.length) return;
      const tb = audio.timeBytes;
      if (!tb || tb.length < 8) return;
      const aMul = typeof am === 'number' ? Math.max(0, Math.min(1, am)) : 1;
      if (aMul <= 0.002) return;
      const d = this.lineData;
      const out = this._waveOut || (this._waveOut = {});
      const cn = window.SVMilkdrop.colorNorm;
      /* Spectrum ONCE PER SQUARE AND PER CHANNEL PRESS. All at once in one preset
         There may be many spectrum waves and the waves of two presets are present in the transition.
         scratching; Running 1024 point FFTs for each is not free.
         If there is no spectrum wave, it is not calculated at all.

         In MilkDrop, `value1` is the spectrum of the left channel, `value2` is the spectrum of the right channel, and
         both from UNALIGNED sample (alignment runs after spectrum,
         pluginshell.cpp:834-835). 576 latest samples of `MilkdropSpectrum`
         It reads itself, so the channel's raw byte array is exactly that. */
      let spec = null;
      if (this._wantAcc !== false && P.waves.some((w) => w.enabled && w.spectrum)) {
        const S = window.SVMilkdropAudio;
        if (S && S.MilkdropSpectrum) {
          if (!this._specL) {
            this._specL = new S.MilkdropSpectrum();
            this._specR = new S.MilkdropSpectrum();
            this._specPair = { left: this._specL.out, right: this._specR.out };
          }
          if (this._specStale) {
            this._specL.update(audio.timeL || tb);
            this._specR.update(audio.timeR || tb);
            this._specStale = false;
          }
          spec = this._specPair;
        }
      }
      this._specData = spec;
      gl.useProgram(this.lineProg);
      gl.bindVertexArray(this.lineVao);
      /* ASPECT (#580). MilkDrop REVERSE point of custom wave
         crashes (milkdropfs.cpp:2612-2613):
             v[j].x = (x*2-1) * m_fInvAspectX;  v[j].y = (y*-2+1) * m_fInvAspectY;
         As x in widescreen, y extends as W/H — 4/3 in 4:3, 16:9
         1.78. We had no multiplier: the wave was flatter than in MilkDrop. Reference
         measured at 960x720 on the plotter (amplitude exactly 4/3 times). */
      const acc = this._wantAcc !== false;
      const invX = acc ? 1 / (this._aspX || 1) : 1;
      const invY = acc ? 1 / (this._aspY || 1) : 1;
      for (const w of P.waves) {
        if (!P.waveFrame(w)) continue;
        /* Dot count is read AFTER per_frame: preset it with sound
           can play it. It clips the `waveFrame` value and puts it in `frameSamples`.
           Threshold is MilkDrop's: normally 2, 1 in dot mode — single dot one
           It cannot establish a line, but it can establish a point. */
        const N = w.frameSamples;
        if (N < (w.useDots ? 1 : 2)) continue;
        this._customWaveSamples(tb, N, w, audio, P);
        const cw1 = this._cw1, cw2 = this._cw2;
        let count = 0;
        for (let i = 0; i < N; i++) {
          const sample = N > 1 ? i / (N - 1) : 0;
          const o = P.wavePoint(w, sample, cw1[i], cw2[i], out);
          const x = +o.x, y = +o.y;
          if (!isFinite(x) || !isFinite(y)) continue;
          const k = count * 6;
          d[k] = (x * 2 - 1) * invX;
          d[k + 1] = this._toClipY(y) * invY;
          /* milkdropfs.cpp:2487-2490 — COLOR_NORM per dot, and
             `alpha_mult` is inside again. */
          d[k + 2] = cn(o.r); d[k + 3] = cn(o.g); d[k + 4] = cn(o.b);
          d[k + 5] = cn((+o.a || 0) * aMul);
          count++;
        }
        /* The threshold should remain the same AFTER eliminating non-finite points:
           line requires two dots, dot mode one. */
        if (count < (w.useDots ? 1 : 2)) continue;
        /* SOFTENING, EXCEPT for dot mode. Unlike the default wave here
           MilkDrop conditions (milkdropfs.cpp:2508):
               if (!pState->m_wave[i].bUseDots)
                   nSamples = SmoothWave(v, nSamples, v3);
           Makes sense: in point mode, intermediate points do not soften the line, they just
           Prints twice as many dots. There are 11,884 active wave blocks in the corpus.
           4,086 of them are in dot mode. */
        let vd = d, vn = count;
        if (this._wantAcc !== false && !w.useDots) {
          vd = this.waveData;
          vn = smoothWave(d, count, vd, 0, 0);
        }
        this._blend(gl, w.additive);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.lineVbo);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, vd, 0, vn * 6);
        const gw = this.gl2.width, gh = this.gl2.height;
        /* MilkDrop's rule (milkdropfs.cpp:2650-2654): point size buffer
           2 if 1024 and above, 1 if not, +1 if bold; four passes alone
           ON THE BOLD LINE. */
        this._strip(gl, w.useDots ? gl.POINTS : gl.LINE_STRIP, vd, vn, -1,
          gw, gh, w.thick ? 2 : 1, {
            its: (w.thick && !w.useDots) ? 4 : 1,
            pt: (gw >= 1024 ? 2 : 1) + (w.thick ? 1 : 0),
          });
      }
      gl.bindVertexArray(null);
      gl.disable(gl.BLEND);
    }

    /* Own examples of the special wave — with HIS OWN softening.

       Each custom wave block has a `smoothing` variable, defaulting to 0.5,
       In other words, smoothing is REQUIRED even if the preset does not write anything. Engine this value
       parsing it but never using it: the special waves are all raw sample
       was being drawn. 32% of the presets in the corpus use special waves.

       The filter is DIFFERENT from the square wave's filter and this is intentional: mixing
       ratio is `sqrt(smoothing * 0.98)` and there are two transitions — first forward, then
       back The double transition takes away the phase shift, that is, the curve does not shift
       It softens. Using a single pass would shift the curve from one extreme to the other.

       The scale is applied AFTER smoothing; Had it been applied before, the result would have been the same.
       would be but this is the order of MilkDrop and the numbers are in floating point here
       is being kept.

       value1/value2 Left and right channel in MilkDrop, and "MilkDrop compatibility"
       same here: two aligned channels (`SVMilkdropAudio.
       MilkdropWaves`), separate spectrum of two channels in the spectrum wave. when off
       old way: two readings of a single channel shifted by `sep`. */
    _customWaveSamples(tb, N, w, audio, preset) {
      const WP = preset || this.preset;
      if (!this._cw1 || this._cw1.length < N) {
        this._cw1 = new Float32Array(Math.max(512, N));
        this._cw2 = new Float32Array(Math.max(512, N));
      }
      const a = this._cw1, b = this._cw2;
      const acc = this._wantAcc !== false;
      /* The wave that says `spectrum = 1` wants the SPECTRUM, not the waveform.
         In the corpus, 2,398 presets (23.2%) carry at least one spectral wave.

         Spectrum now comes from MilkDrop's OWN pipeline
         (`SVMilkdropAudio.MilkdropSpectrum`): same ±128 unit, same Hann
         window, same unnormalized 1024-point FFT, same equalizer.
         Formerly the visualizer's `freq` array normalized to 0..1
         was given: The SOURCE was correct, but the SCALE was not, so the wave was correct.
         was being drawn to the wrong size — `0.15 * scaling * wave_scale`
         carpani was producing something completely different from what MilkDrop was doing.

         If there is no spectrum (measurement environment, sound is not turned on), it is included in the time data. */
      const fq = acc && w.spectrum && this._specData ? this._specData : null;
      const n = tb.length;

      /* INDEXING MilkDrop's indexing, and it is DIFFERENT in the two paths.

         In the spectrum: both channels start from ZERO (`j0 = j1 = 0`) and step
         `t = (512 - sep) / N` — i.e. `sep` does not shift channels,
         It changes the STEP between the eyes.

         In waveform: Number of samples read BACK TO BACK, 480 samples
         From the middle of the buffer, the two channels are shifted in opposite directions by `sep/2`.
         The engine was instead compressing the entire buffer (2048 samples) into N:
         In a wave with 64 samples, this means a 32:1 dilution, meaning
         What is seen is not the wave itself but the overlapping noise.

         With compliance on, the waveform comes from `MilkdropWaves.custom`:
         two aligned channels, integer division of C and outside of array
         With the neighborhood at MilkDrop. For N = 512, reading starts at -16 —
         33.1% of the corpus has at least one such wave. old road beginning
         trims to 0 (wave 16 sample boat at N = 512) and rotates the array
         It reads from the gluttonous end of the 2048 buffer. */
      const SPEC_BINS = 512;
      const WAVE_MAX = 480; // NUM_WAVEFORM_SAMPLES
      if (fq) {
        const step = (SPEC_BINS - w.sep) / Math.max(1, N);
        for (let i = 0; i < N; i++) {
          const k = Math.min(SPEC_BINS - 1, Math.max(0, Math.floor(i * step)));
          a[i] = fq.left[k];
          b[i] = fq.right[k];
        }
      } else if (acc && this._waves) {
        this._waves.custom(N, w.sep, a, b);
      } else {
        const mid = Math.max(0, Math.floor((WAVE_MAX - N) / 2));
        const j0 = mid - (w.sep >> 1);
        const j1 = mid + (w.sep >> 1);
        for (let i = 0; i < N; i++) {
          a[i] = tb[(((i + j0) % n) + n) % n] - 128;
          b[i] = tb[(((i + j1) % n) + n) % n] - 128;
        }
      }
      let sm = acc && isFinite(w.smoothing) ? w.smoothing : 0;
      if (sm < 0) sm = 0; else if (sm > 1) sm = 1;
      if (sm > 0) {
        const m1 = Math.sqrt(sm * 0.98);
        const m2 = 1 - m1;
        for (let i = 1; i < N; i++) {
          a[i] = a[i] * m2 + a[i - 1] * m1;
          b[i] = b[i] * m2 + b[i - 1] * m1;
        }
        for (let i = N - 2; i >= 0; i--) {
          a[i] = a[i] * m2 + a[i + 1] * m1;
          b[i] = b[i] * m2 + b[i + 1] * m1;
        }
      }
      /* AMPLITUDE. MilkDrop: `(spectrum ? 0.15 : 0.004) * scaling * wave_scale`,
         examples are in units of ±128. The engine was using 1 for a while — private
         The waves were all twice as big as they should have been and
         `wave_scale` was not reaching them at all. Now MilkDrop has it both ways
         He uses the multiplier in HIS OWN unit.

         `wave_scale` from the file of the wave's OWN preset, without mixing
         (`pState->m_fWaveScale.eval(-1)`, milkdropfs.cpp:2429); 0 waves
         It flattens. `|| 1` was converting 0 to 1 in 102 presets (#580). */
      const ws = acc ? this._fileOf(WP, 'fwavescale', 1) : 1;
      const sc = acc ? (fq ? 0.15 : 0.004) * w.scaling * ws : w.scaling / 128;
      for (let i = 0; i < N; i++) { a[i] *= sc; b[i] *= sc; }
    }


    /* MilkDrop's wave samples: two channels, roughly -1..1, with wave_scale
       scale. Arrays are 576 examples but 480 are valid for drawing
       (NUM_WAVEFORM_SAMPLES, defines.h:152): align window max.
       Scrolls 95 samples and resets the queue. Mods can look forward
       (like `fL[i+32]`) and also extends to the reset queue in MilkDrop.

       When "MilkDrop compatibility" is on, the two channels are real left and right channel, the newest
       576 samples with MilkDrop's alignment (`SVMilkdropAudio.MilkdropWaves`).
       In a mono source, two channels are the same and Lissajous numbers 2, 3 and 5 are
       modes draw a diagonal — so does MilkDrop.

       Old way when off: single channel read from the beginning of the 2048 buffer
       samples from 128 samples of the same sequence instead of the right channel. */
    /* `bModWaveAlphaByVolume`: THE INTENSITY OF THE SOUND drives the transparency of the wave.

       It leaves 4,027 presets (38.9%) open in the corpus, and the engine never does this.
       It wasn't reading — in those presets, the wave was as bright as when it was quiet.
       He stopped, that is, his connection with the music was broken.

       Volume measurement is the average of `bass/mid/treb` in the pool, NOT `vol`:
       37.9% of presets substitute `vol' for something else in their equations.
       rewrites and if that value were entered here, alpha preset author's
       He played randomly, not according to his calculations.

       The range can be written backwards (start > end); divide by zero
       If it falls, alpha becomes infinity, so the range is preserved. */
    /* THE MODE'S OWN ALPHA. MilkDrop uses this as a switch that looks at tissue size.
       selects with: mod 2 and 5 multiply (milkdropfs.cpp:2750-2757 and
       2864-2871), kip 3 THROWS (2775-2782), kip 1 multiplies by constant 1.25
       (2728).

       SWITCH TURNED TO RANGE — intentional deviation. of MilkDrop 2
       By default, the texture size is the width of the window itself.
       (plugin.cpp:1283-1295), that is, the switch that only looks at 256/512/1024/2048
       it doesn't hold at all in a real window: the source's "alpha is fixed and FADED"
       Mode 2 (2749), which he describes as, is drawn completely opaque. Branch, MilkDrop 2
       It died while transitioning to full size tissue. The intention in the recipe when translated into a range
       coming back; projectM also chose the same path (Waveform.cpp,
       MaximizeColors). Its values ​​were taken for above 2048.

       Mode 3 has ASSIGNMENT, not multiplication: o wave_a for 392 presets (3.8%)
       It is no longer valid, and it does not remain in MilkDrop. `treble_rel` multiplying by treble
       Not the RATIO itself, but the raw tape total (milkdropfs.cpp:2650:
       `mdsound.imm[2]`); unless the bands come from MilkDrop's chain
       (no time data) is deducted at the rate seen by the preset. */
    _waveModeAlpha(a, mode, GW) {
      if (mode === 1) return a * 1.25;
      if (mode === 2 || mode === 5) {
        return a * (GW <= 256 ? 0.07 : GW <= 512 ? 0.09 : GW <= 1024 ? 0.11 : GW <= 2048 ? 0.13 : 0.15);
      }
      if (mode === 3) {
        const base = GW <= 256 ? 0.075 : GW <= 512 ? 0.15 : GW <= 1024 ? 0.22 : GW <= 2048 ? 0.33 : 0.44;
        const t = this._bands ? this._bands.imm[2] : (this.preset.get('treb') || 0);
        return base * 1.3 * t * t;
      }
      return a;
    }

    /* A wave that fades away with loudness. Key and range FROM FILE (#580):
       MilkDrop doesn't introduce all three into equations; with 0.75 if no range is written
       0.95 and mixes linearly in the transition, the key is new from the beginning of the transition
       of the preset (milkdropfs.cpp:2693-2694, state.cpp:570-572). from the pool
       reading made the missing range 0. */
    _waveVolAlpha(a) {
      let alpha = isFinite(a) ? a : 1;
      const P = this.preset;
      if (this._wantAcc !== false && P && this._fileOf(P, 'bmodwavealphabyvolume', 0) !== 0) {
        const vol = ((P.get('bass') || 0) + (P.get('mid') || 0) + (P.get('treb') || 0)) / 3;
        const a0 = this._fileVal('fmodwavealphastart', 0.75);
        const a1 = this._fileVal('fmodwavealphaend', 0.95);
        const d = a1 - a0;
        if (Math.abs(d) > 1e-6) alpha *= (vol - a0) / d;
      }
      return Math.max(0, Math.min(1, isFinite(alpha) ? alpha : 1));
    }

    /* Frame's wave data, once per frame: with "MilkDrop compliance" on
       aligning the newest 576 samples of the two channels; if there is no channel data
       (an old source) both channels are from one channel. when off or when
       status thrown when there is no data — alignment when switch is reopened
       start from scratch, not from a window of minutes ago. Spectrum too
       will be recalculated once on the new frame. */
    _frameWaves(audio) {
      this._specStale = true;
      const tb = audio.timeBytes;
      if (this._wantAcc === false || !tb || tb.length < 8) {
        this._waves = null;
        return;
      }
      if (!this._waves) this._waves = new window.SVMilkdropAudio.MilkdropWaves();
      this._waves.update(audio.timeL || tb, audio.timeR || tb);
    }

    /* Prepares audio samples into waveform.

       `fWaveSmoothing` is implemented here and NOT implemented: example string
       It was drawn as is. 8,171 presets (79.0%) in the corpus from scratch
       writes a large smoothing, 4,007 (38.7%) are 0.75 and above — i.e.
       Smoothing is no exception, it is the normal state that most presets expect.
       When it is not applied, the wave becomes much more toothy than it should be and
       noise instead of a subtle curl in presets that require high smoothing.
       it seemed.

       The filter is ONE-POLAR and ONE-WAY: each sample
       It mixes with its softened form. A symmetric (forward+backward) filter
       it would look more "correct" but MilkDrop's doesn't and the difference is visible.
       seen: one-way filter shifts the wave slightly to the RIGHT.

       Scale also comes into the mix (`s * (1 - cm)`), or as smoothing increases
       the amplitude would grow. */
    _waveSamples(audio, scale, smoothing) {
      const tb = audio.timeBytes;
      if (!tb || tb.length < 8) return false;
      if (!this._fL) { this._fL = new Float32Array(576); this._fR = new Float32Array(576); }
      const L = this._fL, R = this._fR;
      const n = tb.length;
      /* Scale at 0 with harmony on: wave flattens out, as in MilkDrop
         like (it says 102 presets `fWaveScale=0` in the corpus). old way 0
         It was counting "none" and converting it to 1. */
      const s = isFinite(scale) && (scale !== 0 || this._wantAcc !== false) ? scale : 1;
      let sm = this._wantAcc !== false && isFinite(smoothing) ? smoothing : 0;
      if (sm < 0) sm = 0; else if (sm > 1) sm = 1;
      // When harmony is on, two aligned channels will be filtered with the same filter.
      if (this._wantAcc !== false && this._waves) return this._waves.scaled(s, sm, L, R);
      const raw = (k) => (tb[k % n] - 128) / 128;
      const s2 = s * (1 - sm);
      L[0] = raw(0) * s;
      R[0] = raw(128) * s;
      for (let i = 1; i < 576; i++) {
        L[i] = raw(i) * s2 + L[i - 1] * sm;
        R[i] = raw(i + 128) * s2 + R[i - 1] * sm;
      }
      return true;
    }

    /* MilkDrop's default waveform — EIGHT separate formats.

       There used to be a single straight horizontal line here, and each preset
       He was drawing. However, `nWaveMode` is one of the most visible settings of the preset:
       0 a circle, 1 a spinning ball, 2/3 Lissajous, 4 softened horizontal
       line, 5 rotated eight, 6/7 angled double line. drawing uniform,
       It made most of the presets look completely different from what the author had drawn.

       Formulas taken from BeatDrop/MilkDrop2's DrawWave; constants
       (0.4, 0.53, 1.57, 2.3 ...) are the same values there — if we round
       the form shifts visibly. */
    _drawWaveModes(gl, GW, GH) {
      const P = this.preset;
      const cl = window.SVMilkdrop.clampColor;
      /* MODE NUMBER IS TRUNCATED, does not roll: MilkDrop cuts with `(int)`
         He gets the remainder according to 8 (milkdropfs.cpp:2653). Minus one number in C
         does not drop into any case — MilkDrop is zeroed peak in that frame
         draws dots, that is, a dot in the middle of the screen; we never
         We don't draw. There is no preset with a negative or fractional number in the file,
         but 50 presets (0.5%) calculate the mode frame by frame. */
      const acc = this._wantAcc !== false;
      let mode;
      if (acc) {
        const t = Math.trunc(P.get('wave_mode')) % 8;
        if (!(t >= 0)) return;
        mode = t;
      } else {
        mode = ((Math.round(P.get('wave_mode')) % 8) + 8) % 8;
      }
      /* ALPHA ORDER In MilkDrop: wave_a → MODE MULTIPLIER → voice replacement
         → [0,1] clamping (at the end of each case, e.g. 2697-2698). engine
         He clamped it first and then applied the multiplier of the mode; wave_a of 1
         in 2,054 presets (19.9%) above
         was halving the result: MilkDrop 0.18 for wave_a = 2 and mode 2,
         engine 0.09. */
      let alpha = P.get('wave_a');
      if (acc) alpha = this._waveModeAlpha(alpha, mode, GW);
      alpha = this._waveVolAlpha(alpha);
      if (alpha <= 0.002) return;

      const L = this._fL, R = this._fR;
      const d = this.lineData;
      const posX = (P.get('wave_x') || 0) * 2 - 1;
      /* There is NO INFLATION in wave_y. It is present in the shapes (`y*-2+1`), but not in the wave —
         The MilkDrop source said this: "It was originally upside down, so we're leaving it that way."
         marking. Thinking they are the same puts the wave on the wrong half of the screen.
         putting it. The y of all points are reversed just before drawing
         (below, MilkDrop's order). */
      const posY = (P.get('wave_y') || 0) * 2 - 1;
      let myst = P.get('wave_mystery') || 0;
      if ((mode === 0 || mode === 1 || mode === 4) && (myst < -1 || myst > 1)) {
        myst = myst * 0.5 + 0.5;
        myst -= Math.floor(myst);
        myst = Math.abs(myst) * 2 - 1;
      }
      // MilkDrop: short side is reduced by 1, long side is reduced by proportion
      const aspX = GH > GW ? GW / GH : 1;
      const aspY = GW > GH ? GH / GW : 1;

      /* There is an exception to the DEFAULT WAVE color path: MilkDrop here
         also CLAMPS BEFORE COLOR_NORM (milkdropfs.cpp:2623-2628),
         That is, it does not wrap the color - it wraps it in shape and special wave. Order:
         clamp, polish, then reduce to 8 bits. Locked in alpha: every mode
         draws to [0,1] at the end of its branch (e.g. 2697-2698), i.e.
         There is no value higher than 1 in COLOR_NORM. */
      let cr = cl(P.get('wave_r')), cg = cl(P.get('wave_g')), cb = cl(P.get('wave_b'));
      // wave_brighten: pulls the brightest channel to 1 and saturates the color
      if (P.get('wave_brighten')) {
        const mx = Math.max(cr, cg, cb);
        if (mx > 0.01) { cr /= mx; cg /= mx; cb /= mx; }
      }
      /* 8-bit vertex color AFTER polishing. Because alpha does not dock
         here it really wraps: a preset that says `wave_a=1.5`
         In MilkDrop it was drawn translucent, in our case it was drawn opaque. */
      const cn = window.SVMilkdrop.colorNorm;
      cr = cn(cr); cg = cn(cg); cb = cn(cb);
      alpha = cn(alpha);
      /* With harmony off, the old order remains: the multiplier of the mode is without interlocking and
         AFTER getting down to 8 bits. */
      if (!acc) {
        if (mode === 1) alpha = Math.min(1, alpha * 1.25);
        else if (mode === 2) alpha = Math.min(1, alpha * 0.09);
        else if (mode === 3) alpha = Math.min(1, alpha * 1.3);
      }

      /* Point count originates from valid sample count: in MilkDrop
         480 (`nVerts = NUM_WAVEFORM_SAMPLES`, milkdropfs.cpp:2666). engine
         He was using 512; since alignment resets the queue this is
         In Lissajous modes, it means 32 extra points collapse to the center.
         Old issue when closed. */
      const SAMPLES = acc ? 480 : 512;
      let n = SAMPLES;
      let off = 0;
      let breakAt = -1;
      const put = (i, x, y) => {
        const k = i * 6;
        d[k] = x; d[k + 1] = y;
        d[k + 2] = cr; d[k + 3] = cg; d[k + 4] = cb; d[k + 5] = alpha;
      };

      if (mode === 0) {
        n = SAMPLES / 2;
        off = (SAMPLES - n) / 2;
        const inv = 1 / (n - 1);
        /* CIRCLE reads RIGHT CHANNEL (milkdropfs.cpp:2702 and 2709: `fR`).
           The engine was averaging two channels — on a stereo recording
           On average, it leaves what two channels have in common and erases their differences.
           The old version with harmony turned off. */
        for (let i = 0; i < n; i++) {
          let rad = 0.5 + 0.4 * (acc ? R[i + off] : (L[i + off] + R[i + off]) * 0.5) + myst;
          const ang = i * inv * 6.28 + this.time * 0.2;
          // The first 10% is blended into the second reading: no splashing as the circle closes
          if (i < n / 10) {
            let mix = i / (n * 0.1);
            mix = 0.5 - 0.5 * Math.cos(mix * 3.1416);
            const j = i + n + off;
            const rad2 = 0.5 + 0.4 * (acc ? R[j] : (L[j] + R[j]) * 0.5) + myst;
            rad = rad2 * (1 - mix) + rad * mix;
          }
          put(i, rad * Math.cos(ang) * aspY + posX, rad * Math.sin(ang) * aspX + posY);
        }
        put(n, d[0], d[1]);
        n++;
      } else if (mode === 1) {
        n = SAMPLES / 2;
        for (let i = 0; i < n; i++) {
          const rad = 0.53 + 0.43 * R[i] + myst;
          const ang = L[i + 32] * 1.57 + this.time * 2.3;
          put(i, rad * Math.cos(ang) * aspY + posX, rad * Math.sin(ang) * aspX + posY);
        }
      } else if (mode === 2 || mode === 3) {
        // They both draw the same points; where they are separated is alpha (_waveModeAlpha)
        for (let i = 0; i < n; i++) {
          put(i, R[i] * aspY + posX, L[i + 32] * aspX + posY);
        }
      } else if (mode === 4) {
        off = 0;
        /* NUMBER OF POINTS limited to ONE THIRD of the render width
           (milkdropfs.cpp:2742-2743) and reading valid examples
           It starts in the MIDDLE (2745). The engine always indexes 480 points.
           It was reading FROM THE BEGINNING: in a narrow window, more than MilkDrop draws.
           a more frequent line, and always the first half of the wave. The border is wide
           does not bite on the screen: at 1440 pixels a third is already 480. */
        if (acc) {
          const cap = Math.trunc(GW / 3);
          if (n > cap) n = cap;
          off = Math.trunc((SAMPLES - n) / 2);
        }
        const w1 = 0.45 + 0.5 * (myst * 0.5 + 0.5);
        const w2 = 1 - w1;
        const inv = 1 / n;
        let px1 = 0, py1 = 0, px2 = 0, py2 = 0;
        for (let i = 0; i < n; i++) {
          let x = -1 + 2 * (i * inv) + posX + R[i + 25 + off] * 0.44;
          /* Y from LEFT channel (milkdropfs.cpp:2748: `fL[i + sample_offset]`);
             The engine centered the two channels. X was already reading from the right channel,
             That is, the two channels fall on two separate axes in this mode. */
          let y = (acc ? L[i + off] : 0.5 * (L[i] + R[i])) * 0.47 + posY;
          // Anti-aliasing that looks into its own past: turns the line into a flowing strip
          if (i > 1) {
            x = x * w2 + w1 * (px1 * 2 - px2);
            y = y * w2 + w1 * (py1 * 2 - py2);
          }
          put(i, x, y);
          px2 = px1; py2 = py1; px1 = x; py1 = y;
        }
      } else if (mode === 5) {
        const c = Math.cos(this.time * 0.3);
        const s = Math.sin(this.time * 0.3);
        for (let i = 0; i < n; i++) {
          const x0 = R[i] * L[i + 32] + L[i] * R[i + 32];
          const y0 = R[i] * R[i] - L[i + 32] * L[i + 32];
          put(i, (x0 * c - y0 * s) * aspY + posX, (x0 * s + y0 * c) * aspX + posY);
        }
      } else {
        /* 6 and 7: angled line. 6 SINGLE lines and lonely left in MilkDrop
           from the channel (milkdropfs.cpp:2995-3001), 7 is two dashes and
           the distance between them is from wave_y (3013-3030). Engine both
           was drawing double: 753 presets (7.3%) that read 6, second from the right channel
           He saw a line and an opening between them. With harmony off
           old state. */
        const two = mode === 7 || !acc;
        let half = SAMPLES / 2;
        /* Here too, one third of the width is the limit (milkdropfs.cpp:2907-2908)
           and reading from the middle (2913). */
        if (acc) {
          const cap = Math.trunc(GW / 3);
          if (half > cap) half = cap;
        }
        off = Math.trunc((SAMPLES - half) / 2);
        const ang = 1.57 * myst;
        const dx = Math.cos(ang), dy = Math.sin(ang);
        const cx = posX * Math.cos(ang + 1.57), cy = posX * Math.sin(ang + 1.57);
        const exs = [cx - dx * 3, cx + dx * 3];
        const eys = [cy - dy * 3, cy + dy * 3];
        /* THE LINE IS CLIPPED TO THE SCREEN and the dots spread over the remaining piece
           (milkdropfs.cpp:2937-2986). The motor always has a length of ±3
           line: most of the points lie outside the screen,
           visible part with one-third as many dots as in MilkDrop
           was being drawn. Limit knowingly ±1.1: channels in double line
           When you leave, don't let the wave end early. */
        if (acc) {
          for (let i = 0; i < 2; i++) {
            const o = 1 - i;
            for (let j = 0; j < 4; j++) {
              let t = 0, clip = false;
              if (j === 0 && exs[i] > 1.1) { t = (1.1 - exs[o]) / (exs[i] - exs[o]); clip = true; }
              else if (j === 1 && exs[i] < -1.1) { t = (-1.1 - exs[o]) / (exs[i] - exs[o]); clip = true; }
              else if (j === 2 && eys[i] > 1.1) { t = (1.1 - eys[o]) / (eys[i] - eys[o]); clip = true; }
              else if (j === 3 && eys[i] < -1.1) { t = (-1.1 - eys[o]) / (eys[i] - eys[o]); clip = true; }
              if (clip) {
                const ddx = exs[i] - exs[o], ddy = eys[i] - eys[o];
                exs[i] = exs[o] + ddx * t;
                eys[i] = eys[o] + ddy * t;
              }
            }
          }
        }
        const ex = exs[0], ey = eys[0];
        const stepX = acc ? (exs[1] - exs[0]) / half : (dx * 6) / half;
        const stepY = acc ? (eys[1] - eys[0]) / half : (dy * 6) / half;
        // Vertical direction from the side of the cropped part itself (milkdropfs.cpp:2990-2992)
        let pdx = -dy, pdy = dx;
        if (acc) {
          const ang2 = Math.atan2(stepY, stepX);
          pdx = Math.cos(ang2 + 1.57);
          pdy = Math.sin(ang2 + 1.57);
        }
        // No single line separation: MilkDrop only calculates `sep' on double line
        const sep = two ? Math.pow(posY * 0.5 + 0.5, 2) : 0;
        for (let i = 0; i < half; i++) {
          const f = 0.25 * L[i + off] + sep;
          put(i, ex + stepX * i + pdx * f, ey + stepY * i + pdy * f);
        }
        n = half;
        if (two) {
          for (let i = 0; i < half; i++) {
            const f = 0.25 * R[i + off] - sep;
            put(half + i, ex + stepX * i + pdx * f, ey + stepY * i + pdy * f);
          }
          breakAt = half;
          n = half * 2;
        }
      }

      if (n < 2) return;
      /* Color/alpha may have changed above; rewrite to vertex data.
         The order is red, green, blue. D3D11 fork of primary source here
         `cb` is written in green and `cg` is written in blue (milkdropfs.cpp:3101-3102), but
         The D3D9 code he quotes says `D3DCOLOR_RGBA_01(cr, cg, cb, alpha1)`;
         The displacement was introduced in the transmission, it is not in MilkDrop 2. */
      /* THE Y'S ARE INVERTED — Here's where MilkDrop translates, "Pre-VMS
         To stay consistent with MilkDrop" (milkdropfs.cpp:3223-3230, BeatDrop
         D3D9). This rotation continues until the inner buffer switches to the MilkDrop direction (#580).
         It wasn't there, and the bumper's own mirroring made up for it; reference
         measured with wave mode 7 on the plotter. Smoothing linear, order difference
         It doesn't. */
      for (let i = 0; i < n; i++) {
        const k = i * 6;
        d[k + 1] = -d[k + 1];
        d[k + 2] = cr; d[k + 3] = cg; d[k + 4] = cb; d[k + 5] = alpha;
      }

      /* SOFTENING. In the default wave, MilkDrop does this UNCONDITIONALLY —
         the source says `if (1)` (milkdropfs.cpp:3117) — i.e. dot
         Even in mode, which is when double dots are drawn.

         The split wave (modes 6 and 7) softens the two parts SEPARATELY;
         If it were considered a single piece, there would be a strip between the two strips that cuts across the screen.
         A line would enter. New break point 2*(old-1)+1, 2*old
         not. */
      let vd = d, vn = n, vbreak = breakAt;
      if (this._wantAcc !== false) {
        vd = this.waveData;
        if (breakAt > 0) {
          vbreak = smoothWave(d, breakAt, vd, 0, 0);
          vn = vbreak + smoothWave(d, n - breakAt, vd, breakAt, vbreak);
        } else {
          vn = smoothWave(d, n, vd, 0, 0);
        }
      }

      this._blend(gl, !!P.get('wave_additive'));
      gl.useProgram(this.lineProg);
      gl.bindVertexArray(this.lineVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.lineVbo);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, vd, 0, vn * 6);
      const kind = P.get('wave_usedots') ? gl.POINTS : gl.LINE_STRIP;
      /* MilkDrop's rule (milkdropfs.cpp:3259): in bold or dot mode,
         four passes if buffer is 512 and above; dot size 1. */
      const thickW = !!P.get('wave_thick');
      this._strip(gl, kind, vd, vn, vbreak, GW, GH, thickW ? 2 : 1, {
        its: ((thickW || !!P.get('wave_usedots')) && GW >= 512) ? 4 : 1,
        pt: 1,
      });
      gl.bindVertexArray(null);
      gl.disable(gl.BLEND);
    }

    /* Draws a strip; bolds with shifted copies if necessary.

       THERE IS THICKENING FOR TWO DIFFERENT REASONS:

       1) `wave_thick` — preset's own request. MilkDrop also draws the line by one texel.
          it scrolls and draws again, because there is no real thick line (in WebGL too
          `lineWidth` is fixed to 1 in most drivers).

       2) RESOLUTION COMPENSATION. The lines are one texel thick, so the inner bumper
          As it grows, the same line covers proportionally less space and moves back.
          It leaves less light on the feed. We measured: buffer 320 to 1024
          When it was released, the brightness of the same preset decreased to one twentieth. preset author
          chose the weight based on the ~512 buffer of that period; weight bumper
          keeping it proportional to its size, the purpose of the preset at every resolution
          It protects. A conscious deviation: MilkDrop doesn't do this, but MilkDrop
          It also held the bumper steady. */
    /* LINE WEIGHT — how many times the old path was drawn.

       It stays in one place because the old road uses it and
       The light protection multiplier of the anti-aliased path is calculated accordingly.
       If the two are separated, the brightness of the presets will slide silently while AA is on. */
    _lineDraws(GW, thickMul) {
      /* Reference 320: this is the typical internal buffer of the period in which presets were written
         width and the line weight was chosen accordingly. */
      const weight = Math.max(1, Math.min(5, Math.round(GW / 320) * (thickMul || 1)));
      // The old way: one master + up to six shifted copies.
      const n = 1 + Math.min(6, Math.max(0, (weight - 1) * 3));
      /* CONFLICT FIX. Drawing NUMBER is a good proxy for the light released
         not: shifted copies overlap each other and light
         It does not increase linearly. Deviation when scroll list is full (seven drawings)
         becomes measurable.

         MEASURED (512x384, decay=0, no shader): weight increased from 2 to 4
         DRAWING ratio is 7/4 = 1.75, LIGHT ratio is in wave mode 0/1/2/4/7
         1.58 / 1.58 / 1.76 / 1.53 / 1.59 and 1.41 on the shape border —
         average 1.58. The more light the strip without correcting the surrogate
         leaving: wave +16.0 / +33.7 / -9.6 / +19.0 / at the same measurement
         It was deviating by +17.1 percentage points.

         Coefficient 1.58/1.75 = 0.90. Applies ONLY when the list is full,
         i.e. weight 2 state bit to which `AA_TRIM` is calibrated
         remains the same. Deviation is not and cannot be reset — reason
         In `_aaSetup`: offset depends on the NUMBER of segments, with a single factor
         cannot be closed. That's why Modes 1 and 2 are still at the edge. */
      return n >= 7 ? n * 0.90 : n;
    }

    /* STRIP GEOMETRY. It opens the polyline to both sides and turns it into a triangle strip.

       Expansion is done in TEKSEL space, not in clipping space: clipping
       horizontally and vertically due to a constant opening aspect ratio in space
       would give different thicknesses — vertical lines thin, horizontal lines thick.

       JOINT POINTS MITER: two adjacent segments at each node
       normals are collected and normalized and with `1/cos(half angle)`
       is being extended. This way the strip remains uninterrupted and the segments overlap each other.
       DOES NOT RIDE — if it did, the joints would be doubled in the additive mixture.
       would be a bright spot, one that would hide the visible flaws of the old road.
       was one of them.

       MITER BOUNDARY 4: at sharp turns `1/cos` goes to infinity and the strip
       It jumps off the screen. When it exceeds the limit, the node's own segment
       falls to normal; There is a small notch left at the junction, but
       geometry remains limited. */
    _ribbon(d, n, closed, extPx, GW, GH, lenCorr) {
      const out = this.aaData;
      const sx = GW * 0.5, sy = GH * 0.5;
      const N = closed ? n + 1 : n;
      let w = 0;
      let pdx = 0, pdy = 0, hasPrev = false;
      for (let k = 0; k < N; k++) {
        const i = k % n;
        const px = d[i * 6] * sx, py = d[i * 6 + 1] * sy;
        // Direction of segment NEXT to this node
        let dx = 0, dy = 0;
        const j = closed ? (i + 1) % n : i + 1;
        if (closed || i + 1 < n) {
          dx = d[j * 6] * sx - px; dy = d[j * 6 + 1] * sy - py;
          const L = Math.sqrt(dx * dx + dy * dy);
          if (L > 1e-9) { dx /= L; dy /= L; } else { dx = pdx; dy = pdy; }
        } else { dx = pdx; dy = pdy; }
        if (!hasPrev) { pdx = dx; pdy = dy; hasPrev = true; }
        /* Miter: average of two normals. Normal = perpendicular cycle of direction. */
        let mx = -(pdy + dy), my = (pdx + dx);
        const ml = Math.sqrt(mx * mx + my * my);
        let scale = 1;
        if (ml > 1e-9) {
          mx /= ml; my /= ml;
          const c = mx * -dy + my * dx;      // Projection of square to segment normal
          scale = Math.abs(c) > 0.25 ? 1 / c : 0;
        }
        if (!scale) { mx = -dy; my = dx; scale = 1; }   // miter border: straight normal
        const ox = mx * extPx * scale, oy = my * extPx * scale;
        /* LENGTH COMPENSATION — to leave the same light as the old way.

           `gl.LINE_STRIP` scans with diamond-out rule: for one segment
           It prints one pixel on the DOMINANT axis, i.e. a 45 degree line
           It takes 1/√2 pixels per unit length. The strip is real
           covers the length. A cross-weighted wave without compensation
           It was glowing up to 41%; measured, `Benski - Atom Smasher` single
           It had increased from 0.884 to 1,000 per head.

           `max(|dx|, |dy|)` gives exactly that ratio when the direction is unit.
           Since the node is the common point of two segments, the average of the two
           being taken. NO compensation in 'thin' mode: the aim there is to imitate the old way
           not the physically correct line. */
        let corr = 1;
        if (lenCorr) {
          corr = 0.5 * (Math.max(Math.abs(pdx), Math.abs(pdy)) +
                        Math.max(Math.abs(dx), Math.abs(dy)));
        }
        for (const side of [-1, 1]) {
          const o = w * 7;
          out[o] = (px + ox * side) / sx;
          out[o + 1] = (py + oy * side) / sy;
          out[o + 2] = side;
          out[o + 3] = d[i * 6 + 2]; out[o + 4] = d[i * 6 + 3];
          out[o + 5] = d[i * 6 + 4]; out[o + 6] = d[i * 6 + 5] * corr;
          w++;
        }
        pdx = dx; pdy = dy;
      }
      return w;
    }

    /* WIDTH, GAIN and one-time GL setup of the strip.

       The strip path is called from two places — the connected line (wave, shape
       border) and independent parts (motion vectors) — and that both
       It needs to use the SAME calibration. Copied in two places
       width calculation silently performs two calculations when one is updated and the other is forgotten.
       He would draw different thicknesses. */
    _aaSetup(gl, GW, thickMul) {
      const draws = this._lineDraws(GW, thickMul);
      /* WIDTH: A texel at reference 320, with proportion above. old
         continuous, as opposed to gradual weight of the path—2 in 640, 2 in 1024
         3.2, 6 texels in 1920. Apparent thickness independent of resolution
         remains, which was the purpose of the preset.

         Reference 512 in `thin` mode: MilkDrop's own line is that size
         It was a texel on the bumper, so this is the REAL thickness. No light protection,
         Therefore, wave-carrying presets become fainter — the user can
         He chooses knowingly. */
      const ref = this._lineStyle === 'thin' ? 512 : 320;
      const wPx = Math.max(1, (GW / ref) * (thickMul || 1));
      const half = Math.max(0.5, wPx * 0.5);
      /* LIGHT PROTECTION: stripe `2*half` leaves light along the texel, old road
         `draws` times a texel. The ratio makes the two equal. 1 in subtle mode.

         AA_TRIM IS A MEASURED CALIBRATION, not derived. on paper
         the rate had to be adequate; The strip is consistently larger when you measure it.
         left light. The reason is the scanning rule of `gl.LINE_STRIP`: each segment
         prints pixels only on the dominant axis and breaks segment breaks
         This means that the "length" drawn by GL is shorter than the actual length.
         Since there is one effect per segment, it is complete with a single number.
         cannot be closed.

         Metering (512x384, `decay=0`, no shader — so only that frame's
         the light it releases, without interfering with the gain of the loop; wave mode 0/1/2/4/7):
         +19.3 / +22.0 / +3.0 / +18.8 / +20.6 percent without coefficient;
         0.86 to +3.9 / +12.2 / -9.3 / +3.4 / +4.8.
         It does not and cannot be exactly zero: the deviation depends on the NUMBER of segments, a single
         It cannot be closed with a multiplier. Mode 2 draws the shortest line, GL's segment
         The extra pixels per head outweigh proportionally there. */
      const gain = this._lineStyle === 'thin' ? 1 : AA_TRIM * draws / (2 * half);
      const L = this.locAA;
      gl.useProgram(this.aaProg);
      /* The strip is ONE TEXEL wider than half width: softening is there
         takes shelter and the integral of the coverage becomes exactly `2 * half`, which means that the light
         The protection calculation is based on this. */
      const ext = half + 1;
      gl.uniform1f(L.uHalf, half);
      gl.uniform1f(L.uExt, ext);
      gl.uniform1f(L.uGain, gain);
      /* In additive mixture, alpha can exceed 1; exceeds in transparent mixture
         `ONE_MINUS_SRC_ALPHA` goes negative and subtracts the image underneath. */
      gl.uniform1f(L.uMax, this._aaAdditive ? 64 : 1);
      gl.bindVertexArray(this.aaVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.aaVbo);
      return ext;
    }

    /* Anti-aliased drawing. `d` stripe data, `n` number of points. */
    _aaStrip(gl, d, n, breakAt, GW, GH, thickMul, closed) {
      if (n < 2) return;
      const ext = this._aaSetup(gl, GW, thickMul);
      const seg = (off, cnt) => {
        if (cnt < 2) return;
        const v = this._ribbon(d.subarray(off * 6, (off + cnt) * 6), cnt,
          closed, ext, GW, GH, this._lineStyle !== 'thin');
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.aaData, 0, v * 7);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, v);
      };
      if (breakAt > 0) { seg(0, breakAt); seg(breakAt, n - breakAt); }
      else seg(0, n);
      gl.bindVertexArray(null);
    }

    /* INDEPENDENT PARTS (motion vectors). like `gl.LINES`: both points
       its own line, there is no continuity between them.

       All drawn in ONE strip of triangles, one drawing per piece
       not by call: a 64x48 grid means 3072 vectors and that's it
       The draw call would eat up the square by itself. DEGENERATED between parts
       connecting — the zero-area triangle produces no parts, so
       The `side` value in between is not sampled at all. */
    _aaSegments(gl, d, n, GW, GH, thickMul) {
      if (n < 2) return;
      const ext = this._aaSetup(gl, GW, thickMul);
      const out = this.aaData;
      const sx = GW * 0.5, sy = GH * 0.5;
      const lenCorr = this._lineStyle !== 'thin';
      let w = 0;
      /* Buffer limit: up to six vertices per piece (four vertices + two
         degenerate). The part that does not fit is not scratched, it is emptied at that point. */
      const kapasite = Math.floor(out.length / 7);
      const bosalt = () => {
        if (w >= 4) {
          gl.bufferSubData(gl.ARRAY_BUFFER, 0, out, 0, w * 7);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, w);
        }
        w = 0;
      };
      const yaz = (px, py, side, o, corr) => {
        const k = w * 7;
        out[k] = px / sx; out[k + 1] = py / sy; out[k + 2] = side;
        out[k + 3] = d[o + 2]; out[k + 4] = d[o + 3];
        out[k + 5] = d[o + 4]; out[k + 6] = d[o + 5] * corr;
        w++;
      };
      for (let i = 0; i + 1 < n; i += 2) {
        if (w + 6 > kapasite) bosalt();
        const a = i * 6, b = (i + 1) * 6;
        const x0 = d[a] * sx, y0 = d[a + 1] * sy;
        const x1 = d[b] * sx, y1 = d[b + 1] * sy;
        let dx = x1 - x0, dy = y1 - y0;
        const L = Math.sqrt(dx * dx + dy * dy);
        if (L < 1e-9) continue;                    // zero length: nothing to draw
        dx /= L; dy /= L;
        const ox = -dy * ext, oy = dx * ext;
        /* Length compensation for the same reason as in the strip: in `gl.LINES`
           scans with the diamond-out rule, i.e. a diagonal piece per unit length
           It takes 1/√2 pixels per head. */
        const corr = lenCorr ? Math.max(Math.abs(dx), Math.abs(dy)) : 1;
        /* DEGENERATE CONNECTION: last peak of the previous one and first peak of the new one
           It is written once more. Two are added, one is not — one vertex
           reverses the winding direction and the next piece is made into rear-facing triangles.
           he would return. Copying the previous vertex as is: triangle with zero area
           Because the color is not already sampled, but copying "which color
           It completely eliminates the "right" question. */
        if (w > 0) {
          const k = (w - 1) * 7;
          for (let c = 0; c < 7; c++) out[w * 7 + c] = out[k + c];
          w++;
          yaz(x0 - ox, y0 - oy, -1, a, corr);
        }
        yaz(x0 - ox, y0 - oy, -1, a, corr);
        yaz(x0 + ox, y0 + oy, 1, a, corr);
        yaz(x1 - ox, y1 - oy, -1, b, corr);
        yaz(x1 + ox, y1 + oy, 1, b, corr);
      }
      bosalt();
      gl.bindVertexArray(null);
    }

    /* TRANSITIONS OF MILKDROP. `its` is drawn times; each pass the previous one
       slides a texel on top of it — first x, then y, then x back, so
       A 2x2 block (milkdropfs.cpp:2376-2381, 2659-2664, 3263-3270).
       `d` is eventually rolled back: the caller reuses the buffer. */
    _mdPasses(gl, d, n, its, GW, GH, draw) {
      draw();
      if (!(its > 1)) return;
      const ix = 2 / GW, iy = 2 / GH;
      const step = [[ix, 0], [0, iy], [-ix, 0]];
      let tx = 0, ty = 0;
      for (let it = 1; it < Math.min(4, its); it++) {
        const sx = step[it - 1][0], sy = step[it - 1][1];
        for (let i = 0; i < n; i++) { d[i * 6] += sx; d[i * 6 + 1] += sy; }
        tx += sx; ty += sy;
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, d, 0, n * 6);
        draw();
      }
      for (let i = 0; i < n; i++) { d[i * 6] -= tx; d[i * 6 + 1] -= ty; }
    }

    /* `md`: MilkDrop's rule for this plot — `its` number of passes, `pt`
       dot size (texel). Dots are drawn with this rule in EVERY way:
       there is nothing to anti-alias at dot, MilkDrop's thresholds (512,
       1024) is already increasing the size with tampons. Lines only `milkdrop`
       in the form; Others use their own thickness calculations. */
    _strip(gl, kind, d, n, breakAt, GW, GH, thickMul, md) {
      /* ANTI-ALISTED PATH is for LINE only. Stripe in point mode
         There is no such thing as; The dots are drawn the old way. */
      /* ANTI-ALISTED PATH now also has three line formats: wave stripe,
         shape border (closed strip) and motion vectors (independent
         parts). The same `lineStyle` setting drives all three — one
         If the other one was soft and jagged, the adjustment would be incomplete. */
      const aa = this._lineStyle !== 'milkdrop' && this.aaProg;
      if (aa && kind === gl.LINES) {
        this._aaSegments(gl, d, n, GW, GH, thickMul);
        gl.useProgram(this.lineProg);
        gl.bindVertexArray(this.lineVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.lineVbo);
        return;
      }
      if (aa && (kind === gl.LINE_STRIP || kind === gl.LINE_LOOP)) {
        this._aaStrip(gl, d, n, breakAt, GW, GH, thickMul, kind === gl.LINE_LOOP);
        /* The caller had left `lineProg`/`lineVao` connected; AA way both
           also changed it. The next drawing is wrong if it does not connect its own program.
           He would draw with a shader. */
        gl.useProgram(this.lineProg);
        gl.bindVertexArray(this.lineVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.lineVbo);
        return;
      }
      const draw = () => {
        if (breakAt > 0) {
          gl.drawArrays(kind, 0, breakAt);
          gl.drawArrays(kind, breakAt, n - breakAt);
        } else {
          gl.drawArrays(kind, 0, n);
        }
      };
      const its = (md && md.its) || 1;
      if (kind === gl.POINTS) {
        if (this.locLine) gl.uniform1f(this.locLine.uPointSize, (md && md.pt) || 1);
        this._mdPasses(gl, d, n, its, GW, GH, draw);
        return;
      }
      if (this._lineStyle === 'milkdrop' && md) {
        this._mdPasses(gl, d, n, its, GW, GH, draw);
        return;
      }
      draw();
      /* INFLATION in all line formats: wave strip (LINE_STRIP),
         shape border (LINE_LOOP) and motion vectors (LINES). MilkDrop
         draws all three of them as a texel in its own buffer and our buffer
         much larger — if not compensated, all three become thinner and fainter in proportion.
         Point mode (POINTS) is out: no dash there. */
      if (kind !== gl.LINE_STRIP && kind !== gl.LINE_LOOP && kind !== gl.LINES) return;
      /* Reference 320: this is the typical internal buffer of the period in which presets were written
         width and the line weight was chosen accordingly. reference 512
         In a 640 buffer, compensation is not activated at all and preset
         It was visibly dimmed—we measured it in the brightness trace. */
      const weight = Math.max(1, Math.min(5, Math.round(GW / 320) * (thickMul || 1)));
      if (weight < 2) return;
      const ox = 2 / GW, oy = 2 / GH;
      const offsets = [[ox, 0], [0, oy], [ox, oy], [-ox, 0], [0, -oy], [-ox, -oy]];
      for (let k = 0; k < Math.min(offsets.length, (weight - 1) * 3); k++) {
        const sx = offsets[k][0], sy = offsets[k][1];
        for (let i = 0; i < n; i++) { d[i * 6] += sx; d[i * 6 + 1] += sy; }
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, d, 0, n * 6);
        draw();
        for (let i = 0; i < n; i++) { d[i * 6] -= sx; d[i * 6 + 1] -= sy; }
      }
    }


    // ------------------------------------------------------------ sprite'lar
    /* SPRITE COMMANDS (#577). The main process can be controlled from the panel, controller or
       launch/delete from keys of visualizer window
       sends the command to EVERY engine (windows, Spout/Syphon, web out,
       panel preview); The page puts them sequentially into `SVMdSpriteQueue`.
       Each screen executes the same commands in the same order and the initialization seed
       Since it comes with a command, the sprite's rand is the same on every screen (#585).
       Exporter does not receive commands: live sprites are a snapshot of the show
       part, not the job — it's also started manually in MilkDrop. */
    /* START WHEN THE PICTURE IS READY. MilkDrop simultaneous while launching the image
       loading: The sprite spends its entire life with its image. picture here
       sounds asynchronous; If the sprite started immediately, its first frames would be without images.
       would pass by and a short-lived sprite (e.g. dies in eight frames and leaves no trace)
       leaving) was completely invisible — measured, that's how it happened. Start until the picture arrives
       and the sprite's clock starts from that frame.

       Commands IN ORDER: deletion after a pending initialization
       is waiting, otherwise "initialize, then delete all" would be applied in reverse and
       The slot order would diverge between screens. If the image cannot be loaded or
       Startup drops if not in SPRITE_WAIT_MS — also in MilkDrop
       The sprite whose image cannot be opened does not start. */
    _takeSpriteCommands() {
      const q = typeof window !== 'undefined' && window.SVMdSpriteQueue;
      if (q && q.length) {
        for (const c of q) {
          if (!c || !(c.id > this._spriteSeq)) continue;
          this._spriteSeq = c.id;
          this._spriteWait.push({ c, at: 0 });
        }
      }
      while (this._spriteWait.length) {
        const w = this._spriteWait[0];
        const c = w.c;
        if (c.op === 'launch' && c.def) {
          if (!this._spriteTexFor(c.key, c.def.colorkey)) {
            const rec = this._spriteTex.get(c.key);
            const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
            if (!w.at) w.at = now;
            if (rec && !rec.failed && now - w.at < SPRITE_WAIT_MS) break;
            this._spriteWait.shift();
            continue;
          }
        }
        this._spriteWait.shift();
        this._spriteCommand(c);
      }
    }

    _spriteCommand(c) {
      const S = typeof window !== 'undefined' && window.SVMilkdropSprites;
      const M = typeof window !== 'undefined' && window.SVMilkdrop;
      if (!S || !M) return;
      if (!this.sprites) this.sprites = new S.SpriteSet(M);
      this.sprites.setAccurate(this._wantAcc !== false);
      if (c.op === 'launch' && c.def) {
        this.sprites.launch(c.def, { seed: c.seed, time: this.time, frame: this.frameNo, key: c.key });
      } else if (c.op === 'kill') this.sprites.killNum(c.num);
      else if (c.op === 'newest') this.sprites.killNewest();
      else if (c.op === 'oldest') this.sprites.killOldest();
      else if (c.op === 'all') this.sprites.killAll();
    }

    /* Sprite texture by image ID. From the main process on the first request
       (data address from IPC in application, from broadcast server in web output
       an address) is requested and is null until it arrives. Sprite's CODE is always
       frame works — just waiting for drawing; so the state of the sprite is
       It does not depend on which frame the picture comes in and the screens do not separate.
       Sprites using the same image share a single texture; color key
       that of the sprite that loads the texture FIRST (so does MilkDrop). */
    _spriteTexFor(key, colorkey) {
      let t = this._spriteTex.get(key);
      if (t) return t.tex ? t : null;
      t = { tex: null, w: 0, h: 0, failed: false };
      this._spriteTex.set(key, t);
      const api = typeof window !== 'undefined' ? window.api : null;
      if (!api || !api.milkdropSpriteImage) { t.failed = true; return null; }
      Promise.resolve(api.milkdropSpriteImage(key)).then((r) => {
        const src = r && (r.url || r.dataUrl);
        if (!src || this._spriteTex.get(key) !== t || !this.gl) { t.failed = true; return; }
        const img = new Image();
        img.onload = () => this._placeSpriteTexture(key, t, img, colorkey);
        img.onerror = () => { t.failed = true; };
        img.src = src;
      }).catch(() => { t.failed = true; });
      return null;
    }

    /* The chroma key is applied to pixels, meaning the image is first rendered to a 2D canvas.
       is being drawn. MilkDrop accepted images up to 2048x2048; the elder
       The ratio is preserved and reduced to that limit. Mipmap: sprites most of the time
       It was drawn smaller and appeared cropped without filtering. wrapping
       REPEAT — `repeatx/y` tiling the texture. */
    _placeSpriteTexture(key, t, img, colorkey) {
      const gl = this.gl;
      if (!gl || (gl.isContextLost && gl.isContextLost()) || this._spriteTex.get(key) !== t) return;
      const S = window.SVMilkdropSprites;
      const k = Math.min(1, 2048 / Math.max(1, img.naturalWidth, img.naturalHeight));
      const w = Math.max(1, Math.round(img.naturalWidth * k));
      const h = Math.max(1, Math.round(img.naturalHeight * k));
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const x = c.getContext('2d', { willReadFrequently: true });
      x.drawImage(img, 0, 0, w, h);
      const data = x.getImageData(0, 0, w, h);
      S.applyColorKey(data.data, colorkey >>> 0);
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, data.data);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
      gl.bindTexture(gl.TEXTURE_2D, null);
      t.tex = tex;
      t.w = w;
      t.h = h;
    }

    /* Texture that no sprite uses is dropped immediately — MilkDrop too
       When the last sample of the image is gone, it deletes the texture. Next launch image
       reloads it with its own color key. */
    _releaseSpriteTex() {
      if (!this._spriteTex.size) return;
      const used = new Set();
      if (this.sprites) for (const s of this.sprites.slots) if (s) used.add(s.key);
      // And the picture of those waiting to start: if left, it would never be ready
      for (const w of this._spriteWait) if (w.c.op === 'launch') used.add(w.c.key);
      for (const [key, t] of this._spriteTex) {
        if (used.has(key)) continue;
        if (t.tex && this.gl) this.gl.deleteTexture(t.tex);
        this._spriteTex.delete(key);
      }
    }

    _ensureSpriteGL(gl) {
      if (this.spriteProg) return true;
      if (this._spriteFail) return false;
      const p = this._link(SPRITE_VERT, SPRITE_FRAG);
      if (!p.ok) { this._spriteFail = true; return false; }
      this.spriteProg = p.prog;
      this.locSprite = {
        uTex: gl.getUniformLocation(p.prog, 'uTex'),
        uCol: gl.getUniformLocation(p.prog, 'uCol'),
        uTexAlpha: gl.getUniformLocation(p.prog, 'uTexAlpha'),
        uYSign: gl.getUniformLocation(p.prog, 'uYSign'),
      };
      this.spriteVao = gl.createVertexArray();
      this.spriteVbo = gl.createBuffer();
      gl.bindVertexArray(this.spriteVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.spriteVbo);
      gl.bufferData(gl.ARRAY_BUFFER, 16 * 4, gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);
      gl.bindVertexArray(null);
      return true;
    }

    /* A square sprite. First the commands, then the code for each sprite (slot
       respectively), then drawing: if `burn` is on, first feed back, then
       to the image — MilkDrop's turn. Alpha channel of targets is not touched
       (color mask): the alpha of the blend modes alone determines the blend. */
    _drawSprites(gl, dst, outFb, GW, GH) {
      this._takeSpriteCommands();
      if (!this.sprites || !this.sprites.count()) { this._releaseSpriteTex(); return; }
      const S = window.SVMilkdropSprites;
      this.sprites.setAccurate(this._wantAcc !== false);
      const list = this.sprites.step(this._spriteIn || {});
      if (list.length && this._ensureSpriteGL(gl)) {
        const L = this.locSprite;
        gl.useProgram(this.spriteProg);
        gl.bindVertexArray(this.spriteVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.spriteVbo);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindSampler(0, null);
        gl.uniform1i(L.uTex, 0);
        gl.colorMask(true, true, true, false);
        gl.blendEquation(gl.FUNC_ADD);
        const blend = (b) => {
          if (!b) { gl.disable(gl.BLEND); return; }
          gl.enable(gl.BLEND);
          if (b === 'add') gl.blendFunc(gl.ONE, gl.ONE);
          else if (b === 'srccolor') gl.blendFunc(gl.SRC_COLOR, gl.ONE_MINUS_SRC_COLOR);
          else gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        };
        for (const d of list) {
          const t = this._spriteTexFor(d.key, d.colorkey);
          if (!t) continue;
          const c = S.spriteColor(d, window.SVMilkdrop);
          gl.bufferSubData(gl.ARRAY_BUFFER, 0, S.spriteQuad(d, t.w, t.h, GW, GH));
          gl.bindTexture(gl.TEXTURE_2D, t.tex);
          gl.uniform4f(L.uCol, c.color[0], c.color[1], c.color[2], c.color[3]);
          gl.uniform1f(L.uTexAlpha, c.texAlpha ? 1 : 0);
          blend(c.blend);
          if (d.burn && dst) {
            gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fb);
            gl.viewport(0, 0, GW, GH);
            gl.uniform1f(L.uYSign, -1);
            gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
          }
          gl.bindFramebuffer(gl.FRAMEBUFFER, outFb);
          gl.viewport(0, 0, GW, GH);
          gl.uniform1f(L.uYSign, 1);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        }
        gl.disable(gl.BLEND);
        gl.colorMask(true, true, true, true);
        gl.bindTexture(gl.TEXTURE_2D, null);
        gl.bindVertexArray(null);
        // Next drawing (flash limiter) is waiting on the same target
        gl.bindFramebuffer(gl.FRAMEBUFFER, outFb);
      }
      this._releaseSpriteTex();
    }

    /* What the panel and diagnostics see: numbers of running sprites, slot
       respectively. */
    spritesLive() {
      return this.sprites ? this.sprites.slots.filter(Boolean).map((s) => s.num) : [];
    }

    // If the engine cannot be installed, do not leave the stage empty
    _fallback(W, H) {
      this._coverW = 0;
      const c = this.ctx;
      c.clearRect(0, 0, W, H);
      c.fillStyle = 'rgba(255,255,255,0.35)';
      c.font = Math.round(Math.min(W, H) * 0.03) + 'px system-ui, sans-serif';
      c.textAlign = 'center';
      const rawMsg = this.error || 'The MilkDrop engine could not start';
      const msg = (window.SVI18n && window.SVI18n.t) ? window.SVI18n.t(rawMsg) : rawMsg;
      const maxW = Math.max(40, W * 0.86);
      const words = String(msg).split(/\s+/);
      const lines = [];
      let line = '';
      words.forEach((w) => {
        const next = line ? (line + ' ' + w) : w;
        if (line && c.measureText(next).width > maxW) {
          lines.push(line);
          line = w;
        } else line = next;
      });
      if (line) lines.push(line);
      const lh = Math.round(Math.min(W, H) * 0.042);
      let y = H / 2 - ((lines.length - 1) * lh) / 2;
      lines.forEach((ln) => { c.fillText(ln, W / 2, y); y += lh; });
    }

    /* `monitor` — the preset's own debug probe.

       The preset language is a 'monitor' variable that can be written per frame.
       defines; NOT a render input, only for the author to look at.
       The engine was pooling the value but not extracting it anywhere, so
       Those lines of 4,489 presets (43.4%) in the corpus were dead. projectM's
       #664 has been keeping the same request open for years.

       If there is no preset or `monitor` is not written at all, `null` is returned —
       Returning 0 would show "preset wrote zero" and "nobody wrote" the same
       and on the panel they are two very different things. */
    /* MILKDROP COLORS IN THE LIGHTS (#589). Lights match the background or theme
       could pick up colors but not MilkDrop's: background palette
       It is only read from the background layers.

       The drawn square is reduced to 64x16 (the browser's box filter
       average) and is divided into `n` slices from left to right. color of my slice
       weighted average of brightness SQUARED: a dark background
       The small but bright detail above it would be drowned in gray on average.
       64x16 pixels read back — not full frame — and light alone
       When you want, it measures ~30 Hz in the message.

       TWO CANVAS (Found in #575). Minify to canvas on GPU, read frequently
       from the second 64x16 canvas devoted to reading. `getImageData` in single canvas
       was reading back from GPU every ~33ms and Chromium "willReadFrequently"
       It was giving a warning (self-test considers the warning as an error). Squeeze one canvas
       dedicating it to reading is a full-size frame — ~8MB at 1080p — at a time.
       It would pull it to the processor. The only small square read back like this is 4 KB.

       READBACK DOES NOT MAKE YOU WAIT (#621). Even a small square can be seen from the GPU canvas.
       copy to processor canvas, allowing GPU to finish ALL work for that frame
       expected: When OpenRGB is on and the source is MilkDrop, the visualizer
       the main thread was spending ~16% of its time in this wait (1.5
       248 ms in sec profile). No asynchronous reading of 2D canvas
       (tried `createImageBitmap`: read again waited at `getImageData`).
       Reading is now in the engine's own WebGL2 context (`_gpuColors`): a frame
       copying to the texture and producing mipmap (real box average on GPU),
       A mip level pixel buffer with a width of at least 64 is desired and
       a fence is put up; The data is received on the next call after passing the fence. light
       It sees the colors of the previous reading — ~33 ms old. First call and
       The WebGL2-free environment is synchronous the old way. */
    sampleColors(n) {
      const src = this.canvas;
      if (!src || !src.width || !src.height || typeof document === 'undefined') return [];
      const cols = Math.max(1, Math.min(16, Math.round(n) || 8));
      if (!this._colorData || !this._gpuColors()) this._cpuColors();
      if (!this._colorData) return [];
      return colorSlices(this._colorData, this._colorW, this._colorH, cols);
    }

    // Old way: shrinking to 64x16 on 2D canvas and reading back simultaneously
    _cpuColors() {
      const SW = 64, SH = 16;
      const small = () => {
        const c = document.createElement('canvas');
        c.width = SW;
        c.height = SH;
        return c;
      };
      if (!this._colorCanvas) this._colorCanvas = small();
      if (!this._colorRead) this._colorRead = small();
      const x = this._colorCanvas.getContext('2d');
      const xr = this._colorRead.getContext('2d', { willReadFrequently: true });
      if (!x || !xr) return;
      x.imageSmoothingEnabled = true;
      x.imageSmoothingQuality = 'high';
      x.clearRect(0, 0, SW, SH);
      x.drawImage(this.canvas, 0, 0, SW, SH);
      xr.clearRect(0, 0, SW, SH);
      xr.drawImage(this._colorCanvas, 0, 0);
      this._colorData = xr.getImageData(0, 0, SW, SH).data;
      this._colorW = SW;
      this._colorH = SH;
    }

    /* An easy read. Return: is this path available (if not
       the caller falls into the old path). If the pending read is finished, it retrieves the data; if not, it retrieves the data.
       does not touch; If there is no waiting one, it starts a new one. GL status changes
       puts each bond back — it establishes engine passages with its own bonds, but
       A bond returning from here should not disrupt the next drawing. */
    _gpuColors() {
      const gl = this.gl;
      const cv = this.gl2;
      if (!gl || !cv || !cv.width || !cv.height || typeof gl.fenceSync !== 'function') return false;
      if (gl.isContextLost && gl.isContextLost()) return false;
      const rb = this._rb || (this._rb = { tex: null, fbo: null, pbo: null, sync: null, W: 0, H: 0, L: 0, w: 0, h: 0 });
      if (rb.sync) {
        if (gl.getSyncParameter(rb.sync, gl.SYNC_STATUS) !== gl.SIGNALED) return true;
        const out = new Uint8Array(rb.w * rb.h * 4);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, rb.pbo);
        gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, out);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        gl.deleteSync(rb.sync);
        rb.sync = null;
        gl.deleteBuffer(rb.pbo);
        rb.pbo = null;
        this._colorData = boxResample(out, rb.w, rb.h, 64, 16);
        this._colorW = 64;
        this._colorH = 16;
        return true;
      }
      const W = cv.width, H = cv.height;
      if (!rb.tex || rb.W !== W || rb.H !== H) {
        if (rb.tex) gl.deleteTexture(rb.tex);
        // Keep the width at least 64 and the height at least 1
        const L = Math.max(0, Math.floor(Math.log2(Math.max(1, W / 64))));
        rb.L = Math.min(L, Math.floor(Math.log2(H)));
        rb.W = W; rb.H = H;
        rb.w = Math.max(1, W >> rb.L);
        rb.h = Math.max(1, H >> rb.L);
        rb.tex = gl.createTexture();
        const prevTex = gl.getParameter(gl.TEXTURE_BINDING_2D);
        gl.bindTexture(gl.TEXTURE_2D, rb.tex);
        // Context `alpha: false`: frame must be RGB, format of the copy must be RGB
        gl.texStorage2D(gl.TEXTURE_2D, rb.L + 1, gl.RGB8, W, H);
        gl.bindTexture(gl.TEXTURE_2D, prevTex);
        if (!rb.fbo) rb.fbo = gl.createFramebuffer();
      }
      /* NEW BUMPER FOR EVERY READING. Chromium rewriting to the same buffer
         "READ-usage buffer was written, then fenced, but written again before
         It was giving the "being reading back" warning every time it was read (after passing the fence).
         though read — getSyncParameter and clientWaitSync both tried, 20
         19 warnings in reading); The self-test considers the console warning as an error. After reading
         0 warnings with new buffer then deleted. */
      rb.pbo = gl.createBuffer();
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, rb.pbo);
      gl.bufferData(gl.PIXEL_PACK_BUFFER, rb.w * rb.h * 4, gl.STREAM_READ);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      const prevTex = gl.getParameter(gl.TEXTURE_BINDING_2D);
      const prevRead = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
      gl.bindTexture(gl.TEXTURE_2D, rb.tex);
      gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, W, H);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.bindTexture(gl.TEXTURE_2D, prevTex);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, rb.fbo);
      gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, rb.tex, rb.L);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, rb.pbo);
      gl.readPixels(0, 0, rb.w, rb.h, gl.RGBA, gl.UNSIGNED_BYTE, 0);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, prevRead);
      rb.sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      return true;
    }

    _dropReadback() {
      const gl = this.gl;
      const rb = this._rb;
      this._rb = null;
      if (!gl || !rb) return;
      if (rb.sync) gl.deleteSync(rb.sync);
      if (rb.tex) gl.deleteTexture(rb.tex);
      if (rb.fbo) gl.deleteFramebuffer(rb.fbo);
      if (rb.pbo) gl.deleteBuffer(rb.pbo);
    }

    monitorValue() {
      const P = this.preset;
      if (!P || !P.pool.has('monitor')) return null;
      const v = P.get('monitor');
      return typeof v === 'number' && isFinite(v) ? v : null;
    }

    dispose() {
      /* FIRST THING: the following `loseContext` is a `webglcontextlost` event
         gives birth and the listener (#572) should not mistake it for a loss of drive —
         otherwise a discarded sample would try to re-establish itself. */
      this._disposed = true;
      /* Texture requests in flight are invalid; waiting for them (exporter)
         The counter is reset here to avoid getting stuck. */
      this._texToken = (this._texToken || 0) + 1;
      this._texLoads = 0;
      this._texBusy(0);
      this._disposeTargets();
      this._dropReadback();
      const gl = this.gl;
      if (gl) {
        if (this._pending) { this._dropJob(this._pending.job); this._pending = null; }
        this._releasePresetProgs();
        this._dropOld();
        if (this.vbo) gl.deleteBuffer(this.vbo);
        if (this.ibo) gl.deleteBuffer(this.ibo);
        if (this.vao) gl.deleteVertexArray(this.vao);
        if (this.quadVbo) gl.deleteBuffer(this.quadVbo);
        if (this.quadVao) gl.deleteVertexArray(this.quadVao);
        if (this.lineVbo) gl.deleteBuffer(this.lineVbo);
        if (this.lineVao) gl.deleteVertexArray(this.lineVao);
        if (this.aaVao) gl.deleteVertexArray(this.aaVao);
        if (this.aaVbo) gl.deleteBuffer(this.aaVbo);
        // These were not on the list: textured shape buffer and flash limiting program
        if (this.shapeTexVao) gl.deleteVertexArray(this.shapeTexVao);
        if (this.shapeTexVbo) gl.deleteBuffer(this.shapeTexVbo);
        if (this.flashProg) gl.deleteProgram(this.flashProg);
        if (this.warpFixed) gl.deleteProgram(this.warpFixed);
        if (this.compFixed) gl.deleteProgram(this.compFixed);
        if (this.blurProg) gl.deleteProgram(this.blurProg);
        if (this.lineProg) gl.deleteProgram(this.lineProg);
        if (this.aaProg) gl.deleteProgram(this.aaProg);
        if (this.shapeTexProg) gl.deleteProgram(this.shapeTexProg);
        // Sprite'lar (#577)
        if (this.spriteVao) gl.deleteVertexArray(this.spriteVao);
        if (this.spriteVbo) gl.deleteBuffer(this.spriteVbo);
        if (this.spriteProg) gl.deleteProgram(this.spriteProg);
        for (const t of this._spriteTex.values()) if (t.tex) gl.deleteTexture(t.tex);
        this._spriteTex.clear();
        this._dropUserTextures();
        if (this.samplers) for (const k in this.samplers) gl.deleteSampler(this.samplers[k]);
        if (this.noise) for (const k in this.noise) gl.deleteTexture(this.noise[k].tex);
        /* THE CONTEXT ITSELF. Deleting objects one by one does not leave the context:
           the browser only releases it when the canvas is garbage collected and
           It counts as ACTIVE. When Chromium active context count limit is exceeded
           makes you lose the oldest context — not that of a discarded MilkDrop
           the context of a layer or effect chain that still draws.
           Measured: layer installed and discarded 40 times with a live context open;
           At the 16th beat, the warning "Too many active WebGL contexts" appeared and
           The context is lost. The automatic VJ does this every time a scene changes.
           Other GPU modes (gradient, geometry, shaderhost, postfx) context
           He leaves it like that anyway. */
        const lose = gl.getExtension('WEBGL_lose_context');
        if (lose) lose.loseContext();
      }
      this.gl = null;
      this.preset = null;
      /* Discarded example does not draw again: `_initGL` context from same canvas
         If he wanted, he could retrieve the lost context and silently draw black. */
      this._disposed = true;
    }
  }

  /* Preset drawn with no preset selected: first from built-in library
     (Aurora, shared/presets-milkdrop.js). The following minimum preset
     It only comes into play if that module is not loaded — in any case the motor has a
     It needs to draw something, and there may be a page that doesn't load the module. */
  const defaultSource = () => {
    const L = typeof window !== 'undefined' && window.SVMilkdropBuiltins;
    return (Array.isArray(L) && L[0] && L[0].source) || DEFAULT_PRESET;
  };

  /* Minimum spare preset.

     A preset we wrote ourselves: uses most of the language features
     (per_frame, per_pixel, q variables, audio inputs) and the engine is correct
     When it works, it produces a flowing tunnel. */
  const DEFAULT_PRESET = [
    'decay=0.972',
    'fGammaAdj=1.020',
    'wave_r=0.95',
    'wave_g=0.45',
    'wave_b=0.85',
    'wave_a=0.16',
    'per_frame_1=q1 = bass_att;',
    'per_frame_2=q2 = treb_att;',
    'per_frame_3=zoom = 1.018 + 0.012*sin(time*0.61) + q1*0.014;',
    'per_frame_4=rot = 0.040 + 0.014*sin(time*0.31) + q2*0.014;',
    'per_frame_5=warp = 0.55 + q1*0.80;',
    'per_frame_6=cx = 0.5 + 0.04*sin(time*0.23);',
    'per_frame_7=cy = 0.5 + 0.04*cos(time*0.19);',
    'per_frame_8=wave_r = 0.55 + 0.45*sin(time*0.70);',
    'per_frame_9=wave_g = 0.55 + 0.45*sin(time*0.70 + 2.09);',
    'per_frame_10=wave_b = 0.55 + 0.45*sin(time*0.70 + 4.19);',
    'per_pixel_1=zoom = zoom + 0.030*sin(rad*7.0 - time*1.7);',
    'per_pixel_2=rot = rot + 0.045*sin(ang*3.0 + time*0.5)*rad;',
    'per_pixel_3=dx = 0.0016*cos(ang*5.0 + time*0.9);',
    'per_pixel_4=dy = 0.0016*sin(ang*4.0 - time*0.7);',
  ].join('\n');

  window.SVModes = window.SVModes || {};
  window.SVModes.milkdrop = MilkdropMode;
  window.SVMilkdropDefault = DEFAULT_PRESET;
})();
