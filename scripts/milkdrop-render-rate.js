/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Measure actual MilkDrop render quality, beyond compilation. A compiled shader may remain black, freeze or blow out. Run the real WebGL2 engine with FBOs and feedback over multiple frames. Classify black (no visible pixels), frozen (negligible movement after frame four), blown out (late brightness near one), draw error, or clean. Seed randomness and audio deterministically. Usage: node scripts/milkdrop-render-rate.js <directory> [--frames=24] [--json=report.json] [--limit=50] [--show=5] [--textures=<directory>] [--legacy]. Without textures, user images are substituted by noise. With --textures, use actual images through the real loader and compare the difference. */
const path = require('path');
const fs = require('fs');

const argv = process.argv.slice(process.versions.electron ? 1 : 2);
const flag = (name, def) => {
  const hit = argv.find((a) => a.startsWith('--' + name + '='));
  return hit ? hit.slice(name.length + 3) : def;
};
const corpus = argv.find((a) => !a.startsWith('--') && !a.endsWith('.js'));
const LIMIT = Number(flag('limit', 0)) || 0;
const SAMPLE = Number(flag('sample', 0)) || 0;
const SHOW = Number(flag('show', 4)) || 4;
const FRAMES = Number(flag('frames', 20)) || 20;
const JSON_OUT = flag('json', '');
const WIDTH = Number(flag('width', 240)) || 240;
const HEIGHT = Number(flag('height', 180)) || 180;
const TEXDIR = flag('textures', '');
/* --legacy disables MilkDrop compatibility. Both user-selectable paths must be measurable. */
const LEGACY = argv.indexOf('--legacy') >= 0;

if (!corpus) {
  console.error("Preset directory was not specified.\n" +
    "  node scripts/milkdrop-render-rate.js <directory> [--frames=N] [--limit=N] [--json=file]");
  process.exit(2);
}

// --- Node entry: restart under Electron ---

if (!process.versions.electron) {
  const { spawn } = require('child_process');
  const electronPath = require('electron');
  const env = Object.assign({}, process.env);
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(electronPath, [__filename].concat(argv), {
    stdio: 'inherit',
    cwd: path.join(__dirname, '..'),
    env,
  });
  child.on('close', (code) => process.exit(code));
  return;
}

// --- Electron entry ---

const { app, BrowserWindow } = require('electron');
const { listPresets: listCorpus } = require('./milkdrop-corpus.js');

/* Progress output must never abort measurement. A caller closing stdout can cause EPIPE and an Electron modal error. Swallow stream errors and guard individual writes; progress output does not affect measured results. */
process.stdout.on('error', (e) => { if (!e || e.code !== 'EPIPE') throw e; });
process.stderr.on('error', (e) => { if (!e || e.code !== 'EPIPE') throw e; });
const emit = (t) => { try { process.stdout.write(t); } catch (e) { /* Pipe closed. */ } };
const say = (t) => emit(t + '\n');

/* Use the shared seeded corpus from milkdrop-corpus.js so rendering and switching reports select identical presets. */
function listPresets(dir) {
  return listCorpus(dir, { limit: LIMIT, sample: SAMPLE });
}

/* Load the MilkDrop subset of the visualizer script list in dependency order; later files consume globals registered by earlier files. */
const ENGINE = [
  'src/shared/milkdrop.js',
  'src/shared/milkdrop-audio.js',
  'src/shared/milkdrop-hlsl.js',
  'src/shared/milkdrop-shader.js',
  'src/visualizer/modes/milkdrop.js',
];

/* Use the same demo audio as the panel preview. It is test input rather than part of the rendering engine. */
const SIGNAL = 'src/shared/demo-audio.js';

/* The renderer harness is a separate string so only three numeric template parameters are substituted. */
function pageHarness() {
  return `
    (function () {
      var W = ${WIDTH}, H = ${HEIGHT}, N = ${FRAMES};
      /* Compile presets synchronously (#573). Background adoption would render the previous preset in early frames and invalidate comparisons with earlier measurements. */
      window.SVMilkdropSync = true;
      var TEXDIR = ${JSON.stringify(TEXDIR)};
      var ACCURATE = ${LEGACY ? 'false' : 'true'};

      /* Seed rand_preset and per-preset random values identically for repeatable comparisons. */
      var _seed = 1;
      Math.random = function () {
        _seed = (_seed * 1103515245 + 12345) % 2147483648;
        return _seed / 2147483648;
      };

      var canvas = document.createElement('canvas');
      canvas.width = W; canvas.height = H;
      document.body.appendChild(canvas);
      window.__mode = new window.SVModes.milkdrop(canvas);
      window.__ctx = canvas.getContext('2d');

      /* Deterministic 120 BPM audio depends on frame index. Silence would falsely classify many presets as frozen. Waveform and stereo samples come from demo-audio.js at 48 kHz, newest sample last, matching the panel preview. Legacy bass/mid/treble/freq fields remain unchanged for comparable legacy-path measurements. This comment lives inside a template string; do not use backticks. */
      var DEMO = window.SVDemoAudio;
      window.__audio = function (i) {
        var t = i / 30;
        var beat = Math.pow(Math.max(0, 1 - ((t * 2) % 1) * 2.2), 2);
        /* Start audio at one second as in previous measurements. Shifting time would change every input frame and break comparison. */
        var end = Math.floor((1 + t) * DEMO.SR);
        var time = new Uint8Array(2048);
        var timeL = new Uint8Array(2048);
        var timeR = new Uint8Array(2048);
        DEMO.fill(end, time, timeL, timeR);
        /* Deterministic bass-weighted synthetic spectrum, driven by beat and frame index, exercises custom spectrum waves in the benchmark. */
        var freq = new Float32Array(512);
        for (var q = 0; q < 512; q++) {
          var fu = q / 512;
          freq[q] = Math.max(0, Math.min(1,
            (1 - fu) * (0.35 + 0.5 * beat) +
            0.15 * Math.abs(Math.sin(fu * 22 + t * 2.1))));
        }
        return {
          bass: 0.45 + 0.45 * beat,
          mid: 0.35 + 0.25 * Math.abs(Math.sin(t * 0.7)),
          treble: 0.25 + 0.2 * Math.abs(Math.sin(t * 1.3)),
          timeBytes: time,
          timeL: timeL,
          timeR: timeR,
          stereo: true,
          freq: freq,
        };
      };

      /* Sample pixels with stride eight to summarize each frame without making readback dominate run time. */
      window.__stat = function () {
        var d = window.__ctx.getImageData(0, 0, W, H).data;
        var n = 0, sum = 0, mx = 0, nonblack = 0, sig = 0;
        for (var p = 0; p < d.length; p += 32) {
          var l = (d[p] * 0.299 + d[p + 1] * 0.587 + d[p + 2] * 0.114) / 255;
          sum += l; if (l > mx) mx = l; if (l > 0.02) nonblack++;
          sig += l * ((p % 7) + 1);
          n++;
        }
        return { mean: sum / n, max: mx, nonblack: nonblack / n, sig: sig / n };
      };

      /* Warm textures before measurement through the real _userTexture path. Loading during measured frames would introduce artificial image differences; drawing a warm-up frame would also prefill feedback and change initial conditions. Load files directly without touching feedback buffers. */
      window.__warmTextures = function () {
        var m = window.__mode;
        if (!TEXDIR) return Promise.resolve({ names: 0, ready: 0 });
        // Texture upload needs a GL context; initialize it at the same dimensions the first measured draw would use.
        // Early context creation therefore preserves the measured starting dimensions.
        if (!m._initGL(W, H)) return Promise.resolve({ names: 0, ready: 0 });
        m._ensureTextureLib({ milkdrop: { textureDir: TEXDIR } });
        var wait = function (ms) {
          return new Promise(function (r) { setTimeout(r, ms); });
        };
        return wait(0).then(function () {
          var names = m._texNames || [];
          for (var i = 0; i < names.length; i++) {
            var f = names[i], dot = f.lastIndexOf('.');
            m._userTexture('sampler_' + (dot < 0 ? f : f.slice(0, dot)));
          }
          return new Promise(function (done) {
            var tries = 0;
            (function tick() {
              var ready = 0;
              for (var k in m.userTex) if (m.userTex[k]) ready++;
              // Allow at most 100 attempts, approximately two seconds.
              // Undecodable files can remain null indefinitely, so bound the wait.
              if (ready >= names.length || ++tries > 100) {
                return done({ names: names.length, ready: ready });
              }
              setTimeout(tick, 20);
            })();
          });
        });
      };

      /* Preserve feedback between presets, as the live engine does. Clearing it reduced visible presets from 93.1% to 85.8% in the 900-preset corpus and increased black results from 14 to 81: some presets only transform existing pixels. This also makes classification depend on the previous preset. A large change produced 4 class changes (0.4%); in a later study 13 of 17 changes disappeared when presets ran independently. Compare per-preset differences, not only aggregate percentages. */
      window.__run = function (source, id) {
        var cfg = {
          milkdrop: {
            presetId: id, source: source, maxSize: 1920, textureDir: TEXDIR,
            accurate: ACCURATE,
          },
          visualizer: { sensitivity: 1 },
        };
        var frames = [], err = '';
        for (var i = 0; i < N; i++) {
          try {
            window.__mode.draw(window.__audio(i), cfg, i / 30, 1 / 30);
          } catch (e) {
            err = 'draw: ' + (e && e.message ? e.message : String(e));
            break;
          }
          frames.push(window.__stat());
        }
        /* Count requested and actually supplied user textures after drawing. Translation-time substitution notes cannot establish runtime availability; inspect the engine cache. */
        var want = {}, texWant = 0, texHit = 0;
        var plans = [];
        var wp = window.__mode.warpPreset, cp = window.__mode.compPreset;
        if (wp && wp.locs && wp.locs._plan) plans.push(wp.locs._plan);
        if (cp && cp.locs && cp.locs._plan) plans.push(cp.locs._plan);
        for (var pi = 0; pi < plans.length; pi++) {
          for (var ei = 0; ei < plans[pi].length; ei++) {
            var pe = plans[pi][ei];
            if (pe.p && pe.p.user) want[pe.p.canon] = 1;
          }
        }
        for (var cn in want) {
          texWant++;
          var b = cn.slice('sampler_'.length);
          if (window.__mode.userTex && window.__mode.userTex[b]) texHit++;
        }
        return {
          texWant: texWant, texHit: texHit,
          err: err,
          modeError: window.__mode.error || '',
          note: window.__mode.shaderNote || '',
          warpProg: !!window.__mode.warpPreset,
          compProg: !!window.__mode.compPreset,
          frames: frames,
        };
      };
      return true;
    })();
  `;
}

/* Use deliberately loose classification thresholds to identify completely broken presets rather than modest artistic differences. */
function classify(r) {
  if (r.err) return { cls: 'hata', why: r.err };
  if (!r.frames.length) return { cls: 'hata', why: "no frames" };
  const last = r.frames.slice(Math.max(0, r.frames.length - 8));
  const maxOfMax = r.frames.reduce((a, f) => Math.max(a, f.max), 0);
  const meanLast = last.reduce((a, f) => a + f.mean, 0) / last.length;
  /* Measure movement after frame four; initially filling feedback can make a frozen preset appear animated. */
  let move = 0, cnt = 0;
  for (let i = 4; i < r.frames.length; i++) {
    move += Math.abs(r.frames[i].sig - r.frames[i - 1].sig);
    cnt++;
  }
  move = cnt ? move / cnt : 0;

  if (maxOfMax < 0.02) return { cls: 'siyah', why: "no visible pixels in any frame" };
  if (meanLast > 0.97) return { cls: "blown out", why: "average brightness in late frames " + meanLast.toFixed(3) };
  if (move < 1e-4) return { cls: "frozen", why: "inter-frame movement " + move.toExponential(1) };
  return { cls: 'temiz', why: '' };
}

async function main() {
  const files = listPresets(corpus);
  if (!files.length) {
    console.error("No .milk files found in directory: " + corpus);
    app.exit(2);
    return;
  }

  const win = new BrowserWindow({
    show: false,
    width: 320,
    height: 240,
    webPreferences: { offscreen: false, backgroundThrottling: false },
  });
  await win.loadURL('about:blank');

  const root = path.join(__dirname, '..');
  for (const rel of ENGINE.concat(SIGNAL)) {
    const code = fs.readFileSync(path.join(root, rel), 'utf-8');
    await win.webContents.executeJavaScript(code + '\n;0;');
  }

  const ready = await win.webContents.executeJavaScript(
    '!!(window.SVMilkdrop && window.SVMilkdropShader && window.SVMilkdropAudio ' +
    '&& window.SVModes && window.SVModes.milkdrop && window.SVDemoAudio)');
  if (!ready) {
    console.error('Engine not loaded: window.SVModes.milkdrop or window.SVDemoAudio is unavailable.');
    app.exit(1);
    return;
  }
  await win.webContents.executeJavaScript(pageHarness());

  /* Pass the texture pack into the page. Only two preload bridges are simulated; file selection, random slots, decoding and GPU upload remain the real engine implementation. */
  if (TEXDIR) {
    const mdTex = require(path.join(root, 'src/main/milkdrop-textures.js'));
    let names;
    try {
      names = fs.readdirSync(TEXDIR).filter((f) => mdTex.isTextureFile(f)).sort();
    } catch (e) {
      console.error("Could not read texture directory: " + TEXDIR);
      app.exit(2);
      return;
    }
    await win.webContents.executeJavaScript('window.__texlib = {};0;');
    let bytes = 0;
    for (const n of names) {
      const file = mdTex.resolveTexture(TEXDIR, n);
      if (!file) continue;
      const buf = fs.readFileSync(file);
      bytes += buf.length;
      const url = 'data:' + mdTex.mimeFor(n) + ';base64,' + buf.toString('base64');
      await win.webContents.executeJavaScript(
        'window.__texlib[' + JSON.stringify(n) + ']=' + JSON.stringify(url) + ';0;');
    }
    await win.webContents.executeJavaScript(`
      window.api = {
        milkdropTextures: function () {
          return Promise.resolve({ names: Object.keys(window.__texlib) });
        },
        milkdropTexture: function (f) {
          return Promise.resolve({ dataUrl: window.__texlib[f] || '' });
        },
      };0;`);
    const warm = await win.webContents.executeJavaScript('window.__warmTextures()');
    say('doku paketi     : ' + TEXDIR);
    say("  loaded        : " + warm.ready + ' / ' + names.length +
      '  (' + (bytes / 1048576).toFixed(1) + ' MB)');
  }

  const results = [];
  let done = 0;
  emit('render ediliyor: ' + files.length + ' preset');
  for (const file of files) {
    let text;
    try { text = fs.readFileSync(file, 'latin1'); } catch (e) {
      results.push({ file, cls: 'hata', why: "file could not be read", note: '', fixed: false });
      continue;
    }
    let r;
    try {
      r = await win.webContents.executeJavaScript(
        'window.__run(' + JSON.stringify(text) + ',' + JSON.stringify(file) + ')');
    } catch (e) {
      results.push({ file, cls: 'hata', why: 'harness: ' + (e && e.message), note: '', fixed: false });
      continue;
    }
    const c = classify(r);
    /* Report fixed-pipeline fallback separately: the engine draws a generic image rather than the preset shader. */
    const fixed = /not compiled|translation error|not translatable/i.test(r.note || '');
    results.push({
      file, cls: c.cls, why: c.why, note: r.note || '',
      modeError: r.modeError || '', fixed,
      warpProg: r.warpProg, compProg: r.compProg,
      texWant: r.texWant || 0, texHit: r.texHit || 0,
    });
    if (++done % 20 === 0) emit('.');
  }
  emit('\n');

  const byCls = new Map();
  for (const r of results) {
    const e = byCls.get(r.cls) || { n: 0, ex: [] };
    e.n++;
    if (e.ex.length < SHOW) e.ex.push(path.basename(r.file) + (r.why ? '  — ' + r.why : ''));
    byCls.set(r.cls, e);
  }
  const clean = (byCls.get('temiz') || { n: 0 }).n;
  const fixedPath = results.filter((r) => r.fixed).length;
  const soft = results.filter((r) => /approximate/i.test(r.note)).length;
  const pct = (a, b) => (b ? (a * 100 / b).toFixed(1) : '0.0');

  say('');
  say('korpus          : ' + corpus);
  say('preset          : ' + results.length + '   frames/preset: ' + FRAMES +
    "   resolution: " + WIDTH + 'x' + HEIGHT +
    '   MilkDrop uyumu: ' + (LEGACY ? 'KAPALI' : "enabled"));
  say('');
  say("RENDERED IMAGES : " + clean + ' / ' + results.length + '  -> ' + pct(clean, results.length) + '%');
  say("fixed fallback : " + fixedPath + "  (shader did not compile; the generic pipeline rendered it)");
  say("texture approximations: " + soft + "  (preset texture absent; noise substituted)");
  /* soft counts translation-time texture requests. Runtime counts actual texture availability. --textures changes only the latter. */
  const texAsk = results.filter((r) => r.texWant > 0);
  if (texAsk.length) {
    const full = texAsk.filter((r) => r.texHit >= r.texWant).length;
    const some = texAsk.filter((r) => r.texHit > 0 && r.texHit < r.texWant).length;
    say('doku isteyen    : ' + texAsk.length +
      "   fully satisfied: " + full + ' (' + pct(full, texAsk.length) + '%)' +
      "   partial: " + some);
  }
  say('');
  say("BY CLASS");
  for (const [cls, e] of Array.from(byCls.entries()).sort((a, b) => b[1].n - a[1].n)) {
    say('  ' + String(e.n).padStart(5) + '  ' + cls);
    for (const x of e.ex) say('           · ' + x);
  }

  if (JSON_OUT) {
    fs.writeFileSync(JSON_OUT, JSON.stringify({
      corpus, presets: results.length, frames: FRAMES,
      clean, cleanPct: Number(pct(clean, results.length)),
      fixedPath, soft,
      classes: Array.from(byCls.entries()).map(([cls, e]) => ({ cls, count: e.n })),
      results,
    }, null, 1), 'utf-8');
    say('\nJSON: ' + JSON_OUT);
  }

  app.exit(0);
}

app.whenReady().then(() => {
  main().catch((e) => {
    console.error("Measurement failed: " + (e && e.stack || e));
    app.exit(1);
  });
});
