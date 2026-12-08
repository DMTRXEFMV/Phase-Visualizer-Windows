/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
/* Phase modifications: Copyright (c) 2026 DMTRXEFMV. Original notices above are retained. */
'use strict';

const { app, BrowserWindow, ipcMain: rawIpcMain, screen, dialog: rawDialog, protocol, session, shell, powerSaveBlocker } = require('electron');
const path = require('path');
const phaseFiles = require('./phase-files');
const fileBroker = phaseFiles.configure({ managedRoot: app.getPath('userData'), appRoot: path.join(__dirname, '..', '..'), tempParent: app.getPath('temp') });
const fs = phaseFiles.fs;
const imports = require('./phase-transactions').createTransactions(fileBroker, { onRollback: () => {
  presetsStore.setDir(null);
  presetsStore.watch((delta) => { if (delta && (delta.upsert.length || delta.remove.length)) broadcastPresetDelta(delta.upsert, delta.remove); });
  logoLibrary.invalidateCache(logoLibDir()); mediaLibrary.invalidateCache(mediaLibDir()); lyricsLibrary.invalidateCache(lyricsLibDir());
} });
imports.recover();
fileBroker.setInterceptor(imports.overlay, imports.defer);
const url = require('url');
const { spawn } = require('child_process');
const nativeAudio = require('./native-audio');
const presetsStore = require('./presets-store');
const mediaUrl = require('../shared/media-url');
// sv-media is served through opaque resource IDs in phase-media.
const { MediaSession } = require('./media-session');
const appCapture = require('./app-capture');
const instances = require('./instances');
const { SettingsGuard } = require('./settings-guard');
const logoLibrary = require('./logo-library');
const mediaLibrary = require('./media-library');
const lyricsLibrary = require('./lyrics-library');
const lyricsSync = require('../shared/lyrics-sync');
const faultGuardLib = require('./fault-guard');
const phaseConfig = require('../shared/phase-config-policy');
const importPolicy = require('./phase-import-policy');
const networkPolicy = require('./renderer-network-policy');
const ipcMain = require('./phase-ipc').createBoundary(rawIpcMain, { run: (ctx, fn) => fileBroker.run(ctx, () => { if (imports.busy() && /^(presets:(list|head|since)|(?:logo|media|lyrics)-lib:(list|read|snapshot))$/.test(ctx.channel)) throw new Error('PHASE_LIBRARY_BUSY'); return imports.isTransactional(ctx.channel) ? imports.run(fn, { isCurrent: () => ipcMain.isCurrent(ctx) }) : fn(); }), onRevoke: fileBroker.revoke, onReject: (info) => { if (process.argv.includes('--smoke')) console.warn('[PHASE_IPC_REJECT] ' + JSON.stringify(info)); return notifyAdmin('main-fault', { message: 'Операция отклонена защитой Phase. Проверьте формат и размер данных.', count: 1 }); } });
const dialog = fileBroker.dialogFacade(rawDialog, ipcMain);
app.on('session-created', (createdSession) => ipcMain.installSession(createdSession));
app.on('session-created', (createdSession) => networkPolicy.installOnSession(createdSession, { allowFile: fileBroker.approvedFileURL }));

// Special protocol through which the media layer reads video files.
// Whether the page is file:// (desktop) or http:// (OBS), CSP connects to a single source.
// It just allows it and random local file reading path is not opened.
// corsEnabled condition. Visualizer to export video to canvas and shader
// uses crossOrigin=anonymous; this is a CORS request. Electron 43,
// When the flag is off, it does not deliver the request to the handler at all and the item
// It says "no supported source". The little <video> flag on the panel
// Since it doesn't use it, the same file plays there.
protocol.registerSchemesAsPrivileged([
  { scheme: 'sv-media', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true, bypassCSP: false } },
  { scheme: 'sv-logo', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, bypassCSP: false } },
  // MilkDrop thumbnails (#575): only key, only own folder
  { scheme: 'sv-thumb', privileges: { standard: true, secure: true, supportFetchAPI: true, bypassCSP: false } },
]);

/* Phase UI: Russian by default; explicit English preference is sent by the panel. */
const phaseI18n = require('../shared/i18n');
const ruUi = phaseI18n.createTranslator('ru');
let uiLocaleOverride = null;

function appLocale() { return uiLocaleOverride === 'en' ? 'en' : 'ru'; }

ipcMain.on('ui-language', (e, locale) => {
  if (locale !== 'ru' && locale !== 'en') return;
  if (uiLocaleOverride === locale) return;
  uiLocaleOverride = locale;
});
function trUi(tr, en) { return appLocale() === 'en' ? en : ruUi(en); }

// ----------------------------------------------------------------------------
// Durum
// ----------------------------------------------------------------------------
let adminWin = null;
const visualizerWins = new Map(); // screen id -> visualization window
let floatingWin = null; // floating / picture-in-picture window (independent of screen)
let currentConfig = null; // last known configuration (admin -> visualizer bridge)
let lastCaptureSource = null; // currently captured output device
let previewSubscribed = false; // Does the live preview in the admin panel require frames?

/* 3D SHOULD BE ABLE TO BE TURNED ON AGAIN WHEN GPU CRASHES (#572).

   If the GPU process crashes when Chromium is using WebGL on an area, it will render that area in 3D.
   APIs for a while, repeated crashes UNTIL THE APPLICATION CLOSES
   It blocks. Reasonable in browser; not here: the blocked "area" is our own
   our page and the entire visualizer stays black when blocked —
   MilkDrop's way to restore context (#572) also fails because it cannot receive new context.
   It becomes inoperable. The electron makes this call to turn it off and
   only accepts BEFORE `ready`. */
app.disableDomainBlockingFor3DAPIs();

const SMOKE = process.argv.includes('--smoke');

/* Uncaught error should not freeze the application in the modal box (see.
   fault-guard.js). If there is a panel, a short warning, if not, the old box. Registration
   It is written only when there is a mistake; In the self-test, nothing is written to the file. */
const faultGuard = faultGuardLib.createFaultGuard({
  log: (key, stack, count, origin) => {
    console.error('[main] Uncaught error (' + count + ', ' + origin + '): ' + stack);
    if (SMOKE) return;
    const line = new Date().toISOString() + ' ' + origin + ' x' + count + '\n' + stack + '\n\n';
    faultGuardLib.appendCapped(fs, path.join(app.getPath('userData'), 'main-errors.log'), line, 256 * 1024);
  },
  hasWindow: () => !!(adminWin && !adminWin.isDestroyed() && !adminWin.webContents.isLoading()),
  notify: (key, count) => notifyAdmin('main-fault', { message: key, count }),
  fallback: (key, stack) => dialog.showErrorBox(trUi('Phase Visualizer', 'Phase Visualizer'), stack),
});
process.on('uncaughtException', (err, origin) => faultGuard.handle(err, origin));
/* Windows remain only in application pages; https connections system
   It opens in the browser (nav-guard.js). */
// Navigation is bound to the exact page and role by phase-ipc.registerWindow.
const SHOTS = process.argv.includes('--shots'); // README screenshot generator (development)
/* It is unnecessary to produce all 33 frames when correcting a single image;
   `--shots --only=milkdrop` saves only those whose name matches. */
const SHOTS_ONLY = (process.argv.find((a) => a.startsWith('--only=')) || '').slice(7).toLowerCase();
/* Automation runs (self-test, screenshots, diagnostics, ID check)
   It does NOT ask the user any questions because another copy is open and does not allow the settings file to be
   does not open its gatekeeper (#564): a version gate depends on what is currently open on the table
   cannot be connected. */
const AUTOMATION_RUN = SMOKE || SHOTS || process.argv.includes('--diag') || !!process.env.SV_IDENTITY_PROBE_FILE;
/* AUTOMATION DOES NOT DRIVE PHYSICAL LIGHTS (found in #575). Self test and screen
   The image generator is running with the actual user folder. User's
   If Dynamic Lighting was turned on, it would drive the devices at startup; your self test
   its own steps also open OpenRGB on the panel — OpenRGB on the computer
   if it is running, its devices; if Art-Net is open, the stage lights on the network.
   it would last. There is already a rule for the camera (it never opens in automation); lights
   Same for: in these modes outgoing calls to the hardware are disabled (see fig.
   `lightingSet`, `syncArtnet`, `syncOpenRgb`). Diagnostic (`--diag`) lights
   It's really there to test; it is not touched. */
const HW_OFF = SMOKE || SHOTS;
/* Electron 35+ passes console-message fields in one event object; level is debug/info/warning/error. A single argument avoids the deprecated positional-arguments warning. consoleInfo retains compatibility with the old signature. */
/* Chromium does this every time a window is loaded when script-src is not written in CSP.
   prints the note. Not accompanied by an actual violation message ("Refused to...") —
   Searched, nothing. When three screens are opened, three notes appear and the error list is displayed.
   filling; so it is filtered. Real violations go unfiltered. */
const CONSOLE_NOISE = [
  /Note that 'script-src' was not explicitly set/i,
];

function isConsoleNoise(msg) {
  for (const re of CONSOLE_NOISE) if (re.test(msg)) return true;
  return false;
}

function consoleInfo(e, level, message) {
  const lvl = e && e.level !== undefined ? e.level : level;
  const msg = e && e.message !== undefined ? e.message : message;
  const warnOrWorse =
    typeof lvl === 'string'
      ? lvl === 'warning' || lvl === 'error'
      : typeof lvl === 'number' && lvl >= 2;
  return { level: lvl, message: String(msg == null ? '' : msg), warnOrWorse };
}

function attachSmoke(win, name) {
  if (!SMOKE) return;
  const wc = win.webContents;
  wc.on('console-message', (e) => {
    const c = consoleInfo(e);
    if (isConsoleNoise(c.message)) return;
    console.log(`[${name}] ${c.message}`);
  });
  wc.on('render-process-gone', (e, d) => console.log(`[${name}] CRASH ${d.reason}`));
  wc.on('did-fail-load', (e, code, desc) => console.log(`[${name}] FAIL-LOAD ${code} ${desc}`));
  wc.on('preload-error', (e, p, err) => console.log(`[${name}] PRELOAD-ERR ${err}`));
}

/* app.quit() DOES NOT consider Node's process.exitCode: browser process
   It executes the normal closing sequence and exits with 0. That's why it says "RESULT: FAIL"
   Even a self test seemed successful in the shell and no automation was broken.
   it wouldn't catch the compilation.
   Solution: save the code, close normally with app.quit() (before-quit cleanup:
   broadcast server, OSC, Art-Net, audio capture), then will-quit
   Actually execute the code with app.exit() in the step 1. */
let pendingExitCode = 0;
function failAndQuit(code) {
  pendingExitCode = code;
  process.exitCode = code;
  restoreSmokeSettings();
  app.quit();
}
app.on('will-quit', () => {
  /* Exiting the registry BEFORE app.exit(): also a failed selftest
     must unregister it, or the user's copy will be "running self-test" for a while
     says. */
  stopInstanceRegistry();
  /* The file from the export that was interrupted when closing should also be gone. */
  flushPartialsSync(1500);
  if (pendingExitCode) app.exit(pendingExitCode);
});

const SETTINGS_PATH = path.join(app.getPath('userData'), 'settings.json');
let profileWriteBlocked = false;
/* The video decoding path must be selected without opening windows (see video-decode.js).
   When the panel changes the setting, the new value is valid only after restarting.
   The selection lives on in the Chromium key; No one read the return value, it is not kept. */
require('./video-decode').applyVideoDecodePolicy(app, SETTINGS_PATH);
/* The position of the floating window is kept separate: settings.json on each move
   Rewriting (with scene settings) would be unnecessary disk traffic. */
const FLOATING_BOUNDS_PATH = path.join(app.getPath('userData'), 'floating-window.json');
const LOGO_LIB_DIR = path.join(app.getPath('userData'), 'logo-library');
const MEDIA_LIB_DIR = path.join(app.getPath('userData'), 'media-library');
const LYRICS_LIB_DIR = path.join(app.getPath('userData'), 'lyrics-library');

/* SELF TEST SHOULD NOT TOUCH USER'S SETTINGS.

   The self test runs with the real user folder and from the panel's own path
   (`SVPanel.apply()` → update-config → saveSettings) dozens of attempts
   sending configuration: a test scene called `sc_test`, a
   seconds Auto VJ, dynamic theme, Spout, OpenRGB... Measured:
   settings.json factory after two runs with `--smoke-export` added
   settings plus these trial values — below the user's
   Its layer, eight scenes, and effects chain were gone. Which step is the last?
   Instead of chasing what you write, the rule is in one place: the file is read at startup,
   It is written back exactly as it is at the close, and no writing will be accepted from that moment on.
   It is not done. */
const SMOKE_SETTINGS = SMOKE && fs.existsSync(SETTINGS_PATH) ? fs.readFileSync(SETTINGS_PATH) : null;
let settingsFrozen = false;
function restoreSmokeSettings() {
  if (!SMOKE || settingsFrozen) return;
  settingsFrozen = true;
  if (!SMOKE_SETTINGS) return;
  try {
    fs.writeFileSync(SETTINGS_PATH, SMOKE_SETTINGS);
  } catch (e) {
    console.error('[SMOKE] Could not restore settings:', e);
  }
}

// ----------------------------------------------------------------------------
// Setting persistence
// ----------------------------------------------------------------------------
function loadSettings() {
  /* Disk is 300ms behind last change when merging record (#621)
     can stay; reading the file (newly opened window, `get-settings`)
     It prints the pending record first so that it sees the same content as before. */
  if (saveQueued) flushSettings();
  try {
    /* The resolution is in SettingsGuard.parse, because in conflict "resetting the settings on disk"
       "upload" also reads the same way. Extracting BOM: file is a text
       when opened and saved in editor (Notepad adds it by default)
       JSON.parse would fire and the user would silently lose all their settings. old
       it also decodes the format (source: string -> sources: [string]). */
    return phaseConfig.strip(importPolicy.validateObject(SettingsGuard.parse(fileBroker.read(SETTINGS_PATH, undefined, importPolicy.LIMITS.json))));
  } catch {
    if (fs.existsSync(SETTINGS_PATH)) profileWriteBlocked = true;
    return null;
  }
}

/* COMBINING RECORD (#621). Every 55ms while dragging panel slider
   sending the configuration and reloading the file SIMULTANEOUSLY with each send
   It said: Each write main process in an actual 842 KB settings file
   It was locking ~15-20 ms (measured: p95 0.4 → 15 ms round trip). sound frames
   Since it goes to windows from the main process, this lock is considered as image locking.
   it reflects. The last configuration is now held and a message is created in SAVE_DELAY_MS.
   times written; Pending is written at shutdown (see shutdownCleanup).
   There is also a write in SAVE_DELAY_MS during dragging (in real setting
   ~640KB JSON) was crashing the main process every 300ms (#695).
   The spelling is now SAVE_DELAY_MS after the last change, but pending first
   no later than SAVE_MAX_WAIT_MS after the change. */
const SAVE_DELAY_MS = 300;
const SAVE_MAX_WAIT_MS = 2000;
let saveTimer = null;
let saveQueued = null;
let saveFirstAt = 0;

function saveSettings(config) {
  if (settingsFrozen) return;
  saveQueued = config;
  const now = Date.now();
  if (saveTimer) clearTimeout(saveTimer);
  else saveFirstAt = now;
  const wait = Math.max(0, Math.min(SAVE_DELAY_MS, saveFirstAt + SAVE_MAX_WAIT_MS - now));
  saveTimer = setTimeout(flushSettings, wait);
}

// The pending record is discarded: if the file on the disk is loaded, the old version will not be overwritten
function dropQueuedSave() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  saveQueued = null;
}

function flushSettings() {
  const config = saveQueued;
  dropQueuedSave();
  // If the self test settings wrote back the pending record should not crush it
  if (!config || settingsFrozen) return;
  const text = JSON.stringify(config, null, 2);
  /* If someone else has changed the file since this copy was last left over
     UNWRITE (#564): configuration remains in memory, user is prompted. */
  if (settingsGuardOn) {
    if (!settingsConflict && settingsGuard.changed() === true) raiseSettingsConflict();
    if (settingsConflict) {
      pendingSettings = text;
      return;
    }
  }
  writeSettingsText(text);
}

function writeSettingsText(text) {
  if (profileWriteBlocked) { notifyAdmin('main-fault', { message: 'Исходный профиль не прошёл проверку. Он сохранён без перезаписи; восстановите его перед сохранением настроек.', count: 1 }); return false; }
  try {
    fs.writeFileSync(SETTINGS_PATH, text, 'utf-8');
    if (settingsGuardOn) settingsGuard.remember(text);
    return true;
  } catch (e) {
    console.error('Could not save settings:', e);
    return false;
  }
}

// ----------------------------------------------------------------------------
// Duplicates using the same settings folder (#564)
//
// Development, installed and portable assemblies in a single user folder
// sharing and neither expected the other: with two copies open, the last one wrote
// They both won, it didn't matter. Three parts:
// - ask at startup if another copy is running (checkOtherCopies);
// - show other copies in the panel while running (registry, instances.js);
// - overwrite if someone else has changed settings.json (settings-guard.js).
// The third includes older versions and those who manually edited the file; they
// It doesn't write to the registry at all.
// ----------------------------------------------------------------------------
const INSTANCES_DIR = path.join(app.getPath('userData'), 'instances');
const INSTANCE_KIND = instances.kindOf(process.env, app.isPackaged);
const selfInstance = {
  pid: process.pid,
  version: app.getVersion(),
  kind: INSTANCE_KIND,
  role: SMOKE ? 'selftest' : SHOTS ? 'screenshots' : 'app',
  exe: instances.exeFor(INSTANCE_KIND, { env: process.env, appPath: app.getAppPath(), execPath: process.execPath }),
  startedAt: Date.now(),
};
/* Registry check once per second: for focus request. To refresh the record and
   reading others every four audits, file keeper every two audits. */
const INSTANCE_TICK_MS = 1000;
let instanceTimer = null;
let instanceTicks = 0;
let otherInstances = [];
let otherInstancesSig = '';

const settingsGuard = new SettingsGuard(SETTINGS_PATH);
let settingsGuardOn = false; // off in automation — self-test has its own rule
let settingsConflict = null; // { since } — not written to file while in progress
let pendingSettings = null; // last configuration (text) that could not be written while the conflict was in progress

function instanceStatus() {
  const pub = (o) => ({ pid: o.pid, version: o.version, kind: o.kind, role: o.role, exe: o.exe, startedAt: o.startedAt });
  return {
    self: pub(selfInstance),
    others: otherInstances.map(pub),
    conflict: settingsConflict ? { since: settingsConflict.since } : null,
  };
}

function notifyInstanceStatus() {
  notifyAdmin('instance-status', instanceStatus());
}

function raiseSettingsConflict() {
  if (settingsConflict) return;
  settingsConflict = { since: Date.now() };
  console.warn('[settings] settings.json changed outside this instance; refusing overwrite');
  notifyInstanceStatus();
}

function pollSettingsGuard() {
  if (!settingsGuardOn) return;
  const changed = settingsGuard.changed();
  if (changed === null) return; // currently unreadable, next inspection decides
  if (changed && !settingsConflict) {
    raiseSettingsConflict();
  } else if (!changed && settingsConflict) {
    /* The file is returned to the state this copy left it in — i.e. when closing the selftest
       wrote back the same content. The conflict ended on its own; waiting
       If there is any change, it will be written now. */
    settingsConflict = null;
    if (pendingSettings != null) {
      const text = pendingSettings;
      pendingSettings = null;
      writeSettingsText(text);
    }
    notifyInstanceStatus();
  }
}

/* If another copy said "switch to working copy", bring the panel to the front. Windows
   may not allow a background process to take the window to the front;
   The short-term "always on top" is a known way to overcome this restriction. */
function takeFocusRequest() {
  const file = path.join(INSTANCES_DIR, process.pid + '.focus');
  if (!fs.existsSync(file)) return;
  try { fs.unlinkSync(file); } catch { /* someone else deleted it */ }
  if (!adminWin || adminWin.isDestroyed()) return;
  if (adminWin.isMinimized()) adminWin.restore();
  adminWin.show();
  adminWin.setAlwaysOnTop(true);
  adminWin.focus();
  adminWin.setAlwaysOnTop(false);
}

function instanceTick() {
  const n = instanceTicks++;
  if (selfInstance.role === 'app') takeFocusRequest();
  if (n % 4 === 0) {
    selfInstance.updatedAt = Date.now();
    selfInstance.locale = appLocale();
    instances.write(INSTANCES_DIR, selfInstance);
    const others = instances.live(INSTANCES_DIR, { selfPid: process.pid });
    const sig = instances.signature(others);
    if (sig !== otherInstancesSig) {
      otherInstancesSig = sig;
      otherInstances = others;
      if (SMOKE && others.length) {
        console.log('[SMOKE] Another instance uses this settings directory: ' +
          others.map((o) => o.role + ' ' + o.kind + ' v' + o.version + ' pid ' + o.pid).join(', '));
      }
      notifyInstanceStatus();
    }
  }
  if (n % 2 === 0) pollSettingsGuard();
}

function startInstanceRegistry() {
  if (instanceTimer) return;
  instanceTick();
  instanceTimer = setInterval(instanceTick, INSTANCE_TICK_MS);
}

function stopInstanceRegistry() {
  if (instanceTimer) {
    clearInterval(instanceTimer);
    instanceTimer = null;
  }
  instances.remove(INSTANCES_DIR, process.pid);
  try { fs.unlinkSync(path.join(INSTANCES_DIR, process.pid + '.focus')); } catch { /* yoktu */ }
}

/* On startup: ask if another copy is open using the same folder.
   true — open this copy. false — the user has switched to the working copy, this copy
   is closing. Only APPLICATION copies are asked; a working self test is not asked,
   His writings are caught by the file guard. */
async function checkOtherCopies() {
  const running = instances.live(INSTANCES_DIR, { selfPid: process.pid }).filter((o) => o.role === 'app');
  if (!running.length) return true;
  /* Panel language has not yet been announced; The language of the working copy is the user's
     is the language it chooses (the two share the same browser storage). */
  if (!uiLocaleOverride && running[0].locale) uiLocaleOverride = running[0].locale;
  const kindName = (k) => (k === 'installed' ? trUi('installed', 'installed')
    : k === 'portable' ? trUi('portable', 'portable') : trUi('development', 'development'));
  const clock = (ms) => new Date(ms).toLocaleTimeString(appLocale() === 'ru' ? 'ru-RU' : 'en-GB', { hour: '2-digit', minute: '2-digit' });
  const lines = running.map((o) => '• ' + kindName(o.kind) + ' v' + o.version + ' — ' + trUi('started', 'started') + ' ' + clock(o.startedAt) + '\n  ' + o.exe);
  const choice = await dialog.showMessageBox({
    type: 'warning',
    title: trUi('Phase Visualizer is already running', 'Phase Visualizer is already running'),
    message: trUi('Another copy of the application is running.', 'Another copy of the application is running.'),
    detail: lines.join('\n') + '\n\n' + trUi(
      'Both copies use the same settings folder, and settings saved by one overwrite the other’s. If you open this copy anyway, it will not write over the settings file when someone else has changed it, and will ask you instead.',
      'Both copies use the same settings folder, and settings saved by one overwrite the other’s. If you open this copy anyway, it will not write over the settings file when someone else has changed it, and will ask you instead.'
    ),
    buttons: [trUi('Switch to the Running Copy', 'Switch to the Running Copy'), trUi('Open Anyway', 'Open Anyway')],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  if (choice.response === 1) return true;
  /* If multiple copies are open, the oldest comes first: that is the "working copy". */
  try {
    fs.writeFileSync(path.join(INSTANCES_DIR, running[0].pid + '.focus'), String(process.pid), 'utf8');
  } catch { /* This copy closes even if the focus request does not go away */ }
  app.quit();
  return false;
}

// ----------------------------------------------------------------------------
// Display list
// ----------------------------------------------------------------------------
function getDisplayList() {
  const displays = screen.getAllDisplays();
  const primary = screen.getPrimaryDisplay();
  return displays.map((d, i) => ({
    id: d.id,
    index: i,
    label: `${trUi('Display', 'Display')} ${i + 1}` + (d.id === primary.id ? trUi(' (Primary)', ' (Primary)') : ''),
    bounds: d.bounds,
    size: d.size,
    scaleFactor: d.scaleFactor,
    // The "Sync to Screen" option of the frame rate setting shows this
    refreshRate: Math.round(d.displayFrequency || 0),
    isPrimary: d.id === primary.id,
    isInternal: d.internal,
  }));
}

// ----------------------------------------------------------------------------
// Pencereler
// ----------------------------------------------------------------------------
if (process.platform === 'win32') {
  app.setAppUserModelId('com.dmtrxefmv.phasevisualizer');
}

let forceQuitApp = false;
let isConfirmingClose = false;

ipcMain.on('confirm-close-approved', () => {
  forceQuitApp = true;
  if (adminWin && !adminWin.isDestroyed()) adminWin.close();
  else app.quit();
});

async function confirmCloseIfNeeded(parentWin) {
  if (forceQuitApp || SMOKE) return true;
  const cfg = currentConfig || loadSettings();
  const confirmClose = !!(cfg && cfg.power && cfg.power.confirmClose);
  if (!confirmClose || !anyVisualizerOpen()) return true;
  if (isConfirmingClose) return false;
  isConfirmingClose = true;

  try {
    const win = (parentWin && !parentWin.isDestroyed()) ? parentWin : (adminWin && !adminWin.isDestroyed() ? adminWin : null);
    const boxOpts = {
      type: 'none', // The system does not play notification sounds during the scene.
      title: trUi('Close Application', 'Close Application'),
      message: trUi(
        'Are you sure you want to close the application while the visualizer is active?',
        'Are you sure you want to close the application while the visualizer is active?'
      ),
      detail: trUi(
        'Visualizer displays and the admin panel will be closed.',
        'Visualizer displays and the admin panel will be closed.'
      ),
      buttons: [
        trUi('Close Application', 'Close Application'),
        trUi('Cancel', 'Cancel'),
      ],
      defaultId: 1, // Cancel is the default focus in case of accidental presses
      cancelId: 1,
      noLink: true,
    };
    const choice = win ? await dialog.showMessageBox(win, boxOpts) : await dialog.showMessageBox(boxOpts);
    if (choice.response === 0) {
      forceQuitApp = true;
      return true;
    }
    return false;
  } finally {
    isConfirmingClose = false;
  }
}

function createAdminWindow() {
  const iconPath = path.join(__dirname, '..', '..', 'build', 'icon.ico');
  adminWin = new BrowserWindow({
    // For three-column layout (category rail + workspace + preview dock)
    // larger default window
    width: 1500,
    height: 940,
    /* Working area at 125% scale on 1366x768 screen ~1093x574: 680 smallest
       The height made the window extend beyond the screen. Panel 540 px image
       It can be used in the field (rails and sections slide within themselves). */
    minWidth: 1000,
    minHeight: 560,
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    title: trUi('Phase Visualizer — Admin Panel', 'Phase Visualizer — Admin Panel'),
    backgroundColor: '#0b0910',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload-admin.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      nodeIntegrationInWorker: false,
      /* This is because the visualizer is full screen and "always on top"
         It covers the window. Chromium includes timers and timers in implicit window
         stops requestAnimationFrame; clip with timeline
         His deck was standing right on stage. */
      backgroundThrottling: false,
    },
  });

  ipcMain.registerWindow(adminWin, 'admin', path.join(__dirname, '..', 'admin', 'index.html'));
  if(require('../../package.json').phaseLocalChannel)require('./phase-local-channel').confirmWindow(app,adminWin);
  adminWin.loadFile(path.join(__dirname, '..', 'admin', 'index.html'));
  attachSmoke(adminWin, 'ADMIN');

  if (process.argv.includes('--dev')) {
    adminWin.webContents.openDevTools({ mode: 'detach' });
  }

  adminWin.on('close', (e) => {
    if (forceQuitApp || SMOKE) return;
    const cfg = currentConfig || loadSettings();
    if (cfg?.power?.confirmClose && anyVisualizerOpen()) {
      e.preventDefault();
      if (adminWin.isMinimized()) adminWin.restore();
      adminWin.focus();
      adminWin.webContents.send('request-confirm-close');
    }
  });

  adminWin.on('closed', () => {
    adminWin = null;
    previewSubscribed = false; // panel is gone, preview frame stream also ends
    /* The panel is gone: so is the standing media session reading for him.
       syncNowPlaying restarts if the configuration already uses it. */
    adminWantsNowPlaying = false;
    syncNowPlaying();
    // Intentional: accident protection should not turn them back on
    closeVisualizer();
    /* Hidden helper windows should also close. If even one remains standing
       'window-all-closed' is NEVER triggered and the application is invisibly backgrounded.
       hangs in the background — detailed justification at the beginning of closeHelperWindows(). */
    closeHelperWindows();
  });
}

/* Visualization windows — one per screen.

   A map (screen id -> window) is kept instead of a single window: user
   When you select multiple screens, the visualization opens on all of them AT THE SAME TIME. sound
   frames and configuration go to all windows at once; all the same engine
   images remain synchronous because it operates.

   Show volume notification (frame driving Dynamic Lighting) only in FIRST window
   sends; If they all sent it, the lights would update as fast as the number of screens. */
function openWindows() {
  const out = [];
  for (const [id, win] of visualizerWins) {
    if (win && !win.isDestroyed()) out.push(win);
    else visualizerWins.delete(id);
  }
  /* The floating window does not belong to a screen but has the same configuration, sound
     It needs to get its frames and capture. Actions per screen
     (setBounds / fullscreen) does not touch the map as it navigates it separately. */
  if (floatingWin && !floatingWin.isDestroyed()) out.push(floatingWin);
  return out;
}

function anyVisualizerOpen() {
  return openWindows().length > 0;
}

// The window that will send the light/level notification (first opened)
function meterWindow() {
  const wins = openWindows();
  return wins.length ? wins[0] : null;
}

// Send message to all visualization windows
/* Do you want a transparent background? It is read when the window is created.
   The root flag or (when the stack is open) a background layer's own flag. */
function wantsTransparent() {
  const cfg = currentConfig || loadSettings();
  if (!cfg || !cfg.background) return false;
  if (cfg.background.type === 'transparent') return true;
  if (cfg.background.transparent) return true;
  const stack = cfg.layerStack;
  const stackOn = stack && typeof stack.enabled === 'boolean'
    ? stack.enabled
    : !!(cfg.layers && cfg.layers.length);
  if (stackOn && Array.isArray(cfg.layers)) {
    for (let i = 0; i < cfg.layers.length; i++) {
      const l = cfg.layers[i];
      if (l && l.kind === 'background' && l.enabled !== false && !l.muted
          && l.settings && l.settings.background && l.settings.background.transparent) {
        return true;
      }
    }
  }
  return false;
}

/* Cover (bounds + keep on top) taskbar in transparent full screen. Default
   false: workArea — the taskbar remains outside. */
function wantsCoverTaskbar() {
  if (!wantsTransparent()) return false;
  const cfg = currentConfig || loadSettings();
  return !!(cfg && cfg.background && cfg.background.coverTaskbar);
}

/* The rectangle where the visualizer window will sit.
   Transparent + coverTaskbar closed → workArea (except taskbar).
   Transparent + coverTaskbar open or opaque → bounds (full screen). */
function visualizerRect(display) {
  if (!display) return { x: 0, y: 0, width: 800, height: 600 };
  if (wantsTransparent() && !wantsCoverTaskbar()) {
    const wa = display.workArea;
    if (wa && wa.width > 0 && wa.height > 0) return wa;
  }
  return display.bounds;
}

function applyVisualizerRects() {
  const all = screen.getAllDisplays();
  for (const [id, win] of visualizerWins) {
    if (!win || win.isDestroyed()) continue;
    const display = all.find((d) => d.id === id) || screen.getPrimaryDisplay();
    const nb = visualizerRect(display);
    try {
      /* Skip equality check: after fullscreen/DPI/recreate, getBounds can look
         equal while the taskbar region was never applied. */
      win.setBounds(nb);
    } catch { /* ignore */ }
  }
}

/* coverTaskbar + transparency: raise above shell first (so Windows allows
   covering the taskbar), then apply bounds/workArea. Live on transparent or
   cover changes; also re-run after window recreate. */
function applyCoverTaskbarLive() {
  applyAlwaysOnTop();
  applyVisualizerRects();
}

/* Spout/Syphon GPU texture carries no alpha (black on receiver, CPU path also
   was dropping his bow). Transparency is off in the config leading up to the capture:
   The scene is printed opaque. The local window and OBS browser source remain transparent. */

/* Configuration to visualizer windows. Scene list and color
   Templates are only for the panel and the phone; scenes in a real setting
   half of the configuration (~330 KB) and per window on every send
   was being copied (#695). */
const RENDERER_OMIT = ['scenes', 'userPresets'];
function rendererConfig(cfg) {
  if (!cfg || typeof cfg !== 'object') return cfg;
  const out = Object.assign({}, cfg);
  for (const k of RENDERER_OMIT) delete out[k];
  return out;
}

/* Changing top-level keys. While dragging the slider, the entire panel
   It just sends these instead of configuration (patch-config). */
function pickKeys(cfg, keys, omit) {
  const out = {};
  let n = 0;
  for (const k of keys) {
    if (omit && omit.indexOf(k) >= 0) continue;
    if (!Object.prototype.hasOwnProperty.call(cfg, k)) continue;
    out[k] = cfg[k];
    n++;
  }
  return n ? out : null;
}

function sendToVisualizers(channel, payload) {
  if (imports.defer(() => sendToVisualizers(channel, payload))) return;
  if (channel === 'config') payload = rendererConfig(payload);
  for (const win of openWindows()) win.webContents.send(channel, payload);
  /* Spout/Syphon window is invisible and NOT in visualizerWins
     (that belongs to the screens). But same configuration and same sound
     It needs to frame it or it will broadcast a freeze frame. */
}

// Resolve requested screen IDs. Empty or unknown selection returns empty;
// Dropping to the primary screen was turning back to no boxes being selected in the panel.
function resolveDisplayIds(input) {
  const all = screen.getAllDisplays();
  if (input == null || input === '') return [];
  const raw = Array.isArray(input) ? input : [input];
  const wanted = [];
  for (const id of raw) {
    const n = Number(id);
    if (!all.some((d) => d.id === n)) continue;
    if (wanted.indexOf(n) === -1) wanted.push(n);
  }
  return wanted;
}

function createVisualizerWindow(display) {
  const iconPath = path.join(__dirname, '..', '..', 'build', 'icon.ico');
  const b = visualizerRect(display);
  const see = wantsTransparent();
  /* Transparency has to be determined WHEN the window ARISES; Electron later
     Does not allow changing. When the setting is changed, windows is reinstalled.

     Windows + fullscreen: DWM per-pixel alpha fullscreen (exclusive /
     fullscreen) does not work in windows, transparent areas remain BLACK. OBS/web
     Since the layer is the browser source, the problem does not appear there. transparent
     The mode uses a frameless window that fills the screen instead of full screen.
     Electron document: resizable in transparent window can also corrupt. */
  const opts = {
    x: b.x,
    y: b.y,
    width: b.width,
    height: b.height,
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    frame: false,
    transparent: see,
    backgroundColor: see ? '#00000000' : '#000000',
    show: true,
    fullscreen: !see,
    fullscreenable: !see,
    skipTaskbar: false,
    hasShadow: !see,
    title: trUi('Visualization', 'Visualization'),
    webPreferences: {
      preload: path.join(__dirname, 'preload-visualizer.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      nodeIntegrationInWorker: false,
      backgroundThrottling: false, // Keep it fluid in the background
      // Projection mapping is stored per screen; which window
      // must know it's on the screen
      additionalArguments: ['--sv-display-id=' + display.id],
    },
  };
  if (see) {
    opts.resizable = false;
    if (process.platform === 'win32') opts.thickFrame = false;
  }
  const win = new BrowserWindow(opts);
  ipcMain.registerWindow(win, 'visualizer', path.join(__dirname, '..', 'visualizer', 'index.html'));
  visualizerWins.set(display.id, win);
  notifyVisualizerStatus();

  win.loadFile(path.join(__dirname, '..', 'visualizer', 'index.html'));
  attachSmoke(win, 'VIS');

  /* White flash: show:false + show() Electron error.

     electron/electron#45774 — On Windows 11, 28.x through 34.x
     versions, the FIRST show() call of a hidden window is white
     it shines Subsequent show/hide cycles are clear. This project 33.4.11
     using it and the error was closed as "not planned"; so in this version
     There will be no correction coming from upstream.

     Follow the other way from Electron's own documentation: open the window
     Opening directly with the background color, WITHOUT HIDING it. window first
     From the frame onwards it appears with backgroundColor, i.e. black, and the scene
     When it is ready, it is drawn on it. show:false -> show() pass never
     Since there is no error, the trigger of the error is eliminated.

     setBounds/setFullScreen is NOT called at the time of display: the window is already
     right at the borders of the screen and is born full screen. These later
     Calling it caused the window to momentarily extend off the screen. */
  /* On transparent windows Windows may clamp birth bounds to workArea;
     setBounds again after alwaysOnTop so coverTaskbar sticks. */
  applyAlwaysOnTop();
  if (see) {
    try { win.setBounds(visualizerRect(display)); } catch { /* ignore */ }
  }

  // Reimpose stay on top when focus is lost (when another application comes to the fore)
  win.on('blur', () => {
    if (wantsRaiseAboveShell()) raiseVisualizer();
  });

  // Once the window loads, set the audio capture to the desired state. Panel preview
  // If capture is already in progress, it will not restart.
  win.webContents.on('did-finish-load', () => {
    syncCapture();
    notifyVisualizerStatus();
    // Give the newly opened window the current configuration (match the others)
    if (currentConfig) win.webContents.send('config', rendererConfig(currentConfig));
    /* The showtime anchor must also go immediately: a screen that opens later,
       It would think the playhead was 0 until the next state change. */
    if (showClockAnchor) win.webContents.send('show-clock', showClockAnchor);
    ensureLyricsClock();
    if (lyricsClockAnchor) win.webContents.send('lyrics-clock', lyricsClockAnchor);
    /* Send the current track immediately. The source may update its position only every ten seconds; waiting would leave a newly opened output empty. */
    if (mediaSession.current().has) win.webContents.send('now-playing', mediaSession.current());
    win.webContents.send('lyrics-lib', lyricsSnapshot());
  });

  /* ESC closes the visualization on all screens: the user
     may not be able to reach the window easily.

     When the accident protection locks the ESC, it is activated by the system for emergency exit.
     An unreserved idle combination is required. on Windows
     Since Ctrl+Shift+Esc is reserved directly for the Task Manager, the operating system
     Ctrl+Shift+Q (or Ctrl+Shift+Alt+Q) and Ctrl+Shift+Backspace which it doesn't capture
     is used. For backward compatibility, Ctrl+Alt+Shift+Esc is also supported.

     This listener is connected to the window (before-input-event), NOT globalShortcut. */
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;

    const key = (input.key || '').toLowerCase();
    const isEsc = key === 'escape';
    const isQ = key === 'q';
    const isBackspace = key === 'backspace';

    const isRescue =
      (isQ && input.control && input.shift) ||
      (isBackspace && input.control && input.shift) ||
      (isEsc && input.control && input.alt && input.shift);

    if (isRescue) {
      event.preventDefault();
      closeVisualizer();
      return;
    }

    /* F11: between full screen and window. Electron's own shortcut, location
       when taking an unlocked (non-sizable) window to full screen.
       It wasn't covering: 1294×983 remained on a 1280×1024 screen (#695). full
       the lock is removed before entering the screen; when you turn to the window
       Reapplies leave-full-screen. Transparent window cannot be full screen. */
    if (key === 'f11' && !input.control && !input.alt && !input.meta && !input.shift
        && win.isFullScreenable()) {
      event.preventDefault();
      if (win.isFullScreen()) {
        win.setFullScreen(false);
      } else {
        try { win.setResizable(true); } catch { /* Ignore cleanup failure. */ }
        try { win.setMovable(true); } catch { /* Ignore cleanup failure. */ }
        win.setFullScreen(true);
      }
      return;
    }

    if (isEsc) {
      if (escapeLocked()) {
        event.preventDefault();
        notifyAdmin('protection-blocked', null);
        return;
      }
      closeVisualizer();
    }
  });

  /* F11 chrome: only after leave-full-screen (armed). congenital
     When in fullscreen, isFullScreen does not show the half bar; in enter
     always hide. PiP setting / config push should not trigger flash.

     At leave-full-screen Electron sometimes still has isFullScreen()=true
     returns; then the bar will not open and only then applyGeometryLockAll
     It would be fixed with (e.g. PiP setting). Arm immediately with forceWindowed. */
  win._svChromeArmed = false;
  const syncChrome = (opts) => applyGeometryLockToWin(win, opts);
  win.on('enter-full-screen', () => {
    win._svChromeArmed = false;
    syncChrome({ forceFullscreen: true });
  });
  win.on('leave-full-screen', () => {
    win._svChromeArmed = true;
    syncChrome({ forceWindowed: true });
    setTimeout(() => {
      if (!win.isDestroyed() && win._svChromeArmed) syncChrome({ forceWindowed: true });
      fitWindowedToWorkArea(win);
    }, 0);
  });
  win.webContents.on('did-finish-load', () => {
    /* First frame: hidden. When windowed with F11, it opens leave-full-screen.
       However, if no F11 has been done yet, disarm - so that reload does not disrupt the arm. */
    if (win._svChromeArmed !== true) {
      win._svChromeArmed = false;
      setTimeout(() => syncChrome(), 0);
    } else {
      setTimeout(() => syncChrome({ forceWindowed: true }), 0);
    }
  });

  watchKeepAwake(win);
  win.on('closed', () => {
    visualizerWins.delete(display.id);
    // Was the closure intentional? closeVisualizer() already flags this;
    // If there is no sign, the closing is due to a crash or Alt+F4.
    const intentional = intentionalCloses.delete(display.id);
    if (!anyVisualizerOpen() && onTopTimer) {
      clearInterval(onTopTimer);
      onTopTimer = null;
    }
    // If the panel preview or OBS still requests frames, the capture continues uninterrupted.
    syncCapture();
    notifyVisualizerStatus();
    if (!intentional) recoverVisualizer(display.id);
  });

  return win;
}

function floatingIsOpen() {
  return !!(floatingWin && !floatingWin.isDestroyed());
}

/* Keep the screen awake. Chromium doesn't keep the screen awake for canvas drawing:
   power plan screen if no one touches the mouse while visualization is on
   fades out, exit fades out mid-show (#695). a visible
   when the output window (per-screen window or floating window) is open
   'prevent-display-sleep' is kept; hidden Spout window and export
   does not count. Electron provides this on Windows, macOS and Linux. From settings
   can be turned off (power.keepAwake, default on). */
let keepAwakeId = null;
function wantsKeepAwake() {
  const p = currentConfig && currentConfig.power;
  if (p && p.keepAwake === false) return false;
  return openWindows().some((w) => w.isVisible() && !w.isMinimized());
}
function syncKeepAwake() {
  const want = !quitting && wantsKeepAwake();
  const held = keepAwakeId != null && powerSaveBlocker.isStarted(keepAwakeId);
  if (want && !held) {
    try { keepAwakeId = powerSaveBlocker.start('prevent-display-sleep'); } catch { keepAwakeId = null; }
  } else if (!want && keepAwakeId != null) {
    try { if (powerSaveBlocker.isStarted(keepAwakeId)) powerSaveBlocker.stop(keepAwakeId); } catch { /* left */ }
    keepAwakeId = null;
  }
}
/* The minimized or hidden window should not capture the screen.
   Events unreliable: Windows when full screen window is opened back
   It doesn't give 'restore', only 'focus' comes; situation a little after the incident
   updating. Evaluation is done shortly after the event, and also
   every 30 seconds when the window is open (screen off times in minutes). */
function watchKeepAwake(win) {
  const later = () => setTimeout(syncKeepAwake, 100);
  for (const ev of ['show', 'hide', 'minimize', 'restore', 'focus']) win.on(ev, later);
  const tick = setInterval(syncKeepAwake, 30000);
  if (tick.unref) tick.unref();
  win.on('closed', () => clearInterval(tick));
}

function notifyVisualizerStatus() {
  syncKeepAwake();
  const ids = Array.from(visualizerWins.keys());
  notifyAdmin('visualizer-status', {
    open: ids.length > 0 || floatingIsOpen(),
    displayIds: ids,
    displayId: ids.length ? ids[0] : null, // legacy domain (backwards compatibility)
    floating: floatingIsOpen(),
  });
}

function openVisualizer(displayIds) {
  if (anyVisualizerOpen()) armLyricsOnOutput();
  const wanted = resolveDisplayIds(displayIds);
  const all = screen.getAllDisplays();

  /* Close windows on screens that are no longer selected. This user
     decision, hence INTENTIONAL: crash if not via closeVisualizer()
     protection would immediately turn the screen back on and the selection would become unchangeable. */
  for (const id of Array.from(visualizerWins.keys())) {
    if (wanted.indexOf(id) === -1) closeVisualizer(id);
  }

  for (const id of wanted) {
    const display = all.find((d) => d.id === id) || screen.getPrimaryDisplay();
    const existing = visualizerWins.get(id);
    if (existing && !existing.isDestroyed()) {
      // Reseat existing window (resolution may have changed)
      /* Only place it if it's actually on the wrong screen. One in the right place
         Applying setBounds/setFullScreen to the window will move it off screen for a moment.
         causing it to overflow. */
      const nb = visualizerRect(display);
      const cur = existing.getBounds();
      if (cur.x !== nb.x || cur.y !== nb.y || cur.width !== nb.width || cur.height !== nb.height) {
        existing.setBounds(nb);
        if (!wantsTransparent() && !existing.isFullScreen()) existing.setFullScreen(true);
      }
      existing.show();
    } else {
      createVisualizerWindow(display);
    }
  }

  notifyVisualizerStatus();
}

// Decode selected audio sources from the configuration (new "sources" array or old
// single "source" field supported)
function configuredSources() {
  const audio = currentConfig && currentConfig.audio;
  if (audio && Array.isArray(audio.sources) && audio.sources.length > 0) return audio.sources;
  if (audio && audio.source) return [audio.source];
  return ['default'];
}

// Anyone want to catch up? Visualizer window, live in panel
// A browser source (OBS) connected to the preview or broadcast server. None
// otherwise the capture is stopped.
//
// The OBS layer must be counted here: the user opens the visualizer window
// can only use browser resource without opening it at all — capture in that case
// If it didn't start, a still scene would appear in OBS.

// Start capture of the selected audio source(s); frames to both the visualizer.
// and push to admin panel preview (if requested)
/* Strike as soon as the capture frame arrives. The sensor in the drawing square,
   file stops playing; While the local square flows, that road becomes silent. */

function captureWanted() { return !SHOTS && (anyVisualizerOpen() || previewSubscribed); }

function startVisualizerCapture() {
  const sources = configuredSources();
  lastCaptureSource = sources;
  nativeAudio.startCapture(
    sources,
    (frame) => {
      if (SMOKE) {
        global.__smokeFrames = (global.__smokeFrames || 0) + 1;
        /* The square must carry both channels (#566). Left and right on a silent device
           may be the same; What is checked is that the channels EXIST on the line. */
        if (!(frame.left && frame.right && frame.left.length === 2048 && frame.right.length === 2048)) {
          global.__smokeMonoFrames = (global.__smokeMonoFrames || 0) + 1;
        }
      }
      sendToVisualizers('native-audio', frame);
      if (previewSubscribed) notifyAdmin('native-audio', frame);
      // OBS browser source and other web clients

    },
    (status) => {
      if (SMOKE) console.log('[AUDIO-STATUS] ' + JSON.stringify(status));
      if (status && status.type === 'started') armCaptureStable();
      if (status && status.type === 'exited') { disarmCaptureStable(); scheduleCaptureRestart(); }
      notifyAdmin('audio-source-status', status);
    }
  );
}

/* Restarts when the capture assistant quits unexpectedly:
   1, 2, 5, 10 seconds apart, as long as the request continues. Because the source list does not change
   syncCapture did not notice this; audio was permanently cut out (#695). */
const CAPTURE_RETRY_MS = [1000, 2000, 5000, 10000];
let captureRetry = 0;
let captureRetryTimer = null;
/* Standby resets after the capture has been standing for a period of time. 'started'
   Resetting as soon as it arrives, a device that keeps falling and falling off every ~4 seconds
   (guard 3 sec + 1 sec) was resetting; The wait was not long at all. */
const CAPTURE_STABLE_MS = 15000;
let captureStableTimer = null;
function armCaptureStable() {
  disarmCaptureStable();
  captureStableTimer = setTimeout(() => { captureStableTimer = null; captureRetry = 0; }, CAPTURE_STABLE_MS);
  if (captureStableTimer.unref) captureStableTimer.unref();
}
function disarmCaptureStable() {
  if (captureStableTimer) { clearTimeout(captureStableTimer); captureStableTimer = null; }
}
function scheduleCaptureRestart() {
  lastCaptureSource = null;
  if (captureRetryTimer) return;
  const wait = CAPTURE_RETRY_MS[Math.min(captureRetry, CAPTURE_RETRY_MS.length - 1)];
  captureRetry += 1;
  captureRetryTimer = setTimeout(() => {
    captureRetryTimer = null;
    if (captureWanted()) syncCapture();
  }, wait);
  if (captureRetryTimer.unref) captureRetryTimer.unref();
}

// Set the capture to the desired state (stop if there is no requester, if the source has changed
// reboot).
function syncCapture() {
  const current = Array.isArray(lastCaptureSource) ? lastCaptureSource : null;
  if (!captureWanted()) {
    // Don't touch if it's already stopped (since it's called every time the configuration changes)
    if (current) {
      nativeAudio.stopCapture();
      lastCaptureSource = null;
    }
    return;
  }
  const wanted = configuredSources();
  if (current && JSON.stringify(current) === JSON.stringify(wanted)) return;
  startVisualizerCapture();
}

// If displayId is given, it turns off only the one on that screen; if not, it turns off all of them.
// ----------------------------------------------------------------------------
// accident protection
//
// If the visualization window closes unexpectedly (crash,
// Alt+F4, driver reset) will instantly power back on. Default OFF: live
// This is the desired behavior in use, but when trying it on the desktop the window
// The user must still be able to close the window.
//
// There are two separate keys; the second only makes sense when the first is on:
// power.protect -> closed window opens again
// power.protectNoEscape -> ESC no longer shuts down
// ----------------------------------------------------------------------------

/* Closures marked with closeVisualizer() are intentional and will not be recovered. */
const intentionalCloses = new Set();

/* Last recovery times per screen. A collapsed window forever
   Turning it back up locks the machine; That's why the window keeps dying
   In this case, it is abandoned and reported to the panel. */
const recoveryTimes = new Map();
const RECOVERY_WINDOW_MS = 10000;
const RECOVERY_MAX = 4;
let quitting = false;

function protectionOn() {
  return !!(currentConfig && currentConfig.power && currentConfig.power.protect);
}

/* ESC is only disabled when the protection is ON and the lock is also requested.
   This setting alone has no effect when protection is off: otherwise
   the user could not turn off the protection and understand why the ESC was not working. */
function escapeLocked() {
  return protectionOn() && !!currentConfig.power.protectNoEscape;
}

function recoverVisualizer(displayId) {
  if (!protectionOn() || quitting) return;

  const now = Date.now();
  const hits = (recoveryTimes.get(displayId) || []).filter((t) => now - t < RECOVERY_WINDOW_MS);
  if (hits.length >= RECOVERY_MAX) {
    // As soon as the window opens, it dies again. Break the loop and tell the user.
    recoveryTimes.delete(displayId);
    notifyAdmin('protection-gave-up', displayId);
    return;
  }
  hits.push(now);
  recoveryTimes.set(displayId, hits);

  setTimeout(() => {
    if (!protectionOn() || quitting) return;
    if (visualizerWins.has(displayId)) {
      notifyVisualizerStatus();
      return;
    }
    // The display may be unplugged; Do not try to open a window on a screen that does not exist.
    const display = screen.getAllDisplays().find((d) => d.id === displayId);
    if (!display) {
      notifyVisualizerStatus();
      return;
    }
    try {
      createVisualizerWindow(display);
      notifyVisualizerStatus();
      notifyAdmin('protection-recovered', displayId);
    } catch (e) {
      console.error('[recovery] Could not reopen window:', e && e.message);
      notifyVisualizerStatus();
    }
  }, 200);
}

/* INTENTIONAL shutdown from panel, remote control or ESC.
   The crash protection only restores unmarked closures; otherwise
   the "Close" button in the interface would become useless. */
function closeVisualizer(displayId) {
  if (displayId != null) {
    const id = Number(displayId);
    const win = visualizerWins.get(id);
    if (win && !win.isDestroyed()) {
      intentionalCloses.add(id);
      win.close();
    }
    return;
  }
  for (const [id, win] of Array.from(visualizerWins)) {
    if (win && !win.isDestroyed()) {
      intentionalCloses.add(id);
      win.close();
    }
  }
  /* Close in the panel also closes the floating window: only when PiP is open
     The button becomes active, but since there is no screen window, nothing happens.
     It wasn't happening. */
  closeFloatingWindow();
}

/* Closes auxiliary windows that are NOT visible to the user.

   Why it's needed: Electron's 'window-all-closed' event also supports hidden windows
   counts. As long as a single window with show:false remains standing, the event will never occur.
   is not triggered, so app.quit() is not called, before-quit cleanup
   does not run and the application lives in the background with no visible window
   continues; the user needs to end it from Task Manager.
   Empirically verified: event is triggered when there is no incognito window, a single
   It does not trigger when there is an incognito window.

   There are two hidden windows:
   - Spout/Syphon sharing: occurs at OPENING if the setting is registered (syncTextureShare),
     In other words, a trap is set without the user doing anything. in v3.1.3
     This was the cause of the reported "I closed it but it remains open in the background" error.
   - Export render window: normally finalizeExport() destroys it, but
     If the panel is closed while the export is in progress, it will be left behind and give the same result.
   - MilkDrop thumbnail window (#575): closes itself when idle,
     but if the panel was closed while drawing was in progress, it would remain standing.

   The show ends when the panel closes — closeVisualizer() is also called in the same place —
   so there is no reason for them to survive. */
function closeHelperWindows() {
  /* Properly ends incomplete export: kills ffmpeg, closes window
     destroys, deletes half file. If there is no export, it returns silently. */
  finalizeExport('cancelled');
  closeThumbWin();
}

// ----------------------------------------------------------------------------
// "Always on top" — visualization window
//
// setAlwaysOnTop alone is not enough: another application will be highlighted in full screen.
// When it comes out, Windows can move the window to the back. So window focus
// loses and the top level is reapplied at regular intervals.
// ----------------------------------------------------------------------------
let onTopTimer = null;

function wantsAlwaysOnTop() {
  return !!(currentConfig && currentConfig.power && currentConfig.power.alwaysOnTop);
}

/* Always on top OR transparent coverTaskbar: stay on top of the taskbar. */
function wantsRaiseAboveShell() {
  return wantsAlwaysOnTop() || wantsCoverTaskbar();
}

function raiseVisualizer() {
  for (const win of openWindows()) {
    if (win === floatingWin) continue;
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setVisibleOnAllWorkspaces(true);
    win.moveTop();
  }
  /* The floating window maintains its alwaysOnTop. */
  if (floatingIsOpen()) {
    try {
      floatingWin.setAlwaysOnTop(true, 'screen-saver');
      floatingWin.setVisibleOnAllWorkspaces(true);
    } catch { /* Ignore cleanup failure. */ }
  }
}

function applyAlwaysOnTop() {
  if (onTopTimer) {
    clearInterval(onTopTimer);
    onTopTimer = null;
  }
  if (!anyVisualizerOpen()) return;

  if (!wantsRaiseAboveShell()) {
    for (const win of openWindows()) {
      if (win === floatingWin) continue;
      win.setAlwaysOnTop(false);
      win.setVisibleOnAllWorkspaces(false);
    }
    return;
  }
  raiseVisualizer();
  // Undo if another app intervenes
  onTopTimer = setInterval(() => {
    if (!anyVisualizerOpen()) {
      clearInterval(onTopTimer);
      onTopTimer = null;
      return;
    }
    if (!wantsRaiseAboveShell()) return;
    const needsRaise = openWindows().some((w) => w !== floatingWin && !w.isAlwaysOnTop());
    if (needsRaise) raiseVisualizer();
    else for (const win of openWindows()) {
      if (win === floatingWin) continue;
      win.moveTop();
    }
  }, 1200);
}

function notifyAdmin(channel, payload) {
  if (imports.defer(() => notifyAdmin(channel, payload))) return;
  if (adminWin && !adminWin.isDestroyed()) {
    adminWin.webContents.send(channel, payload);
  }
}

// ----------------------------------------------------------------------------
// Phase-owned manual updater. Missing production trust fails closed before network access.
const phaseUpdates = (require('../../package.json').phaseLocalChannel
  ? require('./phase-local-channel') : require('./phase-updates')).create({app,notify:notifyAdmin,shell});
async function downloadUpdate() { return phaseUpdates.download(); }
function installUpdateNow() { return phaseUpdates.install(); }
for (const action of ['state', 'check', 'download', 'install', 'open']) {
  ipcMain.handle('updates:' + action, () => phaseUpdates[action]());
}
ipcMain.handle('updates:skip', () => phaseUpdates.cancel());

// ----------------------------------------------------------------------------
// IPC
// ----------------------------------------------------------------------------
ipcMain.handle('get-displays', () => getDisplayList());
ipcMain.handle('app:information', () => require('./phase-information').information(app));
ipcMain.handle('app:open-information', async (_e, target) => {
  try {
    if (target === 'project') await shell.openExternal('https://github.com/DMTRXEFMV/Phase-Visualizer-Windows');
    else { const error=await shell.openPath(app.getPath('userData')); if(error)return {ok:false,error:'Не удалось открыть папку данных.'}; }
    return {ok:true};
  } catch { return {ok:false,error:'Не удалось открыть выбранный раздел.'}; }
});

// All audio devices (output + input/microphone) and detailed diagnostics
ipcMain.handle('get-output-devices', () => nativeAudio.listDevices());

/* Audio capture per application. List INSTANT: which app's audio session
   It's constantly changing, so it's not cached. */
ipcMain.handle('app-audio:list', () => {
  try { return appCapture.list(); } catch (_) { return []; }
});
ipcMain.handle('app-audio:status', () => {
  try { return appCapture.availability(); } catch (e) {
    return { available: false, code: 'ERROR', message: (e && e.message) || String(e) };
  }
});
ipcMain.handle('diagnose-audio', () => nativeAudio.diagnoseAudio());

// Phase: diagnostics never install software or alter the host.
ipcMain.handle('repair-audio', async () => ({
  ok: false,
  repaired: false,
  requiresManualAction: false,
  code: 'AUDIO_REPAIR_DISABLED',
  message: 'Автоматическая установка аудиокомпонентов отключена. Безопасная диагностика будет доступна после подготовки аудиосервиса.',
}));

ipcMain.handle('get-settings', () => loadSettings());

// ----------------------------------------------------------------------------
// Floating/picture-in-picture window
//
// Same visualizer/index.html small, portable, always on top
// opens in the window. Since the content comes with sendToVisualizers
// The visualizer type works. Logic per screen (mapping / full screen)
// Full-screen mapping does not apply to this window.
// ----------------------------------------------------------------------------
function floatingPrefs() {
  const f = (currentConfig && currentConfig.floating) || {};
  return {
    opacity: typeof f.opacity === 'number' ? Math.max(0.2, Math.min(1, f.opacity)) : 1,
    clickThrough: !!f.clickThrough,
    aspectLock: f.aspectLock !== false,
    locked: !!f.locked,
  };
}

function readFloatingBounds() {
  try {
    const b = JSON.parse(fs.readFileSync(FLOATING_BOUNDS_PATH, 'utf-8'));
    if (b && Number.isFinite(b.width) && Number.isFinite(b.height)) return b;
  } catch { /* Missing or malformed preference. */ }
  return null;
}

let floatingSaveTimer = null;
function saveFloatingBounds() {
  if (!floatingIsOpen()) return;
  const b = floatingWin.getBounds();
  clearTimeout(floatingSaveTimer);
  floatingSaveTimer = setTimeout(() => {
    try { fs.writeFileSync(FLOATING_BOUNDS_PATH, JSON.stringify(b), 'utf-8'); } catch { /* Ignore persistence failure. */ }
  }, 600);
}

function clampFloatingBounds(b) {
  const def = { width: 480, height: 270 };
  const disp = screen.getPrimaryDisplay();
  const wa = disp.workArea;
  const width = Math.max(160, Math.min((b && b.width) || def.width, wa.width));
  const height = Math.max(90, Math.min((b && b.height) || def.height, wa.height));
  let x = b && Number.isFinite(b.x) ? b.x : wa.x + wa.width - width - 24;
  let y = b && Number.isFinite(b.y) ? b.y : wa.y + wa.height - height - 24;
  const all = screen.getAllDisplays();
  const onScreen = all.some((d) => x + 40 < d.bounds.x + d.bounds.width && x + width - 40 > d.bounds.x && y + 20 < d.bounds.y + d.bounds.height && y + height - 20 > d.bounds.y);
  if (!onScreen) { x = wa.x + wa.width - width - 24; y = wa.y + wa.height - height - 24; }
  return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
}

function applyFloatingPrefs() {
  if (!floatingIsOpen()) return;
  const p = floatingPrefs();
  try { floatingWin.setOpacity(p.opacity); } catch { /* Ignore cleanup failure. */ }
  try { floatingWin.setMovable(!p.locked); } catch { /* Ignore cleanup failure. */ }
  try { floatingWin.setResizable(!p.locked); } catch { /* Ignore cleanup failure. */ }
  try { floatingWin.setIgnoreMouseEvents(!!p.clickThrough, { forward: true }); } catch { /* Ignore cleanup failure. */ }
}

function snapFloating(where) {
  if (!floatingIsOpen()) return;
  const b = floatingWin.getBounds();
  const wa = screen.getDisplayMatching(b).workArea;
  const m = 16;
  let x = b.x, y = b.y;
  if (where === 'tl' || where === 'bl') x = wa.x + m;
  if (where === 'tr' || where === 'br') x = wa.x + wa.width - b.width - m;
  if (where === 'tl' || where === 'tr') y = wa.y + m;
  if (where === 'bl' || where === 'br') y = wa.y + wa.height - b.height - m;
  floatingWin.setBounds({ x: Math.round(x), y: Math.round(y), width: b.width, height: b.height });
  saveFloatingBounds();
}

function sizeFloating(kind) {
  if (!floatingIsOpen()) return;
  const sizes = { s: [320, 180], m: [480, 270], l: [640, 360], xl: [960, 540] };
  const pair = sizes[kind] || sizes.m;
  const b = floatingWin.getBounds();
  const next = clampFloatingBounds({ x: b.x, y: b.y, width: pair[0], height: pair[1] });
  floatingWin.setBounds(next);
  saveFloatingBounds();
}

function createFloatingWindow() {
  if (floatingIsOpen()) { floatingWin.show(); floatingWin.focus(); return floatingWin; }
  const iconPath = path.join(__dirname, '..', '..', 'build', 'icon.ico');
  const b = clampFloatingBounds(readFloatingBounds());
  const primaryId = screen.getPrimaryDisplay().id;
  const win = new BrowserWindow({
    x: b.x, y: b.y, width: b.width, height: b.height,
    minWidth: 160, minHeight: 90,
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    frame: false,
    transparent: false,
    backgroundColor: '#000000',
    show: true,
    resizable: true,
    movable: true,
    minimizable: true,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: false,
    alwaysOnTop: true,
    hasShadow: true,
    title: trUi('Floating Visualizer', 'Floating Visualizer'),
    webPreferences: {
      preload: path.join(__dirname, 'preload-visualizer.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      nodeIntegrationInWorker: false,
      backgroundThrottling: false,
      additionalArguments: ['--sv-display-id=' + primaryId, '--sv-floating=1'],
    },
  });
  ipcMain.registerWindow(win, 'floating', path.join(__dirname, '..', 'visualizer', 'index.html'));
  floatingWin = win;
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true);
  win.loadFile(path.join(__dirname, '..', 'visualizer', 'index.html'));
  attachSmoke(win, 'FLOAT');
  applyFloatingPrefs();
  applyGeometryLockAll();

  win.on('move', saveFloatingBounds);
  win.on('resize', () => {
    if (floatingPrefs().aspectLock && !win._svAspectBusy) {
      const cur = win.getBounds();
      const ratio = 16 / 9;
      const h = Math.max(90, Math.round(cur.width / ratio));
      if (Math.abs(h - cur.height) > 2) {
        win._svAspectBusy = true;
        win.setBounds({ x: cur.x, y: cur.y, width: cur.width, height: h });
        win._svAspectBusy = false;
      }
    }
    saveFloatingBounds();
  });

  win.webContents.on('did-finish-load', () => {
    syncCapture();
    if (currentConfig) win.webContents.send('config', rendererConfig(currentConfig));
    if (showClockAnchor) win.webContents.send('show-clock', showClockAnchor);
    ensureLyricsClock();
    if (lyricsClockAnchor) win.webContents.send('lyrics-clock', lyricsClockAnchor);
    if (mediaSession.current().has) win.webContents.send('now-playing', mediaSession.current());
    win.webContents.send('lyrics-lib', lyricsSnapshot());
    notifyVisualizerStatus();
  });

  watchKeepAwake(win);
  win.on('closed', () => {
    if (floatingWin === win) floatingWin = null;
    syncCapture();
    applyAlwaysOnTop();
    notifyVisualizerStatus();
  });

  syncCapture();
  applyAlwaysOnTop();
  notifyVisualizerStatus();
  return win;
}

/* `close()` asynchronous: the window appeared to still be open immediately afterward, and
   MCP was returning `open:true` to `open:false` request. Closing event (or
   3 seconds at most). */
function closeFloatingWindow() {
  if (!floatingIsOpen()) return Promise.resolve();
  const win = floatingWin;
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 3000);
    win.once('closed', () => { clearTimeout(timer); resolve(); });
    win.close();
  });
}

ipcMain.handle('floating:toggle', async () => {
  if (floatingIsOpen()) { await closeFloatingWindow(); return { open: floatingIsOpen() }; }
  try { createFloatingWindow(); return {ok:true,open:floatingIsOpen()}; }
  catch(err) { faultGuard.handle(err,'floating-open'); return {ok:false,open:false,code:'OUTPUT_OPEN_FAILED',message:String(err.message||err)}; }
});
ipcMain.handle('floating:is-open', () => floatingIsOpen());
ipcMain.handle('floating:snap', (e, where) => { snapFloating(where); return true; });
ipcMain.handle('floating:size', (e, kind) => { sizeFloating(kind); return true; });
ipcMain.on('floating:close', () => closeFloatingWindow());
ipcMain.on('floating:snap', (e, where) => snapFloating(where));
ipcMain.on('floating:size', (e, kind) => sizeFloating(kind));

/* Windowed movement and resize after F11 are controlled by cfg.power.geometryLock. */
/* When you exit full screen, if the window covers the entire screen, you can move to the work area.
   fits; Otherwise, it is not obvious that it is a window and it covers the taskbar.
   Electron's own shortcut did this, it can't be done manually. */
function fitWindowedToWorkArea(win) {
  if (!win || win.isDestroyed() || win.isFullScreen()) return;
  let b;
  try { b = win.getBounds(); } catch { return; }
  const d = screen.getDisplayMatching(b);
  if (!d || !d.workArea) return;
  const wa = d.workArea;
  const full = b.width >= d.bounds.width && b.height >= d.bounds.height;
  if (!full || (wa.width === d.bounds.width && wa.height === d.bounds.height)) return;
  try { win.setBounds(wa); } catch { /* Ignore cleanup failure. */ }
}

function geometryLocked() {
  return !!(currentConfig && currentConfig.power && currentConfig.power.geometryLock);
}
function applyGeometryLockToWin(win, opts) {
  if (!win || win.isDestroyed()) return;
  /* PiP / floating window: has its own bar; F11 chrome is never here. */
  if (win === floatingWin) return;
  const locked = geometryLocked();
  /* Only windows that can enter full screen (opaque): windowed after F11.
     In transparent mode fullscreenable=false; The fixed window that fills the screen remains. */
  let canFs = false;
  try { canFs = !!win.isFullScreenable(); } catch { canFs = false; }
  let isFs = false;
  try { isFs = !!win.isFullScreen(); } catch { isFs = false; }
  /* leave/enter olayinda Electron'un isFullScreen gecikmesine guvenme. */
  if (opts && opts.forceWindowed) isFs = false;
  if (opts && opts.forceFullscreen) isFs = true;
  /* _svChromeArmed: true only with leave-full-screen. born fullscreen
     isFullScreen() in the window does not temporarily turn false and display the bar incorrectly;
     When the setting / PiP is changed, there should be no flash without F11. */
  const armed = win._svChromeArmed === true;
  const show = !!(canFs && !isFs && armed);
  if (show) {
    try { win.setMovable(!locked); } catch { /* Ignore cleanup failure. */ }
    try { win.setResizable(!locked); } catch { /* Ignore cleanup failure. */ }
  }
  try {
    if (!win.webContents.isDestroyed()) {
      win.webContents.send('window-chrome', { show, locked });
    }
  } catch { /* Ignore cleanup failure. */ }
}
function applyGeometryLockAll() {
  for (const win of visualizerWins.values()) applyGeometryLockToWin(win);
}
/* Lock on window bar. Here is the recording: panel external setting back
   If it was not saved, the lock would be lost on the next startup. */
ipcMain.on('visualizer:geometry-lock', (e, locked) => {
  if (!currentConfig) return;
  currentConfig.power = Object.assign({}, currentConfig.power, { geometryLock: !!locked });
  saveSettings(currentConfig);
  applyGeometryLockAll();
  notifyAdmin('external-config', currentConfig);
});
ipcMain.handle('visualizer:geometry-lock-get', () => geometryLocked());


ipcMain.handle('open-visualizer', (e, displayIds) => {
  try { openVisualizer(displayIds); return true; }
  catch(err) { faultGuard.handle(err,'visualizer-open'); return {ok:false,code:'OUTPUT_OPEN_FAILED',message:String(err.message||err)}; }
});

ipcMain.handle('close-visualizer', (e, displayId) => {
  closeVisualizer(displayId);
  return true;
});

/* Showtime anchor. Every time the panel plays/stops moving/
   When it wraps, it sends ONCE; Time is not sent in every frame. windows from anchor
   Since it is calculated with a closed formula, there is no slippage between them.
   (see src/shared/showclock.js) */
let showClockAnchor = null;
ipcMain.on('show-clock', (e, anchor) => {
  showClockAnchor = anchor || null;
  sendToVisualizers('show-clock', showClockAnchor);
});

ipcMain.handle('visualizer-open-displays', () => Array.from(visualizerWins.keys()));

ipcMain.handle('visualizer-is-open', () => {
  return anyVisualizerOpen();
});

ipcMain.handle('get-visualizer-status', () => {
  const ids = Array.from(visualizerWins.keys()).filter((id) => {
    const w = visualizerWins.get(id);
    return w && !w.isDestroyed();
  });
  return {
    open: ids.length > 0 || floatingIsOpen(),
    displayIds: ids,
    displayId: ids.length ? ids[0] : null,
    floating: floatingIsOpen(),
  };
});

/* The transparency window is locked at birth. Open if the flag has changed
   reinstall visualizer windows on the same screens — user
   so that you don't have to turn it off and on again, and there is no black background left in Windows. */
let recreateTimer = null;
function recreateVisualizerWindows() {
  const ids = Array.from(visualizerWins.keys()).filter((id) => {
    const w = visualizerWins.get(id);
    return w && !w.isDestroyed();
  });
  if (!ids.length) return;
  for (const id of ids) {
    const w = visualizerWins.get(id);
    intentionalCloses.add(id);
    try { w.destroy(); } catch { /* already closed */ }
    visualizerWins.delete(id);
  }
  openVisualizer(ids);
}

// Admin -> main process -> visualizer (config update)

ipcMain.on('update-config', (e, config) => applyIncomingConfig(config));
/* Changing top-level keys that the panel sends as you drag a slider.
   When the drag is finished, the panel sends the entire configuration again (#695). full
   The patch is not applied before the configuration arrives. */
ipcMain.on('patch-config', (e, patch) => {
  if (!currentConfig || !patch || typeof patch !== 'object' || Array.isArray(patch)) return;
  const next = Object.assign({}, currentConfig);
  const keys = [];
  for (const k of Object.keys(patch)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    next[k] = patch[k];
    keys.push(k);
  }
  if (!keys.length) return;
  applyIncomingConfig(next, { patchKeys: keys });
});

/* The common clock of the word, loaded by hand. It starts when the screen turns on. When the file changes,
   a display, web, or OBS client is open or the clock is already set
   rewinds. Play, pause, and stop come from the panel as an anchor;
   The duration is not sent in every frame. */
let lyricsClockAnchor = null;
let lyricsClockKey = '';

function lyricBodySig(src) {
  let h = 0;
  for (let i = 0; i < src.length; i++) h = (h * 31 + src.charCodeAt(i)) | 0;
  return src.length + ':' + h;
}

function manualLyricsKey(cfg) {
  if (!cfg) return '';
  const parts = [];
  const take = (t) => {
    if (!t || (t.source || 'static') !== 'lyrics' || t.lyricsFollow === true) return;
    const src = String(t.lyricsSource || '');
    if (!src.trim()) return;
    parts.push(lyricBodySig(src));
  };
  take(cfg.text);
  const layers = Array.isArray(cfg.layers) ? cfg.layers : [];
  for (let i = 0; i < layers.length; i++) {
    const l = layers[i];
    if (l && l.settings) take(l.settings.text);
  }
  return parts.join('\n');
}

function publishLyricsClock(anchor) {
  lyricsClockAnchor = anchor;
  sendToVisualizers('lyrics-clock', anchor);
  notifyAdmin('lyrics-clock', anchor);
}

function ensureLyricsClock() {
  const key = manualLyricsKey(currentConfig);
  if (!key) return;
  if (!lyricsClockAnchor || lyricsClockKey !== key) {
    lyricsClockKey = key;
    publishLyricsClock({ run: 'play', time: 0, epoch: Date.now() });
  }
}

/* If screens are already open, Apply Screens plays the paused word immediately.
   The clock goes before the configuration save and the big scene message. */
function armLyricsOnOutput() {
  const key = manualLyricsKey(currentConfig);
  if (!key) return;
  const clock = require('../shared/lyrics-clock.js');
  if (!clock.startsOnOutput(lyricsClockAnchor) && lyricsClockKey === key) return;
  lyricsClockKey = key;
  publishLyricsClock({ run: 'play', time: 0, epoch: Date.now() });
}

function configFollowsLyrics(cfg) {
  if (process.platform !== 'win32' || !cfg) return false;
  const texts = [];
  if (cfg.text) texts.push(cfg.text);
  const layers = Array.isArray(cfg.layers) ? cfg.layers : [];
  for (let i = 0; i < layers.length; i++) {
    const l = layers[i];
    if (l && l.settings && l.settings.text) texts.push(l.settings.text);
  }
  for (let i = 0; i < texts.length; i++) {
    const t = texts[i];
    if (t && (t.source || 'static') === 'lyrics' && t.lyricsFollow === true) return true;
  }
  return false;
}

function noteLyricsFile(cfg) {
  const key = manualLyricsKey(cfg);
  if (key === lyricsClockKey) return;
  lyricsClockKey = key;
  if (!key) return;
  if (anyVisualizerOpen() || lyricsClockAnchor) {
    publishLyricsClock({ run: 'play', time: 0, epoch: Date.now() });
  }
}

ipcMain.on('lyrics-clock', (e, anchor) => {
  if (!anchor || typeof anchor !== 'object') return;
  const run = anchor.run === 'pause' || anchor.run === 'stop' ? anchor.run : 'play';
  publishLyricsClock({
    run,
    time: Math.max(0, Number(anchor.time) || 0),
    epoch: Number(anchor.epoch) || Date.now(),
  });
});

/* Applies the new configuration everywhere. Configuration from the panel
   is recorded; LOADED from disk ("load settings from disk" in settings conflict)
   It is not saved because it is already on disk. */
function applyIncomingConfig(config, opts) {
  importPolicy.validateObject(config);
  config = phaseConfig.strip(config);
  noteLyricsFile(config);
  const save = !(opts && opts.save === false);
  const prevSee = wantsTransparent();
  const prevCover = wantsCoverTaskbar();
  currentConfig = config;
  if (save) saveSettings(config);
  const nowSee = wantsTransparent();
  const nowCover = wantsCoverTaskbar();
  /* Always let the scene/preset change go immediately. For transparency chrome
     Even if the window is to be reinstalled, the live window must first create the new scene.
     draw — otherwise, while the song is playing, the scene changes until the window loads.
     It remained frozen until (or the next fragment event). */
  const patchKeys = opts && Array.isArray(opts.patchKeys) ? opts.patchKeys : null;
  if (anyVisualizerOpen()) {
    if (patchKeys) {
      const p = pickKeys(config, patchKeys, RENDERER_OMIT);
      if (p) sendToVisualizers('config-patch', p);
    } else {
      sendToVisualizers('config', config);
    }
    if (anyVisualizerOpen()) {
      /* Live-apply when transparency or cover changes. Not only the cover
         flag: toggling transparent off/on still needs bounds + raise before
         and after recreate. */
      if (prevCover !== nowCover || prevSee !== nowSee) applyCoverTaskbarLive();
      else applyAlwaysOnTop();
    }
    applyFloatingPrefs();
    applyGeometryLockAll();
  }
  if (prevSee !== nowSee && anyVisualizerOpen()) {
    if (recreateTimer) clearTimeout(recreateTimer);
    recreateTimer = setTimeout(() => {
      recreateTimer = null;
      if (anyVisualizerOpen()) {
        recreateVisualizerWindows();
        /* After recreate: if the OS clamped transparent birth size to
           workArea, re-assert the coverTaskbar preference. */
        applyCoverTaskbarLive();
      }
    }, 40);
  }
  if (patchKeys) {
    const p = pickKeys(config, patchKeys);
  } else {

  }
  syncNowPlaying();
  // If the audio source has changed, restart capture. This is when the visualizer is closed
  // Valid even if only listening to panel preview.
  syncCapture();
  syncKeepAwake();
}

// Duplicates using the same settings folder and settings file conflict (#564)
ipcMain.handle('instances:status', () => instanceStatus());

/* Two outputs of the conflict:
     'keep' — the settings from this copy are written to disk, overriding the change to disk;
     'load' — the file on disk is read and applied everywhere on this copy.
   If the file on the disk cannot be read or deciphered, the conflict PROCESSES: a corrupt file.
   "Uploading" the file also loses the user's settings in that copy. */
ipcMain.handle('settings-conflict:resolve', (e, choice) => {
  if (!settingsConflict) return { ok: true };
  if (choice === 'keep') {
    const text = pendingSettings != null
      ? pendingSettings
      : currentConfig ? JSON.stringify(currentConfig, null, 2) : null;
    if (text == null || !writeSettingsText(text)) return { ok: false, error: 'write' };
    pendingSettings = null;
    settingsConflict = null;
    notifyInstanceStatus();
    return { ok: true };
  }
  if (choice === 'load') {
    let buf;
    let loaded;
    try {
      buf = fileBroker.read(SETTINGS_PATH, undefined, importPolicy.LIMITS.json);
      loaded = SettingsGuard.parse(buf);
    } catch {
      return { ok: false, error: 'read' };
    }
    if (!loaded || typeof loaded !== 'object') return { ok: false, error: 'read' };
    dropQueuedSave();
    settingsGuard.remember(buf);
    pendingSettings = null;
    settingsConflict = null;
    applyIncomingConfig(loaded, { save: false });
    notifyAdmin('external-config', loaded); // Let the panel refresh its own copy
    notifyInstanceStatus();
    return { ok: true };
  }
  return { ok: false, error: 'choice' };
});

// Toggles the live preview frame stream in the admin panel. visualizer
// can also keep the catch afloat when closed; If no one is listening, the capture stops.
ipcMain.on('preview:subscribe', (e, on) => {
  const next = !!on;
  if (next === previewSubscribed) return;
  previewSubscribed = next;
  syncCapture();
});

// When the visualizer opens it asks for the current configuration
ipcMain.handle('request-config', () => rendererConfig(currentConfig));
/* Every setting going to Dynamic Lighting goes through here: lights in automation
   It always goes off (see HW_OFF). Scanning also involves holding devices for a moment.
   puts; It is never done in automation. */
ipcMain.handle('file:export-json', async (e, defaultName, data) => {
  try {
    const r = await dialog.showSaveDialog(adminWin, {
      title: trUi('Export', 'Export'),
      defaultPath: defaultName || 'disa-aktarim.json',
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (r.canceled || !r.filePath) return { ok: false, canceled: true };
    fs.writeFileSync(r.filePath, JSON.stringify(data, null, 2), 'utf-8');
    return { ok: true, path: r.filePath };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('file:import-json', async (e, title) => {
  try {
    const r = await dialog.showOpenDialog(adminWin, {
      title: appLocale() === 'tr'
        ? (title || 'Import')
        : ({ 'Import Color Presets': 'Import Color Presets', 'Import Background Settings': 'Import Background Settings' }[title] || 'Import'),
      properties: ['openFile'],
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true };
    const raw = fileBroker.read(r.filePaths[0], 'utf-8', importPolicy.LIMITS.json);
    return { ok: true, data: importPolicy.parseJSON(raw) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

// Visualizer -> admin (volume indicator etc.)
// Only the first window's frame is listened to: if each screen sends separate frames
// Dynamic Lighting updates as fast as the number of screens and effects are distorted.
/* MILKDROP: SAME PRESET ON EVERY SCREEN (#585).

   Each window, Spout/Syphon and web out has its own automatic switch counter.
   It was running: each screen showed a different preset in random order.
   Now ONE engine makes the selection — the window through which the meter message is transmitted, i.e. the first
   visualizer window, or the Spout/Syphon window, or otherwise
   panel preview — and goes to others with its selection seed.

   It is sent immediately when the selection changes, or every 250 ms if it does not change: the viewer,
   If it does not receive a message for 1.5 seconds, it returns to its own counter. "Each screen chooses for itself"
   When (`milkdropControl.independent`) is on, it is not sent at all. panel
   It is also not available here because the preview meter follows the message itself. */
let mdFollowSent = { key: '', at: 0 };
function relayMdFollow(sender, mp) {
  if (!mp) return;
  const ctl = currentConfig && currentConfig.milkdropControl;
  if (ctl && ctl.independent === true) return;
  const follow = { id: mp.id || null, name: mp.name || null, base: mp.base || '', cut: !!mp.cut,
    blend: typeof mp.blend === 'number' ? mp.blend : null, seed: Number.isInteger(mp.seed) ? mp.seed : null,
    /* NEXT preset (#573) compiled by the leader: followers also
       It compiles in advance, so when the change comes, they can all pass at the same time. */
    next: typeof mp.next === 'string' ? mp.next : null };
  const key = [follow.id, follow.base, follow.cut, follow.blend, follow.seed, follow.next].join('|');
  const now = Date.now();
  if (key === mdFollowSent.key && now - mdFollowSent.at < 250) return;
  mdFollowSent = { key, at: now };
  for (const win of openWindows()) {
    if (win.webContents !== sender) win.webContents.send('md-follow', follow);
  }

}

/* Leaderboard without Visualizer window and Spout/Syphon
   preview: sends its selection from here and only watches the web output. */
ipcMain.on('md-live', (e, mp) => {
  if (!adminWin || e.sender !== adminWin.webContents || e.senderFrame !== e.sender.mainFrame) return;
  if (openWindows().length) return;
  relayMdFollow(e.sender, mp);
});

ipcMain.on('audio-meter', (e, data) => {
  const primary = meterWindow();
  if (!primary || e.sender !== primary.webContents || e.senderFrame !== e.sender.mainFrame) return;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return;
  if (data.mdPreset) relayMdFollow(e.sender, data.mdPreset);
  notifyAdmin('audio-meter', data);
});

// Visualizer -> admin (status/error information)
ipcMain.on('visualizer-message', (e, msg) => {
  if (SMOKE) console.log('[VIS-MSG] ' + JSON.stringify(msg));
  notifyAdmin('visualizer-message', msg);
});

/* The camera opened by the desktop goes frame by frame to the OBS browser source.
   The publication page does not call getUserMedia. */
ipcMain.on('report-audio-devices', (e, devices) => {
  notifyAdmin('audio-devices', devices);
});


// ----------------------------------------------------------------------------
// Studio presets (user's own visualizer/background designs)
//
// Presets are NOT in settings.json, but in separate files under userData/presets/
// is kept; shader as the settings file is rewritten with every slider movement.
// Putting the source there meant unnecessary disk traffic.
// ----------------------------------------------------------------------------
function notifyAll(channel, payload) {
  if (adminWin && !adminWin.isDestroyed()) adminWin.webContents.send(channel, payload);
  sendToVisualizers(channel, payload);
}

/* PRESET BROADCAST (#574). Previously, each record contained the entire list — with its sources.
   panel, each window, Spout/Syphon and web clients.
   was sending; Each change in 10,347 presets takes 116 MB and ~2.4 sec main process
   lock Now only the ones that change are going (`presets-delta`); whole list
   It is only requested when opening the page (`presets:list`). To web clients
   MilkDrop resources never go (stream-server.js `publicPresets`). */
/* The open window completes the broadcast it missed while requesting the list.
   Trunks hold up to 32 records; sources of a large import
   It doesn't stay in memory the second time — the missing page requests the list again. */
let presetGen = 0;
const presetJournal = [];

/* When the file of the selected MilkDrop preset changes, the copy in the setting also changes.
   Otherwise the next slider writes back the old source and the screen returns to the old preset.
   returns. Not re-applying the entire configuration: light and capture
   stops. */
function followActivePreset(upsert) {
  if (!currentConfig || !currentConfig.milkdrop || !upsert || !upsert.length) return;
  const id = currentConfig.milkdrop.presetId;
  if (!id) return;
  for (let i = 0; i < upsert.length; i++) {
    const p = upsert[i];
    if (!p || p.kind !== 'milkdrop' || p.id !== id || typeof p.source !== 'string') continue;
    if (p.source === currentConfig.milkdrop.source) continue;
    currentConfig.milkdrop = Object.assign({}, currentConfig.milkdrop, {
      source: p.source,
      name: p.name || currentConfig.milkdrop.name,
    });
    sendToVisualizers('config', currentConfig);
    notifyAdmin('external-config', currentConfig);

    saveSettings(currentConfig);
    return;
  }
}

function broadcastPresetDelta(upsert, remove) {
  if (imports.defer(() => broadcastPresetDelta(upsert, remove))) return;
  const up = upsert || [];
  const rm = remove || [];
  if (!up.length && !rm.length) return;
  presetGen += 1;
  const bulk = up.length > 24;
  presetJournal.push({ gen: presetGen, upsert: bulk ? [] : up, remove: rm, bulk: bulk });
  if (presetJournal.length > 32) presetJournal.shift();
  const delta = { upsert: up, remove: rm, gen: presetGen };
  notifyAll('presets-delta', delta);

  followActivePreset(up);
}

// It may have been read in the background at startup; If not, reading ends here.
ipcMain.handle('presets:list', async () => {
  await presetsStore.warm();
  const list = presetsStore.list();
  /* If `list()` caches the new name but does not publish it, other windows
     remains on the old list. The difference accumulated in the same round goes here. */
  const disk = presetsStore.syncDisk();
  if (disk.upsert.length || disk.remove.length) broadcastPresetDelta(disk.upsert, disk.remove);
  return list;
});
ipcMain.handle('presets:head', () => ({ gen: presetGen }));
ipcMain.handle('presets:since', (e, gen) => {
  const disk = presetsStore.syncDisk();
  if (disk.upsert.length || disk.remove.length) broadcastPresetDelta(disk.upsert, disk.remove);
  const g = Number(gen) || 0;
  if (presetJournal.length && g > 0 && g < presetJournal[0].gen) {
    return { gen: presetGen, reset: true, upsert: [], remove: [] };
  }
  const upsert = [];
  const remove = [];
  let bulk = false;
  for (const entry of presetJournal) {
    if (entry.gen <= g) continue;
    if (entry.bulk) bulk = true;
    else upsert.push.apply(upsert, entry.upsert);
    remove.push.apply(remove, entry.remove);
  }
  return { gen: presetGen, bulk, upsert, remove };
});
ipcMain.handle('presets:save', (e, preset) => {
  const r = presetsStore.save(preset);
  if (r.ok) broadcastPresetDelta([r.preset], []);
  return r;
});
ipcMain.handle('presets:delete', (e, id) => {
  const r = presetsStore.remove(id);
  if (r.ok) broadcastPresetDelta([], [String(id)]);
  return r;
});
/* Bulk save piece by piece (presets-store.js `saveManyAsync`); recorded by
   The progress goes to the page, the broadcast once and at the end. */
ipcMain.handle('presets:save-many', async (e, list) => {
  const sender = e.sender;
  const saved = await presetsStore.saveManyAsync(list, (done, total) => {
    if (sender && !sender.isDestroyed()) sender.send('presets-progress', { done, total });
  });
  if (saved.length) broadcastPresetDelta(saved, []);
  return { ok: true, saved };
});
/* MilkDrop preset packages consist of hundreds of .milk files; one by one
   Taking it would be unusable. So multi select and folder select together
   is offered. Number of files and total size are limited: a user's
   accidentally selecting a folder with tens of thousands of files
   should not lock. */
ipcMain.handle('presets:import-milk', async () => {
  const r = await dialog.showOpenDialog(adminWin, {
    title: trUi('Import MilkDrop Presets', 'Import MilkDrop Presets'),
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: trUi('MilkDrop presets', 'MilkDrop presets'), extensions: ['milk'] },
      { name: trUi('All Files', 'All Files'), extensions: ['*'] },
    ],
  });
  if (r.canceled || !r.filePaths.length) return { ok: false, canceled: true };
  const out = [];
  let skipped = 0;
  let total = 0;
  for (const file of r.filePaths.slice(0, 600)) {
    try {
      const stat = fs.statSync(file);
      if (stat.size > 512 * 1024) { skipped++; continue; }
      total += stat.size;
      if (total > 24 * 1024 * 1024) { skipped++; continue; }
      const text = fileBroker.read(file, 'utf-8', 512 * 1024);
      // Empty or non-preset files are not added (see milkdrop-import looksLikePreset)
      if (!mdImport.looksLikePreset(text)) { skipped++; continue; }
      out.push({ name: path.basename(file, path.extname(file)), text });
    } catch { skipped++; }
  }
  return { ok: true, files: out, skipped: skipped + Math.max(0, r.filePaths.length - 600) };
});

/* Live recording result. The browser generates WebM; Package MP4 and GIF conversion
   ffmpeg in it does.

   A GIF requires two passes: first the color palette is extracted, then
   is coded. The default 216-color web palette is used in a single pass and
   The result is visibly banded. */
async function saveRecording(buffer, opts) {
  const o = opts || {};
  const fmt = o.format === 'mp4' ? 'mp4' : o.format === 'gif' ? 'gif' : 'webm';
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const base = 'phase-' + require('crypto').randomBytes(16).toString('hex');
  const r = await dialog.showSaveDialog(adminWin, {
    title: trUi('Save Recording', 'Save Recording'),
    defaultPath: path.join(app.getPath('videos') || app.getPath('downloads'), base + '.' + fmt),
    filters: [{ name: fmt.toUpperCase(), extensions: [fmt] }],
  });
  if (r.canceled || !r.filePath) return { ok: false, canceled: true };

  const tmp = path.join(fileBroker.tempRoot, base + '.webm');
  const encoded = path.join(fileBroker.tempRoot, base + '.' + fmt);
  try {
    fs.writeFileSync(tmp, Buffer.from(buffer));
  } catch (err) {
    return { ok: false, error: 'Could not write the temporary file: ' + err.message };
  }
  if (fmt === 'webm') {
    try {
      fs.copyFileSync(tmp, r.filePath);
      fs.unlinkSync(tmp);
      return { ok: true, path: r.filePath };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  const ff = resolveFfmpeg();
  const run = (args) => new Promise((resolve) => {
    let proc;
    try { proc = spawn(ff, args, { shell: false, env: require('./runtime-launch-policy').cleanEnvironment(process.env), cwd: fileBroker.tempRoot, windowsHide: true }); } catch (err) { resolve('Could not start FFmpeg: ' + err.message); return; }
    let log = '';
    proc.stderr.on('data', (d) => { log += String(d); });
    proc.on('error', (err) => resolve(String(err.message)));
    proc.on('close', (code) => resolve(code === 0 ? '' : (log.split('\n').slice(-4).join(' ') || ('ffmpeg ' + code))));
  });

  let err = '';
  if (fmt === 'mp4') {
    err = await run(['-y', '-i', tmp, '-c:v', 'libx264', '-preset', 'medium', '-crf', '17',
      '-pix_fmt', 'yuv420p', '-movflags', '+ faststart', encoded]);
  } else {
    const pal = path.join(app.getPath('temp'), base + '-pal.png');
    const fps = Math.max(5, Math.min(30, o.gifFps || 15));
    const width = Math.max(120, Math.min(1280, o.gifWidth || 640));
    const vf = 'fps=' + fps + ',scale=' + width + ':-1:flags=lanczos';
    err = await run(['-y', '-i', tmp, '-vf', vf + ',palettegen=stats_mode=diff', pal]);
    if (!err) {
      err = await run(['-y', '-i', tmp, '-i', pal, '-lavfi',
        vf + ' [x]; [x][1:v] paletteuse=dither=bayer:bayer_scale=3', encoded]);
    }
    try { fs.unlinkSync(pal); } catch { /* ignore */ }
  }
  try { fs.unlinkSync(tmp); } catch { /* ignore */ }
  if (err) { try { fs.unlinkSync(encoded); } catch {} return { ok: false, error: err }; }
  try { fs.copyFileSync(encoded, r.filePath); } finally { try { fs.unlinkSync(encoded); } catch {} }
  return { ok: true, path: r.filePath };
}

ipcMain.handle('record:save', async (e, a1, a2) => {
  const buffer = (a1 && (a1.data || a1.buffer)) ? (a1.data || a1.buffer) : a1;
  const opts = (a1 && a1.opts) ? a1.opts : a2;
  try {
    return await saveRecording(buffer, opts);
  } catch (err) {
    return { ok: false, error: String(err && err.message || err) };
  }
});

async function handleSnapshotSave(dataUrl) {
  const raw = String(dataUrl || '');
  const m = /^data:image\/\w+;base64,(.+)$/.exec(raw);
  if (!m) return { ok: false, error: 'Invalid PNG data' };
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const r = await dialog.showSaveDialog(adminWin || BrowserWindow.getFocusedWindow(), {
    title: trUi('Save Snapshot', 'Save Snapshot'),
    defaultPath: path.join(app.getPath('pictures') || app.getPath('downloads'), 'cayadev-' + stamp + '.png'),
    filters: [{ name: 'PNG', extensions: ['png'] }, { name: trUi('All Files', 'All Files'), extensions: ['*'] }],
  });
  if (r.canceled || !r.filePath) return { ok: false, canceled: true };
  try {
    fs.writeFileSync(r.filePath, Buffer.from(m[1], 'base64'));
    return { ok: true, path: r.filePath };
  } catch (err) {
    return { ok: false, error: String(err.message) };
  }
}

ipcMain.handle('record:snapshot', async (e, payload) => {
  return await handleSnapshotSave((payload && payload.dataUrl) ? payload.dataUrl : payload);
});

ipcMain.handle('snapshot:save', async (e, payload) => {
  return await handleSnapshotSave((payload && payload.dataUrl) ? payload.dataUrl : payload);
});

ipcMain.handle('presets:open-folder', () => {
  shell.openPath(presetsStore.dir());
  return true;
});

// Text-based import (Shadertoy .glsl / ISF .fs / MilkDrop .milk)
ipcMain.handle('presets:import-text', async () => {
  const r = await dialog.showOpenDialog(adminWin, {
    title: trUi('Import Shader / Preset', 'Import Shader / Preset'),
    properties: ['openFile'],
    filters: [
      { name: trUi('Shader, preset and lyrics files', 'Shader, preset and lyrics files'), extensions: ['glsl', 'hlsl', 'fx', 'vert', 'fs', 'frag', 'txt', 'milk', 'milk2', 'json', 'svpreset', 'svpack', 'lrc', 'srt'] },
      { name: trUi('All Files', 'All Files'), extensions: ['*'] },
    ],
  });
  if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true };
  const file = r.filePaths[0];
  try {
    const stat = fs.statSync(file);
    if (stat.size > 2 * 1024 * 1024) return { ok: false, error: 'FILE_TOO_LARGE' };
    return {
      ok: true,
      name: path.basename(file, path.extname(file)),
      ext: path.extname(file).toLowerCase(),
      text: fileBroker.read(file, 'utf-8', importPolicy.LIMITS.text),
    };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

// ----------------------------------------------------------------------------
// Broadcast server (OBS browser source + mobile controller)
// ----------------------------------------------------------------------------

// Setting paths that the remote control is allowed to change.
// The list is deliberately narrow: broadcast server settings, control surfaces and file
// paths cannot be changed from the phone. Incoming messages are DATA, not commands.
const mediaSession = new MediaSession();
let adminWantsNowPlaying = false;

mediaSession.subscribe((st) => {
  sendToVisualizers('now-playing', st);
  notifyAdmin('now-playing', st);
});

// Is there a usage anywhere in the configuration that reads from the system?
function wantsNowPlaying(cfg) {
  if (!cfg) return false;
  const systemNow = (n) => !!n && n.enabled !== false && (n.source || 'system') === 'system';
  const systemText = (t) => !!t && t.enabled !== false && t.source === 'now' && (t.nowSource || 'system') === 'system';
  const lyricsFollow = (t) => !!t && t.enabled !== false && t.source === 'lyrics' && t.lyricsFollow === true;
  const wantsLogoArtwork = (lg) => !!lg && lg.enabled !== false && (lg.source === 'auto' || lg.source === 'track');
  const wantsTrackLogoArtwork = (lg) => !!lg && lg.enabled !== false && lg.source === 'track';

  if (cfg.dynamicTheme && cfg.dynamicTheme.enabled) return true;
  if (cfg.visualizer && cfg.visualizer.type === 'nowplaying' && systemNow(cfg.nowplaying)) return true;
  if (cfg.visualizer && cfg.visualizer.type === 'text' && systemText(cfg.text)) return true;
  if (cfg.visualizer && cfg.visualizer.type === 'text' && lyricsFollow(cfg.text)) return true;
  if (wantsTrackLogoArtwork(cfg.logo)) return true;

  const layers = Array.isArray(cfg.layers) ? cfg.layers : [];
  for (const l of layers) {
    if (!l || l.enabled === false) continue;
    const over = l.settings || {};
    if (l.type === 'nowplaying' && systemNow(over.nowplaying || cfg.nowplaying)) return true;
    if (l.type === 'text' && systemText(over.text || cfg.text)) return true;
    if (l.type === 'text' && lyricsFollow(over.text || cfg.text)) return true;
    if (l.kind === 'logo' && wantsTrackLogoArtwork((l.settings && l.settings.logo) || cfg.logo)) return true;
  }

  const hasLyricsOrText = (cfg.text && cfg.text.enabled !== false && (cfg.text.source === 'now' || cfg.text.source === 'lyrics'))
    || layers.some((l) => l && l.enabled !== false && ((l.type === 'text' && ((l.settings && l.settings.text && l.settings.text.enabled !== false) || (!l.settings && cfg.text && cfg.text.enabled !== false))) || l.type === 'nowplaying'));

  if (hasLyricsOrText) {
    if (wantsLogoArtwork(cfg.logo)) return true;
    for (const l of layers) {
      if (l && l.enabled !== false && l.kind === 'logo' && wantsLogoArtwork((l.settings && l.settings.logo) || cfg.logo)) {
        return true;
      }
    }
  }

  return false;
}

function syncNowPlaying() {
  const want = adminWantsNowPlaying || wantsNowPlaying(currentConfig);
  if (want) mediaSession.start();
  else mediaSession.stop();
}

/* The panel can keep reading on for its own preview; when the panel closes
   If the feature is not used, reading stops. */
ipcMain.on('nowplaying:subscribe', (e, on) => {
  adminWantsNowPlaying = !!on;
  syncNowPlaying();
  if (on && mediaSession.current().has) notifyAdmin('now-playing', mediaSession.current());
});
ipcMain.handle('nowplaying:status', () => mediaSession.status());
ipcMain.handle('nowplaying:current', () => mediaSession.current());
let nowPlayingPreviewSerial = 0;
ipcMain.on('nowplaying:preview', (_e, layerId) => {
  const pulse = {layerId, serial: ++nowPlayingPreviewSerial};
  notifyAdmin('nowplaying:preview', pulse);
  sendToVisualizers('nowplaying:preview', pulse);
});

const mdTex = require('./milkdrop-textures');
const TEX_MAX_BYTES = 8 * 1024 * 1024;

/* Texture folder in config. If not set, it returns an empty string and reads
   paths also return empty — the source does not distinguish between "no folder" and "no file",
   Both of them fall into noise. */
function textureDir() {
  const d = currentConfig && currentConfig.milkdrop && currentConfig.milkdrop.textureDir;
  try { return fileBroker.resolve(d); } catch { return ''; }
}

ipcMain.handle('milkdrop:pick-textures', async () => {
  const r = await dialog.showOpenDialog(adminWin, {
    title: trUi('Choose MilkDrop Texture Folder', 'Choose MilkDrop Texture Folder'),
    properties: ['openDirectory'],
  });
  if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true };
  const dir = r.filePaths[0];
  try {
    return { ok: true, dir: fileBroker.expose(dir, { directory: true }), count: fs.readdirSync(dir).filter(mdTex.isTextureFile).length };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

/* Texture names and VERIFIED file of a single texture. Broadcast server in IPC
   also uses these (#586): web output has no file access, images
   It goes to him from the server and they have to go through the same inspection. */
/* Textures of imported packages (#574) are placed in the application's own folder.
   being copied; searching AFTER the user selected folder, i.e. same name
   If it is in two places, the user's is valid. */
function managedTextureDir() {
  return path.join(app.getPath('userData'), 'milkdrop-textures');
}

function textureDirs() {
  return [textureDir(), managedTextureDir()];
}

function textureNames() {
  const result = mdTex.listTexturesIn(textureDirs());
  return { ...result, dir: currentConfig?.milkdrop?.textureDir || '' };
}

function textureFile(name) {
  return mdTex.textureFileInfoIn(textureDirs(), name, TEX_MAX_BYTES);
}

/* Names of image files in the folder. When you say preset `sampler_worms`
   does not write the extension; The mapping is done in the renderer. */
ipcMain.handle('milkdrop:textures', () => textureNames());

ipcMain.handle('milkdrop:texture', (e, name) => {
  const t = textureFile(name);
  if (!t) return null;
  try {
    const bytes = fileBroker.read(t.file, undefined, TEX_MAX_BYTES); importPolicy.imageInfo(bytes);
    return { name, dataUrl: 'data:' + t.mime + ';base64,' + bytes.toString('base64') };
  } catch {
    return null;
  }
});

// ----------------------------------------------------------------------------
// MilkDrop library import (#574): ZIP, folder, on-machine
//
// STAGE TWO: the scan produces a plan and only the summary goes to the page (how many
// preset, how many textures, how many MB, what to skip); The plan is here, with ID
// waiting. If the user approves, it is run with the same identity. without asking
// nothing is copied. File lists do not go to the page; of the source
// Its path (`where`) goes only as a hint in the list.
// ----------------------------------------------------------------------------
const mdImport = require('./milkdrop-import');
const libraryPlans = new Map(); // kimlik → plan (son 32)

function keepPlan(plan) {
  const token = 'lib_' + require('crypto').randomBytes(8).toString('hex');
  libraryPlans.set(token, plan);
  while (libraryPlans.size > 32) libraryPlans.delete(libraryPlans.keys().next().value);
  return Object.assign({ token, where: plan.source }, mdImport.summary(plan));
}

ipcMain.handle('milkdrop:library-pick', async (e, kind) => {
  const isZip = kind === 'zip';
  const r = await dialog.showOpenDialog(adminWin, isZip ? {
    title: trUi('Choose MilkDrop Pack (ZIP)', 'Choose MilkDrop Pack (ZIP)'),
    properties: ['openFile'],
    filters: [{ name: 'ZIP', extensions: ['zip'] }, { name: trUi('All Files', 'All Files'), extensions: ['*'] }],
  } : {
    title: trUi('Choose MilkDrop Preset Folder', 'Choose MilkDrop Preset Folder'),
    properties: ['openDirectory'],
  });
  if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true };
  try {
    const plan = isZip ? mdImport.scanZip(r.filePaths[0]) : await mdImport.scanFolder(r.filePaths[0]);
    return Object.assign({ ok: true }, keepPlan(plan));
  } catch (err) {
    return { ok: false, error: (err && err.code) || 'READ_FAILED' };
  }
});

/* Searching the machine: known installation folders and user folders
   (Downloads, Desktop, Music, Documents). Just one button, results
   only on this machine. Location of user folders from the system: OneDrive
   may have moved, in Linux the names are in the local language. */
function knownFolder(name) {
  try { return app.getPath(name); } catch { return ''; }
}

ipcMain.handle('milkdrop:library-discover', async () => {
  // Do not scan the home/profile/environment roots. User selects the search root.
  const result = await dialog.showOpenDialog(adminWin, { title: 'Выберите папку библиотеки MilkDrop', properties: ['openDirectory'] });
  if (result.canceled || !result.filePaths[0]) return { ok: false, canceled: true, libraries: [] };
  const plan = await mdImport.scanFolder(result.filePaths[0]);
  return { ok: true, complete: plan.complete, libraries: [keepPlan(plan)] };
});

/* The library that was deemed missing due to insufficient time in the search: must be checked from scratch before approval.
   scanning to the end; confirmation shows real numbers, incomplete import
   It doesn't happen. The new plan replaces the old one. */
ipcMain.handle('milkdrop:library-rescan', async (e, token) => {
  const key = String(token || '');
  const old = libraryPlans.get(key);
  if (!old) return { ok: false, error: 'NO_PLAN' };
  try {
    const plan = await mdImport.rescan(old);
    libraryPlans.delete(key);
    return Object.assign({ ok: true }, keepPlan(plan));
  } catch (err) {
    return { ok: false, error: (err && err.code) || 'READ_FAILED' };
  }
});

ipcMain.handle('milkdrop:library-import', async (e, token) => {
  const plan = libraryPlans.get(String(token || ''));
  if (!plan) return { ok: false, error: 'NO_PLAN' };
  if (plan.tooBig) return { ok: false, error: 'TOO_BIG' };
  const sender = e.sender;
  const r = await mdImport.runImport(plan, {
    existing: () => presetsStore.list(),
    saveManyAsync: presetsStore.saveManyAsync,
    textureDir: managedTextureDir(),
    onProgress: (phase, done, total) => {
      if (sender && !sender.isDestroyed()) sender.send('milkdrop:library-progress', { phase, done, total });
    },
  });
  libraryPlans.delete(String(token));
  // New presets are released once and only; ID and tag are returned to the page
  if (r.presets && r.presets.length) broadcastPresetDelta(r.presets, []);
  delete r.presets;
  return r;
});

// ----------------------------------------------------------------------------
// MilkDrop thumbnails (#575)
//
// The panel asks for the IDs of the visible cells. Here each
// calculating KEY (recipe + source + desired textures); in cache
// The one that is available returns immediately, the one that does not enters the queue and a single message appears in a secret window.
// It is drawn only. The ending is notified to the page with `milkdrop:thumb`. window
// It shuts down when idle. Detail: src/main/milkdrop-thumbs.js.
// ----------------------------------------------------------------------------
const mdThumbs = require('./milkdrop-thumbs');
const THUMB_IDLE_MS = 20000;
const THUMB_JOB_MS = 30000;
let thumbRecipe = '';
let thumbQ = null;
let thumbWin = null;
let thumbWinReady = null;
let thumbJob = null; // { key, resolve, timer }
let thumbIdle = null;
let thumbClient = null; // son isteyen sayfa
let thumbPruned = false;
let mdBuiltins = null;

/* Self test runs with real user data: thumbnails instead
   to a temporary folder (deleted at the end of the self-test). */
let smokeThumbDir = '';
function thumbDir() {
  if (SMOKE) {
    if (!smokeThumbDir) smokeThumbDir = fs.mkdtempSync(path.join(fileBroker.tempRoot, 'phase-smoke-thumbs-'));
    return smokeThumbDir;
  }
  return path.join(app.getPath('userData'), 'milkdrop-thumbs');
}

function milkdropBuiltins() {
  if (!mdBuiltins) {
    try { mdBuiltins = require('../shared/presets-milkdrop.js'); } catch { mdBuiltins = []; }
    if (!Array.isArray(mdBuiltins)) mdBuiltins = [];
  }
  return mdBuiltins;
}

function thumbSourceOf(id) {
  const b = milkdropBuiltins().find((p) => p.id === id);
  if (b) return b.source;
  const p = presetsStore.get(id);
  return p && p.kind === 'milkdrop' && typeof p.source === 'string' ? p.source : null;
}

function thumbRecipeHash() {
  if (!thumbRecipe) thumbRecipe = mdThumbs.recipeHash(path.join(__dirname, '..', '..'));
  return thumbRecipe;
}

/* Once per request: the ordered list of textures the engine will see, and each
   timestamp of the file (size + modification time). */
function thumbTextureLib() {
  const dirs = textureDirs();
  const names = mdTex.listTexturesIn(dirs).names;
  const stamps = new Map();
  return {
    names,
    stamp(n) {
      if (!stamps.has(n)) {
        let s = '-';
        const t = mdTex.textureFileInfoIn(dirs, n, TEX_MAX_BYTES);
        if (t) {
          try { const st = fs.statSync(t.file); s = st.size + ':' + Math.round(st.mtimeMs); } catch { s = '-'; }
        }
        stamps.set(n, s);
      }
      return stamps.get(n);
    },
  };
}

function thumbKeyOf(source, lib) {
  return mdThumbs.keyOf(thumbRecipeHash(), source, mdThumbs.textureSig(source, lib));
}

function ensureThumbWin() {
  if (thumbWin && !thumbWin.isDestroyed()) return thumbWinReady;
  const win = new BrowserWindow({
    width: 320,
    height: 180,
    show: false,
    skipTaskbar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload-thumbs.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      nodeIntegrationInWorker: false,
      backgroundThrottling: false,
    },
  });
  ipcMain.registerWindow(win, 'thumbs', path.join(__dirname, '..', 'thumbs', 'index.html'));
  thumbWin = win;
  attachSmoke(win, 'THUMBS');
  thumbWinReady = new Promise((resolve) => {
    const onReady = (e) => {
      if (e.sender !== win.webContents) return;
      ipcMain.removeListener('thumbs:ready', onReady);
      resolve(true);
    };
    ipcMain.on('thumbs:ready', onReady);
    win.on('closed', () => { ipcMain.removeListener('thumbs:ready', onReady); resolve(false); });
  });
  win.on('closed', () => {
    if (thumbWin === win) { thumbWin = null; thumbWinReady = null; }
    const j = thumbJob;
    if (j) { thumbJob = null; clearTimeout(j.timer); j.resolve(null); }
  });
  /* If the drawing process crashed, the window does not close, `closed` does not appear: work in progress
     Waits 30 seconds, and every subsequent cell. The window is being destroyed; work in progress
     failed, next in a new window. */
  win.webContents.on('render-process-gone', () => {
    try { win.destroy(); } catch { /* already closed */ }
  });
  win.loadFile(path.join(__dirname, '..', 'thumbs', 'index.html')).catch(() => {
    try { win.destroy(); } catch { /* already closed */ }
  });
  return thumbWinReady;
}

/* Incognito window (see closeHelperWindows): pending jobs when the panel is closed
   is released and the window closes immediately. */
function closeThumbWin() {
  clearTimeout(thumbIdle);
  if (thumbQ) thumbQ.clear();
  if (thumbWin && !thumbWin.isDestroyed()) { try { thumbWin.destroy(); } catch { /* already closed */ } }
}

function closeThumbWinSoon() {
  clearTimeout(thumbIdle);
  thumbIdle = setTimeout(() => {
    if (thumbQ && thumbQ.pending()) return;
    if (thumbWin && !thumbWin.isDestroyed()) { try { thumbWin.destroy(); } catch { /* already closed */ } }
  }, THUMB_IDLE_MS);
}

ipcMain.on('thumbs:done', (e, key, r) => {
  const j = thumbJob;
  if (!j || !thumbWin || thumbWin.isDestroyed() || e.sender !== thumbWin.webContents || j.key !== key) return;
  thumbJob = null;
  clearTimeout(j.timer);
  j.resolve(r);
});

async function renderThumb(job) {
  clearTimeout(thumbIdle);
  /* If the textures changed while waiting in the queue, this is now what this key looks like
     It is not: it is not drawn, those who are waiting are told to ask again. */
  if (thumbKeyOf(job.source, thumbTextureLib()) !== job.key) return { stale: true };
  const ready = await ensureThumbWin();
  if (!ready || !thumbWin || thumbWin.isDestroyed()) return null;
  const cfg = currentConfig || {};
  const md = cfg.milkdrop || {};
  const lib = cfg.milkdropLibrary || {};
  const r = await new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (thumbJob && thumbJob.key === job.key) { thumbJob = null; resolve(null); }
    }, THUMB_JOB_MS);
    thumbJob = { key: job.key, resolve, timer };
    thumbWin.webContents.send('thumbs:job', {
      key: job.key, source: job.source,
      textureDir: md.textureDir || '', textureRev: +lib.textureRev || 0,
      recipe: mdThumbs.RECIPE,
    });
  });
  closeThumbWinSoon();
  return r && r.ok && r.bytes ? Buffer.from(r.bytes) : null;
}

function thumbQueue() {
  if (!thumbQ) {
    thumbQ = new mdThumbs.ThumbQueue({
      dir: thumbDir(),
      render: renderThumb,
      onReady: (id, key, ok, stale) => {
        if (thumbClient && !thumbClient.isDestroyed()) thumbClient.send('milkdrop:thumb', { id, key, ok, stale: !!stale });
      },
    });
  }
  return thumbQ;
}

/* Once per session, in the background: no key to today's presets
   Thumbnails are deleted. Keys are calculated piece by piece; main process
   Let the sound, lights and IPC continue without waiting. */
async function pruneThumbs() {
  const started = Date.now();
  await presetsStore.warm();
  const lib = thumbTextureLib();
  const live = new Set();
  const all = milkdropBuiltins().concat(presetsStore.list().filter((p) => p && p.kind === 'milkdrop'));
  for (let i = 0; i < all.length; i++) {
    if (typeof all[i].source === 'string') live.add(thumbKeyOf(all[i].source, lib));
    if (i % 250 === 249) await new Promise((r) => setImmediate(r));
  }
  mdThumbs.prune(thumbDir(), live, started);
}

ipcMain.handle('milkdrop:thumbs', async (e, ids) => {
  await presetsStore.warm();
  const list = Array.isArray(ids) ? ids.filter((x) => typeof x === 'string').slice(0, 200) : [];
  thumbClient = e.sender;
  const lib = thumbTextureLib();
  const items = [];
  for (const id of list) {
    const source = thumbSourceOf(id);
    if (typeof source === 'string' && source) items.push({ id, source, key: thumbKeyOf(source, lib) });
  }
  const ready = thumbQueue().request(items);
  if (!thumbPruned) {
    thumbPruned = true;
    setTimeout(() => { pruneThumbs().catch(() => {}); }, 5000);
  }
  return { ok: true, ready };
});

// ----------------------------------------------------------------------------
// MilkDrop sprites (#577): milk_img.ini
//
// The user selects a `milk_img.ini` (MilkDrop's sprite file).
// Initialize or delete command — from panel, controller, visualizer
// from the keys of the window — goes here and from there goes to EVERY engine:
// visualizer windows, Spout/Syphon, panel preview, web output.
// The instruction carries a sequence number and a seed at initialization; every screen is the same
// It executes the commands in the same order and the sprite's rand is the same everywhere.
//
// ini is RE-read on every launch — so is MilkDrop ("milk_img.ini
// is never cached"): fix the file and restart the same trick
// It's enough. The path of the image does not go to the page at all; page image produced here
// it wants with an id and only images decoded and initialized from ini
// istenebilir.
// ----------------------------------------------------------------------------
const mdSprites = require('../shared/milkdrop-sprites.js');
const mdSpriteFiles = require('./milkdrop-sprite-files');
let mdSpriteSeq = 0;
const mdSpriteImages = new Map(); // Resource ID to file

function spriteIniFile() {
  const c = currentConfig && currentConfig.milkdropControl;
  try { return fileBroker.resolve(c && c.spriteFile); } catch { return ''; }
}

function readSprites() {
  const file = spriteIniFile();
  if (!file) return { file: '', sprites: [], defs: new Map(), error: 'NO_FILE' };
  const r = mdSpriteFiles.readIni(file);
  if (!r.ok) return { file, sprites: [], defs: new Map(), error: r.error };
  const { defs } = mdSprites.parseImgIni(r.text);
  const sprites = [...defs.values()].sort((a, b) => a.num.localeCompare(b.num)).map((d) => ({
    num: d.num,
    desc: d.desc,
    img: d.img ? path.basename(d.img.replace(/\\/g, '/')) : '',
    error: mdSpriteFiles.resolveImage(file, d.img).error || '',
  }));
  return { file, sprites, defs, error: '' };
}

function sendSpriteCommand(c) {
  const cmd = Object.assign({ id: ++mdSpriteSeq }, c);
  for (const win of openWindows()) win.webContents.send('md-sprite', cmd);
  if (adminWin && !adminWin.isDestroyed()) adminWin.webContents.send('md-sprite', cmd);

  return cmd;
}

/* { op: 'launch' | 'kill', num } or { op: 'newest' | 'oldest' | 'all' }.
   Return { ok } or { ok: false, error, num }. */
function spriteCommand(req) {
  const op = req && req.op;
  if (op === 'launch') {
    const num = mdSprites.spriteNum(req.num);
    if (!num) return { ok: false, error: 'BAD_NUM' };
    const r = readSprites();
    if (r.error) return { ok: false, error: r.error, num };
    const def = r.defs.get(num);
    if (!def) return { ok: false, error: 'NOT_DEFINED', num };
    const img = mdSpriteFiles.resolveImage(r.file, def.img);
    if (img.error) return { ok: false, error: img.error, num };
    const key = mdSpriteFiles.imageKey(img.file);
    mdSpriteImages.delete(key);
    mdSpriteImages.set(key, img.file);
    if (mdSpriteImages.size > 256) mdSpriteImages.delete(mdSpriteImages.keys().next().value);
    sendSpriteCommand({
      op, num, key,
      seed: require('crypto').randomInt(1, 2147483647),
      // The ID is not the path to the page: `img` is the ID of the image
      def: { num, img: key, colorkey: def.colorkey, init: def.init, code: def.code },
    });
    return { ok: true, num };
  }
  if (op === 'kill') {
    const num = mdSprites.spriteNum(req.num);
    if (!num) return { ok: false, error: 'BAD_NUM' };
    sendSpriteCommand({ op, num });
    return { ok: true, num };
  }
  if (op === 'newest' || op === 'oldest' || op === 'all') {
    sendSpriteCommand({ op });
    return { ok: true };
  }
  return { ok: false, error: 'BAD_OP' };
}

/* The ID file has been re-authenticated: the file has been deleted in the meantime or
   It may have grown. */
function spriteImageFile(key) {
  const file = mdSpriteImages.get(String(key || ''));
  if (!file) return null;
  const r = mdSpriteFiles.resolveImage('', file);
  return r.error ? null : { file: r.file, mime: r.mime, size: r.size };
}

ipcMain.handle('milkdrop:pick-sprites', async () => {
  const r = await dialog.showOpenDialog(adminWin, {
    title: trUi('Choose MilkDrop Sprite File (milk_img.ini)', 'Choose MilkDrop Sprite File (milk_img.ini)'),
    properties: ['openFile'],
    filters: [{ name: 'milk_img.ini', extensions: ['ini'] }],
  });
  if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true };
  const file = r.filePaths[0];
  const resources = await dialog.showOpenDialog(adminWin, {
    title: 'Выберите папку изображений для Sprite-библиотеки',
    defaultPath: path.dirname(file), properties: ['openDirectory'],
  });
  if (resources.canceled || !resources.filePaths[0]) return { ok: false, canceled: true };
  fileBroker.expose(resources.filePaths[0], { directory: true });
  const ini = mdSpriteFiles.readIni(file);
  if (!ini.ok) return { ok: false, error: ini.error };
  return { ok: true, file: fileBroker.expose(file), count: mdSprites.parseImgIni(ini.text).defs.size };
});

ipcMain.handle('milkdrop:sprites', () => {
  const r = readSprites();
  return { file: currentConfig?.milkdropControl?.spriteFile || '', sprites: r.sprites, error: r.error };
});

ipcMain.handle('milkdrop:sprite', (e, req) => spriteCommand(req));

ipcMain.handle('milkdrop:sprite-image', (e, key) => {
  const t = spriteImageFile(key);
  if (!t) return null;
  try {
    const bytes = fileBroker.read(t.file, undefined, 16 * 1024 * 1024); importPolicy.imageInfo(bytes);
    return { key, dataUrl: 'data:' + t.mime + ';base64,' + bytes.toString('base64') };
  } catch {
    return null;
  }
});

// ----------------------------------------------------------------------------
// Logo / image library (userData/logo-library)
// ----------------------------------------------------------------------------
function logoLibDir() {
  try { return LOGO_LIB_DIR; } catch { return path.join(app.getPath('userData'), 'logo-library'); }
}
function mediaLibDir() {
  try { return MEDIA_LIB_DIR; } catch { return path.join(app.getPath('userData'), 'media-library'); }
}

ipcMain.handle('logo-lib:list', () => logoLibrary.list(logoLibDir()));
ipcMain.handle('logo-lib:read', async (e, id) => {
  const entry = await logoLibrary.readBytes(logoLibDir(), id);
  if (!entry || !entry.buf) return null;
  importPolicy.imageInfo(entry.buf);
  const info = logoLibrary.fileInfo(logoLibDir(), id);
  return {
    id: String(id || ''),
    name: info && info.name,
    kind: info && info.kind,
    mime: entry.mime || (info && info.mime) || 'application/octet-stream',
    b64: entry.buf.toString('base64'),
  };
});
ipcMain.handle('logo-lib:remove', (e, id) => logoLibrary.remove(logoLibDir(), id));
function lyricsLibDir() {
  try { return LYRICS_LIB_DIR; } catch { return path.join(app.getPath('userData'), 'lyrics-library'); }
}
function lyricsSnapshot() {
  try { return lyricsLibrary.snapshot(lyricsLibDir()); } catch { return []; }
}
function publishLyricsLib() {
  const items = lyricsSnapshot();
  sendToVisualizers('lyrics-lib', items);
  notifyAdmin('lyrics-lib', items);
  return items;
}
ipcMain.handle('lyrics-lib:list', () => lyricsLibrary.list(lyricsLibDir()));
ipcMain.handle('lyrics-lib:snapshot', () => lyricsSnapshot());
ipcMain.handle('lyrics-lib:read', (e, id) => lyricsLibrary.read(lyricsLibDir(), id));
ipcMain.handle('lyrics-lib:remove', (e, id) => {
  const r = lyricsLibrary.remove(lyricsLibDir(), id);
  publishLyricsLib();
  return r;
});
ipcMain.handle('lyrics-lib:update', (e, id, patch) => {
  const r = lyricsLibrary.update(lyricsLibDir(), id, patch || {});
  publishLyricsLib();
  return r;
});
/* Common result of library imports: how many panels are added,
   It can tell you how many already exist and how many cannot be added. used to be
   duplicate or failed selection silently did nothing (#695). */
function tallyImport(one, added, tally) {
  if (one && one.ok) added.push(one.item);
  else if (one && one.error === 'DUPLICATE') tally.duplicates += 1;
  else throw new Error('PHASE_IMPORT_REJECTED: ' + (one && one.error || 'INVALID'));
}
function importResult(added, tally) {
  return { ok: added.length > 0, added, duplicates: tally.duplicates, failed: tally.failed };
}

ipcMain.handle('lyrics-lib:import', async () => {
  const r = await dialog.showOpenDialog(adminWin, {
    title: trUi('Add Lyrics to Library', 'Add Lyrics to Library'),
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: trUi('Lyrics', 'Lyrics'), extensions: ['lrc', 'srt', 'txt'] },
      { name: trUi('All Files', 'All Files'), extensions: ['*'] },
    ],
  });
  if (r.canceled || !r.filePaths.length) return { ok: false, canceled: true };
  const added = [];
  const tally = { duplicates: 0, failed: 0 };
  for (const file of r.filePaths) {
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch { text = ''; }
    const meta = lyricsSync.guessMeta(text, path.basename(file));
    const one = lyricsLibrary.importFile(lyricsLibDir(), file, path.basename(file), meta);
    tallyImport(one, added, tally);
  }
  publishLyricsLib();
  return importResult(added, tally);
});

ipcMain.handle('logo-lib:import', async () => {
  const r = await dialog.showOpenDialog(adminWin, {
    title: trUi('Add Images / GIFs', 'Add Images / GIFs'),
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: trUi('Images', 'Images'), extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'] },
      { name: trUi('All Files', 'All Files'), extensions: ['*'] },
    ],
  });
  if (r.canceled || !r.filePaths.length) return { ok: false, canceled: true };
  const added = [];
  const tally = { duplicates: 0, failed: 0 };
  for (const file of r.filePaths) {
    const one = logoLibrary.importFile(logoLibDir(), file, path.basename(file));
    tallyImport(one, added, tally);
  }
  return importResult(added, tally);
});

ipcMain.handle('media-lib:list', () => {
  const dir = mediaLibDir();
  return mediaLibrary.list(dir).map((it) => {
    const info = mediaLibrary.fileInfo(dir, it.id);
    return Object.assign({}, it, { url: info ? mediaUrl.toMediaUrl(fileBroker.expose(info.file)) : '' });
  });
});
ipcMain.handle('media-lib:remove', (e, id) => mediaLibrary.remove(mediaLibDir(), id));
ipcMain.handle('media-lib:import', async () => {
  const r = await dialog.showOpenDialog(adminWin, {
    title: trUi('Add Videos to Library', 'Add Videos to Library'),
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: trUi('Video Files', 'Video Files'), extensions: ['mp4', 'webm', 'mkv', 'mov', 'avi', 'm4v'] },
      { name: trUi('All Files', 'All Files'), extensions: ['*'] },
    ],
  });
  if (r.canceled || !r.filePaths.length) return { ok: false, canceled: true };
  const added = [];
  const tally = { duplicates: 0, failed: 0 };
  for (const file of r.filePaths) {
    const one = await mediaLibrary.importFileAsync(mediaLibDir(), file, path.basename(file));
    tallyImport(one, added, tally);
  }
  return importResult(added, tally);
});

// ----------------------------------------------------------------------------
// Media layer: video file selection
// ----------------------------------------------------------------------------
ipcMain.handle('media:pick-video', async () => {
  const r = await dialog.showOpenDialog(adminWin, {
    title: trUi('Choose Video File', 'Choose Video File'),
    properties: ['openFile'],
    filters: [
      { name: trUi('Video Files', 'Video Files'), extensions: ['mp4', 'webm', 'mkv', 'mov', 'avi', 'm4v'] },
      { name: trUi('All Files', 'All Files'), extensions: ['*'] },
    ],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  return {
    path: fileBroker.expose(r.filePaths[0]),
    url: mediaUrl.toMediaUrl(fileBroker.expose(r.filePaths[0])),
    name: path.basename(r.filePaths[0]),
  };
});

// The renderer supplies the camera list through enumerateDevices.
ipcMain.on('report-video-devices', (e, devices) => notifyAdmin('video-devices', devices));

// ----------------------------------------------------------------------------
// Video Export (MP3/audio -> lossless video)
// Offline rendering: a hidden window draws each exact frame; no screen/audio recording is used.
// draws, streams raw RGBA frames here; ffmpeg encodes image-lossless H.264 to MP4
// and embeds the source audio into the video as is (without re-encoding).
// ----------------------------------------------------------------------------
let exportWin = null;
let ffmpegProc = null;
let exportState = null; // { outputPath, ffErr } — populated during export, null after completion

/* Incomplete export files. Windows file when ffmpeg is killed
   may not release its handle immediately; Once the deletion process is closed, repeat a few steps if necessary.
   tried once. If the application closes in the meantime, it will quit the rest for a short time.
   deletes by waiting: there used to be a single 200ms timer,
   The process would finish before then, leaving half an unplayable MP4 (#695). */
const pendingPartials = new Set();
function dropPartial(file) {
  try {
    if (fs.existsSync(file)) fs.unlinkSync(file);
    pendingPartials.delete(file);
    return true;
  } catch {
    return false; // the handle is still open
  }
}
function removePartial(file, proc) {
  if (!file) return;
  pendingPartials.add(file);
  let tries = 0;
  const retry = () => {
    if (!pendingPartials.has(file) || dropPartial(file) || ++tries >= 10) return;
    setTimeout(retry, 200);
  };
  if (proc && proc.exitCode == null && proc.signalCode == null) proc.once('close', () => setTimeout(retry, 50));
  setTimeout(retry, 200);
}
function flushPartialsSync(budgetMs) {
  const end = Date.now() + budgetMs;
  const nap = new Int32Array(new SharedArrayBuffer(4));
  while (pendingPartials.size && Date.now() < end) {
    for (const f of Array.from(pendingPartials)) dropPartial(f);
    if (pendingPartials.size) Atomics.wait(nap, 0, 0, 50);
  }
}

// Packaged ffmpeg (ffmpeg-static); otherwise "ffmpeg" in the system PATH.
function resolveFfmpeg() {
  if (process.platform === 'win32') {
    const base = path.join(__dirname, '..', '..', 'node_modules', 'ffmpeg-static').replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
    const executable = path.join(base, 'ffmpeg.exe');
    try {
      const info = fs.lstatSync(executable);
      if (info.isFile() && !info.isSymbolicLink()) return executable;
    } catch { /* Missing bundled binary: never search PATH. */ }
  }
  throw new Error('Комплектный видеокодировщик отсутствует. Экспорт недоступен.');
}

const RES_MAP = {
  '720p': [1280, 720],
  '1080p': [1920, 1080],
  '1440p': [2560, 1440],
  '2160p': [3840, 2160],
};
const CRF_MAP = { 'visually-lossless': 14, high: 18, balanced: 22 }; // libx264 (CPU)
const CQ_MAP = { 'visually-lossless': 16, high: 20, balanced: 25 }; // h264_nvenc (GPU)

// Check if the NVIDIA NVENC hardware encoder actually works on this machine.
// verify functionally (having the encoder listed is not enough — the driver/GPU is required).
// The result is cached.
let _gpuCache = null;
function detectGpuEncoder() {
  if (_gpuCache !== null) return Promise.resolve(_gpuCache);
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (done) return; done = true; _gpuCache = v; resolve(v); };
    let p;
    try {
      p = spawn(resolveFfmpeg(), [
        '-hide_banner', '-loglevel', 'error',
        '-f', 'lavfi', '-i', 'testsrc=size=256x256:rate=30:duration=1',
        '-c:v', 'h264_nvenc', '-preset', 'p7', '-cq', '19', '-f', 'null', '-',
      ], { windowsHide: true });
    } catch {
      return finish(false);
    }
    p.on('error', () => finish(false));
    p.on('exit', (code) => finish(code === 0));
    setTimeout(() => { try { p.kill(); } catch {} finish(false); }, 10000);
  });
}

// NVENC preset/fine tuning table (speed/quality balance). p1=fastest … p7=slowest.
// 'fast' low latency (ll) + no lookahead/B-frame -> maximum speed.
const NVENC_SPEED = {
  fast: { preset: 'p2', extra: ['-tune', 'ull', '-rc-lookahead', '0', '-bf', '0'] },
  balanced: { preset: 'p4', extra: ['-tune', 'hq', '-rc-lookahead', '8', '-bf', '2'] },
  quality: { preset: 'p6', extra: ['-tune', 'hq', '-rc-lookahead', '20', '-bf', '3', '-multipass', 'qres'] },
};
// libx264 presets (speed/quality balance).
const X264_SPEED = { fast: 'veryfast', balanced: 'medium', quality: 'slow' };

// Video arguments by encoder (GPU = NVENC, CPU = libx264). both
// yuv420p produces H.264; visual-lossless quality levels are mapped.
// quality = compression quality (CQ/CRF), speed = speed/quality preset.
function buildVideoArgs(encoder, quality, speed) {
  if (encoder === 'gpu') {
    const cq = CQ_MAP[quality] != null ? CQ_MAP[quality] : 16;
    const s = NVENC_SPEED[speed] || NVENC_SPEED.balanced;
    return [
      '-c:v', 'h264_nvenc', '-preset', s.preset, ...s.extra,
      '-rc', 'vbr', '-cq', String(cq), '-b:v', '0',
      '-profile:v', 'high', '-pix_fmt', 'yuv420p',
    ];
  }
  const crf = CRF_MAP[quality] != null ? CRF_MAP[quality] : 14;
  const preset = X264_SPEED[speed] || 'medium';
  return ['-c:v', 'libx264', '-preset', preset, '-crf', String(crf), '-pix_fmt', 'yuv420p', '-threads', '0'];
}

ipcMain.handle('export:gpu-available', () => detectGpuEncoder());

ipcMain.handle('export:pick-audio', async () => {
  const r = await dialog.showOpenDialog(adminWin, {
    title: trUi('Choose Audio File', 'Choose Audio File'),
    properties: ['openFile'],
    filters: [
      { name: trUi('Audio Files', 'Audio Files'), extensions: ['mp3', 'wav', 'flac', 'm4a', 'aac', 'ogg', 'opus'] },
      { name: trUi('All Files', 'All Files'), extensions: ['*'] },
    ],
  });
  if (r.canceled || !r.filePaths[0]) return null;
  return {id: fileBroker.expose(r.filePaths[0], { persist: false }), name: path.basename(r.filePaths[0])};
});

ipcMain.handle('export:pick-output', async (e, defaultName) => {
  const r = await dialog.showSaveDialog(adminWin, {
    title: trUi('Save Video', 'Save Video'),
    defaultPath: defaultName || 'Phase-Visualizer.mp4',
    filters: [{ name: 'MP4 Video', extensions: ['mp4'] }],
  });
  if (r.canceled || !r.filePath) return null;
  return fileBroker.grant(r.filePath, { write: true });
});

/* Starts the export job. It is a separate function from the IPC handler.
   The reason is that the self test (--smoke-export) does the same thing without a window.
   invocation: the exporter uses a separate window and a separate preload
   Therefore, anything broken there will not show up in any other test. */
async function startExportJob(opts) {
  if (exportState) return { ok: false, error: 'An export is already running.' };
  opts = opts || {};
  let audioPath, outputPath;
  try { audioPath = fileBroker.resolve(opts.audioPath); outputPath = fileBroker.resolve(opts.outputPath, true); }
  catch { return { ok: false, error: 'PHASE_RESOURCE_DENIED' }; }
  /* The paths come from the panel or MCP. overwrite with ffmpeg -y and
     It also counts addresses like tcp:// or pipe: as output: MCP's rule is here
     is also a valid, native, absolute .mp4. */
  if (typeof audioPath !== 'string' || !path.isAbsolute(audioPath) || !fs.existsSync(audioPath)) {
    return { ok: false, error: 'Audio file not found.' };
  }
  if (!outputPath) return { ok: false, error: 'No output path was chosen.' };
  const outBad = require('./export-path-policy').badOutPath(outputPath, ['mp4']);
  if (outBad) return { ok: false, error: 'Invalid output path: ' + outBad };

  const stagedOutput = path.join(fileBroker.tempRoot, 'export-' + require('crypto').randomBytes(16).toString('hex') + '.mp4');
  const [w, h] = RES_MAP[opts.resolution] || RES_MAP['1080p'];
  const fps = opts.fps === 30 ? 30 : 60;

  // Respect the chosen encoder; switching to CPU is an explicit user decision.
  const encoder = opts.encoder === 'gpu' ? 'gpu' : 'cpu';
  if (encoder === 'gpu' && !(await detectGpuEncoder())) return {ok:false,error:'NVENC недоступен. Выберите кодировщик CPU и повторите экспорт.'};
  const speed = ['fast', 'balanced', 'quality'].includes(opts.speed) ? opts.speed : 'balanced';
  const videoArgs = buildVideoArgs(encoder, opts.quality, speed);

  // Copy audio stream losslessly (mp4 compatible codec). If not, go back to transparent AAC.
  const ext = path.extname(audioPath).toLowerCase();
  const audioCopy = ['.mp3', '.m4a', '.aac'].includes(ext);
  const audioArgs = audioCopy ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '320k'];

  const args = [
    '-y',
    '-f', 'rawvideo',
    '-pixel_format', 'rgba',
    '-video_size', `${w}x${h}`,
    '-framerate', String(fps),
    '-thread_queue_size', '1024', // large queue for raw frame input (prevents pipeline stall)
    '-i', 'pipe:0',
    '-i', audioPath,
    '-map', '0:v:0',
    '-map', '1:a:0',
    ...videoArgs,
    ...audioArgs,
    '-movflags', '+ faststart',
    '-shortest',
    stagedOutput,
  ];

  const ff = resolveFfmpeg();
  let audioBuf;
  try {
    audioBuf = fs.readFileSync(audioPath);
  } catch (err) {
    return { ok: false, error: 'Could not read the audio file: ' + err.message };
  }

  let track = {
    title: path.basename(audioPath, path.extname(audioPath)),
    artist: '',
    album: '',
    artwork: '',
  };
  try {
    const read = await require('../shared/audio-tags.js').readAudioTags(ff, audioPath, track.title);
    if (read) track = read;
  } catch { /* If there is no tag, the file name is sufficient */ }

  try {
    ffmpegProc = spawn(ff, args, { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
  } catch (err) {
    return { ok: false, error: 'Could not start FFmpeg: ' + err.message };
  }

  exportState = { outputPath, stagedOutput, expectedBytes: w * h * 4, nextFrame: 0, ffErr: '', encoder, finishAt: 0, cancel: false };
  notifyAdmin('export-progress', { phase: 'start', encoder });
  ffmpegProc.stderr.on('data', (d) => {
    if (!exportState) return;
    exportState.ffErr += d.toString();
    if (exportState.ffErr.length > 8000) exportState.ffErr = exportState.ffErr.slice(-8000);
  });
  ffmpegProc.stdin.on('error', () => {}); // swallow EPIPE on cancellation/closing
  ffmpegProc.on('error', (err) => finalizeExport('error', 'FFmpeg error: ' + err.message));
  const onFfClosed = (code) => {
    // Not when the time is up, but when the process is actually closed. null code second
    // waits for the numerical result of the event; The early 'ok' interface was misleading.
    if (!exportState || code == null) return;
    if (code === 0) finalizeExport('done');
    else if (exportState.cancel) finalizeExport('cancelled');
    else finalizeExport('error', 'FFmpeg exit code ' + code + '\n' + (exportState.ffErr || '').slice(-1200));
  };
  ffmpegProc.on('exit', onFfClosed);
  ffmpegProc.on('close', onFfClosed);

  // Hidden render window (offscreen canvas; not drawn to screen)
  exportWin = new BrowserWindow({
    width: 320,
    height: 200,
    show: false,
    skipTaskbar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload-exporter.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      nodeIntegrationInWorker: false,
      backgroundThrottling: false,
    },
  });
  ipcMain.registerWindow(exportWin, 'exporter', path.join(__dirname, '..', 'exporter', 'index.html'));
  attachSmoke(exportWin, 'EXPORT');
  exportWin.on('closed', () => { exportWin = null; });
  exportWin.webContents.on('render-process-gone', () => {
    if (!exportState) return;
    if (exportState.finishAt) {
      endExportStdin();
      return;
    }
    finalizeExport('error', 'The render process closed. Export was stopped.', { keep: true });
  });

  try {
    await exportWin.loadFile(path.join(__dirname, '..', 'exporter', 'index.html'));
  } catch (err) {
    finalizeExport('error', 'Could not load rendering window: ' + err.message);
    return { ok: false, error: 'The render window could not be loaded.' };
  }

  const ab = audioBuf.buffer.slice(audioBuf.byteOffset, audioBuf.byteOffset + audioBuf.byteLength);
  exportWin.webContents.send('export:job', {
    // Studio presets: without these the exporter would draw 'custom' mode blank
    presets: presetsStore.list(),
    audioBuffer: ab,
    width: w,
    height: h,
    fps,
    cfg: currentConfig || {},
    /* The name of the file, its cover, and — if tracking is on — the library mention.
       The regular promise file is not replaced with the library. */
    track,
    platform: process.platform,
    lyricsLibrary: configFollowsLyrics(currentConfig) ? lyricsSnapshot() : [],
  });

  return { ok: true };
}

ipcMain.handle('export:start', (e, opts) => startExportJob(opts));

// Waits until export finishes (only uses selftest)
function awaitExportDone(timeoutMs) {
  const limit = Date.now() + (timeoutMs || 120000);
  return new Promise((resolve) => {
    const tick = () => {
      if (!exportState) return resolve(true);
      if (Date.now() > limit) return resolve(false);
      setTimeout(tick, 200);
    };
    tick();
  });
}

ipcMain.handle('export:cancel', () => {
  if (exportState) exportState.cancel = true;
  return true;
});

// Write an RGBA frame to ffmpeg.stdin; Wait for "drain" for back pressure.
ipcMain.handle('export:frame', async (e, data, index) => {
  if (!exportState || exportState.cancel || !ffmpegProc || !ffmpegProc.stdin.writable) {
    return { cancel: true };
  }
  if (data.byteLength !== exportState.expectedBytes || index !== exportState.nextFrame) throw new Error('PHASE_FRAME_ORDER_OR_SIZE');
  exportState.nextFrame++;
  const buf = Buffer.from(data); // RGBA bytes (copied)
  const ok = ffmpegProc.stdin.write(buf);
  if (!ok) {
    // If the buffer is full, ffmpeg is running. Considering the job unsuccessful when time expires
    // was removing the bar and cancellation; actual closure or cancellation is pending.
    const drained = await new Promise((res) => {
      const s = ffmpegProc && ffmpegProc.stdin;
      if (!s) return res(false);
      let settled = false;
      const done = (v) => {
        if (settled) return;
        settled = true;
        clearInterval(poll);
        s.removeListener('drain', onDrain);
        s.removeListener('close', onClose);
        res(v);
      };
      const onDrain = () => done(true);
      const onClose = () => done(false);
      const poll = setInterval(() => {
        if (!exportState || exportState.cancel) done(false);
      }, 200);
      s.once('drain', onDrain);
      s.once('close', onClose);
    });
    if (!exportState || exportState.cancel) return { cancel: true };
    if (!drained) {
      finalizeExport('error', 'The encoder pipe closed. Export was stopped.');
      return { cancel: true };
    }
  }
  return { cancel: !!(exportState && exportState.cancel) };
});

ipcMain.on('export:ready', (e, total) => {
  notifyAdmin('export-progress', { phase: 'render', done: 0, total });
});
ipcMain.on('export:progress', (e, p) => {
  notifyAdmin('export-progress', { phase: 'render', done: p.done, total: p.total });
});
function endExportStdin() {
  const proc = ffmpegProc;
  if (!proc || !proc.stdin || proc.stdin.destroyed) return;
  try { proc.stdin.end(); } catch { /* closed */ }
}

ipcMain.on('export:finish', () => {
  // All frames written: close stdin -> ffmpeg finishes remaining encoding and issues 'exit'.
  // The interface does not close here. OK or error comes with the exit code of the process.
  notifyAdmin('export-progress', { phase: 'encode' });
  if (exportState) exportState.finishAt = Date.now();
  endExportStdin();
});
ipcMain.on('export:cancelled', () => finalizeExport('cancelled'));
ipcMain.on('export:error', (e, msg) => finalizeExport('error', msg));

function finalizeExport(status, message, opts) {
  if (!exportState) return; // tek sefer
  const out = exportState.outputPath;
  const staged = exportState.stagedOutput;
  const encoder = exportState.encoder;
  exportState = null;

  const proc = ffmpegProc;
  if (status !== 'done' && ffmpegProc) {
    try { ffmpegProc.stdin.destroy(); } catch {}
    try { ffmpegProc.kill(); } catch {}
  }
  ffmpegProc = null;

  if (exportWin && !exportWin.isDestroyed()) {
    try { exportWin.destroy(); } catch {}
  }
  exportWin = null;

  if (status === 'done') {
    try { fs.copyFileSync(staged, out); } catch { status = 'error'; message = 'PHASE_OUTPUT_COMMIT_FAILED'; }
  }
  // Clear unfinished file (cancel/error). Collapsing image process
  // may have written the file; that copy remains in place, the process stops.
  if (staged) removePartial(staged, proc);

  notifyAdmin('export-done', { status, output: out, message: message || '', encoder });
}

// ----------------------------------------------------------------------------
// Application lifecycle
// ----------------------------------------------------------------------------
app.whenReady().then(async () => {
  networkPolicy.installOnSession(session.defaultSession, { allowFile: fileBroker.approvedFileURL });
  // Diagnostic mode: runs the bundled device listing path without GUI.
  // Writes output to both the console and the %APPDATA%/soundvisualizer/diag.log file
  // (the file is required because portable exe does not return console output).
  if (process.argv.includes('--diag')) {
    const logPath = path.join(app.getPath('userData'), 'diag.log');
    try { fs.mkdirSync(path.dirname(logPath), { recursive: true }); } catch {}
    if (!process.env.SV_DEBUG_FILE) process.env.SV_DEBUG_FILE = logPath;
    const lines = [];
    const L = (...a) => {
      const s = a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ');
      lines.push(s);
      console.log(s);
    };
    L('[DIAG] ' + new Date().toISOString());
    L('[DIAG] platform=', process.platform, 'execPath=', process.execPath);
    L('[DIAG] resourcesPath=', process.resourcesPath || '(unavailable)');
    L('[DIAG] __dirname=', __dirname);
    L('[DIAG] PATH has node dir?', (process.env.PATH || '').toLowerCase().includes('nodejs'));
    try {
      const devs = await nativeAudio.listDevices();
      L('[DIAG] listDevices count =', Array.isArray(devs) ? devs.length : 'NOT-ARRAY');
      L('[DIAG] devices =', JSON.stringify(devs));
    } catch (e) {
      L('[DIAG] listDevices threw:', (e && e.message) || String(e));
    }
    try { fs.writeFileSync(logPath, lines.join('\n') + '\n', { flag: 'a' }); } catch {}
    app.quit();
    return;
  }

  /* Another copy using the same settings folder (#564). The question is above all
     BEFORE: if the user switches to the working copy, without starting anything, this copy
     It should close without writing anything. */
  if (!AUTOMATION_RUN && !(await checkOtherCopies())) return;

  /* File read ONCE: both configuration and watchdog learning state
     come from the same bytes. If he writes another copy in between, the two will separate and
     the guard would mistake content that this copy had never seen as "ours". */
  let startupSettings = null;
  try { startupSettings = fileBroker.read(SETTINGS_PATH, undefined, importPolicy.LIMITS.json); } catch { startupSettings = null; if (fs.existsSync(SETTINGS_PATH)) profileWriteBlocked = true; }
  if (!AUTOMATION_RUN) {
    settingsGuard.remember(startupSettings);
    settingsGuardOn = true;
  }
  startInstanceRegistry();

  try {
    currentConfig = startupSettings ? phaseConfig.strip(importPolicy.validateObject(SettingsGuard.parse(startupSettings))) : null;
  } catch {
    currentConfig = null; if (fs.existsSync(SETTINGS_PATH)) profileWriteBlocked = true;
  }
  syncNowPlaying();
  /* Preset store starts being read in the background (#574): when windows is opened
     Thousands of files are largely finished reading by the time you request the list
     happens and the main process is not kept waiting in the meantime. */
  presetsStore.warm().then(() => {
    presetsStore.watch((delta) => {
      if (!imports.busy() && delta && (delta.upsert.length || delta.remove.length)) broadcastPresetDelta(delta.upsert, delta.remove);
    });
  }).catch(() => {});

  // The protocol through which the media layer reads video files. only
  // opens the file SELECTED in the configuration; global file system to the page
  // does not grant access.
  protocol.handle('sv-media', (request) => require('./phase-media').serve(fileBroker, request));

  protocol.handle('sv-logo', async (request) => {
    try {
      const u = new URL(request.url);
      const id = decodeURIComponent((u.pathname || '').replace(/^\//, '') || u.hostname || '');
      const entry = await logoLibrary.readBytes(logoLibDir(), id);
      if (!entry || !entry.buf) return new Response('not found', { status: 404 });
      importPolicy.imageInfo(entry.buf);
      const headers = new Headers();
      if (entry.mime) headers.set('Content-Type', entry.mime);
      headers.set('Cache-Control', 'private, max-age=300');
      return new Response(new Uint8Array(entry.buf), { status: 200, headers });
    } catch {
      return new Response('error', { status: 500 });
    }
  });

  /* MilkDrop thumbnails (#575). The address is not a path, the content is
     key: file is read from thumbnail folder only. key
     Since it derives from the content, it does not change and can remain in the cache indefinitely. */
  protocol.handle('sv-thumb', async (request) => {
    const file = mdThumbs.fileForUrl(thumbDir(), request.url);
    if (!file) return new Response('not found', { status: 404 });
    try {
      const buf = await fs.promises.readFile(file);
      return new Response(new Uint8Array(buf), {
        status: 200,
        headers: { 'Content-Type': 'image/webp', 'Cache-Control': 'private, max-age=31536000, immutable' },
      });
    } catch {
      return new Response('not found', { status: 404 });
    }
  });

  /* Camera permission is granted only to our own windows.

     In automation modes (--smoke, --shots) THE CAMERA WILL NEVER TURN ON. saved
     If the media layer is turned on in the settings and the source is a webcam, these tools
     was actually turning on the camera: the operating system camera indicator lights up and
     The user's room could enter the images produced. a test or
     It is not acceptable for the document tool to open the camera silently.

     Control is at the permission layer, because turning off configuration in individual places
     Not enough: a new code path can still call getUserMedia. here
     When rejected, the call fails no matter which way it comes and the media
     layer already considers this as an error. */
  const sess = require('electron').session.defaultSession;
  ipcMain.installSession(sess);
  createAdminWindow();
  // Phase: no update scheduler before the trusted updater is implemented.

  // Broadcast server and OSC receiver are turned on according to registered settings

  // Report screen changes to admin
  screen.on('display-added', () => notifyAdmin('displays-changed', getDisplayList()));
  screen.on('display-removed', () => notifyAdmin('displays-changed', getDisplayList()));
  screen.on('display-metrics-changed', () => notifyAdmin('displays-changed', getDisplayList()));

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createAdminWindow();
  });


});


// ----------------------------------------------------------------------------
// Self test (--smoke)
//
// Opens EVERY saved visualizer mode and EVERY background sequentially, console
// collects his mistakes. Since mods are manually installed with the <script> tag (packer
// n/a), forgetting to add a new mode to one of the three HTML will cause a silent error.
// he would open it; this test makes it noisy.
// ----------------------------------------------------------------------------
// Phase: upstream smoke scenarios are not part of the production entry.
function shutdownCleanup() {
  quitting = true; // accident protection must not be activated during closing
  flushSettings(); // Don't let the merged record remain pending
  mediaSession.stop();
  nativeAudio.stopCapture();
  syncKeepAwake(); // quitting: quit the screen
}

app.on('before-quit', (e) => {
  if (forceQuitApp || SMOKE) {
    shutdownCleanup();
    return;
  }
  const cfg = currentConfig || loadSettings();
  if (cfg?.power?.confirmClose && anyVisualizerOpen()) {
    e.preventDefault();
    confirmCloseIfNeeded(adminWin).then((confirmed) => {
      if (confirmed) {
        forceQuitApp = true;
        app.quit();
      }
    });
    return;
  }
  shutdownCleanup();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// ----------------------------------------------------------------------------
// SHOTS — Screenshot generator for README (dev tool, `--shots`)
// interface and visualizer by injecting a synthetic (fake) audio frame
// It shows "live" and saves it as a PNG under docs/screenshots/. The actual sound is not captured.
// ----------------------------------------------------------------------------
// Phase: screenshot automation stays in upstream history, outside production.
