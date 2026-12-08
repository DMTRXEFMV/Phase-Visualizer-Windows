/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Performance benchmark for the real renderer page: layers, composition, post-effects and frame pacing. The harness supplies preload channels instead of loading main.js, and uses temporary user data. Deterministic synthetic audio avoids underestimating silent scenes. VSync stays enabled by default; --uncapped measures headroom but may carry queued GPU work into the next scene. The window must remain visible for reliable requestAnimationFrame. Read pixels after measurement, not every frame. Options: --only=milkdrop, --scenes=background:wavefield,background:solid, --seconds=5 --warm=2, --sizes=1920x1080,1280x720, --native, --soak=20, --json=result.json --md=result.md, --uncapped, --shots=<directory>. Run on an otherwise idle GPU; compare before and after on the same computer. */

const path = require('path');
const fs = require('fs');
const os = require('os');

const argv = process.argv.slice(2);
const arg = (k, d) => {
  const a = argv.find((x) => x.startsWith('--' + k + '='));
  return a ? a.slice(k.length + 3) : d;
};
const flag = (k) => argv.indexOf('--' + k) >= 0;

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

const { app, BrowserWindow, ipcMain, screen } = require('electron');
const vm = require('vm');
const { execSync } = require('child_process');
const B = require('./bench-lib.js');
const DEMO = require('../src/shared/demo-audio.js');
const CATALOG = require('../src/shared/mode-catalog.js');

const ROOT = path.join(__dirname, '..');
const SECONDS = Math.max(1, Number(arg('seconds', 3)) || 3);
const WARM = Math.max(0.5, Number(arg('warm', 1)) || 1);
const ONLY = arg('only', '');
// Explicit scene order, allowing repetitions: group:id,group:id.
const SCENES = String(arg('scenes', '')).split(',').map((x) => x.trim()).filter(Boolean);
const SOAK = Math.max(0, Number(arg('soak', 0)) || 0);
const SIZES = String(arg('sizes', '1920x1080')).split(',').map((x) => x.trim().split('x').map(Number)).filter((x) => x[0] > 0 && x[1] > 0);
const NATIVE = flag('native');
const JSON_OUT = arg('json', '');
const MD_OUT = arg('md', '');
const SHOTS = arg('shots', '');

const UNCAPPED = flag('uncapped');
if (UNCAPPED) {
  app.commandLine.appendSwitch('disable-frame-rate-limit');
  app.commandLine.appendSwitch('disable-gpu-vsync');
}
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'sv-bench-')));

// A closed progress-output pipe must not stop measurement.
const say = (s) => { try { process.stdout.write(s + '\n'); } catch (e) { /* Closed pipe. */ } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/* Use the English panel dictionary for report labels. */
function englishLabels() {
  try {
    const doc = { documentElement: { lang: '' }, readyState: 'complete', title: '', body: {}, addEventListener: () => {} };
    const win = {
      navigator: { languages: ['en-US'], language: 'en-US' },
      localStorage: { getItem: () => 'en', setItem: () => {} },
      alert: () => {}, confirm: () => {}, document: doc,
      MutationObserver: function () { this.observe = () => {}; },
      Node: { TEXT_NODE: 3, ELEMENT_NODE: 1 },
    };
    win.window = win;
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'src/shared/i18n.js'), 'utf8'), vm.createContext(win));
    return (s) => win.SVI18n.t(s);
  } catch (e) {
    return (s) => s;
  }
}

/* Supply safe empty responses for preload channels. Benchmarking does not load user libraries, textures, lyrics or cameras. */
let currentCfg = null;
function wireIpc(errors) {
  const empty = {
    'presets:list': [],
    'presets:head': { gen: 0 },
    'presets:since': { gen: 0, upsert: [], remove: [] },
    'nowplaying:current': null,
    'milkdrop:textures': [],
    'milkdrop:texture': null,
    'logo-lib:read': null,
    'lyrics-lib:snapshot': [],
    'lyrics-lib:read': null,
    'visualizer:geometry-lock-get': false,
    'cam-relay-claim': false,
    'milkdrop:sprite-image': null,
    'milkdrop:sprite': null,
  };
  ipcMain.handle('request-config', () => currentCfg);
  for (const ch of Object.keys(empty)) ipcMain.handle(ch, () => empty[ch]);
  ipcMain.on('visualizer-message', (e, msg) => {
    if (msg && (msg.type === 'error' || msg.error)) errors.push(String(msg.error || msg.message || JSON.stringify(msg)).slice(0, 200));
  });
}

/* Base configuration for every scene; the renderer supplies remaining defaults. */
function baseConfig() {
  return {
    power: { fpsCap: 0, renderScale: 1, pauseOnSilence: false, hideCursor: true },
    // Use the screenshot generator sensitivity so example audio fills the scene.
    audio: { sensitivity: 0.6 },
    autovj: { enabled: false },
    lighting: { enabled: false },
    /* Disable transitions: overlapping old/new scenes would charge the previous scene rendering to the next measurement. */
    transition: { enabled: false },
  };
}

function machineInfo(gpu, display) {
  const cpus = os.cpus() || [];
  const dev = (gpu && gpu.gpuDevice && gpu.gpuDevice.find((d) => d.active)) || (gpu && gpu.gpuDevice && gpu.gpuDevice[0]) || {};
  const aux = (gpu && gpu.auxAttributes) || {};
  return {
    os: os.type() + ' ' + os.release() + ' ' + os.arch(),
    cpu: cpus[0] ? cpus[0].model.trim() : '?',
    cores: cpus.length,
    ramGb: Math.round(os.totalmem() / 1073741824),
    gpu: aux.glRenderer || dev.deviceString || ('vendor 0x' + (dev.vendorId || 0).toString(16) + ' device 0x' + (dev.deviceId || 0).toString(16)),
    driver: dev.driverVersion || aux.driverVersion || '',
    electron: process.versions.electron,
    display: display.size.width * display.scaleFactor + '×' + display.size.height * display.scaleFactor +
      ' @ ' + (display.displayFrequency || '?') + ' Hz, scale ' + display.scaleFactor,
  };
}

function commitSha() {
  try {
    const sha = execSync('git rev-parse --short HEAD', { cwd: ROOT, encoding: 'utf8' }).trim();
    const dirty = execSync('git status --porcelain --untracked-files=no', { cwd: ROOT, encoding: 'utf8' }).trim();
    return sha + (dirty ? ' (uncommitted changes)' : '');
  } catch (e) {
    return '?';
  }
}

const PROBE = `(() => {
  if (window.__bench) return 'var';
  const st = { f: [], last: 0 };
  const tick = (now) => { if (st.last) st.f.push(now - st.last); st.last = now; requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  window.__bench = {
    // Clear the last-frame timestamp on reset; an earlier pause must not inflate the first measured interval.
    reset() { st.f = []; st.last = 0; return 1; },
    take() { const f = st.f; st.f = []; return f; },
    canvas() { const c = [...document.querySelectorAll('canvas')].sort((a, b) => b.width * b.height - a.width * a.height)[0]; return c ? c.width + '×' + c.height : '?'; },
  };
  return 'ok';
})()`;

async function measureScene(win, sc, errors) {
  const cfg = B.mergePatch(baseConfig(), sc.patch);
  delete cfg.postfxType;
  if (sc.patch.postfxType) {
    const entry = await win.webContents.executeJavaScript(
      'JSON.stringify(window.SVPostFX && window.SVPostFX.defaultChainEntry(' + JSON.stringify(sc.patch.postfxType) + '))');
    cfg.postfx = entry && entry !== 'null' ? [JSON.parse(entry)] : [];
  }
  currentCfg = cfg;
  const before = errors.length;
  win.webContents.send('config', cfg);
  await wait(WARM * 1000);
  await win.webContents.executeJavaScript('window.__bench.reset()');
  await wait(SECONDS * 1000);
  const f = await win.webContents.executeJavaScript('window.__bench.take()');
  const res = { group: sc.group, id: sc.id, label: sc.label, stats: B.frameStats(f) };
  if (SHOTS) {
    // Capture evidence of the rendered scene after measurement.
    const img = await win.webContents.capturePage();
    fs.mkdirSync(SHOTS, { recursive: true });
    fs.writeFileSync(path.join(SHOTS, sc.group + '-' + sc.id + '.jpg'), img.resize({ width: 640 }).toJPEG(80));
  }
  if (errors.length > before) res.error = errors[errors.length - 1];
  if (sc.patch.postfxType && !cfg.postfx.length) res.error = 'effect not found';
  return res;
}

/* Canvas size uses physical pixels (CSS size times DPR). Divide requested dimensions by display scale and record the actual canvas size for every resolution. */
async function openWindow(display, w, h) {
  const sf = display.scaleFactor || 1;
  const win = new BrowserWindow({
    x: display.bounds.x,
    y: display.bounds.y,
    width: Math.round(w / sf),
    height: Math.round(h / sf),
    useContentSize: true,
    frame: false,
    show: true,
    backgroundColor: '#000000',
    enableLargerThanScreen: true,
    webPreferences: {
      preload: path.join(ROOT, 'src/main/preload-visualizer.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      additionalArguments: ['--sv-display-id=' + display.id],
    },
  });
  await win.loadFile(path.join(ROOT, 'src/visualizer/index.html'));
  // Synthetic audio runs at about 70 Hz, matching capture-helper cadence.
  const t0 = Date.now();
  const pump = setInterval(() => {
    if (win.isDestroyed()) { clearInterval(pump); return; }
    win.webContents.send('native-audio', B.demoFrame((Date.now() - t0) / 1000, DEMO));
  }, 14);
  win.on('closed', () => clearInterval(pump));
  await wait(1500);
  await win.webContents.executeJavaScript(PROBE);
  return win;
}

async function heapAfterGc(win) {
  const d = win.webContents.debugger;
  if (!d.isAttached()) d.attach('1.3');
  await d.sendCommand('HeapProfiler.collectGarbage');
  const h = await d.sendCommand('Runtime.getHeapUsage');
  return h.usedSize / 1048576;
}

async function soak(win, minutes, errors) {
  /* The panel normally drives Auto VJ. This harness follows the same configuration path, cycling visualizers every two seconds and wrapping the list. */
  const ids = CATALOG.VISUALIZERS.filter((m) => m.cycle !== false && m.id !== 'none').map((m) => m.id);
  let k = 0;
  const next = () => {
    const cfg = B.mergePatch(baseConfig(), { layers: [], postfx: [], visualizer: { type: ids[k++ % ids.length] } });
    currentCfg = cfg;
    if (!win.isDestroyed()) win.webContents.send('config', cfg);
  };
  next();
  const timer = setInterval(next, 2000);
  const samples = [];
  await win.webContents.executeJavaScript('window.__bench.reset()');
  for (let m = 1; m <= minutes; m++) {
    await wait(60000);
    const f = await win.webContents.executeJavaScript('window.__bench.take()');
    const heapMb = await heapAfterGc(win).catch(() => NaN);
    const s = { minute: m, stats: B.frameStats(f), heapMb };
    samples.push(s);
    say('  soak ' + m + '/' + minutes + ' min: ' + s.stats.fps + ' fps, p95 ' + s.stats.p95 + ' ms, heap ' + Math.round(heapMb) + ' MB');
  }
  clearInterval(timer);
  return { minutes, what: 'a new visualizer every 2 s, cycling through all ' + ids.length + ' (the way Auto VJ switches)', samples, switches: k };
}

async function run() {
  const errors = [];
  wireIpc(errors);
  /* Choose the display with the most physical pixels. Windows constrains the window to the work area; record actual canvas dimensions rather than assuming the requested size. */
  const phys = (d) => d.size.width * d.size.height * d.scaleFactor * d.scaleFactor;
  const display = screen.getAllDisplays().sort((a, b) => phys(b) - phys(a))[0] || screen.getPrimaryDisplay();
  const gpu = await app.getGPUInfo('complete').catch(() => null);
  const t = englishLabels();

  const report = {
    title: 'npm run bench',
    date: new Date().toISOString().slice(0, 10),
    commit: commitSha(),
    machine: machineInfo(gpu, display),
    seconds: SECONDS,
    warm: WARM,
    resolutions: [],
  };

  /* A 4K canvas requires a display/window large enough to host it. Report requested and actual dimensions, and flag a mismatch. */
  const passes = SIZES.map(([w, h]) => ({ name: w + '×' + h, w, h }));
  if (NATIVE) {
    const w = Math.round(display.size.width * display.scaleFactor);
    const h = Math.round(display.size.height * display.scaleFactor);
    passes.push({ name: 'full screen ' + w + '×' + h, w, h });
  }

  for (const pass of passes) {
    currentCfg = B.mergePatch(baseConfig(), { layers: [], postfx: [] });
    const win = await openWindow(display, pass.w, pass.h);
    win.webContents.on('console-message', (e) => {
      const level = e.level != null ? e.level : e.params && e.params.level;
      const msg = e.message != null ? e.message : e.params && e.params.message;
      if (level === 'error' || level === 3) errors.push(String(msg).slice(0, 200));
    });
    win.webContents.on('render-process-gone', (e, d) => errors.push('renderer gone: ' + (d && d.reason)));
    const effects = await win.webContents.executeJavaScript('window.SVPostFX ? window.SVPostFX.EFFECT_IDS : []');
    let list = B.scenarios(CATALOG, effects, { only: ONLY })
      .filter((s) => !(s.group === 'visualizer' && s.id === 'none'))
      .map((s) => Object.assign(s, { label: t(s.label) }));
    if (SCENES.length) {
      const all = list;
      list = SCENES.map((k) => all.find((s) => s.group + ':' + s.id === k)).filter(Boolean).map((s) => Object.assign({}, s));
    }
    // Use the first simple scene to check whether uncapped rendering exceeds refresh rate.
    const res = { name: pass.name, canvas: '?', results: [] };
    say(pass.name + ': ' + list.length + ' scenes');
    for (let i = 0; i < list.length; i++) {
      const r = await measureScene(win, list[i], errors);
      res.results.push(r);
      if (i === 0) {
        res.canvas = await win.webContents.executeJavaScript('window.__bench.canvas()');
        const got = String(res.canvas).split('×').map(Number);
        if (!(Math.abs(got[0] - pass.w) <= pass.w * 0.02 && Math.abs(got[1] - pass.h) <= pass.h * 0.02)) {
          res.note = 'requested ' + pass.w + '×' + pass.h + '; the window could not be that large on this screen';
          say('  ! canvas ' + res.canvas + ': ' + res.note);
        }
      }
      say('  ' + (i + 1) + '/' + list.length + ' ' + new Date().toTimeString().slice(0, 8) + ' ' + r.group + ':' + r.id + ' ' + r.stats.fps + ' fps, p95 ' + r.stats.p95 + ' ms' + (r.error ? '  ! ' + r.error : ''));
    }
    const hz = display.displayFrequency || 60;
    const fastest = Math.max.apply(null, res.results.map((r) => r.stats.fps).concat([0]));
    /* Measure effective refresh rate. Chromium on Windows may synchronize all windows to the primary display; a 165 Hz secondary display can still be capped at a 75 Hz primary rate. */
    if (!UNCAPPED) report.hz = Math.round(fastest);
    else report.hz = hz;
    // Verify uncapping: the fastest scene should exceed measured refresh rate.
    if (report.uncapped == null) report.uncapped = UNCAPPED ? fastest > hz * 1.15 : false;
    if (UNCAPPED && !report.uncapped) report.uncappedFailed = true;
    report.resolutions.push(res);
    if (pass === passes[passes.length - 1] && SOAK > 0) report.soak = await soak(win, SOAK, errors);
    win.destroy();
  }

  report.errors = errors.slice(0, 50);
  const md = B.markdown(report);
  if (JSON_OUT) fs.writeFileSync(JSON_OUT, JSON.stringify(report, null, 1));
  if (MD_OUT) fs.writeFileSync(MD_OUT, md + '\n');
  say('');
  say(md);
  if (report.uncappedFailed) say('\nWARNING: --uncapped did not turn the frame-rate limit off; every figure is capped at the refresh rate.');
}

app.whenReady().then(run).then(() => app.exit(0), (e) => {
  say('bench failed: ' + (e && e.stack || e));
  app.exit(1);
});
app.on('window-all-closed', () => { /* Exit when run() completes. */ });
