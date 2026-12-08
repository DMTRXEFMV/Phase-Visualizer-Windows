/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* BINARY FORMAT OF AUDIO FRAME — between the capture assistant and the main process.

   The helper (loopback-helper.js) runs in a separate process and transfers frames to stdout.
   writes, main process (native-audio.js) reads. Two constants and placement
   takes it from here: If one of them changed and the other did not change, the frames would slide silently.

   Layout (7174 bytes):
     0..1 mark 0xAA 0x55
     2..5 sample rate, UInt32LE
     6 spectrum bytes: 1024, dB scaled, 0..255
     1030 MONO time bytes: 2048, centered on 128, average of left and right
     3078 LEFT channel: 2048
     5126 RIGHT channel: 2048

   WHY TWO CHANNELS (#566). Two channels provided by the auxiliary operating system
   the ring was centering BEFORE writing to the buffer; We were the ones who launched the second channel.
   analysis.js can calculate stereo width and correlation but nothing
   He wasn't feeding, the goniometer was drawing a vertical line with every song.

   The mono array remains THE SAME and is calculated as before: anyone who reads it today
   thing (bands, spectrum, MilkDrop, export) see the same numbers. two
   The channel is added next to it. */

const FFT_SIZE = 2048;
const BINS = FFT_SIZE / 2; // 1024
const MARKER0 = 0xaa;
const MARKER1 = 0x55;
const OFFSET = Object.freeze({
  sampleRate: 2,
  freq: 6,
  time: 6 + BINS,
  left: 6 + BINS + FFT_SIZE,
  right: 6 + BINS + 2 * FFT_SIZE,
});
const FRAME_BYTES = 6 + BINS + 3 * FFT_SIZE;

/* Ring buffers of a resource (device or application). Chronological: newest
   sample probe. The mono buffer itself is the buffer of the old road — the same average,
   same order — so that the number of anything reading mono does not change. */
class SourceRings {
  constructor() {
    this.mono = new Float32Array(FFT_SIZE);
    this.left = new Float32Array(FFT_SIZE);
    this.right = new Float32Array(FFT_SIZE);
  }

  /* Opens the new instance location and returns the index at which to start writing.

     If the part is LONGER than the buffer, only the NEWEST 2048 sample is taken. old road
     here he skips the scroll and writes the EARLIEST 2048 sample of the track;
     only in application capture, as the device callback gives 512 samples
     It could be seen when the pipe became clogged for a moment and a large piece came out. */
  _shift(n) {
    if (n < FFT_SIZE) {
      this.mono.copyWithin(0, n);
      this.left.copyWithin(0, n);
      this.right.copyWithin(0, n);
    }
    return FFT_SIZE - n;
  }

  /* Float32 examples (device callback) interspersed. single channel
     Left and right on a device are the same example: the microphone is really single channel. */
  pushFloat32(f, nCh) {
    const ch = Math.max(1, nCh | 0);
    const samples = (f.length / ch) | 0;
    const n = Math.min(samples, FFT_SIZE);
    const w = this._shift(n);
    const skip = samples - n;
    const M = this.mono, L = this.left, R = this.right;
    for (let i = 0; i < n; i++) {
      const idx = (skip + i) * ch;
      const l = f[idx];
      if (ch > 1) {
        const r = f[idx + 1];
        M[w + i] = (l + r) * 0.5;
        L[w + i] = l;
        R[w + i] = r;
      } else {
        M[w + i] = l;
        L[w + i] = l;
        R[w + i] = l;
      }
    }
  }

  /* Raw stream of application capture: float32 stereo, little endian. Reading
     with readFloatLE — ByteOffset of the buffer returned by the Node from the pool is 4
     It doesn't have to be strict and an unaligned view would throw a RangeError. */
  pushStereoLE(buf, frames) {
    const n = Math.min(frames, FFT_SIZE);
    const w = this._shift(n);
    const skip = frames - n;
    const M = this.mono, L = this.left, R = this.right;
    for (let i = 0; i < n; i++) {
      const off = (skip + i) * 8;
      const l = buf.readFloatLE(off);
      const r = buf.readFloatLE(off + 4);
      M[w + i] = (l + r) * 0.5;
      L[w + i] = l;
      R[w + i] = r;
    }
  }

  reset() {
    this.mono.fill(0);
    this.left.fill(0);
    this.right.fill(0);
  }
}

/* It confuses resources. Normalization by number of sources MIXED
   (1/√n) and calculated once; collection order source order — old
   It's exactly the same as the mono mix on the road. */
function mixSources(out, sources, norm) {
  const count = sources.length;
  const k = typeof norm === 'number' ? norm : 1 / Math.sqrt(Math.max(1, count));
  const M = out.mono, L = out.left, R = out.right;
  for (let i = 0; i < FFT_SIZE; i++) {
    let m = 0, l = 0, r = 0;
    for (let s = 0; s < count; s++) {
      const src = sources[s];
      m += src.mono[i];
      l += src.left[i];
      r += src.right[i];
    }
    M[i] = m * k;
    L[i] = l * k;
    R[i] = r * k;
  }
}

/* -1..1 writes samples to 128 centered bytes. Trimming and rounding obsolete
   path: NaN is passed as is and dropped to byte 0. */
function writeTime(buf, offset, ring) {
  for (let i = 0; i < FFT_SIZE; i++) {
    let s = ring[i];
    s = s < -1 ? -1 : s > 1 ? 1 : s;
    buf[offset + i] = (128 + s * 127) | 0;
  }
}

/* The object from the bytes of a frame to the reader. Each series COPY: source
   The buffer is reused for the next frame. */
function parseFrame(frame) {
  const part = (at, n) => Uint8Array.prototype.slice.call(frame, at, at + n);
  return {
    sampleRate: frame.readUInt32LE(OFFSET.sampleRate),
    freq: part(OFFSET.freq, BINS),
    time: part(OFFSET.time, FFT_SIZE),
    left: part(OFFSET.left, FFT_SIZE),
    right: part(OFFSET.right, FFT_SIZE),
  };
}

module.exports = {
  FFT_SIZE, BINS, MARKER0, MARKER1, OFFSET, FRAME_BYTES,
  SourceRings, mixSources, writeTime, parseFrame,
};
