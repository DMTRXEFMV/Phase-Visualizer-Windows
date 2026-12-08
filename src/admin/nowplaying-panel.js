/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Playing track panel.
 *
 * There is a LIVE STATUS line at the top of the panel, and this is intentional: the feature is
 * It reads the media session, when it cannot read it, nothing appears on the screen. reason
 * If it does not appear, the user keeps messing with the settings. The line distinguishes three things —
 * reading is not working, it is working but nothing is playing, it is working and this track
 * rings.
 *
 * Lots of settings; divided into collapsible heads. Default is `null`
 * fields mean "import": stroke, bar when user selects Modern/OG
 Values such as * thickness fall into place automatically, but
 * It can also be crushed. */
(function () {
  const P = () => window.SVPanel;
  const SP = () => window.SVScenePanels;
  const NP = () => window.SVNowPlaying;

  const SOURCE_LABELS = [['system', 'Read from System'], ['manual', 'Manual Entry']];
  const MODE_LABELS = [['always', 'Always Visible'], ['onChange', 'On Track Change']];
  const SPEED_LABELS = [['fast', 'Fast'], ['normal', 'Normal'], ['slow', 'Slow']];
  const STYLE_LABELS = [['modern', 'Modern'], ['og', 'OG (Classic)']];
  const ANIM_LABELS = [
    ['none', 'None'], ['fade', 'Fade'], ['slideUp', 'Slide Up'],
    ['slideLeft', 'Slide Left'], ['scale', 'Zoom'],
    ['typewriter', 'Typewriter'], ['wipe', 'Pitch'],
  ];
  const ALIGN_LABELS = [['left', 'Left'], ['center', 'Center'], ['right', 'Right']];
  const FONT_LABELS = [
    ['', 'Same as Text Layer'],
    ['system-ui, -apple-system, Segoe UI, Roboto, sans-serif', 'System'],
    ['Georgia, "Times New Roman", serif', 'Serif'],
    ['ui-monospace, "Cascadia Code", Consolas, monospace', 'Monospace'],
    ['Impact, "Arial Black", sans-serif', 'Heavy Display'],
    ['"Trebuchet MS", "Segoe UI", sans-serif', 'Rounded'],
  ];

  // ------------------------------------------------------------------------------- live status
  let live = null;
  let status = null;
  let wired = false;
  let statusEl = null;

  function paintStatus() {
    if (!statusEl || !statusEl.isConnected) return;
    const N = NP();
    statusEl.removeAttribute('translate');
    if (status && status.supported === false) {
      statusEl.textContent = 'Cannot read from system' + (status.error ? ' — ' + status.error : '');
      statusEl.className = 'txt-info np-status bad';
      return;
    }
    if ((!live || !live.has) && status && status.error) {
      statusEl.textContent = 'Cannot read from system — ' + status.error;
      statusEl.className = 'txt-info np-status bad';
      return;
    }
    if (!live || !live.has) {
      statusEl.textContent = 'Nothing is currently playing';
      statusEl.className = 'txt-info np-status';
      return;
    }
    const st = N ? N.resolve(live, Date.now()) : null;
    statusEl.setAttribute('translate', 'no');
    const who = [live.title, live.artist].filter(Boolean).join(' — ') || '(untitled)';
    const time = st && !st.live && st.duration > 0
      ? '  ·  ' + N.fmtTime(st.position) + ' / ' + N.fmtTime(st.duration)
      : '';
    if (window.SVIcons && statusEl.nodeType === 1) window.SVIcons.set(statusEl, live.playing ? 'play' : 'pause', who + time);
    else statusEl.textContent = who + time;
    statusEl.className = 'txt-info np-status ok';
  }

  function ensureLive() {
    if (wired || !window.api || !window.api.onNowPlaying) return;
    wired = true;
    window.SVNowLive = window.SVNowLive || { state: null };
    window.api.onNowPlaying((st) => {
      live = st;
      window.SVNowLive.state = st;
      paintStatus();
    });
    if (window.api.nowPlayingCurrent) {
      window.api.nowPlayingCurrent().then((st) => {
        live = st;
        window.SVNowLive.state = st;
        paintStatus();
      }).catch(() => {});
    }
    if (window.api.nowPlayingStatus) {
      window.api.nowPlayingStatus().then((s) => { status = s; paintStatus(); }).catch(() => {});
    }
    /* The position is calculated from the anchor, new messages flow without waiting; of the line
       It's rewritten every half second to make it look live. */
    setInterval(paintStatus, 500);
  }

  function coverFileRow(el, P, C, rerender) {
    C.manual = C.manual || {};
    const fileInput = el('input', { type: 'file', accept: 'image/*' });
    fileInput.style.display = 'none';
    fileInput.addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async () => {
        // A file that cannot be opened (e.g. text named .png) will not have a cover
        if (P().imageOk && !(await P().imageOk(reader.result))) return;
        C.manual.artwork = reader.result;
        P().push(true);
        rerender();
      };
      reader.readAsDataURL(file);
    });
    const pick = el('button', {
      class: 'btn small', type: 'button', icon: 'image',
      text: C.manual.artwork ? 'Change Cover' : 'Choose Cover',
      onclick: () => fileInput.click(),
    });
    const remove = C.manual.artwork ? el('button', {
      class: 'btn ghost small danger', type: 'button', text: 'Remove Cover',
      onclick: () => {
        C.manual.artwork = '';
        P().push(true);
        rerender();
      },
    }) : null;
    const preview = C.manual.artwork
      ? el('img', { class: 'logo-preview', src: C.manual.artwork, alt: 'Cover Artwork', style: 'display:block' })
      : null;
    return el('div', { class: 'ctrl' }, [
      el('div', { class: 'row' }, [pick, remove, fileInput].filter(Boolean)),
      preview,
    ].filter(Boolean));
  }

  // ------------------------------------------------------------------ panel
  function panel() {
    const el = P().el;
    const cfg = P().cfg();
    const C = cfg.nowplaying || (cfg.nowplaying = window.SV.defaultConfig().nowplaying);
    C.show = C.show || {};
    const rerender = () => P().apply();
    const nodes = [];

    const isWin = !!(window.SV_PLATFORM && window.SV_PLATFORM.isWindows);
    if (!isWin && (C.source || 'system') === 'system') C.source = 'manual';
    if (!isWin) C.coverSource = 'manual';
    const src = C.source || (isWin ? 'system' : 'manual');
    const fromSystem = isWin && src === 'system';
    if (src === 'system' && isWin && window.api && window.api.nowPlayingSubscribe) {
      window.api.nowPlayingSubscribe(true);
    }
    if (isWin) ensureLive();

    nodes.push(SP().miniToggle('Enabled', () => C.enabled !== false, (v) => { C.enabled = v; }, rerender));
    if (C.enabled === false) return el('div', { class: 'txt-panel' }, nodes);

    const sourceOpts = isWin ? SOURCE_LABELS : [['manual', 'Manual Entry']];
    nodes.push(SP().miniSelect('Source', sourceOpts, () => src, (v) => {
      C.source = isWin ? v : 'manual';
    }, rerender));

    if (src === 'system') {
      statusEl = el('span', { class: 'txt-info np-status', text: 'reading…' });
      nodes.push(P().row('Status', statusEl));
      paintStatus();
      nodes.push(el('div', { class: 'studio-note dim-hint',
        text: 'Information is read from the operating system media session; Spotify, YouTube Music, browsers, and most media players are supported. Read data never leaves this machine.' }));
    } else {
      C.manual = C.manual || {};
      const man = (key, label) => P().row(label, el('input', {
        class: 'p-in', type: 'text', value: C.manual[key] || '',
        // push(false): no redraw, otherwise focus would be lost on each letter
        oninput: (e) => { C.manual[key] = e.target.value; P().push(false); },
      }));
      nodes.push(man('title', 'Track Title'));
      nodes.push(man('artist', 'Artist'));
      nodes.push(man('album', 'Album'));
      const clock = window.SVScenePanels;
      nodes.push(P().row('Duration', el('input', {
        class: 'p-in', type: 'text',
        value: clock ? clock.formatClock(C.manual.duration) : '',
        placeholder: '3:24',
        oninput: (e) => {
          C.manual.duration = clock ? clock.parseClock(e.target.value) : 0;
          P().push(false);
        },
      })));
    }

    // ------------------------------------------------------------------------------- visibility
    nodes.push(SP().foldable('Visibility', () => {
      const kids = [
        SP().miniSelect('When', MODE_LABELS, () => C.mode || 'always', (v) => { C.mode = v; }, rerender),
      ];
      if ((C.mode || 'always') === 'onChange') {
        kids.push(el('button', {class:'btn small', type:'button', icon:'play', text:'Test Appearance', onclick:()=>window.api.nowPlayingPreview()}));
        kids.push(el('div', { class: 'studio-note dim-hint',
          text: 'Instead of staying static, appears only when advancing to a new track, stays for a duration, then fades out.' }));
        kids.push(SP().miniSelect('Speed', SPEED_LABELS, () => C.speed || 'normal', (v) => {
          C.speed = v; C.animDuration = null; C.holdSeconds = null;
        }, rerender));
        const sp = NP() ? NP().speedOf(C.speed) : { anim: 0.5, hold: 4 };
        kids.push(SP().miniSlider('Hold Duration', () => (C.holdSeconds == null ? sp.hold : C.holdSeconds),
          (v) => { C.holdSeconds = v; }, { min: 0.5, max: 20, step: 0.5, fmt: (v) => (+v).toFixed(1) + ' s' }));
      }
      return kids;
    }));

    // Displayed fields
    nodes.push(SP().foldable('Fields to Display', () => {
      const f = (key, label, def) => SP().miniToggle(label,
        () => (C.show[key] === undefined ? def : !!C.show[key]),
        (v) => { C.show[key] = v; }, rerender);
      const kids = [
        f('title', 'Track Title', true),
        f('artist', 'Artist', true),
        f('album', 'Album', false),
      ];
      /* The duration and player name come from the system session. hand written
         in the piece these fields would produce 0:00; so it is hidden. */
      if (fromSystem) {
        kids.push(f('appName', 'Player App Name', false));
        kids.push(f('elapsed', 'Elapsed Time', true));
        kids.push(f('remaining', 'Remaining Time', false));
        kids.push(f('total', 'Total Duration', true));
        kids.push(f('bar', 'Progress Bar', true));
      }
      kids.push(SP().miniToggle('Track and Artist on One Line', () => !!C.oneLine, (v) => { C.oneLine = v; }, rerender));
      if (C.oneLine) {
        kids.push(P().row('Separator', el('input', {
          class: 'p-in', type: 'text', value: C.separator === undefined ? ' — ' : C.separator,
          oninput: (e) => { C.separator = e.target.value; P().push(false); },
        })));
      }
      if (fromSystem) {
        kids.push(P().row('Time Separator', el('input', {
          class: 'p-in', type: 'text', value: C.timeSeparator === undefined ? ' / ' : C.timeSeparator,
          oninput: (e) => { C.timeSeparator = e.target.value; P().push(false); },
        })));
      }
      kids.push(el('div', { class: 'studio-note dim-hint',
        text: fromSystem
          ? 'Each field can be toggled individually: show only the track name, only the time, or only the progress bar.'
          : 'Track title, artist, and album can each be turned off.' }));
      return kids;
    }));

    // ----------------------------------------------------------------- text
    nodes.push(SP().foldable('Typography & Layout', () => {
      const style = NP() ? NP().styleOf(C.style) : { weight: 600, outline: 0, shadow: 0.55 };
      return [
        SP().miniSelect('Preset Style', STYLE_LABELS, () => C.style || 'modern', (v) => {
          /* The pattern is not a separate code path, just default values.
             We reset the hand crushes so the selection is actually visible. */
          C.style = v;
          C.weight = null; C.outline = null; C.shadow = null;
          C.uppercase = null; C.barHeight = null; C.barSegments = null;
          C.barRadius = null; C.barBackOpacity = null;
        }, rerender),
        SP().miniSelect('Font', FONT_LABELS, () => C.font || '', (v) => { C.font = v; }),
        SP().miniSlider('Size', () => (C.size == null ? 0.042 : C.size), (v) => { C.size = v; },
          { min: 0.015, max: 0.16, step: 0.002, fmt: (v) => (v * 100).toFixed(1) + '%' }),
        SP().miniSlider('Thickness', () => (C.weight == null ? style.weight : C.weight),
          (v) => { C.weight = Math.round(v / 100) * 100; },
          { min: 100, max: 900, step: 100, fmt: (v) => String(Math.round(v / 100) * 100) }),
        SP().miniToggle('Uppercase', () => (C.uppercase == null ? style.uppercase : !!C.uppercase),
          (v) => { C.uppercase = v; }, rerender),
        SP().miniSelect('Alignment', ALIGN_LABELS, () => C.align || 'center', (v) => { C.align = v; }),
        SP().miniSlider('Horizontal', () => (C.x == null ? 0.5 : C.x), (v) => { C.x = v; },
          { min: 0, max: 1, step: 0.005, percent: true }),
        SP().miniSlider('Vertical', () => (C.y == null ? 0.86 : C.y), (v) => { C.y = v; },
          { min: 0, max: 1, step: 0.005, percent: true }),
        SP().miniSelect('Vertical Alignment', [['top', 'Top'], ['middle', 'Mid'], ['bottom', 'Bottom']],
          () => C.vAlign || 'middle', (v) => { C.vAlign = v; }),
        SP().miniSlider('Line Gap', () => (C.lineGap == null ? 0.32 : C.lineGap), (v) => { C.lineGap = v; },
          { min: 0, max: 1.2, step: 0.02 }),
        SP().miniSlider('Opacity', () => (C.opacity == null ? 1 : C.opacity), (v) => { C.opacity = v; },
          { min: 0, max: 1, step: 0.01, percent: true }),
        SP().miniSlider('Outline', () => (C.outline == null ? style.outline : C.outline), (v) => { C.outline = v; },
          { min: 0, max: 1, step: 0.02 }),
        SP().miniSlider('Shadow', () => (C.shadow == null ? style.shadow : C.shadow), (v) => { C.shadow = v; },
          { min: 0, max: 1, step: 0.02 }),
        SP().miniSlider('Maximum Width', () => (C.maxWidth == null ? 0.8 : C.maxWidth), (v) => { C.maxWidth = v; },
          { min: 0.2, max: 1, step: 0.01, percent: true }),
        SP().miniToggle('Scroll Long Titles', () => C.scrollLongTitles !== false, (v) => { C.scrollLongTitles = v; }, rerender),
        ...(C.scrollLongTitles !== false ? [
          SP().miniSlider('Scroll Speed', () => (C.scrollSpeed == null ? 1 : C.scrollSpeed), (v) => { C.scrollSpeed = v; },
            { min: 0.25, max: 4, step: 0.05, fmt: (v) => (+v).toFixed(2) + '×' }),
        ] : []),
      ];
    }));

    // ---------------------------------------------------------------- stick
    if (fromSystem && C.show.bar !== false) {
      nodes.push(SP().foldable('Progress Bar', () => {
        const style = NP() ? NP().styleOf(C.style) : { barHeight: 0.005, barSegments: 0, barBackOpacity: 0.22 };
        return [
          SP().miniSlider('Width', () => (C.barWidth == null ? 0.42 : C.barWidth), (v) => { C.barWidth = v; },
            { min: 0.05, max: 1, step: 0.01, percent: true }),
          SP().miniSlider('Thickness', () => (C.barHeight == null ? style.barHeight : C.barHeight),
            (v) => { C.barHeight = v; }, { min: 0.001, max: 0.04, step: 0.001, fmt: (v) => (v * 100).toFixed(1) + '%' }),
          SP().miniSlider('Segment Count', () => (C.barSegments == null ? style.barSegments : C.barSegments),
            (v) => { C.barSegments = Math.round(v); },
            { min: 0, max: 80, step: 1, fmt: (v) => (v < 1 ? 'continuous' : Math.round(v) + ' segments') }),
          SP().miniSlider('Gap from Text', () => (C.barGap == null ? 0.5 : C.barGap), (v) => { C.barGap = v; },
            { min: 0, max: 2, step: 0.05 }),
          SP().miniSlider('Background Darkness', () => (C.barBackOpacity == null ? style.barBackOpacity : C.barBackOpacity),
            (v) => { C.barBackOpacity = v; }, { min: 0, max: 1, step: 0.02, percent: true }),
        ];
      }));
    }

    // -------------------------------------------------------- album cover overlay
    // Always-visible show/hide (not buried in a collapsed foldable).
    nodes.push(SP().miniToggle('Show Cover', () => !!C.coverOverlay, (v) => { C.coverOverlay = !!v; }, rerender));
    if (C.coverOverlay) {
      nodes.push(el('div', { class: 'studio-note dim-hint',
        text: 'Places the playing track\'s album cover beside or above the text. Size follows the short side of the screen. If no cover is available, nothing is drawn. Off by default.' }));
      if (isWin) {
        nodes.push(SP().miniSelect('Cover Source', [
          ['auto', 'Automatic (System)'],
          ['manual', 'Upload Image'],
        ], () => C.coverSource || 'auto', (v) => { C.coverSource = v; }, rerender));
        nodes.push(el('div', { class: 'studio-note dim-hint',
          text: (C.coverSource || 'auto') === 'manual'
            ? 'The image you upload is shown beside the text.'
            : 'On Windows the cover comes from the playing track. You can also upload your own image; it is used when the track has no artwork.' }));
      } else {
        nodes.push(el('div', { class: 'studio-note dim-hint',
          text: 'Album artwork cannot be read automatically on this platform. Upload the image you want to show.' }));
      }
      nodes.push(coverFileRow(el, P, C, rerender));
      nodes.push(SP().foldable('Album Cover (Overlay)', () => [
        SP().miniSlider('Size', () => (C.coverSize == null ? 0.14 : C.coverSize),
          (v) => { C.coverSize = v; }, { min: 0.05, max: 0.5, step: 0.01, percent: true }),
        SP().miniSlider('Gap from Text', () => (C.coverGap == null ? 0.35 : C.coverGap),
          (v) => { C.coverGap = v; }, { min: 0, max: 1, step: 0.02, percent: true }),
        SP().miniSlider('Corner / Oval', () => (C.coverRadius == null ? 0.14 : C.coverRadius),
          (v) => { C.coverRadius = v; }, { min: 0, max: 0.5, step: 0.01, percent: true }),
        SP().miniSelect('Cover Fit', [
          ['natural', 'Natural aspect'],
          ['square', 'Stretch to square'],
          ['cover', 'Crop to square'],
          ['contain', 'Fit inside square'],
        ], () => C.coverFit || 'natural', (v) => { C.coverFit = v; }),
        SP().miniSelect('Position', [
          ['auto', 'Auto (Top)'],
          ['left', 'Left'],
          ['right', 'Right'],
          ['top', 'Top'],
        ], () => C.coverSide || 'auto', (v) => { C.coverSide = v; }),
        SP().miniSlider('Cover Bass Pulse', () => (C.coverAudioScale == null ? 0 : C.coverAudioScale),
          (v) => { C.coverAudioScale = v; }, { min: 0, max: 0.4, step: 0.01 }),
      ]));
    }

    // Color
    nodes.push(SP().foldable('Color', () => {
      /* The current mode of the track being played (same order as modes/nowplaying.js).
         It used to write the visualizer's mode (#695); playing track
         As for the visualizer itself, the two remain the same. */
      const getMode = () => C.colorMode
        || (C.useCustomColor ? 'custom' : null)
        || (cfg.visualizer && cfg.visualizer.colorMode)
        || 'theme';
      const setMode = (m) => {
        C.colorMode = m;
        C.useCustomColor = (m === 'custom');
        if (cfg.visualizer && cfg.visualizer.type === 'nowplaying') {
          cfg.visualizer.colorMode = m;
          cfg.visualizer.rainbow = (m === 'rainbow');
        }
      };
      const kids = [
        SP().miniSegment('Color Mode', [
          ['custom', 'Fixed Color'],
          ['theme', 'Color Theme'],
          ['rainbow', 'Rainbow'],
        ], getMode, setMode, rerender),
      ];
      if (getMode() === 'custom') {
        kids.push(P().color('Track Title', 'nowplaying.color'));
        kids.push(P().color('Secondary Text', 'nowplaying.colorDim'));
        if (fromSystem) kids.push(P().color('Progress Bar', 'nowplaying.colorBar'));
      } else if (getMode() === 'theme') {
        kids.push(el('div', { class: 'studio-note dim-hint',
          text: 'Colors come from the scene palette, so changing the palette changes the text too.' }));
      }
      return kids;
    }));

    // -------------------------------------------------------------- hareket
    nodes.push(SP().foldable('Movement', () => {
      const sp = NP() ? NP().speedOf(C.speed) : { anim: 0.5 };
      return [
        SP().miniSelect('Entrance', ANIM_LABELS, () => C.animation || 'slideUp', (v) => { C.animation = v; }),
        SP().miniSlider('Entrance Duration', () => (C.animDuration == null ? sp.anim : C.animDuration),
          (v) => { C.animDuration = v; }, { min: 0.05, max: 3, step: 0.05, fmt: (v) => (+v).toFixed(2) + ' s' }),
        SP().miniSlider('Bass Pulse', () => (C.audioScale == null ? 0.04 : C.audioScale),
          (v) => { C.audioScale = v; }, { min: 0, max: 0.4, step: 0.01 }),
      ];
    }));

    return el('div', { class: 'txt-panel' }, nodes);
  }

  window.SVNowPlayingPanel = { panel };
})();
