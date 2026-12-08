/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Dynamic/Event Based Color Theme Engine.
 *
 * Access to playing track information (especially album art) via Windows SMTC
 * or 5-point background gradient and visualizer based on song transition events
 * calculates primary/secondary colors.
 *
 * Works in both browser/renderer (admin panel) and Node.js (unit tests) environments. */
(function () {

  // --- Color Transformations ---
  function clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
  }

  function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    let h = 0;
    let s = 0;
    const l = (max + min) / 2;

    if (max !== min) {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      switch (max) {
        case r: h = ((g - b) / d + (g < b ? 6 : 0)) / 6; break;
        case g: h = ((b - r) / d + 2) / 6; break;
        case b: h = ((r - g) / d + 4) / 6; break;
      }
    }
    return [Math.round(h * 360), clamp(s, 0, 1), clamp(l, 0, 1)];
  }

  function hslToHex(h, s, l) {
    h = ((h % 360) + 360) % 360;
    s = clamp(s, 0, 1);
    l = clamp(l, 0, 1);
    const a = s * Math.min(l, 1 - l);
    const f = (n) => {
      const k = (n + h / 30) % 12;
      const c = l - a * Math.max(-1, Math.min(Math.min(k - 3, 9 - k), 1));
      return Math.round(255 * c).toString(16).padStart(2, '0');
    };
    return '#' + f(0) + f(8) + f(4);
  }

  function hexToRgb(hex) {
    if (!hex || typeof hex !== 'string') return [0, 0, 0];
    let c = hex.trim().replace(/^#/, '');
    if (c.length === 3) c = c[0] + c[0] + c[1] + c[1] + c[2] + c[2];
    const num = parseInt(c, 16);
    if (isNaN(num)) return [0, 0, 0];
    return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
  }

  function colorDistance(rgb1, rgb2) {
    const dr = rgb1[0] - rgb2[0];
    const dg = rgb1[1] - rgb2[1];
    const db = rgb1[2] - rgb2[2];
    return Math.sqrt(dr * dr * 0.3 + dg * dg * 0.59 + db * db * 0.11);
  }

  function hashString(s) {
    let h = 2166136261;
    for (let i = 0; i < (s || '').length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  // --- 1. Extracting Album Cover Color from Pixel Data ---
  // rgbaData: Uint8ClampedArray or Buffer containing interleaved RGBA bytes.
  function extractPaletteFromPixels(rgbaData, width, height, options) {
    const opts = options || {};
    const count = opts.count || 5;
    if (!rgbaData || rgbaData.length < 4) {
      return fallbackPalette();
    }

    const totalPixels = Math.floor(rgbaData.length / 4);
    // Sampling step for performance (max ~1200 pixels examined)
    const step = Math.max(1, Math.floor(totalPixels / 1200));

    // 16 Hue buckets (22.5° spaced) + 3 neutral buckets (dark, medium, light)
    const BUCKET_COUNT = 16;
    const buckets = [];
    for (let i = 0; i < BUCKET_COUNT + 3; i++) {
      buckets.push({ r: 0, g: 0, b: 0, count: 0, weight: 0, maxSat: 0 });
    }

    let dominantR = 0, dominantG = 0, dominantB = 0;
    let sampledCount = 0;

    for (let i = 0; i < rgbaData.length; i += 4 * step) {
      const a = rgbaData[i + 3];
      if (a < 128) continue; // skip transparent pixels

      const r = rgbaData[i];
      const g = rgbaData[i + 1];
      const b = rgbaData[i + 2];

      dominantR += r;
      dominantG += g;
      dominantB += b;
      sampledCount++;

      const [h, s, l] = rgbToHsl(r, g, b);
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;

      let bucketIndex;
      // Neutral pixels (low saturation or extreme brightness)
      if (s < 0.14 || lum < 15 || lum > 242) {
        if (lum < 60) bucketIndex = BUCKET_COUNT;     // dark neutral
        else if (lum > 195) bucketIndex = BUCKET_COUNT + 2; // open neutral
        else bucketIndex = BUCKET_COUNT + 1;         // medium neutral
      } else {
        bucketIndex = Math.floor(((h + 11.25) % 360) / 22.5);
      }

      // Higher weight is given to vibrant and distinct colors
      const w = 1.0 + s * 2.2 + (l > 0.15 && l < 0.85 ? 0.8 : 0);
      const bkt = buckets[bucketIndex];
      bkt.r += r * w;
      bkt.g += g * w;
      bkt.b += b * w;
      bkt.weight += w;
      bkt.count++;
      if (s > bkt.maxSat) bkt.maxSat = s;
    }

    if (sampledCount === 0) {
      return fallbackPalette();
    }

    // Calculate candidate colors.
    const candidates = [];
    for (let i = 0; i < buckets.length; i++) {
      const bkt = buckets[i];
      if (bkt.count < 3 || bkt.weight <= 0) continue;
      const avgR = Math.round(bkt.r / bkt.weight);
      const avgG = Math.round(bkt.g / bkt.weight);
      const avgB = Math.round(bkt.b / bkt.weight);
      const [h, s, l] = rgbToHsl(avgR, avgG, avgB);
      candidates.push({
        rgb: [avgR, avgG, avgB],
        hex: hslToHex(h, s, l),
        h, s, l,
        weight: bkt.weight,
        isNeutral: i >= BUCKET_COUNT,
        // Color ACTUALLY measured from the lid; should be distinguished from the following fillings
        derived: false,
      });
    }

    // Sort by weight
    candidates.sort((a, b) => b.weight - a.weight);

    // Select colors that are different from each other (maximum color distance)
    const selected = [];
    for (const cand of candidates) {
      if (selected.length >= count) break;
      const isTooClose = selected.some((s) => colorDistance(cand.rgb, s.rgb) < 36);
      if (!isTooClose) {
        selected.push(cand);
      }
    }

    /* If no bucket reached three pixels (too small or too cluttered)
       image) the only information we have is the pixel average. WITHOUT AVERAGE tone
       should be read: if a fixed tone is written, the following fills are from that fixed tone
       arises and produces a palette unrelated to the cover — a red cover
       would give it a purple theme. */
    if (selected.length === 0) {
      const avgR = Math.round(dominantR / sampledCount);
      const avgG = Math.round(dominantG / sampledCount);
      const avgB = Math.round(dominantB / sampledCount);
      const [avgH, avgS, avgL] = rgbToHsl(avgR, avgG, avgB);
      selected.push({
        rgb: [avgR, avgG, avgB],
        hex: hslToHex(avgH, avgS, avgL),
        h: avgH, s: avgS, l: avgL,
        weight: 1,
        derived: false,
      });
    }

    /* When completing five, the measured colors are taken in ORDER. first all
       Deriving from color would bind the palette to a single tone. */
    const measured = selected.length;
    while (selected.length < count) {
      const base = selected[(selected.length - measured) % measured];
      const offset = (selected.length * 35) % 360;
      const newH = (base.h + offset) % 360;
      const newL = clamp(base.l + (selected.length % 2 === 0 ? 0.18 : -0.18), 0.15, 0.85);
      const newS = clamp(base.s + 0.1, 0.35, 0.95);
      const hex = hslToHex(newH, newS, newL);
      selected.push({
        rgb: hexToRgb(hex),
        hex,
        h: newH, s: newS, l: newL,
        weight: base.weight * 0.5,
        derived: true,
      });
    }

    // Create a balanced gradient sequence by sorting colors by lightness and hue
    selected.sort((a, b) => a.l - b.l);

    const colors = selected.slice(0, count).map((s) => s.hex);

    /* Visualizer main color: the most vibrant.

       But first come the colors THAT ARE ACTUALLY ON THE COVER. Fill colors
       It is produced by pinching the saturation to 0.95 and pushing the brightness to 0.68;
       vitality score (s*1.5 + l) 2.105 for a fill, 2.0 for pure red
       was giving. So on a monochrome cover, the main color is NOT on the cover.
       It was becoming an UNFOUND color — yellow-green from a solid red image.
       However, the whole feature is "get the color from the lid".

       Usability is considered first: a nearly black cover
       the colors would be faithful but invisible in the visualizer, there is no fill
       It's right to fall. */
    const usable = (c) => c.l >= 0.2 && c.l <= 0.9;
    const rank = (c) => (usable(c) ? 0 : 2) + (c.derived ? 1 : 0);
    const vibrancy = (c) => c.s * 1.5 + c.l;
    const vibrant = selected.slice().sort((a, b) => rank(a) - rank(b) || vibrancy(b) - vibrancy(a));
    const primaryColor = vibrant[0] ? vibrant[0].hex : colors[2] || '#3aa6ff';
    const secondaryColor = vibrant[1] ? vibrant[1].hex : colors[4] || '#d24bff';

    return {
      colors,
      color: primaryColor,
      color2: secondaryColor,
    };
  }

  function fallbackPalette() {
    return {
      colors: ['#1a103c', '#2c3e50', '#3498db', '#e74c3c', '#f1c40f'],
      color: '#3498db',
      color2: '#e74c3c',
    };
  }

  // --- 2. Extracting Data from URL in Browser ---
  function extractPaletteFromDataUrl(dataUrl, callback) {
    if (typeof document === 'undefined' || !dataUrl) {
      callback(fallbackPalette());
      return;
    }
    try {
      const img = new Image();
      img.crossOrigin = 'Anonymous';
      img.onload = function () {
        try {
          const canvas = document.createElement('canvas');
          const size = 48; // 48x48 for fast processing
          canvas.width = size;
          canvas.height = size;
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          if (!ctx) {
            callback(fallbackPalette());
            return;
          }
          ctx.drawImage(img, 0, 0, size, size);
          const imgData = ctx.getImageData(0, 0, size, size);
          const res = extractPaletteFromPixels(imgData.data, size, size);
          callback(res);
        } catch (_) {
          callback(fallbackPalette());
        }
      };
      img.onerror = function () {
        callback(fallbackPalette());
      };
      img.src = dataUrl;
    } catch (_) {
      callback(fallbackPalette());
    }
  }

  // --- 3. Random Harmonic Color Theme Generation in Studio Logic ---
  const HARMONY_STYLES = [
    'analogous',       // Adjacent tones (smooth, soft)
    'complementary',   // Opposite complement (high energy)
    'triadic',         // Triangular harmony (live, festival)
    'cyberpunk',       // Neon cyan, purple, magenta, yellow
    'warmSunset',      // sunset / fire
    'deepOcean',       // Deep ocean / bioluminescence
    'synthwave',       // 80'ler retro neon
    'aurora',          // Polar lights emerald and magenta
  ];

  function generateHarmonicPalette(randFunc) {
    const rand = typeof randFunc === 'function' ? randFunc : Math.random;
    const style = HARMONY_STYLES[Math.floor(rand() * HARMONY_STYLES.length)];
    const baseHue = Math.floor(rand() * 360);
    const colors = [];

    let c1, c2;

    switch (style) {
      case 'analogous': {
        const spread = 20 + rand() * 35;
        const sat = 0.55 + rand() * 0.35;
        for (let i = 0; i < 5; i++) {
          const h = (baseHue + (i - 2) * spread) % 360;
          const l = 0.18 + i * 0.14 + (rand() - 0.5) * 0.06;
          colors.push(hslToHex(h, sat, clamp(l, 0.12, 0.85)));
        }
        c1 = colors[2];
        c2 = colors[4];
        break;
      }
      case 'complementary': {
        const compHue = (baseHue + 180) % 360;
        const sat = 0.65 + rand() * 0.3;
        colors.push(hslToHex(baseHue, sat * 0.8, 0.15));
        colors.push(hslToHex(baseHue, sat, 0.38));
        colors.push(hslToHex((baseHue + 30) % 360, sat * 0.9, 0.56));
        colors.push(hslToHex(compHue, sat, 0.52));
        colors.push(hslToHex((compHue + 30) % 360, sat * 1.1, 0.72));
        c1 = colors[3];
        c2 = colors[1];
        break;
      }
      case 'triadic': {
        const h2 = (baseHue + 120) % 360;
        const h3 = (baseHue + 240) % 360;
        const sat = 0.65 + rand() * 0.25;
        colors.push(hslToHex(baseHue, sat, 0.18));
        colors.push(hslToHex(baseHue, sat, 0.45));
        colors.push(hslToHex(h2, sat, 0.55));
        colors.push(hslToHex(h3, sat, 0.52));
        colors.push(hslToHex(h2, sat, 0.76));
        c1 = colors[2];
        c2 = colors[3];
        break;
      }
      case 'cyberpunk': {
        colors.push('#0d0826');
        colors.push('#3f1d8c');
        colors.push('#00f0ff');
        colors.push('#ff007f');
        colors.push('#ffe600');
        c1 = '#00f0ff';
        c2 = '#ff007f';
        break;
      }
      case 'warmSunset': {
        colors.push('#24001a');
        colors.push('#7a003c');
        colors.push('#df2c14');
        colors.push('#f7821b');
        colors.push('#ffcd3c');
        c1 = '#f7821b';
        c2 = '#df2c14';
        break;
      }
      case 'deepOcean': {
        colors.push('#020f1f');
        colors.push('#053354');
        colors.push('#0b7285');
        colors.push('#20c997');
        colors.push('#63e6be');
        c1 = '#20c997';
        c2 = '#0b7285';
        break;
      }
      case 'synthwave': {
        colors.push('#1a0826');
        colors.push('#4b1369');
        colors.push('#9b27b0');
        colors.push('#e91e63');
        colors.push('#00e5ff');
        c1 = '#e91e63';
        c2 = '#00e5ff';
        break;
      }
      case 'aurora':
      default: {
        colors.push('#06141a');
        colors.push('#0d4239');
        colors.push('#109868');
        colors.push('#4bf3a3');
        colors.push('#a066ff');
        c1 = '#4bf3a3';
        c2 = '#a066ff';
        break;
      }
    }

    return {
      colors,
      color: c1 || colors[2],
      color2: c2 || colors[4],
      style,
    };
  }

  // --- 4. Song Title and Mood Analysis (energyMood) ---
  const MOOD_LEXICON = [
    [['enerjik', 'fast', 'sert', 'techno', 'bass', 'metal', 'rock', 'dance', 'intense', 'fire', 'punch', 'wild'], 25, 0.85, 0.5],
    [['chill', 'ambient', 'lofi', 'calm', 'slow', 'dream', 'peace', 'night', 'sleep', 'relax', 'deep'], 220, 0.55, 0.42],
    [['warm', 'sunset', 'fire', 'gold', 'summer', 'sun', 'amber', 'love', 'red'], 15, 0.88, 0.54],
    [['cold', 'ice', 'winter', 'blue', 'rain', 'snow', 'ocean', 'frost', 'water'], 205, 0.75, 0.48],
    [['dark', 'shadow', 'black', 'goth', 'space', 'noir', 'evil', 'grave', 'demon'], 275, 0.65, 0.32],
    [['neon', 'light', 'bright', 'cyber', 'future', 'electric', 'star', 'glow'], 175, 0.95, 0.58],
  ];

  /* The palette is derived DETERMINISTICALLY from the track: the same song each time it is played.
     so that it gets the same color. There's no randomness here — there's nothing in the signature before.
     There was a `randFunc` parameter but the body never called it, so
     The given function was silently ignored. Removed. */
  function generateMoodPalette(title, artist) {
    const text = ((title || '') + ' ' + (artist || '')).toLowerCase();
    const seed = hashString(text);

    let targetHue = -1;
    let targetSat = 0.7;
    let targetLum = 0.5;

    for (const [words, h, s, l] of MOOD_LEXICON) {
      if (words.some((w) => text.includes(w))) {
        targetHue = h;
        targetSat = s;
        targetLum = l;
        break;
      }
    }

    // If the word does not match, deterministic color is removed from the title
    if (targetHue === -1) {
      targetHue = seed % 360;
      targetSat = 0.55 + (seed % 35) / 100;
      targetLum = 0.4 + (seed % 25) / 100;
    }

    const colors = [];
    for (let i = 0; i < 5; i++) {
      const h = (targetHue + (i - 2) * 28 + 360) % 360;
      const l = clamp(targetLum + (i - 2) * 0.14, 0.12, 0.86);
      colors.push(hslToHex(h, targetSat, l));
    }

    return {
      colors,
      color: colors[2],
      color2: colors[4],
      style: 'mood',
    };
  }

  // --- 5. Resolve the dynamic theme (resolveDynamicTheme) ---
  function resolveDynamicTheme(st, dynamicCfg, presets, callback) {
    const cfg = dynamicCfg || {};
    const mode = cfg.mode || 'artworkOrRandom';
    const hasArtwork = !!(st && st.artwork && typeof st.artwork === 'string' && st.artwork.length > 20);

    // 1. Album Cover Mods
    if ((mode === 'artwork' || mode === 'artworkOrRandom') && hasArtwork) {
      extractPaletteFromDataUrl(st.artwork, function (res) {
        callback({
          colors: res.colors,
          color: res.color,
          color2: res.color2,
          modeUsed: 'artwork',
          track: st.title ? `${st.title} — ${st.artist || ''}` : 'Cover Artwork',
        });
      });
      return;
    }

    // 2. Don't replace if there is no cover and Album Cover Only is selected
    if (mode === 'artwork' && !hasArtwork) {
      callback(null);
      return;
    }

    // 3. Random Color Theme Mode (Studio harmony logic) or Random Fallback if No Cover
    if (mode === 'random' || (mode === 'artworkOrRandom' && !hasArtwork)) {
      const res = generateHarmonicPalette();
      callback({
        colors: res.colors,
        color: res.color,
        color2: res.color2,
        modeUsed: 'random',
        style: res.style,
        track: st && st.title ? `${st.title} — ${st.artist || ''}` : 'Random Harmony',
      });
      return;
    }

    // 4. Track Name & Mood
    if (mode === 'energyMood') {
      const res = generateMoodPalette(st && st.title, st && st.artist);
      callback({
        colors: res.colors,
        color: res.color,
        color2: res.color2,
        modeUsed: 'energyMood',
        track: st && st.title ? `${st.title} — ${st.artist || ''}` : 'Mood',
      });
      return;
    }

    // 5. Ready Template Random or Cycle
    if (mode === 'presetRandom' || mode === 'presetCycle') {
      const list = Array.isArray(presets) && presets.length ? presets : [fallbackPalette()];
      const idx = mode === 'presetRandom'
        ? Math.floor(Math.random() * list.length)
        : ((cfg._cycleIdx || 0) % list.length);
      const chosen = list[idx] || list[0];
      const colors = (chosen.colors || chosen).slice(0, 5);
      callback({
        colors,
        color: colors[2] || '#3aa6ff',
        color2: colors[4] || '#d24bff',
        modeUsed: mode,
        presetName: chosen.name || 'Preset ' + (idx + 1),
        nextCycleIdx: (idx + 1) % list.length,
      });
      return;
    }

    callback(null);
  }

  const api = {
    rgbToHsl,
    hslToHex,
    hexToRgb,
    colorDistance,
    extractPaletteFromPixels,
    extractPaletteFromDataUrl,
    generateHarmonicPalette,
    generateMoodPalette,
    resolveDynamicTheme,
    fallbackPalette,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') {
    window.SV = window.SV || {};
    window.SV.AdaptiveTheme = api;
  }
})();
