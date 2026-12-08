/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Video library. Same engine as logo library: file under userData
   is copied, only the sv-media address and ID are written to the settings file.
   The ceiling is higher than the logo; The video picker continues to open without copying. */
const { createLibrary } = require('./logo-library');

/* Is the head of the file a video container? In the past, only the extension was looked at:
   A text file named ".mp4" was said to be "added", but it was not opening in the layer.
   MP4/MOV/M4V first box (ftyp; in older QuickTime, moov, mdat, wide, free,
   skip), WebM/MKV EBML signature, AVI RIFF....AVI. Even if the extension is incompatible with the cable
   It is considered a real video; The browser decodes it from the content.
   The first four bytes of the ISO box are the size of the box: 0 (to end of file), 1
   (64 bit size) or 8 to file size. In the past, only the island was looked after
   and a text file with "free" from the 4th byte was considered a video; first of the text
   When read as four bytes, it is at least ~539 MB, larger than the file. */
const ISO_BOXES = ['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip', 'pnot'];
function isVideoHead(b, total) {
  if (!b || b.length < 8) return false;
  if (ISO_BOXES.indexOf(b.toString('latin1', 4, 8)) >= 0) {
    const size = b.readUInt32BE(0);
    if (size === 0 || size === 1) return true;
    return size >= 8 && (!(total > 0) || size <= total);
  }
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return true;
  if (b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'AVI ') return true;
  return false;
}

module.exports = createLibrary({
  sniff: isVideoHead,
  ext: ['.mp4', '.m4v', '.webm', '.mkv', '.mov', '.avi'],
  mime: {
    '.mp4': 'video/mp4',
    '.m4v': 'video/mp4',
    '.webm': 'video/webm',
    '.mkv': 'video/x-matroska',
    '.mov': 'video/quicktime',
    '.avi': 'video/x-msvideo',
  },
  maxBytes: 512 * 1024 * 1024,
  idPrefix: 'vid',
  kindOf: () => 'video',
});
module.exports.isVideoHead = isVideoHead;
