/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Measure preset-switch frame cost (#573) across the corpus, mesh densities, hard cuts and blends. A previous single-machine result was 9.10 ms at 1280x720 and mesh 64; this harness measures the distribution. Read one GL pixel each frame to await GPU completion, applying the same synchronization to switch and neighbouring frames. ANGLE may compile variants on first draw, so take the worst of the first four frames. Chromium caches shaders in memory and on disk; even with explicit caches disabled, repeated loads in one process became cheaper (median 18.3 to 5.8 ms). Cold passes therefore use one fresh Electron process and temporary userData per pass; --warm measures a second in-process pass. Driver caches remain outside harness control. Use the same milkdrop-corpus.js sample as rendering reports. Usage: node scripts/milkdrop-switch-cost.js <corpus> --sample=900 [--meshes=32,64,128] [--warm] [--json=report.json]. With KHR_parallel_shader_compile, measure from the request through three frames after actual adoption, including wait frames. --sync measures the old blocking path. */
const path = require('path');
const fs = require('fs');
const os = require('os');

const argv = process.argv.slice(process.versions.electron ? 1 : 2);
const flag = (name, def) => {
  const hit = argv.find((a) => a.startsWith('--' + name + '='));
  return hit ? hit.slice(name.length + 3) : def;
};
const corpus = argv.find((a) => !a.startsWith('--') && !a.endsWith('.js'));
const LIMIT = Number(flag('limit', 0)) || 0;
const SAMPLE = Number(flag('sample', 0)) || 0;
const WIDTH = Number(flag('width', 1280)) || 1280;
const HEIGHT = Number(flag('height', 720)) || 720;
const MESHES = String(flag('meshes', '32,64,128')).split(',').map(Number).filter((n) => n > 0);
/* Blend duration does not change the compile/first-frame cost; it changes how many frames render two presets. Keep it short to reduce run duration; steady-state blend cost is measured separately. */
const BLEND = Number(flag('blend', 0.2)) || 0.2;
const WARM = argv.indexOf('--warm') >= 0;
const SYNC = argv.indexOf('--sync') >= 0;
const SHOW = Number(flag('show', 8)) || 8;

if (!corpus) {
  console.error("Preset directory was not specified.\n" +
    "  node scripts/milkdrop-switch-cost.js <directory> [--sample=900] [--meshes=32,64,128] [--warm] [--json=file]");
  process.exit(2);
}

// --- Node entry: restart under Electron ---

const PASS = flag('pass', '');
const PART = flag('part', '');

if (!process.versions.electron) {
  const { spawnSync } = require('child_process');
  const electronPath = require('electron');
  const env = Object.assign({}, process.env);
  delete env.ELECTRON_RUN_AS_NODE;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'md-switch-parts-'));
  const parts = [];
  for (const mesh of MESHES) {
    for (const blend of [0, BLEND]) {
      const part = path.join(tmp, mesh + '-' + blend + '.json');
      const rest = argv.filter((a) => !a.startsWith('--json=') && !a.startsWith('--pass=') && !a.startsWith('--part='));
      const r = spawnSync(electronPath, [__filename].concat(rest, ['--pass=' + mesh + ':' + blend, '--part=' + part]), {
        stdio: 'inherit', cwd: path.join(__dirname, '..'), env,
      });
      if (r.status !== 0 || !fs.existsSync(part)) {
        console.error("Transition failed: mesh " + mesh + ', harman ' + blend);
        process.exit(1);
      }
      parts.push(JSON.parse(fs.readFileSync(part, 'utf-8')));
    }
  }
  console.log("\nSUMMARY (" + (WARM ? "cache enabled, second pass" : "one process per pass, first load") + ')');
  console.log("  mesh switches neighbour worst p50 p95 max budget misses switch-caused misses wait p50/max");
  for (const p of parts) {
    const s = p.summary;
    const pc = (a) => (s.n ? (a * 100 / s.n).toFixed(1) : '0.0') + '%';
    console.log('  ' + String(p.mesh).padStart(3) + '  ' + (p.blend ? 'harman' : 'sert  ') + ' ' +
      s.base.p50.toFixed(2).padStart(7) + ' ' + s.worstFrame.p50.toFixed(2).padStart(11) + ' ' +
      s.worstFrame.p95.toFixed(2).padStart(6) + ' ' + s.worstFrame.max.toFixed(1).padStart(7) + ' ' +
      pc(s.overBudget).padStart(12) + ' ' + pc(s.causedDrop).padStart(20) + '   ' +
      (s.delay ? s.delay.p50 + '/' + s.delay.max : '-'));
  }
  const JSON_ALL = flag('json', '');
  if (JSON_ALL) {
    fs.writeFileSync(JSON_ALL, JSON.stringify({ warm: WARM, runs: parts }), 'utf-8');
    console.log('\nJSON: ' + JSON_ALL);
  }
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* Temporary. */ }
  process.exit(0);
}

// --- Electron entry ---

const { app, BrowserWindow } = require('electron');
const { listPresets } = require('./milkdrop-corpus.js');

process.stdout.on('error', (e) => { if (!e || e.code !== 'EPIPE') throw e; });
process.stderr.on('error', (e) => { if (!e || e.code !== 'EPIPE') throw e; });
const emit = (t) => { try { process.stdout.write(t); } catch (e) { /* Pipe closed. */ } };
const say = (t) => emit(t + '\n');

/* Select cache flags before ready because the GPU process starts with them. Separate temporary userData preserves cold-run isolation and keeps warm-run cache state independent of other runs. */
const USERDATA = fs.mkdtempSync(path.join(os.tmpdir(), 'md-switch-'));
app.setPath('userData', USERDATA);
if (!WARM) {
  app.commandLine.appendSwitch('disable-gpu-program-cache');
  app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
}

const ENGINE = [
  'src/shared/milkdrop.js',
  'src/shared/milkdrop-audio.js',
  'src/shared/milkdrop-hlsl.js',
  'src/shared/milkdrop-shader.js',
  'src/visualizer/modes/milkdrop.js',
];
const SIGNAL = 'src/shared/demo-audio.js';

function pageHarness() {
  return `
    (function () {
      var W = ${WIDTH}, H = ${HEIGHT};
      var DT = 1 / 60;
      if (${SYNC ? 'true' : 'false'}) window.SVMilkdropSync = true;

      var _seed = 1;
      Math.random = function () {
        _seed = (_seed * 1103515245 + 12345) % 2147483648;
        return _seed / 2147483648;
      };

      var canvas = document.createElement('canvas');
      canvas.width = W; canvas.height = H;
      document.body.appendChild(canvas);
      var mode = new window.SVModes.milkdrop(canvas);
      var ctx = canvas.getContext('2d');
      window.__mode = mode;

      /* Use the same demo-audio.js recipe as the render-quality benchmark. */
      var DEMO = window.SVDemoAudio;
      function audio(i) {
        var t = i / 60;
        var beat = Math.pow(Math.max(0, 1 - ((t * 2) % 1) * 2.2), 2);
        var end = Math.floor((1 + t) * DEMO.SR);
        var time = new Uint8Array(2048), timeL = new Uint8Array(2048), timeR = new Uint8Array(2048);
        DEMO.fill(end, time, timeL, timeR);
        var freq = new Float32Array(512);
        for (var q = 0; q < 512; q++) {
          var fu = q / 512;
          freq[q] = Math.max(0, Math.min(1, (1 - fu) * (0.35 + 0.5 * beat) +
            0.15 * Math.abs(Math.sin(fu * 22 + t * 2.1))));
        }
        return { bass: 0.45 + 0.45 * beat, mid: 0.35 + 0.25 * Math.abs(Math.sin(t * 0.7)),
          treble: 0.25 + 0.2 * Math.abs(Math.sin(t * 1.3)),
          timeBytes: time, timeL: timeL, timeR: timeR, stereo: true, freq: freq };
      }

      /* Time four engine stages: equation compilation in the Preset constructor, file parsing, HLSL-to-GLSL translation, and GL compilation/binding. Wrappers record duration without changing behavior. */
      var PH = { preset: 0, parse: 0, translate: 0, link: 0 };
      var M = window.SVMilkdrop, T = window.SVMilkdropShader;
      var timed = function (fn, key) {
        return function () {
          var t0 = performance.now();
          try { return fn.apply(this, arguments); } finally { PH[key] += performance.now() - t0; }
        };
      };
      var BasePreset = M.Preset;
      M.Preset = class extends BasePreset {
        constructor(a, b) {
          var t0 = performance.now();
          super(a, b);
          PH.preset += performance.now() - t0;
        }
      };
      M.parseMilk = timed(M.parseMilk, 'parse');
      T.translate = timed(T.translate, 'translate');
      mode._link = timed(mode._link, 'link');
      mode._linkBegin = timed(mode._linkBegin, 'link');
      mode._linkEnd = timed(mode._linkEnd, 'link');

      var gi = 0;
      var PX = new Uint8Array(4);
      function frame(cfg) {
        PH.preset = 0; PH.parse = 0; PH.translate = 0; PH.link = 0;
        var t0 = performance.now();
        mode.draw(audio(gi), cfg, gi * DT, DT);
        gi++;
        /* Read one pixel from the GL context to await GPU completion. Do not read the visible 2D canvas: Chromium can move frequently read canvases to software and charge a roughly 8 ms WebGL-to-CPU copy to every measured frame. */
        if (mode.gl) mode.gl.readPixels(0, 0, 1, 1, mode.gl.RGBA, mode.gl.UNSIGNED_BYTE, PX);
        var ms = performance.now() - t0;
        return { ms: ms, preset: PH.preset, parse: PH.parse, translate: PH.translate, link: PH.link };
      }

      window.__caps = function () {
        mode._initGL(W, H);
        var gl = mode.gl;
        return {
          parallel: !!(gl && gl.getExtension('KHR_parallel_shader_compile')),
          renderer: gl ? String(gl.getParameter(gl.RENDERER)) : '',
        };
      };

      /* Measure the switch and following frames, including the blend duration and four subsequent steady frames. */
      window.__switch = function (source, id, mesh, blend) {
        var cfg = {
          milkdrop: { presetId: id, source: source, mesh: mesh, blendTime: blend, maxSize: 1920, accurate: true },
          visualizer: { sensitivity: 1 },
        };
        var out = { frames: [], err: '', swapAt: 0 };
        var after = (blend > 0 ? Math.ceil(blend / DT) : 0) + 6;
        try {
          out.frames.push(frame(cfg));
          /* While background compilation draws the old preset, find the actual adoption frame, bounded to 120 frames. */
          var guard = 0;
          while ((mode._pending || mode._presetSrc !== source) && guard++ < 120) out.frames.push(frame(cfg));
          out.swapAt = out.frames.length - 1;
          for (var i = 0; i < after; i++) out.frames.push(frame(cfg));
        } catch (e) {
          out.err = String(e && e.message || e);
        }
        out.note = mode.shaderNote || '';
        out.warpProg = !!mode.warpPreset;
        out.compProg = !!mode.compPreset;
        return out;
      };
      return true;
    })();
  `;
}

const q = (arr, p) => {
  if (!arr.length) return 0;
  const a = arr.slice().sort((x, y) => x - y);
  return a[Math.min(a.length - 1, Math.floor(p * (a.length - 1) + 0.5))];
};
const f2 = (x) => x.toFixed(2).padStart(7);
const BUDGET = 1000 / 60;

/* Compare against neighbouring frames. Blending already renders two presets per frame; that steady cost is not a switch spike. For hard cuts use the last three new-preset frames; for blends use frames after the initial four. A switch-caused miss exceeds the 60 Hz budget while its neighbours do not. */
function baseOf(r, blendFrames) {
  const f = r.frames.map((x) => x.ms);
  const s0 = r.swapAt || 0;
  if (blendFrames > 4) return q(f.slice(s0 + 4, s0 + 1 + blendFrames), 0.5);
  return q(f.slice(-3), 0.5);
}

/* Switch window: request frame through three frames after actual adoption. */
function windowOf(r) {
  return r.frames.slice(0, (r.swapAt || 0) + 4);
}

function summarize(rows, blend) {
  const blendFrames = blend > 0 ? Math.ceil(blend * 60) : 0;
  /* The first row is an initial load rather than a transition; there is no prior preset, and every path waits for its compilation. Exclude it. */
  const ok = rows.slice(1).filter((r) => !r.err && r.frames.length >= 5);
  const sw = ok.map((r) => r.frames[0].ms);
  const worst = ok.map((r) => Math.max(...windowOf(r).map((f) => f.ms)));
  const delay = ok.map((r) => r.swapAt || 0);
  const base = ok.map((r) => baseOf(r, blendFrames));
  const spike = ok.map((r, i) => worst[i] - base[i]);
  // Accumulate stage timings across the window: background compilation distributes work between frames.
  const ph = (k) => q(ok.map((r) => windowOf(r).reduce((a, f) => a + f[k], 0)), 0.5);
  const over = (arr, lim) => arr.filter((x) => x > lim).length;
  const dist = (a) => ({ p50: q(a, 0.5), p90: q(a, 0.9), p95: q(a, 0.95), p99: q(a, 0.99), max: q(a, 1) });
  return {
    n: ok.length,
    errors: rows.length - ok.length,
    base: dist(base),
    switchFrame: dist(sw),
    worstFrame: dist(worst),
    spike: dist(spike),
    delay: dist(delay),
    overBudget: over(worst, BUDGET),
    overTwoFrames: over(worst, 2 * BUDGET),
    causedDrop: ok.filter((r, i) => worst[i] > BUDGET && base[i] <= BUDGET).length,
    phases: { preset: ph('preset'), parse: ph('parse'), translate: ph('translate'), link: ph('link') },
  };
}

function report(label, s) {
  const pct = (a) => (s.n ? (a * 100 / s.n).toFixed(1) : '0.0');
  say('');
  say(label + '   (' + s.n + " switches" + (s.errors ? ', ' + s.errors + ' hata' : '') + ')');
  say("  neighbour frame median    : " + f2(s.base.p50) + ' ms' +
    "   (new steady frame for hard cuts; blend frame for blends)");
  say("  switch frame p50/p90/p95/p99/max: " +
    [s.switchFrame.p50, s.switchFrame.p90, s.switchFrame.p95, s.switchFrame.p99, s.switchFrame.max].map(f2).join(' ') + ' ms');
  say("  worst frame p50/p90/p95/p99/max: " +
    [s.worstFrame.p50, s.worstFrame.p90, s.worstFrame.p95, s.worstFrame.p99, s.worstFrame.max].map(f2).join(' ') + ' ms');
  say("  spike over neighbour p50/p90/p95/p99/max: " +
    [s.spike.p50, s.spike.p90, s.spike.p95, s.spike.p99, s.spike.max].map(f2).join(' ') + ' ms');
  say("  exceeding 60 Hz budget     : " + s.overBudget + ' (' + pct(s.overBudget) + "%)   exceeding two frames: " +
    s.overTwoFrames + ' (' + pct(s.overTwoFrames) + '%)');
  say("  switch-caused frame misses : " + s.causedDrop + ' (' + pct(s.causedDrop) + '%)' +
    "   (neighbours within budget; only the switch frame missed)");
  say("  waiting frames p50/p90/p95/p99/max: " +
    [s.delay.p50, s.delay.p90, s.delay.p95, s.delay.p99, s.delay.max].join(' / '));
  say("  median switch stages: equations " + s.phases.preset.toFixed(2) +
    " · parsing " + s.phases.parse.toFixed(2) + " · translation " + s.phases.translate.toFixed(2) +
    ' · GL derleme ' + s.phases.link.toFixed(2) + ' ms');
}

async function main() {
  const files = listPresets(corpus, { limit: LIMIT, sample: SAMPLE });
  if (!files.length) {
    console.error("No .milk files found in directory: " + corpus);
    app.exit(2);
    return;
  }
  const win = new BrowserWindow({
    show: false, width: 320, height: 240,
    webPreferences: { offscreen: false, backgroundThrottling: false },
  });
  await win.loadURL('about:blank');
  const root = path.join(__dirname, '..');
  for (const rel of ENGINE.concat(SIGNAL)) {
    await win.webContents.executeJavaScript(fs.readFileSync(path.join(root, rel), 'utf-8') + '\n;0;');
  }
  await win.webContents.executeJavaScript(pageHarness());
  const caps = await win.webContents.executeJavaScript('window.__caps()');
  let gpu = '';
  try {
    const info = await app.getGPUInfo('basic');
    const d = info && info.gpuDevice && info.gpuDevice.find((x) => x.active) || (info.gpuDevice || [])[0];
    gpu = d ? (d.deviceString || (d.vendorId + ':' + d.deviceId)) : '';
  } catch (e) { /* Missing optional information does not invalidate measurement. */ }

  const sources = files.map((f) => {
    try { return fs.readFileSync(f, 'latin1'); } catch (e) { return null; }
  });

  if (!PASS || !PART) {
    console.error("Electron entry requires --pass=<mesh>:<blend> and --part=<file>; start this script with Node.");
    app.exit(2);
    return;
  }
  say('');
  say('korpus        : ' + corpus + '   preset: ' + files.length);
  say("resolution    : " + WIDTH + 'x' + HEIGHT + "   transition: " + PASS);
  say("cache         : " + (WARM ? "ON (second pass in the same process)" : "OFF (first load in a fresh process)"));
  say('derleme       : ' + (SYNC ? 'BEKLEYEREK (--sync, eski yol)' : "background compilation, adopt when ready"));
  say('GPU           : ' + (gpu || '?') + '   ' + caps.renderer);
  say('parallel compilation (KHR_parallel_shader_compile): ' + (caps.parallel ? 'available' : 'unavailable'));

  const [mesh, blend] = PASS.split(':').map(Number);
  const passes = WARM ? 2 : 1;
  {
    {
      let rows = [];
      for (let pass = 0; pass < passes; pass++) {
        rows = [];
        emit((blend ? 'harman' : 'sert  ') + " mesh " + mesh + (passes > 1 ? " transition " + (pass + 1) : '') + ' ');
        for (let i = 0; i < files.length; i++) {
          if (sources[i] == null) continue;
          let r;
          try {
            r = await win.webContents.executeJavaScript('window.__switch(' + JSON.stringify(sources[i]) + ',' +
              JSON.stringify(files[i]) + ',' + mesh + ',' + blend + ')');
          } catch (e) {
            r = { frames: [], err: 'harness: ' + (e && e.message) };
          }
          r.file = files[i];
          rows.push(r);
          if (i % 50 === 0) emit('.');
        }
        emit('\n');
      }
      const s = summarize(rows, blend);
      report((blend ? 'HARMAN ' + BLEND + ' s' : "HARD CUT") + ", mesh " + mesh, s);
      const worst = rows.filter((r) => !r.err && r.frames.length)
        .map((r) => ({ file: path.basename(r.file), ms: Math.max(...windowOf(r).map((f) => f.ms)),
          link: r.frames[0].link, preset: r.frames[0].preset }))
        .sort((a, b) => b.ms - a.ms).slice(0, SHOW);
      for (const w of worst) {
        say('    · ' + w.ms.toFixed(1).padStart(6) + ' ms  (GL ' + w.link.toFixed(1) + ', denklem ' +
          w.preset.toFixed(1) + ')  ' + w.file);
      }
      fs.writeFileSync(PART, JSON.stringify({ corpus, presets: files.length, width: WIDTH, height: HEIGHT,
        warm: WARM, gpu, renderer: caps.renderer, parallel: caps.parallel, mesh, blend, summary: s,
        sync: SYNC,
        rows: rows.map((r) => ({ file: r.file, err: r.err || '', swapAt: r.swapAt || 0, note: r.note, warpProg: r.warpProg,
          compProg: r.compProg, frames: r.frames.map((f) => [+f.ms.toFixed(3), +f.preset.toFixed(3),
            +f.parse.toFixed(3), +f.translate.toFixed(3), +f.link.toFixed(3)]) })) }), 'utf-8');
    }
  }
  try { fs.rmSync(USERDATA, { recursive: true, force: true }); } catch (e) { /* Temporary. */ }
  app.exit(0);
}

app.whenReady().then(() => {
  main().catch((e) => {
    console.error("Measurement failed: " + (e && e.stack || e));
    app.exit(1);
  });
});
