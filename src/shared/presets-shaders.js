/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
/* Phase modifications: Copyright (c) 2026 DMTRXEFMV. Original notices above are retained. */
'use strict';
/* Built-in shader library.

   presets.js came with six samples; six examples of a shader editor
   It is not enough for someone who wants to learn about the editor to come. Thirty four shaders here
   both ready-to-use scenes and examples to read: each with a different
   demonstrates the technique (ray walking, distance fields, fbm noise, polar
   transformation, feedback-like layering, kaleidoscopic folding).

   The common contract is the same as in presets.js:
     void mainImage(out vec4 fragColor, in vec2 fragCoord)
   Additions: sv_resolution, sv_time, sv_level, sv_bass, sv_mid, sv_treble,
   sv_beat, sv_spec(x), sv_waveAt(x), sv_col(x) (user's palette).

   The two GLSL traps are particularly important here because once in forty shaders
   The error made is searched forty times:
     - Use built-in names such as `mix`, `length`, `distance` as uniform name
       Using it breaks compilation (shading).
     - `active`, `sample`, `filter` are reserved words in GLSL ES 3.00.
   That's why control names are always written with the `u` prefix. */
(function () {
  const P = typeof window !== 'undefined' ? window.SVPresets : null;
  if (!P || !P.registerBuiltin) return;

  const s = (name, label, min, max, step, def) =>
    ({ name, label, type: 'slider', min, max, step, default: def });

  // Frequently used GLSL helpers; appended to the beginning of each shader
  const LIB = `
float sv_hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123); }
float sv_noise(vec2 p){
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(sv_hash(i), sv_hash(i + vec2(1.0, 0.0)), u.x),
             mix(sv_hash(i + vec2(0.0, 1.0)), sv_hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float sv_fbm(vec2 p){
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 5; i++) { v += a * sv_noise(p); p *= 2.02; a *= 0.5; }
  return v;
}
mat2 sv_rot(float a){ float c = cos(a), s2 = sin(a); return mat2(c, -s2, s2, c); }
vec2 sv_uv(vec2 fragCoord){
  return (fragCoord - 0.5 * sv_resolution) / min(sv_resolution.x, sv_resolution.y);
}
`;

  const SH = (id, name, kind, description, controls, body) => ({
    id, name, kind, description, controls,
    shader: LIB + body,
  });

  const LIST = [
    SH('phase_flowing_light', 'Flowing Light', 'background',
      'Smooth flowing colours with luminous boundaries. Colours follow the scene theme or artwork. Music gently shapes motion and glow.',
      [s('uSpeed','Speed',0,5,0.02,0.35),s('uScale','Scale',0.4,3,0.05,1.1),
        s('uSoft','Softness',0.2,2,0.05,1),s('uGlow','Glow',0,2,0.05,0.75),s('uReaction','Music response',0,2,0.05,0.55)],
      `void mainImage(out vec4 fragColor, in vec2 fragCoord){
  vec2 uv=sv_uv(fragCoord);
  float t=sv_time*uSpeed*0.18;
  vec2 p=uv*(0.8+uScale*0.65);
  // Broad advection bends the boundaries of two slowly merging liquid regions.
  vec2 q=p+0.16*vec2(sin(p.y*2.3+t*0.6),cos(p.x*2.0-t*0.45));
  q+=0.06*vec2(sin(q.y*4.0-t*0.35),cos(q.x*3.7+t*0.3));
  vec2 c1=vec2(-0.28+0.10*sin(t*0.31),0.10+0.10*cos(t*0.27));
  vec2 c2=vec2(0.40+0.13*cos(t*0.24),-0.17+0.12*sin(t*0.29));
  float d1=length((q-c1)*vec2(0.92,1.13))-0.43;
  float d2=length((q-c2)*vec2(1.10,0.88))-0.31;
  float h=clamp(0.5+0.5*(d2-d1)/0.20,0.0,1.0);
  float distance=mix(d2,d1,h)-0.20*h*(1.0-h);
  distance+=sv_bass*uReaction*0.012*sin(q.x*3.0+t);
  float pool=1.0-smoothstep(-0.35,0.35,distance);
  vec3 pigment=mix(sv_col(0.48),sv_col(0.82),0.30+0.55*pool);
  float softness=max(0.2,uSoft);
  float halo=exp(-distance*distance/(0.0038*softness));
  float vein=exp(-distance*distance/(0.00022*softness));
  vec3 col=pigment*(0.72+0.28*pool);
  col+=mix(pigment,vec3(1.0),0.42)*(halo*0.10+vein*0.16)*uGlow;
  float edge=pow(clamp(1.0-length(uv*vec2(0.56,0.40))*0.35,0.0,1.0),1.4);
  float shade=0.20+0.80*smoothstep(-0.70,0.30,uv.x+0.12*sin(t*0.21));
  col*=edge*shade*(1.04+sv_level*uReaction*0.10);
  fragColor=vec4(col,1.0);
}`),

    SH('phase_uninhabited_space', 'NMS Uninhabited Space', 'background',
      'Fly through layered stars, colourful nebulae and the soft flares of distant suns. An Easter egg for lovers of boundless space.',
      [s('uSpeed','Flight speed',0,5,0.02,0.45),s('uDensity','Star density',0.4,2,0.05,1),
        s('uDepth','Depth',0.5,2,0.05,1.2),s('uGlow','Glow',0.2,2,0.05,1),s('uReaction','Music response',0,2,0.05,0.5)],
      `void mainImage(out vec4 fragColor, in vec2 fragCoord){
  vec2 uv=sv_uv(fragCoord);
  float t=sv_time*uSpeed*0.035;
  vec2 drift=vec2(sin(t*0.12),cos(t*0.1))*0.07;
  vec2 p=uv+drift;
  float cloud=sv_fbm(p*2.4+vec2(t*0.08,-t*0.06));
  float veil=sv_fbm(p*4.0+vec2(cloud*1.5,2.7));
  vec3 col=sv_col(0.04)*0.05;
  col+=sv_col(clamp(cloud*0.85,0.0,1.0))*pow(cloud,2.3)*0.7;
  col+=sv_col(0.75)*pow(veil,3.0)*0.24;
  // Six depth planes, four neighbouring cells: bounded work at every quality.
  for(int k=0;k<6;k++){
    float plane=float(k);
    float travel=fract(plane/6.0-t);
    float z=0.22+travel*3.5*uDepth;
    vec2 q=p*z*9.0*uDensity+vec2(plane*31.2,plane*17.7);
    vec2 cell=floor(q),f=fract(q);
    for(int ix=0;ix<2;ix++)for(int iy=0;iy<2;iy++){
      vec2 offset=vec2(float(ix),float(iy))-step(vec2(0.5),vec2(1.0)-f);
      vec2 id=cell+offset;
      float h=sv_hash(id+plane*13.7);
      vec2 point=vec2(sv_hash(id+4.1),sv_hash(id+9.8))*0.8+0.1;
      vec2 d=f-offset-point;
      float radius=mix(0.012,0.11,pow(h,18.0));
      float dist=length(d);
      float star=exp(-dist*dist/(radius*radius));
      float glow=exp(-dist*(9.0+6.0*travel))*0.24*pow(h,7.0);
      float flare=exp(-abs(d.y)*150.0-abs(d.x)*9.0)*0.4*step(0.988,h);
      float fade=smoothstep(0.0,0.12,travel)*(1.0-smoothstep(0.8,1.0,travel));
      float twinkle=0.83+0.17*sin(sv_time*(0.3+h)+h*60.0);
      vec3 tint=mix(sv_col(h),vec3(1.0),0.45+0.45*h);
      col+=tint*(star+glow+flare)*fade*twinkle*uGlow*(0.75+sv_bass*uReaction*0.4);
    }
  }
  fragColor=vec4(col,1.0);
}`),
    // ===================== BACKGROUND: NOISE AND STREAM =====================
    SH('sh_clouds', 'Cloud Layers', 'background',
      'Layered FBM noise; bass swells lower layers.',
      [s('uScale', 'Scale', 0.5, 8, 0.1, 2.4), s('uSpeed', 'Speed', 0, 2, 0.02, 0.35),
        s('uSharp', 'Sharpness', 0.2, 4, 0.05, 1.4)],
      `void mainImage(out vec4 fragColor, in vec2 fragCoord){
  vec2 uv = sv_uv(fragCoord) * uScale;
  float t = sv_time * uSpeed;
  vec2 q = vec2(sv_fbm(uv + t * 0.2), sv_fbm(uv + vec2(3.1, 1.7) - t * 0.15));
  vec2 r = vec2(sv_fbm(uv + 3.0 * q + vec2(1.7, 9.2) + t * 0.1),
                sv_fbm(uv + 3.0 * q + vec2(8.3, 2.8) - t * 0.12));
  float f = sv_fbm(uv + 3.5 * r * (0.6 + sv_bass * 0.8));
  f = pow(clamp(f, 0.0, 1.0), uSharp);
  vec3 col = sv_col(fract(f * 0.9 + 0.05));
  col *= 0.45 + 0.9 * f + sv_level * 0.5;
  fragColor = vec4(col, 1.0);
}`),

    SH('sh_curlflow', 'Curl Flow', 'background',
      'Lines drifting through curl noise.',
      [s('uScale', 'Scale', 1, 10, 0.1, 3.5), s('uSpeed', 'Speed', 0, 2, 0.02, 0.5),
        s('uLines', 'Line Frequency', 4, 80, 1, 26)],
      `void mainImage(out vec4 fragColor, in vec2 fragCoord){
  vec2 uv = sv_uv(fragCoord) * uScale;
  float t = sv_time * uSpeed;
  // Curl: taking the perpendicular of the gradient of the noise field gives a fluid field
  float e = 0.05;
  float n1 = sv_fbm(uv + vec2(0.0, e) + t * 0.1);
  float n2 = sv_fbm(uv - vec2(0.0, e) + t * 0.1);
  float n3 = sv_fbm(uv + vec2(e, 0.0) + t * 0.1);
  float n4 = sv_fbm(uv - vec2(e, 0.0) + t * 0.1);
  vec2 curl = vec2(n1 - n2, n4 - n3) / (2.0 * e);
  float band = sin((uv.x + curl.x * (1.0 + sv_bass * 2.0)) * uLines +
                   (uv.y + curl.y * 2.0) * uLines * 0.6 - t * 3.0);
  float f = smoothstep(0.2, 0.9, abs(band));
  vec3 col = sv_col(fract(0.15 + length(curl) * 0.25 + sv_treble * 0.2));
  fragColor = vec4(col * (0.15 + f * (0.7 + sv_level)), 1.0);
}`),

    SH('sh_lava', 'Lava Lamp', 'background',
      'Slowly rising metaball blobs.',
      [s('uBlobs', 'Drop', 3, 12, 1, 7), s('uSpeed', 'Speed', 0, 1.5, 0.02, 0.3),
        s('uSoft', 'Softness', 0.05, 0.6, 0.01, 0.22)],
      `void mainImage(out vec4 fragColor, in vec2 fragCoord){
  vec2 uv = sv_uv(fragCoord);
  float t = sv_time * uSpeed;
  float field = 0.0;
  for (int i = 0; i < 12; i++) {
    if (float(i) >= uBlobs) break;
    float fi = float(i);
    vec2 c = vec2(sin(fi * 2.3 + t * 0.7) * 0.45, fract(fi * 0.37 + t * 0.25) * 2.0 - 1.0);
    float r = (0.10 + 0.05 * sin(fi * 1.7)) * (1.0 + sv_bass * 0.7);
    field += r * r / max(1e-4, dot(uv - c, uv - c));
  }
  float f = smoothstep(1.0 - uSoft, 1.0 + uSoft, field);
  vec3 col = mix(sv_col(0.05), sv_col(fract(0.6 + f * 0.35)), f);
  fragColor = vec4(col * (0.4 + f * 0.9 + sv_level * 0.3), 1.0);
}`),

    SH('sh_inkbleed', 'Ink Diffusion', 'background',
      'Ink dropping into water; new drop on beat.',
      [s('uScale', 'Scale', 1, 8, 0.1, 3), s('uSpeed', 'Speed', 0, 2, 0.02, 0.4),
        s('uContrast', 'Contrast', 0.5, 5, 0.05, 2)],
      `void mainImage(out vec4 fragColor, in vec2 fragCoord){
  vec2 uv = sv_uv(fragCoord) * uScale;
  float t = sv_time * uSpeed;
  float d = 0.0;
  for (int i = 0; i < 4; i++) {
    float fi = float(i);
    vec2 c = vec2(sin(fi * 4.1 + t * 0.3), cos(fi * 3.3 - t * 0.27)) * 0.8;
    float age = fract(t * 0.15 + fi * 0.25);
    float r = age * (1.4 + sv_bass);
    float edge = abs(length(uv - c) - r);
    d += smoothstep(0.35, 0.0, edge) * (1.0 - age);
  }
  d += sv_fbm(uv * 1.6 + t * 0.1) * 0.6;
  float f = pow(clamp(d, 0.0, 1.0), uContrast);
  vec3 col = sv_col(fract(0.1 + f * 0.7));
  fragColor = vec4(col * (0.2 + f * 1.1), 1.0);
}`),

    SH('sh_smokerings', 'Smoke Rings', 'background',
      'Rings flowing toward the camera.',
      [s('uRings', 'Ring', 3, 20, 1, 9), s('uSpeed', 'Speed', 0, 2, 0.02, 0.5),
        s('uThick', 'Thickness', 0.02, 0.4, 0.01, 0.12)],
      `void mainImage(out vec4 fragColor, in vec2 fragCoord){
  vec2 uv = sv_uv(fragCoord);
  float t = sv_time * uSpeed;
  float r = length(uv) * (1.0 + sv_fbm(uv * 3.0 + t * 0.2) * 0.35);
  float acc = 0.0;
  for (int i = 0; i < 20; i++) {
    if (float(i) >= uRings) break;
    float z = fract(float(i) / uRings + t * 0.25);
    float rad = z * 1.4;
    acc += smoothstep(uThick, 0.0, abs(r - rad)) * (1.0 - z) * (0.5 + sv_spec(z) * 1.5);
  }
  vec3 col = sv_col(fract(r * 0.6 + t * 0.05));
  fragColor = vec4(col * (0.1 + acc * 0.9), 1.0);
}`),

    // ====================== BACKGROUND: GEOMETRY =======================
    SH('sh_hexflow', 'Hex Flow', 'background',
      'Hexagonal grid; each cell bound to a frequency band.',
      [s('uScale', 'Cell Size', 2, 30, 0.5, 10), s('uSpeed', 'Speed', 0, 2, 0.02, 0.4),
        s('uGap', 'Gap', 0.02, 0.4, 0.01, 0.12)],
      `vec2 hexCoord(vec2 p){
  vec2 q = vec2(p.x * 1.1547, p.y + p.x * 0.5774);
  vec2 i = floor(q), f = fract(q);
  float s2 = step(f.y, f.x);
  return i + vec2(s2, 1.0 - s2) * step(1.0, f.x + f.y);
}
void mainImage(out vec4 fragColor, in vec2 fragCoord){
  vec2 uv = sv_uv(fragCoord) * uScale;
  float t = sv_time * uSpeed;
  vec2 cell = hexCoord(uv + vec2(t * 0.3, 0.0));
  float id = fract(sin(dot(cell, vec2(41.3, 17.7))) * 4321.7);
  vec2 centre = cell - vec2(0.5);
  float d = length(fract(uv + vec2(t * 0.3, 0.0)) - 0.5);
  float e = sv_spec(id);
  float f = smoothstep(0.5, 0.5 - uGap, d) * (0.15 + e * 1.6);
  vec3 col = sv_col(fract(id * 0.7 + t * 0.03));
  fragColor = vec4(col * f, 1.0);
}`),

    SH('sh_gridwarp', 'Warped Grid', 'background',
      'Perspective grid; bass warps the surface.',
      [s('uLines', 'Line', 5, 60, 1, 20), s('uSpeed', 'Speed', 0, 3, 0.02, 0.8),
        s('uWarp', 'Warp', 0, 2, 0.02, 0.6)],
      `void mainImage(out vec4 fragColor, in vec2 fragCoord){
  vec2 uv = sv_uv(fragCoord);
  float t = sv_time * uSpeed;
  // Coordinate narrowing towards the horizon: sense of perspective
  float horizon = 0.08;
  float y = uv.y + horizon;
  if (abs(y) < 0.001) y = 0.001;
  vec2 g = vec2(uv.x / abs(y), 1.0 / abs(y) + t);
  g.x += sin(g.y * 0.6 + t) * uWarp * (0.3 + sv_bass);
  vec2 grid = abs(fract(g * uLines * 0.1) - 0.5);
  float line = 1.0 - smoothstep(0.0, 0.06, min(grid.x, grid.y));
  float fade = smoothstep(1.2, 0.0, abs(y) * 4.0);
  vec3 col = sv_col(fract(0.6 + abs(y) * 0.5));
  fragColor = vec4(col * line * fade * (0.6 + sv_level), 1.0);
}`),

    SH('sh_truchet', 'Truchet Weave', 'background',
      'Quarter arcs reversing direction on beat.',
      [s('uScale', 'Tile', 2, 24, 0.5, 8), s('uWidth', 'Line', 0.02, 0.3, 0.005, 0.09),
        s('uSpeed', 'Change', 0, 2, 0.02, 0.25)],
      `void mainImage(out vec4 fragColor, in vec2 fragCoord){
  vec2 uv = sv_uv(fragCoord) * uScale;
  vec2 i = floor(uv), f = fract(uv);
  float t = floor(sv_time * uSpeed + sv_beat * 2.0);
  float flip = step(0.5, fract(sin(dot(i, vec2(31.7, 57.3)) + t) * 4321.7));
  if (flip > 0.5) f.x = 1.0 - f.x;
  float d = min(abs(length(f) - 0.5), abs(length(f - 1.0) - 0.5));
  float line = smoothstep(uWidth, uWidth * 0.35, d);
  vec3 col = sv_col(fract(dot(i, vec2(0.07, 0.11)) + sv_time * 0.02));
  fragColor = vec4(col * line * (0.5 + sv_level * 0.9), 1.0);
}`),

    SH('sh_moire', 'Moiré Interference', 'background',
      'Grids overlapping at slightly different angles.',
      [s('uLines', 'Frequency', 20, 300, 1, 90), s('uAngle', 'Angle Offset', 0, 0.2, 0.001, 0.03),
        s('uSpeed', 'Rotation', 0, 1, 0.01, 0.08)],
      `void mainImage(out vec4 fragColor, in vec2 fragCoord){
  vec2 uv = sv_uv(fragCoord);
  float t = sv_time * uSpeed;
  vec3 acc = vec3(0.0);
  for (int i = 0; i < 3; i++) {
    float fi = float(i);
    vec2 p = sv_rot(t + fi * uAngle * 6.2831 + sv_bass * 0.3) * uv;
    float g = abs(fract(p.x * uLines) - 0.5);
    acc += sv_col(fi / 3.0) * smoothstep(0.5, 0.32, g);
  }
  fragColor = vec4(acc * (0.35 + sv_level * 0.8), 1.0);
}`),

    SH('sh_crystal', 'Crystal Cave', 'background',
      'Voronoi cells with crystalline edges.',
      [s('uScale', 'Scale', 1, 16, 0.5, 6), s('uSpeed', 'Speed', 0, 2, 0.02, 0.35),
        s('uEdge', 'Edge', 0.01, 0.3, 0.005, 0.05)],
      `void mainImage(out vec4 fragColor, in vec2 fragCoord){
  vec2 uv = sv_uv(fragCoord) * uScale;
  float t = sv_time * uSpeed;
  vec2 i = floor(uv), f = fract(uv);
  float d1 = 8.0, d2 = 8.0;
  float id = 0.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 g = vec2(float(x), float(y));
      float h = sv_hash(i + g);
      vec2 p = g + 0.5 + 0.45 * vec2(sin(t + h * 6.28), cos(t * 1.3 + h * 6.28));
      float d = length(p - f);
      if (d < d1) { d2 = d1; d1 = d; id = h; }
      else if (d < d2) { d2 = d; }
    }
  }
  float edge = smoothstep(0.0, uEdge, d2 - d1);
  float e = sv_spec(id);
  vec3 col = sv_col(fract(id + t * 0.05));
  fragColor = vec4(col * (0.1 + e * 1.4) * (0.25 + edge * 0.9), 1.0);
}`),

    // ====================== ARKAPLAN: FRAKTAL ======================
    SH('sh_mandel', 'Mandelbrot Zoom', 'background',
      'Infinitely zooming escape-time fractal.',
      [s('uZoom', 'Zoom Speed', 0, 0.6, 0.005, 0.12), s('uIter', 'Iterations', 32, 300, 1, 140),
        s('uCx', 'Center X', -1, 1, 0.001, -0.743), s('uCy', 'Center Y', -1, 1, 0.001, 0.1315)],
      `void mainImage(out vec4 fragColor, in vec2 fragCoord){
  vec2 uv = sv_uv(fragCoord);
  float zoom = exp(-sv_time * uZoom) * (1.0 + sv_bass * 0.15);
  vec2 c = vec2(uCx, uCy) + uv * zoom * 2.5;
  vec2 z = vec2(0.0);
  float n = 0.0;
  for (int i = 0; i < 300; i++) {
    if (float(i) >= uIter) break;
    z = vec2(z.x * z.x - z.y * z.y, 2.0 * z.x * z.y) + c;
    if (dot(z, z) > 256.0) break;
    n += 1.0;
  }
  // Uniform number of iterations: gives continuous transition instead of tape
  float sm = n - log2(max(1.0, log2(max(1.0, length(z)))));
  float f = fract(sm * 0.03 + sv_time * 0.02 + sv_treble * 0.1);
  vec3 col = n >= uIter - 0.5 ? vec3(0.0) : sv_col(f);
  fragColor = vec4(col * (0.7 + sv_level * 0.7), 1.0);
}`),

    SH('sh_julia', 'Julia Set', 'background',
      'Julia set morphing with high frequencies.',
      [s('uIter', 'Iterations', 24, 240, 1, 110), s('uScale', 'Scale', 0.5, 3, 0.02, 1.4),
        s('uMorph', 'Audio Influence', 0, 1, 0.01, 0.35)],
      `void mainImage(out vec4 fragColor, in vec2 fragCoord){
  vec2 z = sv_uv(fragCoord) * uScale * 2.0;
  float t = sv_time * 0.15;
  vec2 c = vec2(0.7885 * cos(t), 0.7885 * sin(t));
  c += vec2(sv_bass, sv_treble) * uMorph * 0.25;
  float n = 0.0;
  for (int i = 0; i < 240; i++) {
    if (float(i) >= uIter) break;
    z = vec2(z.x * z.x - z.y * z.y, 2.0 * z.x * z.y) + c;
    if (dot(z, z) > 64.0) break;
    n += 1.0;
  }
  float sm = n - log2(max(1.0, log2(max(1.0, length(z)))));
  vec3 col = n >= uIter - 0.5 ? sv_col(0.02) : sv_col(fract(sm * 0.04 + 0.2));
  fragColor = vec4(col * (0.6 + sv_level * 0.8), 1.0);
}`),

    SH('sh_burningship', 'Burning Ship', 'background',
      'Absolute-value relative of the Mandelbrot family.',
      [s('uIter', 'Iterations', 32, 240, 1, 120), s('uZoom', 'Zoom', 0, 0.5, 0.005, 0.08)],
      `void mainImage(out vec4 fragColor, in vec2 fragCoord){
  vec2 uv = sv_uv(fragCoord);
  float zoom = exp(-sv_time * uZoom) * (1.0 + sv_bass * 0.12);
  vec2 c = vec2(-1.75, -0.03) + uv * zoom * 2.0;
  vec2 z = vec2(0.0);
  float n = 0.0;
  for (int i = 0; i < 240; i++) {
    if (float(i) >= uIter) break;
    z = vec2(abs(z.x), abs(z.y));
    z = vec2(z.x * z.x - z.y * z.y, 2.0 * z.x * z.y) + c;
    if (dot(z, z) > 64.0) break;
    n += 1.0;
  }
  float f = fract(n * 0.035 + sv_time * 0.02);
  fragColor = vec4((n >= uIter - 0.5 ? vec3(0.0) : sv_col(f)) * (0.7 + sv_level * 0.6), 1.0);
}`),

    SH('sh_apollonian', 'Apollonian Circles', 'background',
      'Recursively packed circles.',
      [s('uIter', 'Layer', 3, 14, 1, 8), s('uScale', 'Scale', 0.5, 3, 0.02, 1.2),
        s('uSpeed', 'Speed', 0, 1, 0.01, 0.15)],
      `void mainImage(out vec4 fragColor, in vec2 fragCoord){
  vec2 p = sv_uv(fragCoord) * uScale;
  float t = sv_time * uSpeed;
  float scale = 1.0;
  float d = 1e9;
  for (int i = 0; i < 14; i++) {
    if (float(i) >= uIter) break;
    p = -1.0 + 2.0 * fract(0.5 * p + 0.5);
    float r2 = dot(p, p) + 0.0001;
    float k = (1.0 + 0.25 * sin(t) + sv_bass * 0.2) / r2;
    p *= k;
    scale *= k;
    d = min(d, abs(length(p) - 0.6) / scale);
  }
  float f = smoothstep(0.02, 0.0, d);
  vec3 col = sv_col(fract(log(scale) * 0.15 + t));
  fragColor = vec4(col * (0.15 + f * 1.2 + sv_level * 0.3), 1.0);
}`),

    SH('sh_kifs', 'Kaleidoscopic IFS', 'background',
      'Folding space; each fold increases symmetry.',
      [s('uFolds', 'Folds', 2, 12, 1, 7), s('uScale', 'Scale', 1.1, 2.5, 0.01, 1.6),
        s('uSpin', 'Rotation', 0, 1, 0.01, 0.12)],
      `void mainImage(out vec4 fragColor, in vec2 fragCoord){
  vec2 p = sv_uv(fragCoord) * 1.6;
  float t = sv_time * uSpin;
  float d = 1e9;
  float sc = 1.0;
  for (int i = 0; i < 12; i++) {
    if (float(i) >= uFolds) break;
    p = abs(p);
    p -= 0.35 + 0.1 * sin(t + float(i)) + sv_bass * 0.06;
    p = sv_rot(t * 0.5 + float(i) * 0.3) * p;
    p *= uScale;
    sc *= uScale;
    d = min(d, (length(p) - 0.5) / sc);
  }
  float f = smoothstep(0.015, 0.0, abs(d));
  vec3 col = sv_col(fract(d * 4.0 + t));
  fragColor = vec4(col * (0.1 + f * 1.3), 1.0);
}`),

    SH('sh_menger', 'Menger Sponge', 'background',
      '3D fractal rendered with ray marching.',
      [s('uIter', 'Layer', 1, 6, 1, 4), s('uSpeed', 'Speed', 0, 1, 0.01, 0.15),
        s('uZoom', 'Proximity', 1, 6, 0.05, 2.6)],
      `float mengerDE(vec3 p, float iter){
  float d = max(abs(p.x), max(abs(p.y), abs(p.z))) - 1.0;
  float s2 = 1.0;
  for (int i = 0; i < 6; i++) {
    if (float(i) >= iter) break;
    vec3 a = mod(p * s2, 2.0) - 1.0;
    s2 *= 3.0;
    vec3 r = abs(1.0 - 3.0 * abs(a));
    float da = max(r.x, r.y);
    float db = max(r.y, r.z);
    float dc = max(r.z, r.x);
    d = max(d, (min(da, min(db, dc)) - 1.0) / s2);
  }
  return d;
}
void mainImage(out vec4 fragColor, in vec2 fragCoord){
  vec2 uv = sv_uv(fragCoord);
  float t = sv_time * uSpeed;
  vec3 ro = vec3(0.0, 0.0, -uZoom - sv_bass * 0.4);
  vec3 rd = normalize(vec3(uv, 1.2));
  ro.xz = sv_rot(t) * ro.xz; rd.xz = sv_rot(t) * rd.xz;
  ro.xy = sv_rot(t * 0.6) * ro.xy; rd.xy = sv_rot(t * 0.6) * rd.xy;
  float d = 0.0;
  float hit = 0.0;
  for (int i = 0; i < 64; i++) {
    vec3 p = ro + rd * d;
    float ds = mengerDE(p, uIter);
    if (ds < 0.001) { hit = 1.0 - float(i) / 64.0; break; }
    d += ds * 0.9;
    if (d > 12.0) break;
  }
  vec3 col = sv_col(fract(hit * 1.5 + t * 0.2)) * hit;
  fragColor = vec4(col * (0.7 + sv_level * 0.8), 1.0);
}`),

    SH('sh_mandelbulb', 'Mandelbulb', 'background',
      '3D fractal; power responds to audio.',
      [s('uPower', 'Power', 3, 12, 0.1, 8), s('uSpeed', 'Rotation', 0, 1, 0.01, 0.15),
        s('uAudio', 'Audio Influence', 0, 3, 0.05, 1)],
      `float bulbDE(vec3 p, float power){
  vec3 z = p;
  float dr = 1.0, r = 0.0;
  for (int i = 0; i < 8; i++) {
    r = length(z);
    if (r > 2.0) break;
    float theta = acos(clamp(z.z / max(1e-6, r), -1.0, 1.0));
    float phi = atan(z.y, z.x);
    dr = pow(r, power - 1.0) * power * dr + 1.0;
    float zr = pow(r, power);
    theta *= power; phi *= power;
    z = zr * vec3(sin(theta) * cos(phi), sin(phi) * sin(theta), cos(theta)) + p;
  }
  return 0.5 * log(max(1e-6, r)) * r / max(1e-6, dr);
}
void mainImage(out vec4 fragColor, in vec2 fragCoord){
  vec2 uv = sv_uv(fragCoord);
  float t = sv_time * uSpeed;
  float power = uPower + sv_bass * uAudio;
  vec3 ro = vec3(0.0, 0.0, -2.4);
  vec3 rd = normalize(vec3(uv, 1.4));
  ro.xz = sv_rot(t) * ro.xz; rd.xz = sv_rot(t) * rd.xz;
  float d = 0.0, glow = 0.0;
  for (int i = 0; i < 64; i++) {
    vec3 p = ro + rd * d;
    float ds = bulbDE(p, power);
    glow += 0.012 / (0.02 + ds);
    if (ds < 0.0015) break;
    d += ds;
    if (d > 6.0) break;
  }
  vec3 col = sv_col(fract(glow * 0.08 + t * 0.3)) * clamp(glow * 0.09, 0.0, 1.4);
  fragColor = vec4(col * (0.8 + sv_level * 0.5), 1.0);
}`),

    SH('sh_tunnel3d', 'Light Tunnel', 'background',
      'Polar tunnel; wall texture driven by spectrum.',
      [s('uSpeed', 'Speed', 0, 4, 0.02, 1.2), s('uTwist', 'Twist', 0, 3, 0.02, 0.6),
        s('uRings', 'Ring', 2, 40, 1, 12)],
      `void mainImage(out vec4 fragColor, in vec2 fragCoord){
  vec2 uv = sv_uv(fragCoord);
  float r = length(uv);
  float a = atan(uv.y, uv.x);
  float t = sv_time * uSpeed;
  float z = 1.0 / max(0.02, r) + t;
  a += z * uTwist * 0.1 + sv_bass * 0.4;
  float bands = sin(z * uRings) * 0.5 + 0.5;
  float spokes = sin(a * 8.0) * 0.5 + 0.5;
  float e = sv_spec(fract(z * 0.1));
  float f = bands * (0.4 + spokes * 0.6) * (0.3 + e * 1.6);
  vec3 col = sv_col(fract(z * 0.06 + a * 0.08));
  fragColor = vec4(col * f * smoothstep(0.0, 0.25, r), 1.0);
}`),

    SH('sh_starwarp', 'Star Warp', 'background',
      'Starfield jumping to lightspeed.',
      [s('uSpeed', 'Speed', 0, 4, 0.02, 1), s('uDensity', 'Density', 20, 300, 5, 120),
        s('uStretch', 'Stretch', 0, 3, 0.02, 1)],
      `void mainImage(out vec4 fragColor, in vec2 fragCoord){
  vec2 uv = sv_uv(fragCoord);
  float t = sv_time * uSpeed;
  float a = atan(uv.y, uv.x);
  float r = length(uv);
  float acc = 0.0;
  for (int i = 0; i < 3; i++) {
    float fi = float(i);
    float lane = floor(a / 6.2831 * uDensity + fi * 0.33);
    float h = sv_hash(vec2(lane, fi));
    float z = fract(h + t * (0.3 + h * 0.7));
    float rr = z * 1.6;
    float w = 0.004 + uStretch * 0.02 * z * (1.0 + sv_bass);
    acc += smoothstep(w, 0.0, abs(r - rr)) * (1.0 - z);
  }
  vec3 col = sv_col(fract(r * 0.7 + t * 0.05));
  fragColor = vec4(col * acc * (0.7 + sv_level * 1.2), 1.0);
}`),

    SH('sh_aurora', 'Aurora Curtain', 'background',
      'Light flowing in vertical curtains.',
      [s('uScale', 'Scale', 0.5, 6, 0.1, 2), s('uSpeed', 'Speed', 0, 1.5, 0.02, 0.3),
        s('uHeight', 'Height', 0.2, 2, 0.02, 0.9)],
      `void mainImage(out vec4 fragColor, in vec2 fragCoord){
  vec2 uv = sv_uv(fragCoord);
  float t = sv_time * uSpeed;
  float acc = 0.0;
  for (int i = 0; i < 4; i++) {
    float fi = float(i);
    float x = uv.x * uScale + fi * 1.3;
    float wave = sv_fbm(vec2(x, t * 0.5 + fi)) * 0.6 - 0.3;
    float y = uv.y - wave;
    float band = exp(-abs(y) * (4.0 / uHeight)) * (0.4 + sv_spec(fi / 4.0) * 1.6);
    acc += band * 0.4;
  }
  vec3 col = sv_col(fract(uv.y * 0.5 + 0.5 + t * 0.05));
  fragColor = vec4(col * acc * (0.6 + sv_level * 0.8), 1.0);
}`),

    /* The name used to be "Liquid Metal"; There is another builtin (sh_metal) with the same name,
       It was not clear which was which on the list. The identity remains the same. */
    SH('sh_liquidmetal', 'Metal Bands', 'background',
      'Metallic surface with contour bands.',
      [s('uBands', 'Band', 2, 20, 1, 7), s('uScale', 'Scale', 1, 10, 0.1, 3),
        s('uSpeed', 'Speed', 0, 2, 0.02, 0.5)],
      `void mainImage(out vec4 fragColor, in vec2 fragCoord){
  vec2 uv = sv_uv(fragCoord) * uScale;
  float t = sv_time * uSpeed;
  float v = sv_fbm(uv + vec2(sin(t * 0.4), cos(t * 0.33)) * 1.5);
  v += 0.4 * sin(length(uv) * 3.0 - t * 2.0) * (0.5 + sv_bass);
  float band = abs(sin(v * 3.1416 * uBands));
  float k = pow(band, 3.0);
  vec3 col = sv_col(fract(v * 0.6));
  fragColor = vec4(col * (0.15 + k * 1.1) * (0.7 + sv_level * 0.6), 1.0);
}`),

    SH('sh_neonrain', 'Neon Rain', 'background',
      'Falling streaks of light.',
      [s('uCols', 'Column', 10, 200, 2, 60), s('uSpeed', 'Speed', 0, 4, 0.02, 1.2),
        s('uTail', 'Tail', 0.05, 1, 0.01, 0.35)],
      `void mainImage(out vec4 fragColor, in vec2 fragCoord){
  vec2 uv = fragCoord / sv_resolution;
  float t = sv_time * uSpeed;
  float col = floor(uv.x * uCols);
  float h = sv_hash(vec2(col, 3.7));
  float speed = 0.4 + h * 1.2;
  float y = fract(uv.y + t * speed + h);
  float e = sv_spec(h);
  float f = pow(1.0 - y, 1.0 / max(0.02, uTail)) * (0.3 + e * 2.0);
  vec3 c = sv_col(fract(h + sv_time * 0.03));
  fragColor = vec4(c * f, 1.0);
}`),

    SH('sh_reactiondiff', 'Reaction Pattern', 'background',
      'Gray-Scott style organic pattern.',
      [s('uScale', 'Scale', 2, 20, 0.5, 8), s('uSpeed', 'Speed', 0, 1.5, 0.02, 0.25),
        s('uSharp', 'Sharpness', 1, 20, 0.5, 8)],
      `void mainImage(out vec4 fragColor, in vec2 fragCoord){
  vec2 uv = sv_uv(fragCoord) * uScale;
  float t = sv_time * uSpeed;
  // A real solver would be multipass; producing the same visual family here
  // layered noise is used and that's what the name says
  float a = sv_fbm(uv + t);
  float b = sv_fbm(uv * 1.7 - t * 0.7 + a * 2.0);
  float v = sin((a - b) * 6.2831 * (1.0 + sv_bass * 0.5));
  float f = smoothstep(-0.1, 0.1, v);
  f = pow(f, uSharp * 0.15);
  vec3 col = mix(sv_col(0.08), sv_col(fract(0.55 + b * 0.3)), f);
  fragColor = vec4(col * (0.5 + sv_level * 0.7), 1.0);
}`),

    SH('sh_causticsgl', 'Water Caustics', 'background',
      'Rays of light refracting through water surface.',
      [s('uScale', 'Scale', 2, 20, 0.5, 8), s('uSpeed', 'Speed', 0, 3, 0.02, 0.8),
        s('uSharp', 'Sharpness', 1, 12, 0.5, 5)],
      `void mainImage(out vec4 fragColor, in vec2 fragCoord){
  vec2 uv = sv_uv(fragCoord) * uScale;
  float t = sv_time * uSpeed;
  float v = 0.0;
  for (int i = 0; i < 4; i++) {
    float fi = float(i) + 1.0;
    v += sin(uv.x * fi * 1.3 + t * fi * 0.4) + sin(uv.y * fi * 1.1 - t * fi * 0.33);
  }
  float k = pow(1.0 - clamp(abs(v) / 6.0, 0.0, 1.0), uSharp) * (0.6 + sv_level * 0.9);
  vec3 deep = sv_col(0.08) * 0.4;
  fragColor = vec4(deep + sv_col(0.9) * k, 1.0);
}`),

    SH('sh_prismglow', 'Prism Radiance', 'background',
      'Radial prism slices; each slice a frequency band.',
      [s('uSlices', 'Slice', 3, 48, 1, 16), s('uSpin', 'Rotation', -2, 2, 0.02, 0.2),
        s('uFalloff', 'Damping', 0.5, 4, 0.05, 1.6)],
      `void mainImage(out vec4 fragColor, in vec2 fragCoord){
  vec2 uv = sv_uv(fragCoord);
  float r = length(uv);
  float a = atan(uv.y, uv.x) + sv_time * uSpin;
  float slice = floor((a / 6.2831 + 0.5) * uSlices);
  float e = sv_spec(fract(slice / uSlices));
  float f = pow(max(0.0, 1.0 - r / (0.25 + e * 0.9)), uFalloff);
  vec3 col = sv_col(fract(slice / uSlices + sv_time * 0.03));
  fragColor = vec4(col * f * (0.6 + sv_level), 1.0);
}`),

    // ==================== VISUALIZER SHADERS ====================
    SH('sh_specbars', 'Glowing Bars', 'visualizer',
      'Spectrum bars with soft glow.',
      [s('uBars', 'Bar', 8, 160, 1, 64), s('uGap', 'Gap', 0, 0.8, 0.01, 0.25),
        s('uGlow', 'Glow', 0, 2, 0.02, 0.8)],
      `void mainImage(out vec4 fragColor, in vec2 fragCoord){
  vec2 uv = fragCoord / sv_resolution;
  float idx = floor(uv.x * uBars);
  float fx = fract(uv.x * uBars);
  float e = sv_spec(idx / uBars);
  float inBar = step(uGap * 0.5, fx) * step(fx, 1.0 - uGap * 0.5);
  float h = e * 0.95;
  float body = step(uv.y, h) * inBar;
  float glow = exp(-abs(uv.y - h) * (14.0 / max(0.05, uGlow))) * inBar;
  vec3 col = sv_col(fract(idx / uBars * 0.8 + 0.1));
  fragColor = vec4(col * (body + glow * 0.9), body + glow * 0.6);
}`),

    SH('sh_specring', 'Spectrum Ring', 'visualizer',
      'Circular spectrum; radius responds to frequency.',
      [s('uRadius', 'Radius', 0.1, 0.6, 0.01, 0.28), s('uAmp', 'Amplitude', 0.05, 0.6, 0.01, 0.2),
        s('uWidth', 'Thickness', 0.002, 0.08, 0.001, 0.012)],
      `void mainImage(out vec4 fragColor, in vec2 fragCoord){
  vec2 uv = sv_uv(fragCoord);
  float r = length(uv);
  float a = atan(uv.y, uv.x) / 6.2831 + 0.5;
  float e = sv_spec(a);
  float target = uRadius + e * uAmp;
  float d = abs(r - target);
  float f = smoothstep(uWidth, 0.0, d);
  float glow = exp(-d * 26.0) * 0.5;
  vec3 col = sv_col(fract(a + sv_time * 0.05));
  fragColor = vec4(col * (f + glow) * (0.8 + sv_level * 0.6), f + glow * 0.7);
}`),

    SH('sh_wavefield', 'Wave Field', 'visualizer',
      'Surface generated from the waveform itself.',
      [s('uAmp', 'Amplitude', 0.05, 0.8, 0.01, 0.3), s('uLines', 'Layer', 1, 24, 1, 8),
        s('uThick', 'Thickness', 0.002, 0.06, 0.001, 0.008)],
      `void mainImage(out vec4 fragColor, in vec2 fragCoord){
  vec2 uv = sv_uv(fragCoord);
  float acc = 0.0;
  for (int i = 0; i < 24; i++) {
    if (float(i) >= uLines) break;
    float fi = float(i) / max(1.0, uLines - 1.0);
    float w = sv_waveAt(fract(uv.x * 0.5 + 0.5 + fi * 0.05));
    float y = (fi - 0.5) * 0.7 + w * uAmp;
    acc += smoothstep(uThick, 0.0, abs(uv.y - y));
  }
  vec3 col = sv_col(fract(uv.y + 0.5 + sv_time * 0.04));
  fragColor = vec4(col * acc, min(1.0, acc));
}`),

    SH('sh_beatburst', 'Beat Burst', 'visualizer',
      'Ring expanding outward on every beat.',
      [s('uRings', 'Ring', 1, 8, 1, 3), s('uSpeed', 'Speed', 0.2, 4, 0.05, 1.4),
        s('uWidth', 'Thickness', 0.005, 0.15, 0.002, 0.03)],
      `void mainImage(out vec4 fragColor, in vec2 fragCoord){
  vec2 uv = sv_uv(fragCoord);
  float r = length(uv);
  float acc = 0.0;
  for (int i = 0; i < 8; i++) {
    if (float(i) >= uRings) break;
    float phase = fract(sv_time * uSpeed * 0.35 + float(i) / uRings);
    float rad = phase * 0.8;
    float fade = 1.0 - phase;
    acc += smoothstep(uWidth, 0.0, abs(r - rad)) * fade;
  }
  acc *= 0.4 + sv_beat * 1.6 + sv_bass;
  vec3 col = sv_col(fract(r + sv_time * 0.06));
  fragColor = vec4(col * acc, min(1.0, acc));
}`),

    SH('sh_scopeglow', 'Glowing Oscilloscope', 'visualizer',
      'Waveform with phosphor glow.',
      [s('uAmp', 'Amplitude', 0.05, 0.9, 0.01, 0.35), s('uThick', 'Thickness', 0.002, 0.05, 0.001, 0.006),
        s('uGlow', 'Glow', 0, 3, 0.05, 1.2)],
      `void mainImage(out vec4 fragColor, in vec2 fragCoord){
  vec2 uv = sv_uv(fragCoord);
  float x = uv.x * 0.5 + 0.5;
  float w = sv_waveAt(x) * uAmp;
  float d = abs(uv.y - w);
  float core = smoothstep(uThick, 0.0, d);
  float glow = exp(-d * (18.0 / max(0.05, uGlow))) * 0.7;
  vec3 col = sv_col(fract(x * 0.6 + sv_time * 0.05));
  float a = core + glow;
  fragColor = vec4(col * a * (0.8 + sv_level * 0.7), min(1.0, a));
}`),

    SH('sh_freqmesh', 'Frequency Mesh', 'visualizer',
      'Spectrum mesh scrolling in perspective.',
      [s('uRows', 'Row', 4, 40, 1, 16), s('uAmp', 'Height', 0.05, 0.8, 0.01, 0.3),
        s('uSpeed', 'Shift', 0, 2, 0.02, 0.5)],
      `void mainImage(out vec4 fragColor, in vec2 fragCoord){
  vec2 uv = sv_uv(fragCoord);
  float t = sv_time * uSpeed;
  float acc = 0.0;
  for (int i = 0; i < 40; i++) {
    if (float(i) >= uRows) break;
    float fi = float(i) / uRows;
    float z = fract(fi + t * 0.2);
    float persp = 1.0 / (0.25 + z * 2.0);
    float e = sv_spec(fract(uv.x * 0.5 + 0.5 + z * 0.2));
    float y = (z - 0.5) * 0.9 - e * uAmp * persp;
    acc += smoothstep(0.006, 0.0, abs(uv.y - y)) * (1.0 - z);
  }
  vec3 col = sv_col(fract(uv.x * 0.4 + 0.5));
  fragColor = vec4(col * acc, min(1.0, acc));
}`),

    SH('sh_chromaring', 'Note Ring', 'visualizer',
      'Twelve slices; each slice a pitch class zone.',
      [s('uInner', 'Inner Radius', 0.05, 0.45, 0.01, 0.16), s('uOuter', 'Outer Radius', 0.2, 0.7, 0.01, 0.42),
        s('uGap', 'Gap', 0, 0.3, 0.005, 0.04)],
      `void mainImage(out vec4 fragColor, in vec2 fragCoord){
  vec2 uv = sv_uv(fragCoord);
  float r = length(uv);
  float a = atan(uv.y, uv.x) / 6.2831 + 0.5;
  float slice = floor(a * 12.0);
  float f = fract(a * 12.0);
  float e = sv_spec(fract(slice / 12.0 * 0.8 + 0.05));
  float rOut = uInner + (uOuter - uInner) * (0.15 + e * 0.85);
  float inSlice = step(uGap, f) * step(f, 1.0 - uGap);
  float body = step(uInner, r) * step(r, rOut) * inSlice;
  float glow = exp(-abs(r - rOut) * 30.0) * inSlice * 0.6;
  vec3 col = sv_col(fract(slice / 12.0));
  fragColor = vec4(col * (body + glow), body + glow * 0.7);
}`),

    SH('sh_particleflow', 'Particle Flow', 'visualizer',
      'Points of light drifting in noise field.',
      [s('uCount', 'Density', 20, 300, 5, 120), s('uSpeed', 'Speed', 0, 2, 0.02, 0.6),
        s('uSize', 'Point Size', 0.002, 0.03, 0.001, 0.007)],
      `void mainImage(out vec4 fragColor, in vec2 fragCoord){
  vec2 uv = sv_uv(fragCoord);
  float t = sv_time * uSpeed;
  float acc = 0.0;
  vec3 col = vec3(0.0);
  for (int i = 0; i < 300; i++) {
    if (float(i) >= uCount) break;
    float fi = float(i);
    float h = sv_hash(vec2(fi, 7.3));
    vec2 seed = vec2(h, sv_hash(vec2(fi, 19.1)));
    vec2 p = (seed - 0.5) * 1.6;
    p += vec2(sin(t * (0.4 + h) + h * 6.28), cos(t * (0.3 + h) + h * 4.11)) * (0.25 + sv_bass * 0.3);
    float e = sv_spec(h);
    float d = length(uv - p);
    float k = smoothstep(uSize * (1.0 + e * 2.0), 0.0, d);
    acc += k;
    col += sv_col(fract(h + sv_time * 0.03)) * k * (0.3 + e * 1.4);
  }
  fragColor = vec4(col, min(1.0, acc));
}`),

    SH('sh_kaleidospec', 'Kaleidoscope Spectrum', 'visualizer',
      'Spectrum drawn on a single slice, mirrored N times.',
      [s('uSlices', 'Slice', 3, 24, 1, 8), s('uSpin', 'Rotation', -2, 2, 0.02, 0.15),
        s('uAmp', 'Amplitude', 0.05, 0.7, 0.01, 0.28)],
      `void mainImage(out vec4 fragColor, in vec2 fragCoord){
  vec2 uv = sv_uv(fragCoord);
  float r = length(uv);
  float a = atan(uv.y, uv.x) + sv_time * uSpin;
  float seg = 6.2831 / uSlices;
  a = abs(mod(a, seg) - seg * 0.5);
  float e = sv_spec(a / seg * 2.0);
  float target = 0.12 + e * uAmp;
  float d = abs(r - target);
  float f = smoothstep(0.012, 0.0, d) + exp(-d * 24.0) * 0.5;
  vec3 col = sv_col(fract(a / seg + sv_time * 0.04));
  fragColor = vec4(col * f * (0.8 + sv_level * 0.6), min(1.0, f));
}`),

    SH('sh_gridpulse', 'Pulse Grid', 'visualizer',
      'Cell grid; each cell a frequency band.',
      [s('uCols', 'Column', 4, 40, 1, 16), s('uRows', 'Row', 2, 24, 1, 9),
        s('uRound', 'Roundness', 0, 0.5, 0.01, 0.15)],
      `void mainImage(out vec4 fragColor, in vec2 fragCoord){
  vec2 uv = fragCoord / sv_resolution;
  vec2 cell = vec2(uCols, uRows);
  vec2 i = floor(uv * cell);
  vec2 f = fract(uv * cell) - 0.5;
  float id = (i.y * uCols + i.x) / (uCols * uRows);
  float e = sv_spec(id);
  float d = length(max(abs(f) - (0.5 - uRound), 0.0)) - uRound;
  float k = smoothstep(0.02, -0.02, d) * (0.08 + e * 1.5);
  vec3 col = sv_col(fract(id * 0.9 + sv_time * 0.03));
  fragColor = vec4(col * k, min(1.0, k));
}`),

    SH('sh_liquidbars', 'Liquid Bars', 'visualizer',
      'Fluid peak line with smooth interpolation between bars.',
      [s('uBars', 'Band', 8, 128, 1, 48), s('uSmooth', 'Softness', 0, 1, 0.01, 0.6),
        s('uThick', 'Thickness', 0.002, 0.06, 0.001, 0.01)],
      `void mainImage(out vec4 fragColor, in vec2 fragCoord){
  vec2 uv = fragCoord / sv_resolution;
  float x = uv.x * uBars;
  float i = floor(x), f = fract(x);
  // Smooth transition between neighboring bands: fluid line instead of bar edges
  float e0 = sv_spec(i / uBars);
  float e1 = sv_spec((i + 1.0) / uBars);
  float k = mix(f, f * f * (3.0 - 2.0 * f), uSmooth);
  float h = mix(e0, e1, k) * 0.9;
  float d = abs(uv.y - h);
  float line = smoothstep(uThick, 0.0, d);
  float fill = step(uv.y, h) * 0.35;
  vec3 col = sv_col(fract(uv.x * 0.8 + sv_time * 0.04));
  float a = line + fill;
  fragColor = vec4(col * (line * 1.4 + fill), min(1.0, a));
}`),
  ];


  // Copyright (c) 2026 DMTRXEFMV. Independent components of the NMS scene.
  const legacyNms=LIST.find(p=>p.id==='phase_uninhabited_space');
  const stars=Object.assign({},legacyNms,{
    id:'phase_nms_stars',name:'NMS · Stars',kind:'visualizer',hiddenInLibrary:true,
    controls:legacyNms.controls.concat(s('uSize','Star size',0.3,3,0.05,1)),
    shader:legacyNms.shader.replace(/  float cloud=[\s\S]*?(?=  \/\/ Six depth)/,'  vec3 col=vec3(0.0);\n')
      .replace('float radius=mix(0.012,0.11,pow(h,18.0));','float radius=mix(0.012,0.11,pow(h,18.0))*uSize;')
      .replace('fragColor=vec4(col,1.0);','float a=clamp(max(col.r,max(col.g,col.b)),0.0,1.0); fragColor=vec4(col/max(a,0.001),a);')
  });
  const nebula=SH('phase_nms_nebula','NMS · Nebula','background','Медленно движущаяся туманность; цвет задаётся темой сцены.',
    [s('uSpeed','Cloud speed',0,5,0.02,0.35),s('uScale','Cloud scale',0.4,4,0.05,1),s('uBrightness','Nebula brightness',0,2,0.05,1)],
    `void mainImage(out vec4 fragColor,in vec2 fragCoord){
      vec2 p=sv_uv(fragCoord)*uScale;
      float t=sv_time*uSpeed*0.035;
      float cloud=sv_fbm(p*2.4+vec2(t*0.08,-t*0.06));
      float veil=sv_fbm(p*4.0+vec2(cloud*1.5,2.7));
      vec3 col=sv_col(0.04)*0.05+sv_col(clamp(cloud*0.85,0.0,1.0))*pow(cloud,2.3)*0.7+sv_col(0.75)*pow(veil,3.0)*0.24;
      fragColor=vec4(col*uBrightness,1.0);
    }`);
  nebula.hiddenInLibrary=true; LIST.push(nebula,stars);
  // Four independent optical elements share a circular coordinate system.
  const optics = [
    ['surround','Фон · Бордовая дымка', `float spill=exp(-0.74*r*r);
      float shade=0.82+0.18*clamp(p.y,-1.0,1.0);
      vec3 room=vec3(0.008,0.004,0.009)+vec3(0.082,0.011,0.021)*spill*shade*(0.78+0.5*pulse);
      fragColor=vec4(room*uGain,1.0);`],
    ['lens','Линза', `float edge = 1.0-smoothstep(0.967,0.999,r);
      float shoulder=exp(-pow((r-0.90)/0.032,2.0));
      float glass=0.032+0.072*pow(min(r,1.0),2.0)+0.038*shoulder;
      fragColor=vec4(vec3(glass,glass*0.095,glass*0.14)*uGain,edge);`],
    ['glow','Красное свечение', `float field=exp(-4.6*r*r/(1.0+1.6*pulse))*(1.0-smoothstep(0.65,0.98,r));
      fragColor=vec4(vec3(0.99,0.025+0.09*field,0.009),clamp(field*uGain*(0.70+0.52*pulse),0.0,1.0));`],
    ['core','Ядро', `float radius=length(p-0.012*drift)/(1.0+0.65*pulse);
      float hot=exp(-1800.0*radius*radius);
      float aureole=exp(-95.0*radius*radius);
      fragColor=vec4(mix(vec3(1.0,0.24,0.008),vec3(1.0,0.94,0.55),hot),
        clamp((aureole*0.82+hot)*uGain,0.0,1.0));`],
    ['glint','Блик', `vec2 q=(p-vec2(-0.31,0.48)-0.035*drift)*vec2(4.0,11.0);
      float glint=exp(-dot(q,q))*0.16*(1.0-smoothstep(0.72,0.96,r));
      fragColor=vec4(vec3(1.0,0.71,0.58),glint*uGain);`],
  ];
  for (const [part,title,body] of optics) {
    const lens=part==='lens';
    const reactive=['surround','glow','core'].includes(part);
    const sliders=[s('uGain','Яркость',0,2,0.02,1)];
    if(reactive) sliders.push(s('uReaction','Отклик на музыку',0,2,0.02,1));
    const moving=part==='core'||part==='glint';
    if(moving) sliders.push(s('uMotion','Движение от высоких частот',0,2,0.02,1));
    const shader=SH('phase_hal_'+part,lens?'HAL 9000 · Красный глаз':title,
      part==='surround'?'background':'visualizer','Тёмная линза на бордовом фоне. Ядро и красный ореол реагируют на музыку.',sliders,
      'void mainImage(out vec4 fragColor,in vec2 fragCoord){vec2 p=sv_uv(fragCoord)/0.39; float r=length(p);'+
      (reactive?'float pulse=smoothstep(0.05,0.92,0.52*sv_bass+1.55*sv_level+0.24*sv_beat)*uReaction;':'')+
      (moving?'vec2 drift=vec2(cos(1.25*sv_time),sin(0.91*sv_time))*smoothstep(0.006,0.40,sv_treble)*uMotion;':'')+body+'}');
    shader.hiddenInLibrary=!lens;
    LIST.push(shader);
  }
  P.registerBuiltin(LIST.map((p) => Object.assign({ builtin: true, engine: 'shader', author: p.id.startsWith('phase_') ? 'DMTRXEFMV' : 'CAYADEV' }, p)));
})();
