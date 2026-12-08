/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
/* Phase modifications: Copyright (c) 2026 DMTRXEFMV. Original notices above are retained. */
'use strict';
/* Scene engines panels: Layers, Effects Chain and 3D Geometry.

   All three follow the same pattern: directly edit the list/object in the config and
   Emits live with push(). Since the controls are generated with SVPanel helpers
   The appearance remains the same as the other cards. */
(function () {
  const P = () => window.SVPanel;

  if (!window.__svMediaIpc && window.api && window.api.onVisualizerMessage) {
    window.__svMediaIpc = true;
    window.api.onVisualizerMessage((msg) => {
      if (!msg || msg.type !== 'media-status' || typeof window.SVMediaStatus !== 'function') return;
      window.SVMediaStatus(msg);
    });
  }

  /* Single setting reset: same as admin appendGrouped/lighting-general
     data-path + ctrl-reset. Only category level controls (stack key,
     transparent background etc.); EXCEPT inside the layer cards — there every area
     There is no separate reset. Partition/category reset layers root factory
     returns to default (empty array): user layers are removed,
     Ships with default stack (Layers specific). */
  function attachPath(ctrl, path) {
    const el = P().el;
    ctrl.setAttribute('data-path', path);
    if (P().isModified && P().isModified(path)) ctrl.classList.add('modified');
    const lbl = ctrl.querySelector && ctrl.querySelector('label.lbl');
    if (lbl && P().resetPath && P().defaultAt && P().defaultAt(path) !== undefined) {
      lbl.appendChild(el('button', {
        class: 'ctrl-reset',
        type: 'button',
        icon: 'reset',
        title: 'Reset this setting to its default',
        onclick: (e) => {
          e.preventDefault();
          e.stopPropagation();
          P().resetPath(path);
        },
      }));
    }
    return ctrl;
  }


  /* Intra-layer single setting reset: no config path (layers[] default empty),
     so open works with default value. Category level from attachPath
     separate; stack switch is NOT included in this. */
  function attachDefault(ctrl, get, set, defVal) {
    if (!ctrl || defVal === undefined) return ctrl;
    const el = P().el;
    const same = (a, b) => {
      if (a === b) return true;
      if (typeof a === 'object' || typeof b === 'object') {
        try { return JSON.stringify(a) === JSON.stringify(b); } catch (e) { return false; }
      }
      return false;
    };
    /* push() → refreshModifiedMarks() runs this callback. Layer-internal
       controls have no data-path, so the modified class is refreshed only
       here — including while a slider is dragged — so the per-control
       reset appears immediately after a change. */
    const syncModified = () => {
      const mod = !same(get(), defVal);
      if (ctrl.classList && typeof ctrl.classList.toggle === 'function') {
        ctrl.classList.toggle('modified', mod);
      } else if (mod) {
        ctrl.classList.add('modified');
      }
    };
    ctrl.setAttribute('data-sv-local-def', '1');
    ctrl._svSyncModified = syncModified;
    syncModified();
    const lbl = ctrl.querySelector && ctrl.querySelector('label.lbl');
    if (!lbl) return ctrl;
    if (lbl.querySelector && lbl.querySelector('.ctrl-reset')) return ctrl;
    const title = (window.SVI18n && window.SVI18n.t)
      ? window.SVI18n.t('Reset this setting to its default')
      : 'Reset this setting to its default';
    lbl.appendChild(el('button', {
      class: 'ctrl-reset',
      type: 'button',
      icon: 'reset',
      title,
      onclick: (e) => {
        e.preventDefault();
        e.stopPropagation();
        const v = (defVal !== null && typeof defVal === 'object')
          ? JSON.parse(JSON.stringify(defVal))
          : defVal;
        set(v);
        /* push hides the button, lowers the focus, and resets the scroll.
           The position is read while the button is still in focus; the recording goes after that. */
        if (P().rerender) P().rerender();
        else if (P().apply) P().apply();
        P().push(true);
      },
    }));
    return ctrl;
  }

  /* The locked layer does not move; Its neighbor cannot pass over it either.
     (changing places would move that too). */
  function moveItem(list, i, dir) {
    const j = i + dir;
    if (j < 0 || j >= list.length) return false;
    if ((list[i] && list[i].locked) || (list[j] && list[j].locked)) return false;
    const t = list[i];
    list[i] = list[j];
    list[j] = t;
    return true;
  }

  /* Title bar consisting of order/delete buttons.

     `reverse` is for where the list is shown on the screen in reverse order
     (layers). “Up” there means going FORWARD in the sequence, not BACKWARDS;
     Without the flag, the arrows would work opposite to what the user sees. */
  function itemHeader(list, i, title, onChange, extra, reverse) {
    const el = P().el;
    const up = reverse ? 1 : -1;
    // End element's arrow in that direction is off (nowhere to go)
    const can = (d) => i + d >= 0 && i + d < list.length;
    const kids = [
      el('button', {
        class: 'btn ghost tiny', type: 'button', icon: 'chevron-up', title: can(up) ? 'Move up' : 'Already at the top',
        disabled: !can(up),
        onclick: () => { if (moveItem(list, i, up)) onChange(); },
      }),
      el('button', {
        class: 'btn ghost tiny', type: 'button', icon: 'chevron-down', title: can(-up) ? 'Move down' : 'Already at the bottom',
        disabled: !can(-up),
        onclick: () => { if (moveItem(list, i, -up)) onChange(); },
      }),
      el('span', { class: 'item-title', text: title }),
    ];
    if (extra) kids.push(extra);
    kids.push(
      el('button', {
        class: 'btn ghost tiny danger', type: 'button', icon: 'x', title: 'Remove',
        onclick: () => { list.splice(i, 1); onChange(); },
      })
    );
    return el('div', { class: 'item-head' }, kids);
  }

  // Small labeled slider (inside layer/effect cards)
  function miniSlider(label, get, set, opts) {
    const el = P().el;
    const o = opts || {};
    const fmt = o.fmt || ((v) => (o.percent ? Math.round(v * 100) + '%' : (+v).toFixed(2)));
    const val = el('span', { class: 'val', text: fmt(get()) });
    const input = el('input', {
      type: 'range',
      min: o.min == null ? 0 : o.min,
      max: o.max == null ? 1 : o.max,
      step: o.step == null ? 0.01 : o.step,
      value: get(),
      oninput: (e) => {
        const v = parseFloat(e.target.value);
        set(v);
        val.textContent = fmt(v);
        P().push(false);
      },
    });
    const ctrl = el('div', { class: 'ctrl', 'data-anchor': String(label).slice(0, 80) }, [
      el('div', { class: 'row' }, [el('label', { class: 'lbl', text: label }), val]),
      input,
    ]);
    return o.def !== undefined ? attachDefault(ctrl, get, set, o.def) : ctrl;
  }

  function miniSelect(label, options, get, set, onAfter, def) {
    const el = P().el;
    const tr = (s) => (window.SVI18n && window.SVI18n.t ? window.SVI18n.t(s) : s);
    const sel = el('select', {
      class: 'p-in',
      onchange: (e) => { set(e.target.value); P().push(true); if (onAfter) onAfter(); },
    });
    for (const [v, t] of options) {
      const o = el('option', { value: v, text: tr(t) });
      if (String(get()) === String(v)) o.selected = true;
      sel.appendChild(o);
    }
    const ctrl = P().row(tr(label), sel);
    if (ctrl && ctrl.setAttribute) ctrl.setAttribute('data-anchor', String(label).slice(0, 80));
    return def !== undefined ? attachDefault(ctrl, get, (v) => { set(v); }, def) : ctrl;
  }

  function miniSegment(label, options, get, set, onAfter, def) {
    const el = P().el;
    const tr = (s) => (window.SVI18n && window.SVI18n.t ? window.SVI18n.t(s) : s);
    const cur = get();
    const seg = el('div', { class: 'segment' });
    for (const [v, t] of options) {
      const b = el('button', {
        type: 'button',
        class: cur === v ? 'active' : '',
        text: tr(t),
        onclick: () => {
          set(v);
          P().push(true);
          if (onAfter) onAfter();
        },
      });
      seg.appendChild(b);
    }
    const ctrl = el('div', { class: 'ctrl', 'data-anchor': String(label).slice(0, 80) }, [
      el('label', { class: 'lbl', text: tr(label) }),
      seg,
    ]);
    return def !== undefined ? attachDefault(ctrl, get, (v) => { set(v); }, def) : ctrl;
  }

  function isWindowsPlatform() {
    if (typeof window !== 'undefined' && window.SV_PLATFORM && typeof window.SV_PLATFORM.isWindows === 'boolean') {
      return window.SV_PLATFORM.isWindows;
    }
    if (typeof process !== 'undefined' && process.platform) {
      return process.platform === 'win32';
    }
    return false;
  }

  /* "3:24" or seconds. macOS/Linux does not read media sessions; duration is this value. */
  function parseClock(text) {
    const s = String(text == null ? '' : text).trim();
    if (!s) return 0;
    if (/^\d+(\.\d+)?$/.test(s)) return Math.max(0, Number(s));
    const p = s.split(':').map((x) => Number(String(x).trim()));
    if (p.some((n) => !Number.isFinite(n) || n < 0) || p.length < 2 || p.length > 3) return 0;
    if (p.length === 2) return p[0] * 60 + p[1];
    return p[0] * 3600 + p[1] * 60 + p[2];
  }
  function formatClock(sec) {
    sec = Math.round(Number(sec) || 0);
    if (sec <= 0) return '';
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    const two = (n) => (n < 10 ? '0' + n : String(n));
    return h > 0 ? h + ':' + two(m) + ':' + two(s) : m + ':' + two(s);
  }

  function miniToggle(label, get, set, onAfter, opts) {
    const el = P().el;
    const disabled = !!(opts && opts.disabled);
    const inp = el('input', {
      type: 'checkbox',
      disabled,
      onchange: (e) => {
        if (disabled) return;
        set(e.target.checked);
        P().push(true);
        if (onAfter) onAfter();
      },
    });
    inp.checked = !disabled && !!get();
    const switchEl = el('label', {
      class: 'switch small' + (disabled ? ' disabled' : ''),
      title: (opts && opts.title) || '',
    }, [inp, el('span', { class: 'track' })]);
    if (disabled && switchEl && switchEl.style) {
      switchEl.style.cursor = 'not-allowed';
      switchEl.style.opacity = '0.45';
      switchEl.style.pointerEvents = 'none';
    }
    let labelEl = label;
    if (opts && opts.badge) {
      labelEl = el('span', {}, [
        label + ' ',
        el('span', { class: 'pill', text: opts.badge }),
      ]);
    }
    const ctrl = P().row(labelEl, switchEl);
    if (typeof label === 'string' && ctrl && ctrl.setAttribute) ctrl.setAttribute('data-anchor', label.slice(0, 80));
    return (opts && opts.def !== undefined)
      ? attachDefault(ctrl, get, (v) => { set(!!v); }, opts.def)
      : ctrl;
  }

  function miniColor(label, get, set, def) {
    const el = P().el;
    const inp = el('input', {
      type: 'color',
      value: get() || '#ff0055',
      oninput: (e) => { set(e.target.value); P().push(false); },
    });
    const ctrl = P().row(label, inp);
    if (ctrl && ctrl.setAttribute && label != null) ctrl.setAttribute('data-anchor', String(label).slice(0, 80));
    return def !== undefined ? attachDefault(ctrl, get, set, def) : ctrl;
  }

  const foldStates = {};

  // Folding section (for secondary settings like transform/audio)
  function foldable(title, buildKids, key) {
    const k = key || title;
    const el = P().el;
    const body = el('div', { class: 'fold-body' });
    let open = !!foldStates[k];
    /* The arrow is a separate element and is returned with CSS (.fold-head.open); writing
       It stays in its own text node, the translation maps it to the full text. */
    const head = el('button', {
      class: 'fold-head' + (open ? ' open' : ''), type: 'button', 'data-anchor': title,
      onclick: () => {
        const root = (typeof document !== 'undefined' && document.getElementById)
          ? document.getElementById('sections') : null;
        const before = (root && head.getBoundingClientRect) ? head.getBoundingClientRect().top : null;
        open = !open;
        foldStates[k] = open;
        head.classList.toggle('open', open);
        body.classList.toggle('open', open);
        if (open && !body.childElementCount) buildKids().forEach((n) => n && body.appendChild(n));
        keepViewport(root, head, before);
      },
    }, [el('span', { class: 'fold-caret', icon: 'caret-right' }), el('span', { text: title })]);
    if (open) {
      body.classList.add('open');
      buildKids().forEach((n) => n && body.appendChild(n));
    }
    return el('div', { class: 'fold' }, [head, body]);
  }

  const tr = (s) => (window.SVI18n && window.SVI18n.t ? window.SVI18n.t(s) : s);

  // ==========================================================================
  // KATMAN SATIRI (#622)
  // ==========================================================================
  const layerKey = (l, i) => String((l && l.id) || ('i' + i));

  /* Which layers are open. It belongs to the panel in this machine, not the stage.
     a view preference: if written to the settings file, each turning on and off will be a
     there would be config dispatch and scene change. */
  let openLayers = null;
  function layerOpenState() {
    if (openLayers) return openLayers;
    openLayers = new Set();
    try {
      const saved = JSON.parse(localStorage.getItem('sv-layers-open') || '[]');
      if (Array.isArray(saved)) saved.forEach((k) => openLayers.add(String(k)));
    } catch { /* if there is no storage all starts off */ }
    return openLayers;
  }
  function saveLayerOpen(set) {
    try { localStorage.setItem('sv-layers-open', JSON.stringify([...set].slice(-64))); } catch { /* Ignore storage failure. */ }
  }

  const LAYER_ICONS = { background: 'background', visualizer: 'bars', text: 'text', media: 'film', sprites: 'sparkles', logo: 'tag', nowplaying: 'music' };

  /* Layer title: row arrows, type icon, name and summary, flags, toggle
     and lift it up. The list is in reverse order on the screen: "up" means NEXT in the sequence (see
     itemHeader). Clicking on the name and summary also opens — a little read
     You don't have to aim. */
  function renameLayer(button, layer, name, onChange) {
    if (layer.locked || !button || button.classList.contains('phase-rename')) return;
    const el=P().el;
    const input=el('input',{type:'text',value:name,'aria-label':'Layer name',translate:'no'});
    const error=el('span',{class:'phase-rename-error',role:'status'});
    const wrap=el('div',{class:'phase-rename'},[input,error]);
    const cancel=()=>{if(wrap.isConnected)wrap.replaceWith(button);button.focus();};
    const save=()=>{const value=input.value.trim();if(!value){error.textContent='Enter a layer name';input.focus();return;}if(value.length>1024){error.textContent='Имя слишком длинное (не более 1024 символов)';return;}layer.name=value;layer.phaseCustomName=true;onChange();};
    input.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();e.stopPropagation();save();}else if(e.key==='Escape'){e.preventDefault();e.stopPropagation();cancel();}});
    wrap.append(el('button',{class:'btn ghost tiny',type:'button',text:'Save',onclick:save}),el('button',{class:'btn ghost tiny',type:'button',text:'Cancel',onclick:cancel}));
    button.replaceWith(wrap);input.focus();input.select();
  }

  function layerHead(list, i, l, name, summary, flags, open, toggle, onChange) {
    const el = P().el;
    let clickTimer = 0;
    const icon = LAYER_ICONS[(l.kind === 'visualizer' && l.type === 'text') ? 'text' : (l.kind === 'visualizer' && l.type === 'nowplaying') ? 'nowplaying' : l.kind] || 'grid';
    return el('div', { class: 'layer-head' + (open ? ' open' : '') }, [
      window.PhaseSceneUX.grip(list, l, onChange),
      el('div', { class: 'layer-ord' }, [
        /* If the neighbor is locked or the layer is already at the top/bottom, the arrow is also
           off: used to seem active, nothing happened to pressure.
           The clue says why. */
        el('button', {
          class: 'btn ghost tiny', type: 'button', icon: 'chevron-up',
          title: l.locked ? 'Locked' : i + 1 >= list.length ? 'Already at the top' : (list[i + 1].locked ? 'The layer above is locked' : 'Move up'),
          disabled: !!l.locked || i + 1 >= list.length || !!(list[i + 1] && list[i + 1].locked),
          onclick: () => { if (moveItem(list, i, 1)) onChange(); },
        }),
        el('button', {
          class: 'btn ghost tiny', type: 'button', icon: 'chevron-down',
          title: l.locked ? 'Locked' : i === 0 ? 'Already at the bottom' : (list[i - 1].locked ? 'The layer below is locked' : 'Move down'),
          disabled: !!l.locked || i === 0 || !!(list[i - 1] && list[i - 1].locked),
          onclick: () => { if (moveItem(list, i, -1)) onChange(); },
        }),
      ]),
      window.PhaseLayerPreview.thumbnail(l.id),
      el('button', {class:'btn ghost tiny phase-rename-button',type:'button',icon:'pencil',title:'Rename layer','aria-label':'Rename layer',disabled:!!l.locked,onclick:event=>renameLayer(event.currentTarget.nextElementSibling,l,name,onChange)}),
      el('button', {
        class: 'layer-name', type: 'button', title: open ? tr('Hide settings') : tr('Show settings'),
        'aria-expanded': open ? 'true' : 'false',
        onclick: (event) => { clearTimeout(clickTimer); if (!event.detail) toggle(); else clickTimer = setTimeout(toggle, 230); },
        ondblclick: (event) => { clearTimeout(clickTimer); renameLayer(event.currentTarget, l, name, onChange); },
      }, [
        el('b', { translate: 'no', text: name, title: name }),
        summary ? el('small', { text: summary }) : null,
      ]),
      flags,
      el('button', {
        class: 'btn ghost tiny layer-caret', type: 'button', icon: open ? 'caret-down' : 'caret-right',
        title: open ? tr('Hide settings') : tr('Show settings'),
        disabled: !!l.locked,
        onclick: toggle,
      }),
      /* The lock "prevents accidental editing," he says; lifting and carrying
         editing. In the past, it was deleted without approval even when it was locked. */
      el('button', {
        class: 'btn ghost tiny layer-del', type: 'button', icon: 'x', title: l.locked ? 'Locked' : 'Remove',
        disabled: !!l.locked,
        onclick: () => { if (l.locked) return; list.splice(i, 1); onChange(); },
      }),
    ]);
  }

  /* Subsections of the layer tab strip: one open at a time. used to be five
     the folding head was stacked one under the other and disappeared at the bottom of the card.
     The open tab is preserved when the panel is redrawn (foldStates). */
  /* The ribbon stays in place on the screen when the tab or folding header is opened and closed.
     remains. The card grows in its own column; other columns do not move (#695). */
  function keepViewport(root, box, before) {
    if (before == null || !root || !box || !box.getBoundingClientRect) return;
    const d = box.getBoundingClientRect().top - before;
    if (d > 0.5 || d < -0.5) root.scrollTop += d;
  }

  function layerTabs(key, tabs) {
    const el = P().el;
    const pane = el('div', { class: 'layer-pane' });
    const bar = el('div', { class: 'layer-tabs', role: 'tablist' });
    const show = (k) => {
      const root = (typeof document !== 'undefined' && document.getElementById)
        ? document.getElementById('sections') : null;
      const before = (root && bar.getBoundingClientRect) ? bar.getBoundingClientRect().top : null;
      pane.innerHTML = '';
      const t = tabs.find((x) => x.key === k);
      if (t) t.build().forEach((n) => n && pane.appendChild(n));
      pane.classList.toggle('open', !!t);
      [...bar.children].forEach((b) => {
        const on = b.getAttribute('data-k') === k;
        b.classList.toggle('active', on);
        b.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      keepViewport(root, bar, before);
    };
    tabs.forEach((t) => bar.appendChild(el('button', {
      type: 'button', class: 'layer-tab', role: 'tab', 'data-k': t.key, 'data-anchor': t.label, text: t.label,
      onclick: () => {
        const now = foldStates[key + '_tab'] === t.key ? '' : t.key;
        foldStates[key + '_tab'] = now;
        show(now);
      },
    })));
    show(foldStates[key + '_tab'] || '');
    return [bar, pane];
  }

  // ==========================================================================
  // KATMANLAR
  // ==========================================================================
  const LAYER_KIND_LABELS = [
    ['background', 'Background'],
    ['visualizer', 'Visualizer'],
    ['media', 'Media'],
    ['sprites', 'Visual Objects'],
    ['logo', 'Logo'],
    ['nowplaying', 'Now Playing'],
  ];

  /* The text is not a kind; Subtype of the visualizer type. separate buttons
     only when applying a template without or changing the type later
     could be added. */
  const TEXT_ADD_PRESETS = [
    { label: 'Text', spec: { name: 'Text', source: 'static', content: 'PHASE' } },
    { label: 'Lyrics', spec: { name: 'Lyrics', source: 'lyrics' } },
    {
      label: 'Artist Name',
      spec: {
        name: 'Artist Name', source: 'now', field: 'artist',
        content: 'ARTIST NAME', placeholder: true, size: 0.032, weight: 500, y: 0.83,
      },
    },
  ];

  const BLEND_LABELS = [
    ['normal', 'Normal'], ['add', 'Add'], ['screen', 'Display'], ['multiply', 'Multiply'],
    ['overlay', 'Overlay'], ['darken', 'Darken'], ['lighten', 'Lighten'],
    ['color-dodge', 'Color Dodge'], ['color-burn', 'Color Burn'],
    ['hard-light', 'Hard Light'], ['soft-light', 'Soft Light'],
    ['difference', 'Difference'], ['exclusion', 'Exclusion'],
    ['hue', 'Hue'], ['saturation', 'Saturation'], ['color', 'Color'], ['luminosity', 'Brightness'],
  ];

  const BAND_LABELS = [['bass', 'Bass'], ['mid', 'Mid'], ['treble', 'Treble'], ['level', 'Overall']];

  const MASK_LABELS = [
    ['none', 'None'], ['rect', 'Rectangle'], ['ellipse', 'Ellipse'],
    ['linear', 'Linear Gradient'], ['radial', 'Radial Gradient'], ['layer', 'Other Layer'],
  ];

  /* Layer board. This is the way to move layers between scenes; session
     It stays in memory for the duration and is not written to the settings file. */
  let clipboard = null;

  // Mod listeleri tek kaynaktan (shared/mode-catalog.js, #638)
  const MC = () => window.SVModeCatalog || require('../shared/mode-catalog.js');

  // List of selectable modes by layer type
  function typeOptionsFor(kind) {
    if (kind === 'background') return MC().layerPairs('background');
    if (kind === 'visualizer') return MC().layerPairs('visualizer');
    if (kind === 'sprites') return [['back', 'Back Layer'], ['front', 'Front Layer']];
    if (kind === 'nowplaying') return [];
    return [];
  }

  function pickImage(cb) {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.style.display = 'none';
    input.addEventListener('change', () => {
      const file = input.files && input.files[0];
      if (!file) return;
      const reader = new FileReader();
      // A file that cannot be opened (e.g. text named .png) will not be written to the layer
      reader.onload = async () => {
        if (P().imageOk && !(await P().imageOk(reader.result))) return;
        cb(reader.result, file.name);
      };
      reader.readAsDataURL(file);
    });
    document.body.appendChild(input);
    input.click();
    setTimeout(() => input.remove(), 1000);
  }

  function pickVideoFile(cb) {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'video/*';
    input.style.display = 'none';
    input.addEventListener('change', () => {
      const file = input.files && input.files[0];
      if (!file) return;
      const url = URL.createObjectURL(file);
      cb(url, file.name);
    });
    document.body.appendChild(input);
    input.click();
    setTimeout(() => input.remove(), 1000);
  }

  const NP_FONT_LABELS = [
    ['', 'Same as Text Layer'],
    ['system-ui, -apple-system, Segoe UI, Roboto, sans-serif', 'System'],
    ['Georgia, "Times New Roman", serif', 'Serif'],
    ['ui-monospace, "Cascadia Code", Consolas, monospace', 'Monospace'],
    ['Impact, "Arial Black", sans-serif', 'Heavy Display'],
    ['"Trebuchet MS", "Segoe UI", sans-serif', 'Rounded'],
  ];
  const TEXT_FONT_LABELS = NP_FONT_LABELS.slice(1);
  const NP_ANIM_LABELS = [
    ['none', 'None'], ['fade', 'Fade'], ['slideUp', 'Slide Up'],
    ['slideLeft', 'Slide Left'], ['scale', 'Zoom'],
    ['typewriter', 'Typewriter'], ['wipe', 'Pitch'],
  ];
  const TEXT_ANIM_LABELS = NP_ANIM_LABELS.slice(0, 5);
  const ALIGN_LABELS = [['left', 'Left'], ['center', 'Center'], ['right', 'Right']];

  /* The Playing Track card is hidden when the layer stack is open. engine
     Overwrites the l.settings.nowplaying field with the root setting. horizontal and vertical
     the location is in the Conversion tab; There is no second position slider here.
     Elapsed time and bar only in Windows media session. macOS/Linux
     writes the time manually. */
  function nowplayingBag(l, cfg) {
    l.settings = l.settings || {};
    const np = (l.settings.nowplaying = l.settings.nowplaying || {});
    const root = cfg.nowplaying || {};
    const get = (k, fb) => (np[k] !== undefined ? np[k] : (root[k] !== undefined ? root[k] : fb));
    const set = (k, val) => { np[k] = val; };
    const win = isWindowsPlatform();
    if (!win && get('source', 'manual') === 'system') set('source', 'manual');
    const fromSystem = win && get('source', 'system') === 'system';
    const showOf = () => Object.assign({}, root.show || {}, np.show || {});
    const setShow = (key, v) => { np.show = Object.assign({}, showOf(), { [key]: v }); };
    const style = (window.SVNowPlaying && window.SVNowPlaying.styleOf)
      ? window.SVNowPlaying.styleOf(get('style', 'modern'))
      : { weight: 600, outline: 0, shadow: 0.55, uppercase: false, barHeight: 0.005, barSegments: 0, barBackOpacity: 0.22 };
    const manual = () => {
      np.manual = Object.assign({ title: '', artist: '', album: '', duration: 0 }, root.manual, np.manual);
      return np.manual;
    };
    return { np, get, set, win, fromSystem, showOf, setShow, style, manual };
  }

  function nowplayingLayerControls(l, cfg, rerender) {
    const el = P().el;
    const b = nowplayingBag(l, cfg);
    const out = [];
    if (b.win) {
      out.push(miniSelect('Source', [['system', 'Read from System'], ['manual', 'Manual Entry']],
        () => b.get('source', 'system'), (v) => b.set('source', v), rerender));
    }
    if (!b.fromSystem) {
      const textRow = (label, key, placeholder) => P().row(label, el('input', {
        class: 'p-in', type: 'text', value: b.manual()[key] || '',
        placeholder: placeholder || '',
        oninput: (e) => { b.manual()[key] = e.target.value; P().push(false); },
      }));
      out.push(textRow('Track Title', 'title'));
      out.push(textRow('Artist', 'artist'));
      out.push(textRow('Album', 'album'));
      out.push(P().row('Duration', el('input', {
        class: 'p-in', type: 'text', value: formatClock(b.manual().duration),
        placeholder: '3:24',
        oninput: (e) => { b.manual().duration = parseClock(e.target.value); P().push(false); },
      })));
    }
    out.push(miniSelect('When', [['always', 'Always Visible'], ['onChange', 'On Track Change']],
      () => b.get('mode', 'always'), (v) => b.set('mode', v), rerender));
    if (b.get('mode', 'always') === 'onChange') {
      out.push(el('button', {class:'btn small', type:'button', icon:'play', text:'Test Appearance', onclick:()=>window.api.nowPlayingPreview(l.id)}));
      const sp = (window.SVNowPlaying && window.SVNowPlaying.speedOf)
        ? window.SVNowPlaying.speedOf(b.get('speed', 'normal'))
        : { anim: 0.5, hold: 4 };
      out.push(miniSelect('Speed', [['fast', 'Fast'], ['normal', 'Normal'], ['slow', 'Slow']],
        () => b.get('speed', 'normal'), (v) => {
          b.set('speed', v);
          b.np.animDuration = null;
          b.np.holdSeconds = null;
        }, rerender));
      out.push(miniSlider('Hold Duration', () => (b.get('holdSeconds', null) == null ? sp.hold : b.get('holdSeconds')),
        (v) => b.set('holdSeconds', v), { min: 0.5, max: 20, step: 0.5, fmt: (v) => (+v).toFixed(1) + ' s', def: sp.hold }));
    }
    out.push(miniSelect('Alignment', ALIGN_LABELS, () => b.get('align', 'center'), (v) => b.set('align', v), null, 'center'));
    out.push(miniSlider('Vertical Position', () => (b.get('y', 0.86) == null ? 0.86 : b.get('y', 0.86)),
      (v) => b.set('y', v), { min: 0, max: 1, step: 0.005, percent: true, def: 0.86 }));
    out.push(miniSelect('Vertical Alignment', [['top', 'Top'], ['middle', 'Mid'], ['bottom', 'Bottom']],
      () => b.get('vAlign', 'middle'), (v) => b.set('vAlign', v), null, 'middle'));
    out.push(miniSlider('Size', () => (b.get('size', 0.042) == null ? 0.042 : b.get('size', 0.042)),
      (v) => b.set('size', v), { min: 0.015, max: 0.16, step: 0.002, fmt: (v) => (v * 100).toFixed(1) + '%', def: 0.042 }));
    return out;
  }

  function nowplayingTypeKids(l, cfg, rerender) {
    const el = P().el;
    const b = nowplayingBag(l, cfg);
    const showToggle = (key, label, def) => miniToggle(label,
      () => (b.showOf()[key] === undefined ? def : !!b.showOf()[key]),
      (v) => b.setShow(key, v), rerender);
    const out = [
      showToggle('title', 'Track Title', true),
      showToggle('artist', 'Artist', true),
      showToggle('album', 'Album', false),
    ];
    if (b.fromSystem) {
      out.push(showToggle('appName', 'Player App Name', false));
      out.push(showToggle('elapsed', 'Elapsed Time', true));
      out.push(showToggle('remaining', 'Remaining Time', false));
      out.push(showToggle('total', 'Total Duration', true));
      out.push(showToggle('bar', 'Progress Bar', true));
    }
    out.push(miniToggle('Track and Artist on One Line', () => !!b.get('oneLine', false), (v) => b.set('oneLine', v), rerender));
    if (b.get('oneLine', false)) {
      out.push(P().row('Separator', el('input', {
        class: 'p-in', type: 'text', value: b.get('separator', ' — '),
        oninput: (e) => { b.set('separator', e.target.value); P().push(false); },
      })));
    }
    if (b.fromSystem) {
      out.push(P().row('Time Separator', el('input', {
        class: 'p-in', type: 'text', value: b.get('timeSeparator', ' / '),
        oninput: (e) => { b.set('timeSeparator', e.target.value); P().push(false); },
      })));
    }
    out.push(miniSelect('Preset Style', [['modern', 'Modern'], ['og', 'OG (Classic)']],
      () => b.get('style', 'modern'), (v) => {
        b.set('style', v);
        b.np.weight = null; b.np.outline = null; b.np.shadow = null;
        b.np.uppercase = null; b.np.barHeight = null; b.np.barSegments = null;
        b.np.barRadius = null; b.np.barBackOpacity = null;
      }, rerender));
    out.push(miniSelect('Font', NP_FONT_LABELS, () => b.get('font', ''), (v) => b.set('font', v)));
    out.push(miniSlider('Thickness', () => (b.get('weight', null) == null ? b.style.weight : b.get('weight')),
      (v) => b.set('weight', Math.round(v / 100) * 100),
      { min: 100, max: 900, step: 100, fmt: (v) => String(Math.round(v / 100) * 100), def: b.style.weight }));
    out.push(miniToggle('Uppercase', () => (b.get('uppercase', null) == null ? !!b.style.uppercase : !!b.get('uppercase')),
      (v) => b.set('uppercase', v), null, { def: !!b.style.uppercase }));
    out.push(miniSlider('Line Gap', () => (b.get('lineGap', 0.32) == null ? 0.32 : b.get('lineGap', 0.32)),
      (v) => b.set('lineGap', v), { min: 0, max: 1.2, step: 0.02, def: 0.32 }));
    out.push(miniSlider('Text Opacity', () => (b.get('opacity', 1) == null ? 1 : b.get('opacity', 1)),
      (v) => b.set('opacity', v), { min: 0, max: 1, step: 0.01, percent: true, def: 1 }));
    out.push(miniSlider('Outline', () => (b.get('outline', null) == null ? b.style.outline : b.get('outline')),
      (v) => b.set('outline', v), { min: 0, max: 1, step: 0.02, def: b.style.outline }));
    out.push(miniSlider('Shadow', () => (b.get('shadow', null) == null ? b.style.shadow : b.get('shadow')),
      (v) => b.set('shadow', v), { min: 0, max: 1, step: 0.02, def: b.style.shadow }));
    out.push(miniSlider('Maximum Width', () => (b.get('maxWidth', 0.8) == null ? 0.8 : b.get('maxWidth', 0.8)),
      (v) => b.set('maxWidth', v), { min: 0.2, max: 1, step: 0.01, percent: true, def: 0.8 }));
    out.push(miniToggle('Scroll Long Titles', () => b.get('scrollLongTitles', true) !== false,
      (v) => b.set('scrollLongTitles', v), rerender, { def: true }));
    if (b.get('scrollLongTitles', true) !== false) {
      out.push(miniSlider('Scroll Speed', () => (b.get('scrollSpeed', 1) == null ? 1 : b.get('scrollSpeed', 1)),
        (v) => b.set('scrollSpeed', v), { min: 0.25, max: 4, step: 0.05, fmt: (v) => (+v).toFixed(2) + '×', def: 1 }));
    }
    if (b.fromSystem && b.showOf().bar !== false) {
      out.push(miniSlider('Width', () => (b.get('barWidth', 0.42) == null ? 0.42 : b.get('barWidth', 0.42)),
        (v) => b.set('barWidth', v), { min: 0.05, max: 1, step: 0.01, percent: true, def: 0.42 }));
      out.push(miniSlider('Bar Thickness', () => (b.get('barHeight', null) == null ? b.style.barHeight : b.get('barHeight')),
        (v) => b.set('barHeight', v), { min: 0.001, max: 0.04, step: 0.001, fmt: (v) => (v * 100).toFixed(1) + '%', def: b.style.barHeight }));
      out.push(miniSlider('Segment Count', () => (b.get('barSegments', null) == null ? b.style.barSegments : b.get('barSegments')),
        (v) => b.set('barSegments', Math.round(v)),
        { min: 0, max: 80, step: 1, fmt: (v) => (v < 1 ? 'continuous' : Math.round(v) + ' segments'), def: b.style.barSegments }));
      out.push(miniSlider('Gap from Text', () => (b.get('barGap', 0.5) == null ? 0.5 : b.get('barGap', 0.5)),
        (v) => b.set('barGap', v), { min: 0, max: 2, step: 0.05, def: 0.5 }));
      out.push(miniSlider('Background Darkness', () => (b.get('barBackOpacity', null) == null ? b.style.barBackOpacity : b.get('barBackOpacity')),
        (v) => b.set('barBackOpacity', v), { min: 0, max: 1, step: 0.02, percent: true, def: b.style.barBackOpacity }));
    }
    return out;
  }

  function nowplayingMotionKids(l, cfg) {
    const b = nowplayingBag(l, cfg);
    const spAnim = (window.SVNowPlaying && window.SVNowPlaying.speedOf)
      ? window.SVNowPlaying.speedOf(b.get('speed', 'normal'))
      : { anim: 0.5 };
    return [
      miniSelect('Entrance', NP_ANIM_LABELS, () => b.get('animation', 'slideUp'), (v) => b.set('animation', v)),
      miniSlider('Entrance Duration', () => (b.get('animDuration', null) == null ? spAnim.anim : b.get('animDuration')),
        (v) => b.set('animDuration', v), { min: 0.05, max: 3, step: 0.05, fmt: (v) => (+v).toFixed(2) + ' s', def: spAnim.anim }),
    ];
  }

  function nowplayingAudioKids(l, cfg) {
    const b = nowplayingBag(l, cfg);
    return [
      miniSlider('Bass Pulse', () => (b.get('audioScale', 0.04) == null ? 0.04 : b.get('audioScale', 0.04)),
        (v) => b.set('audioScale', v), { min: 0, max: 0.4, step: 0.01, def: 0.04 }),
    ];
  }

  /* The text card is also hidden when the stack is open. In the Location Conversion tab,
     heart rate is in the Response to Sound tab, input is in the Motion tab. */
  function textTypeKids(txt) {
    const weightDef = txt.source === 'now' ? 800 : 700;
    return [
      miniSelect('Font', TEXT_FONT_LABELS, () => txt.font || TEXT_FONT_LABELS[0][0], (v) => { txt.font = v; }, null, TEXT_FONT_LABELS[0][0]),
      miniSlider('Thickness', () => (txt.weight == null ? weightDef : txt.weight), (v) => { txt.weight = Math.round(v / 100) * 100; },
        { min: 100, max: 900, step: 100, fmt: (v) => String(Math.round(v / 100) * 100), def: weightDef }),
      miniSlider('Text Opacity', () => (txt.opacity == null ? 1 : txt.opacity), (v) => { txt.opacity = v; },
        { min: 0, max: 1, step: 0.01, percent: true, def: 1 }),
      miniSlider('Outline', () => (txt.outline == null ? 0 : txt.outline), (v) => { txt.outline = v; },
        { min: 0, max: 1, step: 0.02, def: 0 }),
      miniSlider('Shadow', () => (txt.shadow == null ? 0 : txt.shadow), (v) => { txt.shadow = v; },
        { min: 0, max: 1, step: 0.02, def: 0 }),
    ];
  }

  function textMotionKids(txt) {
    return [
      miniSelect('Entrance', TEXT_ANIM_LABELS, () => txt.animation || 'fade', (v) => { txt.animation = v; }, null, 'fade'),
      miniSlider('Entrance Duration', () => (txt.animDuration == null ? 0.45 : txt.animDuration),
        (v) => { txt.animDuration = v; }, { min: 0.05, max: 2, step: 0.05, fmt: (v) => (+v).toFixed(2) + ' s', def: 0.45 }),
    ];
  }

  function textAudioKids(txt, rerender) {
    const pulseDef = txt.source === 'now' ? 0 : 0.12;
    const out = [
      miniSlider('Bass Pulse', () => (txt.audioScale == null ? pulseDef : txt.audioScale),
        (v) => { txt.audioScale = v; }, { min: 0, max: 0.6, step: 0.01, def: pulseDef }),
      miniSlider('Jitter', () => txt.audioJitter || 0, (v) => { txt.audioJitter = v; },
        { min: 0, max: 1, step: 0.02, def: 0 }),
      miniToggle('Per-Character Response', () => !!txt.perCharacter, (v) => { txt.perCharacter = v; }, rerender, { def: false }),
    ];
    if (txt.perCharacter) {
      out.push(miniSlider('Character Lift', () => (txt.audioLift == null ? 0.25 : txt.audioLift),
        (v) => { txt.audioLift = v; }, { min: 0, max: 1, step: 0.02, def: 0.25 }));
    }
    return out;
  }

  /* Camera names may be blank until permission is given. List on layer card
     is kept; The classic media card is not visible when the stack is open. */
  let mediaCameras = null;
  function refreshMediaCameras() {
    const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : null;
    if (!md || !md.enumerateDevices) {
      mediaCameras = [];
      return Promise.resolve();
    }
    return md.enumerateDevices().then((all) => {
      mediaCameras = (all || []).filter((d) => d && d.kind === 'videoinput').map((d) => ({
        id: d.deviceId,
        label: d.label || '',
      }));
    }).catch(() => { mediaCameras = []; });
  }

  /* Settings for a layer's own source.

     Each layer has its own version of the added mode (Bars, Wave, Circle, Gradient, etc.).
     It keeps its settings uniquely and independently within l.settings. */
  function layerOwnSettings(l, rerender) {
    const el = P().el;
    const cfg = P().cfg();
    const def = (window.SV && window.SV.defaultConfig) ? window.SV.defaultConfig() : {};
    const out = [];

    if (l.kind === 'media') {
      l.settings = l.settings || {};
      const defMedia = def.media || { source: 'webcam', fit: 'cover', loop: true, mirror: false };
      const m = (l.settings.media = l.settings.media || (l.id === 'ly_media' && cfg.media ? Object.assign({}, cfg.media, { enabled: true }) : Object.assign({}, defMedia, { enabled: true })));
      out.push(miniSelect('Media Source', [['webcam', 'Webcam'], ['file', 'Video File']],
        () => m.source || 'webcam', (v) => { m.source = v; }, rerender));

      if ((m.source || 'webcam') !== 'file') {
        const opts = [['', 'Default camera']];
        (mediaCameras || []).forEach((c, i) => {
          if (c && c.id) opts.push([c.id, c.label || ('Camera ' + (i + 1))]);
        });
        if (m.deviceId && !opts.some((o) => o[0] === m.deviceId)) opts.push([m.deviceId, 'Saved camera']);
        out.push(miniSelect('Camera', opts, () => m.deviceId || '', (v) => {
          m.deviceId = v;
          const cam = (mediaCameras || []).find((c) => c && c.id === v);
          m.deviceLabel = v ? ((cam && cam.label) || '') : '';
          m.enabled = true;
        }, rerender, ''));
        if (m.deviceId && !m.deviceLabel) {
          const known = (mediaCameras || []).find((c) => c && c.id === m.deviceId && c.label);
          if (known) {
            m.deviceLabel = known.label;
            P().push(true);
          }
        }
        const fault = window.SVMediaWarning ? window.SVMediaWarning(m.deviceId || '') : '';
        if (fault) out.push(el('div', { class: 'studio-note media-fault', text: fault }));
        out.push(el('div', { class: 'row' }, [
          el('button', {
            class: 'btn ghost small', type: 'button', icon: 'refresh', text: 'Refresh Cameras',
            onclick: async () => { await refreshMediaCameras(); rerender(); },
          }),
        ]));
        out.push(el('div', {
          class: 'studio-note dim-hint',
          text: 'This is this layer\'s camera. A second media layer opens another camera at the same time. The OBS web layer does not open a browser camera; the picture comes from this application. Names fill in after permission is granted.',
        }));
        if (mediaCameras == null) {
          mediaCameras = [];
          refreshMediaCameras().then(() => rerender());
        }
      }
      if ((m.source || 'webcam') === 'file') {
        // The name of the selected file and a small preview of it
        const info = el('div', { class: 'row' }, [
          el('label', { class: 'lbl', text: 'File' }),
          el('span', { class: 'dim-hint', translate: 'no', text: m.file ? (m.fileName || tr('selected')) : tr('not selected') }),
        ]);
        out.push(el('div', { class: 'ctrl' }, [info]));
        if (m.file) {
          const prev = el('video', { class: 'layer-preview', muted: true, loop: true, autoplay: true, playsinline: true });
          prev.muted = true;
          prev.src = m.file;
          prev.play().catch(() => { /* If the preview cannot be played, the line will stop anyway */ });
          out.push(prev);
        }
        out.push(el('div', { class: 'row' }, [
          el('button', {
            class: 'btn small', type: 'button', icon: 'film', text: m.file ? 'Change Video' : 'Choose Video',
            onclick: async () => {
              if (window.api && window.api.pickVideo) {
                const r = await window.api.pickVideo();
                if (!r) return;
                m.file = r.url;
                m.fileName = r.name;
                m.libraryId = '';
                m.enabled = true;
                P().push(true);
                rerender();
              } else {
                pickVideoFile((url, name) => {
                  m.file = url;
                  m.fileName = name;
                  m.libraryId = '';
                  m.enabled = true;
                  P().push(true);
                  rerender();
                });
              }
            },
          }),
          m.file ? el('button', {
            class: 'btn ghost small danger', type: 'button', text: 'Remove',
            onclick: () => {
              m.file = '';
              m.fileName = '';
              m.libraryId = '';
              P().push(true);
              rerender();
            },
          }) : null,
        ].filter(Boolean)));
        if (window.SVMediaLibUi) {
          out.push(window.SVMediaLibUi.mount({
            selectedId: m.libraryId || '',
            onPick: (it) => {
              if (!it || !it.url) return;
              m.source = 'file';
              m.file = it.url;
              m.fileName = it.name || '';
              m.libraryId = it.id || '';
              m.enabled = true;
              P().push(true);
              rerender();
            },
            onRemove: (it) => {
              if (!window.SVMediaLibUi.forget(P().cfg(), it)) return;
              P().push(true);
              rerender();
            },
          }));
        }
        out.push(miniToggle('Loop Playback', () => m.loop !== false, (v) => { m.loop = v; }));
      }
      out.push(miniSelect('Fit', [['cover', 'Cover'], ['contain', 'Contain'], ['stretch', 'Stretch']],
        () => m.fit || 'cover', (v) => { m.fit = v; }));
      out.push(miniToggle('Mirror', () => !!m.mirror, (v) => { m.mirror = v; }));
      if (!m.enabled) {
        out.push(el('div', { class: 'studio-note dim-hint', text: 'Media is off. Choosing a source turns it on.' }));
      }
      return out;
    }

    if (l.kind === 'logo') {
      l.settings = l.settings || {};
      const defLogo = def.logo || { scale: 0.22, pulse: 0.3, opacity: 1, glow: 0, x: 0.5, y: 0.5 };
      const baseLogo = (cfg.logo && (cfg.logo.src || cfg.logo.x !== undefined || cfg.logo.y !== undefined)) ? cfg.logo : defLogo;
      const lg = (l.settings.logo = l.settings.logo || Object.assign({ enabled: true, src: (cfg.logo && cfg.logo.src) || '' }, baseLogo, { enabled: true }));
      if (cfg.logo && cfg.logo.src && !lg.src) lg.src = cfg.logo.src;
      if (lg.x === undefined) lg.x = (cfg.logo && cfg.logo.x !== undefined) ? cfg.logo.x : 0.5;
      if (lg.y === undefined) lg.y = (cfg.logo && cfg.logo.y !== undefined) ? cfg.logo.y : 0.5;
      if (lg.scale === undefined) lg.scale = (cfg.logo && cfg.logo.scale !== undefined) ? cfg.logo.scale : 0.22;
      const getL = (k, fallback) => lg[k] !== undefined ? lg[k] : (defLogo[k] !== undefined ? defLogo[k] : fallback);
      const setL = (k, val) => {
        lg[k] = val;
      };

      const logoWin = isWindowsPlatform();
      if (!logoWin) lg.source = 'manual';
      if (logoWin) {
        out.push(miniSelect('Image Source', [
          ['auto', 'Auto (Show track artwork if available, otherwise custom)'],
          ['manual', 'Custom Image (Selected file only)'],
          ['track', 'Track Artwork Only'],
        ], () => lg.source || 'auto', (v) => {
          lg.source = v;
          P().push(true);
          rerender();
        }, undefined, 'auto'));
      }

      const mode = logoWin ? (lg.source || 'auto') : 'manual';
      if (mode === 'track') {
        const live = (window.SVNowLive && window.SVNowLive.state && window.SVNowLive.state.has) ? window.SVNowLive.state : null;
        out.push(el('div', {
          class: 'studio-note dim-hint',
          text: 'Only the album cover/artwork of the playing track is shown. Automatically activates when a song plays while the lyrics / now-playing system is active.',
        }));
        if (live && live.artwork) {
          out.push(el('img', { class: 'layer-preview', src: live.artwork, alt: 'Playing Track Artwork' }));
        }
      } else {
        const info = el('div', { class: 'row' }, [
          el('label', { class: 'lbl', text: 'Custom Logo Image' }),
          el('span', { class: 'dim-hint', text: lg.src ? 'selected' : 'not selected' }),
        ]);
        out.push(el('div', { class: 'ctrl' }, [info]));
        const previewSrc = lg.src || (lg.libraryId && window.SVGif && window.SVGif.libraryUrl(lg.libraryId));
        if (previewSrc) out.push(el('img', { class: 'layer-preview', src: previewSrc, alt: '' }));
        out.push(el('div', { class: 'row' }, [
          el('button', {
            class: 'btn small', type: 'button', icon: 'image', text: lg.src ? 'Change Logo' : 'Choose Logo',
            onclick: () => {
              pickImage((dataUrl, fileName) => {
                lg.src = dataUrl;
                lg.libraryId = '';
                lg.kind = (fileName && /\.gif$/i.test(fileName)) || /^data:image\/gif/i.test(dataUrl) ? 'gif' : 'image';
                lg.enabled = true;
                P().push(true);
                rerender();
              });
            },
          }),
          lg.src || lg.libraryId ? el('button', {
            class: 'btn ghost small danger', type: 'button', text: 'Remove',
            onclick: () => {
              lg.src = '';
              lg.libraryId = '';
              lg.kind = '';
              P().push(true);
              rerender();
            },
          }) : null,
        ].filter(Boolean)));
        if (mode === 'auto') {
          out.push(el('div', {
            class: 'studio-note dim-hint',
            text: 'Auto mode: Displayed if playing track has cover art; if nothing is playing or no cover art, this custom image is shown.',
          }));
        }
      }
      out.push(miniSlider('Horizontal Position (X)', () => getL('x', 0.5), (v) => setL('x', v), { min: 0, max: 1, step: 0.01, percent: true, def: 0.5}));
      out.push(miniSlider('Vertical Position (Y)', () => getL('y', 0.5), (v) => setL('y', v), { min: 0, max: 1, step: 0.01, percent: true, def: 0.5}));
      out.push(el('div', { class: 'row', style: 'margin-bottom: 6px;' }, [
        el('button', {
          class: 'btn ghost tiny', type: 'button', icon: 'target', text: 'Auto Center (50%)',
          onclick: () => {
            lg.x = 0.5;
            lg.y = 0.5;
            P().push(true);
            rerender();
          },
        }),
      ]));
      out.push(miniSlider('Size', () => getL('scale', 0.22), (v) => setL('scale', v), { min: 0.05, max: 0.9, step: 0.01, percent: true, def: 0.22}));
      out.push(miniSlider('Pulse', () => getL('pulse', 0.3), (v) => setL('pulse', v), { min: 0, max: 1, step: 0.01, percent: true, def: 0.3}));
      out.push(miniSlider('Glow', () => getL('glow', 0), (v) => setL('glow', v), { min: 0, max: 1, step: 0.02, percent: true, def: 0}));
      out.push(miniSlider('Corner / Oval', () => getL('cornerRadius', 0), (v) => setL('cornerRadius', v), { min: 0, max: 0.5, step: 0.01, percent: true, def: 0}));
      out.push(miniSlider('Opacity', () => getL('opacity', 1), (v) => setL('opacity', v), { min: 0, max: 1, step: 0.02, percent: true, def: 1}));
      const gifOn = (lg.kind === 'gif') || (window.SVGif && window.SVGif.isAnimatedLogo && window.SVGif.isAnimatedLogo(lg, lg.src));
      if (gifOn) {
        out.push(miniSlider('Playback Speed', () => getL('speed', 1), (v) => setL('speed', v), { min: 0.1, max: 3, step: 0.01, def: 1}));
        out.push(miniSelect('Loop', [['loop', 'Repeat'], ['pingpong', 'Ping-pong'], ['once', 'Once']],
          () => lg.loop || 'loop', (v) => { lg.loop = v; }, undefined, 'loop'));
        out.push(miniToggle('Play Reverse', () => !!lg.reverse, (v) => { lg.reverse = v; }));
        out.push(miniToggle('Edge Smoothing', () => lg.smooth !== false, (v) => { lg.smooth = v; }));
        out.push(miniSlider('Brightness', () => getL('brightness', 1), (v) => setL('brightness', v), { min: 0.2, max: 2, step: 0.01, def: 1}));
        out.push(miniSlider('Hue Shift', () => getL('hue', 0), (v) => setL('hue', v), { min: 0, max: 1, step: 0.01, percent: true, def: 0}));
        out.push(miniSlider('Saturation', () => getL('saturate', 1), (v) => setL('saturate', v), { min: 0, max: 2, step: 0.01, def: 1}));
        out.push(miniSelect('Blend', [['normal', 'Normal'], ['screen', 'Display'], ['add', 'Add']],
          () => lg.blend || 'normal', (v) => { lg.blend = v; }, undefined, 'normal'));
        out.push(miniSelect('Audio Band', [['bass', 'Bass'], ['mid', 'Mid'], ['treble', 'Treble'], ['level', 'Level']],
          () => lg.audioBand || 'bass', (v) => { lg.audioBand = v; }, undefined, 'bass'));
        out.push(miniSlider('Audio → Speed', () => getL('audioSpeed', 0), (v) => setL('audioSpeed', v), { min: 0, max: 1, step: 0.01, percent: true, def: 0}));
        out.push(miniSlider('Audio → Brightness', () => getL('audioBrightness', 0), (v) => setL('audioBrightness', v), { min: 0, max: 1, step: 0.01, percent: true, def: 0}));
        out.push(miniSlider('Audio → Opacity', () => getL('audioOpacity', 0), (v) => setL('audioOpacity', v), { min: 0, max: 1, step: 0.01, percent: true, def: 0}));
        out.push(miniSlider('Beat Flash', () => getL('beatFlash', 0), (v) => setL('beatFlash', v), { min: 0, max: 1, step: 0.01, percent: true, def: 0}));
        out.push(miniSlider('Audio → Hue', () => getL('audioHue', 0), (v) => setL('audioHue', v), { min: 0, max: 1, step: 0.01, percent: true, def: 0}));
      }
      if ((lg.source || 'auto') !== 'track' && window.SVLogoLibUi) {
        out.push(window.SVLogoLibUi.mount({
          selectedId: lg.libraryId || '',
          onPick: (it) => {
            const wasGif = (lg.kind === 'gif');
            lg.libraryId = it.id;
            lg.src = '';
            lg.kind = it.kind || '';
            lg.enabled = true;
            if (window.SVLogoRuntime && window.SVLogoRuntime.warm) window.SVLogoRuntime.warm(it.id);
            P().push(true);
            rerender();
          },
          onRemove: (it) => {
            if (lg.libraryId !== it.id) return;
            lg.libraryId = '';
            if (!lg.src) lg.kind = '';
            P().push(true);
            rerender();
          },
        }));
      }
      return out;
    }

    if (l.kind === 'sprites') {
      l.settings = l.settings || {};
      const imgs = (l.settings.images = l.settings.images || {
        enabled: true,
        items: (l.id && l.id.startsWith('ly_spr') && cfg.images && Array.isArray(cfg.images.items) && cfg.images.items.length)
          ? JSON.parse(JSON.stringify(cfg.images.items))
          : [],
      });
      if (!Array.isArray(imgs.items)) imgs.items = [];
      const items = imgs.items;

      const imgList = el('div', { class: 'ctrl' });
      if (!items.length) {
        imgList.appendChild(el('div', { class: 'studio-note dim-hint', text: 'No image objects added yet. Select an image using the button below.' }));
      }
      items.forEach((it, idx) => {
        const thumb = it.src ? el('img', { class: 'layer-preview', src: it.src, style: 'max-height: 48px; width: auto;' }) : null;
        const nameInput = el('input', {
          class: 'p-in', type: 'text', value: it.name || ('Image ' + (idx + 1)),
          onchange: (e) => { it.name = e.target.value.trim() || 'Image'; P().push(true); },
        });
        const repBtn = el('button', {
          class: 'btn ghost tiny', type: 'button', icon: 'image', text: 'Replace',
          onclick: () => {
            pickImage((dataUrl) => {
              it.src = dataUrl;
              P().push(true);
              rerender();
            });
          },
        });
        const delBtn = el('button', {
          class: 'btn ghost tiny danger', type: 'button', icon: 'trash', text: 'Delete',
          onclick: () => {
            imgs.items.splice(idx, 1);
            P().push(true);
            rerender();
          },
        });
        imgList.appendChild(el('div', { class: 'img-head', style: 'margin-bottom: 6px;' }, [
          thumb,
          el('div', { class: 'img-headmain' }, [nameInput, el('div', { class: 'up-actions' }, [repBtn, delBtn])]),
        ]));
        imgList.appendChild(miniSlider('Corner / Oval (' + (it.name || ('#' + (idx + 1))) + ')', () => (it.cornerRadius == null ? 0 : it.cornerRadius), (v) => { it.cornerRadius = v; }, { min: 0, max: 0.5, step: 0.01, percent: true, def: 0}));
      });
      out.push(imgList);

      out.push(el('button', {
        class: 'btn small', type: 'button', icon: 'plus', text: 'Add Image',
        onclick: () => {
          pickImage((dataUrl, fileName) => {
            imgs.items.push(window.SV.imageItem({ src: dataUrl, name: fileName || ('Image ' + (imgs.items.length + 1)) }));
            imgs.enabled = true;
            P().push(true);
            rerender();
          });
        },
      }));
      return out;
    }

    if (l.kind === 'visualizer' && l.type === 'text') {
      l.settings = l.settings || {};
      const defText = def.text || {
        source: 'static', content: '', size: 0.08, align: 'center', nowSource: 'system',
      };
      const txt = (l.settings.text = l.settings.text || (l.id === 'ly_text' && cfg.text
        ? Object.assign({}, defText, JSON.parse(JSON.stringify(cfg.text)), { enabled: true })
        : Object.assign({}, defText, { enabled: true })));
      txt.enabled = true;
      const src = txt.source || 'static';

      out.push(miniSelect('Text Source', [['static', 'Static Text'], ['now', 'Now Playing'], ['lyrics', 'Lyrics (LRC / SRT)']],
        () => src, (v) => { txt.source = v; }, rerender));

      if (src === 'static') {
        const area = el('textarea', {
          class: 'p-in txt-area', rows: 2, value: txt.content || '',
          oninput: (e) => {
            txt.content = e.target.value;
            P().push(false);
          },
        });
        out.push(el('div', { class: 'ctrl' }, [el('label', { class: 'lbl', text: 'Text Content' }), area]));
        out.push(miniToggle('Marquee', () => !!txt.marquee, (v) => { txt.marquee = v; }, rerender, { def: false }));
        if (txt.marquee) {
          out.push(miniSlider('Scroll Speed', () => txt.marqueeSpeed || 0.12, (v) => { txt.marqueeSpeed = v; }, { min: 0.02, max: 0.6, step: 0.01, def: 0.12 }));
        }
      } else if (src === 'now') {
        const isWin = isWindowsPlatform();
        if (!isWin && (txt.nowSource || 'system') === 'system') txt.nowSource = 'manual';
        const isAuto = isWin && (txt.nowSource || 'system') === 'system';

        out.push(miniSelect('Displayed Field', [
          ['title', 'Track Title'],
          ['artist', 'Artist Name'],
          ['both', 'Track and Artist'],
        ], () => txt.field || 'both', (v) => { txt.field = v; }, rerender));

        if (isWin && isAuto && window.api && window.api.nowPlayingSubscribe) {
          window.api.nowPlayingSubscribe(true);
        }
        if (isWin) out.push(miniToggle('Auto Fill from System', () => isAuto, (v) => {
          txt.nowSource = v ? 'system' : 'manual';
          if (v && window.api && window.api.nowPlayingSubscribe) {
            window.api.nowPlayingSubscribe(true);
          }
        }, rerender));

          if (isWin) out.push(miniToggle('Show Track Artwork', () => txt.showArtwork !== false, (v) => {
            txt.showArtwork = v;
            P().push(true);
          }, rerender));

          if (isAuto) {
            const live = (window.SVNowLive && window.SVNowLive.state && window.SVNowLive.state.has)
              ? window.SVNowLive.state : null;
            const statusText = live
              ? ([live.title, live.artist].filter(Boolean).join(' — ') || '(untitled)')
              : 'No track currently playing on system (using fallback)';
            const statusClass = live ? 'txt-info np-status ok' : 'txt-info np-status';
            out.push(P().row('Live Media', el('span', { class: statusClass, icon: live ? (live.playing ? 'play' : 'pause') : '', text: statusText })));

            out.push(el('div', { class: 'row' }, [
              el('button', {
                class: 'btn small ghost',
                type: 'button',
                icon: 'import', text: 'Fill Fields with Playing Track',
                title: 'Transfers the title and artist of the playing track to the fallback boxes below.',
                onclick: () => {
                  const cur = (window.SVNowLive && window.SVNowLive.state && window.SVNowLive.state.has)
                    ? window.SVNowLive.state : null;
                  if (!cur || (!cur.title && !cur.artist)) {
                    P().toast('No active playing track found on the system.');
                    return;
                  }
                  txt.nowPlaying = txt.nowPlaying || {};
                  if (cur.title) txt.nowPlaying.title = cur.title;
                  if (cur.artist) txt.nowPlaying.artist = cur.artist;
                  if (cur.artwork) txt.nowPlaying.artwork = cur.artwork;
                  P().push(true);
                  rerender();
                  P().toast('Playing track details transferred to fallback fields.');
                },
              }),
            ]));

            out.push(el('div', {
              class: 'studio-note dim-hint',
              text: 'The playing track is automatically read from the system media session (Spotify, YouTube, etc.). When nothing is playing, the fallback details below are shown.',
            }));
          } else {
            const cur = (window.SVNowLive && window.SVNowLive.state && window.SVNowLive.state.has)
              ? window.SVNowLive.state : null;
            if (cur && (cur.title || cur.artist)) {
              out.push(el('div', { class: 'row' }, [
                el('button', {
                  class: 'btn small ghost',
                  type: 'button',
                  icon: 'import', text: 'Fill Playing Track (' + ([cur.title, cur.artist].filter(Boolean).join(' — ')) + ')',
                  onclick: () => {
                    txt.nowPlaying = txt.nowPlaying || {};
                    if (cur.title) txt.nowPlaying.title = cur.title;
                    if (cur.artist) txt.nowPlaying.artist = cur.artist;
                    if (cur.artwork) txt.nowPlaying.artwork = cur.artwork;
                    P().push(true);
                    rerender();
                    P().toast('Track information filled into fields.');
                  },
                }),
              ]));
            }
          }

        const titleLabel = isAuto ? 'Fallback Track Title' : 'Track Title';
        const artistLabel = isAuto ? 'Fallback Artist' : 'Artist';
        const titleVal = txt.field === 'title' ? (txt.content || '') : ((txt.nowPlaying && txt.nowPlaying.title) || (txt.content || ''));
        const artistVal = txt.field === 'artist' ? (txt.content || '') : ((txt.nowPlaying && txt.nowPlaying.artist) || '');

        if (txt.field === 'title') {
          out.push(P().row(titleLabel, el('input', {
            class: 'p-in', type: 'text', value: titleVal,
            placeholder: isAuto ? 'Title to display when no song is playing on the system' : 'e.g. Song Name',
            oninput: (e) => {
              txt.content = e.target.value;
              txt.nowPlaying = txt.nowPlaying || {};
              txt.nowPlaying.title = e.target.value;
              P().push(false);
            },
          })));
        } else if (txt.field === 'artist') {
          out.push(P().row(artistLabel, el('input', {
            class: 'p-in', type: 'text', value: artistVal,
            placeholder: isAuto ? 'Artist to display when no song is playing on the system' : 'e.g. Artist Name',
            oninput: (e) => {
              txt.content = e.target.value;
              txt.nowPlaying = txt.nowPlaying || {};
              txt.nowPlaying.artist = e.target.value;
              P().push(false);
            },
          })));
        } else {
          out.push(P().row(titleLabel, el('input', {
            class: 'p-in', type: 'text', value: titleVal,
            placeholder: isAuto ? 'Title to display when no song is playing on the system' : 'e.g. Song Name',
            oninput: (e) => {
              txt.nowPlaying = txt.nowPlaying || {};
              txt.nowPlaying.title = e.target.value;
              P().push(false);
            },
          })));
          out.push(P().row(artistLabel, el('input', {
            class: 'p-in', type: 'text', value: artistVal,
            placeholder: isAuto ? 'Artist to display when no song is playing on the system' : 'e.g. Artist Name',
            oninput: (e) => {
              txt.nowPlaying = txt.nowPlaying || {};
              txt.nowPlaying.artist = e.target.value;
              P().push(false);
            },
          })));
        }
      } else {
        const doc = txt.lyricsSource && window.SVLyrics ? window.SVLyrics.parse(txt.lyricsSource) : null;
        const info = doc
          ? doc.lines.length + ' lines · ' + doc.format.toUpperCase()
          : 'no file loaded';
        out.push(P().row('File', el('span', { class: 'txt-info', text: (txt.lyricsName || '') + ' ' + info })));
        out.push(el('div', { class: 'row' }, [
          el('button', {
            class: 'btn small', type: 'button', icon: 'folder-open', text: 'Load Lyrics File',
            onclick: async () => {
              if (!window.api || !window.api.importShaderText) { P().toast('Import is not available.'); return; }
              const r = await window.api.importShaderText();
              if (!r || !r.ok) return;
              txt.lyricsSource = r.text;
              txt.lyricsName = r.name || '';
              P().push(true);
              const d = window.SVLyrics ? window.SVLyrics.parse(r.text) : null;
              rerender();
              P().toast(d ? (d.lines.length + ' lines read') : 'Loaded.');
            },
          }),
          el('button', {
            class: 'btn ghost small', type: 'button', text: 'Clear',
            onclick: () => {
              txt.lyricsSource = '';
              txt.lyricsName = '';
              P().push(true);
              rerender();
            },
          }),
        ]));
        if (txt.lyricsFollow !== true && window.SVLyricsClock && window.SVLyricsClock.controls) {
          out.push(window.SVLyricsClock.controls({ el }));
        }
        if (isWindowsPlatform() && window.SVLyricsLibUi && window.SVLyricsLibUi.block) {
          const extra = window.SVLyricsLibUi.block({ txt, rerender });
          for (let i = 0; i < extra.length; i++) out.push(extra[i]);
        }
        out.push(miniSlider('Sync Offset', () => txt.offset || 0, (v) => { txt.offset = v; }, {
          min: -10, max: 10, step: 0.05, fmt: (v) => (v > 0 ? '+' : '') + (+v).toFixed(2) + ' s', def: 0,
        }));
        out.push(miniToggle('Karaoke Highlight', () => txt.karaoke !== false, (v) => { txt.karaoke = v; }, rerender, { def: true }));
      }

      /* The mode stops at this article itself. Writing in the scene visualizer
         This caused other text layers to switch to the same mode. */
      const getTxtMode = () => txt.colorMode
        || (txt.useCustomColor ? 'custom' : null)
        || (cfg.visualizer && cfg.visualizer.colorMode)
        || 'theme';
      const setTxtMode = (m) => {
        txt.colorMode = m;
        txt.useCustomColor = (m === 'custom');
      };
      const textMode = miniSegment('Color Mode', [
        ['custom', 'Fixed Color'],
        ['theme', 'Color Theme'],
        ['rainbow', 'Rainbow'],
      ], getTxtMode, setTxtMode, rerender);
      const textColorSlot=el('div',{class:'phase-color-slot'});
      out.push(el('div',{class:'phase-inline-color'},[textMode,textColorSlot]));
      if (getTxtMode() === 'custom') {
        textColorSlot.append(miniColor('Text Color', () => txt.color || '#ffffff', (v) => { txt.color = v; }, '#ffffff'));
        /* The emphasis only paints the word spoken in the lyrics. Fixed text and
           The playing track does not draw this color; Showing it there was leaving an unused setting. */
        if (src === 'lyrics' && txt.karaoke !== false) {
          out.push(miniColor('Highlight Color', () => txt.colorHighlight || '#ffd23f', (v) => { txt.colorHighlight = v; }, '#ffd23f'));
          out.push(el('div', { class: 'studio-note dim-hint',
            text: 'Colors the part being sung. Static text and now playing do not use this color.' }));
        }
      }
      const sizeDef = src === 'lyrics' ? 0.07 : src === 'now' ? 0.06 : 0.09;
      const alignDef = src === 'now' ? 'left' : 'center';
      out.push(miniSlider('Font Size', () => txt.size == null ? sizeDef : txt.size, (v) => { txt.size = v; },
        { min: 0.01, max: 0.3, step: 0.005, def: sizeDef }));
      out.push(miniSelect('Alignment', ALIGN_LABELS, () => txt.align || alignDef, (v) => { txt.align = v; }, null, alignDef));
      const yDef = src === 'lyrics' ? 0.82 : src === 'now' ? 0.78 : 0.5;
      out.push(miniSlider('Vertical Position', () => (txt.y == null ? yDef : txt.y), (v) => { txt.y = v; },
        { min: 0, max: 1, step: 0.005, percent: true, def: yDef }));
      out.push(miniSelect('Vertical Alignment', [['top', 'Top'], ['middle', 'Mid'], ['bottom', 'Bottom']],
        () => txt.vAlign || 'middle', (v) => { txt.vAlign = v; }, null, 'middle'));
      out.push(miniSlider('Maximum Width', () => (txt.maxWidth == null ? 0.9 : txt.maxWidth), (v) => { txt.maxWidth = v; },
        { min: 0.2, max: 1, step: 0.01, percent: true, def: 0.9 }));
      out.push(miniToggle('Scroll Long Text', () => txt.scrollOverflow !== false, (v) => { txt.scrollOverflow = v; }, rerender, { def: true }));
      if (txt.scrollOverflow !== false && !txt.marquee) {
        out.push(miniSlider('Scroll Speed', () => (txt.scrollSpeed == null ? 1 : txt.scrollSpeed), (v) => { txt.scrollSpeed = v; },
          { min: 0.25, max: 4, step: 0.05, fmt: (v) => (+v).toFixed(2) + '×', def: 1 }));
      }
      out.push(el('div', { class: 'studio-note dim-hint',
        text: 'If the text does not fit the screen or this width, the box stays on screen and the text scrolls back and forth. When marquee is on, that loop is used instead.' }));
      return out;
    }

    if (l.kind === 'nowplaying' || (l.kind === 'visualizer' && l.type !== 'none' && l.type !== 'custom')) {
      l.settings = l.settings || {};
      /* If no layer is written, the engine uses the scene's visualizer setting
         (layers.js layerConfig: cfg.visualizer + layer). panel factory
         When you show the value, a rainbow is drawn on the screen, and here "Color
         Theme” (#695). Let the value shown be the same as the one drawn;
         Resetting returns to factory value. */
      const defVis = Object.assign({}, def.visualizer || {}, cfg.visualizer || {});
      const vs = (l.settings.visualizer = l.settings.visualizer || {});
      if (l.kind === 'nowplaying') l.type = 'nowplaying';
      const getV = (k, fallback) => vs[k] !== undefined ? vs[k] : (defVis[k] !== undefined ? defVis[k] : fallback);
      const setV = (k, val) => { vs[k] = val; };

      // Color Mode: Solid Color · Color Theme · Rainbow
      const getColorMode = () => {
        if (vs.colorMode) return vs.colorMode;
        if (vs.rainbow !== undefined) return vs.rainbow ? 'rainbow' : 'custom';
        if (defVis.colorMode) return defVis.colorMode;
        return defVis.rainbow ? 'rainbow' : 'custom';
      };

      const setColorMode = (m) => {
        vs.colorMode = m;
        vs.rainbow = (m === 'rainbow');
      };

      const visualMode=miniSegment('Color Mode', [
        ['custom', 'Fixed Color'],
        ['theme', 'Color Theme'],
        ['rainbow', 'Rainbow'],
      ], getColorMode, (m) => {
        setColorMode(m);
        if (l.type === 'nowplaying') {
          const np = (l.settings.nowplaying = l.settings.nowplaying || {});
          np.colorMode = m;
          np.useCustomColor = (m === 'custom');
        }
      }, rerender);
      const visualColorSlot=el('div',{class:'phase-color-slot'});
      out.push(el('div',{class:'phase-inline-color'},[visualMode,visualColorSlot]));

      if (getColorMode() === 'custom') {
        if (l.type === 'nowplaying') {
          const np = (l.settings.nowplaying = l.settings.nowplaying || {});
          const getNp = (k, fb) => np[k] !== undefined ? np[k] : ((cfg.nowplaying && cfg.nowplaying[k]) || fb);
          const setNp = (k, val) => { np[k] = val; };
          visualColorSlot.append(miniColor('Track Title', () => getNp('color', '#ffffff'), (v) => setNp('color', v)));
          out.push(miniColor('Secondary Text', () => getNp('colorDim', '#c8c8d0'), (v) => setNp('colorDim', v)));
          if (isWindowsPlatform() && ((cfg.nowplaying && cfg.nowplaying.source) || 'system') === 'system') {
            out.push(miniColor('Progress Bar', () => getNp('colorBar', '#3aa6ff'), (v) => setNp('colorBar', v)));
          }
        } else if (l.type === 'text') {
          /* text layers use settings.text; color controls live in the text block above when type===text.
             This branch is for non-text types only — text returns earlier. */
        } else {
          visualColorSlot.append(miniColor('Color', () => getV('color', '#ff2d3a'), (v) => setV('color', v)));
          if (MC().is('visualizer', l.type, 'color2')) {
            out.push(miniColor('Secondary Color', () => getV('color2', '#3aa6ff'), (v) => setV('color2', v)));
          }
        }
      }

      // Album cover overlay for Now Playing layers (default off).
      // Layer stack hides the dedicated Now Playing card (notStack), so expose here.
      if (l.type === 'nowplaying') {
        out.push.apply(out, nowplayingLayerControls(l, cfg, rerender));
        const npCover = (l.settings.nowplaying = l.settings.nowplaying || {});
        const getCover = (k, fb) => {
          if (npCover[k] !== undefined) return npCover[k];
          if (cfg.nowplaying && cfg.nowplaying[k] !== undefined) return cfg.nowplaying[k];
          return fb;
        };
        const setCover = (k, val) => { npCover[k] = val; };
        out.push(miniToggle('Show Cover', () => !!getCover('coverOverlay', false), (v) => {
          setCover('coverOverlay', !!v);
        }, rerender));
        if (getCover('coverOverlay', false)) {
          const coverWin = isWindowsPlatform();
          if (!coverWin) setCover('coverSource', 'manual');
          out.push(el('div', { class: 'studio-note dim-hint',
            text: 'Places the playing track\'s album cover beside or above the text. Size follows the short side of the screen. If no cover is available, nothing is drawn. Off by default.' }));
          if (coverWin) {
            out.push(miniSelect('Cover Source', [
              ['auto', 'Automatic (System)'],
              ['manual', 'Upload Image'],
            ], () => getCover('coverSource', 'auto'), (v) => setCover('coverSource', v), rerender));
            out.push(el('div', { class: 'studio-note dim-hint',
              text: (getCover('coverSource', 'auto') === 'manual')
                ? 'The image you upload is shown beside the text.'
                : 'On Windows the cover comes from the playing track. You can also upload your own image; it is used when the track has no artwork.' }));
          } else {
            out.push(el('div', { class: 'studio-note dim-hint',
              text: 'Album artwork cannot be read automatically on this platform. Upload the image you want to show.' }));
          }
          const artNow = () => {
            const m = npCover.manual || (cfg.nowplaying && cfg.nowplaying.manual) || {};
            return m.artwork || '';
          };
          const setArt = (url) => {
            npCover.manual = Object.assign({}, npCover.manual, { artwork: url || '' });
          };
          if (artNow()) out.push(el('img', { class: 'layer-preview', src: artNow(), alt: 'Cover Artwork' }));
          out.push(el('div', { class: 'row' }, [
            el('button', {
              class: 'btn small', type: 'button', icon: 'image',
              text: artNow() ? 'Change Cover' : 'Choose Cover',
              onclick: () => {
                pickImage((dataUrl) => { setArt(dataUrl); P().push(true); rerender(); });
              },
            }),
            artNow() ? el('button', {
              class: 'btn ghost small danger', type: 'button', text: 'Remove Cover',
              onclick: () => { setArt(''); P().push(true); rerender(); },
            }) : null,
          ].filter(Boolean)));
          out.push(miniSlider('Cover Size', () => getCover('coverSize', 0.14), (v) => setCover('coverSize', v),
            { min: 0.05, max: 0.5, step: 0.01, percent: true, def: 0.14}));
          out.push(miniSlider('Gap from Text', () => getCover('coverGap', 0.35), (v) => setCover('coverGap', v),
            { min: 0, max: 1, step: 0.02, percent: true, def: 0.35}));
          out.push(miniSlider('Corner / Oval', () => getCover('coverRadius', 0.14), (v) => setCover('coverRadius', v),
            { min: 0, max: 0.5, step: 0.01, percent: true, def: 0.14}));
          out.push(miniSelect('Cover Fit', [
            ['natural', 'Natural aspect'],
            ['square', 'Stretch to square'],
            ['cover', 'Crop to square'],
            ['contain', 'Fit inside square'],
          ], () => getCover('coverFit', 'natural'), (v) => setCover('coverFit', v)));
          out.push(miniSelect('Cover Position', [
            ['auto', 'Auto (Top)'],
            ['left', 'Left'],
            ['right', 'Right'],
            ['top', 'Top'],
          ], () => getCover('coverSide', 'auto'), (v) => setCover('coverSide', v)));
          out.push(miniSlider('Cover Bass Pulse', () => getCover('coverAudioScale', 0), (v) => setCover('coverAudioScale', v),
            { min: 0, max: 0.4, step: 0.01, def: 0}));
        }
      }

      out.push(miniSlider('Sensitivity', () => getV('sensitivity', 1), (v) => setV('sensitivity', v), { min: 0.2, max: 3, step: 0.05, def: 1}));
      if (l.type !== 'spectrogram') {
        out.push(miniSlider('Glow', () => getV('glow', 0.2), (v) => setV('glow', v), { min: 0, max: 1, step: 0.02, percent: true, def: 0.2}));
      }

      // Bar/Band settings
      if (MC().is('visualizer', l.type, 'bands')) {
        out.push(miniSlider('Bar Count', () => getV('barCount', 64), (v) => setV('barCount', v), { min: 16, max: 160, step: 1, def: 64}));
      }
      if (MC().is('visualizer', l.type, 'gap')) {
        out.push(miniSlider('Bar Gap', () => getV('gap', 0.3), (v) => setV('gap', v), { min: 0, max: 0.8, step: 0.02, percent: true, def: 0.3}));
      }
      if (['bars', 'wave', 'radialWave'].includes(l.type)) {
        out.push(miniToggle('Mirror (Symmetry)', () => !!getV('mirror', false), (v) => setV('mirror', v)));
      }

      if (l.type === 'bars') {
        out.push(miniSelect('Position', [['bottom', 'Bottom'], ['center', 'Mid'], ['full', 'Full']], () => getV('position', 'bottom'), (v) => setV('position', v)));
        out.push(miniSlider('Bar Width', () => getV('barSpan', 1), (v) => setV('barSpan', v), { min: 0.1, max: 1, step: 0.01, percent: true, def: 1}));
        out.push(miniSlider('Horizontal Position', () => getV('barCenterX', 0.5), (v) => setV('barCenterX', v), { min: 0, max: 1, step: 0.01, percent: true, def: 0.5}));
        out.push(miniSlider('Bar Height', () => getV('barHeight', 0.9), (v) => setV('barHeight', v), { min: 0.05, max: 1, step: 0.01, percent: true, def: 0.9}));
        out.push(miniSlider('Baseline', () => getV('baseline', 1), (v) => setV('baseline', v), { min: 0, max: 1, step: 0.01, percent: true, def: 1}));
      }

      // Same conditions as single mode card (catalog flags, #638)
      if (MC().is('visualizer', l.type, 'wave')) {
        out.push(miniSlider('Line Width', () => getV('lineWidth', 2), (v) => setV('lineWidth', v), { min: 1, max: 12, step: 0.5, def: 2}));
      }
      if (MC().is('visualizer', l.type, 'thick')) {
        out.push(miniSlider('Amplitude / Fill', () => getV('thickness', 0.5), (v) => setV('thickness', v), { min: 0.1, max: 1, step: 0.02, percent: true, def: 0.5}));
      }
      if (l.type === 'stereotrails') {
        out.push(miniSlider('Height', () => getV('trailHeight', 1), (v) => setV('trailHeight', v), { min: 0.4, max: 3, step: 0.05, percent: true, def: 1 }));
      }

      return out;
    }

    if (l.kind === 'background') {
      l.settings = l.settings || {};
      const defBg = def.background || {};
      const bg = (l.settings.background = l.settings.background || {});
      const getB = (k, fallback) => bg[k] !== undefined ? bg[k] : (defBg[k] !== undefined ? defBg[k] : fallback);
      const setB = (k, val) => { bg[k] = val; };

      /* The Background card is hidden when the stack is open; transparency opens here.
         Root `background.transparent` is also required for window/stream/Spout. */
      out.push(miniToggle('Transparent Background', () => !!getB('transparent', false), (v) => {
        setB('transparent', v);
        const list = cfg.layers || [];
        const any = list.some((x) => x && x.kind === 'background' && x.enabled !== false
          && x.settings && x.settings.background && x.settings.background.transparent);
        cfg.background = cfg.background || {};
        cfg.background.transparent = any;
      }, rerender));
      if (getB('transparent', false)) {
        out.push(el('div', { class: 'studio-note dim-hint', text: 'Transparent background keys out this layer’s dark areas. The visualizer window, streaming overlay and Spout share the same setting; open windows are recreated when you toggle this.' }));
        out.push(miniToggle('Full Display (Include Taskbar)', () => !!(cfg.background && cfg.background.coverTaskbar), (v) => {
          cfg.background = cfg.background || {};
          cfg.background.coverTaskbar = !!v;
        }, rerender));
        if (l.type !== 'solid') {
          out.push(miniSlider('Transparency Threshold', () => {
            const v = getB('transparentKey', cfg.background && cfg.background.transparentKey);
            return v == null ? 0.2 : v;
          }, (v) => {
            setB('transparentKey', v);
            cfg.background = cfg.background || {};
            cfg.background.transparentKey = v;
          }, { min: 0, max: 1, step: 0.01, percent: true, def: 0.2 }));
        }
      }

      const bgSolid = () => (bg.solidColor != null ? bg.solidColor
        : (cfg.background && cfg.background.solidColor) || '#0a0a12');
      if (l.type === 'solid') {
        out.push(miniColor('Solid Color', bgSolid, (v) => setB('solidColor', v), '#0a0a12'));
        return out;
      }

      /* Same colorMode path as the main Background card (SV.resolveBackgroundColors).
         The mode and solid color remain in this layer; write on the stage other
         It was also pulling the background layers into the same mode. */
      const getBgColorMode = () => (bg.colorMode != null ? bg.colorMode
        : (cfg.background && cfg.background.colorMode) || 'theme');
      const setBgColorMode = (m) => { setB('colorMode', m); };
      const colorMode = miniSegment('Color Mode', [
        ['solid', 'Solid Color'],
        ['theme', 'Color Theme'],
        ['rainbow', 'Rainbow'],
      ], getBgColorMode, setBgColorMode, rerender);
      const colorSlot = el('div', {class:'phase-color-slot'});
      if (getBgColorMode() === 'solid') {
        colorSlot.append(miniColor('Solid Color', bgSolid, (v) => setB('solidColor', v), '#0a0a12'));
      }
      out.push(el('div', {class:'phase-inline-color'}, [colorMode,colorSlot]));

      if (l.type === 'gradient') {
        const gr = (bg.gradient = bg.gradient || {});
        const defGr = defBg.gradient || {};
        const sceneGr = (cfg.background && cfg.background.gradient) || {};
        /* If no layer is written, the scene value appears on the screen. reset
           It returns to factory default and is written only to this layer. */
        const getGr = (k) => (gr[k] !== undefined ? gr[k]
          : (sceneGr[k] !== undefined ? sceneGr[k] : defGr[k]));
        const setGr = (k, val) => { gr[k] = val; };
        const sl = (label, key, opts) => {
          out.push(miniSlider(label, () => getGr(key), (v) => setGr(key, v), Object.assign({ def: defGr[key] }, opts)));
        };
        const heading = (text) => out.push(el('div', { class: 'group-label', text }));

        out.push(miniSelect('Style', [
          ['soft', 'Soft (No Glow)'],
          ['plasma', 'Plasma (Glowing)'],
        ], () => getGr('style'), (v) => setGr('style', v), undefined, defGr.style));
        sl('Flow Speed', 'speed', { min: 0, max: 2, step: 0.02 });
        sl('Audio Reactivity', 'audioReactivity', { min: 0, max: 2, step: 0.02 });

        heading('Movement');
        sl('Directional Drift', 'drift', { min: 0, max: 1, step: 0.01, percent: true });
        sl('Wander Area', 'wander', { min: 0, max: 2, step: 0.02 });
        sl('Orbit Amount', 'orbit', { min: 0, max: 2, step: 0.02 });
        sl('Inner Swirl', 'swirl', { min: 0, max: 2, step: 0.02 });
        sl('Warp (Fluidity)', 'warp', { min: 0, max: 2, step: 0.02 });

        heading('Appearance');
        sl('Scale (Density)', 'scale', { min: 0.4, max: 3, step: 0.05 });
        sl('Base Brightness', 'brightness', { min: 0.4, max: 1.6, step: 0.02 });
        out.push(miniToggle('Hide Line Artifacts', () => getGr('hideLines') !== false, (v) => setGr('hideLines', v), undefined, { def: defGr.hideLines !== false }));
        sl('Grain', 'grain', { min: 0, max: 0.2, step: 0.005, fmt: (v) => (+v).toFixed(3) });
        sl('Vignette', 'vignette', { min: 0, max: 1, step: 0.02, percent: true });

        heading('Audio Response');
        sl('Audio Burst (Brightness)', 'audioBrightness', { min: 0, max: 2, step: 0.02 });
        sl('Audio Hue Shift', 'audioHue', { min: 0, max: 1, step: 0.02, percent: true });
        return out;
      }

      /* Same listing as the single mode card (catalogue, #638). In the old copy here
         Star Field's three settings were written into keys that the engine could not read. */
      const own = MC().settingsOf('background', l.type);
      if (own.length) {
        const modeObj = (bg[l.type] = bg[l.type] || {});
        const defModeObj = defBg[l.type] || {};
        /* If the layer is not written, the engine draws the value in the scene (layerConfig:
           cfg.background + layer); Let that be the displayed value. reset
           returns to factory value (#695). */
        const sceneModeObj = (cfg.background && cfg.background[l.type]) || {};
        own.forEach(([key, label, min, max, step, percent]) => {
          const curVal = () => modeObj[key] !== undefined ? modeObj[key]
            : (sceneModeObj[key] !== undefined ? sceneModeObj[key]
              : (defModeObj[key] !== undefined ? defModeObj[key] : min));
          const fallback = defModeObj[key] !== undefined ? defModeObj[key] : min;
          out.push(miniSlider(label, curVal, (v) => { modeObj[key] = v; }, { min, max, step, percent, def: fallback }));
        });
        return out;
      }

      return out;
    }

    return out;
  }

  function layersPanel() {
    const el = P().el;
    const cfg = P().cfg();
    const nodes = [];
    if (window.PhaseSceneUX) window.PhaseSceneUX.ensure(cfg);
    const list = Array.isArray(cfg.layers) ? cfg.layers : (cfg.layers = []);
    const rerender = () => P().apply();

    /* Stack key.

       When off the layer list is not deleted, just unused: scene
       It is driven from the Background and Visualizer cards. So simple
       One moves back and forth between experience and layered experience without losing balance. */
    /* If there is no flag (null), its meaning is read as in stackOn, to cfg
       It is not written. Typing false while drawing will cause Layers even on fresh installation
       He was pulling out a "1 change" badge and a reset button on his card. */
    const on = (window.SVLayers && window.SVLayers.stackOn)
      ? window.SVLayers.stackOn(cfg)
      : !!(cfg.layerStack && typeof cfg.layerStack.enabled === 'boolean' ? cfg.layerStack.enabled : list.length);
    const stackSwitch = el('input', {
      type: 'checkbox',
      onchange: (e) => {
        if (window.SVLayers && window.SVLayers.setStackEnabled) {
          window.SVLayers.setStackEnabled(cfg, e.target.checked);
        } else {
          cfg.layerStack = cfg.layerStack || {};
          cfg.layerStack.enabled = e.target.checked;
          if (e.target.checked && !list.length) cfg.layers = window.SVLayers.synthesize(cfg);
        }
        P().push(true);
        rerender();
      },
    });
    stackSwitch.checked = on;
    /* Master mode switch — must not look like Transparent / Cover Taskbar
       toggles below. Built with el() so the class sticks in the panel test mock
       (classList.add alone is a no-op there). CTA styling alone was not enough. */
    nodes.push(el('div', { class: 'ctrl layer-stack-toggle' }, [
      el('div', { class: 'row' }, [
        el('label', { class: 'lbl', text: 'Use Layer Stack' }),
        el('label', { class: 'switch' }, [stackSwitch, el('span', { class: 'track' })]),
      ]),
    ]));
    if (cfg.layerStack?.phaseInactiveLayers?.length) {
      nodes.push(el('div',{class:'studio-note'},[
        el('span',{text:'The current scene appearance was preserved when layers were enabled. The previously disabled layer set was saved too.  '}),
        el('button',{class:'btn ghost small',type:'button',text:'Restore previous layers',onclick:()=>{
          const old=cfg.layers;cfg.layers=cfg.layerStack.phaseInactiveLayers;cfg.layerStack.phaseInactiveLayers=old;P().apply();
        }}),
      ]));
    }

    /* K1: when layer stack hides the Background card, surface the same
       WebGL→solid info notice here (non-blocking). */
    if (window.SVLayers
        && typeof window.SVLayers.isGradientWebGLFallback === 'function'
        && window.SVLayers.isGradientWebGLFallback()) {
      const note = el('div', {
        class: 'studio-note dim-hint',
        text: 'WebGL missing / unsupported: gradient fell back to solid color',
      });
      note.setAttribute('data-sv-webgl-fallback-note', '1');
      nodes.push(note);
    }

    if (on) {
      /* The background card is hidden when the stack is open; transparency is here, the list
         A single key at the top. Window/broadcast/Spout same setting
         and is rendered to all background layers. */
      const transparent = el('input', {
        type: 'checkbox',
        onchange: (e) => {
          const v = e.target.checked;
          cfg.background = cfg.background || {};
          cfg.background.transparent = v;
          (cfg.layers || []).forEach((ly) => {
            if (ly && ly.kind === 'background') {
              ly.settings = ly.settings || {};
              ly.settings.background = Object.assign({}, ly.settings.background || {}, { transparent: v });
            }
          });
          P().push(true);
          rerender();
        },
      });
      transparent.checked = !!(cfg.background && cfg.background.transparent);
      nodes.push(attachPath(P().row('Transparent Background', el('label', { class: 'switch' }, [transparent, el('span', { class: 'track' })])), 'background.transparent'));
      if (transparent.checked) {
        nodes.push(el('div', { class: 'studio-note dim-hint', text: 'The visualizer window, streaming overlay and Spout/Syphon share this switch. If a visualizer is open, its windows are recreated to match.' }));
        const cover = el('input', {
          type: 'checkbox',
          onchange: (e) => {
            cfg.background = cfg.background || {};
            cfg.background.coverTaskbar = !!e.target.checked;
            P().push(true);
            rerender();
          },
        });
        cover.checked = !!(cfg.background && cfg.background.coverTaskbar);
        nodes.push(attachPath(P().row('Full Display (Include Taskbar)', el('label', { class: 'switch' }, [cover, el('span', { class: 'track' })])), 'background.coverTaskbar'));
        nodes.push(el('div', { class: 'studio-note dim-hint', text: 'When off, the visualizer stays outside the Windows taskbar (work area). When on, it covers the full display — including the taskbar. Only needed with a transparent background; opaque fullscreen already covers the taskbar. Applies live; windows are not recreated.' }));
        if (!cfg.background || cfg.background.type !== 'solid') {
          nodes.push(attachPath(miniSlider('Transparency Threshold', () => {
            const v = cfg.background && cfg.background.transparentKey;
            return v == null ? 0.2 : v;
          }, (v) => {
            cfg.background = cfg.background || {};
            cfg.background.transparentKey = v;
            (cfg.layers || []).forEach((ly) => {
              if (ly && ly.kind === 'background') {
                ly.settings = ly.settings || {};
                ly.settings.background = Object.assign({}, ly.settings.background || {}, { transparentKey: v });
              }
            });
          }, { min: 0, max: 1, step: 0.01, percent: true }), 'background.transparentKey'));
        }
      }
    }

    if (!on) {
      nodes.push(
        el('div', { class: 'studio-note', text: list.length
          ? 'The layer stack is off. The scene is driven by the Background and Visualizer cards. Your layer list is kept; turning the switch back on restores it unchanged.'
          : 'The layer stack is off. The scene is driven by the Background and Visualizer cards. Turning the switch on opens the same look as a layer list you can build on.' })
      );
      return el('div', {}, nodes);
    }

    if (!list.length) {
      // When the layer list is empty, the scene is synthesized from the old areas. User
      // We embody that synthesis if it wants to organize it — so that the existing
      // It goes on layers without losing its appearance.
      nodes.push(
        el('div', { class: 'studio-note', text: 'The scene is currently driven by the Background and Visualizer cards. Switching to layers opens that same look as a layer list you can build on.' })
      );
      nodes.push(
        el('button', {
          class: 'btn primary layers-cta', type: 'button', icon: 'layers', text: 'Switch to Layers',
          onclick: () => {
            if (window.SVLayers && window.SVLayers.setStackEnabled) {
              window.SVLayers.setStackEnabled(cfg, true);
            } else {
              cfg.layers = window.SVLayers.synthesize(cfg);
              cfg.layerStack = cfg.layerStack || {};
              cfg.layerStack.enabled = true;
            }
            rerender();
          },
        })
      );
      return el('div', {}, nodes);
    }

    /* LAYERS ARE CLOSED (#622). Each layer is open with all its settings
       stood: in a real six-layer scene, the card was 4,356 pixels tall
       and other cards in the Scene category but four times the screen
       It was accessed by scrolling. The header row now includes genre, source, blend, and
       sums up transparency; Settings open when clicked and those that are open
       is remembered (on this machine, not in the settings file). */
    const openSet = layerOpenState();
    // The newly added layer should be open: the user added it to adjust it.
    const openNew = (ly) => { openSet.add(layerKey(ly, list.length - 1)); saveLayerOpen(openSet); };
    const keys = list.map((ly, j) => layerKey(ly, j));
    const allOpen = keys.length > 0 && keys.every((k) => openSet.has(k));
    nodes.push(el('div', { class: 'layer-toolbar' }, [
      el('span', { class: 'dim-hint', text: 'The list runs opposite to draw order: the layer at the top is the topmost one in the output.' }),
      el('button', {
        class: 'btn ghost tiny', type: 'button',
        text: allOpen ? 'Collapse All' : 'Expand All',
        onclick: () => {
          keys.forEach((k) => { if (allOpen) openSet.delete(k); else openSet.add(k); });
          saveLayerOpen(openSet);
          rerender();
        },
      }),
    ]));

    for (let i = list.length - 1; i >= 0; i--) {
      const raw = list[i];
      const l = (list[i] = window.SVLayers.normalizeLayer(raw));
      const typeOpts = typeOptionsFor(l.kind);
      const typeLabel = (typeOpts.find(([v]) => v === l.type) || [null, l.type])[1];
      const kindLabel = LAYER_KIND_LABELS.find(([k]) => k === l.kind)[1];
      const key = layerKey(l, i);
      const open = openSet.has(key) && !l.locked;

      const enable = el('input', {
        type: 'checkbox',
        onchange: (e) => { l.enabled = e.target.checked; rerender(); },
      });
      enable.checked = l.enabled !== false;

      /* Solo/mute/lock trio.

         All three behaviors are expected from a composer, but they do different things:
         The solo reversibly silences the others, the silent layer
         hides settings without losing them, the lock prevents accidental editing. */
      const flagBtn = (fkey, label, title, cls, icon) => el('button', {
        class: 'btn ghost tiny flagbtn' + (l[fkey] ? ' on ' + cls : ''),
        type: 'button', text: icon ? '' : label, icon, title,
        onclick: () => { l[fkey] = !l[fkey]; rerender(); },
      });
      const flags = el('span', { class: 'layer-flags' }, [
        flagBtn('solo', 'S', 'Solo — only soloed layers are drawn', 'solo'),
        flagBtn('muted', 'M', 'Mute — hides the layer without losing its settings', 'mute'),
        flagBtn('locked', '', 'Lock — prevents accidental edits', 'lock', 'lock'),
        el('label', { class: 'switch small', title: 'Enable/disable layer' }, [enable, el('span', { class: 'track' })]),
      ]);

      // Summary in the title: what to draw and how to ride
      const bits = [];
      if (l.name && l.name !== kindLabel) bits.push(tr(kindLabel));
      if (typeOpts.length && typeLabel && tr(typeLabel) !== (l.name || tr(kindLabel))) bits.push(tr(typeLabel));
      if (l.kind !== 'logo') {
        if (l.blend && l.blend !== 'normal') {
          const b = BLEND_LABELS.find(([v]) => v === l.blend);
          bits.push(tr(b ? b[1] : l.blend));
        }
        if (typeof l.opacity === 'number' && l.opacity < 0.995) bits.push('%' + Math.round(l.opacity * 100));
      }
      const toggle = () => {
        if (l.locked) return;
        if (openSet.has(key)) openSet.delete(key); else openSet.add(key);
        saveLayerOpen(openSet);
        rerender();
      };
      const kids = [layerHead(list, i, l, (l.name || tr(kindLabel)), bits.join(' · '), flags, open, toggle, rerender)];

      if (l.locked) {
        kids.push(el('div', { class: 'layer-body locked' }, [
          el('div', { class: 'studio-note dim-hint', text: 'Layer locked. Unlock to edit.' }),
        ]));
        nodes.push(el('div', { class: 'stack-item layer locked', 'data-id': l.id }, kids));
        continue;
      }
      if (!open) {
        nodes.push(el('div', { class: 'stack-item layer', 'data-id': l.id }, kids));
        continue;
      }

      const body = [];
      if (typeOpts.length) {
        body.push(miniSelect('Source', typeOpts, () => l.type, (v) => { l.type = v; }, rerender));
      }
      if (l.type === 'custom') {
        const presets = window.SVPresets
          .byKind(l.kind === 'background' ? 'background' : 'visualizer')
          .filter((p) => p.engine === 'shader')
          .map((p) => [p.id, p.name]);
        /* If the layer's preset has been deleted, the layer does not draw anything; used to be
           The selector silently displayed the first in the list. */
        if (l.presetId && !presets.some((p) => p[0] === l.presetId)) {
          body.push(el('div', { class: 'studio-note media-fault', text: 'This layer\'s Studio preset was deleted, so the layer draws nothing. Pick another preset from the list.' }));
        }
        if (presets.length) {
          body.push(miniSelect('Studio Preset', presets, () => l.presetId || presets[0][0], (v) => { l.presetId = v; }));
        } else {
          body.push(el('div', { class: 'studio-note', text: 'No Studio preset yet.' }));
        }
      }

      /* Layer's own settings.

         Media and logo layers used to be just one line from the header.
         It consisted of; settings were on other cards and looking at the layer
         the user could not see what was being drawn. Now the source is here
         is being selected, here is the name of the selected file and a small preview of it
         it seems. */
      if(l.type==='custom'&&window.PhasePresetControls)body.push(...PhasePresetControls.layer(l,cfg,()=>P().push(false)));
      body.push.apply(body, layerOwnSettings(l, rerender));

      if (l.kind !== 'logo') {
        body.push(miniSelect('Blend', BLEND_LABELS, () => l.blend, (v) => { l.blend = v; }, undefined, 'normal'));
        body.push(miniSlider('Opacity', () => l.opacity, (v) => { l.opacity = v; }, { min: 0, max: 1, step: 0.01, percent: true, def: 1}));
      }

      const tabs = [
        {
          key: 'transform', label: 'Transform',
          build: () => {
            const transKids = [
              miniSlider('Scale', () => l.transform.scale, (v) => { l.transform.scale = v; }, { min: 0.2, max: 3, step: 0.01, def: 1 }),
              miniSlider('Rotation', () => l.transform.rotate, (v) => { l.transform.rotate = v; }, { min: -180, max: 180, step: 1, fmt: (v) => Math.round(v) + '°', def: 0 }),
            ];
            if (l.kind !== 'logo') {
              transKids.push(
                miniSlider('Horizontal Position', () => l.transform.x, (v) => { l.transform.x = v; }, { min: -1, max: 1, step: 0.005, percent: true, def: 0 }),
                miniSlider('Vertical Position', () => l.transform.y, (v) => { l.transform.y = v; }, { min: -1, max: 1, step: 0.005, percent: true, def: 0 })

              );
            }
            transKids.push(
              miniToggle('Mirror Horizontally', () => l.transform.flipX, (v) => { l.transform.flipX = v; }, null, { def: false }),
              miniToggle('Mirror Vertically', () => l.transform.flipY, (v) => { l.transform.flipY = v; }, null, { def: false })
            );
            return transKids;
          },
        },
        {
          key: 'audio', label: 'Audio Response',
          build: () => [
            miniSelect('Band', BAND_LABELS, () => l.audio.band, (v) => { l.audio.band = v; }),
            miniSlider('Audio → Opacity', () => l.audio.opacity, (v) => { l.audio.opacity = v; }, { min: 0, max: 1, step: 0.02, percent: true, def: 0 }),
            miniSlider('Audio → Scale', () => l.audio.scale, (v) => { l.audio.scale = v; }, { min: 0, max: 1, step: 0.02, percent: true, def: 0 }),
            miniSlider('Audio → Rotation', () => l.audio.rotate, (v) => { l.audio.rotate = v; }, { min: 0, max: 1, step: 0.02, percent: true, def: 0 }),
          ],
        },
        {
          key: 'mask', label: 'Mask',
          build: () => {
            l.mask = l.mask || { type: 'none' };
            const m = l.mask;
            const out = [miniSelect('Shape', MASK_LABELS, () => m.type || 'none', (v) => { m.type = v; }, rerender)];
            if (m.type && m.type !== 'none') {
              if (m.type === 'layer') {
                const others = list.filter((x, j) => j !== i && x.id).map((x) => [x.id, x.name || x.kind]);
                out.push(others.length
                  ? miniSelect('Source Layer', others, () => m.from || others[0][0], (v) => { m.from = v; })
                  : el('div', { class: 'studio-note', text: 'There is no other layer to use as a mask.' }));
              } else {
                out.push(miniSlider('Horizontal', () => (m.x == null ? 0.5 : m.x), (v) => { m.x = v; }, { min: -0.2, max: 1.2, step: 0.005, percent: true, def: 0.5 }));
                out.push(miniSlider('Vertical', () => (m.y == null ? 0.5 : m.y), (v) => { m.y = v; }, { min: -0.2, max: 1.2, step: 0.005, percent: true, def: 0.5 }));
                out.push(miniSlider('Width', () => (m.w == null ? 0.6 : m.w), (v) => { m.w = v; }, { min: 0.02, max: 2, step: 0.01, percent: true, def: 0.6 }));
                out.push(miniSlider('Height', () => (m.h == null ? 0.6 : m.h), (v) => { m.h = v; }, { min: 0.02, max: 2, step: 0.01, percent: true, def: 0.6 }));
                if (m.type === 'linear') {
                  out.push(miniSlider('Angle', () => m.angle || 0, (v) => { m.angle = v; }, { min: 0, max: 1, step: 0.005, def: 0 }));
                }
              }
              out.push(miniSlider('Softness', () => (m.feather == null ? 0.1 : m.feather), (v) => { m.feather = v; }, { min: 0, max: 1, step: 0.01, percent: true, def: 0.1 }));
              out.push(miniToggle('Invert', () => !!m.invert, (v) => { m.invert = v; }));
            }
            out.push(el('div', { class: 'studio-note dim-hint', text: 'The mask is applied to the canvas of the layer itself, so it does not move with the transform and is independent of the blend mode. A 2D mask cannot be applied to shader-based layers (Studio, gradient).' }));
            return out;
          },
        },
        {
          key: 'fx', label: 'Layer Effects',
          build: () => {
            l.postfx = Array.isArray(l.postfx) ? l.postfx : [];
            const FX = window.SVPostFX;
            const out = [];
            l.postfx.forEach((f, fi) => {
              const def = FX && FX.EFFECTS[f.type];
              out.push(el('div', { class: 'row layer-fx-head' }, [
                el('span', { class: 'lbl', text: (fi + 1) + '. ' + (def ? def.label : f.type) }),
                el('button', {
                  class: 'btn ghost tiny danger', type: 'button', icon: 'x',
                  onclick: () => { l.postfx.splice(fi, 1); rerender(); },
                }),
              ]));
              if (def) {
                for (const p of def.params || []) {
                  f.params = f.params || {};
                  if (f.params[p.name] == null) f.params[p.name] = p.default;
                  out.push(miniSlider(p.label, () => f.params[p.name], (v) => { f.params[p.name] = v; }, {
                    min: p.min, max: p.max, step: p.step, def: p.default,
                  }));
                }
              }
            });
            const sel = el('select', { class: 'p-in' });
            sel.appendChild(el('option', { value: '', text: '— add effect —' }));
            if (FX) FX.EFFECT_IDS.forEach((id) => sel.appendChild(el('option', { value: id, text: FX.EFFECTS[id].label })));
            sel.onchange = (ev) => {
              const id = ev.target.value;
              if (!id) return;
              l.postfx.push(FX.defaultChainEntry(id));
              rerender();
            };
            out.push(P().row('Add', sel));
            out.push(el('div', { class: 'studio-note dim-hint', text: 'This chain applies to this layer only, independently of the scene-wide Effect Chain card.' }));
            return out;
          },
        },
        {
          key: 'group', label: 'Group & Fader',
          build: () => [
            P().row('Group', el('input', {
              class: 'p-in', type: 'text', value: l.group || '', placeholder: 'group name (empty = ungrouped)',
              oninput: (ev) => { l.group = ev.target.value; P().push(false); },
            })),
            miniSelect('Fader Curve', [['linear', 'Linear'], ['exp', 'Exponential'], ['log', 'Logarithmic']],
              () => l.opacityCurve || 'linear', (v) => { l.opacityCurve = v; }),
            el('div', { class: 'studio-note dim-hint', text: 'Layers in the same group are driven together by the single fader on the Layer Groups card. A linear fader does not look linear; the exponential curve gives a real sense of fading.' }),
          ],
        },
      ];
      if (l.kind === 'nowplaying' || (l.kind === 'visualizer' && l.type === 'nowplaying')) {
        const cfgNp = P().cfg();
        tabs.splice(1, 0,
          { key: 'type', label: 'Typography', build: () => nowplayingTypeKids(l, cfgNp, rerender) },
          { key: 'motion', label: 'Movement', build: () => nowplayingMotionKids(l, cfgNp) });
        const audioNp = tabs.find((t) => t.key === 'audio');
        const prevNp = audioNp.build;
        audioNp.build = () => prevNp().concat(nowplayingAudioKids(l, cfgNp));
      } else if (l.kind === 'visualizer' && l.type === 'text' && l.settings && l.settings.text) {
        const txt = l.settings.text;
        tabs.splice(1, 0,
          { key: 'type', label: 'Typography', build: () => textTypeKids(txt) },
          { key: 'motion', label: 'Movement', build: () => textMotionKids(txt) });
        /* The library should not carry its own folding headboard; Keep it in the same lane as the text. */
        if ((txt.source || 'static') === 'lyrics' && isWindowsPlatform()
          && window.SVLyricsLibUi && window.SVLyricsLibUi.library) {
          tabs.splice(2, 0, {
            key: 'lyricslib', label: 'Lyrics Library',
            build: () => window.SVLyricsLibUi.library({ txt, rerender }),
          });
        }
        const audioTx = tabs.find((t) => t.key === 'audio');
        const prevTx = audioTx.build;
        audioTx.build = () => prevTx().concat(textAudioKids(txt, rerender));
      }
      body.push.apply(body, layerTabs(key, tabs));

      // ----Copy/duplicate----
      body.push(el('div', { class: 'layer-foot' }, [
        el('button', {
          class: 'btn ghost tiny', type: 'button', icon: 'copy', text: 'Duplicate',
          onclick: () => {
            const copy = JSON.parse(JSON.stringify(l));
            copy.id = null;
            copy.name = (l.name || tr(l.kind)) + ' (' + tr('copy') + ')';
            copy.phaseCustomName = true;
            copy.solo = false;
            const made = window.SVLayers.normalizeLayer(copy);
            list.splice(i + 1, 0, made);
            openSet.add(layerKey(made, i + 1));
            saveLayerOpen(openSet);
            rerender();
          },
        }),
        el('button', {
          class: 'btn ghost tiny', type: 'button', icon: 'copy', text: 'Copy',
          title: 'Copy the layer to the clipboard; it can be pasted into another scene',
          onclick: () => {
            clipboard = JSON.parse(JSON.stringify(l));
            P().toast('Layer copied.');
          },
        }),
      ]));

      kids.push(el('div', { class: 'layer-body' }, body));
      nodes.push(el('div', { class: 'stack-item layer open', 'data-id': l.id }, kids));
    }

    // Add menu
    const addRow = el('div', { class: 'add-row' });
    LAYER_KIND_LABELS.forEach(([kind, label]) => {
      addRow.appendChild(
        el('button', {
          class: 'btn ghost small', type: 'button', icon: 'plus', text: label,
          onclick: () => {
            let made;
            if (kind === 'nowplaying' && window.SVLayers.makeNowPlayingLayer) {
              made = window.SVLayers.makeNowPlayingLayer({ name: label });
            } else {
              const opts = typeOptionsFor(kind);
              made = window.SVLayers.normalizeLayer({
                kind,
                name: label,
                type: opts.length ? opts[0][0] : 'back',
              });
            }
            list.push(made);
            openNew(made);
            rerender();
          },
        })
      );
    });
    TEXT_ADD_PRESETS.forEach((preset) => {
      addRow.appendChild(
        el('button', {
          class: 'btn ghost small', type: 'button', icon: 'plus', text: preset.label,
          onclick: () => {
            const layer = window.SVLayers.makeTextLayer
              ? window.SVLayers.makeTextLayer(preset.spec)
              : window.SVLayers.normalizeLayer({
                name: preset.spec.name,
                kind: 'visualizer',
                type: 'text',
                settings: {
                  text: Object.assign({ enabled: true }, preset.spec, { name: undefined }),
                },
              });
            list.push(layer);
            openNew(layer);
            rerender();
          },
        })
      );
    });
    if (clipboard) {
      addRow.appendChild(el('button', {
        class: 'btn ghost small', type: 'button', icon: 'paste', text: 'Paste',
        onclick: () => {
          const copy = JSON.parse(JSON.stringify(clipboard));
          copy.id = null;
          copy.solo = false;
          const made = window.SVLayers.normalizeLayer(copy);
          list.push(made);
          openNew(made);
          rerender();
        },
      }));
    }
    nodes.push(addRow);

    nodes.push(
      el('button', {
        class: 'btn ghost small', type: 'button', icon: 'reset', text: 'Reset Layers',
        title: 'Empties the layer list; the scene is driven by the Background/Visualizer cards again',
        onclick: async () => {
          if (!(await P().confirm('The layer list will be emptied. The scene will be driven by the Background and Visualizer cards again.', { danger: true, okText: 'Reset' }))) return;
          cfg.layers = [];
          rerender();
        },
      })
    );

    return el('div', { class: 'layer-panel' }, nodes);
  }

  // ==========================================================================
  // EFFECT CHAIN
  // ==========================================================================
  function effectsPanel() {
    const el = P().el;
    const cfg = P().cfg();
    const FX = window.SVPostFX;
    const nodes = [];
    const list = Array.isArray(cfg.postfx) ? cfg.postfx : (cfg.postfx = []);
    const rerender = () => P().apply();

    if (!list.length) {
      nodes.push(el('div', { class: 'studio-note', text: 'When chain is empty, scene is directly composited with no overhead. When you add effects, scene is rendered to a single surface on the GPU and effects are applied in the same order during export.' }));
    }

    list.forEach((fx, i) => {
      const def = FX.EFFECTS[fx.type];
      if (!def) return;
      fx.params = fx.params || {};
      fx.audio = fx.audio || {};

      const enable = el('input', {
        type: 'checkbox',
        onchange: (e) => { fx.enabled = e.target.checked; rerender(); },
      });
      enable.checked = fx.enabled !== false;
      const enableBox = el('label', { class: 'switch small', title: 'Enable/disable effect' }, [enable, el('span', { class: 'track' })]);

      const kids = [itemHeader(list, i, (i + 1) + '. ' + def.label, rerender, enableBox)];

      for (const p of def.params) {
        if (fx.params[p.name] == null) fx.params[p.name] = p.default;
        kids.push(
          miniSlider(p.label, () => fx.params[p.name], (v) => { fx.params[p.name] = v; }, {
            min: p.min, max: p.max, step: p.step, def: p.default,
            fmt: (v) => (p.step >= 1 ? String(Math.round(v)) : (+v).toFixed(3)),
          })
        );
      }

      if (def.audio && def.audio.length) {
        kids.push(
          foldable('Bind To Audio', () => {
            const out = [miniSelect('Band', BAND_LABELS, () => fx.audioBand || 'bass', (v) => { fx.audioBand = v; })];
            for (const name of def.audio) {
              const p = def.params.find((x) => x.name === name);
              if (!p) continue;
              out.push(
                miniSlider(p.label + ' ← звук', () => fx.audio[name] || 0, (v) => { fx.audio[name] = v; }, {
                  min: 0, max: 1, step: 0.02, percent: true, def: 0,
                })
              );
            }
            return out;
          })
        );
      }

      nodes.push(el('div', { class: 'stack-item' }, kids));
    });

    const addSel = el('select', {
      class: 'p-in',
      onchange: (e) => {
        if (!e.target.value) return;
        list.push(FX.defaultChainEntry(e.target.value));
        rerender();
      },
    });
    addSel.appendChild(el('option', { value: '', text: 'Add Effect…' }));
    FX.EFFECT_IDS.forEach((id) => addSel.appendChild(el('option', { value: id, text: FX.EFFECTS[id].label })));
    nodes.push(P().row('New Effect', addSel));

    return el('div', { class: 'fx-panel' }, nodes);
  }

  // ==========================================================================
  // 3D GEOMETRY
  // ==========================================================================
  const FAMILY_LABELS = [
    ['surface', 'Surface'],
    ['curve3d', 'Space Curve'],
    ['curve2d', 'Plane Curve'],
    ['attractor', 'Attractor'],
    ['solid', 'Solid'],
  ];
  const RENDER_LABELS = [['surface', 'Surface'], ['wireframe', 'Wireframe'], ['points', 'Dots']];
  const DEFORM_LABELS = [['normal', 'Along Normal'], ['radial', 'Radial'], ['vertical', 'Vertical'], ['collapse', 'Collapse']];
  const COLOR_LABELS = [['palette', 'Palette'], ['depth', 'Depth'], ['normal', 'Normal'], ['spectrum', 'Spectrum']];

  function geometryPanel() {
    const el = P().el;
    const cfg = P().cfg();
    const g = cfg.geometry;
    const nodes = [];
    const rerender = () => P().apply();

    nodes.push(
      P().segment('Family', 'geometry.family', FAMILY_LABELS.map(([v, l]) => ({ value: v, label: l })), { rebuild: true })
    );

    /* The catalog comes from two sources: parametric formulas and solid geometry
       family. The panel does not distinguish between the two. */
    const full = window.SVFormulas.catalog()
      .concat(window.SVSolids ? window.SVSolids.catalog() : []);
    const cat = full.filter((e) => e.family === g.family);
    if (!cat.length) return el('div', { class: 'studio-note', text: 'No formula in this family.' });
    if (!cat.some((e) => e.key === g.formula)) {
      g.formula = cat[0].key;
      g.params = {};
    }
    nodes.push(
      miniSelect('Formula', cat.map((e) => [e.key, e.label]), () => g.formula, (v) => { g.formula = v; g.params = {}; }, rerender)
    );

    const active = cat.find((e) => e.key === g.formula);
    if (g.family === 'solid') {
      nodes.push(el('div', { class: 'studio-note dim-hint', text: 'Solid geometry mesh is built once and stays on the GPU; audio-driven deformation is computed in the vertex shader. Shapes generating point clouds (IFS) automatically use points drawing mode.' }));
    }
    if (active) {
      // Formula's own parameters — automatically generated from the definition
      if (active.params.length) {
        g.params = g.params || {};
        for (const p of active.params) {
          if (g.params[p.name] == null) g.params[p.name] = p.default;
          nodes.push(
            miniSlider(p.label, () => g.params[p.name], (v) => { g.params[p.name] = v; }, {
              min: p.min, max: p.max, step: p.step, def: p.default,
              fmt: (v) => (p.step >= 1 ? String(Math.round(v)) : (+v).toFixed(3)),
            })
          );
        }
      }
    }

    nodes.push(P().segment('Draw', 'geometry.render', RENDER_LABELS.map(([v, l]) => ({ value: v, label: l }))));
    nodes.push(P().slider('Resolution', 'geometry.resolution', { min: 8, max: 200, step: 1, fmt: (v) => String(Math.round(v)) }));
    nodes.push(P().slider('Audio Deformation', 'geometry.deform', { min: 0, max: 1.5, step: 0.01 }));
    nodes.push(miniSelect('Deformation Mode', DEFORM_LABELS, () => g.deformMode, (v) => { g.deformMode = v; }));
    nodes.push(miniSelect('Coloring', COLOR_LABELS, () => g.colorMode, (v) => { g.colorMode = v; }));

    nodes.push(
      foldable('Camera & Appearance', () => [
        P().slider('Spin Speed', 'geometry.spin', { min: -2, max: 2, step: 0.01 }),
        P().slider('Tilt', 'geometry.tilt', { min: -1.5, max: 1.5, step: 0.01 }),
        P().slider('Zoom', 'geometry.zoom', { min: 0.2, max: 3, step: 0.02 }),
        P().slider('Bass → Camera', 'geometry.cameraAudio', { min: 0, max: 1, step: 0.01, percent: true }),
        P().slider('Point Size', 'geometry.pointSize', { min: 1, max: 12, step: 0.5 }),
        P().slider('Opacity', 'geometry.alpha', { min: 0.05, max: 1, step: 0.01, percent: true }),
      ])
    );

    if (g.family === 'attractor') {
      nodes.push(
        foldable('Attractor Settings', () => [
          P().slider('Point Count', 'geometry.attractorPoints', { min: 1000, max: 200000, step: 1000, fmt: (v) => Math.round(v / 1000) + 'k' }),
          P().slider('Integration Step', 'geometry.attractorStep', { min: 0.0005, max: 0.02, step: 0.0005, fmt: (v) => (+v).toFixed(4) }),
        ])
      );
    }

    return el('div', { class: 'geo-panel' }, nodes);
  }

  // ==========================================================================
  // ART-NET / DMX
  // ==========================================================================
  const ARTNET_MODES = [
    ['palette', 'Scene Palette'],
    ['bands', 'Frequency Bands'],
    ['spectrum', 'Rolling Spectrum'],
    ['single', 'Single Color'],
  ];



  window.SVScenePanels = {
    layersPanel, effectsPanel, geometryPanel,
    // Common row generators — let other panels use the same view
    miniSlider, miniSelect, miniSegment, miniToggle, foldable, itemHeader, moveItem,
    isWindows: isWindowsPlatform, parseClock, formatClock,
  };
})();
