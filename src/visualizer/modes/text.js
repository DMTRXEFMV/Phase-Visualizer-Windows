/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Text and lyrics layer.

   It uses the visualizer contract (new Mode(canvas) / draw / dispose),
   so that it can be placed in the desired order as a layer: the background of the word
   It may need to be above but below the particles.

   Three sources:
     'static' — fixed text
     'lyrics' — timed lyric (with karaoke emphasis) from LRC/SRT file
     'now' — track information

   Font size is given in proportion to the SHORT edge of the screen; same scene 1080p
   so that it looks the same on the monitor and the 4K projector. render in pixels
   When the resolution changes, the text would be lost. */
(function () {
  const TAU = Math.PI * 2;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

  /* Playing track navigation in main: short pause at the end, ease in between.
     The duration depends on the overflow length; a few pixels bleed in one frame
     it doesn't end. The speed multiplier divides this time. */
  function overflowAlong(clock, overPx, fontPx, speed) {
    const rate = Math.max(0.15, speed || 1);
    const cruise = Math.max(1, fontPx) * 3;
    const travel = Math.max(0.85, overPx / cruise) / rate;
    const pause = 0.28 / rate;
    const half = pause + travel;
    let local = clock % (half * 2);
    const ease = (u) => {
      const x = u < 0 ? 0 : u > 1 ? 1 : u;
      return x * x * (3 - 2 * x);
    };
    if (local < pause) return 0;
    if (local < half) return overPx * ease((local - pause) / travel);
    if (local < half + pause) return overPx;
    return overPx * (1 - ease((local - half - pause) / travel));
  }

  /* Desktop processes see the same Date.now() value. Browser and OBS
     on another machine, SVServerNow pulls the offset to the server time. */
  function wallNow() {
    const box = window.SVServerNow;
    const off = box && isFinite(box.offset) ? box.offset : 0;
    return Date.now() + off;
  }

  /* If there is no anchor, the screen's own opening time. If there are anchors, all windows
     sees the same duration; play, pause and stop come from there. */
  function manualLyricTime(frameT) {
    const run = window.SVLyricsRun;
    const clock = window.SVLyricsClock;
    if (run && run.anchor && clock && clock.resolve) return clock.resolve(run.anchor, wallNow());
    return frameT;
  }

  function colorsOf(cfg) {
    const c = (cfg.background && cfg.background.gradient && cfg.background.gradient.colors) || [];
    return c.length ? c : ['#ffffff', '#7c5cff'];
  }
  function paletteAt(cfg, pos) {
    const cols = colorsOf(cfg);
    const x = clamp(pos, 0, 0.9999) * (cols.length - 1);
    const i = Math.floor(x);
    const f = x - i;
    const a = window.SV.hexToRgb01(cols[i]);
    const b = window.SV.hexToRgb01(cols[Math.min(cols.length - 1, i + 1)]);
    return [
      ((a[0] + (b[0] - a[0]) * f) * 255) | 0,
      ((a[1] + (b[1] - a[1]) * f) * 255) | 0,
      ((a[2] + (b[2] - a[2]) * f) * 255) | 0,
    ];
  }
  const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;

  /* Only the template's own placeholders are translated; Even though the flag remains
     as well as any other text ("Stage", "Logo") written by the user
     is drawn. */
  const PLACEHOLDERS = ['ARTIST NAME', 'TRACK TITLE'];

  class TextMode {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.doc = null;
      this.docSrc = '';
      this.t0 = 0;
      this.lastLine = -1;
      this.lastNow = '';
      this.lineAge = 0;
      this.marquee = 0;
      this.scrollT = 0;
      this.scrollKey = '';
    }
    resize() {}

    _ensureLyrics(t) {
      /* The key is the text itself. Summary looking at each 17th letter, same length
         It often missed a single-digit time correction and the screen
         he was drawing in old time (#695). The string is the same unless the setting changes
         is the application; comparison is cheap. */
      const src = t.lyricsSource || '';
      if (src === this.docSrc) return;
      this.docSrc = src;
      this.doc = src && window.SVLyrics ? window.SVLyrics.parse(src) : null;
    }

    draw(audio, cfg, t, dt) {
      const ctx = this.ctx;
      const W = this.canvas.width;
      const H = this.canvas.height;
      const step = Math.min(0.05, dt || 0.016);
      ctx.clearRect(0, 0, W, H);
      const T = cfg.text || {};
      const isStandaloneText = cfg.visualizer && cfg.visualizer.type === 'text';
      if (!isStandaloneText && T.enabled === false) return;

      const minDim = Math.min(W, H);
      const size = Math.max(8, (T.size == null ? 0.09 : T.size) * minDim);
      const weight = T.weight || 700;
      const family = T.font || 'system-ui, -apple-system, Segoe UI, Roboto, sans-serif';
      ctx.font = weight + ' ' + size.toFixed(1) + 'px ' + family;
      ctx.textBaseline = 'middle';
      ctx.textAlign = T.align || 'center';

      const sens = (cfg.visualizer && cfg.visualizer.sensitivity) || 1;
      const level = clamp(audio.level * sens, 0, 1.4);
      const bass = clamp(audio.bass * sens, 0, 1.4);

      let content = '';
      let progress = 0;
      let wordIndex = -1;
      let words = null;

      const src = T.source || 'static';
      if (src === 'lyrics') {
        /* If tracking is off or not Windows there is no use: promise, manually
           remains with the uploaded file. The clock starts when the screen is turned on; from the panel
           If there is an incoming anchor, all screens share it. */
        const sync = window.SVLyricsSync;
        /* Monitoring is only enabled in a Windows session. Exporting is the same
           uses the convention: macOS and Linux remain in the loaded promise file. */
        const use = (sync && sync.playback) ? sync.playback({
          windows: !!(window.SV_PLATFORM && window.SV_PLATFORM.isWindows),
          follow: T.lyricsFollow === true,
          match: T.lyricsMatch || 'exact',
          library: (window.SVLyricsLib && window.SVLyricsLib.items) || [],
          live: (window.SVNowLive && window.SVNowLive.state) || null,
          manualText: T.lyricsSource || '',
          nowMs: wallNow(),
        }) : null;
        if (use && use.line) {
          content = use.text || '';
          if (content !== this.lyricKey) { this.lyricKey = content; this.lineAge = 0; }
          else this.lineAge += step;
        } else if (use && use.source === 'none') {
          content = '';
        } else {
          const body = use ? (use.text || '') : (T.lyricsSource || '');
          const clock = (use && use.time != null) ? use.time : manualLyricTime(t);
          this._ensureLyrics({ lyricsSource: body });
          if (this.doc && window.SVLyrics) {
            const hit = window.SVLyrics.at(this.doc, clock, T.offset || 0);
            if (hit.index >= 0) {
              content = hit.line.text;
              progress = hit.progress;
              wordIndex = hit.wordIndex;
              words = hit.line.words && hit.line.words.length ? hit.line.words : null;
            }
            if (hit.index !== this.lastLine) { this.lastLine = hit.index; this.lineAge = 0; }
            else this.lineAge += step;
          }
        }
      } else if (src === 'now') {
        /* If there is a piece read from the system, it wins; Otherwise, it falls into handwriting.
           This way, the space is not left empty when no player is open. */
        const live = (T.nowSource || 'system') === 'system'
          && window.SVNowLive && window.SVNowLive.state && window.SVNowLive.state.has
          ? window.SVNowLive.state : null;
        const n = live || T.nowPlaying || {};
        const field = T.field || 'both';
        /* Template placeholder in interface language ("ARTIST NAME" / "ARTIST
           NAME") It used to be written in English, but it also appeared in the Turkish interface.
           That's how it was printed. The text written by the user is not touched. */
        const I = window.SVI18n;
        const fallback = T.placeholder && PLACEHOLDERS.indexOf(T.content) >= 0 && I && typeof I.t === 'function'
          ? I.t(T.content) : (T.content || '');
        if (field === 'title') content = n.title || fallback;
        else if (field === 'artist') content = n.artist || fallback;
        else content = [n.title, n.artist].filter(Boolean).join(' — ') || fallback;
        /* Play the intro animation again when the track changes; fixed text
           Don't keep it like that. It's the same logic as in the lyrics. */
        const key = (n.title || '') + ' ' + (n.artist || '');
        if (key !== this.lastNow) { this.lastNow = key; this.lineAge = 0; }
        else this.lineAge += step;
      } else {
        content = T.content || '';
        this.lineAge += step;
      }
      if (!content) return;

      const defX = T.align === 'left' ? 0.06 : T.align === 'right' ? 0.94 : 0.5;
      const cx = W * (T.x == null ? defX : T.x);
      const cy = H * (T.y == null ? 0.5 : T.y);

      // Login animation
      const anim = T.animation || 'fade';
      const dur = Math.max(0.05, T.animDuration == null ? 0.45 : T.animDuration);
      const k = clamp(this.lineAge / dur, 0, 1);
      const ease = k * k * (3 - 2 * k);

      ctx.save();
      let alpha = 1;
      let ox = 0;
      let oy = 0;
      let scale = 1;
      if (anim === 'fade') alpha = ease;
      else if (anim === 'slideUp') { alpha = ease; oy = (1 - ease) * size * 0.8; }
      else if (anim === 'slideLeft') { alpha = ease; ox = (1 - ease) * size * 1.5; }
      else if (anim === 'scale') { alpha = ease; scale = 0.7 + ease * 0.3; }
      else if (anim === 'none') alpha = 1;

      // Response to sound: pulse and vibration
      const pulse = 1 + bass * (T.audioScale == null ? 0.12 : T.audioScale);
      const jitter = level * (T.audioJitter || 0) * size * 0.15;

      ctx.globalAlpha = clamp(alpha * (T.opacity == null ? 1 : T.opacity), 0, 1);
      ctx.translate(cx + ox, cy + oy);
      ctx.scale(scale * pulse, scale * pulse);

      const drawOne = (text, x, y, fill) => {
        if (T.shadow > 0) {
          ctx.shadowColor = 'rgba(0,0,0,0.75)';
          ctx.shadowBlur = T.shadow * size * 0.3;
          ctx.shadowOffsetY = T.shadow * size * 0.05;
        }
        if (T.outline > 0) {
          ctx.lineWidth = T.outline * size * 0.06;
          ctx.strokeStyle = 'rgba(0,0,0,0.85)';
          ctx.lineJoin = 'round';
          ctx.strokeText(text, x, y);
        }
        ctx.fillStyle = fill;
        ctx.fillText(text, x, y);
        ctx.shadowBlur = 0;
        ctx.shadowOffsetY = 0;
      };

      /* The layer's own mode comes first. The scene visualizer is a backup;
         If only useCustomColor is available on old layers, it is the fixed color. */
      const colorMode = T.colorMode
        || (T.useCustomColor ? 'custom' : null)
        || (cfg.visualizer && cfg.visualizer.colorMode)
        || 'theme';
      let baseColor, hiColor;
      if (colorMode === 'custom') {
        baseColor = window.SV.hexToRgb01(T.color || '#ffffff').map((v) => (v * 255) | 0);
        hiColor = window.SV.hexToRgb01(T.colorHighlight || '#ffd23f').map((v) => (v * 255) | 0);
      } else if (colorMode === 'rainbow') {
        const hsl = (pos) => {
          const h = ((t * 40 + pos * 300) % 360 + 360) % 360;
          const a = h / 60;
          const x = 1 - Math.abs(a % 2 - 1);
          let r = 0, g = 0, b = 0;
          if (a < 1) { r = 1; g = x; }
          else if (a < 2) { r = x; g = 1; }
          else if (a < 3) { g = 1; b = x; }
          else if (a < 4) { g = x; b = 1; }
          else if (a < 5) { r = x; b = 1; }
          else { r = 1; b = x; }
          return [(r * 255) | 0, (g * 255) | 0, (b * 255) | 0];
        };
        baseColor = hsl(0.85);
        hiColor = hsl(0.35);
      } else {
        baseColor = paletteAt(cfg, 0.85);
        hiColor = paletteAt(cfg, 0.35);
      }

      /* The box is set up flush, then trimmed into the canvas. this is the article
         is longer than the visible range (or extends beyond the screen)
         slides back and forth. The measure is independent of conversion; pulse scale display
         It also adds to its width. If ticker is on, that loop is used. */
      const align = T.align || 'center';
      const anchorX = cx + ox;
      const fitScale = Math.max(0.05, scale * pulse);
      const limitPx = Math.min(W * clamp(T.maxWidth == null ? 0.9 : T.maxWidth, 0.15, 1), W);
      const rawLeft = align === 'left' ? anchorX : align === 'right' ? anchorX - limitPx : anchorX - limitPx / 2;
      const slotLeftPx = clamp(rawLeft, 0, W);
      const slotRightPx = clamp(rawLeft + limitPx, 0, W);
      const slotPx = Math.max(0, slotRightPx - slotLeftPx);
      const scrollOn = T.scrollOverflow !== false && !T.marquee;
      const scrollSpeed = clamp(T.scrollSpeed == null ? 1 : T.scrollSpeed, 0.15, 4);
      if (content !== this.scrollKey) {
        this.scrollKey = content;
        this.scrollT = 0;
      }
      if (scrollOn) this.scrollT += step;

      /* Layout based on measured width. Fitted text returns null and old
         remains in line. Overflow text is clipped to the box; x if scrolling is on
         goes back and forth. Karaoke and line delete use the same x so
         The highlight color remains on the spoken word, even when scrolling is on. */
      const placeInSlot = (textWidth) => {
        const textPx = textWidth * fitScale;
        const naturalLeft = align === 'left' ? anchorX : align === 'right' ? anchorX - textPx : anchorX - textPx / 2;
        const hangs = naturalLeft < -0.5 || naturalLeft + textPx > W + 0.5;
        const tooWide = textPx > slotPx + 1;
        if (!hangs && !tooWide) return null;
        const overUser = Math.max(0, (textPx - slotPx) / fitScale);
        const userLeft = (slotLeftPx - anchorX) / fitScale;
        const userW = slotPx / fitScale;
        let x = userLeft;
        if (overUser > 1 && scrollOn) {
          const overPx = overUser * fitScale;
          const along = overflowAlong(this.scrollT, overPx, size * fitScale, scrollSpeed);
          x = userLeft - along / fitScale;
        } else if (align === 'right') {
          x = userLeft + userW - textWidth;
        } else if (align === 'center') {
          x = userLeft + (userW - textWidth) / 2;
        }
        return { userLeft, userW, x };
      };

      const clipSlot = (slot, paint) => {
        ctx.save();
        ctx.beginPath();
        ctx.rect(slot.userLeft, -size * 1.2, slot.userW, size * 2.4);
        ctx.clip();
        const prevAlign = ctx.textAlign;
        ctx.textAlign = 'left';
        paint(slot.x);
        ctx.textAlign = prevAlign;
        ctx.restore();
      };

      const drawScrolled = (text, fill) => {
        const slot = placeInSlot(ctx.measureText(text).width);
        if (!slot) return false;
        clipSlot(slot, (x) => drawOne(text, x, 0, fill));
        return true;
      };

      const lines = String(content).split(/\r?\n/);
      const single = lines.length === 1;
      /* The top alignment puts the top of the box at the anchor; middle, old like box
         the middle of it. This way the promise line also sits at the top of the screen. */
      const vAlign = T.vAlign || 'middle';
      const blockH = Math.max(1, lines.length) * size * 1.2;
      const yBias = vAlign === 'top' ? blockH / 2 : vAlign === 'bottom' ? -blockH / 2 : 0;
      if (yBias) ctx.translate(0, yBias);

      const paintLines = (fill) => {
        const gapY = size * 1.2;
        const y0 = -((lines.length - 1) * gapY) / 2;
        lines.forEach((line, i) => {
          ctx.save();
          ctx.translate(0, y0 + i * gapY);
          if (!drawScrolled(line, fill)) drawOne(line, 0, 0, fill);
          ctx.restore();
        });
      };

      if (T.marquee) {
        // Ticker: text flows continuously in a loop longer than its width
        this.marquee += step * (T.marqueeSpeed == null ? 0.12 : T.marqueeSpeed) * W;
        const wdt = ctx.measureText(content).width + size * 2;
        const off = -((this.marquee % wdt));
        const prevAlign = ctx.textAlign;
        ctx.textAlign = 'left';
        drawOne(content, off - W / 2, 0, rgba(baseColor, 1));
        drawOne(content, off - W / 2 + wdt, 0, rgba(baseColor, 1));
        ctx.textAlign = prevAlign;
      } else if (single && words && T.karaoke !== false) {
        /* Karaoke: the line is not drawn in one piece. Spoken words with emphasis
           in color, the words to come are dim. A single fillText cannot give two colors.
           If the line does not fit in the box, the words are trimmed and shifted together. */
        const parts = words.map((w) => w.text);
        const widths = parts.map((p) => ctx.measureText(p).width);
        const total = widths.reduce((s, w) => s + w, 0);
        const paintWords = (origin) => {
          let x = origin;
          for (let i = 0; i < parts.length; i++) {
            const sung = i <= wordIndex;
            drawOne(parts[i], x, jitter * Math.sin(i * 1.7 + t * 9),
              rgba(sung ? hiColor : baseColor, sung ? 1 : 0.45));
            x += widths[i];
          }
        };
        const slot = placeInSlot(total);
        if (slot) clipSlot(slot, paintWords);
        else {
          const origin = ctx.textAlign === 'center' ? -total / 2
            : ctx.textAlign === 'right' ? -total : 0;
          const prevAlign = ctx.textAlign;
          ctx.textAlign = 'left';
          paintWords(origin);
          ctx.textAlign = prevAlign;
        }
      } else if (single && T.perCharacter) {
        // Letter by letter: each letter responds to one band of the spectrum
        const chars = Array.from(content);
        const widths = chars.map((c) => ctx.measureText(c).width);
        const total = widths.reduce((s, w) => s + w, 0);
        let x = ctx.textAlign === 'center' ? -total / 2
          : ctx.textAlign === 'right' ? -total : 0;
        const prevAlign = ctx.textAlign;
        ctx.textAlign = 'left';
        const bars = audio.getBars(Math.max(1, chars.length), 60, 12000);
        for (let i = 0; i < chars.length; i++) {
          const e = clamp(bars[i] * sens, 0, 1);
          const dy = -e * size * (T.audioLift == null ? 0.25 : T.audioLift);
          drawOne(chars[i], x, dy, rgba(paletteAt(cfg, i / chars.length), 0.55 + e * 0.45));
          x += widths[i];
        }
        ctx.textAlign = prevAlign;
      } else if (single && src === 'lyrics' && T.karaoke !== false && progress > 0) {
        /* If there is no word time, the spoken proportion of the line is deleted with the highlight color.
           Deleting on an overflowing row remains inside the floating box. */
        const wdt = ctx.measureText(content).width;
        const slot = placeInSlot(wdt);
        const paintWipe = (left, at) => {
          drawOne(content, at, 0, rgba(baseColor, 0.45));
          ctx.save();
          ctx.beginPath();
          ctx.rect(left, -size, wdt * progress, size * 2);
          ctx.clip();
          drawOne(content, at, 0, rgba(hiColor, 1));
          ctx.restore();
        };
        if (slot) clipSlot(slot, (x) => paintWipe(x, x));
        else {
          const left = ctx.textAlign === 'center' ? -wdt / 2 : ctx.textAlign === 'right' ? -wdt : 0;
          paintWipe(left, 0);
        }
      } else {
        paintLines(rgba(baseColor, 1));
      }
      ctx.restore();
    }

    dispose() { this.doc = null; }
  }

  window.SVModes = window.SVModes || {};
  window.SVModes.text = TextMode;
})();
