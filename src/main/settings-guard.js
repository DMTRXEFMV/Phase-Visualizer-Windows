/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* GUARD OF THE TUNINGS FILE (#564).

   Duplicate warning works between new versions; but v3.1.4 and earlier
   it doesn't write to the registry at all, modifying the file in a text editor
   The user does not write either. The real harm is independent of the warning: this copy
   settings.json with its old configuration AFTER someone else changed it
   crushes and that change disappears without a trace.

   The guard asks in what state this copy last left the file (whether it was read or not).
   the content he wrote) remembers. If the content on the disk differs from this,
   someone else changed it; This copy should NOT be overwritten and should prompt the user.

   Comparison WITH CONTENT: first size and modification time (cheap), only
   Summary of content if they are different. Thus
     - a program that touches the file and does not change the content (backup,
       virus scanner) does not ignore conflicts;
     - conflict when self test writes the file back with the SAME content on close
       does not make it count - it returns to the state that the copy knows.

   Two situations that do not decide:
     - file NO: typing will rebuild it, crushing no one's changes;
     - file CANNOT be read (someone else is typing at the moment): `null` returns, a
       The next inspection decides. */

const fs = require('./phase-files').fs;
const crypto = require('crypto');

function digest(buf) {
  return crypto.createHash('sha1').update(buf).digest('hex');
}

function toBuffer(content) {
  if (Buffer.isBuffer(content)) return content;
  return Buffer.from(String(content), 'utf8');
}

class SettingsGuard {
  constructor(file, fsMod) {
    this.file = file;
    this.fs = fsMod || fs;
    /* null: There is no known situation yet, the guard does not decide. */
    this.known = null;
  }

  _stat() {
    try {
      const s = this.fs.statSync(this.file);
      return { exists: true, size: s.size, mtimeMs: s.mtimeMs };
    } catch (e) {
      return e && e.code === 'ENOENT' ? { exists: false } : null;
    }
  }

  /* This is the state in which the copy left the file. `content` bytes read or written
     or text; `null` means the file does not exist at all. */
  remember(content) {
    if (content == null) {
      this.known = { exists: false };
      return;
    }
    const buf = toBuffer(content);
    const st = this._stat();
    this.known = {
      exists: true,
      hash: digest(buf),
      size: st && st.exists ? st.size : buf.length,
      mtimeMs: st && st.exists ? st.mtimeMs : 0,
    };
  }

  /* Unzip the settings file on disk. Extracting BOM: file in Notepad
     If saved, JSON.parse fires. */
  static parse(content) {
    const text = toBuffer(content).toString('utf8').replace(/^﻿/, '');
    const s = JSON.parse(text);
    if (s && s.audio && s.audio.source && !s.audio.sources) s.audio.sources = [s.audio.source];
    return s;
  }

  /* true — the file is different from how this copy left it: someone else changed it.
     false — same (or no file, or no known state).
     null — currently unreadable; decision making. */
  changed() {
    if (!this.known) return false;
    const st = this._stat();
    if (!st) return null;
    if (!st.exists) return false;
    if (!this.known.exists) return true;
    if (st.size === this.known.size && st.mtimeMs === this.known.mtimeMs) return false;
    let buf;
    try {
      buf = this.fs.readFileSync(this.file);
    } catch {
      return null;
    }
    if (digest(buf) === this.known.hash) {
      /* Content is the same, only time or size information is outdated: next
         Do not let the audit reread it. */
      this.known.size = st.size;
      this.known.mtimeMs = st.mtimeMs;
      return false;
    }
    return true;
  }
}

module.exports = { SettingsGuard, digest };
