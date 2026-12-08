/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Kurtosis (pixel aspect ratio) correction panel.
 *
 * For panels whose physical shape does not match the declared resolution. mathematics
 * in src/shared/aspect.js, tests in tests/aspect.test.js; here only
 * the user has how to get to that single number.
 *
 * STARTING POINT OF DESIGN
 * The person who will use this panel usually CANNOT measure his screen: behind the scene
 * No one knows the physical size of the LED wall, nor does it have a technical sheet. But one
 * Everyone sees whether the circle is round or not. So the real way
 * calibration pattern + slider; Numeric inputs are auxiliary, not the other way around.
 *
 * Slider LOGARITHMIC. If linear it would be "no correction" in the range 0.25..4
 * The (1.0) point would remain at 21% and the two directions would not feel equal. 1.0 with log2
 * It stops right in the middle, vertical and horizontal correction is symmetrical. */
(function () {
  const P = () => window.SVPanel;
  const SP = () => window.SVScenePanels;
  const A = () => window.SVAspect;

  const PATTERN_LABELS = [
    ['none', 'None'],
    ['circle', 'Circle'],
    ['square', 'Square'],
    ['grid', 'Grid and Circle'],
  ];

  const QUALITY_LABELS = [
    ['quality', 'Quality — no resolution lost'],
    ['balanced', 'Balanced — same pixel count'],
    ['performance', 'Performance — fewest pixels'],
  ];

  let editTarget = null; // corrected exit switch
  let displays = [];

  // Temporary fields for numeric assistants (not written to configuration)
  const scratch = { physW: '', physH: '', arW: '', arH: '', srcW: '', srcH: '' };

  function rootOf(cfg) {
    const a = cfg.aspect || (cfg.aspect = window.SV.defaultConfig().aspect);
    a.outputs = a.outputs || {};
    return a;
  }

  function ensureOutput(cfg, key) {
    const root = rootOf(cfg);
    if (!root.outputs[key]) root.outputs[key] = A().defaultOutput();
    const o = root.outputs[key];
    // Complete missing fields from old settings files
    const def = A().defaultOutput();
    for (const k of Object.keys(def)) if (o[k] == null) o[k] = def[k];
    o.enabled = true;
    return o;
  }

  /* Frame size of selected output — actual cost and resulting resolution
     To show it with numbers. primary display example with 'default' selected
     is taken; Which screen it is is stated in the text so that the user does not have to guess. */
  function frameOf(cfg) {
    let d = null;
    if (editTarget && editTarget !== 'default') {
      d = displays.find((x) => String(x.id) === String(editTarget)) || null;
    }
    if (!d) d = displays.find((x) => x.isPrimary) || displays[0] || null;
    if (!d || !d.size) return { w: 1920, h: 1080, label: '', guess: true };
    const sf = d.scaleFactor || 1;
    const rs = Math.max(0.4, Math.min(1, (cfg.power && cfg.power.renderScale) || 1));
    return {
      w: Math.round(d.size.width * sf * rs),
      h: Math.round(d.size.height * sf * rs),
      label: d.label || '',
      guess: false,
    };
  }

  // Direction description: let the user know which direction they pull the slider
  function directionText(par) {
    if (Math.abs(par - 1) < 0.005) return 'no correction';
    return par > 1 ? 'content is stretched vertically' : 'content is stretched horizontally';
  }

  function numBox(key, placeholder, onEnter) {
    const el = P().el;
    return el('input', {
      class: 'p-in tiny',
      type: 'number',
      step: 'any',
      min: 0,
      placeholder,
      value: scratch[key],
      oninput: (e) => { scratch[key] = e.target.value; },
      onkeydown: (e) => { if (e.key === 'Enter') onEnter(); },
    });
  }

  function panel() {
    const el = P().el;
    const cfg = P().cfg();
    const root = rootOf(cfg);
    const rerender = () => P().apply();
    const nodes = [];

    nodes.push(SP().miniToggle('Aspect Correction On',
      () => !!root.enabled, (v) => { root.enabled = v; }, rerender));

    if (!root.enabled) {
      nodes.push(el('div', {
        class: 'studio-note dim-hint',
        text: 'Correction is off: the image goes to the display untouched and this stage has no measurable cost.',
      }));
      return el('div', { class: 'map-panel' }, nodes);
    }

    // Which output is being corrected — same pattern as in the mapping panel
    const opts = [['default', 'All Displays (default)']];
    for (const d of displays) opts.push([String(d.id), d.label || ('Display ' + d.id)]);
    if (!editTarget || !opts.some((o) => o[0] === editTarget)) editTarget = 'default';
    nodes.push(SP().miniSelect('Corrected Output', opts,
      () => editTarget, (v) => { editTarget = v; }, rerender));

    const out = ensureOutput(cfg, editTarget);

    /* IMPORTANT WARNING, and this is the place deliberately — before starting the calibration
       must be seen first.

       The first solution found by the user with flatness is to transfer the image to another
       It is done by stretching it in the program and loading it that way. Those files ALREADY make up for the compensation.
       Contains. When the correction is turned on, they are corrected once again and in the opposite direction,
       they deteriorate at the same rate; The user ends up worse off than where he started.
       remains with the scene. The panel's promise of "one adjustment will fix everything" is new content
       True for, not for manually repaired files. */
    nodes.push(el('div', {
      class: 'studio-note',
      text: 'First replace any images you stretched by hand with their originals. Those files already carry the compensation, so they would be corrected a second time and end up distorted the other way.',
    }));

    // Calibration
    nodes.push(el('div', { class: 'studio-note', text: 'Turn on a pattern and look at the corrected display; move the slider until the circle looks round. You do not need to measure anything.' }));

    nodes.push(SP().miniSelect('Calibration Pattern', PATTERN_LABELS,
      () => out.pattern || 'none', (v) => { out.pattern = v; }, rerender));

    /* Actual control. The slider carries log2(PAR); The reading is the PAR itself. */
    const parLabel = el('span', { class: 'val' });
    const setParLabel = () => {
      const p = out.par;
      parLabel.textContent = p.toFixed(3) + '  (' + A().ratioText(p) + ')  ·  '
        + window.SVI18n.t(directionText(p));
    };
    const slider = el('input', {
      type: 'range',
      min: Math.log2(A().MIN_PAR),
      max: Math.log2(A().MAX_PAR),
      step: 0.002,
      value: Math.log2(out.par || 1),
      oninput: (e) => {
        out.par = Math.pow(2, parseFloat(e.target.value));
        setParLabel();
        P().push(false);
      },
    });
    setParLabel();
    nodes.push(el('div', { class: 'ctrl' }, [
      el('div', { class: 'row' }, [
        el('label', { class: 'lbl', text: 'Pixel Ratio' }), parLabel,
      ]),
      slider,
    ]));

    /* Fine tuning. It's hard to capture the last 1% with the slider; these buttons on the field
       faster than dragging a mouse. */
    const nudge = (mul) => {
      out.par = Math.max(A().MIN_PAR, Math.min(A().MAX_PAR, out.par * mul));
      rerender();
    };
    nodes.push(el('div', { class: 'row' }, [
      el('button', { class: 'btn ghost tiny', type: 'button', text: '− Fine', onclick: () => nudge(1 / 1.005) }),
      el('button', { class: 'btn ghost tiny', type: 'button', text: '+ Fine', onclick: () => nudge(1.005) }),
      el('button', {
        class: 'btn ghost tiny', type: 'button', text: 'Reset',
        onclick: () => { out.par = 1; rerender(); },
      }),
    ]));

    // ------------------------------------------------------ resolution budget
    nodes.push(SP().miniSelect('Resolution Budget', QUALITY_LABELS,
      () => out.quality || A().DEFAULT_QUALITY, (v) => { out.quality = v; }, rerender));

    const fr = frameOf(cfg);
    const r = A().renderSize(fr.w, fr.h, out);
    /* Cost line has fixed pattern, numbers are variable: as pattern in the dictionary
       being translated (see i18n.js). The screen name resides in a SEPARATE node — to the pattern
       If it were included, the pattern would not be anchored and the translation would be missed; the name is already in the main process
       Sounds localized. */
    if (!fr.guess && fr.label) {
      nodes.push(el('div', { class: 'studio-note dim-hint', text: fr.label }));
    }
    const costLine = 'ekran ' + fr.w + '×' + fr.h
      + ' · drawing ' + r.w + '×' + r.h
      + ' · ' + r.pixelRatio.toFixed(2) + ' kat piksel';
    nodes.push(el('div', { class: 'studio-note dim-hint', text: costLine }));
    if (r.capped) {
      nodes.push(el('div', {
        class: 'studio-note',
        text: 'The pixel ceiling was reached: the correction stays accurate but the image softens a little. Lowering the resolution budget costs nothing here.',
      }));
    }

    // ------------------------------------------------------ digital inputs
    nodes.push(el('div', {
      class: 'studio-note dim-hint',
      text: 'If you know the measurement you can enter it directly; you do not have to touch the slider.',
    }));

    const applyPar = (v) => { out.par = v; rerender(); };

    // 1) Physical size of the panel
    nodes.push(el('div', { class: 'map-num' }, [
      el('span', { class: 'map-num-lbl', text: 'Panel Size (width × height)' }),
      numBox('physW', 'width', () => {}),
      numBox('physH', 'height', () => {}),
      el('button', {
        class: 'btn ghost tiny', type: 'button', text: 'Apply',
        onclick: () => applyPar(A().parFromPhysical(fr.w, fr.h, scratch.physW, scratch.physH)),
      }),
    ]));

    // 2) Actual aspect ratio of the panel
    nodes.push(el('div', { class: 'map-num' }, [
      el('span', { class: 'map-num-lbl', text: 'True Aspect Ratio' }),
      numBox('arW', '21', () => {}),
      numBox('arH', '9', () => {}),
      el('button', {
        class: 'btn ghost tiny', type: 'button', text: 'Apply',
        onclick: () => applyPar(A().parFromAspect(fr.w, fr.h, scratch.arW, scratch.arH)),
      }),
    ]));

    /* 3) From the user's own solution. Most people with flatulence seek relief from a
       finds the image by stretching and uploading it in another program; that file is already PAR
       It measures. There is no need to re-measure when there is a ready answer.

       The warning immediately following this field is essential: the person who enters the measurement here
       He is saying that he has a stretched file in his hand, so correction
       Exactly that person who will fall into double compensation when it opens. */
    nodes.push(el('div', { class: 'map-num' }, [
      el('span', { class: 'map-num-lbl', text: 'Size of the Image You Stretched by Hand' }),
      numBox('srcW', 'width', () => {}),
      numBox('srcH', 'height', () => {}),
      el('button', {
        class: 'btn ghost tiny', type: 'button', text: 'Apply',
        onclick: () => applyPar(A().parFromStretchedSource(scratch.srcW, scratch.srcH)),
      }),
    ]));
    nodes.push(el('div', {
      class: 'studio-note dim-hint',
      text: 'Once you have the measurement, remember to swap that image back to its original.',
    }));

    nodes.push(el('div', {
      class: 'studio-note dim-hint',
      text: 'The correction applies only to the visualizer window on this display. Exported video, the stream and the web overlay are left alone: they are watched on other screens, where the correction would itself be the distortion.',
    }));

    return el('div', { class: 'map-panel' }, nodes);
  }

  function init() {
    if (!window.api || !window.api.getDisplays) return;
    window.api.getDisplays().then((list) => { displays = list || []; }).catch(() => {});
  }

  window.SVAspectPanel = { panel, init };
})();
