/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Measure MilkDrop shader compilation in an actual WebGL2 context and group failures by cause. Generated GLSL alone does not prove driver acceptance. This script replaces an earlier unrepeatable release-note percentage with a reproducible corpus measurement. Node invocation restarts under Electron. Usage: node scripts/milkdrop-compile-rate.js <directory> [--json=report.json] [--limit=200] [--show=5] [--legacy]. Report stage totals, compiled stages, fully compiling presets and failure signatures. */
const path = require('path');
const fs = require('fs');

const argv = process.argv.slice(process.versions.electron ? 1 : 2);
const flag = (name, def) => {
  const hit = argv.find((a) => a.startsWith('--' + name + '='));
  return hit ? hit.slice(name.length + 3) : def;
};
const corpus = argv.find((a) => !a.startsWith('--') && !a.endsWith('.js'));
const LIMIT = Number(flag('limit', 0)) || 0;
const SHOW = Number(flag('show', 3)) || 3;
const JSON_OUT = flag('json', '');
// Disable compatibility translation with --legacy; the default follows the engine setting (#580).
const LEGACY = argv.indexOf('--legacy') >= 0;

if (!corpus) {
  console.error("Preset directory was not specified.\n" +
    "  node scripts/milkdrop-compile-rate.js <directory> [--limit=N] [--show=N] [--json=file]");
  process.exit(2);
}

// --- Node entry: restart under Electron ---

if (!process.versions.electron) {
  const { spawn } = require('child_process');
  const electronPath = require('electron'); // Node'da ikilinin yolu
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
const MD = require(path.join(__dirname, '..', 'src', 'shared', 'milkdrop.js'));
const SH = require(path.join(__dirname, '..', 'src', 'shared', 'milkdrop-shader.js'));

app.disableHardwareAcceleration === undefined; // (keep hardware acceleration: GPU rendering is required)

function listPresets(dir) {
  const out = [];
  const walk = (d) => {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.toLowerCase().endsWith('.milk')) out.push(p);
    }
  };
  walk(dir);
  out.sort();

  /* Deduplicate presets by content, including differently named files and nested duplicate directories. Otherwise absolute failure totals are inflated. */
  const crypto = require('crypto');
  const seenHash = new Set();
  const uniq = [];
  for (const p of out) {
    let h;
    try { h = crypto.createHash('sha1').update(fs.readFileSync(p)).digest('hex'); }
    catch (e) { continue; }
    if (seenHash.has(h)) continue;
    seenHash.add(h);
    uniq.push(p);
  }
  return LIMIT ? uniq.slice(0, LIMIT) : uniq;
}

/* Reduce driver errors to signatures by removing line numbers and identifiers, retaining the error category. */
function signature(log) {
  const first = String(log || '').split('\n').map((s) => s.trim()).filter(Boolean)[0] || 'bilinmeyen';
  let s = first
    .replace(/^ERROR:\s*\d+:\d+:\s*/i, '')
    .replace(/^WARNING:\s*\d+:\d+:\s*/i, '')
    .replace(/'[^']*'/g, "'X'")
    .replace(/\s+/g, ' ')
    .trim();
  if (s.length > 120) s = s.slice(0, 120) + '…';
  return s;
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
    width: 64,
    height: 64,
    webPreferences: { offscreen: false, backgroundThrottling: false },
  });
  await win.loadURL('about:blank');

  await win.webContents.executeJavaScript(`
    window.__c = document.createElement('canvas');
    window.__gl = window.__c.getContext('webgl2');
    window.__compile = function (list) {
      var gl = window.__gl, out = [];
      for (var i = 0; i < list.length; i++) {
        var sh = gl.createShader(gl.FRAGMENT_SHADER);
        gl.shaderSource(sh, list[i]);
        gl.compileShader(sh);
        var ok = gl.getShaderParameter(sh, gl.COMPILE_STATUS);
        out.push(ok ? '' : (gl.getShaderInfoLog(sh) || 'bilinmeyen'));
        gl.deleteShader(sh);
      }
      return out;
    };
    !!window.__gl;
  `);

  const hasGL = await win.webContents.executeJavaScript('!!window.__gl');
  if (!hasGL) {
    console.error("Could not create WebGL2 context; measurement is unavailable.");
    app.exit(1);
    return;
  }

  /* Batch stages into one renderer call; thousands of executeJavaScript calls would dominate benchmark time. */
  const BATCH = 60;
  const stages = [];   // {file, stage, glsl}: only stages eligible for compilation.
  const failures = []; // {file, stage, reason}
  let total = 0;       // All non-empty stages.
  const perPreset = new Map(); // File to {total, bad}

  const bump = (file, bad) => {
    const e = perPreset.get(file) || { total: 0, bad: 0 };
    e.total++;
    if (bad) e.bad++;
    perPreset.set(file, e);
  };

  let unreadable = 0;
  for (const file of files) {
    let text;
    try { text = fs.readFileSync(file, 'latin1'); } catch (e) { unreadable++; continue; }

    let preset;
    try { preset = MD.parseMilk(text); } catch (e) {
      // If parsing fails, count both stages as failures: the preset cannot run.
      total += 2;
      bump(file, true); bump(file, true);
      failures.push({ file, stage: 'parse', reason: 'parseMilk hata: ' + (e && e.message) });
      failures.push({ file, stage: 'parse', reason: 'parseMilk hata: ' + (e && e.message) });
      continue;
    }

    for (const stage of ['warp', 'comp']) {
      const src = stage === 'warp' ? preset.warpShader : preset.compShader;
      let r;
      try { r = SH.translate(src, { stage, acc: !LEGACY }); } catch (e) {
        total++; bump(file, true);
        failures.push({ file, stage, reason: "Translation failed: " + (e && e.message) });
        continue;
      }
      if (r.empty) continue;         // No shader means no stages.
      total++;
      if (r.hard.length) {           // Translation rejected the stage before compilation.
        bump(file, true);
        failures.push({ file, stage, reason: "Not translatable: " + r.hard.join(', ') });
        continue;
      }
      stages.push({ file, stage, glsl: r.glsl });
    }
  }

  process.stdout.write('derleniyor: ' + stages.length + ' stage');
  let compiled = 0;
  for (let i = 0; i < stages.length; i += BATCH) {
    const chunk = stages.slice(i, i + BATCH);
    const logs = await win.webContents.executeJavaScript(
      'window.__compile(' + JSON.stringify(chunk.map((s) => s.glsl)) + ')');
    for (let k = 0; k < chunk.length; k++) {
      const bad = !!logs[k];
      bump(chunk[k].file, bad);
      /* Retain full logs as well as grouped signatures. Debugging needs identifier names and source details omitted from signatures. */
      if (bad) failures.push({ file: chunk[k].file, stage: chunk[k].stage, reason: signature(logs[k]), raw: String(logs[k]).trim().slice(0, 400), glsl: chunk[k].glsl });
      else compiled++;
    }
    process.stdout.write('.');
  }
  process.stdout.write('\n');

  let cleanPresets = 0;
  for (const [, e] of perPreset) if (e.bad === 0) cleanPresets++;
  const presetsWithStages = perPreset.size;

  const pct = (a, b) => (b ? (a * 100 / b).toFixed(1) : '0.0');

  console.log('');
  console.log('korpus            : ' + corpus);
  console.log("preset files      : " + files.length + (unreadable ? ' (' + unreadable + " unreadable)" : ''));
  console.log("with shaders      : " + presetsWithStages);
  console.log('');
  console.log('STAGE  toplam ' + total + '  derlenen ' + compiled + '  -> ' + pct(compiled, total) + '%');
  console.log("FULLY CLEAN PRESETS " + cleanPresets + ' / ' + presetsWithStages + '  -> ' + pct(cleanPresets, presetsWithStages) + '%');

  const byReason = new Map();
  for (const f of failures) {
    const e = byReason.get(f.reason) || { n: 0, files: [] };
    e.n++;
    if (e.files.length < SHOW) e.files.push(path.basename(f.file) + ' [' + f.stage + ']');
    byReason.set(f.reason, e);
  }
  const sorted = Array.from(byReason.entries()).sort((a, b) => b[1].n - a[1].n);

  console.log('');
  console.log("FAILED STAGES BY CAUSE (" + failures.length + ' toplam, ' + sorted.length + " distinct causes)");
  for (const [reason, e] of sorted) {
    console.log('  ' + String(e.n).padStart(5) + '  ' + reason);
    for (const f of e.files) console.log('           · ' + f);
  }

  if (JSON_OUT) {
    fs.writeFileSync(JSON_OUT, JSON.stringify({
      corpus, presets: files.length, presetsWithStages,
      stagesTotal: total, stagesCompiled: compiled,
      stagePct: Number(pct(compiled, total)),
      cleanPresets, cleanPct: Number(pct(cleanPresets, presetsWithStages)),
      reasons: sorted.map(([reason, e]) => ({ reason, count: e.n, examples: e.files })),
      failures,
    }, null, 1), 'utf-8');
    console.log('\nJSON: ' + JSON_OUT);
  }

  app.exit(0);
}

app.whenReady().then(() => {
  main().catch((e) => {
    console.error("Measurement failed: " + (e && e.stack || e));
    app.exit(1);
  });
});
