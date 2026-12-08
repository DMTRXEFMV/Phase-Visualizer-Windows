/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* DUPLICATES USING THE SAME SETTINGS FOLDER (#564).

   Development (`npm start`), installed and portable builds are all the same user
   is using folder (package.json `name`: soundvisualizer) and none
   He was not aware of the other. Every copy settings.json on every change —
   With its dynamic color theme, it rewrites everything in every piece; last with two copies open
   The one who writes wins and neither of them makes any difference.

   REGISTRY: writes each copy `instances/<pid>.json` every few seconds
   refreshes and deletes when shutting down. The record of the collapsed copy remains in place; that's why
   "works" depends on TWO conditions:
     - record FRESH: last refresh in STALE_MS. The crashed copy is this at the latest
       then it falls.
     - the process LIVES: to see the collapse without waiting for the freshness period. single
       is not enough — the operating system redistributes process IDs and
       The identity of a dead copy can be passed to another program.
   Upon returning from sleep, all records seem stale for a moment and are refreshed the next time.
   comes back; The cost of this is that the warning disappears for a few seconds, harmless.

   It doesn't touch Electron: the tests run in the temporary folder, without opening a window. */

const fs = require('./phase-files').fs;
const path = require('path');

const HEARTBEAT_MS = 4000;
const STALE_MS = 15000;
/* This old record is deleted even if the identity appears to be alive: that identity is no longer
   It is not our copy. */
const PRUNE_MS = 10 * 60 * 1000;

const ROLES = ['app', 'selftest', 'screenshots'];
const KINDS = ['installed', 'portable', 'dev'];

/* Is the process alive? `kill(pid, 0)` does not send a signal, it only tests for existence.
   EPERM: The process exists but another user is considered to be alive. */
function isAlive(pid, kill) {
  const k = kill || process.kill.bind(process);
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    k(pid, 0);
    return true;
  } catch (e) {
    return !!(e && e.code === 'EPERM');
  }
}

/* Which compilation. electron-builder's portable launcher to the application it opens
   returns PORTABLE_EXECUTABLE_FILE/DIR; it is the development that is not packaged. */
function kindOf(env, isPackaged) {
  const e = env || {};
  if (e.PORTABLE_EXECUTABLE_FILE || e.PORTABLE_EXECUTABLE_DIR) return 'portable';
  return isPackaged ? 'installed' : 'dev';
}

/* The path to be shown to the user. `electron.exe` nothing in development
   it doesn't tell, the repository folder does; The file opened in the portable is the user's
   The downloaded .exe is the .exe, not a copy extracted to the temporary folder. */
function exeFor(kind, o) {
  const x = o || {};
  if (kind === 'portable' && x.env && x.env.PORTABLE_EXECUTABLE_FILE) return x.env.PORTABLE_EXECUTABLE_FILE;
  if (kind === 'dev' && x.appPath) return x.appPath;
  return x.execPath || '';
}

/* Record going to disk. Unknown areas are not migrated: folder with other versions
   They are shared and the reader only expects them. */
function entry(o) {
  const x = o || {};
  return {
    pid: x.pid,
    version: String(x.version || ''),
    kind: KINDS.indexOf(x.kind) >= 0 ? x.kind : 'dev',
    role: ROLES.indexOf(x.role) >= 0 ? x.role : 'app',
    exe: String(x.exe || ''),
    startedAt: Number(x.startedAt) || 0,
    updatedAt: Number(x.updatedAt) || 0,
    locale: x.locale === 'ru' || x.locale === 'en' ? x.locale : '',
  };
}

function fileFor(dir, pid) {
  return path.join(dir, pid + '.json');
}

/* First to temp file, then rename: reading copy half written
   Do not see any record. Rename in Windows if the target is currently open
   can fall; in which case it is written directly — if a refresh is lost a
   The next one makes up for it. */
function write(dir, o, fsMod) {
  const f = fsMod || fs;
  const e = entry(o);
  try {
    f.mkdirSync(dir, { recursive: true });
    const target = fileFor(dir, e.pid);
    const tmp = target + '.tmp';
    const text = JSON.stringify(e);
    try {
      f.writeFileSync(tmp, text, 'utf8');
      f.renameSync(tmp, target);
    } catch {
      f.writeFileSync(target, text, 'utf8');
      try { f.unlinkSync(tmp); } catch { /* yoktu */ }
    }
    return true;
  } catch {
    return false;
  }
}

function remove(dir, pid, fsMod) {
  const f = fsMod || fs;
  try {
    f.unlinkSync(fileFor(dir, pid));
    return true;
  } catch {
    return false;
  }
}

/* OTHER copies currently running, oldest first.
   Side effect: deletes dead and very old records. Corrupt file (half written or
   manually corrupted) is skipped and deleted only if it is too old — another
   to avoid deleting the file the copy is currently writing to. */
function live(dir, opts) {
  const o = opts || {};
  const f = o.fs || fs;
  const now = typeof o.now === 'number' ? o.now : Date.now();
  const alive = o.isAlive || ((pid) => isAlive(pid));
  const self = o.selfPid;
  let names;
  try {
    names = f.readdirSync(dir);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    if (!/^\d+\.json$/.test(name)) continue;
    const file = path.join(dir, name);
    let data = null;
    try {
      data = entry(JSON.parse(f.readFileSync(file, 'utf8')));
    } catch {
      data = null;
    }
    if (!data || !Number.isInteger(data.pid)) {
      try {
        const st = f.statSync(file);
        if (now - st.mtimeMs > PRUNE_MS) f.unlinkSync(file);
      } catch { /* someone else deleted it */ }
      continue;
    }
    if (data.pid === self) continue;
    const age = now - data.updatedAt;
    const running = alive(data.pid);
    if (!running || age > PRUNE_MS) {
      try { f.unlinkSync(file); } catch { /* someone else deleted it */ }
      continue;
    }
    if (age > STALE_MS) continue;
    out.push(data);
  }
  out.sort((a, b) => a.startedAt - b.startedAt || a.pid - b.pid);
  return out;
}

/* Has it changed? The panel is only notified when the cluster changes; at every refresh
   not. Refresh time is not included in the comparison. */
function signature(list) {
  return (list || [])
    .map((e) => [e.pid, e.role, e.kind, e.version, e.exe, e.startedAt].join('|'))
    .sort()
    .join('\n');
}

module.exports = {
  HEARTBEAT_MS,
  STALE_MS,
  PRUNE_MS,
  ROLES,
  KINDS,
  isAlive,
  kindOf,
  exeFor,
  entry,
  fileFor,
  write,
  remove,
  live,
  signature,
};
