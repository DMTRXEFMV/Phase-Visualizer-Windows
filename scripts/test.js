/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Test runner: enumerate test files explicitly for portability. Node 22 added glob support to --test; Node 20 treats the glob as a filename, while Node 24 may treat a directory as a module. CI uses multiple Node versions, so the same invocation must work across them. */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

const root = path.join(__dirname, '..');
const dir = path.join(root, 'tests');

function collect(d) {
  const out = [];
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) out.push(...collect(p));
    else if (e.name.endsWith('.test.js')) out.push(p);
  }
  return out.sort();
}

const files = fs.existsSync(dir) ? collect(dir) : [];
if (!files.length) {
  console.error("No test files under tests/");
  process.exit(1);
}

/* Check documentation claims against the count reported by the test run. Prior incorrect counts in commit messages, roadmap cells and badges were otherwise undetected. The historical 703 count at v3.1.0 release stays fixed; only current-main claims are matched. */
const CLAIMS = [
  ['README.md', /tests-(\d+)%20passing/, 'test badge'],
  ['README.md', /\*\*(\d+) unit tests, all passing\.\*\*/, "Tests section"],
  ['README.tr.md', /test-(\d+)%20geçiyor/, 'test badge'],
  ['README.tr.md', /\*\*(\d+) birim testi, hepsi geçiyor\.\*\*/, "Tests section"],
  ['ROADMAP.md', /\*\*(\d+) unit tests, all passing\*\* on `main`/, 'Verifiability'],
];

function checkClaims(total) {
  const bad = [];
  for (const [file, re, where] of CLAIMS) {
    const p = path.join(root, file);
    let text;
    try { text = fs.readFileSync(p, 'utf8'); } catch { continue; }
    const m = text.match(re);
    if (!m) bad.push(file + ' -> ' + where + ": no claim found; the pattern may have changed");
    else if (Number(m[1]) !== total) bad.push(file + ' -> ' + where + ': ' + m[1] + ", actual " + total);
  }
  if (!bad.length) return true;
  console.error('');
  console.error("Documented test counts differ from the actual run:");
  for (const b of bad) console.error('  ' + b);
  console.error("Actual count: " + total);
  console.error('');
  return false;
}

/* Validate the roadmap status table. Every release needs a version column, and each note must remain concise. After v3.1.4 the table once still ended at v3.1.3; a MilkDrop note had also grown to 13,358 characters. Limit note cells in every table to 400 characters; detailed changes belong in release sections. */
const MAX_NOTE = 400;

function checkRoadmap() {
  const p = path.join(root, 'ROADMAP.md');
  let text;
  try { text = fs.readFileSync(p, 'utf8'); } catch { return true; }
  const bad = [];
  const cur = /\*\*Current release: (v[\d.]+)\*\*/.exec(text);
  if (!cur) bad.push("Could not find the \"Current release\" row");
  const lines = text.split(/\r?\n/);
  const head = lines.findIndex((l) => l.startsWith('| Feature | v1.3.1 |'));
  if (head < 0) bad.push("Could not find the status table header");
  if (head >= 0 && cur) {
    const cells = lines[head].split('|').map((c) => c.trim());
    // ['', 'Feature', versions..., 'Note', '']
    const last = cells[cells.length - 3].replace(/\*/g, '');
    if (last !== cur[1]) {
      bad.push("Last version column is " + last + ", published version is " + cur[1]);
    }
    const width = cells.length;
    for (let i = head + 2; i < lines.length && lines[i].startsWith('|'); i++) {
      const row = lines[i].split('|');
      const name = row[1].trim();
      if (row.length !== width) {
        bad.push('"' + name + "\" row has " + (row.length - 3) + " version cells; header has " + (width - 3));
      }
    }
  }
  /* Apply the note-length limit to every table, not just the status table. */
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!l.startsWith('|')) continue;
    const row = l.split('|');
    if (row.length < 4) continue;
    for (let c = 2; c < row.length - 1; c++) {
      const cell = row[c].trim();
      if (cell.length > MAX_NOTE) {
        bad.push("row " + (i + 1) + ', "' + row[1].trim().slice(0, 40) + "\" cell has " +
          cell.length + " characters (limit " + MAX_NOTE + "): move detail into the release section");
      }
    }
  }
  if (!bad.length) return true;
  console.error('');
  console.error('ROADMAP durum tablosu:');
  for (const b of bad) console.error('  ' + b);
  console.error('');
  return false;
}

if (!checkRoadmap()) process.exit(1);

/* Skip count validation for filtered runs because the resulting total is intentionally incomplete. */
const extra = process.argv.slice(2);
const tap = extra.length ? null : path.join(os.tmpdir(), 'sv-test-' + process.pid + '.tap');

const args = ['--test'].concat(extra);
if (tap) {
  args.push('--test-reporter=' + (process.stdout.isTTY ? 'spec' : 'tap'), '--test-reporter-destination=stdout',
            '--test-reporter=tap', '--test-reporter-destination=' + tap);
}
args.push(...files);

const child = spawn(process.execPath, args, { stdio: 'inherit', cwd: root });
child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  let exit = code == null ? 1 : code;
  if (tap) {
    let total = null;
    try {
      const m = fs.readFileSync(tap, 'utf8').match(/^# tests (\d+)$/m);
      if (m) total = Number(m[1]);
    } catch {}
    try { fs.unlinkSync(tap); } catch {}
    /* Do not add a count failure when tests have already failed. */
    if (exit === 0) {
      /* If the reported count cannot be parsed, validation has not run. Fail explicitly rather than showing a false green result; reporter behaviour can differ across Node versions. */
      if (total === null) {
        console.error('');
        console.error('Could not read the test count; documentation claims were NOT CHECKED.');
        console.error('');
        exit = 1;
      } else if (!checkClaims(total)) {
        exit = 1;
      }
    }
  }
  process.exit(exit);
});
