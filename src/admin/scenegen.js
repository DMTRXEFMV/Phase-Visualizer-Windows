/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Scene Generator — creates a scene from the mood you typed.

   Works completely OFFLINE: no binding to any services, accounts or keys
   He doesn't want to. Text from a weighted keyword dictionary on four axes
   translated (energy, warmth, darkness, organicity); The scene is from these axes
   It is built with a seeded deterministic producer. Same text + same seed
   It always gives the same scene so you can bring back the one you like.

   Turkish and English keywords are recognized together. */
(function () {
  const P = () => window.SVPanel;

  let prompt = '';
  let seed = 1;
  let lastResult = null;

  // Keyword -> axis weights. Axes accumulate between -1..1.
  // [energy, warmth, darkness, organicity]
  const LEXICON = [
    [['enerjik', 'fast', 'sert', 'agresif', 'parti', 'rave', 'techno', 'drum', 'bass', 'metal', 'rock', 'dans', 'excitement', 'patlama',
      'energetic', 'fast', 'hard', 'aggressive', 'party', 'punch', 'intense', 'wild', 'hype'], [0.9, 0.2, 0, -0.2]],
    [['calm', 'slow', 'huzurlu', 'ambient', 'lofi', 'lo-fi', 'chill', 'dingin', 'soft', 'dream', 'uyku', 'meditasyon',
      'calm', 'slow', 'peaceful', 'dreamy', 'soft', 'gentle', 'sleep', 'meditation', 'relax'], [-0.85, 0, 0.15, 0.5]],
    [['warm', 'sunset', 'sunset', 'fire', 'lav', 'turuncu', 'red', 'sonbahar', 'desert', 'gold',
      'warm', 'sunset', 'fire', 'lava', 'orange', 'red', 'autumn', 'desert', 'golden', 'amber'], [0.15, 0.95, -0.1, 0.15]],
    [['cool', 'buz', 'winter', 'mavi', 'okyanus', 'deniz', 'kar', 'kuzey', 'kutup',
      'cold', 'ice', 'winter', 'blue', 'ocean', 'sea', 'snow', 'arctic', 'frost'], [-0.1, -0.95, 0.1, 0.25]],
    [['dark', 'gece', 'gotik', 'uzay', 'derin', 'gizem', 'korku', 'siyah',
      'dark', 'night', 'noir', 'space', 'deep', 'mystery', 'horror', 'black', 'shadow'], [0.05, -0.2, 0.95, 0]],
    [['parlak', 'neon', 'light', 'day', 'renkli', 'live', 'rainbow',
      'bright', 'neon', 'light', 'glow', 'colorful', 'vivid', 'rainbow', 'day'], [0.35, 0.1, -0.85, -0.15]],
    [['nature', 'orman', 'su', 'liquid', 'fluid', 'bulut', 'duman', 'organic', 'yosun', 'bitki',
      'nature', 'forest', 'water', 'liquid', 'fluid', 'cloud', 'smoke', 'organic', 'plant'], [-0.2, 0, 0, 0.95]],
    [['geometric', 'retro', 'grid', 'dijital', 'siber', 'teknoloji', 'matrix', 'sentetik', 'makine', 'robot',
      'geometric', 'retro', 'grid', 'digital', 'cyber', 'tech', 'synthwave', 'machine', 'robot', 'circuit'], [0.3, 0, 0.2, -0.95]],
    [['minimal', 'sade', 'temiz', 'basit', 'empty', 'clean', 'simple', 'minimalist', 'empty'], [-0.3, 0, 0, 0]],
    [['dense', 'complex', 'dolu', 'kaotik', 'complex', 'busy', 'dense', 'chaotic', 'maximal'], [0.5, 0, 0, 0]],
  ];

  // Candidate pools by axes. Each candidate: [type, weight function]
  const BACKGROUNDS = [
    ['gradient', (a) => 1 + a.organic * 0.8 - a.energy * 0.2],
    ['ink', (a) => 0.7 + a.organic * 1.1 - a.energy * 0.3],
    ['nebula', (a) => 0.7 + a.organic * 0.8 + a.dark * 0.7],
    ['waves', (a) => 0.6 + a.organic * 0.7 - Math.abs(a.energy) * 0.2],
    ['aurora', (a) => 0.6 + a.organic * 0.6 + a.dark * 0.5 - a.warm * 0.3],
    ['grid', (a) => 0.5 - a.organic * 1.0 + a.energy * 0.5],
    ['hexgrid', (a) => 0.4 - a.organic * 0.9 + a.energy * 0.4],
    ['mosaic', (a) => 0.4 - a.organic * 0.7],
    ['corridor', (a) => 0.4 - a.organic * 0.6 + a.energy * 0.7],
    ['spiral', (a) => 0.35 + a.energy * 0.5],
    ['rings', (a) => 0.4 + a.energy * 0.6],
    ['network', (a) => 0.4 - a.organic * 0.7],
    ['starfield', (a) => 0.5 + a.dark * 0.9 + a.energy * 0.3],
    ['snow', (a) => 0.4 - a.warm * 0.7 - a.energy * 0.3],
    ['bokeh', (a) => 0.5 - a.energy * 0.4 + a.organic * 0.3],
    ['rain', (a) => 0.35 - a.organic * 0.6 + a.dark * 0.5],
    ['city', (a) => 0.35 + a.dark * 0.6 - a.organic * 0.4],
  ];

  const VISUALIZERS = [
    ['bars', (a) => 1 + a.energy * 0.4 - a.organic * 0.3],
    ['centerBars', (a) => 0.8 + a.energy * 0.4],
    ['blocks', (a) => 0.6 - a.organic * 0.6 + a.energy * 0.4],
    ['dots', (a) => 0.5 - a.organic * 0.5],
    ['wave', (a) => 0.8 - a.energy * 0.2 + a.organic * 0.4],
    ['ribbon', (a) => 0.6 + a.organic * 0.5],
    ['wave3d', (a) => 0.5 + a.organic * 0.3],
    ['lissajous', (a) => 0.4 - a.organic * 0.4],
    ['strings', (a) => 0.4 + a.organic * 0.5 - a.energy * 0.3],
    ['circular', (a) => 0.7],
    ['radialWave', (a) => 0.5 + a.organic * 0.3],
    ['starburst', (a) => 0.5 + a.energy * 0.5],
    ['arcs', (a) => 0.45],
    ['pinwheel', (a) => 0.4 + a.energy * 0.4],
    ['mandala', (a) => 0.45 + a.organic * 0.4 - a.energy * 0.2],
    ['kaleido', (a) => 0.45 + a.energy * 0.3],
    ['vortex', (a) => 0.4 + a.energy * 0.5],
    ['helix', (a) => 0.4 + a.organic * 0.3],
    ['tunnel', (a) => 0.4 + a.energy * 0.5 - a.organic * 0.3],
    ['orb', (a) => 0.4 + a.organic * 0.3],
    ['particles', (a) => 0.5 + a.energy * 0.7],
    ['fireworks', (a) => 0.3 + a.energy * 0.9],
    ['lightning', (a) => 0.25 + a.energy * 0.9 + a.dark * 0.4],
    ['bubbles', (a) => 0.35 + a.organic * 0.6 - a.energy * 0.3],
    ['metaball', (a) => 0.35 + a.organic * 0.7],
    ['ripplegrid', (a) => 0.35 - a.organic * 0.3],
    ['skyline', (a) => 0.3 + a.dark * 0.4 - a.organic * 0.3],
    ['spectrogram', (a) => 0.25 - a.organic * 0.3],
    ['feedback', (a) => 0.3 + a.energy * 0.4 + a.dark * 0.4],
  ];

  /* Mods that have not been manually weighted are retrieved from the catalog with a default by group.
     enters the pool (#638). In the past, the pool was held by hand and new modes
     Most of them never appeared with stage producers. Motors with their own tuning card
     (MilkDrop, 3D geometry, Studio) are not chosen randomly. */
  const MC = () => window.SVModeCatalog;
  const GROUP_WEIGHT = {
    'Generative Systems': (a) => 0.3 + a.organic * 0.3,
    'Metering': (a) => 0.2 - a.organic * 0.3,
    'Generative Grounds': (a) => 0.35 + a.organic * 0.2,
  };
  function withCatalog(list, kind) {
    const have = new Set(list.map((x) => x[0]));
    const out = list.slice();
    for (const m of (MC() ? MC()[kind === 'background' ? 'BACKGROUNDS' : 'VISUALIZERS'] : [])) {
      if (have.has(m.id) || m.cycle === false || m.engine || m.id === 'solid') continue;
      out.push([m.id, GROUP_WEIGHT[m.group] || (() => 0.3)]);
    }
    return out;
  }

  function rng(s) {
    let x = (s >>> 0) || 1;
    return () => {
      x ^= x << 13; x >>>= 0;
      x ^= x >> 17;
      x ^= x << 5; x >>>= 0;
      return x / 4294967296;
    };
  }

  function hashString(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  // Reduces text to four axes
  function analyze(text) {
    const lower = ' ' + String(window.SVI18n ? window.SVI18n.scenePrompt(text) : (text || '')).toLocaleLowerCase('tr') + ' ';
    const axes = { energy: 0, warm: 0, dark: 0, organic: 0 };
    let hits = 0;
    for (const [words, w] of LEXICON) {
      for (const word of words) {
        if (lower.indexOf(word) === -1) continue;
        hits++;
        axes.energy += w[0];
        axes.warm += w[1];
        axes.dark += w[2];
        axes.organic += w[3];
        break; // Do not count the same group more than once
      }
    }
    const clamp = (v) => Math.max(-1, Math.min(1, v));
    // If there are no matches, neutral-random axes seeded from the text itself
    if (!hits) {
      const r = rng(hashString(lower) ^ seed);
      return { energy: r() * 2 - 1, warm: r() * 2 - 1, dark: r() * 2 - 1, organic: r() * 2 - 1, hits: 0 };
    }
    return {
      energy: clamp(axes.energy / Math.max(1, hits * 0.7)),
      warm: clamp(axes.warm / Math.max(1, hits * 0.7)),
      dark: clamp(axes.dark / Math.max(1, hits * 0.7)),
      organic: clamp(axes.organic / Math.max(1, hits * 0.7)),
      hits,
    };
  }

  function pick(pool, axes, rand) {
    // Weighted selection: negative weights are reset, the rest is drawn based on the seed
    const scored = pool.map(([v, f]) => [v, Math.max(0.02, f(axes))]);
    const total = scored.reduce((s, x) => s + x[1], 0);
    let r = rand() * total;
    for (const [v, w] of scored) {
      r -= w;
      if (r <= 0) return v;
    }
    return scored[scored.length - 1][0];
  }

  function hsl(h, s, l) {
    h = ((h % 360) + 360) % 360;
    const a = s * Math.min(l, 1 - l);
    const f = (n) => {
      const k = (n + h / 30) % 12;
      const c = l - a * Math.max(-1, Math.min(Math.min(k - 3, 9 - k), 1));
      return Math.round(255 * c).toString(16).padStart(2, '0');
    };
    return '#' + f(0) + f(8) + f(4);
  }

  // Generates 5 color palette from axes
  function palette(axes, rand) {
    // The temperature axis determines the main tone: +1 ≈ 25° (orange), -1 ≈ 210° (blue)
    const baseHue = 210 - (axes.warm + 1) * 0.5 * 195 + (rand() - 0.5) * 30;
    const spread = 25 + (axes.energy + 1) * 0.5 * 90 + rand() * 25;
    const sat = 0.45 + (axes.energy + 1) * 0.5 * 0.42 + rand() * 0.1;
    const baseLight = 0.62 - (axes.dark + 1) * 0.5 * 0.32;
    const out = [];
    for (let i = 0; i < 5; i++) {
      const f = i / 4;
      const h = baseHue + (f - 0.5) * spread * (axes.organic > 0 ? 1 : 1.5);
      const l = Math.max(0.1, Math.min(0.86, baseLight + (f - 0.5) * (0.22 + rand() * 0.1)));
      const s = Math.max(0.2, Math.min(1, sat + (rand() - 0.5) * 0.18));
      out.push(hsl(h, s, l));
    }
    return out;
  }

  function generate() {
    const axes = analyze(prompt);
    const rand = rng(hashString(String(prompt)) ^ (seed * 2654435761));
    const bg = pick(withCatalog(BACKGROUNDS, 'background'), axes, rand);
    const vis = pick(withCatalog(VISUALIZERS, 'visualizer'), axes, rand);
    const colors = palette(axes, rand);

    const energy01 = (axes.energy + 1) / 2;
    const scene = {
      background: {
        type: bg,
        gradient: {
          colors,
          style: axes.dark > 0.1 || energy01 > 0.6 ? 'plasma' : 'soft',
          speed: +(0.18 + energy01 * 1.0).toFixed(2),
          audioReactivity: +(0.4 + energy01 * 1.1).toFixed(2),
          brightness: +(0.75 + (1 - (axes.dark + 1) / 2) * 0.5).toFixed(2),
          audioBrightness: +(0.5 + energy01 * 1.4).toFixed(2),
          audioHue: +(energy01 * 0.6).toFixed(2),
          vignette: +(0.2 + (axes.dark + 1) / 2 * 0.4).toFixed(2),
          scale: +(0.8 + rand() * 0.7).toFixed(2),
          warp: +(0.25 + ((axes.organic + 1) / 2) * 1.0).toFixed(2),
          swirl: +(((axes.organic + 1) / 2) * 1.3).toFixed(2),
        },
      },
      visualizer: {
        type: vis,
        rainbow: rand() < 0.35 + energy01 * 0.4,
        color: colors[2],
        color2: colors[4],
        barCount: Math.round(48 + energy01 * 110),
        sensitivity: +(0.5 + energy01 * 0.9).toFixed(2),
        glow: +(0.2 + energy01 * 0.6).toFixed(2),
        gap: +(0.12 + (1 - energy01) * 0.4).toFixed(2),
        mirror: rand() < 0.3,
        position: rand() < 0.45 ? 'bottom' : 'center',
        thickness: +(0.25 + rand() * 0.5).toFixed(2),
        lineWidth: +(1.5 + energy01 * 5).toFixed(1),
      },
    };

    lastResult = { scene, axes, bg, vis };
    return lastResult;
  }

  function apply() {
    const r = lastResult || generate();
    const cfg = P().cfg();
    cfg.background = window.SV.deepMerge(cfg.background, r.scene.background);
    cfg.visualizer = window.SV.deepMerge(cfg.visualizer, r.scene.visualizer);
    P().push(true);
    P().rerender();
  }

  /* Converts axes into readable labels.
     Each part is drawn as a separate node: translation dictionary full text
     Since it matches, a compound sentence could never be translated. */
  function describe(axes) {
    const w = (v, lo, hi) => (v > 0.25 ? hi : v < -0.25 ? lo : 'balanced');
    return [
      ['Energy', w(axes.energy, 'calm', 'high')],
      ['Temperature', w(axes.warm, 'cool', 'warm')],
      ['Tone', w(axes.dark, 'bright', 'dark')],
      ['Texture', w(axes.organic, 'geometric', 'organic')],
    ];
  }

  function panel() {
    const el = P().el;
    const nodes = [];

    const input = el('input', {
      class: 'p-in wide', type: 'text', value: prompt,
      placeholder: 'e.g. "dark cinematic space", "energetic neon techno", "calm forest morning"',
      oninput: (e) => { prompt = e.target.value.slice(0, 200); },
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { seed = (Math.random() * 1e9) | 0; generate(); apply(); }
    });
    nodes.push(P().row('Mood', input));

    nodes.push(
      el('div', { class: 'gen-actions' }, [
        el('button', {
          class: 'btn primary', type: 'button', icon: 'sparkles', text: 'Generate Scene',
          onclick: () => { generate(); apply(); P().toast('Scene generated.', 'ok'); },
        }),
        el('button', {
          class: 'btn', type: 'button', icon: 'dice', text: 'Shuffle',
          title: 'Same mood, different interpretation',
          onclick: () => { seed = (Math.random() * 1e9) | 0; generate(); apply(); },
        }),
      ])
    );

    if (lastResult) {
      const sw = el('div', { class: 'gen-swatch' });
      sw.style.background = 'linear-gradient(90deg,' + lastResult.scene.background.gradient.colors.join(',') + ')';
      nodes.push(sw);
      const chips = el('div', { class: 'gen-chips' });
      describe(lastResult.axes).forEach(([k, v]) => {
        chips.appendChild(
          el('span', { class: 'gen-chip' }, [
            el('b', { text: k }),
            el('i', { text: v }),
          ])
        );
      });
      nodes.push(
        el('div', { class: 'studio-note' }, [
          chips,
          el('div', { class: 'gen-pair' }, [
            el('span', { class: 'dim-hint', text: 'Background' }),
            el('span', { text: MC().label('background', lastResult.bg) }),
            el('span', { class: 'dim-hint', text: 'Visualizer' }),
            el('span', { text: MC().label('visualizer', lastResult.vis) }),
          ]),
        ])
      );
    }

    nodes.push(
      el('div', { class: 'studio-note dim-hint', text: 'Runs entirely on this computer — connects to no external service. Your text is translated into energy, temperature, brightness and texture axes; the scene is built with a deterministic generator seeded from these axes. Save the ones you like in the Scenes section on the right.' })
    );

    return el('div', {}, nodes);
  }

  window.SVSceneGen = { panel, generate };
})();
