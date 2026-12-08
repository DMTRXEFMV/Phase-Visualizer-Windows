/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Text and lyrics panel.

   There are three sources and the shape of the panel varies depending on the source: one in fixed text
   text space is enough, so-called file upload and synchronization settings are required, "playing
   Editing only fields in the track. Show all panel
   It would make it unreadable.

   Synchronization correction requires special care: half a second slip in karaoke
   clearly visible, so both the fine scroll and the "here now" button
   there is. */
(function () {
  const P = () => window.SVPanel;
  const SP = () => window.SVScenePanels;

  const SOURCE_LABELS = [
    ['static', 'Static Text'],
    ['lyrics', 'Lyrics (LRC / SRT)'],
    ['now', 'Now Playing'],
  ];
  const ANIM_LABELS = [
    ['none', 'None'], ['fade', 'Fade'], ['slideUp', 'Slide Up'],
    ['slideLeft', 'Slide Left'], ['scale', 'Zoom'],
  ];
  const ALIGN_LABELS = [['left', 'Left'], ['center', 'Center'], ['right', 'Right']];
  const FONT_LABELS = [
    ['system-ui, -apple-system, Segoe UI, Roboto, sans-serif', 'System'],
    ['Georgia, "Times New Roman", serif', 'Serif'],
    ['ui-monospace, "Cascadia Code", Consolas, monospace', 'Monospace'],
    ['Impact, "Arial Black", sans-serif', 'Heavy Display'],
    ['"Trebuchet MS", "Segoe UI", sans-serif', 'Rounded'],
  ];

  function syncToLayers(cfg, T) {
    if (!cfg || !Array.isArray(cfg.layers)) return;
    if (window.SVLayers && window.SVLayers.stackOn(cfg)) return;
    for (const l of cfg.layers) {
      if (l.type === 'text') {
        l.settings = l.settings || {};
        l.settings.text = Object.assign({}, l.settings.text || {}, T);
      }
    }
  }

  let wiredLive = false;
  function ensureLive() {
    if (wiredLive) return;
    wiredLive = true;
    window.SVNowLive = window.SVNowLive || { state: null };
    if (window.api && window.api.onNowPlaying) {
      window.api.onNowPlaying((st) => {
        window.SVNowLive.state = st;
      });
    }
    if (window.api && window.api.nowPlayingCurrent) {
      window.api.nowPlayingCurrent().then((st) => {
        window.SVNowLive.state = st;
      }).catch(() => {});
    }
  }

  function panel() {
    const el = P().el;
    const cfg = P().cfg();
    const T = cfg.text || (cfg.text = window.SV.defaultConfig().text);
    const rerender = () => P().apply();
    const sync = () => syncToLayers(cfg, T);
    const nodes = [];

    nodes.push(SP().miniToggle('Text Enabled', () => !!T.enabled, (v) => { T.enabled = v; sync(); }, rerender));
    if (T.enabled === false) {
      return el('div', { class: 'txt-panel' }, nodes);
    }

    /* Template placeholder (drawn in interface language at source 'now')
       When you switch to the source, it turns into plain text: it is fixed in that language, the flag is raised. */
    const settle = () => {
      if (!T.placeholder) return;
      const I = window.SVI18n;
      if (I && typeof I.t === 'function' && T.content) T.content = I.t(T.content);
      delete T.placeholder;
    };
    nodes.push(SP().miniSelect('Source', SOURCE_LABELS, () => T.source || 'static', (v) => { if (v !== 'now') settle(); T.source = v; sync(); }, rerender));

    // Source
    if ((T.source || 'static') === 'static') {
      nodes.push(el('div', { class: 'ctrl' }, [
        el('label', { class: 'lbl', text: 'Text' }),
        el('textarea', {
          class: 'p-in txt-area', rows: 2, value: T.content || '',
          oninput: (e) => { T.content = e.target.value; delete T.placeholder; sync(); P().push(false); },
        }),
      ]));
      nodes.push(SP().miniToggle('Marquee', () => !!T.marquee, (v) => { T.marquee = v; sync(); }, rerender));
      if (T.marquee) {
        nodes.push(SP().miniSlider('Scroll Speed', () => T.marqueeSpeed || 0.12, (v) => { T.marqueeSpeed = v; sync(); }, {
          min: 0.02, max: 0.6, step: 0.01,
        }));
      }
    } else if (T.source === 'now') {
      ensureLive();
      nodes.push(SP().miniSelect('Displayed Field', [
        ['title', 'Track Title'],
        ['artist', 'Artist Name'],
        ['both', 'Track and Artist'],
      ], () => T.field || 'both', (v) => { T.field = v; sync(); }, rerender));
      const isWin = !!(window.SV_PLATFORM && window.SV_PLATFORM.isWindows);
      if (!isWin && (T.nowSource || 'system') === 'system') {
        T.nowSource = 'manual';
        sync();
      }
      const isAuto = isWin && (T.nowSource || 'system') === 'system';

      if (isWin && isAuto && window.api && window.api.nowPlayingSubscribe) {
        window.api.nowPlayingSubscribe(true);
      }
      if (isWin) nodes.push(SP().miniToggle('Auto Fill from System', () => isAuto, (v) => {
          T.nowSource = v ? 'system' : 'manual';
          sync();
          if (v && window.api && window.api.nowPlayingSubscribe) {
            window.api.nowPlayingSubscribe(true);
          }
          P().push(true);
        }, rerender));

        if (isWin) nodes.push(SP().miniToggle('Show Track Artwork', () => T.showArtwork !== false, (v) => {
          T.showArtwork = v;
          sync();
          P().push(true);
        }, rerender));

        if (isAuto) {
          const live = (window.SVNowLive && window.SVNowLive.state && window.SVNowLive.state.has)
            ? window.SVNowLive.state : null;
          const statusText = live
            ? ([live.title, live.artist].filter(Boolean).join(' — ') || '(untitled)')
            : 'No track currently detected on system (using fallback)';
          const statusClass = live ? 'txt-info np-status ok' : 'txt-info np-status';
          nodes.push(P().row('Live Media', el('span', { class: statusClass, icon: live ? (live.playing ? 'play' : 'pause') : '', text: statusText })));

          nodes.push(el('div', { class: 'row' }, [
            el('button', {
              class: 'btn small ghost',
              type: 'button',
              icon: 'import', text: 'Fill Fields with Playing Track',
              title: 'Writes the title and artist of the currently playing track into the fallback boxes below.',
              onclick: () => {
                const cur = (window.SVNowLive && window.SVNowLive.state && window.SVNowLive.state.has)
                  ? window.SVNowLive.state : null;
                if (!cur || (!cur.title && !cur.artist)) {
                  P().toast('No active playing track found on the system.');
                  return;
                }
                T.nowPlaying = T.nowPlaying || {};
                if (cur.title) T.nowPlaying.title = cur.title;
                if (cur.artist) T.nowPlaying.artist = cur.artist;
                if (cur.artwork) T.nowPlaying.artwork = cur.artwork;
                sync();
                P().push(true);
                rerender();
                P().toast('Playing track details transferred to fallback fields.');
              },
            }),
          ]));

          nodes.push(P().row('Fallback Title', el('input', {
            class: 'p-in', type: 'text', placeholder: 'Title to display when no song is playing on the system',
            value: (T.nowPlaying && T.nowPlaying.title) || '',
            oninput: (e) => {
              T.nowPlaying = T.nowPlaying || {};
              T.nowPlaying.title = e.target.value;
              sync();
              P().push(false);
            },
          })));
          nodes.push(P().row('Fallback Artist', el('input', {
            class: 'p-in', type: 'text', placeholder: 'Artist to display when no song is playing on the system',
            value: (T.nowPlaying && T.nowPlaying.artist) || '',
            oninput: (e) => {
              T.nowPlaying = T.nowPlaying || {};
              T.nowPlaying.artist = e.target.value;
              sync();
              P().push(false);
            },
          })));
          nodes.push(el('div', {
            class: 'studio-note dim-hint',
            text: 'The playing track is automatically read from the system media session (Spotify, YouTube, browser, etc.). When nothing is playing, the fallback details above are shown.',
          }));
        } else {
          // Windows, manual mode
          const cur = (window.SVNowLive && window.SVNowLive.state && window.SVNowLive.state.has)
            ? window.SVNowLive.state : null;
          if (cur && (cur.title || cur.artist)) {
            nodes.push(el('div', { class: 'row' }, [
              el('button', {
                class: 'btn small ghost',
                type: 'button',
                icon: 'import', text: 'Fill Fields with Playing Track (' + ([cur.title, cur.artist].filter(Boolean).join(' — ')) + ')',
                onclick: () => {
                  T.nowPlaying = T.nowPlaying || {};
                  if (cur.title) T.nowPlaying.title = cur.title;
                  if (cur.artist) T.nowPlaying.artist = cur.artist;
                  if (cur.artwork) T.nowPlaying.artwork = cur.artwork;
                  sync();
                  P().push(true);
                  rerender();
                  P().toast('Track information filled into fields.');
                },
              }),
            ]));
          }

          nodes.push(P().row('Title', el('input', {
            class: 'p-in', type: 'text', placeholder: 'e.g. Bohemian Rhapsody',
            value: (T.nowPlaying && T.nowPlaying.title) || '',
            oninput: (e) => {
              T.nowPlaying = T.nowPlaying || {};
              T.nowPlaying.title = e.target.value;
              sync();
              P().push(false);
            },
          })));
          nodes.push(P().row('Artist', el('input', {
            class: 'p-in', type: 'text', placeholder: 'e.g. Queen',
            value: (T.nowPlaying && T.nowPlaying.artist) || '',
            oninput: (e) => {
              T.nowPlaying = T.nowPlaying || {};
              T.nowPlaying.artist = e.target.value;
              sync();
              P().push(false);
            },
          })));
        }
    }
 else {
      // --------------------------------------------------------------- promise
      const isWin = !!(window.SV_PLATFORM && window.SV_PLATFORM.isWindows);
      const doc = T.lyricsSource && window.SVLyrics ? window.SVLyrics.parse(T.lyricsSource) : null;
      const info = doc
        ? doc.lines.length + ' lines · ' + doc.format.toUpperCase() +
          (doc.lines.some((l) => l.words && l.words.length) ? ' · karaoke timed' : '')
        : 'no file loaded';
      nodes.push(P().row('File', el('span', { class: 'txt-info', text: (T.lyricsName || '') + ' ' + info })));

      nodes.push(el('div', { class: 'row' }, [
        el('button', {
          class: 'btn', type: 'button', icon: 'folder-open', text: 'Load Lyrics File',
          onclick: async () => {
            if (!window.api || !window.api.importShaderText) { P().toast('Import is not available.'); return; }
            const r = await window.api.importShaderText();
            if (!r || !r.ok) return;
            T.lyricsSource = r.text;
            T.lyricsName = r.name || '';
            sync();
            P().push(true);
            const d = window.SVLyrics ? window.SVLyrics.parse(r.text) : null;
            rerender();
            P().toast(d ? (d.lines.length + ' lines read (' + d.format.toUpperCase() + ')') : 'Loaded.');
          },
        }),
        el('button', {
          class: 'btn ghost', type: 'button', text: 'Clear',
          onclick: () => {
            T.lyricsSource = '';
            T.lyricsName = '';
            sync();
            P().push(true);
            rerender();
          },
        }),
      ]));

      if (T.lyricsFollow !== true && window.SVLyricsClock && window.SVLyricsClock.controls) {
        nodes.push(window.SVLyricsClock.controls({ el }));
      }

      if (isWin && window.SVLyricsLibUi && window.SVLyricsLibUi.block) {
        const extra = window.SVLyricsLibUi.block({ txt: T, rerender, sync });
        for (let i = 0; i < extra.length; i++) nodes.push(extra[i]);
      }
      nodes.push(SP().miniSlider('Sync Offset', () => T.offset || 0, (v) => { T.offset = v; sync(); }, {
        min: -10, max: 10, step: 0.05, fmt: (v) => (v > 0 ? '+' : '') + (+v).toFixed(2) + ' s',
      }));
      nodes.push(SP().miniToggle('Karaoke Highlight', () => T.karaoke !== false, (v) => { T.karaoke = v; sync(); }, rerender));
      nodes.push(el('div', { class: 'studio-note dim-hint', text: 'LRC and SRT are supported; format is detected from file content. If word timings exist in enhanced LRC, karaoke highlighting advances word-by-word, otherwise it flows smoothly across the line.' }));
    }

    // ------------------------------------------------------------- view
    if ((T.source || 'static') === 'lyrics'
      && window.SV_PLATFORM && window.SV_PLATFORM.isWindows
      && window.SVLyricsLibUi && window.SVLyricsLibUi.library) {
      nodes.push(SP().foldable('Lyrics Library', () => window.SVLyricsLibUi.library({ txt: T, rerender, sync }), 'lyrics-lib-text'));
    }
    nodes.push(SP().foldable('Typography', () => [
      SP().miniSelect('Font', FONT_LABELS, () => T.font, (v) => { T.font = v; sync(); }),
      SP().miniSlider('Size', () => T.size == null ? 0.09 : T.size, (v) => { T.size = v; sync(); }, {
        min: 0.02, max: 0.35, step: 0.005, fmt: (v) => Math.round(v * 100) + '%',
      }),
      SP().miniSlider('Thickness', () => T.weight || 700, (v) => { T.weight = Math.round(v / 100) * 100; sync(); }, {
        min: 100, max: 900, step: 100, fmt: (v) => String(Math.round(v / 100) * 100),
      }),
      SP().miniSelect('Alignment', ALIGN_LABELS, () => T.align || 'center', (v) => { T.align = v; sync(); }),
      SP().miniSlider('Horizontal', () => T.x == null ? 0.5 : T.x, (v) => { T.x = v; sync(); }, { min: 0, max: 1, step: 0.005, percent: true }),
      SP().miniSlider('Vertical', () => T.y == null ? 0.5 : T.y, (v) => { T.y = v; sync(); }, { min: 0, max: 1, step: 0.005, percent: true }),
      SP().miniSelect('Vertical Alignment', [['top', 'Top'], ['middle', 'Mid'], ['bottom', 'Bottom']],
        () => T.vAlign || 'middle', (v) => { T.vAlign = v; sync(); }),
      SP().miniSlider('Opacity', () => T.opacity == null ? 1 : T.opacity, (v) => { T.opacity = v; sync(); }, { min: 0, max: 1, step: 0.01, percent: true }),
      SP().miniSlider('Outline', () => T.outline || 0, (v) => { T.outline = v; sync(); }, { min: 0, max: 1, step: 0.02 }),
      SP().miniSlider('Shadow', () => T.shadow || 0, (v) => { T.shadow = v; sync(); }, { min: 0, max: 1, step: 0.02 }),
      SP().miniSlider('Maximum Width', () => (T.maxWidth == null ? 0.9 : T.maxWidth), (v) => { T.maxWidth = v; sync(); },
        { min: 0.2, max: 1, step: 0.01, percent: true }),
      SP().miniToggle('Scroll Long Text', () => T.scrollOverflow !== false, (v) => { T.scrollOverflow = v; sync(); }, rerender),
      ...(T.scrollOverflow !== false && !T.marquee ? [
        SP().miniSlider('Scroll Speed', () => (T.scrollSpeed == null ? 1 : T.scrollSpeed), (v) => { T.scrollSpeed = v; sync(); },
          { min: 0.25, max: 4, step: 0.05, fmt: (v) => (+v).toFixed(2) + '×' }),
      ] : []),
    ]));
    nodes.push(el('div', { class: 'studio-note dim-hint',
      text: 'Text wider than this box scrolls back and forth. When marquee is on, that loop is used instead.' }));

    nodes.push(SP().foldable('Color', () => {
      const cfg = P().cfg();
      /* The text's own mode (same order as modes/text.js). This choice used to be
         wrote the visualizer's mode: In the text above Bars
         When you chose a rainbow, the Bars also became rainbows (#695). text
         As for the visualizer itself, the two remain the same. */
      const getMode = () => T.colorMode
        || (T.useCustomColor ? 'custom' : null)
        || (cfg.visualizer && cfg.visualizer.colorMode)
        || 'theme';
      const setMode = (m) => {
        T.colorMode = m;
        T.useCustomColor = (m === 'custom');
        if (cfg.visualizer && cfg.visualizer.type === 'text') {
          cfg.visualizer.colorMode = m;
          cfg.visualizer.rainbow = (m === 'rainbow');
        }
        sync();
      };
      const kids = [
        SP().miniSegment('Color Mode', [
          ['custom', 'Fixed Color'],
          ['theme', 'Color Theme'],
          ['rainbow', 'Rainbow'],
        ], getMode, setMode, rerender),
      ];
      if (getMode() === 'custom') {
        kids.push(P().color('Text Color', 'text.color'));
        if ((T.source || 'static') === 'lyrics' && T.karaoke !== false) {
          kids.push(P().color('Highlight Color', 'text.colorHighlight'));
          kids.push(el('div', { class: 'studio-note dim-hint',
            text: 'Colors the part being sung. Static text and now playing do not use this color.' }));
        }
      } else if (getMode() === 'theme') {
        kids.push(el('div', { class: 'studio-note dim-hint', text: 'Colors come from the scene palette, so changing the palette changes the text too.' }));
      }
      return kids;
    }));

    nodes.push(SP().foldable('Motion & Audio', () => [
      SP().miniSelect('Entrance', ANIM_LABELS, () => T.animation || 'fade', (v) => { T.animation = v; sync(); }),
      SP().miniSlider('Entrance Duration', () => T.animDuration == null ? 0.45 : T.animDuration, (v) => { T.animDuration = v; sync(); }, {
        min: 0.05, max: 2, step: 0.05, fmt: (v) => (+v).toFixed(2) + ' s',
      }),
      SP().miniSlider('Bass Pulse', () => T.audioScale == null ? 0.12 : T.audioScale, (v) => { T.audioScale = v; sync(); }, {
        min: 0, max: 0.6, step: 0.01,
      }),
      SP().miniSlider('Jitter', () => T.audioJitter || 0, (v) => { T.audioJitter = v; sync(); }, { min: 0, max: 1, step: 0.02 }),
      SP().miniToggle('Per-Character Response', () => !!T.perCharacter, (v) => { T.perCharacter = v; sync(); }, rerender),
      T.perCharacter
        ? SP().miniSlider('Character Lift', () => T.audioLift == null ? 0.25 : T.audioLift, (v) => { T.audioLift = v; sync(); }, { min: 0, max: 1, step: 0.02 })
        : null,
    ].filter(Boolean)));

    return el('div', { class: 'txt-panel' }, nodes);
  }

  window.SVTextPanel = { panel };
})();
