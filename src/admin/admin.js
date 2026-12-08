/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
/* Phase modifications: Copyright (c) 2026 DMTRXEFMV. Original notices above are retained. */
'use strict';
/* Admin panel logic: schema-based control generation, screen management,
   live level display and instant configuration push to visualizer. */
(function () {
  let cfg = window.SV.defaultConfig();
  let displays = [];
  let selectedDisplayIds = []; // screens on which to open the visualization (multiple)
  let visOpen = false;
  let floatingOpen = false; // Is floating PiP on (visualizer-status.floating)
  let audioDevices = [];
  let audioApps = [];              // Applications with active audio sessions
  let appAudioStatus = null;       // Can the feature be used on this machine?
  let pushTimer = null;

  // Interface state (written to local storage, not to configuration)
  let activeCategory = localStorage.getItem('sv-category') || 'scene';
  let advancedOn = localStorage.getItem('sv-advanced') === '1';
  let activeSceneId = null;
  let sceneActionInFlight = false; // Pushes during scene apply/save do not delete the highlight
  // Whether the preview captures the actual audio is user-optional (default: demo)
  let previewWantsLive = localStorage.getItem('sv-preview-live') === '1';
  let previewReady = false;
  // Extended ranges: increases the upper limit of sliders by a factor of 5
  let extendedRange = localStorage.getItem('sv-extended-range') === '1';
  const RANGE_FACTOR = 5;

  // Remove active scene highlight (no full redraw required)
  function clearActiveScene() {
    activeSceneId = null;
    document
      .querySelectorAll('#sceneList .scene-item.active, .up-item.active')
      .forEach((n) => n.classList.remove('active'));
  }

  // Video export status
  let exportAudioPath = null;
  let exportAudioName = '';
  let exporting = false;
  let exportPct = 0;
  let exportStatusText = '';
  let exportStatusCls = '';
  let exportStatusIcon = '';
  let exportStatusDetail = '';
  let gpuAvailable = false;

  const $ = (id) => document.getElementById(id);
  // Mod listeleri tek kaynaktan (shared/mode-catalog.js, #638)
  const MC = () => window.SVModeCatalog;

  /* Screen refresh rate. When "Sync with Display" is selected, you can see where the speed is
     It didn't seem to be coming; User can check whether the setting works or not.
     He couldn't understand. The speed found is written both in the option and in the note. */
  function refreshRates() {
    const ids = selectedDisplayIds && selectedDisplayIds.length ? selectedDisplayIds : null;
    const use = ids ? displays.filter((d) => ids.includes(Number(d.id))) : displays;
    const list = (use.length ? use : displays).map((d) => d.refreshRate).filter((r) => r > 0);
    return Array.from(new Set(list)).sort((a, b) => a - b);
  }
  function refreshNote() {
    const r = refreshRates();
    if (!r.length) return '';
    return 'Detected refresh rate: ' + r.join(' Hz, ') + ' Hz.';
  }

  // --------------------------------------------------------------------------
  // Configuration push (debounce)
  // --------------------------------------------------------------------------
  function push(immediate) {
    if (isBlackedOut()) {
      cfg.isBlackout = true;
      cfg.background = Object.assign({}, cfg.background, { type: 'solid', solidColor: '#000000' });
      cfg.visualizer = Object.assign({}, cfg.visualizer, { type: 'none' });
      if (cfg.images) cfg.images.enabled = false;
      if (cfg.media) cfg.media.enabled = false;
      if (cfg.logo) cfg.logo.enabled = false;
      if (cfg.text) cfg.text.enabled = false;
      if (Array.isArray(cfg.layers)) {
        cfg.layers = cfg.layers.map((l) => Object.assign({}, l, { enabled: false }));
      }
    } else {
      cfg.isBlackout = false;
    }
    // The "active scene" highlight is misleading if the view is moved away from the scene, remove it
    if (activeSceneId && !sceneActionInFlight) clearActiveScene();
    // Every configuration change is also reflected in the live preview in the panel
    if (window.SVPreview) window.SVPreview.setConfig(cfg);
    // Instantly update "different from default" points and counters
    // (without waiting to change the category and return)
    refreshModifiedMarks();
    if (immediate) {
      if (pushTimer) clearTimeout(pushTimer);
      pushTimer = null;
      sendFullConfig();
      return;
    }
    if (pushTimer) return;
    pushTimer = setTimeout(() => {
      pushTimer = null;
      sendConfigPatch();
    }, 55);
  }

  /* SETTING SEND (#695).

     A real setting ~640 KB: 22 scenes ~330 KB, MilkDrop tags
     ~290KB. The entire configuration is updated ~18 times per second while the slider is being dragged.
     was going; ~15 ms per post on panel, main process to every open window
     and was recopying it for publication. Measured: the main process while dragging
     response increases from 0.3 ms to 14–19 ms (p95 34–42 ms), Spout window
     He was missing frames.

     Now push(false) only sends the higher level keys that change. heavy
     keys are not compared and patched; after the dragging is done
     After FULL_AFTER_MS the whole configuration goes once again, so a
     The change that the place accidentally missed will catch up there at the latest.
     push(true), key loss, blackout and after external configuration
     The first submission is always complete. */
  const HEAVY_KEYS = { scenes: 1, milkdropLibrary: 1, userPresets: 1 };
  const FULL_AFTER_MS = 700;
  let sentSig = null;
  let fullTimer = null;

  function lightSig() {
    const m = new Map();
    for (const k of Object.keys(cfg)) {
      if (!HEAVY_KEYS[k]) m.set(k, JSON.stringify(cfg[k]));
    }
    return m;
  }

  function sendFullConfig() {
    if (fullTimer) { clearTimeout(fullTimer); fullTimer = null; }
    window.api.updateConfig(cfg);
    sentSig = window.api.patchConfig ? lightSig() : null;
  }

  function sendConfigPatch() {
    if (!window.api.patchConfig || !sentSig || isBlackedOut()) { sendFullConfig(); return; }
    const sig = lightSig();
    for (const k of sentSig.keys()) {
      if (!sig.has(k)) { sendFullConfig(); return; }
    }
    const patch = {};
    let n = 0;
    for (const [k, v] of sig) {
      if (sentSig.get(k) !== v) { patch[k] = cfg[k]; n++; }
    }
    sentSig = sig;
    if (n) window.api.patchConfig(patch);
    if (fullTimer) clearTimeout(fullTimer);
    fullTimer = setTimeout(() => { fullTimer = null; sendFullConfig(); }, FULL_AFTER_MS);
  }

  /* Don't let the pending full transmission be lost when the window closes. */
  function flushConfig() {
    if (pushTimer) { clearTimeout(pushTimer); pushTimer = null; sendFullConfig(); return; }
    if (fullTimer) sendFullConfig();
  }

  function getPath(o, p) {
    return p.split('.').reduce((x, k) => (x == null ? x : x[k]), o);
  }
  function setPath(o, p, v) {
    const ks = p.split('.');
    let x = o;
    for (let i = 0; i < ks.length - 1; i++) x = x[ks[i]];
    x[ks[ks.length - 1]] = v;
  }

  // --------------------------------------------------------------------------
  // In-app confirmation and notification
  //
  // window.confirm / window.alert completely locks the renderer thread:
  // live preview stops, the panel freezes, and in multi-screen setups the system
  // Because its window can be opened on another screen or behind a window
  // The user encounters the "application crashed, no action taken" situation.
  // That's why confirmations and notifications are shown within the panel itself, without blocking it.
  // --------------------------------------------------------------------------
  function svConfirm(message, opts) {
    return new Promise((resolve) => {
      const o = opts || {};
      const close = (value) => {
        document.removeEventListener('keydown', onKey, true);
        backdrop.remove();
        resolve(value);
      };
      const onKey = (e) => {
        if (e.key === 'Escape') { e.preventDefault(); close(false); }
        else if (e.key === 'Enter') {
          e.preventDefault();
          if (document.activeElement === cancelBtn) close(false);
          else close(true);
        }
      };

      const okBtn = el('button', {
        class: 'btn ' + (o.danger ? 'danger' : 'primary'),
        type: 'button',
        text: o.okText || tr('Yes, continue'),
        onclick: () => close(true),
      });
      const cancelBtn = el('button', {
        class: 'btn ghost', type: 'button', text: o.cancelText || tr('Cancel'), onclick: () => close(false),
      });

      const backdrop = el('div', { class: 'ask-backdrop' }, [
        el('div', { class: 'ask-panel', role: 'dialog', 'aria-modal': 'true' }, [
          el('div', { class: 'ask-title', text: o.title || tr('Are you sure?') }),
          el('div', { class: 'ask-text', text: message }),
          el('div', { class: 'ask-actions' }, [cancelBtn, okBtn]),
        ]),
      ]);
      backdrop.addEventListener('mousedown', (e) => {
        if (e.target === backdrop) close(false);
      });
      document.body.appendChild(backdrop);
      document.addEventListener('keydown', onKey, true);
      if (o.defaultCancel) cancelBtn.focus();
      else okBtn.focus();
    });
  }

  let toastTimer = null;
  /* Is the selected file actually an image being opened? File selector alone
     looking at the extension: a text file named ".png"
     was saved as a visual object, remained blank on the screen, and no warnings appeared.
     It wasn't coming out. It is resolved into the browser; If it does not open, a notification is given. */
  function imageOk(dataUrl) {
    return new Promise((resolve) => {
      const done = (ok) => {
        if (!ok) svToast(tr('The selected file is not an image that can be opened.'), 'err');
        resolve(ok);
      };
      /* Prefix is not checked: when the operating system does not recognize the extension (some
         .webp/.bmp on Linux installations) in the actual image
         It comes as data:application/octet-stream; The browser resolves it again. */
      if (typeof dataUrl !== 'string' || !/^data:/.test(dataUrl)) { done(false); return; }
      const im = new Image();
      im.onload = () => done(true);
      im.onerror = () => done(false);
      im.src = dataUrl;
    });
  }

  function svToast(message, kind) {
    let host = $('toast');
    if (!host) {
      host = el('div', { class: 'toast hidden', id: 'toast' });
      document.body.appendChild(host);
    }
    host.textContent = message;
    host.className = 'toast' + (kind ? ' ' + kind : '');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => host.classList.add('hidden'), 4200);
  }

  // --------------------------------------------------------------------------
  // DOM helper
  // --------------------------------------------------------------------------
  /* Attributes that carry ENTITIES, not values (see el()) */
  const BOOL_ATTRS = {
    disabled: 1, checked: 1, selected: 1, readonly: 1, multiple: 1,
    hidden: 1, required: 1, open: 1, autofocus: 1, novalidate: 1,
  };

  function el(tag, props, kids) {
    const e = document.createElement(tag);
    if (props) {
      for (const k in props) {
        if (k === 'class') e.className = props[k];
        else if (k === 'icon') continue;
        else if (k === 'html') e.innerHTML = props[k];
        else if (k === 'text') e.textContent = props[k];
        else if (k.startsWith('on') && typeof props[k] === 'function')
          e.addEventListener(k.slice(2), props[k]);
        /* Logical attributes: In HTML, their ENTITY is deterministic, their values
           not. setAttribute('disabled', false) makes the element disabled="false"
           and turns the switch OFF. MilkDrop import with Record/Snapshot buttons
           That's exactly why the transfer button always remained inactive. */
        else if (BOOL_ATTRS[k]) {
          if (props[k]) e.setAttribute(k, '');
          else e.removeAttribute(k);
        } else e.setAttribute(k, props[k]);
      }
    }
    /* Icon (#665): BEFORE the text, as a separate element. Post your own text
       It stays at the node, the translation maps that node as full text. */
    if (props && props.icon && window.SVIcons) {
      const txt = e.textContent;
      e.insertBefore(window.SVIcons.el(props.icon, txt ? 'svi-lead' : ''), e.firstChild);
      e.dataset.icon = props.icon;
    }
    (kids || []).forEach((c) => c && e.appendChild(c));
    return e;
  }

  /* Sorting by drag-and-drop.

     It's not the LINE that's draggable, it's the handle on the row. Scene and template
     lines have text boxes to write names; draggable one
     container prevents selecting text in those boxes in Chromium.

     The handle is also a button: focus and control with up/down arrow keys.
     It can also be moved. Drag-and-drop only works with mouse and is the only way
     If left as , sorting with the keyboard will not be possible at all.

     Events are bound to the CONTAINER, not to individual rows; lists each
     Connecting a listener per line because it is set up from the beginning in the drawing
     it would accumulate. If the container is reused, it won't connect a second time. */
  function dragHandle(title) {
    const h = el('button', {
      class: 'drag-handle', type: 'button', draggable: 'true',
      title: title || 'Drag, or use the up and down arrow keys, to reorder',
      'aria-label': title || 'Reorder',
      icon: 'grip',
    });
    return h;
  }

  function sortableList(host, arr, itemSel, apply) {
    if (!host || host._svSortable) return;
    host._svSortable = true;
    let from = -1;

    const rows = () => Array.from(host.querySelectorAll(itemSel));
    const clearMarks = () => rows().forEach((r) => {
      r.classList.remove('drop-before', 'drop-after', 'dragging');
    });
    const rowAt = (t) => (t && t.closest ? t.closest(itemSel) : null);

    // Move array; to is the target position before the item is REMOVED
    const move = (fromIdx, to) => {
      const list = arr();
      if (fromIdx < 0 || fromIdx >= list.length) return false;
      let t = to;
      const item = list[fromIdx];
      list.splice(fromIdx, 1);
      if (t > fromIdx) t--;
      t = Math.max(0, Math.min(list.length, t));
      if (t === fromIdx) { list.splice(fromIdx, 0, item); return false; }
      list.splice(t, 0, item);
      return true;
    };

    host.addEventListener('dragstart', (e) => {
      const h = e.target && e.target.closest ? e.target.closest('.drag-handle') : null;
      if (!h) { e.preventDefault(); return; }
      const row = rowAt(h);
      from = rows().indexOf(row);
      if (from < 0) return;
      row.classList.add('dragging');
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        try { e.dataTransfer.setData('text/plain', String(from)); } catch { /* some browsers */ }
        if (e.dataTransfer.setDragImage) e.dataTransfer.setDragImage(row, 24, 16);
      }
    });

    host.addEventListener('dragover', (e) => {
      if (from < 0) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      const row = rowAt(e.target);
      rows().forEach((r) => r.classList.remove('drop-before', 'drop-after'));
      if (!row) return;
      const b = row.getBoundingClientRect();
      row.classList.add(e.clientY < b.top + b.height / 2 ? 'drop-before' : 'drop-after');
    });

    host.addEventListener('drop', (e) => {
      if (from < 0) return;
      e.preventDefault();
      const row = rowAt(e.target);
      let to = arr().length;
      if (row) {
        to = rows().indexOf(row);
        const b = row.getBoundingClientRect();
        if (e.clientY >= b.top + b.height / 2) to++;
      }
      const moved = move(from, to);
      from = -1;
      clearMarks();
      if (moved) apply();
    });

    host.addEventListener('dragend', () => { from = -1; clearMarks(); });

    // Keyboard: up/down with handle in focus
    host.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      const h = e.target && e.target.closest ? e.target.closest('.drag-handle') : null;
      if (!h) return;
      const i = rows().indexOf(rowAt(h));
      if (i < 0) return;
      e.preventDefault();
      const to = e.key === 'ArrowUp' ? i - 1 : i + 2; // +2: behind the next neighbor from your own place
      if (move(i, to)) {
        apply();
        // Return focus to handle of same element after redraw
        const ni = e.key === 'ArrowUp' ? i - 1 : i + 1;
        requestAnimationFrame(() => {
          const r = rows()[ni];
          const nh = r && r.querySelector('.drag-handle');
          if (nh) nh.focus();
        });
      }
    });
  }

  function fmtVal(def, v) {
    if (def.fmt) return def.fmt(v);
    if (def.step && def.step >= 1) return String(Math.round(v));
    if (def.percent) return Math.round(v * 100) + '%';
    return (+v).toFixed(2);
  }

  // --------------------------------------------------------------------------
  // Panel API'si
  //
  // Studio, broadcast, control surface and scene generator panels are in separate files
  // stands (admin.js is already big). They all use the same configuration object and the same
  // have to use dispatch logic; so the common surface is the only one here
  // is given from the ground. Panel files are loaded BEFORE admin.js, but
  // but uses it at drawing time.
  // --------------------------------------------------------------------------
  /* Port field: integer and if not in range, old value remains, notification
     comes out. In the past, parseInt made "1e3" 1, "70000" 65535, or was empty.
     It was silently changing the value to the default. `input` is invalid and old
     returns to value. */
  function portValue(input, current, min) {
    const lo = min || 1;
    const n = Number(String(input.value).trim());
    if (String(input.value).trim() !== '' && Number.isInteger(n) && n >= lo && n <= 65535) return n;
    svToast(tr('The port must be a whole number from {lo} to 65535.').replace('{lo}', String(lo)), 'err');
    input.value = String(current);
    return null;
  }

  window.SVPanel = {
    el,
    cfg: () => cfg,
    portValue,
    push,
    rerender: () => render(),
    /* Single Settings: top right gear and left rail go into the same category. */
    openSettings: () => setCategory('settings'),
    isBlackedOut: () => isBlackedOut(),
    toggleBlackout,
    // Redraw and then send. Panels are dependent on drawing
    // Since it can correct the fields, the order should be like this.
    apply: () => { render(); push(true); },
    toast: svToast,
    confirm: svConfirm,
    imageOk,
    /* The result of the library import (main process importResult). recurring
       or the selection that cannot be added is no longer silent. */
    importNote: (r) => {
      if (!r || r.canceled) return;
      // There is only one notification box: the file that cannot be attached is more important
      if (r.failed > 0) svToast(tr('The file was not added: the format is not supported, or the file is empty or too large.'), 'warn');
      else if (r.duplicates > 0) svToast(tr('The chosen file is already in the library; it was not added again.'), 'warn');
    },
    /* Visualizer type labels, from ONE source: type in partition diagram
       selector. If the automatic VJ panel repeated these in its list
       When a new species was added, the two lists would silently diverge. */
    visualizerLabels: () => {
      const out = {};
      const secs = sectionSchema();
      for (const sec of secs) {
        for (const c of (sec.controls || [])) {
          if (c && c.path === 'visualizer.type' && Array.isArray(c.options)) {
            for (const o of c.options) if (o && o.value) out[o.value] = o.label;
          }
        }
      }
      return out;
    },
    /* Stage practice in ONE place. Automatic VJ and clip deck
       and the copies were missing: blackout protection, visual
       normalization and layer stack equalization were only here.
       With blackout on, the copy writes the scene directly,
       It would remove the blackout. */
    applyScene: (id, opts) => actions.applyScene(id, opts),
    /* Flag popped up so that the stage application does not delete the highlight during push. */
    releaseSceneAction: () => { sceneActionInFlight = false; },
    get: (p) => getPath(cfg, p),
    set: (p, v) => setPath(cfg, p, v),
    syncToggles: (p, v) => syncToggleInputs(p, v),

    // Frequently used row generators — keep the appearance of panels the same as cards
    row(labelText, node) {
      return el('div', { class: 'ctrl' }, [
        el('div', { class: 'row' }, [el('label', { class: 'lbl', text: labelText }), node]),
      ]);
    },
    slider(labelText, path, opts) {
      const o = opts || {};
      return sliderCtrl({
        label: labelText, path,
        min: o.min == null ? 0 : o.min,
        max: o.max == null ? 1 : o.max,
        step: o.step == null ? 0.01 : o.step,
        percent: o.percent, fmt: o.fmt, noExtend: o.noExtend,
      });
    },
    toggle(labelText, path, opts) {
      const o = opts || {};
      return toggleCtrl({ label: labelText, path, rebuild: o.rebuild });
    },
    select(labelText, path, options, opts) {
      const o = opts || {};
      return selectCtrl({ label: labelText, path, options, rebuild: o.rebuild });
    },
    segment(labelText, path, options, opts) {
      const o = opts || {};
      return segmentCtrl({ label: labelText, path, options, rebuild: o.rebuild, onChange: o.onChange });
    },
    color(labelText, path) {
      return colorCtrl({ label: labelText, path });
    },

    /* Scene/template actions. It OPENS to the outside because the timeline and
       The clip deck also has to apply props; if they wrote their own copies
       blackout status, active scene ID and image normalization
       would escape from their hands (as in Auto VJ). */
    actions: () => actions,
    /* Special panels (General Light etc.) for single setting reset / badge */
    isModified: (p) => isModified(p),
    resetPath: (p) => resetPath(p),
    defaultAt: (p) => defaultAt(p),
  };


  // --------------------------------------------------------------------------
  // control manufacturers
  // --------------------------------------------------------------------------
  function buildControl(def) {
    switch (def.type) {
      case 'slider':
        return sliderCtrl(def);
      case 'toggle':
        return toggleCtrl(def);
      case 'color':
        return colorCtrl(def);
      case 'segment':
        return segmentCtrl(def);
      case 'select':
        return selectCtrl(def);
      case 'colors':
        return colorsCtrl(def);
      case 'phaseappearance':
        return window.PhaseAppearance.panel();
      case 'phaseinformation':
        return window.PhaseInformation.panel();
      case 'phaselibrary':
        return window.PhaseLibrary.panel();
      case 'presets':
        return presetsCtrl(def);
      case 'userpresets':
        return userPresetsCtrl(def);
      case 'bgio':
        return bgIoCtrl(def);
      case 'settingsio':
        return settingsIoCtrl(def);
      case 'images':
        return imagesCtrl(def);
      case 'logofile':
        return logoFileCtrl(def);
      case 'npcoverfile':
        return npCoverFileCtrl(def);
      case 'logolibrary':
        return logoLibraryCtrl(def);
      case 'floatingtoggle':
        return floatingToggleCtrl(def);
      case 'floatingtools':
        return floatingToolsCtrl(def);
      case 'xy':
        return xyCtrl(def);
      case 'button':
        return buttonCtrl(def);
      case 'multisource':
        return multisourceCtrl(def);
      case 'audiofile':
        return audioFileCtrl(def);
      case 'exportpanel':
        return exportPanelCtrl(def);
      case 'dynamictheme':
        return dynamicThemeCtrl(def);
      case 'studiopanel':
        return window.SVStudio ? window.SVStudio.panel() : null;
      case 'mediapanel':
        return window.SVMediaPanel ? window.SVMediaPanel.panel() : null;
      case 'scenegen':
        return window.SVSceneGen ? window.SVSceneGen.panel() : null;
      case 'custompicker':
        return window.SVStudio ? window.SVStudio.picker(def.kind) : null;
      case 'layerspanel':
        return window.SVScenePanels ? window.SVScenePanels.layersPanel() : null;
      case 'effectspanel':
        return window.SVScenePanels ? window.SVScenePanels.effectsPanel() : null;
      case 'geometrypanel':
        return window.SVScenePanels ? window.SVScenePanels.geometryPanel() : null;
      case 'autovjpanel':
        return window.SVAutoVJ ? window.SVAutoVJ.panel() : null;
      case 'timelinepanel':
        return window.SVTimelinePanel ? window.SVTimelinePanel.panel() : null;
      case 'clipdeckpanel':
        return window.SVClipDeckPanel ? window.SVClipDeckPanel.panel() : null;
      case 'modulationpanel':
        return window.SVModulationPanel ? window.SVModulationPanel.panel() : null;
      case 'analysispanel':
        return window.SVAnalysisPanel ? window.SVAnalysisPanel.panel() : null;
      case 'transitionpanel':
        return window.SVTransitionPanel ? window.SVTransitionPanel.panel() : null;
      case 'aspectpanel':
        return window.SVAspectPanel ? window.SVAspectPanel.panel() : null;
      case 'mappingpanel':
        return window.SVMappingPanel ? window.SVMappingPanel.panel() : null;
      case 'milkdroppanel':
        return window.SVMilkdropPanel ? window.SVMilkdropPanel.panel() : null;
      case 'mdgenpanel':
        return window.SVMdGenPanel ? window.SVMdGenPanel.panel() : null;
      case 'mdeditpanel':
        return window.SVMdEditPanel ? window.SVMdEditPanel.panel() : null;
      case 'recordpanel':
        return window.SVRecordPanel ? window.SVRecordPanel.panel() : null;
      case 'templatepanel':
        return window.SVTemplatePanel ? window.SVTemplatePanel.panel() : null;
      case 'textpanel':
        return window.SVTextPanel ? window.SVTextPanel.panel() : null;
      case 'updatespanel':
        return window.SVUpdatesPanel ? window.SVUpdatesPanel.panel() : null;
      case 'language':
        return languageCtrl();
      case 'extendedrange':
        return extendedRangeCtrl();
      case 'nowplayingpanel':
        return window.SVNowPlayingPanel ? window.SVNowPlayingPanel.panel() : null;
      case 'grouppanel':
        return window.SVGroupPanel ? window.SVGroupPanel.panel() : null;
      case 'note': {
        // Text can be a function: content is calculated at drawing time (e.g. screen speed)
        const note = el('div', {
          class: 'ctrl settings-io-note' + (def.warn ? ' warn' : ''),
          text: typeof def.text === 'function' ? def.text() : def.text,
        });
        if (def.attrs) {
          for (const k in def.attrs) note.setAttribute(k, def.attrs[k]);
        }
        return note;
      }
      case 'scenes':
        return scenesCtrl(def);
      case 'displaypicker':
        return displayPickerCtrl(def);
      default:
        return null;
    }
  }

  const actions = {};

  function buttonCtrl(def) {
    const btn = el('button', {
      class: 'btn ghost small',
      icon: def.icon,
      text: def.label,
      onclick: () => {
        if (def.action && actions[def.action]) actions[def.action]();
      },
    });
    btn.style.marginTop = '2px';
    return el('div', { class: 'ctrl' }, [btn]);
  }

  // When extended range is on, the upper limit increases to 5x. algorithm
  // Settings that are actually limited by the math (noExtend) are excluded;
  // for example, if the smoothing reaches 1, the signal freezes completely.
  function sliderMax(def) {
    if (!extendedRange || def.noExtend) return def.max;
    return def.max * RANGE_FACTOR;
  }

  function sliderCtrl(def) {
    const valSpan = el('span', { class: 'val' });
    const setText = (v) => (valSpan.textContent = fmtVal(def, v));
    /* nullable: When the value is null, the setting is "disabled" and
       The slider shows that mode's own default. bar placement
       like this: the old behavior persists as long as the slider is left untouched.
       It turns into a concrete value as soon as it is touched. */
    const raw = getPath(cfg, def.path);
    const cur = raw == null && def.nullable != null ? def.nullable : raw;
    setText(cur);
    const max = sliderMax(def);
    const input = el('input', {
      type: 'range',
      min: def.min,
      // If the stored value is above the limit (if the range was subsequently closed)
      // don't let the slider clip it
      max: Math.max(max, typeof cur === 'number' ? cur : max),
      step: def.step,
      value: cur,
      oninput: (e) => {
        const v = parseFloat(e.target.value);
        setPath(cfg, def.path, v);
        setText(v);
        push(false);
      },
    });
    return el('div', { class: 'ctrl' }, [
      el('div', { class: 'row' }, [el('label', { class: 'lbl', text: def.label }), valSpan]),
      input,
    ]);
  }

  function syncToggleInputs(path, val) {
    document.querySelectorAll(`input[type="checkbox"][data-path="${path}"]`).forEach((box) => {
      if (box.checked !== !!val) box.checked = !!val;
    });
  }

  function toggleCtrl(def) {
    const input = el('input', {
      type: 'checkbox',
      'data-path': def.path,
      onchange: (e) => {
        const val = e.target.checked;
        setPath(cfg, def.path, val);
        if (def.path === 'audio.humGuard') {
          const prev = window.SVPreview;
          const eng = prev && prev.audioEngine && prev.audioEngine();
          if (eng) {
            if (eng.cfg) eng.cfg.humGuard = val;
            if (eng.analysis) eng.analysis.humGuard = val;
          }
        }
        syncToggleInputs(def.path, val);
        // Order matters: render() dependent fields of panel bodies
        // push() allows the resulting consistent
        // sends the configuration.
        if (def.rebuild) render();
        push(true);
      },
    });
    input.checked = !!getPath(cfg, def.path);
    const rowChildren = [
      el('label', { class: 'lbl', text: tr(def.label) }),
      el('label', { class: 'switch' }, [input, el('span', { class: 'track' })]),
    ];
    const ctrlChildren = [el('div', { class: 'row' }, rowChildren)];
    if (def.hint) {
      ctrlChildren.push(el('div', { class: 'studio-note dim-hint', text: tr(def.hint), style: 'margin-top:4px;' }));
    }
    return el('div', { class: 'ctrl' }, ctrlChildren);
  }

  function colorCtrl(def) {
    const input = el('input', {
      type: 'color',
      value: getPath(cfg, def.path),
      oninput: (e) => {
        setPath(cfg, def.path, e.target.value);
        push(false);
      },
    });
    return el('div', { class: 'ctrl' }, [
      el('div', { class: 'row' }, [el('label', { class: 'lbl', text: def.label }), input]),
    ]);
  }

  function segmentCtrl(def) {
    let cur = getPath(cfg, def.path);
    if (def.path === 'visualizer.colorMode' && !cur) {
      cur = cfg.visualizer && cfg.visualizer.rainbow ? 'rainbow' : 'custom';
    }
    const seg = el('div', { class: 'segment' });

    def.options.forEach((o) => {
      // { group: 'Title' } entries are title separator, not options
      if (o.group) { seg.appendChild(el('div', { class: 'seg-group', text: tr(o.group) })); return; }
      const b = el('button', {
        class: cur === o.value ? 'active' : '',
        icon: o.icon,
        text: tr(o.label),
        onclick: () => {
          setPath(cfg, def.path, o.value);
          if (def.path === 'visualizer.colorMode' && cfg.visualizer) {
            cfg.visualizer.rainbow = (o.value === 'rainbow');
            /* If the visualizer itself is text or the song playing, its
               Let its own mode be the same: the plotter reads that mode first. */
            if (cfg.nowplaying && cfg.visualizer.type === 'nowplaying') {
              cfg.nowplaying.useCustomColor = (o.value === 'custom');
              cfg.nowplaying.colorMode = o.value;
            }
            if (cfg.text && cfg.visualizer.type === 'text') {
              cfg.text.useCustomColor = (o.value === 'custom');
              cfg.text.colorMode = o.value;
            }
          }
          /* Update the selected view immediately. without rebuild/onChange
             (Automatic VJ "Which Layers" / "Sequence") panel reload
             The old active class remained until it was drawn. */
          for (const sib of seg.querySelectorAll('button')) sib.classList.remove('active');
          b.classList.add('active');
          /* AFTER writing the value, BEFORE redrawing: calling party
             can correct its own situation according to the new value (Automatic VJ
             (such as resetting the timer). */
          if (typeof def.onChange === 'function') def.onChange(o.value);
          if (def.rebuild) render();
          push(true);
        },
      });
      seg.appendChild(b);
    });

    return el('div', { class: 'ctrl' }, [
      el('label', { class: 'lbl', text: tr(def.label) }),
      seg,
    ]);
  }

  function selectCtrl(def) {
    const cur = getPath(cfg, def.path);
    const opts = typeof def.options === 'function' ? def.options() : def.options;
    const sel = el('select', {
      onchange: (e) => {
        let v = e.target.value;
        if (def.numeric) v = parseFloat(v);
        setPath(cfg, def.path, v);
        if (def.rebuild) render();
        push(true);
      },
    });
    let found = false;
    opts.forEach((o) => {
      const opt = el('option', { value: o.value, text: o.label });
      if (String(o.value) === String(cur)) {
        opt.selected = true;
        found = true;
      }
      sel.appendChild(opt);
    });
    if (!found && cur != null) {
      const opt = el('option', { value: cur, text: String(cur) });
      opt.selected = true;
      sel.appendChild(opt);
    }
    sel.style.width = '100%';
    sel.style.cssText += 'background:var(--card2);color:var(--text);border:1px solid var(--line);border-radius:9px;padding:8px 10px;font-size:13px;margin-top:6px;outline:none;';
    return el('div', { class: 'ctrl' }, [el('label', { class: 'lbl', text: def.label }), sel]);
  }

  function colorsCtrl(def) {
    const arr = getPath(cfg, def.path);
    const list = el('div', { class: 'colorlist' });
    for (let i = 0; i < 5; i++) {
      const input = el('input', {
        type: 'color',
        value: arr[i] || '#000000',
        oninput: (e) => {
          arr[i] = e.target.value;
          push(false);
        },
      });
      list.appendChild(input);
    }
    return el('div', { class: 'ctrl' }, [
      el('label', { class: 'lbl', text: def.label }),
      list,
    ]);
  }

  function presetsCtrl(def) {
    const grid = el('div', { class: 'presets' });
    const current = (cfg.background.gradient.colors || []).map((c) => String(c).toLowerCase()).join(',');
    window.SV.GRADIENT_PRESETS.forEach((p) => {
      // The entry containing 'group' is also a template; the title comes before it
      if (p.group) grid.appendChild(el('div', { class: 'preset-group', text: p.group }));
      const swatch = el('div', { class: 'swatch' });
      swatch.style.background = `linear-gradient(90deg, ${p.colors.join(',')})`;
      const active = p.colors.map((c) => String(c).toLowerCase()).join(',') === current;
      const card = el('div', { class: 'preset' + (active ? ' active' : ''), onclick: () => {
        cfg.background.gradient.colors = p.colors.slice();
        push(true);
        render();
      } }, [swatch, el('div', { class: 'name', text: p.name })]);
      grid.appendChild(card);
    });
    return el('div', { class: 'ctrl' }, [
      el('label', { class: 'lbl', text: 'Built-in Presets' }),
      grid,
    ]);
  }

  // --- User color templates (save/rename/update/delete + import/export) ---
  function userPresetsCtrl() {
    if (!Array.isArray(cfg.userPresets)) cfg.userPresets = [];
    const wrap = el('div', { class: 'ctrl' });
    wrap.appendChild(el('label', { class: 'lbl', text: 'My Presets' }));

    const list = el('div', { class: 'user-presets' });
    if (!cfg.userPresets.length) {
      list.appendChild(el('div', { class: 'up-empty', text: 'No presets yet. Adjust the colors below and press “Save Current Colors”.' }));
    }
    cfg.userPresets.forEach((p) => {
      const swatch = el('div', { class: 'up-swatch' });
      swatch.style.background = `linear-gradient(90deg, ${(p.colors || []).join(',')})`;
      swatch.title = 'Apply';
      swatch.addEventListener('click', () => actions.applyUserPreset(p.id));

      const nameInput = el('input', {
        type: 'text', class: 'up-name', value: p.name || 'Preset',
        onchange: (e) => { p.name = e.target.value.trim() || 'Preset'; push(true); },
      });

      const applyBtn = el('button', { class: 'btn ghost small', text: 'Apply', onclick: () => actions.applyUserPreset(p.id) });
      const updateBtn = el('button', { class: 'btn ghost small', icon: 'refresh', text: 'Update', title: 'Update with current colors', onclick: () => actions.updateUserPreset(p.id) });
      const delBtn = el('button', { class: 'btn ghost small danger', icon: 'trash', title: 'Delete', onclick: () => actions.deleteUserPreset(p.id) });

      const row = el('div', { class: 'up-item' }, [
        dragHandle('Reorder preset'),
        swatch,
        el('div', { class: 'up-main' }, [nameInput, el('div', { class: 'up-actions' }, [applyBtn, updateBtn, delBtn])]),
      ]);
      list.appendChild(row);
    });
    // Sorting by drag-and-drop or arrow keys
    sortableList(list, () => cfg.userPresets, '.up-item', () => { push(true); render(); });
    wrap.appendChild(list);

    const saveBtn = el('button', { class: 'btn ghost small', icon: 'save', text: 'Save Current Colors', onclick: () => actions.saveCurrentPreset() });
    const expBtn = el('button', { class: 'btn ghost small', icon: 'export', text: 'Export', onclick: () => actions.exportPresets() });
    const impBtn = el('button', { class: 'btn ghost small', icon: 'import', text: 'Import', onclick: () => actions.importPresets() });
    const bar = el('div', { class: 'up-toolbar' }, [saveBtn, expBtn, impBtn]);
    wrap.appendChild(bar);
    return wrap;
  }

  // --- Import/export background settings ---
  function bgIoCtrl() {
    const expBtn = el('button', { class: 'btn ghost small', icon: 'export', text: 'Export Background', onclick: () => actions.exportBackground() });
    const impBtn = el('button', { class: 'btn ghost small', icon: 'import', text: 'Import Background', onclick: () => actions.importBackground() });
    return el('div', { class: 'ctrl' }, [
      el('label', { class: 'lbl', text: 'Background Settings (file)' }),
      el('div', { class: 'up-toolbar' }, [expBtn, impBtn]),
    ]);
  }

  // --- Language selector (from old modal Settings window) ---
  function languageCtrl() {
    const saved = window.SVI18n?.language(localStorage.getItem('sv-language')) || 'ru';
    const sel = el('select', {
      onchange: (e) => {
        const value = e.target.value;
        if (value === 'auto') localStorage.removeItem('sv-language');
        else localStorage.setItem('sv-language', value);
        window.location.reload();
      },
    });
    [
      ['ru', 'Russian'],
      ['en', 'English'],
    ].forEach(([v, t]) => {
      const o = el('option', { value: v, text: tr(t) });
      if (v === (['ru', 'en'].includes(saved) ? saved : 'ru')) o.selected = true;
      sel.appendChild(o);
    });
    /* Group header already says Dil — avoid a second Dil label. */
    return el('div', { class: 'ctrl' }, [
      sel,
      el('div', { class: 'studio-note dim-hint', text: tr('Changing the language reloads the application.'), style: 'margin-top:4px;' }),
    ]);
  }

  // --- Extended ranges (localStorage; no cfg path) ---
  function extendedRangeCtrl() {
    const input = el('input', {
      type: 'checkbox',
      onchange: (e) => {
        extendedRange = e.target.checked;
        localStorage.setItem('sv-extended-range', extendedRange ? '1' : '0');
        render();
      },
    });
    input.checked = !!extendedRange;
    return el('div', { class: 'ctrl' }, [
      el('div', { class: 'row' }, [
        el('label', { class: 'lbl', text: tr('Extended Setting Ranges') }),
        el('label', { class: 'switch' }, [input, el('span', { class: 'track' })]),
      ]),
      el('div', {
        class: 'studio-note dim-hint',
        text: tr('Raises the upper limit of the sliders 5×, letting you enter values far above the normal range. Extreme values may reduce performance.'),
        style: 'margin-top:4px;',
      }),
    ]);
  }

  // --- Import/export all settings (except color templates) ---
  function settingsIoCtrl() {
    const expBtn = el('button', { class: 'btn ghost small', icon: 'export', text: 'Export All Settings', onclick: () => actions.exportAllSettings() });
    const impBtn = el('button', { class: 'btn ghost small', icon: 'import', text: 'Import Settings', onclick: () => actions.importAllSettings() });
    return el('div', { class: 'ctrl settings-io-panel' }, [
      el('div', { class: 'settings-io-note', text: 'Saves audio, appearance, Dynamic Lighting, performance, logo, visual objects, and video export settings to a JSON file. Your color presets and scenes are excluded and preserved during import; they have their own export buttons.' }),
      el('div', { class: 'up-toolbar' }, [expBtn, impBtn]),
    ]);
  }

  // --- Scenes (snapshot of entire view) ---
  // A scene carries only "view" fields; audio device, screen, performance
  // and export settings are scene independent.
  const SCENE_KEYS = [
    'background', 'visualizer', 'layers', 'layerStack', 'layerGroups', 'crossfade',
    'geometry', 'postfx', 'logo', 'images', 'media', 'text', 'modulation',
    'transition', 'custom', 'milkdrop', 'feedback',
  ];

  /* The thumbnail is a strip of color: the background colors of the scene are
     not square. When the stack is open, it draws the background LAYER that first appears on the screen;
     In the past, the general background was read and different layered scenes were read the same
     He was taking the strip. */
  function sceneBackground(data) {
    const L = window.SVLayers;
    if (data && L && L.stackOn && L.firstLayerIndex && L.layerConfig && L.stackOn(data)) {
      const i = L.firstLayerIndex(data, 'background');
      if (i >= 0) {
        try { return L.layerConfig(data, data.layers[i]).background; } catch (e) { /* missing scene data */ }
      }
    }
    return data && data.background;
  }

  function sceneGradient(scene) {
    const bg = sceneBackground(scene && scene.data);
    if (!bg) return 'linear-gradient(135deg,#2a1f2e,#161013)';
    if (bg.type === 'solid') return bg.solidColor || '#08080f';
    const cols = (bg.gradient && bg.gradient.colors) || [];
    if (!cols.length) return 'linear-gradient(135deg,#2a1f2e,#161013)';
    return 'linear-gradient(135deg,' + cols.join(',') + ')';
  }

  function sceneSummary(scene) {
    const d = (scene && scene.data) || {};
    const parts = [];
    if (d.layerStack && d.layerStack.enabled && Array.isArray(d.layers) && d.layers.length) {
      parts.push(d.layers.length + ' ' + (d.layers.length === 1 ? tr('Layer') : tr('Layers')));
    } else {
      const type = (d.visualizer && d.visualizer.type) || 'none';
      parts.push(MC().label('visualizer', type));
    }
    if (d.logo && d.logo.enabled) parts.push('Logo');
    if (d.images && d.images.enabled && (d.images.items || []).length) parts.push('Objects');
    if (d.media && d.media.enabled) parts.push('Media');
    if (d.text && d.text.enabled && d.text.content) parts.push('Text');
    return parts.map(tr).join(' · ');
  }

  function scenesCtrl() {
    ensureScenes();
    const list = el('div', { class: 'user-presets' });
    if (!cfg.scenes.length) {
      list.appendChild(
        el('div', {
          class: 'up-empty',
          text: 'No scenes yet. Set up a look you like and press “Save Current Look”; you can return to it with one click later.',
        })
      );
    }
    cfg.scenes.forEach((sc) => {
      const swatch = el('div', {
        class: 'up-swatch',
        title: 'Apply this scene',
        style: 'background:' + sceneGradient(sc),
        onclick: () => actions.applyScene(sc.id),
      });
      const name = el('input', {
        class: 'up-name', type: 'text', value: (sc.name || tr('Scene')), title: tr('Scene name'),
      });
      name.addEventListener('change', () => actions.renameScene(sc.id, name.value));
      const applyBtn = el('button', { class: 'btn small', text: 'Apply', onclick: () => actions.applyScene(sc.id) });
      const updBtn = el('button', { class: 'btn ghost small', icon: 'refresh', text: 'Update', title: 'Update with current view', onclick: () => actions.updateScene(sc.id) });
      const delBtn = el('button', { class: 'btn ghost small danger', icon: 'trash', title: 'Delete', onclick: () => actions.deleteScene(sc.id) });
      list.appendChild(
        el('div', { class: 'up-item' + (sc.id === activeSceneId ? ' active' : '') }, [
          dragHandle('Move scene'),
          swatch,
          el('div', { class: 'up-main' }, [
            name,
            el('div', { class: 'scene-meta', text: sceneSummary(sc) }),
            el('div', { class: 'up-actions' }, [applyBtn, updBtn, delBtn]),
          ]),
        ])
      );
    });
    // The scene list in the library can also be sorted like in the dock
    sortableList(list, ensureScenes, '.up-item', () => { push(true); render(); renderScenes(); });

    const toolbar = el('div', { class: 'up-toolbar' }, [
      el('button', { class: 'btn small', icon: 'save', text: 'Save Current View', onclick: () => actions.saveScene() }),
      el('button', { class: 'btn ghost small', icon: 'export', text: 'Export', onclick: () => actions.exportScenes() }),
      el('button', { class: 'btn ghost small', icon: 'import', text: 'Import', onclick: () => actions.importScenes() }),
    ]);

    return el('div', { class: 'ctrl' }, [list, toolbar]);
  }

  // --- Display selector (shows the same list within the card as in the top bar) ---
  function displayPickerCtrl() {
    const wrap = el('div', { class: 'ctrl' });
    const list = el('div', { class: 'source-list' });
    displays.forEach((d) => {
      const box = el('input', {
        type: 'checkbox',
        onchange: (e) => {
          if (e.target.checked) {
            if (selectedDisplayIds.indexOf(d.id) === -1) selectedDisplayIds.push(d.id);
          } else {
            selectedDisplayIds = selectedDisplayIds.filter((x) => x !== d.id);
          }
          // User's choice: if all boxes are cleared, the empty list remains empty
          cfg.display = cfg.display || {};
          cfg.display.chosen = true;
          syncSelectedDisplays();
          push(false);
          renderDisplays();
          render();
          if (visOpen) window.api.openVisualizer(selectedDisplayIds);
        },
      });
      box.checked = selectedDisplayIds.indexOf(d.id) >= 0;
      const row = el('label', { class: 'source-item' }, [
        box,
        el('span', { class: 'source-icon', icon: 'monitor' }),
        el('span', { class: 'source-name', translate: 'no', text: `${d.label} — ${d.size.width}×${d.size.height}` }),
      ]);
      list.appendChild(row);
    });
    wrap.appendChild(list);
    wrap.appendChild(
      el('div', { class: 'settings-io-note', style: 'margin-top:10px', text: 'A separate full-screen visualization opens on each display you select. ESC closes them all.' })
    );
    return wrap;
  }

  // --- Additional visual objects/particles manager ---
  const MOTION_OPTS = [
    { value: 'static', label: 'Static' },
    { value: 'float', label: 'Float' },
    { value: 'orbit', label: 'Orbit' },
    { value: 'swirl', label: 'Vortex' },
    { value: 'scatter', label: 'Scatter (audio)' },
    { value: 'rise', label: 'Rise' },
    { value: 'fall', label: 'Fall' },
  ];
  const BLEND_OPTS = [
    { value: 'normal', label: 'Normal' },
    { value: 'screen', label: 'Screen (bright)' },
    { value: 'add', label: 'Add (glow)' },
  ];
  const LAYER_OPTS = [
    { value: 'front', label: 'Front' },
    { value: 'back', label: 'Back' },
  ];

  function imagesCtrl() {
    if (!cfg.images) cfg.images = { enabled: false, items: [] };
    if (!Array.isArray(cfg.images.items)) cfg.images.items = [];
    const wrap = el('div', {});

    const items = cfg.images.items;
    if (!items.length) {
      wrap.appendChild(el('div', { class: 'up-empty', text: 'Use the button below to add an image. Multiple copies (particles) of each image move and scatter across the scene.' }));
    }

    items.forEach((it, idx) => {
      const base = 'images.items.' + idx + '.';
      const thumb = el('img', { class: 'img-thumb' });
      if (it.src) thumb.src = it.src;

      const nameInput = el('input', {
        type: 'text', class: 'up-name', value: it.name || 'Image',
        onchange: (e) => { it.name = e.target.value.trim() || 'Image'; push(true); },
      });
      const delBtn = el('button', { class: 'btn ghost small danger', icon: 'trash', text: 'Remove', onclick: () => actions.removeImage(it.id) });
      const replaceBtn = el('button', { class: 'btn ghost small', icon: 'image', text: 'Replace', onclick: () => actions.replaceImage(it.id) });

      const head = el('div', { class: 'img-head' }, [
        thumb,
        el('div', { class: 'img-headmain' }, [nameInput, el('div', { class: 'up-actions' }, [replaceBtn, delBtn])]),
      ]);

      const body = el('div', { class: 'img-body' });
      const add = (c) => { const e = buildControl(c); if (e) body.appendChild(e); };
      add({ type: 'select', path: base + 'motion', label: 'Movement', options: MOTION_OPTS, rebuild: false });
      add({ type: 'slider', path: base + 'count', label: 'Copy Count', min: 1, max: 200, step: 1 });
      add({ type: 'slider', path: base + 'size', label: 'Size', min: 0.01, max: 0.4, step: 0.005, percent: true });
      add({ type: 'slider', path: base + 'sizeVar', label: 'Size Variation', min: 0, max: 0.95, step: 0.05, percent: true });
      add({ type: 'slider', path: base + 'opacity', label: 'Opacity', min: 0, max: 1, step: 0.02, percent: true });
      add({ type: 'slider', path: base + 'spread', label: 'Spread / Area', min: 0, max: 2, step: 0.05 });
      add({ type: 'slider', path: base + 'speed', label: 'Speed', min: 0, max: 2, step: 0.05 });
      add({ type: 'slider', path: base + 'spin', label: 'Rotation', min: 0, max: 2, step: 0.05 });
      add({ type: 'slider', path: base + 'audioSize', label: 'Audio → Size', min: 0, max: 2, step: 0.05 });
      add({ type: 'slider', path: base + 'audioSpeed', label: 'Audio → Speed', min: 0, max: 2, step: 0.05 });
      add({ type: 'slider', path: base + 'audioOpacity', label: 'Audio → Opacity', min: 0, max: 2, step: 0.05 });
      add({ type: 'slider', path: base + 'glow', label: 'Glow', min: 0, max: 1, step: 0.02, percent: true });
      add({ type: 'slider', path: base + 'cornerRadius', label: 'Corner / Oval', min: 0, max: 0.5, step: 0.01, percent: true });
      add({ type: 'select', path: base + 'blend', label: 'Blend', options: BLEND_OPTS });
      add({ type: 'select', path: base + 'layer', label: 'Layer', options: LAYER_OPTS });
      add({ type: 'toggle', path: base + 'noOverlap', label: 'Prevent Overlap', rebuild: false });
      add({ type: 'slider', path: base + 'minDist', label: 'Minimum Distance (size multiplier)', min: 0.5, max: 3.0, step: 0.05 });

      wrap.appendChild(el('div', { class: 'img-card' }, [head, body]));
    });

    const addBtn = el('button', { class: 'btn ghost small', icon: 'plus', text: 'Add Image', onclick: () => actions.addImage() });
    wrap.appendChild(el('div', { class: 'up-toolbar' }, [addBtn]));
    return el('div', { class: 'ctrl' }, [wrap]);
  }

  function logoFileCtrl() {
    /* macOS/Linux cannot read album art. The registered auto/track goes down to the custom image here. */
    if (!isWindows() && cfg.logo && cfg.logo.source !== 'manual') cfg.logo.source = 'manual';
    const fileInput = el('input', { type: 'file', accept: 'image/*' });
    fileInput.style.display = 'none';
    fileInput.addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async () => {
        if (!(await imageOk(reader.result))) return;
        cfg.logo.src = reader.result;
        cfg.logo.libraryId = '';
        cfg.logo.kind = (file.type === 'image/gif' || /\.gif$/i.test(file.name || '')) ? 'gif' : 'image';
        push(true);
        preview.src = reader.result;
        preview.style.display = 'block';
        render();
      };
      reader.readAsDataURL(file);
    });
    const btn = el('label', { class: 'filebtn', icon: 'image', text: 'Choose Image / Logo' });
    btn.appendChild(fileInput);
    btn.addEventListener('click', () => fileInput.click());

    const removeBtn = el('button', {
      class: 'btn ghost small', text: 'Remove',
      onclick: () => {
        cfg.logo.src = null;
        cfg.logo.libraryId = '';
        cfg.logo.kind = '';
        push(true);
        preview.style.display = 'none';
        render();
      },
    });
    removeBtn.style.marginLeft = '8px';

    const mode = isWindows() ? (cfg.logo.source || 'auto') : 'manual';
    if (mode === 'track') {
      const live = (window.SVNowLive && window.SVNowLive.state && window.SVNowLive.state.has) ? window.SVNowLive.state : null;
      const note = el('div', {
        class: 'studio-note dim-hint',
        text: 'Only the album cover/artwork of the playing track is shown. Automatically activates when a song plays while the lyrics / now-playing system is active.',
      });
      const kids = [note];
      if (live && live.artwork) {
        const livePre = el('img', { class: 'logo-preview', src: live.artwork, style: 'display: block;' });
        kids.push(livePre);
      }
      return el('div', { class: 'ctrl' }, kids);
    }

    const preview = el('img', { class: 'logo-preview' });
    const previewSrc = cfg.logo.src || (cfg.logo.libraryId && window.SVGif && window.SVGif.libraryUrl(cfg.logo.libraryId));
    if (previewSrc) {
      preview.src = previewSrc;
      preview.style.display = 'block';
    }
    const hintText = mode === 'auto'
      ? 'Auto mode: Displayed if playing track has cover art; if nothing is playing or no cover art, this custom image is shown.'
      : 'Custom image mode: This custom image is always shown even if a track is playing.';
    const hint = el('div', { class: 'studio-note dim-hint', style: 'margin-top: 6px;', text: hintText });

    return el('div', { class: 'ctrl' }, [
      el('div', { class: 'row' }, [btn, removeBtn]),
      preview,
      hint,
    ]);
  }

  /* Playing track cover: Replacement for automatic cover on Windows, single source on other platforms. */
  function npCoverFileCtrl() {
    const C = cfg.nowplaying || (cfg.nowplaying = {});
    C.manual = C.manual || {};
    if (!isWindows()) C.coverSource = 'manual';
    const fileInput = el('input', { type: 'file', accept: 'image/*' });
    fileInput.style.display = 'none';
    fileInput.addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async () => {
        if (!(await imageOk(reader.result))) return;
        C.manual.artwork = reader.result;
        push(true);
        render();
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
        push(true);
        render();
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

  function isGifLogo(lg) {
    if (!lg) return false;
    if (window.SVGif && window.SVGif.isAnimatedLogo) return window.SVGif.isAnimatedLogo(lg, lg.src);
    return lg.kind === 'gif' || /^data:image\/gif/i.test(lg.src || '') || /\.gif(?:$|\?)/i.test(lg.src || '');
  }

  function logoLibraryCtrl() {
    if (!window.SVLogoLibUi) return el('div');
    return window.SVLogoLibUi.mount({
      selectedId: (cfg.logo && cfg.logo.libraryId) || '',
      onPick: (it) => {
        const wasGif = isGifLogo(cfg.logo);
        cfg.logo.libraryId = it.id;
        cfg.logo.src = null;
        cfg.logo.kind = it.kind || '';
        cfg.logo.enabled = true;
        if (window.SVLogoRuntime && window.SVLogoRuntime.warm) window.SVLogoRuntime.warm(it.id);
        push(true);
        const url = (window.SVLogoRuntime && window.SVLogoRuntime.urlFor(it.id))
          || (window.SVGif && window.SVGif.libraryUrl(it.id));
        if (url) {
          document.querySelectorAll('.logo-preview, .layer-preview').forEach((img) => {
            img.src = url;
            img.style.display = 'block';
          });
        }
        /* Preview + refresh panel for GIF controls. Library thumbs
           Since it comes from the blob cache, remounting will not cause a freeze. */
        render();
      },
      onRemove: (it) => {
        if (!cfg.logo || cfg.logo.libraryId !== it.id) return;
        cfg.logo.libraryId = '';
        if (!cfg.logo.src) cfg.logo.kind = '';
        push(true);
        render();
      },
    });
  }


  function updateFloatingToggles() {
    document.querySelectorAll('[data-sv-floating-toggle]').forEach((box) => {
      box.checked = !!floatingOpen;
    });
  }

  function floatingToggleCtrl() {
    const box = el('input', {
      type: 'checkbox',
      onchange: async (e) => {
        const want = !!e.target.checked;
        if (want === floatingOpen) return;
        try {
          const r = await window.api.toggleFloating();
          if(r?.ok===false)throw new Error(r.message||r.code);
          floatingOpen = !!(r && r.open);
        } catch(err) {
          floatingOpen = false;
          svToast('Не удалось открыть плавающее окно: '+String(err.message||err),'err');
        }
        updateFloatingToggles();
        /* The size/vertex tools are only meaningful when on; refresh the card. */
        render();
      },
    });
    box.checked = !!floatingOpen;
    box.setAttribute('data-sv-floating-toggle', '1');
    return el('div', { class: 'ctrl' }, [
      el('div', { class: 'row' }, [
        el('label', { class: 'lbl', text: 'Floating window (PiP)' }),
        el('label', { class: 'switch' }, [box, el('span', { class: 'track' })]),
      ]),
      el('div', {
        class: 'settings-io-note',
        style: 'margin-top:6px',
        text: 'A small visualizer independent of the displays. If you close the window elsewhere, this switch turns off right away.',
      }),
    ]);
  }

  function floatingToolsCtrl() {
    const chip = (label, fn, icon, title) => el('button', {
      class: 'btn ghost small',
      type: 'button',
      text: icon ? '' : label,
      icon,
      title,
      onclick: fn,
    });
    return el('div', { class: 'ctrl' }, [
      el('div', { class: 'lbl', text: tr('Size and corner') }),
      el('div', { class: 'float-tools' }, [
        chip('S', () => actions.floatingSizeS()),
        chip('M', () => actions.floatingSizeM()),
        chip('L', () => actions.floatingSizeL()),
      ]),
      el('div', { class: 'float-tools' }, [
        chip('', () => actions.floatingSnapTl(), 'corner-tl', 'Top-left corner'),
        chip('', () => actions.floatingSnapTr(), 'corner-tr', 'Top-right corner'),
        chip('', () => actions.floatingSnapBl(), 'corner-bl', 'Bottom-left corner'),
        chip('', () => actions.floatingSnapBr(), 'corner-br', 'Bottom-right corner'),
      ]),
    ]);
  }

  function xyCtrl() {
    const mk = (axis, label) =>
      sliderCtrl({ path: 'logo.' + axis, label, min: 0, max: 1, step: 0.01, percent: true });
    const auto = el('button', {
      class: 'btn ghost small', icon: 'target', text: 'Auto Center',
      onclick: () => {
        cfg.logo.x = 0.5;
        cfg.logo.y = 0.5;
        push(true);
        render();
      },
    });
    auto.style.marginTop = '6px';
    return el('div', {}, [mk('x', 'Horizontal Position'), mk('y', 'Vertical Position'), auto]);
  }
  function multisourceCtrl(def) {
    const checkboxes = new Map();
    const AA = window.SVAppAudio;

    /* Resources are of two types: device name (text) and application target (object).
       They are both in the same list because the mix is already multi-source
       Supports — “Spotify + microphone” a single selection set. */
    const keyOf = (s) => (AA && AA.isAppSource(s)
      ? 'app:' + AA.baseName(s.match)
      : String(s));

    function getCur() {
      const v = getPath(cfg, def.path);
      return Array.isArray(v) ? v : (v ? [v] : ['default']);
    }

    function appMode() {
      const cur = getCur().filter((s) => AA && AA.isAppSource(s));
      return cur.length && cur[0].mode === 'exclude' ? 'exclude' : 'include';
    }

    function toggle(entry) {
      const key = keyOf(entry);
      let arr = getCur().slice();
      if (arr.some((s) => keyOf(s) === key)) {
        arr = arr.filter((s) => keyOf(s) !== key);
      } else {
        const add = AA && AA.isAppSource(entry)
          ? Object.assign({}, entry, { mode: appMode() })
          : entry;
        /* Exclusion limited to single app (see shared/app-audio.js):
           two streams of exclusion carry each other's voice and when mixed
           that sound counted twice. */
        if (AA && AA.isAppSource(add) && add.mode === 'exclude') {
          arr = arr.filter((s) => !(AA && AA.isAppSource(s)));
        }
        arr.push(add);
      }
      if (arr.length === 0) arr = ['default']; // at least one source is always selected
      setPath(cfg, def.path, arr);
      push(true);
      render();
    }

    function setAppMode(mode) {
      let arr = getCur().slice();
      const apps = arr.filter((s) => AA && AA.isAppSource(s));
      arr = arr.filter((s) => !(AA && AA.isAppSource(s)));
      const kept = mode === 'exclude' ? apps.slice(0, 1) : apps;
      for (const a of kept) arr.push(Object.assign({}, a, { mode }));
      if (arr.length === 0) arr = ['default'];
      setPath(cfg, def.path, arr);
      push(true);
      render();
    }

    function updateChecks() {
      const cur = getCur().map(keyOf);
      checkboxes.forEach((cb, k) => { cb.checked = cur.includes(k); });
    }

    function makeRow(entry, icon, label, extra) {
      const cb = el('input', { type: 'checkbox' });
      checkboxes.set(keyOf(entry), cb);
      cb.addEventListener('change', () => toggle(entry));
      const kids = [
        cb,
        el('span', { class: 'source-icon', icon }),
        el('span', { class: 'source-name', translate: 'no', text: typeof entry === 'string' ? tr(label) : label }),
      ];
      if (extra) kids.push(el('span', { class: 'source-note', text: extra }));
      return el('label', { class: 'source-item' }, kids);
    }

    const devices = typeof def.devices === 'function' ? def.devices() : (def.devices || []);
    const rows = [makeRow('default', 'speaker', 'Default Output (Active Speaker)')];
    devices.forEach((d) => {
      const icon = d.kind === 'input' ? 'mic' : 'speaker';
      const suffix = d.isDefault ? ' (' + tr('default') + ')' : '';
      rows.push(makeRow(d.name, icon, d.name + suffix));
    });
    const kids = [
      el('label', { class: 'lbl', text: def.label }),
      el('div', { class: 'source-list' }, rows),
    ];

    // --------------------------------------------- per-application capture
    const apps = typeof def.apps === 'function' ? def.apps() : (def.apps || []);
    const status = typeof def.appStatus === 'function' ? def.appStatus() : null;
    const selectedApps = getCur().filter((s) => AA && AA.isAppSource(s));

    kids.push(el('label', { class: 'lbl', text: 'Application Audio' }));
    if (!AA || (status && status.available === false)) {
      kids.push(el('div', { class: 'studio-note dim-hint',
        text: (status && status.message) || 'Per-application audio capture is unavailable.' }));
    } else {
      const appRows = [];
      const shown = new Set();
      for (const a of apps) {
        shown.add(AA.baseName(a.match));
        appRows.push(makeRow(
          { kind: 'app', match: a.match, label: a.label },
          a.audible ? 'music' : 'mute',
          a.label,
          a.count > 1 ? a.count + ' processes' : ''
        ));
      }
      /* The application that is selected but not currently running should NOT be dropped from the list; otherwise
         the user loses his choice and cannot see why he lost. capture
         The side connects automatically when the application is opened. */
      for (const s of selectedApps) {
        if (shown.has(AA.baseName(s.match))) continue;
        appRows.push(makeRow(
          { kind: 'app', match: s.match, label: s.label },
          'pause', s.label || s.match, 'not running'
        ));
      }
      if (!appRows.length) {
        kids.push(el('div', { class: 'studio-note dim-hint',
          text: 'No application is playing audio right now. Start something and press Refresh Devices.' }));
      } else {
        kids.push(el('div', { class: 'source-list' }, appRows));
      }

      if (selectedApps.length) {
        const mode = appMode();
        const seg = el('div', { class: 'segment' });
        for (const opt of [['include', 'Selected Only'], ['exclude', 'Except Selected']]) {
          const b = el('button', {
            class: mode === opt[0] ? 'active' : '', type: 'button', text: tr(opt[1]),
          });
          b.addEventListener('click', () => setAppMode(opt[0]));
          seg.appendChild(b);
        }
        kids.push(el('div', { class: 'ctrl' }, [
          el('label', { class: 'lbl', text: 'Application Mode' }), seg,
        ]));
        if (mode === 'exclude') {
          kids.push(el('div', { class: 'studio-note dim-hint',
            text: 'Everything on the system is captured except the selected application. Only one application can be selected in this mode.' }));
        }
      }
    }

    updateChecks();
    return el('div', { class: 'ctrl' }, kids);
  }

  // --- Video export: audio file chooser ---
  function audioFileCtrl() {
    const name = el('div', {
      class: 'export-filename',
      id: 'exportAudioName',
      text: exportAudioName || tr('No file selected yet'),
    });
    const btn = el('label', { class: 'filebtn', icon: 'music', text: 'Choose Audio File (MP3 / WAV / FLAC)' });
    btn.addEventListener('click', async () => {
      if (exporting) return;
      const p = await window.api.pickExportAudio();
      if (p) {
        exportAudioPath = p.id;
        exportAudioName = p.name;
        name.setAttribute('translate', 'no');
        name.textContent = exportAudioName;
      }
    });
    return el('div', { class: 'ctrl' }, [btn, name]);
  }

  // --- Video export: run button + progress ---
  function exportPanelCtrl() {
    const runBtn = el('button', {
      class: 'btn primary', id: 'exportRunBtn', icon: 'clapper', text: 'Export Video',
      onclick: () => actions.runExport(),
    });
    const cancelBtn = el('button', {
      class: 'btn ghost small', id: 'exportCancelBtn', icon: 'stop', text: 'Cancel',
      onclick: () => window.api.cancelExport(),
    });
    cancelBtn.style.display = exporting ? 'inline-flex' : 'none';
    cancelBtn.style.marginLeft = '8px';
    runBtn.disabled = exporting;

    const fill = el('i', { id: 'exportProgressFill' });
    fill.style.width = (exporting ? exportPct : 0) + '%';
    const bar = el('div', { class: 'export-progress', id: 'exportProgressBar' }, [fill]);
    bar.style.display = exporting ? 'block' : 'none';

    const status = el('div', { class: 'export-status', id: 'exportStatus' });
    if (exportStatusText) {
      status.className = 'export-status' + (exportStatusCls ? ' ' + exportStatusCls : '');
      if (window.SVIcons) window.SVIcons.set(status, exportStatusIcon || '', exportStatusText);
      else status.textContent = exportStatusText;
    }

    return el('div', { class: 'ctrl' }, [
      el('div', { class: 'row' }, [runBtn, cancelBtn]),
      bar,
      status,
      el('details',{id:'exportErrorDetails',hidden:!exportStatusDetail},[el('summary',{text:'Технические подробности'}),el('pre',{id:'exportErrorText',text:exportStatusDetail,translate:'no'})]),
    ]);
  }

  // --------------------------------------------------------------------------


  // --- Dynamic/Event Based Color Theme Control (Windows SMTC) ---
  let lastDynamicTrackKey = '';
  let lastDynamicArtwork = '';
  let dynamicArtworkWaitTimer = null;
  let pendingDynamicTrackState = null;

  function clearDynamicArtworkTimer() {
    if (dynamicArtworkWaitTimer) {
      clearTimeout(dynamicArtworkWaitTimer);
      dynamicArtworkWaitTimer = null;
    }
    pendingDynamicTrackState = null;
  }

  function syncDynamicThemePreview(st) {
    if (typeof document === 'undefined') return;
    const live = (st && st.has) ? st : ((window.SVNowLive && window.SVNowLive.state && window.SVNowLive.state.has) ? window.SVNowLive.state : null);
    const panel = document.querySelector('.dynamic-theme-panel');
    if (!panel) return;
    const statusRow = panel.querySelector('.dynamic-theme-status-row');
    if (!statusRow) return;
    const statusInfo = panel.querySelector('.dynamic-theme-status-info');
    if (statusInfo) {
      statusInfo.innerHTML = '';
      if (live && live.title) {
        statusInfo.appendChild(el('div', { class: 'np-live', style: 'font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;', icon: 'music', text: `${live.title} — ${live.artist || ''}` }));
        statusInfo.appendChild(el('div', { class: 'dim-hint', style: 'margin-top: 2px;', icon: live.artwork ? 'image' : 'info', text: live.artwork ? tr('Album artwork detected') : tr('No album artwork (track info available)') }));
      } else {
        statusInfo.appendChild(el('div', { style: 'font-weight: 600;', icon: 'music', text: tr('Windows Media Session Ready') }));
        statusInfo.appendChild(el('div', { class: 'dim-hint', style: 'margin-top: 2px;', text: tr('Colors update automatically when music plays (Spotify, Apple Music, YouTube, etc.).') }));
      }
    }
    let artThumb = statusRow.querySelector('.dynamic-theme-art-thumb');
    if (live && live.artwork) {
      if (!artThumb) {
        artThumb = el('img', {
          class: 'dynamic-theme-art-thumb',
          src: live.artwork,
          style: 'width: 42px; height: 42px; border-radius: 7px; object-fit: cover; border: 1px solid var(--line); flex-shrink: 0;',
          title: tr('Playing Track Artwork'),
        });
        statusRow.appendChild(artThumb);
      } else {
        artThumb.src = live.artwork;
      }
    } else if (artThumb) {
      artThumb.remove();
    }
  }

  function applyResolvedTheme(res, isManual) {
    if (!res || !res.colors || !res.colors.length) return;
    const dt = cfg.dynamicTheme || {};

    if (dt.applyToBackground !== false && cfg.background && cfg.background.gradient) {
      cfg.background.gradient.colors = res.colors.slice(0, 5);
      /* sync live theme into background layers */
      if (cfg.layerStack && cfg.layerStack.enabled && Array.isArray(cfg.layers)) {
        cfg.layers.forEach((ly) => {
          if (!ly || ly.kind !== 'background') return;
          const bg = (ly.settings = ly.settings || {}).background = (ly.settings.background || {});
          const mode = bg.colorMode || cfg.background.colorMode || 'theme';
          if (mode !== 'theme') return;
          bg.colorMode = 'theme';
          bg.gradient = bg.gradient || {};
          bg.gradient.colors = res.colors.slice(0, 5);
        });
      }
    }
    if (dt.applyToVisualizer !== false && cfg.visualizer) {
      const visMode = cfg.visualizer.colorMode || (cfg.visualizer.rainbow ? 'rainbow' : 'custom');
      /* Song cover/dynamic theme with custom or rainbow selected
         the visualizer should not overwhelm its color; It is updated only if it is in color theme mode. */
      if (visMode === 'theme') {
        cfg.visualizer.color = res.color || res.colors[2] || '#3aa6ff';
        cfg.visualizer.color2 = res.color2 || res.colors[4] || '#d24bff';
      }
      /* sync live theme into visualizer layers */
      if (cfg.layerStack && cfg.layerStack.enabled && Array.isArray(cfg.layers)) {
        cfg.layers.forEach((ly) => {
          if (!ly || ly.kind !== 'visualizer') return;
          const vs = (ly.settings = ly.settings || {}).visualizer = (ly.settings.visualizer || {});
          const mode = vs.colorMode || (vs.rainbow !== undefined ? (vs.rainbow ? 'rainbow' : 'custom') : (cfg.visualizer.colorMode || 'theme'));
          if (mode !== 'theme') return;
          vs.color = res.color || res.colors[2] || '#3aa6ff';
          vs.color2 = res.color2 || res.colors[4] || '#d24bff';
        });
        /* If the mode of the first visualizer layer in the stack is 'theme', keep it synchronized with setEffective as well */
        if (window.SVLayers && window.SVLayers.setEffective) {
          const firstIdx = window.SVLayers.firstLayerIndex ? window.SVLayers.firstLayerIndex(cfg, 'visualizer') : -1;
          const firstLy = firstIdx >= 0 ? cfg.layers[firstIdx] : null;
          const firstVs = firstLy && firstLy.settings && firstLy.settings.visualizer;
          const firstMode = (firstVs && (firstVs.colorMode || (firstVs.rainbow !== undefined ? (firstVs.rainbow ? 'rainbow' : 'custom') : null))) || cfg.visualizer.colorMode || 'theme';
          if (firstMode === 'theme') {
            window.SVLayers.setEffective(cfg, 'visualizer.color', cfg.visualizer.color);
            window.SVLayers.setEffective(cfg, 'visualizer.color2', cfg.visualizer.color2);
          }
        }
      }
    }
    if (res.nextCycleIdx !== undefined) {
      dt._cycleIdx = res.nextCycleIdx;
    }
    push(true);

    if (isManual) {
      render();
    } else {
      const bar = document.querySelector('.dynamic-theme-swatch');
      if (bar) {
        bar.style.background = `linear-gradient(90deg, ${res.colors.slice(0, 5).join(',')})`;
      }
      if (typeof syncDynamicThemePreview === 'function') {
        syncDynamicThemePreview(window.SVNowLive && window.SVNowLive.state);
      }
    }
  }

  function resolveAndApplyDynamicTheme(st, expectedTrackKey) {
    if (!window.SV || !window.SV.AdaptiveTheme) return;
    const presets = (window.SV.GRADIENT_PRESETS || []).concat(cfg.userPresets || []);

    window.SV.AdaptiveTheme.resolveDynamicTheme(st, cfg.dynamicTheme, presets, (res) => {
      // If a song is switched to another song during asynchronous image analysis, do not apply the colors of the old song
      if (expectedTrackKey && expectedTrackKey !== lastDynamicTrackKey) return;
      if (res && res.colors) {
        applyResolvedTheme(res, false);
      }
    });
  }

  function applyDynamicThemeNow() {
    clearDynamicArtworkTimer();
    if (!window.SV_PLATFORM || !window.SV_PLATFORM.isWindows) {
      svToast(tr('The dynamic color theme is only available on Windows.'), 'warn');
      return;
    }
    if (!window.SV || !window.SV.AdaptiveTheme) return;
    const dt = cfg.dynamicTheme;
    if (!dt) return;
    const live = (window.SVNowLive && window.SVNowLive.state) ? window.SVNowLive.state : null;
    const presets = (window.SV.GRADIENT_PRESETS || []).concat(cfg.userPresets || []);

    window.SV.AdaptiveTheme.resolveDynamicTheme(live, dt, presets, (res) => {
      if (!res || !res.colors) {
        svToast(tr('No applicable color theme found.'), 'warn');
        return;
      }
      applyResolvedTheme(res, true);
      const modeLabel = res.modeUsed === 'artwork' ? tr('Album Artwork') : (res.style || res.track || tr('Success'));
      svToast(tr('Dynamic color theme applied: ') + modeLabel, 'ok');
    });
  }

  function handleDynamicThemeTrackUpdate(st) {
    if (st && st.has && typeof syncDynamicThemePreview === 'function') {
      syncDynamicThemePreview(st);
    }
    if (!cfg.dynamicTheme || !cfg.dynamicTheme.enabled) return;
    if (!window.SV_PLATFORM || !window.SV_PLATFORM.isWindows) return;
    if (!st || !st.has) return;

    const title = (st.title || '').trim();
    // During the song transition interval, the title may sound empty/temporary; keep the previous colors the same
    if (!title) return;

    const trackKey = `${title}|${(st.artist || '').trim()}|${(st.album || '').trim()}`;
    const hasArtwork = !!(st.artwork && typeof st.artwork === 'string' && st.artwork.length > 20);
    const artworkKey = hasArtwork
      ? (st.artwork.length > 256 ? `${st.artwork.length}:${st.artwork.slice(0, 40)}:${st.artwork.slice(-120)}` : st.artwork)
      : '';

    const mode = (cfg.dynamicTheme && cfg.dynamicTheme.mode) || 'artworkOrRandom';
    const usesArtwork = (mode === 'artwork' || mode === 'artworkOrRandom');

    const isTrackChange = (trackKey !== lastDynamicTrackKey && trackKey !== '||');
    const isNewArtwork = hasArtwork && (artworkKey !== lastDynamicArtwork);

    if (!isTrackChange && !isNewArtwork) return;

    if (isTrackChange) {
      lastDynamicTrackKey = trackKey;
      lastDynamicArtwork = ''; // Reset cover key for new part, so the cover is recognized immediately when it arrives
      clearDynamicArtworkTimer();

      if (usesArtwork) {
        if (hasArtwork) {
          lastDynamicArtwork = artworkKey;
          resolveAndApplyDynamicTheme(st, trackKey);
        } else {
          // Song transition interval: The cover has not been uploaded from SMTC yet.
          // During this waiting period, the colors of the previous song are RETAINED AS THE SAME (different/random colors do not interfere).
          pendingDynamicTrackState = st;
          dynamicArtworkWaitTimer = setTimeout(() => {
            dynamicArtworkWaitTimer = null;
            // If the cover has not arrived (the part without the cover) when the waiting time has expired, fallback will be activated.
            if (pendingDynamicTrackState && pendingDynamicTrackState === st) {
              if (mode === 'artworkOrRandom') {
                resolveAndApplyDynamicTheme(pendingDynamicTrackState, trackKey);
              }
              pendingDynamicTrackState = null;
            }
          }, 2500);
        }
        return;
      }

      // Modes that do not rely on cover (random, energyMood, presetRandom, presetCycle):
      // Only resolves once when song changes
      resolveAndApplyDynamicTheme(st, trackKey);
      return;
    }

    if (isNewArtwork) {
      if (!usesArtwork) return;
      lastDynamicArtwork = artworkKey;
      clearDynamicArtworkTimer();
      resolveAndApplyDynamicTheme(st, trackKey);
      return;
    }
  }

  function dynamicThemeCtrl() {
    if (!cfg.dynamicTheme) {
      cfg.dynamicTheme = {
        enabled: false,
        mode: 'artworkOrRandom',
        applyToBackground: true,
        applyToVisualizer: true,
      };
    }
    const dt = cfg.dynamicTheme;
    const isWindows = !!(window.SV_PLATFORM && window.SV_PLATFORM.isWindows);

    const wrap = el('div', { class: 'dynamic-theme-panel' });

    if (!isWindows) {
      const banner = el('div', { class: 'studio-note' }, [
        el('div', { style: 'font-weight: 600; color: var(--accent);', text: tr('Windows Only Supported') }),
        el('div', { class: 'dim-hint', style: 'margin-top: 4px;', text: tr('Dynamic color theme mode operates with track and album artwork data from the Windows System Media Transport Controls (SMTC) session. It is not available on this platform.') }),
      ]);
      wrap.appendChild(banner);
      return el('div', { class: 'ctrl' }, [wrap]);
    }

    // 1. Live Song Status Title
    const live = (window.SVNowLive && window.SVNowLive.state && window.SVNowLive.state.has) ? window.SVNowLive.state : null;
    const statusRow = el('div', { class: 'studio-note dynamic-theme-status-row', style: 'display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 10px;' });
    const statusInfo = el('div', { class: 'dynamic-theme-status-info', style: 'flex: 1; min-width: 0;' });
    if (live && live.title) {
      /* `np-live`: content is the name of the PLAYING TRACK, i.e. not the translation surface.
         Scanning i18n without class counts it as "untranslated Turkish" and
         Release gate was falling while playing a Turkish song — result of gate
         It cannot depend on what is being listened to at that moment. */
      statusInfo.appendChild(el('div', { class: 'np-live', style: 'font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;', icon: 'music', text: `${live.title} — ${live.artist || ''}` }));
      statusInfo.appendChild(el('div', { class: 'dim-hint', style: 'margin-top: 2px;', icon: live.artwork ? 'image' : 'info', text: live.artwork ? tr('Album artwork detected') : tr('No album artwork (track info available)') }));
    } else {
      statusInfo.appendChild(el('div', { style: 'font-weight: 600;', icon: 'music', text: tr('Windows Media Session Ready') }));
      statusInfo.appendChild(el('div', { class: 'dim-hint', style: 'margin-top: 2px;', text: tr('Colors update automatically when music plays (Spotify, Apple Music, YouTube, etc.).') }));
    }
    statusRow.appendChild(statusInfo);

    if (live && live.artwork) {
      const artThumb = el('img', {
        class: 'dynamic-theme-art-thumb',
        src: live.artwork,
        style: 'width: 42px; height: 42px; border-radius: 7px; object-fit: cover; border: 1px solid var(--line); flex-shrink: 0;',
        title: tr('Playing Track Artwork'),
      });
      statusRow.appendChild(artThumb);
    }
    wrap.appendChild(statusRow);

    // 2. Main Activation Switch (Standard switch component of the application)
    const mainSwitchInput = el('input', {
      type: 'checkbox',
      checked: !!dt.enabled,
      onchange: (e) => {
        dt.enabled = e.target.checked;
        if (!dt.enabled) clearDynamicArtworkTimer();
        push(true);
        render();
      },
    });
    const mainSwitch = el('label', { class: 'switch' }, [mainSwitchInput, el('span', { class: 'track' })]);
    const mainRow = el('div', { class: 'row' }, [
      el('label', { class: 'lbl', text: tr('Enable Dynamic Color Theme') }),
      mainSwitch,
    ]);
    const mainCtrl = el('div', { class: 'ctrl' }, [
      mainRow,
      el('div', { class: 'dim-hint', text: tr('Automatically adapt colors when a track changes or new artwork arrives.') }),
    ]);
    wrap.appendChild(mainCtrl);

    if (dt.enabled) {
      const sub = el('div', { class: 'subctrls' });

      // 3. Working Mode Selection
      const MODES = [
        ['artworkOrRandom', tr('Album Artwork (Random Fallback)')],
        ['artwork', tr('Album Artwork Only')],
        ['random', tr('Random Color Theme (Studio Generator)')],
        ['energyMood', tr('Track Title & Mood Analysis')],
        ['presetCycle', tr('Preset Cycle')],
        ['presetRandom', tr('Random Preset')],
      ];

      const sel = el('select', {
        onchange: (e) => {
          dt.mode = e.target.value;
          push(true);
          render();
        },
      });
      MODES.forEach(([val, lbl]) => {
        const opt = el('option', { value: val, text: lbl });
        if (dt.mode === val) opt.selected = true;
        sel.appendChild(opt);
      });

      const MODE_DESCS = {
        artworkOrRandom: tr('Extracts and mixes colors from the playing track\'s album artwork if available; generates a random harmonic studio theme if no artwork.'),
        artwork: tr('Extracts and mixes colors strictly from the playing track\'s album artwork. Keeps current colors if no artwork.'),
        random: tr('Generates a brand new 5-color palette from scratch on every track change using studio color harmony (analogous, cyberpunk, sunset, etc.).'),
        energyMood: tr('Analyzes keywords and emotion in track title and artist name to construct a color palette tailored to the track.'),
        presetCycle: tr('Sequentially applies built-in color presets with each new song.'),
        presetRandom: tr('Randomly selects and applies one of the built-in color presets with each new song.'),
      };

      const modeCtrl = el('div', { class: 'ctrl' }, [
        el('label', { class: 'lbl', text: tr('Operation Mode') }),
        sel,
        el('div', { class: 'dim-hint', style: 'margin-top: 5px;', text: MODE_DESCS[dt.mode] || '' }),
      ]);
      sub.appendChild(modeCtrl);

      // Application target switches, consistent with the other controls.
      const makeSwitchControl = (label, isChecked, onToggle) => {
        const input = el('input', {
          type: 'checkbox',
          checked: !!isChecked,
          onchange: (e) => onToggle(e.target.checked),
        });
        const sw = el('label', { class: 'switch' }, [input, el('span', { class: 'track' })]);
        const row = el('div', { class: 'row' }, [
          el('label', { class: 'lbl', text: label }),
          sw,
        ]);
        return el('div', { class: 'ctrl' }, [row]);
      };

      sub.appendChild(makeSwitchControl(
        tr('Apply to Background 5-Point Gradient Palette'),
        dt.applyToBackground !== false,
        (val) => { dt.applyToBackground = val; push(true); }
      ));

      sub.appendChild(makeSwitchControl(
        tr('Apply to Visualizer Primary and Secondary Colors'),
        dt.applyToVisualizer !== false,
        (val) => { dt.applyToVisualizer = val; push(true); }
      ));

      // 5. Vibrant Color Palette and Test Button
      const currentColors = cfg.background && cfg.background.gradient && cfg.background.gradient.colors
        ? cfg.background.gradient.colors
        : ['#5b4be0', '#3aa6ff', '#37e0c8', '#7be07b', '#d24bff'];

      const swatchBar = el('div', {
        class: 'swatch dynamic-theme-swatch',
        style: `height: 28px; border-radius: 8px; background: linear-gradient(90deg, ${currentColors.join(',')}); border: 1px solid var(--line); margin-top: 6px;`,
        title: tr('Current Active Color Palette'),
      });

      const testBtn = el('button', {
        class: 'btn',
        type: 'button',
        style: 'width: 100%; justify-content: center; margin-top: 8px;',
        icon: 'bolt', text: tr('Test Now / Apply Colors'),
        onclick: () => {
          applyDynamicThemeNow();
        },
      });

      const swatchCtrl = el('div', { class: 'ctrl' }, [
        el('label', { class: 'lbl', text: tr('Active Color Palette') }),
        swatchBar,
        testBtn,
      ]);
      sub.appendChild(swatchCtrl);

      wrap.appendChild(sub);
    }

    return wrap;
  }

  // Categories — top-level groups in the left rail
  // --------------------------------------------------------------------------
  const CATEGORIES = [
    {
      id: 'scene', icon: 'palette', title: 'Scene',
      desc: 'Everything you see on screen: background, visualizer, logo, and visual objects.',
    },
    {
      id: 'audio', icon: 'speaker', title: 'Audio',
      desc: 'Which audio is captured and how it is turned into visuals.',
    },
    {
      id: 'output', icon: 'tv', title: 'Output',
      desc: 'Where and how the image goes out: display, streaming, performance, and video file.',
    },
    {
      id: 'control', icon: 'sliders', title: 'Control',
      desc: 'Локальная временная шкала, клипы, темп и автоматическая смена сцен.',
    },
    {
      id: 'studio', icon: 'flask', title: 'Studio',
      desc: 'Build your own visualizer and background; import and export them.',
    },
    {
      id: 'library', icon: 'library', title: 'Library',
      desc: 'Saved scenes, color presets, and settings backups.',
    },
    {
      id: 'settings', icon: 'gear', title: 'Settings',
      desc: 'Язык, оформление, защита окна и дополнительные настройки.',
    },
    {id:'information', icon:'info', title:'Информация', desc:'Версия, обновления, сведения о приложении и лицензии.'},
  ];

  /* Settings specific to background modes: `settings` list in the catalog (#638).
     Each mode carries its own settings block (background.<mod>); only that mode
     appears when selected. In the past, the list was kept here manually and had thirty
     Although twenty-two of the background settings were in the engine, they were not on the panel. */
  function bgModeControls() {
    const out = [];
    MC().BACKGROUNDS.forEach(({ id: mode }) => {
      MC().settingsOf('background', mode).forEach(([key, label, min, max, step, percent]) => {
        out.push({
          type: 'slider',
          path: 'background.' + mode + '.' + key,
          label,
          min, max, step,
          percent: !!percent,
          show: () => cfg.background.type === mode,
          group: 'Mode Settings',
        });
      });
    });
    return out;
  }

  // Partition scheme
  // Each control optionally carries:
  // group — subheading within the card
  // advanced — Hidden when "Advanced" is off (default for new settings)
  // --------------------------------------------------------------------------
  function sectionSchema() {
    const v = cfg.visualizer;
    const isStackOn = () => {
      if (window.SVLayers && typeof window.SVLayers.stackOn === 'function') {
        return window.SVLayers.stackOn(cfg);
      }
      const s = cfg && cfg.layerStack;
      if (s && typeof s.enabled === 'boolean') return s.enabled;
      return !!(cfg && Array.isArray(cfg.layers) && cfg.layers.length);
    };
    const notStack = () => !isStackOn();
    const isGradient = () => cfg.background.type === 'gradient';
    // Color palette is also used in 2D background modes other than gradient
    const usesPalette = () => cfg.background.type !== 'solid';
    /* K1: WebGL gradient ctor failed → silent 2D solid. Informational only. */
    const isGradientWebGLFallback = () => !!(
      window.SVLayers
      && typeof window.SVLayers.isGradientWebGLFallback === 'function'
      && window.SVLayers.isGradientWebGLFallback()
    );
    // Front modes reading frequency band (number of bars / frequency range significant)
    const isBandMode = () => MC().is('visualizer', v.type, 'bands');
    // Mods with bar-like geometry (the space between them is significant)
    const hasGap = () => MC().is('visualizer', v.type, 'gap');
    // Waveform drawing modes (line thickness/amplitude meaningful)
    const isWaveMode = () => MC().is('visualizer', v.type, 'wave');
    return [
      {
        id: 'sources',
        category: 'audio',
        icon: 'mic',
        title: 'Audio Sources',
        desc: 'Several sources can be selected and mixed: system audio, microphone and individual applications.',
        controls: [
          {
            type: 'multisource',
            path: 'audio.sources',
            label: 'Active Sources',
            devices: () => audioDevices,
            apps: () => (window.SVAppAudio ? window.SVAppAudio.candidates(audioApps) : []),
            appStatus: () => appAudioStatus,
          },
          { type: 'button', icon: 'refresh', label: 'Refresh Devices', action: 'refreshDevices' },
        ],
      },
      {
        id: 'analysis',
        category: 'audio',
        icon: 'chart-line',
        title: 'Audio Analysis',
        desc: 'How hard or soft the captured audio hits the visuals.',
        controls: [
          { type: 'slider', path: 'audio.sensitivity', label: 'Sensitivity', min: 0.2, max: 4, step: 0.05 },
          { type: 'slider', path: 'audio.smoothing', label: 'Smoothing', min: 0, max: 0.95, step: 0.01, percent: true , noExtend: true },
          { type: 'slider', path: 'audio.bassBoost', label: 'Bass Boost', min: 1, max: 4, step: 0.05 },
          {
            type: 'toggle',
            path: 'audio.humGuard',
            label: 'Smart Silence Filter',
            hint: 'When enabled, 50/60 Hz hardware hum and idle noise floor are treated as silence. Can be disabled for raw analysis on clean studio hardware (no loss in music; only affects ultra-quiet pure test signals).',
          },
        ],
      },
      {
        id: 'colorPresets',
        category: 'scene',
        icon: 'palette',
        wide: true,
        title: 'Colors and Built-in Presets',
        desc: 'Color sequence and built-in themes for fluid gradient and palette-driven backgrounds.',
        /* Theme/preset strip: always visible (show => true).
           usesPalette helper stays for Background card speed/reactivity
           sliders only; do not gate this strip — other features still
           read the palette when background is solid. */
        show: () => true,
        controls: [
          { type: 'colors', path: 'background.gradient.colors', label: 'Colors (5 points)' },
          { type: 'presets' },
        ],
      },
      {
        id: 'background',
        category: 'scene',
        icon: 'background',
        title: 'Background',
        desc: 'An audio-reactive fluid backdrop, wave layers, starfield, and more.',
        show: notStack,
        controls: [
          {
            type: 'segment', path: 'background.type', label: 'Type', rebuild: true, grouped: true,
            options: MC().options('background'),
          },
          {
            type: 'note',
            warn: true,
            attrs: { 'data-sv-webgl-fallback-note': '1' },
            text: 'WebGL missing / unsupported: gradient fell back to solid color',
            show: () => isGradient() && isGradientWebGLFallback(),
          },
          { type: 'custompicker', kind: 'background', show: () => cfg.background.type === 'custom' },
          {
            type: 'segment',
            path: 'background.colorMode',
            label: 'Color Mode',
            rebuild: true,
            options: [
              { value: 'solid', label: 'Solid Color' },
              { value: 'theme', label: 'Color Theme' },
              { value: 'rainbow', label: 'Rainbow' },
            ],
            show: () => usesPalette(),
          },
          { type: 'color', path: 'background.solidColor', label: 'Solid Color',
            show: () => cfg.background.type === 'solid'
              || ((cfg.background.colorMode || 'theme') === 'solid' && cfg.background.type !== 'solid'), },
          { type: 'toggle', path: 'background.transparent', label: 'Transparent Background', rebuild: true },
          {
            type: 'note',
            text: 'When transparent background is on, the desktop behind the visualizer window shows through: a solid color background is not painted, and the dark parts of background effects turn transparent. The streaming overlay (OBS) and Spout/Syphon use the same setting. Window transparency is locked at creation, so open visualizer windows are recreated when you toggle this.',
            show: () => !!cfg.background.transparent,
          },
          {
            type: 'toggle', path: 'background.coverTaskbar', label: 'Full Display (Include Taskbar)',
            show: () => !!cfg.background.transparent,
          },
          {
            type: 'note',
            text: 'When off, the visualizer stays outside the Windows taskbar (work area). When on, it covers the full display — including the taskbar. Only needed with a transparent background; opaque fullscreen already covers the taskbar. Applies live; windows are not recreated.',
            show: () => !!cfg.background.transparent,
          },
          {
            type: 'slider', path: 'background.transparentKey', label: 'Transparency Threshold',
            min: 0, max: 1, step: 0.01, percent: true,
            show: () => !!cfg.background.transparent && cfg.background.type !== 'solid',
          },
          {
            type: 'note',
            text: 'Parts of the background effect darker than this show the desktop: black is fully transparent, anything above the threshold fully visible. Applies live.',
            show: () => !!cfg.background.transparent && cfg.background.type !== 'solid',
          },
          {
            type: 'segment', path: 'background.gradient.style', label: 'Style',
            options: [
              { value: 'soft', label: 'Soft (No Glow)' },
              { value: 'plasma', label: 'Plasma (Glowing)' },
            ],
            show: () => cfg.background.type === 'gradient',
          },
          { type: 'slider', path: 'background.gradient.speed', label: 'Flow Speed', min: 0, max: 2, step: 0.02, show: usesPalette },
          { type: 'slider', path: 'background.gradient.audioReactivity', label: 'Audio Reactivity', min: 0, max: 2, step: 0.02, show: usesPalette },

          // --- Movement (advanced) ---
          { type: 'slider', path: 'background.gradient.drift', label: 'Directional Drift', min: 0, max: 1, step: 0.01, percent: true, show: isGradient, group: 'Movement', advanced: true },
          { type: 'slider', path: 'background.gradient.wander', label: 'Wander Area', min: 0, max: 2, step: 0.02, show: isGradient, group: 'Movement', advanced: true },
          { type: 'slider', path: 'background.gradient.orbit', label: 'Orbit Amount', min: 0, max: 2, step: 0.02, show: isGradient, group: 'Movement', advanced: true },
          { type: 'slider', path: 'background.gradient.swirl', label: 'Inner Swirl', min: 0, max: 2, step: 0.02, show: isGradient, group: 'Movement', advanced: true },
          { type: 'slider', path: 'background.gradient.warp', label: 'Warp (Fluidity)', min: 0, max: 2, step: 0.02, show: isGradient, group: 'Movement', advanced: true },

          // --- Appearance (advanced) ---
          { type: 'slider', path: 'background.gradient.scale', label: 'Scale (Density)', min: 0.4, max: 3, step: 0.05, show: isGradient, group: 'Appearance', advanced: true },
          { type: 'slider', path: 'background.gradient.brightness', label: 'Base Brightness', min: 0.4, max: 1.6, step: 0.02, show: usesPalette, group: 'Appearance', advanced: true },
          { type: 'toggle', path: 'background.gradient.hideLines', label: 'Hide Line Artifacts', show: isGradient, group: 'Appearance', advanced: true },
          { type: 'slider', path: 'background.gradient.grain', label: 'Grain', min: 0, max: 0.2, step: 0.005, show: isGradient, group: 'Appearance', advanced: true },
          { type: 'slider', path: 'background.gradient.vignette', label: 'Vignette', min: 0, max: 1, step: 0.02, percent: true, show: usesPalette, group: 'Appearance', advanced: true },

          // --- Audio response (improved) ---
          { type: 'slider', path: 'background.gradient.audioBrightness', label: 'Audio Burst (Brightness)', min: 0, max: 2, step: 0.02, show: isGradient, group: 'Audio Response', advanced: true},
          { type: 'slider', path: 'background.gradient.audioHue', label: 'Audio Hue Shift', min: 0, max: 1, step: 0.02, percent: true, show: isGradient, group: 'Audio Response', advanced: true},

          // --- Settings specific to the selected background mode ---
          ...bgModeControls(),
        ],
      },
      {
        id: 'palettes',
        category: 'library',
        icon: 'palette',
        title: 'My Color Presets',
        desc: 'Save background colors you like and restore them with one click.',
        controls: [
          { type: 'userpresets' },
          { type: 'bgio' },
        ],
      },
      {
        id: 'visualizer',
        category: 'scene',
        icon: 'bars',
        title: 'Visualizer',
        desc: 'Audio-reactive foreground effect: bars, wave, circle, tunnel, spectrogram, and more.',
        show: notStack,
        controls: [
          {
            type: 'segment', path: 'visualizer.type', label: 'Type', rebuild: true, grouped: true,
            options: MC().options('visualizer'),
          },
          { type: 'custompicker', kind: 'visualizer', show: () => v.type === 'custom' },
          {
            type: 'segment',
            path: 'visualizer.colorMode',
            label: 'Color Mode',
            rebuild: true,
            options: [
              { value: 'custom', label: 'Fixed Color' },
              { value: 'theme', label: 'Color Theme' },
              { value: 'rainbow', label: 'Rainbow' },
            ],
            show: () => v.type !== 'none',
          },
          {
            type: 'color',
            path: 'visualizer.color',
            label: 'Color',
            show: () => v.type !== 'none' && v.type !== 'nowplaying' && v.type !== 'text'
              && (v.colorMode || (v.rainbow ? 'rainbow' : 'custom')) === 'custom',
          },
          {
            type: 'color',
            path: 'visualizer.color2',
            label: 'Secondary Color',
            show: () => v.type !== 'nowplaying' && v.type !== 'text'
              && (v.colorMode || (v.rainbow ? 'rainbow' : 'custom')) === 'custom'
              && MC().is('visualizer', v.type, 'color2'),
          },
          /* Now Playing solid/custom: all three editable colors (not visualizer.color). */
          {
            type: 'color', path: 'nowplaying.color', label: 'Track Title',
            show: () => v.type === 'nowplaying'
              && (v.colorMode || (v.rainbow ? 'rainbow' : 'custom')) === 'custom',
          },
          {
            type: 'color', path: 'nowplaying.colorDim', label: 'Secondary Text',
            show: () => v.type === 'nowplaying'
              && (v.colorMode || (v.rainbow ? 'rainbow' : 'custom')) === 'custom',
          },
          {
            type: 'color', path: 'nowplaying.colorBar', label: 'Progress Bar',
            show: () => v.type === 'nowplaying'
              && isWindows()
              && ((cfg.nowplaying && cfg.nowplaying.source) || 'system') === 'system'
              && (v.colorMode || (v.rainbow ? 'rainbow' : 'custom')) === 'custom',
          },
          {
            type: 'toggle', path: 'nowplaying.coverOverlay', label: 'Show Cover',
            rebuild: true,
            show: () => v.type === 'nowplaying',
          },
          {
            type: 'note',
            text: 'Places the playing track\'s album cover beside or above the text. Size follows the short side of the screen. If no cover is available, nothing is drawn. Off by default.',
            show: () => v.type === 'nowplaying' && !!(cfg.nowplaying && cfg.nowplaying.coverOverlay),
          },
          {
            type: 'select', path: 'nowplaying.coverSource', label: 'Cover Source', rebuild: true,
            options: [
              { value: 'auto', label: 'Automatic (System)' },
              { value: 'manual', label: 'Upload Image' },
            ],
            show: () => isWindows() && v.type === 'nowplaying' && !!(cfg.nowplaying && cfg.nowplaying.coverOverlay),
          },
          {
            type: 'note',
            text: () => {
              if (!isWindows()) return 'Album artwork cannot be read automatically on this platform. Upload the image you want to show.';
              const src = (cfg.nowplaying && cfg.nowplaying.coverSource) || 'auto';
              return src === 'manual'
                ? 'The image you upload is shown beside the text.'
                : 'On Windows the cover comes from the playing track. You can also upload your own image; it is used when the track has no artwork.';
            },
            show: () => v.type === 'nowplaying' && !!(cfg.nowplaying && cfg.nowplaying.coverOverlay),
          },
          {
            type: 'npcoverfile',
            show: () => v.type === 'nowplaying' && !!(cfg.nowplaying && cfg.nowplaying.coverOverlay),
          },
          {
            type: 'slider', path: 'nowplaying.coverSize', label: 'Cover Size',
            min: 0.05, max: 0.5, step: 0.01, percent: true,
            show: () => v.type === 'nowplaying' && !!(cfg.nowplaying && cfg.nowplaying.coverOverlay),
          },
          {
            type: 'slider', path: 'nowplaying.coverGap', label: 'Gap from Text',
            min: 0, max: 1, step: 0.02, percent: true,
            show: () => v.type === 'nowplaying' && !!(cfg.nowplaying && cfg.nowplaying.coverOverlay),
          },
          {
            type: 'slider', path: 'nowplaying.coverRadius', label: 'Corner / Oval',
            min: 0, max: 0.5, step: 0.01, percent: true,
            show: () => v.type === 'nowplaying' && !!(cfg.nowplaying && cfg.nowplaying.coverOverlay),
          },
          {
            type: 'select', path: 'nowplaying.coverFit', label: 'Cover Fit',
            options: [
              { value: 'natural', label: 'Natural aspect' },
              { value: 'square', label: 'Stretch to square' },
              { value: 'cover', label: 'Crop to square' },
              { value: 'contain', label: 'Fit inside square' },
            ],
            show: () => v.type === 'nowplaying' && !!(cfg.nowplaying && cfg.nowplaying.coverOverlay),
          },
          {
            type: 'select', path: 'nowplaying.coverSide', label: 'Cover Position',
            options: [
              { value: 'auto', label: 'Auto (Top)' },
              { value: 'left', label: 'Left' },
              { value: 'right', label: 'Right' },
              { value: 'top', label: 'Top' },
            ],
            show: () => v.type === 'nowplaying' && !!(cfg.nowplaying && cfg.nowplaying.coverOverlay),
          },
          {
            type: 'slider', path: 'nowplaying.coverAudioScale', label: 'Cover Bass Pulse',
            min: 0, max: 0.4, step: 0.01,
            show: () => v.type === 'nowplaying' && !!(cfg.nowplaying && cfg.nowplaying.coverOverlay),
          },
          {
            type: 'color', path: 'text.color', label: 'Text Color',
            show: () => v.type === 'text'
              && (v.colorMode || (v.rainbow ? 'rainbow' : 'custom')) === 'custom',
          },
          {
            type: 'color', path: 'text.colorHighlight', label: 'Highlight Color',
            hint: 'Colors the part being sung. Static text and now playing do not use this color.',
            show: () => v.type === 'text'
              && (v.colorMode || (v.rainbow ? 'rainbow' : 'custom')) === 'custom'
              && cfg.text
              && (cfg.text.source || 'static') === 'lyrics'
              && cfg.text.karaoke !== false,
          },
          { type: 'slider', path: 'visualizer.sensitivity', label: 'Sensitivity', min: 0.3, max: 3, step: 0.05, show: () => v.type !== 'none' },
          // Spectrogram draws its own heat map, no glare applied
          { type: 'slider', path: 'visualizer.glow', label: 'Glow', min: 0, max: 1, step: 0.02, percent: true, show: () => v.type !== 'none' && v.type !== 'spectrogram' },
          {
            type: 'segment', path: 'visualizer.position', label: 'Position',
            options: [{ value: 'bottom', label: 'Bottom' }, { value: 'center', label: 'Mid' }, { value: 'full', label: 'Full' }],
            show: () => v.type === 'bars',
          },

          // --- Bar/segment geometry (advanced) ---
          { type: 'slider', path: 'visualizer.barCount', label: 'Bar Count', min: 16, max: 160, step: 1, show: isBandMode, group: 'Bar Shape', advanced: true },
          { type: 'slider', path: 'visualizer.gap', label: 'Bar Gap', min: 0, max: 0.8, step: 0.02, percent: true, show: hasGap, group: 'Bar Shape', advanced: true },
          { type: 'toggle', path: 'visualizer.mirror', label: 'Mirror (Symmetry)', show: () => ['bars', 'wave', 'radialWave'].indexOf(v.type) >= 0, group: 'Bar Shape', advanced: true },

          /* --- Bar placement ---
             In broadcast and music video layouts, the bar block covers the entire dial.
             It does not cover: it stays in the corner, in the middle or as a thin strip. */
          { type: 'slider', path: 'visualizer.barSpan', label: 'Bar Width', min: 0.1, max: 1, step: 0.01, percent: true, nullable: 1, show: () => v.type === 'bars', group: 'Bar Placement', advanced: true },
          { type: 'slider', path: 'visualizer.barCenterX', label: 'Horizontal Position', min: 0, max: 1, step: 0.01, percent: true, nullable: 0.5, show: () => v.type === 'bars', group: 'Bar Placement', advanced: true },
          { type: 'slider', path: 'visualizer.barHeight', label: 'Bar Height', min: 0.05, max: 1, step: 0.01, percent: true, nullable: 0.92, show: () => v.type === 'bars', group: 'Bar Placement', advanced: true },
          { type: 'slider', path: 'visualizer.baseline', label: 'Baseline', min: 0, max: 1, step: 0.01, percent: true, nullable: 1, show: () => v.type === 'bars', group: 'Bar Placement', advanced: true },

          // --- Wave/line format (advanced) ---
          { type: 'slider', path: 'visualizer.lineWidth', label: 'Line Width', min: 1, max: 12, step: 0.5, show: isWaveMode, group: 'Wave Shape', advanced: true },
          { type: 'slider', path: 'visualizer.thickness', label: 'Amplitude / Fill', min: 0.1, max: 1, step: 0.02, percent: true, show: () => MC().is('visualizer', v.type, 'thick'), group: 'Wave Shape', advanced: true },
          { type: 'slider', path: 'visualizer.trailHeight', label: 'Height', min: 0.4, max: 3, step: 0.05, percent: true, show: () => v.type === 'stereotrails', group: 'Wave Shape', advanced: true },

          // --- Frequency range (advanced) ---
          { type: 'slider', path: 'visualizer.minFreq', label: 'Min Frequency (Hz)', min: 20, max: 500, step: 5, show: isBandMode, group: 'Frequency Range', advanced: true },
          { type: 'slider', path: 'visualizer.maxFreq', label: 'Max Frequency (Hz)', min: 2000, max: 20000, step: 100, show: isBandMode, group: 'Frequency Range', advanced: true },

          /* --- Spectrum measurement (advanced) ---
             HOW bars are measured. How is the scale on the frequency axis of the bands?
             distribution, how amplitude is converted to height, ballistics
             determines the character of the movement. */
          { type: 'select', path: 'visualizer.spectrum.scale', label: 'Frequency Scale', show: isBandMode, group: 'Spectrum Metering', advanced: true,
            options: [
              { value: 'log', label: 'Logarithmic (musical)' },
              { value: 'linear', label: 'Linear' },
              { value: 'mel', label: 'Mel (perceptual)' },
              { value: 'bark', label: 'Bark (critical band)' },
            ] },
          { type: 'select', path: 'visualizer.spectrum.amplitude', label: 'Amplitude Scale', show: isBandMode, group: 'Spectrum Metering', advanced: true,
            options: [
              { value: 'linear', label: 'Linear' },
              { value: 'db', label: 'Decibel (makes quiet detail visible)' },
            ] },
          { type: 'slider', path: 'visualizer.spectrum.floorDb', label: 'dB Floor', min: -96, max: -24, step: 2, group: 'Spectrum Metering', advanced: true,
            show: () => isBandMode() && (v.spectrum || {}).amplitude === 'db' },
          { type: 'slider', path: 'visualizer.spectrum.attack', label: 'Attack (s)', min: 0, max: 0.2, step: 0.005, show: isBandMode, group: 'Spectrum Metering', advanced: true },
          { type: 'slider', path: 'visualizer.spectrum.release', label: 'Release (s)', min: 0.01, max: 1.2, step: 0.01, show: isBandMode, group: 'Spectrum Metering', advanced: true },
          { type: 'slider', path: 'visualizer.spectrum.spread', label: 'Neighbour Spread', min: 0, max: 0.95, step: 0.01, percent: true, show: isBandMode, group: 'Spectrum Metering', advanced: true },
          { type: 'slider', path: 'visualizer.spectrum.tilt', label: 'Tilt (dB/octave)', min: -6, max: 12, step: 0.5, show: isBandMode, group: 'Spectrum Metering', advanced: true },
          { type: 'slider', path: 'visualizer.spectrum.smooth', label: 'Profile Smoothing', min: 0, max: 1, step: 0.01, percent: true, show: isBandMode, group: 'Spectrum Metering', advanced: true },
        ],
      },
      {
        id: 'layers',
        /* layers array remains leaf: section/category reset entire stack
           returns to factory default (empty []) — user added
           The layers are removed and the shipping default stack arrives. layerStack /
           layerGroups/crossfade are category level controls. layer
           internal settings are not expanded (Layers specific). */
        roots: ['layers', 'layerStack', 'layerGroups', 'crossfade'],
        category: 'scene',
        icon: 'layers',
        wide: true,
        title: 'Layers',
        desc: 'Build the scene from stacked layers: each layer gets its own source, blend mode, opacity, transform, and audio response.',
        controls: [{ type: 'layerspanel' }],
      },
      {
        id: 'templates',
        /* Badge/reset must cover every SCENE_KEYS field apply() touches.
           Partial roots left modulation/layers/geometry dirty and — with
           layerStack on — syncStackState re-cleared classic visualizer to
           'none' after a partial reset, so the badge bounced back alone. */
        roots: (window.SVTemplates && window.SVTemplates.SCENE_KEYS
          ? window.SVTemplates.SCENE_KEYS.slice()
          : ['background', 'visualizer', 'geometry', 'postfx', 'layers', 'layerStack', 'logo',
            'modulation', 'transition', 'custom', 'milkdrop', 'images', 'feedback']),
        /* Same preserves as templates.apply / resetScene — user setup, not scene. */
        rootOmit: [
          'background.transparent', 'background.transparentKey', 'background.coverTaskbar',
          'logo.src', 'logo.libraryId', 'logo.kind', 'logo.source', 'logo.enabled',
        ],
        /* The card's "replaced" badge and reset button are INTENTIONALLY hidden
           (09.10, user decision). Badge bounce bug in f577c01
           smoothed and measured (6 templates, layer stack on/off). secret
           meaning: this reset is not "undo template",
           It resets the entire scene to factory settings. User's own
           layers and effects allow you to create badges without applying any templates
           and reset deletes them all (6 layers → 0). Considered instead:
           "Undo last template" that appears only after applying the template. */
        hideCardReset: true,
        category: 'library',
        icon: 'sparkles',
        wide: true,
        title: 'Built-in Presets',
        desc: 'Finished scenes grouped by use and by genre. One click applies them, and your audio, display, streaming and lighting settings are left alone.',
        controls: [{ type: 'templatepanel' }],
      },
      {
        id: 'record',
        roots: ['recording'],
        category: 'output',
        icon: 'record',
        title: 'Recording & Snapshot',
        desc: 'Record exactly what is on screen, with the live audio, including modulation, transitions and effects. MP4, WebM, GIF and PNG.',
        controls: [{ type: 'recordpanel' }],
      },
      {
        /* It comes BEFORE mapping, and its order is intentional: pixels of the panel first
           The geometry is corrected, then the image is fitted to the surface. in reverse order
           The user aligns the corners to a flattened image and adjusts the correction.
           When he opened it later, he had to do the alignment again. */
        id: 'aspect',
        roots: ['aspect'],
        category: 'output',
        icon: 'ellipse',
        title: 'Aspect Correction',
        desc: 'When a display’s reported resolution does not match its physical shape, circles come out as ellipses and logos and text look squashed. One setting corrects the background, visualizer, logo and text together, with no cropping and no black bars.',
        controls: [{ type: 'aspectpanel' }],
      },
      {
        id: 'mapping',
        roots: ['mapping'],
        category: 'output',
        icon: 'warp',
        wide: true,
        title: 'Projection Mapping',
        desc: 'Fit the image onto surfaces that are not flat: corner pin, warp mesh, crop, edge blending, per-display color correction, masks and alignment patterns.',
        controls: [{ type: 'mappingpanel' }],
      },
      {
        id: 'deepanalysis',
        roots: [],
        category: 'audio',
        icon: 'chart-bar',
        wide: true,
        title: 'Audio Analysis',
        desc: 'Live measurements taken from the signal: key, chord, pitch, loudness, timbre, harmonic/percussive balance and pitch-class distribution. Every one of them is available as a modulation source.',
        controls: [{ type: 'analysispanel' }],
      },
      {
        id: 'text',
        roots: ['text'],
        category: 'scene',
        icon: 'text',
        title: 'Text & Lyrics',
        desc: 'Static text, timed lyrics (LRC / SRT with karaoke highlighting), or the currently playing track.',
        show: notStack,
        controls: [{ type: 'textpanel' }],
      },
      {
        id: 'dynamicTheme',
        roots: ['dynamicTheme'],
        category: 'scene',
        icon: 'disco',
        wide: true,
        title: 'Dynamic Color Theme (Windows)',
        desc: 'Automatically adapt the color theme based on album artwork or track changes.',
        show: () => !!(window.SV_PLATFORM && window.SV_PLATFORM.isWindows),
        controls: [{ type: 'dynamictheme' }],
      },
      {
        id: 'nowplaying',
        roots: ['nowplaying'],
        category: 'scene',
        icon: 'music',
        title: 'Now Playing',
        desc: isWindows()
          ? 'Brings the currently playing track to the screen: title, artist, elapsed and remaining time, progress bar. Can stay visible continuously or appear with an animation only on track change.'
          : 'The title and artist you type are shown. Album artwork is uploaded by hand. Elapsed time and the progress bar are absent here because they are read from the system.',
        controls: [{ type: 'nowplayingpanel' }],
        show: () => notStack() && v.type === 'nowplaying',
      },
      {
        id: 'milkdrop',
        roots: ['milkdrop'],
        category: 'scene',
        icon: 'drop',
        wide: true,
        title: 'MilkDrop Presets',
        desc: 'Load MilkDrop preset files (.milk). The equation blocks really run: per_frame and per_pixel motion, the warp mesh and feedback.',
        controls: [{ type: 'milkdroppanel' }],
        /* Scene only when MilkDrop is actually in use:
           stack on → at least one MilkDrop visualizer layer;
           stack off → classic visualizer mode is MilkDrop. */
        show: () => {
          if (isStackOn()) {
            return (cfg.layers || []).some(
              (l) => l && l.kind === 'visualizer' && l.type === 'milkdrop');
          }
          return v.type === 'milkdrop';
        },
      },
      {
        id: 'transition',
        roots: ['transition'],
        category: 'scene',
        icon: 'swap',
        title: 'Scene Transition',
        desc: 'A transition instead of a hard cut when the scene changes: crossfade, wipe, iris, zoom, glitch and more. Can be switched off entirely.',
        controls: [{ type: 'transitionpanel' }],
      },
      {
        id: 'modulation',
        roots: ['modulation'],
        category: 'scene',
        icon: 'wave',
        wide: true,
        title: 'Modulation Matrix',
        desc: 'Connect any source (bass, LFO, envelope, macro, random, tempo) to any numeric setting. Your saved settings are never altered — modulation is applied at draw time only, and works identically on export.',
        controls: [{ type: 'modulationpanel' }],
      },
      {
        id: 'groups',
        roots: ['layerGroups'],
        category: 'scene',
        icon: 'copy',
        title: 'Layer Groups and A/B',
        desc: 'Manage multiple layers with a single fader; crossfade between "A" and "B" groups with an equal-power curve.',
        controls: [{ type: 'grouppanel' }],
      },
      {
        id: 'effects',
        roots: ['postfx'],
        category: 'scene',
        icon: 'sparkle',
        wide: true,
        title: 'Effect Chain',
        desc: 'Post-processing effects applied in order to the composited scene. The order changes the result, and the chain runs the same way on export.',
        controls: [{ type: 'effectspanel' }],
      },
      {
        id: 'geometry',
        roots: ['geometry'],
        category: 'scene',
        icon: 'cube',
        title: '3D Geometry',
        desc: 'Geometry in true perspective from mathematical formulas: surfaces, space curves, and attractor systems.',
        show: () => notStack() && cfg.visualizer.type === 'geometry',
        controls: [{ type: 'geometrypanel' }],
      },
      {
        id: 'feedbackengine',
        roots: ['feedback'],
        category: 'scene',
        icon: 'infinity',
        title: 'Feedback Engine',
        desc: 'The MilkDrop family: each frame warps, zooms, and fades the previous one. This is where the endless-tunnel look comes from.',
        show: () => notStack() && cfg.visualizer.type === 'feedback',
        controls: [
          {
            type: 'segment', path: 'feedback.waveMode', label: 'Wave Shape',
            options: [
              { value: 'line', label: 'Line' },
              { value: 'dual', label: 'Dual' },
              { value: 'circle', label: 'Circle' },
              { value: 'spectrum', label: 'Spectrum' },
            ],
          },
          { type: 'slider', path: 'feedback.zoom', label: 'Zoom', min: 0.94, max: 1.08, step: 0.001, noExtend: true, fmt: (x) => (+x).toFixed(3) },
          { type: 'slider', path: 'feedback.decay', label: 'Decay', min: 0.7, max: 0.999, step: 0.001, noExtend: true, fmt: (x) => (+x).toFixed(3) },
          { type: 'slider', path: 'feedback.warp', label: 'Warp', min: 0, max: 2, step: 0.02 },
          { type: 'slider', path: 'feedback.rotate', label: 'Rotation', min: -1, max: 1, step: 0.01, group: 'Movement', advanced: true },
          { type: 'slider', path: 'feedback.swirl', label: 'Swirl', min: 0, max: 2, step: 0.02, group: 'Movement', advanced: true },
          { type: 'slider', path: 'feedback.dx', label: 'Horizontal Shift', min: -0.05, max: 0.05, step: 0.001, noExtend: true, group: 'Movement', advanced: true, fmt: (x) => (+x).toFixed(3) },
          { type: 'slider', path: 'feedback.dy', label: 'Vertical Shift', min: -0.05, max: 0.05, step: 0.001, noExtend: true, group: 'Movement', advanced: true, fmt: (x) => (+x).toFixed(3) },
          { type: 'slider', path: 'feedback.waveAmp', label: 'Wave Amplitude', min: 0, max: 3, step: 0.02, group: 'Wave', advanced: true },
          { type: 'slider', path: 'feedback.waveThickness', label: 'Wave Thickness', min: 0, max: 3, step: 0.02, group: 'Wave', advanced: true },
          { type: 'slider', path: 'feedback.sharpen', label: 'Sharpness', min: 0, max: 1, step: 0.02, percent: true, group: 'Wave', advanced: true },
          { type: 'slider', path: 'feedback.bassZoom', label: 'Bass → Zoom', min: 0, max: 0.3, step: 0.005, group: 'Audio Response', advanced: true },
          { type: 'slider', path: 'feedback.bassRotate', label: 'Bass → Rotate', min: 0, max: 0.3, step: 0.005, group: 'Audio Response', advanced: true },
        ],
      },
      {
        id: 'media',
        roots: ['media'],
        category: 'scene',
        icon: 'video',
        title: 'Media Layer',
        desc: 'Place your webcam or a video file into the scene as a layer that pulses with the audio.',
        show: notStack,
        controls: [{ type: 'mediapanel' }],
      },
      {
        id: 'timeline',
        category: 'control',
        icon: 'timeline',
        wide: true,
        title: 'Timeline',
        desc: 'Lay scenes and setting changes out along time. Plan to the bar or to the second; the playhead drives every screen together.',
        controls: [{ type: 'timelinepanel' }],
      },
      {
        id: 'clipdeck',
        category: 'control',
        icon: 'grid',
        wide: true,
        title: 'Clip Deck',
        desc: 'Place scenes, templates and media on a grid and fire them on the beat. Launching a column runs the whole row as a scene.',
        controls: [{ type: 'clipdeckpanel' }],
      },
      {
        id: 'tempo',
        category: 'control',
        icon: 'drum',
        title: 'Tempo & Auto VJ',
        desc: 'Finds the track\'s tempo and switches scenes, modes, or colors by itself, aligned to the bar.',
        controls: [{ type: 'autovjpanel' }],
      },
      {
        id: 'studio',
        category: 'studio',
        icon: 'flask',
        wide: true,
        title: 'Studio — Your Own Visualizer',
        desc: 'Tweak a built-in mode to your taste or write a shader from scratch. Shadertoy, ISF, and MilkDrop files can be imported.',
        controls: [{ type: 'studiopanel' }],
      },
      {
        id: 'scenegen',
        roots: [],
        category: 'studio',
        icon: 'dice',
        title: 'Scene Generator',
        desc: 'Describe a mood and the application builds a matching scene. Runs entirely offline.',
        controls: [{ type: 'scenegen' }],
      },
      {
        id: 'mdgen',
        roots: [],
        category: 'studio',
        icon: 'dna',
        title: 'MilkDrop Preset Generator',
        desc: 'Writes an original MilkDrop preset from energy, warmth, density and motion, or mixes parts of the presets in your library. Fully offline; save the ones you like to the library.',
        controls: [{ type: 'mdgenpanel' }],
      },
      {
        id: 'mdedit',
        roots: [],
        category: 'studio',
        icon: 'pencil',
        wide: true,
        title: 'MilkDrop Preset Editor',
        desc: 'Edit the equations, waves, shapes and shaders of the MilkDrop preset on screen; the result shows at once in the running picture. Errors point at the preset’s own line. The original preset never changes.',
        controls: [{ type: 'mdeditpanel' }],
      },
      {
        id: 'logo',
        roots: ['logo'],
        category: 'scene',
        icon: 'image',
        title: 'Logo / Image',
        desc: 'Place an image or GIF on the scene; it pulses with the audio. Choosing a GIF unlocks playback and audio controls.',
        show: notStack,
        controls: [
          { type: 'toggle', path: 'logo.enabled', label: 'Show Logo', rebuild: true },
          {
            type: 'select',
            path: 'logo.source',
            label: 'Image Source',
            options: [
              { value: 'auto', label: 'Auto (Show track artwork if available, otherwise custom)' },
              { value: 'manual', label: 'Custom Image (Selected file only)' },
              { value: 'track', label: 'Track Artwork Only' },
            ],
            show: () => cfg.logo.enabled && isWindows(),
            rebuild: true,
          },
          { type: 'logofile', show: () => cfg.logo.enabled },
          { type: 'slider', path: 'logo.scale', label: 'Size', min: 0.05, max: 0.6, step: 0.01, percent: true, show: () => cfg.logo.enabled },
          { type: 'slider', path: 'logo.opacity', label: 'Opacity', min: 0, max: 1, step: 0.02, percent: true, show: () => cfg.logo.enabled },
          { type: 'slider', path: 'logo.pulse', label: 'Audio Pulse', min: 0, max: 1, step: 0.02, percent: true, show: () => cfg.logo.enabled },
          { type: 'slider', path: 'logo.cornerRadius', label: 'Corner / Oval', min: 0, max: 0.5, step: 0.01, percent: true, show: () => cfg.logo.enabled },
          { type: 'slider', path: 'logo.speed', label: 'Playback Speed', min: 0.1, max: 3, step: 0.01, show: () => cfg.logo.enabled && isGifLogo(cfg.logo) },
          {
            type: 'segment', path: 'logo.loop', label: 'Loop',
            options: [{ value: 'loop', label: 'Repeat' }, { value: 'pingpong', label: 'Ping-pong' }, { value: 'once', label: 'Once' }],
            show: () => cfg.logo.enabled && isGifLogo(cfg.logo),
          },
          { type: 'toggle', path: 'logo.reverse', label: 'Play Reverse', show: () => cfg.logo.enabled && isGifLogo(cfg.logo) },
          { type: 'toggle', path: 'logo.smooth', label: 'Edge Smoothing', show: () => cfg.logo.enabled && isGifLogo(cfg.logo) },
          { type: 'slider', path: 'logo.brightness', label: 'Brightness', min: 0.2, max: 2, step: 0.01, show: () => cfg.logo.enabled && isGifLogo(cfg.logo) },
          { type: 'slider', path: 'logo.hue', label: 'Hue Shift', min: 0, max: 1, step: 0.01, percent: true, show: () => cfg.logo.enabled && isGifLogo(cfg.logo) },
          { type: 'slider', path: 'logo.saturate', label: 'Saturation', min: 0, max: 2, step: 0.01, show: () => cfg.logo.enabled && isGifLogo(cfg.logo) },
          {
            type: 'segment', path: 'logo.blend', label: 'Blend',
            options: [{ value: 'normal', label: 'Normal' }, { value: 'screen', label: 'Display' }, { value: 'add', label: 'Add' }],
            show: () => cfg.logo.enabled && isGifLogo(cfg.logo),
          },
          {
            type: 'select', path: 'logo.audioBand', label: 'Audio Band',
            options: [
              { value: 'bass', label: 'Bass' },
              { value: 'mid', label: 'Mid' },
              { value: 'treble', label: 'Treble' },
              { value: 'level', label: 'Level' },
            ],
            show: () => cfg.logo.enabled && isGifLogo(cfg.logo),
          },
          { type: 'slider', path: 'logo.audioSpeed', label: 'Audio → Speed', min: 0, max: 1, step: 0.01, percent: true, show: () => cfg.logo.enabled && isGifLogo(cfg.logo) },
          { type: 'slider', path: 'logo.audioBrightness', label: 'Audio → Brightness', min: 0, max: 1, step: 0.01, percent: true, show: () => cfg.logo.enabled && isGifLogo(cfg.logo) },
          { type: 'slider', path: 'logo.audioOpacity', label: 'Audio → Opacity', min: 0, max: 1, step: 0.01, percent: true, show: () => cfg.logo.enabled && isGifLogo(cfg.logo) },
          { type: 'slider', path: 'logo.beatFlash', label: 'Beat Flash', min: 0, max: 1, step: 0.01, percent: true, show: () => cfg.logo.enabled && isGifLogo(cfg.logo) },
          { type: 'slider', path: 'logo.audioHue', label: 'Audio → Hue', min: 0, max: 1, step: 0.01, percent: true, show: () => cfg.logo.enabled && isGifLogo(cfg.logo) },
          { type: 'slider', path: 'logo.glow', label: 'Glow', min: 0, max: 1, step: 0.02, percent: true, show: () => cfg.logo.enabled, group: 'Position & Glow', advanced: true },
          { type: 'xy', show: () => cfg.logo.enabled, group: 'Position & Glow', advanced: true },
          { type: 'logolibrary', show: () => cfg.logo.enabled },
        ],
      },
      {
        id: 'images',
        roots: ['images'],
        category: 'scene',
        icon: 'sparkles',
        title: 'Visual Objects',
        desc: 'Add images that float, orbit, and scatter across the scene with the audio.',
        show: notStack,
        controls: [
          { type: 'toggle', path: 'images.enabled', label: 'Enable Visual Objects', rebuild: true },
          { type: 'images', show: () => cfg.images && cfg.images.enabled },
        ],
      },
      {
        id: 'display',
        category: 'output',
        icon: 'monitor',
        title: 'Display',
        desc: 'Which display should the visualization open on, full screen? You can also pick it from the top bar.',
        controls: [
          { type: 'displaypicker' },
          { type: 'floatingtoggle' },
          { type: 'slider', path: 'floating.opacity', label: 'Floating Window Opacity', min: 0.2, max: 1, step: 0.01, percent: true },
          { type: 'toggle', path: 'floating.aspectLock', label: 'Aspect Lock (16:9)' },
          { type: 'toggle', path: 'floating.locked', label: 'Lock Position' },
          { type: 'toggle', path: 'floating.clickThrough', label: 'Click-through to Apps Below' },
          { type: 'floatingtools' },
        ],
      },
      {
        id: 'power',
        category: 'output',
        icon: 'bolt',
        title: 'Power / Performance',
        desc: 'Frame rate, resolution scale, and power settings.',
        controls: [
          {
            type: 'select', path: 'power.fpsCap', label: 'Frame Rate (FPS)', numeric: true,
            options: [
              { value: 0, label: 'Match Display — smoothest (recommended)' },
              { value: 120, label: 'Up to 120 FPS' },
              { value: 60, label: 'Up to 60 FPS' },
              { value: 30, label: 'Up to 30 FPS (low power)' },
            ],
          },
          {
            type: 'note',
            text: 'Match Display is the default: the frame rate comes from your screen automatically, with nothing to set by hand. A limit that is not an exact divisor of your refresh rate (such as 60 on a 75 Hz screen) makes frame intervals uneven. The panel preview is separately capped at 45 FPS, so judge smoothness from the visualizer window.',
          },
          {
            // The found speed separate note: in the dictionary it is translated as pattern
            type: 'note',
            text: () => refreshNote(),
            show: () => refreshRates().length > 0,
          },
          { type: 'slider', path: 'power.renderScale', label: 'Background Resolution', min: 0.4, max: 1, step: 0.05, percent: true , noExtend: true },
          { type: 'toggle', path: 'power.pauseOnSilence', label: 'Pause on Silence', group: 'Behavior', advanced: true },
          { type: 'toggle', path: 'power.hideCursor', label: 'Hide Cursor', group: 'Behavior', advanced: true },
        ],
      },
      {
        id: 'phase-library', category: 'library', wide: true, icon: 'library',
        title: 'Визуальные пресеты', desc: 'Выберите пресет, посмотрите его отдельно и нажмите «Применить».',
        hideCardReset: true, controls: [{type:'phaselibrary'}],
      },
      {
        id: 'phase-appearance', category: 'settings', wide: true, icon: 'palette',
        title: 'Оформление', desc: 'Внешний вид программы. Цвета сцены сохраняются.',
        hideCardReset: true, controls: [{type:'phaseappearance'}],
      },
      {id:'phase-information', category:'information', wide:true, icon:'info', title:'Phase Visualizer', desc:'Разработка DMTRXEFMV', hideCardReset:true, controls:[{type:'phaseinformation'}]},
      {
        id: 'scenes',
        category: 'library',
        icon: 'clapper',
        title: 'Scenes',
        desc: 'Store background + visualizer + logo + visual objects under a single name.',
        controls: [{ type: 'scenes' }],
      },
      {
        id: 'backup',
        category: 'library',
        icon: 'save',
        title: 'Back Up / Restore Settings',
        desc: 'Move all application settings except color presets in a single JSON file.',
        controls: [{ type: 'settingsio' }],
      },
      {
        /* Application: Language / Window / Panel. Updates separate full width
           on the card (settings-updates). Footer download modal has been removed. */
        id: 'settings-main',
        category: 'settings',
        wide: true,
        icon: 'gear',
        title: 'Application',
        desc: '',
        roots: ['power.alwaysOnTop', 'power.keepAwake', 'power.hwVideoDecode', 'power.protect', 'power.protectNoEscape', 'power.confirmClose'],
        controls: [
          { type: 'language', group: 'Language' },
          {
            type: 'toggle', path: 'power.alwaysOnTop', label: 'Keep Visualization Always on Top',
            group: 'Window',
            hint: 'The visualization screen stays on top even when another application comes to the foreground.',
          },
          {
            type: 'toggle', path: 'power.keepAwake', label: 'Keep the Display Awake While Visualizing',
            group: 'Window',
            hint: 'While a visualizer window is open, the display does not dim or go to sleep. When the window is closed or minimised, your power settings apply again.',
          },
          {
            /* Default off: hardware-decoded video in full-screen window and
               Spout/Syphon was not producing frames in its output (see src/main/video-decode.js). */
            type: 'toggle', path: 'power.hwVideoDecode', label: 'Hardware Video Decoding',
            group: 'Window',
            hint: 'Media layer videos are decoded on the CPU by default, so they stay smooth in full screen and in the Spout/Syphon output. Turn this on for HEVC/H.265 videos (such as phone recordings) or for 4K on a weak CPU; video may then freeze in full screen and in the Spout output. The change applies after the app restarts.',
          },
          {
            type: 'toggle', path: 'power.protect', label: 'Accidental-Close Protection', rebuild: true,
            group: 'Window',
            hint: 'If the visualizer window closes unexpectedly (a crash, Alt+F4) it reopens immediately. Closing from the panel or with Esc always works.',
          },
          {
            type: 'toggle', path: 'power.protectNoEscape', label: 'Disable Closing with Esc',
            group: 'Window',
            show: () => !!(cfg.power && cfg.power.protect),
            hint: 'Only applies while Accidental-Close Protection is on. The visualizer then closes only from the panel’s Close button, or with Ctrl+Shift+Q (or Ctrl+Alt+Shift+Q) while the window has focus.',
          },
          {
            type: 'toggle', path: 'power.confirmClose', label: 'Prevent Accidental Close',
            group: 'Window',
            hint: 'Prevents the application from accidentally closing while the visualizer is active; asks for confirmation before exiting.',
          },
          { type: 'extendedrange', group: 'Panel' },
        ],
      },
      {
        id: 'settings-updates',
        category: 'information',
        wide: true,
        icon: 'download',
        title: 'Updates',
        desc: 'Check for new releases and see how to update this kind of install.',
        roots: ['updates.mode'],
        controls: [
          { type: 'updatespanel' },
        ],
      },
      {
        id: 'export',
        category: 'output',
        icon: 'film',
        wide: true,
        title: 'Video Export (MP3 → Video)',
        desc: 'Choose an audio file; it is turned into a lossless video using the current scene settings. This is not a screen recording — every frame is rendered exactly.',
        controls: [
          { type: 'audiofile' },
          {
            type: 'select', path: 'export.resolution', label: 'Resolution',
            options: [
              { value: '720p', label: '720p — 1280×720' },
              { value: '1080p', label: '1080p — 1920×1080 (Full HD)' },
              { value: '1440p', label: '1440p — 2560×1440 (2K)' },
              { value: '2160p', label: '2160p — 3840×2160 (4K)' },
            ],
          },
          {
            type: 'select', path: 'export.fps', label: 'Frame Rate (FPS)', numeric: true,
            options: [
              { value: 30, label: '30 FPS' },
              { value: 60, label: '60 FPS (Smooth)' },
            ],
          },
          {
            type: 'select', path: 'export.encoder', label: 'Encoder (Speed)',
            group: 'Encoding', advanced: true,
            options: () =>
              gpuAvailable
                ? [
                    { value: 'gpu', label: 'GPU — NVIDIA NVENC (very fast)' },
                    { value: 'cpu', label: 'CPU — libx264 (most compatible, slow)' },
                  ]
                : [{ value: 'cpu', label: 'CPU — libx264 (GPU unavailable)' }],
          },
          {
            type: 'select', path: 'export.quality', label: 'Quality',
            group: 'Encoding', advanced: true,
            options: [
              { value: 'visually-lossless', label: 'Visually Lossless (highest)' },
              { value: 'high', label: 'High' },
              { value: 'balanced', label: 'Balanced (smaller file)' },
            ],
          },
          {
            type: 'select', path: 'export.speed', label: 'Speed / Quality Balance',
            group: 'Encoding', advanced: true,
            options: [
              { value: 'fast', label: 'Fast (fastest export)' },
              { value: 'balanced', label: 'Balanced (recommended)' },
              { value: 'quality', label: 'Quality (slowest, best compression)' },
            ],
          },
          { type: 'exportpanel', tail: true },
        ],
      },
    ];
  }

  // --------------------------------------------------------------------------
  // "Different from default" detection
  // --------------------------------------------------------------------------
  /* Options not available on this machine will have a hard time starting: Windows
     The track/cover/logo playing outside the system cannot be read, dynamic theme and lyrics
     tracking does not work; Encoder CPU if NVENC is not available. Same fix to defaults
     also applied (platformDefaults): otherwise Stage 3, Exit 1 in clean install
     "changed" badge was appearing and after "Reset Category" the value was
     When it was pushed again, the badge came back. True if there has been a change. */
  function platformAdjust(c) {
    let platformTouched = false;
    if (!gpuAvailable && c.export && c.export.encoder === 'gpu') {
      c.export.encoder = 'cpu';
      platformTouched = true;
    }
    if (!(window.SV_PLATFORM && window.SV_PLATFORM.isWindows)) {
      if (c.dynamicTheme && c.dynamicTheme.enabled) {
        c.dynamicTheme.enabled = false;
        platformTouched = true;
      }
      if (c.nowplaying) {
        if (c.nowplaying.source === 'system') { c.nowplaying.source = 'manual'; platformTouched = true; }
        if (c.nowplaying.coverSource !== 'manual') { c.nowplaying.coverSource = 'manual'; platformTouched = true; }
      }
      if (c.logo && c.logo.source && c.logo.source !== 'manual') {
        c.logo.source = 'manual';
        platformTouched = true;
      }
      if (c.text && c.text.nowSource === 'system') {
        c.text.nowSource = 'manual';
        platformTouched = true;
      }
      if (c.text && c.text.lyricsFollow) {
        c.text.lyricsFollow = false;
        platformTouched = true;
      }
      if (Array.isArray(c.layers)) {
        c.layers.forEach((l) => {
          if (!l || !l.settings) return;
          if (l.kind === 'logo' && l.settings.logo && l.settings.logo.source && l.settings.logo.source !== 'manual') {
            l.settings.logo.source = 'manual';
            platformTouched = true;
          }
          if (l.settings.nowplaying && l.settings.nowplaying.coverSource !== 'manual') {
            l.settings.nowplaying.coverSource = 'manual';
            platformTouched = true;
          }
          const lt = l.settings.text;
          if (lt && lt.nowSource === 'system') { lt.nowSource = 'manual'; platformTouched = true; }
          if (lt && lt.lyricsFollow) { lt.lyricsFollow = false; platformTouched = true; }
        });
      }
    }
    return platformTouched;
  }
  let platformDefaults = null;
  function effectiveDefaults() {
    if (!platformDefaults) {
      platformDefaults = window.SV.clone(window.SV.DEFAULT_CONFIG);
      platformAdjust(platformDefaults);
    }
    return platformDefaults;
  }

  function defaultAt(path) {
    return getPath(effectiveDefaults(), path);
  }

  function isModified(path) {
    if (!path) return false;
    const cur = getPath(cfg, path);
    const def = defaultAt(path);
    if (def === undefined) return false;
    if (typeof cur === 'object' || typeof def === 'object') {
      return JSON.stringify(cur) !== JSON.stringify(def);
    }
    return cur !== def;
  }

  // All setting paths in a section (card) — regardless of visibility conditions
  /* Configuration paths that a section touches.

     Declarative controls have their way. custom panels
     (modulation, transition, mapping, MilkDrop, recording, template, text, 3D
     geometry, deep analysis, groups) controls in their own modules.
     They were drying and giving no way to this place; Even when there is no road, it's in the title
     Neither the change badge nor the reset button appeared. Now every episode
     It declares its roots with `roots`. */
  /* If the root is a flat object, turn on leaf paths: roots: ['lighting'] single
     It should not be counted as a unit, each changing setting should be counted separately on the badge. series and
     blank/map objects remain in sheets. Areas not on the card with rootOmit
     (WDL switch, device paint) Deducted from the General Light count. */
  function expandRoot(rootPath) {
    const def = defaultAt(rootPath);
    if (def === undefined) return [];
    if (def === null || typeof def !== 'object') return [rootPath];
    if (Array.isArray(def)) return [rootPath];
    const keys = Object.keys(def);
    if (!keys.length) return [rootPath];
    const out = [];
    keys.forEach((k) => {
      const child = rootPath + '.' + k;
      const v = def[k];
      if (v !== null && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length > 0) {
        expandRoot(child).forEach((p) => out.push(p));
      } else {
        out.push(child);
      }
    });
    return out;
  }

  function sectionPaths(sec) {
    const out = [];
    const omit = new Set(sec.rootOmit || []);
    const add = (p) => {
      if (!p || omit.has(p) || out.indexOf(p) >= 0) return;
      if (defaultAt(p) === undefined) return;
      out.push(p);
    };
    (sec.controls || []).forEach((c) => {
      if (c.path) add(c.path);
    });
    (sec.roots || []).forEach((r) => {
      expandRoot(r).forEach(add);
    });
    return out;
  }

  function sectionShowsResetChrome(sec) {
    /* hideCardReset: Preset Templates card's badge and reset button
       secret; why in the definition of the templates section. */
    return !(sec && sec.hideCardReset);
  }

  function countModified(paths) {
    return paths.filter(path=>window.PhaseSceneUX?.modified ? PhaseSceneUX.modified(cfg,effectiveDefaults(),path,isModified) : isModified(path)).length;
  }

  function categoryModifiedCount(catId) {
    let n = 0;
    sectionSchema().forEach((sec) => {
      if (sec.category !== catId) return;
      if (sec.show && !sec.show()) return;
      if (!sectionShowsResetChrome(sec)) return;
      n += countModified(sectionPaths(sec));
    });
    return n;
  }

  // --------------------------------------------------------------------------
  // Left category rail
  // --------------------------------------------------------------------------
  function renderNav() {
    const rail = $('navRail');
    rail.innerHTML = '';
    rail.appendChild(el('div', { class: 'nav-group-label', text: tr('Categories') }));
    CATEGORIES.forEach((cat) => {
      const item = el(
        'button',
        {
          class: 'nav-item' + (cat.id === activeCategory ? ' active' : ''),
          type: 'button',
          // Let automation find the card/category by ID, not by order
          'data-cat': cat.id,
          title: tr(cat.desc),
          onclick: () => setCategory(cat.id),
        },
        [
          el('span', { class: 'nav-ico', icon: cat.icon }),
          el('span', { class: 'nav-label', text: tr(cat.title) }),
        ]
      );
      rail.appendChild(item);
    });
    rail.appendChild(el('div', { class: 'nav-spacer' }));
    rail.appendChild(
      el('div', { class: 'nav-foot', text: 'Точки и числа внутри настроек отмечают изменения относительно значений по умолчанию.' })
    );
  }

  function setCategory(id) {
    if (activeCategory === id) return;
    saveCategoryScroll(activeCategory);
    activeCategory = id;
    localStorage.setItem('sv-category', id);
    pendingCategoryScrollId = id;
    render();
  }

  // --------------------------------------------------------------------------
  // Render — only cards of the selected category
  // --------------------------------------------------------------------------
  /* Per-category #sections scroll while Admin is open (not persisted to disk). */
  const categoryScrollById = new Map();
  let pendingCategoryScrollId = null;

  /* Reset browser scrolling when focus is on a control to delete
     takes it and returns to its previous position in the next frame. The user is going back and forth
     sees. The focus remains on the slider without deleting the children. */
  function holdSectionsFocus(root) {
    const ae = document.activeElement;
    if (!ae || ae === root || !root.contains(ae)) return;
    try { root.focus({ preventScroll: true }); } catch (e) { /* focus cannot be given */ }
  }

  let sectionsScrollWant = 0;
  /* Last interacted box. Meet when the user swipes elsewhere
     Otherwise, we no longer watch it, but the card on the screen. */
  let pinnedNode = null;

  function nudgeScroll(root, el, beforeTop) {
    if (!root || beforeTop == null || !el || !el.getBoundingClientRect) return;
    const d = el.getBoundingClientRect().top - beforeTop;
    if (d > 0.5 || d < -0.5) root.scrollTop += d;
  }

  function inScrollerView(root, el) {
    if (!root.getBoundingClientRect || !el.getBoundingClientRect) return true;
    const view = root.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    return r.bottom > view.top + 1 && r.top < view.bottom - 1;
  }

  function topVisibleNode(root) {
    if (!root.querySelectorAll || !root.getBoundingClientRect) return null;
    const view = root.getBoundingClientRect();
    const nodes = root.querySelectorAll('.card, .layer');
    let best = null;
    let bestTop = Infinity;
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (!n.getBoundingClientRect) continue;
      const r = n.getBoundingClientRect();
      if (r.bottom <= view.top + 1 || r.top >= view.bottom - 1) continue;
      if (r.top < bestTop) { bestTop = r.top; best = n; }
    }
    return best;
  }

  /* Last touched item (mouse or keyboard). The focus doesn't always switch to it:
     when a key label, segment button, or a tab is clicked
     document.activeElement can remain outside the panel. In redrawing
     this is where the information that holds the clicked box in place comes from (#695). */
  let lastTouch = null;
  function noteTouch(e) { lastTouch = e && e.target; }

  /* The box the user is currently interacting with: focus first, then final touch.
     inView: box out of view is not tracked (for drift correction).
     The box out of view can also be kept in the redraw; between the screen
     remains the same. */
  function touchedBox(root, inView) {
    if (!root || !root.contains) return null;
    const ok = (box) => box && (!inView || inScrollerView(root, box));
    const ae = document.activeElement;
    if (ae && ae !== root && root.contains(ae)) {
      const box = anchorBoxOf(ae);
      if (ok(box)) return box;
    }
    if (lastTouch && lastTouch.isConnected !== false && root.contains(lastTouch)) {
      const box = anchorBoxOf(lastTouch);
      if (ok(box)) return box;
    }
    return null;
  }

  /* At the top of the screen if there is no interaction (redraw from background)
     the first fully visible box is retained; The page remains where it is. */
  function topVisibleBox(root) {
    if (!root.querySelectorAll || !root.getBoundingClientRect) return null;
    const view = root.getBoundingClientRect();
    const nodes = root.querySelectorAll('.ctrl, .layer-tab, .fold-head, .layer-name');
    for (let i = 0; i < nodes.length; i++) {
      const r = nodes[i].getBoundingClientRect();
      if (r.height > 0 && r.top >= view.top && r.top < view.bottom - 1) return nodes[i];
    }
    return null;
  }

  /* Viewed box: the control in focus or last touched, or just before
     interaction, the card at the top of the screen if that too is out of view. */
  function pinElement(root) {
    if (!root) return null;
    const touched = touchedBox(root, true);
    if (touched) return touched;
    if (pinnedNode && pinnedNode.isConnected !== false && root.contains && root.contains(pinnedNode)
      && inScrollerView(root, pinnedNode)) return pinnedNode;
    return topVisibleNode(root);
  }

  /* When the reset button is hidden, the browser loses the focused element and
     resets the scroll. Focus is first given to the area inside the box. */
  function parkResetFocus(root) {
    const ae = document.activeElement;
    if (!ae || !ae.classList || !ae.classList.contains('ctrl-reset') || !root.contains(ae)) return;
    const ctrl = ae.closest ? ae.closest('.ctrl') : null;
    const stay = ctrl && ctrl.querySelector ? ctrl.querySelector('input, select, textarea') : null;
    try { (stay || root).focus({ preventScroll: true }); } catch (e) { /* focus cannot be given */ }
  }

  function applySectionsScroll(root, prevScroll) {
    if (!root || !root.isConnected) return;
    const want = prevScroll == null ? sectionsScrollWant : prevScroll;
    const max = Math.max(0, root.scrollHeight - root.clientHeight);
    const next = Math.min(want, max);
    if (root.scrollTop !== next) root.scrollTop = next;
  }

  function saveCategoryScroll(catId) {
    const root = $('sections');
    if (!root || !catId) return;
    categoryScrollById.set(catId, root.scrollTop);
  }

  /* The label text itself. The reset button is inside the label; its
     it was making the text miss the match and jump to the layer header. */
  function boxLabel(node) {
    if (!node) return '';
    const lbl = (node.classList && node.classList.contains('ctrl') && node.querySelector)
      ? node.querySelector('.lbl') : null;
    const src = lbl || node;
    let text = '';
    const kids = src.childNodes ? [...src.childNodes] : [];
    for (const n of kids) {
      if (n.nodeType === 3) text += n.nodeValue || '';
    }
    if (!text.trim() && src.querySelector) {
      const spans = src.querySelectorAll ? src.querySelectorAll('span') : [];
      for (const s of spans) {
        if (s.classList && s.classList.contains('fold-caret')) continue;
        if (s.textContent) { text = s.textContent; break; }
      }
    }
    if (!text.trim() && src.textContent) text = src.textContent;
    return text.replace(/\s+/g, ' ').trim().slice(0, 80);
  }

  function anchorBoxOf(el) {
    if (!el || !el.closest) return null;
    return el.closest('.ctrl, .layer-tab, .fold-head, .layer-name');
  }

  function layerOf(el) {
    return (el && el.closest) ? el.closest('.layer') : null;
  }

  function tabKeyOf(node) {
    if (!node || !node.classList) return '';
    if (node.classList.contains('layer-tab')) return node.getAttribute('data-k') || '';
    const pane = node.closest ? node.closest('.layer-pane') : null;
    if (!pane || !pane.parentElement || !pane.parentElement.querySelector) return '';
    const active = pane.parentElement.querySelector('.layer-tab.active');
    return active ? (active.getAttribute('data-k') || '') : '';
  }

  function foldKeyOf(node) {
    if (!node || !node.classList) return '';
    const fold = node.classList.contains('fold-head')
      ? node.parentElement
      : (node.closest ? node.closest('.fold') : null);
    if (!fold || !fold.querySelector) return '';
    const head = fold.querySelector('.fold-head') || node;
    const stable = head.getAttribute && (head.getAttribute('data-anchor') || head.getAttribute('data-path'));
    return stable || boxLabel(head);
  }

  function anchorIdentity(box) {
    const kind = box.classList.contains('layer-tab') ? 'tab'
      : box.classList.contains('fold-head') ? 'fold'
      : box.classList.contains('layer-name') ? 'name' : 'ctrl';
    /* The text that appears changes after translation. Match path or source
       is on the label; Otherwise, it will be reduced to the text on the screen. */
    const stable = box.getAttribute && (box.getAttribute('data-path') || box.getAttribute('data-anchor'));
    const label = stable || boxLabel(box);
    return {
      kind,
      label,
      tabKey: tabKeyOf(box),
      fold: kind === 'fold' ? label : foldKeyOf(box),
    };
  }

  function sameIdentity(a, b) {
    return a.kind === b.kind && a.label === b.label && a.tabKey === b.tabKey && a.fold === b.fold;
  }

  /* The location of the interacted box on the screen. Slider or selection box
     under the label; Aligning it to the label was scrolling the page with each click.
     The same text can appear in more than one box (body and tab). tab,
     folding headboard and bench separate them. */
  function sectionAnchor(root) {
    if (!root) return null;
    const box = touchedBox(root) || topVisibleBox(root);
    if (!box || !box.classList || !box.getBoundingClientRect) return null;
    const id = anchorIdentity(box);
    if (!id.label) return null;
    const layer = layerOf(box);
    const nameEl = layer && layer.querySelector ? layer.querySelector('.layer-name b') : null;
    const layerId = layer && layer.getAttribute ? (layer.getAttribute('data-id') || '') : '';
    const host = layer || root;
    const boxes = host.querySelectorAll ? [...host.querySelectorAll('.ctrl, .layer-tab, .fold-head, .layer-name')] : [];
    let nth = 0;
    for (const n of boxes) {
      if (n === box) break;
      if (n.classList && sameIdentity(anchorIdentity(n), id)) nth++;
    }
    return {
      layerId,
      layer: nameEl && nameEl.textContent ? nameEl.textContent : '',
      kind: id.kind,
      label: id.label,
      tabKey: id.tabKey,
      fold: id.fold,
      nth,
      top: box.getBoundingClientRect().top,
    };
  }

  function findAnchorNode(root, anchor) {
    if (!anchor || !anchor.label || !root.querySelectorAll) return null;
    let host = root;
    if (anchor.layerId) {
      host = null;
      const layers = root.querySelectorAll('.layer');
      for (let i = 0; i < layers.length; i++) {
        const n = layers[i];
        if (n.getAttribute && n.getAttribute('data-id') === anchor.layerId) { host = n; break; }
      }
      if (!host) return null;
    } else if (anchor.layer) {
      host = null;
      for (const n of root.querySelectorAll('.layer')) {
        const b = n.querySelector && n.querySelector('.layer-name b');
        if (b && b.textContent === anchor.layer) { host = n; break; }
      }
      if (!host) return null;
    }
    const boxes = [...host.querySelectorAll('.ctrl, .layer-tab, .fold-head, .layer-name')];
    const hits = [];
    for (const n of boxes) {
      if (!n.classList) continue;
      const id = anchorIdentity(n);
      if (sameIdentity(id, anchor)) hits.push(n);
    }
    if (hits.length) return hits[Math.min(anchor.nth || 0, hits.length - 1)];
    if (anchor.tabKey) {
      for (const n of host.querySelectorAll('.layer-tab')) {
        if (n.getAttribute && n.getAttribute('data-k') === anchor.tabKey) return n;
      }
    }
    if (anchor.fold) {
      for (const n of host.querySelectorAll('.fold-head')) {
        if (boxLabel(n) === anchor.fold) return n;
      }
    }
    if (anchor.layer && host.querySelector) return host.querySelector('.layer-name');
    return null;
  }

  /* One target. Type the old pixel first and then search for the box, in between
     its location showed a square. */
  function anchoredScroll(root, anchor, prevScroll) {
    const max = Math.max(0, root.scrollHeight - root.clientHeight);
    const found = anchor ? findAnchorNode(root, anchor) : null;
    if (!found || !found.getBoundingClientRect) return Math.min(Math.max(0, prevScroll || 0), max);
    const next = root.scrollTop + (found.getBoundingClientRect().top - anchor.top);
    return Math.min(Math.max(0, next), max);
  }

  /* The open subtab's own scrolling. If it is reset when the page is reloaded
     control beams up. The layer ID distinguishes the second layer of the same name. */
  function captureLayerPaneScroll(root) {
    const map = new Map();
    if (!root || !root.querySelectorAll) return map;
    const panes = root.querySelectorAll('.layer-pane.open');
    for (let i = 0; i < panes.length; i++) {
      const pane = panes[i];
      const layer = pane.closest ? pane.closest('.layer') : null;
      const id = layer && layer.getAttribute ? layer.getAttribute('data-id') : '';
      if (id) map.set(id, pane.scrollTop || 0);
    }
    return map;
  }

  function restoreLayerPaneScroll(root, map) {
    if (!root || !map || !map.size || !root.querySelectorAll) return;
    const panes = root.querySelectorAll('.layer-pane.open');
    for (let i = 0; i < panes.length; i++) {
      const pane = panes[i];
      const layer = pane.closest ? pane.closest('.layer') : null;
      const id = layer && layer.getAttribute ? layer.getAttribute('data-id') : '';
      if (!id || !map.has(id)) continue;
      const max = Math.max(0, (pane.scrollHeight || 0) - (pane.clientHeight || 0));
      const next = Math.min(map.get(id), max);
      if (pane.scrollTop !== next) pane.scrollTop = next;
    }
  }

  /* Redraw from the background (MCP, preset change, word
     library, lighting devices, remote control).

     These were calling render() directly: the user would render a slider
     Even when dragging, the whole category is rebuilt from scratch, the slider cursor
     It was being ripped out from under him. Now:
       - drawn only if the relevant category is open (cats is given); else
         When you switch to a category, it is already drawn from scratch,
       - requests in the same square are reduced to a single drawing,
       - If the mouse is pressed while it is on the panel, it is waited until it is released. */
  /* Categories showing preset list: MilkDrop and custom mode selector
     (Stage), Studio, Library, Clip Deck and Auto VJ (Control). */
  const PRESET_CATS = ['scene', 'studio', 'library', 'control'];
  let renderWanted = false;
  let renderRaf = 0;
  let pointerHeld = false;
  /* When the drop-down list or color picker opens, the pointerup does not appear on the page at all.
     may not come; If the printed flag is stuck, the background drawings will be
     waits until the next click. change/focusout also leaves it, at the latest
     After HOLD_MAX_MS the flag drops automatically. */
  const HOLD_MAX_MS = 8000;
  let holdTimer = 0;
  function holdPointer() {
    pointerHeld = true;
    if (holdTimer) clearTimeout(holdTimer);
    holdTimer = setTimeout(releasePointer, HOLD_MAX_MS);
  }
  function scheduleRender(cats) {
    if (Array.isArray(cats) && cats.indexOf(activeCategory) < 0) return;
    renderWanted = true;
    if (pointerHeld || renderRaf) return;
    renderRaf = requestAnimationFrame(() => {
      renderRaf = 0;
      if (!renderWanted || pointerHeld) return;
      renderWanted = false;
      render();
      /* Can complete cfg while drawing panels (like layer list);
         Preview to see the final version. */
      if (window.SVPreview) window.SVPreview.setConfig(cfg);
    });
  }
  function releasePointer() {
    if (holdTimer) { clearTimeout(holdTimer); holdTimer = 0; }
    if (!pointerHeld) return;
    pointerHeld = false;
    if (renderWanted) scheduleRender();
  }

  function render() {
    renderWanted = false;
    if (window.PhaseSceneUX) window.PhaseSceneUX.ensure(cfg);
    const root = $('sections');
    const paneScroll = captureLayerPaneScroll(root);
    /* When changing the category, the old page's box is not searched on the new page: the same
       A control called can also be in another category. Location registered there
       valid. */
    const switching = pendingCategoryScrollId === activeCategory;
    const anchor = switching ? null : sectionAnchor(root);
    let prevScroll;
    if (switching) {
      prevScroll = categoryScrollById.has(activeCategory)
        ? categoryScrollById.get(activeCategory)
        : 0;
      pendingCategoryScrollId = null;
    } else {
      prevScroll = root.scrollTop;
    }
    holdSectionsFocus(root);
    if (window.SVPreview) window.SVPreview.setConfig(cfg);
    root.innerHTML = '';

    const cat = CATEGORIES.find((c) => c.id === activeCategory) || CATEGORIES[0];
    $('catTitle').textContent = tr(cat.title);
    $('catDesc').textContent = tr(cat.desc);

    const sections = sectionSchema().filter((s) => s.category === cat.id && (!s.show || s.show()));
    if (cat.id === 'scene') {
      const layersIndex = sections.findIndex(s => s.id === 'layers');
      if (layersIndex >= 0) {
        const layers = sections.splice(layersIndex, 1)[0];
        sections.splice(sections.findIndex(s => s.id === 'colorPresets') + 1, 0, layers);
      }
    }
    root.classList.toggle('single', sections.length === 1 || sections.every((s) => s.wide));

    // If there is nothing to reset (e.g. bookshelf) do not hold the button in vain
    const resettable = sections.some((s) => sectionShowsResetChrome(s) && countModified(sectionPaths(s)) > 0);
    $('catResetBtn').classList.toggle('hidden', !resettable);

    sections.forEach((sec) => {
      const card = buildCard(sec);
      if (card) root.appendChild(card);
    });

    renderNav();
    /* In this task, the location is written after the height is measured and the grill is fitted.
       A second assignment in the next frame was the back and forth that the user saw. */
    sectionsScrollWant = prevScroll;
    layoutCards(root);
    restoreLayerPaneScroll(root, paneScroll);
    void root.offsetHeight;
    const widthBeforeScroll = root.clientWidth;
    applySectionsScroll(root, anchoredScroll(root, anchor, prevScroll));
    if (root.clientWidth !== widthBeforeScroll) {
      layoutCards(root, root._svCards);
      applySectionsScroll(root, anchoredScroll(root, anchor, prevScroll));
    }
    sectionsScrollWant = root.scrollTop;
    pinnedNode = anchor ? findAnchorNode(root, anchor) : null;
  }

  /* CARD LAYOUT (#622, #695).

     The first layout arranged the cards row by row; big under short card
     There was a gap left. #622 do this with a 4 px row masonry grid
     solved it, but the place of the card in that grid was calculated from its size: a card
     When it was opened and closed, the next cards moved to another column (a folding card).
     the title was moving the card in the other column by 916 px). Downsizing is next
     Since it was not applied until the full drawing, the gap was suddenly closed.

     Now the cards are placed in columns and remain in the column:
       - the wide card is its own row;
       - the half cards in between are a strip. The number of columns in the ribbon depends on the window.
         It is calculated according to the number of cards, not more than the number of cards (single card is full
         width, two cards half half);
       - the card is placed in the shortest column according to the order and this column is divided into categories.
         and it is remembered as long as the number of columns remains the same. When the card grows and shrinks
         only the cards below it in the same column slide.
     When the number of columns changes (window size), the layout is reestablished. */
  const MIN_COL = 330; // px — minmax(330px, 1fr) value of old grid
  const COL_GAP = 14; // px — admin.css .sections / .sec-band gap
  const columnPlans = new Map(); // "category|column" -> Map(card -> column)
  let sectionsRO = null;
  let sectionsCols = 0;

  function columnCount(root) {
    if (root.classList.contains('single')) return 1;
    const cs = getComputedStyle(root);
    const avail = root.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
    return Math.max(1, Math.floor((avail + COL_GAP) / (MIN_COL + COL_GAP)));
  }

  function buildBand(cards, n, plan) {
    const cols = Math.max(1, Math.min(n, cards.length));
    const band = el('div', { class: 'sec-band' });
    band.style.setProperty('--cols', String(cols));
    const colEls = [];
    for (let i = 0; i < cols; i++) {
      const c = el('div', { class: 'sec-col' });
      colEls.push(c);
      band.appendChild(c);
    }
    return { band, colEls, cols, cards, plan };
  }

  /* The strip is filled while on the page: found by measuring the shortest column. */
  function fillBand(b) {
    for (const card of b.cards) {
      const id = card.getAttribute('data-card') || '';
      let col = b.plan.has(id) ? b.plan.get(id) : -1;
      if (!(col >= 0 && col < b.cols)) {
        col = 0;
        let best = Infinity;
        for (let i = 0; i < b.cols; i++) {
          const h = b.colEls[i].offsetHeight;
          if (h < best - 0.5) { best = h; col = i; }
        }
        b.plan.set(id, col);
      }
      b.colEls[col].appendChild(card);
    }
  }

  function layoutCards(root, given) {
    const cards = given || [...root.children].filter((c) => c.classList && c.classList.contains('card'));
    root._svCards = cards;
    const n = columnCount(root);
    sectionsCols = n;
    const key = activeCategory + '|' + n;
    if (!columnPlans.has(key)) columnPlans.set(key, new Map());
    const plan = columnPlans.get(key);
    root.textContent = '';
    const bands = [];
    let run = [];
    const flush = () => {
      if (!run.length) return;
      const b = buildBand(run, n, plan);
      root.appendChild(b.band);
      bands.push(b);
      run = [];
    };
    for (const c of cards) {
      if (n === 1 || c.classList.contains('wide')) { flush(); root.appendChild(c); }
      else run.push(c);
    }
    flush();
    bands.forEach(fillBand);
    watchSectionsWidth(root);
  }

  /* When the number of columns changes, reestablish the layout with the same card nodes.
     The box on the screen remains in place. */
  function watchSectionsWidth(root) {
    if (sectionsRO || !window.ResizeObserver) return;
    sectionsRO = new ResizeObserver(() => {
      if (!root.isConnected || !root._svCards) return;
      if (columnCount(root) === sectionsCols) return;
      const pin = pinElement(root);
      const before = pin && pin.getBoundingClientRect ? pin.getBoundingClientRect().top : null;
      layoutCards(root, root._svCards);
      if (pin && pin.isConnected) nudgeScroll(root, pin, before);
    });
    sectionsRO.observe(root);
  }

  // A single card: title + grouped controls (+ advanced)
  function buildCard(sec) {
    const visible = sec.controls.filter((def) => !def.show || def.show());
    // tail: action panels (e.g. export button) last, in the advanced block
    // - so that the settings do not come after the "start" button
    const basics = visible.filter((d) => !d.advanced && !d.tail);
    const advanced = visible.filter((d) => d.advanced && !d.tail);
    const tail = visible.filter((d) => d.tail);
    const showAdvanced = advancedOn;

    const modCount = sectionShowsResetChrome(sec) ? countModified(sectionPaths(sec)) : 0;
    const head = el('div', { class: 'card-head' }, [
      el('span', { class: 'ico', icon: sec.icon }),
      el('div', { class: 'ch-main' }, [
        el('h3', { text: tr(sec.title) }),
        sec.desc ? el('div', { class: 'desc', text: tr(sec.desc) }) : null,
      ]),
      el('div', { class: 'ch-actions' }, [
        modCount > 0
          ? el('span', { class: 'chip-mod', text: String(modCount), title: tr('Changed settings compared to defaults') })
          : null,
        modCount > 0
          ? el('button', {
              class: 'icon-btn small',
              type: 'button',
              icon: 'reset',
              title: tr('Reset this section to defaults'),
              onclick: () => resetSection(sec),
            })
          : null,
      ]),
    ]);

    const card = el('div', { class: 'card' + (sec.wide ? ' wide' : ''), 'data-card': sec.id }, [head]);
    appendGrouped(card, basics);

    if (advanced.length) {
      if (showAdvanced) {
        appendGrouped(card, advanced, true);
      } else {
        card.appendChild(
          el('button', {
            class: 'adv-summary',
            type: 'button',
            title: 'Shows additional controls. Hidden settings remain active.',
            onclick: () => setAdvanced(true),
            html:
              '<span class="caret"></span><span>Показать дополнительные настройки</span>' +
              '<span class="count">' + advanced.length + '</span>',
          })
        );
      }
    }
    if (tail.length) appendGrouped(card, tail);
    return card;
  }

  // Add controls under subheadings according to the "group" field
  function appendGrouped(card, defs, isAdvanced) {
    if (!defs.length) return;
    let currentGroup = null;
    let host = null;

    const openGroup = (name) => {
      const wrap = el('div', { class: 'group' });
      if (name) wrap.appendChild(el('div', { class: 'group-label', text: name }));
      card.appendChild(wrap);
      return wrap;
    };

    defs.forEach((def, i) => {
      const group = def.group || null;
      if (i === 0 || group !== currentGroup) {
        currentGroup = group;
        // If the first group of the advanced block is unnamed, have it titled "Advanced"
        const label = group || (isAdvanced && i === 0 ? 'Advanced' : null);
        host = openGroup(label);
      }
      const c = buildControl(def);
      if (!c) return;
      if (def.label) c.setAttribute('data-anchor', String(def.label).slice(0, 80));
      if (def.path) {
        c.setAttribute('data-path', def.path);
        if (isModified(def.path)) c.classList.add('modified');
        // Undo single setting: no need to reset entire partition
        const lbl = c.querySelector('label.lbl');
        if (lbl && defaultAt(def.path) !== undefined) {
          lbl.appendChild(
            el('button', {
              class: 'ctrl-reset',
              type: 'button',
              icon: 'reset',
              title: 'Reset this setting to its default',
              onclick: (e) => {
                e.preventDefault();
                resetPath(def.path);
              },
            })
          );
        }
      }
      host.appendChild(c);
    });
  }

  // Reset a single setting to default (no confirmation required — easy to undo)
  function resetPath(path) {
    const dv = defaultAt(path);
    if (dv === undefined) return;
    setPath(cfg, path, window.SV.clone(dv));
    /* Redraw reads the position while the reset button is still in focus.
       If push runs first, the button is hidden and scrolling returns to the beginning. */
    render();
    push(true);
  }

  // Refresh "different from default" indicators without redrawing them.
  // The card cannot be reset while the slider is being dragged (focus and drag are broken),
  // so only points and counters are updated.
  function refreshModifiedMarks() {
    const root = $('sections');
    if (!root) return;
    parkResetFocus(root);
    const pin = pinElement(root);
    const before = pin && pin.getBoundingClientRect ? pin.getBoundingClientRect().top : null;
    root.querySelectorAll('.ctrl[data-path]').forEach((node) => {
      node.classList.toggle('modified', isModified(node.getAttribute('data-path')));
    });
    /* Layer-internal (attachDefault) controls: no config path; get/defVal
       live on _svSyncModified. Path-based refresh does not touch them;
       this keeps per-control reset visibility instant on change. */
    root.querySelectorAll('.ctrl[data-sv-local-def]').forEach((node) => {
      if (typeof node._svSyncModified === 'function') node._svSyncModified();
    });

    const sections = sectionSchema().filter((s) => s.category === activeCategory && (!s.show || s.show()));
    /* Cards are in columns; document order is not chapter order. It is found by card ID. */
    const cardOf = {};
    root.querySelectorAll('.card[data-card]').forEach((c) => { cardOf[c.getAttribute('data-card')] = c; });
    sections.forEach((sec) => {
      const card = cardOf[sec.id];
      if (!card) return;
      const n = sectionShowsResetChrome(sec) ? countModified(sectionPaths(sec)) : 0;
      let chip = card.querySelector('.chip-mod');
      const acts = card.querySelector('.ch-actions');
      if (n > 0 && !chip && acts) {
        // Badge and reset button appear if the card has been changed from scratch
        acts.appendChild(el('span', { class: 'chip-mod', title: 'Changed settings compared to defaults' }));
        acts.appendChild(
          el('button', {
            class: 'icon-btn small', type: 'button', icon: 'reset',
            title: 'Reset this section to defaults',
            onclick: () => resetSection(sec),
          })
        );
        chip = card.querySelector('.chip-mod');
      }
      if (chip) {
        chip.textContent = String(n);
        chip.classList.toggle('hidden', n === 0);
        const btn = card.querySelector('.ch-actions .icon-btn');
        if (btn) btn.classList.toggle('hidden', n === 0);
      }
    });

    renderNav();
    const resettable = sections.some((s) => sectionShowsResetChrome(s) && countModified(sectionPaths(s)) > 0);
    const catBtn = $('catResetBtn');
    if (catBtn) catBtn.classList.toggle('hidden', !resettable);
    nudgeScroll(root, pin, before);
  }

  function setAdvanced(on) {
    advancedOn = !!on;
    localStorage.setItem('sv-advanced', advancedOn ? '1' : '0');
    const box = $('advToggle');
    if (box) box.checked = advancedOn;
    render();
  }

  async function resetSection(sec) {
    if (sec && sec.hideCardReset) return;
    const paths = sectionPaths(sec);
    if (!paths.length) return;
    const ok = await svConfirm('Settings in this section will return to defaults.', { danger: true, okText: 'Reset section' });
    if (!ok) return;
    /* Ready Templates: whole-object SCENE_KEYS restore (not leaf setPath).
       Leaf reset missed array/object identity and left layerStack on, so
       the next syncStackState re-dirtied visualizer.type back to 'none'. */
    if (sec.id === 'templates' && window.SVTemplates && typeof window.SVTemplates.resetScene === 'function') {
      window.SVTemplates.resetScene(cfg, {
        defaultConfig: window.SV.defaultConfig,
        clone: window.SV.clone,
      });
      if (window.SVTemplatePanel && typeof window.SVTemplatePanel.clearLastApplied === 'function') {
        window.SVTemplatePanel.clearLastApplied();
      }
    } else {
      // This machine's default is (platformAdjust); badge looks at the same value
      const defaults = effectiveDefaults();
      paths.forEach((p) => {
        const dv = getPath(defaults, p);
        if (dv !== undefined) setPath(cfg, p, window.SV.clone(dv));
      });
    }
    render();
    push(true);
  }

  // --------------------------------------------------------------------------
  // Search — to find every setting in all categories in one box.
  // New settings are automatically searchable when added to the schema; your interface
  // This is the main reason why it doesn't get more complicated as it grows.
  // --------------------------------------------------------------------------
  function tr(s) {
    return (window.SVI18n && window.SVI18n.t ? window.SVI18n.t(s) : s) || s;
  }

  /* Platform. No process in browser context; It gives preload.
     Windows is assumed as a backup: this file is only for the application's files.
     runs in and historically the only platform was Windows. */
  const PLATFORM = (typeof window !== 'undefined' && window.SV_PLATFORM) ||
    { os: 'win32', isWindows: true, isMac: false, isLinux: false };
  const isWindows = () => !!PLATFORM.isWindows;

  /* THE ONLY list of light modes. The OpenRGB panel also uses this; two separate
     If there were a list, the same mode would appear on two cards with two different names. */

  function buildSearchIndex() {
    const out = [];
    sectionSchema().forEach((sec) => {
      const cat = CATEGORIES.find((c) => c.id === sec.category);
      if (!cat) return;
      /* The hidden section SHOULD NOT be searchable: once found and clicked, it will go nowhere.
         A result that doesn't work is worse than not getting anything at all. */
      if (sec.show && !sec.show()) return;
      out.push({
        kind: 'section',
        icon: sec.icon,
        label: sec.title,
        category: sec.category,
        categoryTitle: cat.title,
        section: sec.title,
        path: null,
        advanced: false,
      });
      sec.controls.forEach((def) => {
        if (!def.label || !def.path) return;
        out.push({
          kind: 'control',
          icon: sec.icon,
          label: def.label,
          category: sec.category,
          categoryTitle: cat.title,
          section: sec.title,
          path: def.path,
          advanced: !!def.advanced,
        });
      });
    });
    return out;
  }

  function searchEntries(query) {
    const q = query.trim().toLocaleLowerCase(window.SVI18n?.locale === 'en' ? 'en' : 'ru');
    if (!q) return [];
    const score = (e) => {
      // Matches are sought on both the Turkish key and the displayed translation
      const hay = [e.label, tr(e.label), e.section, tr(e.section), e.categoryTitle, tr(e.categoryTitle)];
      let best = -1;
      hay.forEach((h, i) => {
        const idx = (h || '').toLocaleLowerCase(window.SVI18n?.locale === 'en' ? 'en' : 'ru').indexOf(q);
        if (idx < 0) return;
        // Tag match is more valuable than section/category match, match from the beginning is even more valuable
        const weight = i < 2 ? 0 : i < 4 ? 40 : 80;
        const s = weight + idx;
        if (best < 0 || s < best) best = s;
      });
      return best;
    };
    return buildSearchIndex()
      .map((e) => ({ e, s: score(e) }))
      .filter((x) => x.s >= 0)
      .sort((a, b) => a.s - b.s || a.e.label.length - b.e.label.length)
      .slice(0, 40)
      .map((x) => x.e);
  }

  function renderSearchResults(query) {
    const box = $('searchResults');
    if (!box) return;
    const items = searchEntries(query);
    box.innerHTML = '';
    if (!query.trim()) {
      box.classList.add('hidden');
      return;
    }
    box.classList.remove('hidden');
    if (!items.length) {
      box.appendChild(el('div', { class: 'sr-empty', text: tr('No matching settings found.') }));
      return;
    }
    items.forEach((e, i) => {
      box.appendChild(
        el('button', { class: 'sr-item' + (i === 0 ? ' active' : ''), type: 'button', onclick: () => jumpTo(e) }, [
          el('span', { class: 'sr-ico', icon: e.icon }),
          el('span', { class: 'sr-main' }, [
            el('div', { class: 'sr-label', text: tr(e.label) }),
            el('div', { class: 'sr-path', text: tr(e.categoryTitle) + ' › ' + tr(e.section) }),
          ]),
          e.advanced ? el('span', { class: 'sr-tag', text: tr('Advanced') }) : null,
        ])
      );
    });
  }

  // Go to search result: open category, show advanced if necessary, highlight control
  function jumpTo(entry) {
    const input = $('searchInput');
    if (input) input.value = '';
    $('searchResults').classList.add('hidden');

    if (entry.advanced && !advancedOn) {
      advancedOn = true;
      localStorage.setItem('sv-advanced', '1');
      const box = $('advToggle');
      if (box) box.checked = true;
    }
    if (entry.category !== activeCategory) {
      saveCategoryScroll(activeCategory);
      pendingCategoryScrollId = entry.category;
    }
    activeCategory = entry.category;
    localStorage.setItem('sv-category', activeCategory);
    render();

    requestAnimationFrame(() => {
      const root = $('sections');
      let target = null;
      if (entry.path) target = root.querySelector('[data-path="' + entry.path + '"]');
      if (!target) {
        // Go to chapter title
        const cards = Array.from(root.querySelectorAll('.card'));
        const card = cards.find((c) => {
          const h = c.querySelector('h3');
          return h && (h.textContent === entry.section || h.textContent === tr(entry.section));
        });
        target = card;
      }
      if (!target) return;
      target.scrollIntoView({ block: 'center', behavior: 'smooth' });
      target.classList.remove('flash');
      void target.offsetWidth; // Restart the highlight animation.
      target.classList.add('flash');
      setTimeout(() => target.classList.remove('flash'), 1800);
    });
  }

  async function resetCategory(catId) {
    const cat = CATEGORIES.find((c) => c.id === catId);
    if (!cat) return;
    const ok = await svConfirm('All settings in this category will return to their defaults.', { danger: true, okText: 'Reset category' });
    if (!ok) return;
    const defaults = effectiveDefaults();
    sectionSchema()
      .filter((s) => s.category === catId && (!s.show || s.show()))
      .forEach((sec) => {
        if (!sectionShowsResetChrome(sec)) return;
        sectionPaths(sec).forEach((p) => {
          const dv = getPath(defaults, p);
          if (dv !== undefined) setPath(cfg, p, window.SV.clone(dv));
        });
      });
    push(true);
    render();
  }

  // --------------------------------------------------------------------------
  // Ekranlar
  // --------------------------------------------------------------------------
  /* Multiple display selection.

     The visualization now opens in a separate window on EVERY selected screen. top
     The button on the bar shows the summary of the selection, there are checkboxes in the drop-down menu.
     cfg.display.ids maintains the list; cfg.display.id for compatibility with older versions
     continues to project the first screen. */
  function syncSelectedDisplays() {
    cfg.display = cfg.display || {};
    // Extract displays that are no longer connected. The empty list remains empty:
    // When the user removes all the boxes, a screen back is not selected.
    selectedDisplayIds = selectedDisplayIds.filter((id) => displays.some((d) => d.id === id));
    cfg.display.ids = selectedDisplayIds.slice();
    cfg.display.id = selectedDisplayIds[0] != null ? selectedDisplayIds[0] : null;
    /* Identity is not permanent; The trace of the screen finds it again when the identity changes. */
    if (window.SVDisplayMatch) cfg.display.prints = window.SVDisplayMatch.prints(selectedDisplayIds, displays);
  }

  /* Snaps the saved selection to connected displays (shared/display-match.js).
     Returns true if the list is different from the one in the record; The caller must record. */
  function adoptDisplaySelection(saved) {
    if (window.SVDisplayMatch) {
      const r = window.SVDisplayMatch.resolve(saved, displays);
      selectedDisplayIds = r.ids.slice();
      return r.changed;
    }
    const ids = saved && Array.isArray(saved.ids) && saved.ids.length
      ? saved.ids
      : (saved && saved.id != null ? [saved.id] : []);
    selectedDisplayIds = ids.map(Number);
    return false;
  }

  function displaySummary() {
    if (!selectedDisplayIds.length) return 'No display selected';
    if (selectedDisplayIds.length === 1) {
      const d = displays.find((x) => x.id === selectedDisplayIds[0]);
      return d ? d.label : 'Display';
    }
    return selectedDisplayIds.length + ' displays selected';
  }

  function renderDisplays() {
    syncSelectedDisplays();
    const btn = $('displayBtn');
    const menu = $('displayMenu');
    if (!btn || !menu) return;

    btn.textContent = displaySummary();
    btn.title = selectedDisplayIds
      .map((id) => (displays.find((d) => d.id === id) || {}).label)
      .filter(Boolean)
      .join(', ');

    menu.innerHTML = '';
    displays.forEach((d) => {
      const box = el('input', {
        type: 'checkbox',
        onchange: (e) => {
          if (e.target.checked) {
            if (selectedDisplayIds.indexOf(d.id) === -1) selectedDisplayIds.push(d.id);
          } else {
            selectedDisplayIds = selectedDisplayIds.filter((x) => x !== d.id);
          }
          // User's choice: if all boxes are cleared, the empty list remains empty
          cfg.display = cfg.display || {};
          cfg.display.chosen = true;
          syncSelectedDisplays();
          push(false);
          renderDisplays();
          render(); // Also refresh the screen list in the Output category.
          // If the selection changes while visualization is on, windows instantly adapt
          if (visOpen) window.api.openVisualizer(selectedDisplayIds);
        },
      });
      box.checked = selectedDisplayIds.indexOf(d.id) >= 0;
      menu.appendChild(
        el('label', {}, [
          box,
          el('span', { translate: 'no', text: d.label }),
          el('span', { class: 'dm-sub', text: d.size.width + '×' + d.size.height }),
        ])
      );
    });
    menu.appendChild(
      el('div', {
        class: 'dm-note',
        text: 'If you select more than one display, the visualization opens on all of them at once. ESC closes them all.',
      })
    );

    const pipSep = el('div', { class: 'dm-sep' });
    menu.appendChild(pipSep);
    const pipBox = el('input', {
      type: 'checkbox',
      onchange: async (e) => {
        e.stopPropagation();
        const want = !!e.target.checked;
        if (want === floatingOpen) return;
        try {
          const r = await window.api.toggleFloating();
          if(r?.ok===false)throw new Error(r.message||r.code);
          floatingOpen = !!(r && r.open);
        } catch(err) { floatingOpen=false; svToast('Не удалось открыть плавающее окно: '+String(err.message||err),'err'); }
        updateFloatingToggles();
        render();
      },
    });
    pipBox.checked = !!floatingOpen;
    pipBox.setAttribute('data-sv-floating-toggle', '1');
    /* Stop mousedown so that the menu does not close when you click outside. */
    const pipRow = el('label', { class: 'dm-pip' }, [
      pipBox,
      el('span', { text: 'Floating window (PiP)' }),
    ]);
    pipRow.addEventListener('click', (e) => e.stopPropagation());
    menu.appendChild(pipRow);

  }

  // Open/close menu and close when click outside
  function setupDisplayMenu() {
    const btn = $('displayBtn');
    const menu = $('displayMenu');
    if (!btn || !menu) return;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const open = menu.classList.toggle('hidden') === false;
      btn.setAttribute('aria-expanded', String(open));
    });
    document.addEventListener('click', (e) => {
      if (menu.classList.contains('hidden')) return;
      if (menu.contains(e.target) || btn.contains(e.target)) return;
      menu.classList.add('hidden');
      btn.setAttribute('aria-expanded', 'false');
    });
  }

  // --------------------------------------------------------------------------
  // Blackout — "panic" button during broadcast
  //
  // It does NOT turn off the visualization: it turns the background solid black, the foreground effect off, and
  // remembers the previous view. Press again and it returns as is.
  // --------------------------------------------------------------------------
  let blackoutSaved = null;

  function isBlackedOut() {
    return !!blackoutSaved;
  }

  function toggleBlackout(opts) {
    const btn = $('blackoutBtn');
    if (blackoutSaved) {
      cfg.background = blackoutSaved.bg;
      cfg.visualizer = blackoutSaved.vis;
      cfg.images = blackoutSaved.images;
      cfg.media = blackoutSaved.media;
      cfg.logo = blackoutSaved.logo;
      cfg.text = blackoutSaved.text;
      cfg.layerStack = blackoutSaved.layerStack;
      cfg.layers = blackoutSaved.layers;
      blackoutSaved = null;
    } else {
      blackoutSaved = {
        bg: JSON.parse(JSON.stringify(cfg.background || {})),
        vis: JSON.parse(JSON.stringify(cfg.visualizer || {})),
        images: JSON.parse(JSON.stringify(cfg.images || {})),
        media: JSON.parse(JSON.stringify(cfg.media || {})),
        logo: JSON.parse(JSON.stringify(cfg.logo || {})),
        text: JSON.parse(JSON.stringify(cfg.text || {})),
        layerStack: JSON.parse(JSON.stringify(cfg.layerStack || {})),
        layers: JSON.parse(JSON.stringify(cfg.layers || [])),
      };
      cfg.background = Object.assign({}, cfg.background, { type: 'solid', solidColor: '#000000' });
      cfg.visualizer = Object.assign({}, cfg.visualizer, { type: 'none' });
      if (cfg.images) cfg.images.enabled = false;
      if (cfg.media) cfg.media.enabled = false;
      if (cfg.logo) cfg.logo.enabled = false;
      if (cfg.text) cfg.text.enabled = false;
      if (Array.isArray(cfg.layers)) {
        cfg.layers = cfg.layers.map((l) => Object.assign({}, l, { enabled: false }));
      }
    }
    if (btn) {
      btn.classList.toggle('on', !!blackoutSaved);
      window.SVIcons.set(btn, blackoutSaved ? 'sun' : 'moon', blackoutSaved ? 'Undo Blackout' : 'Blackout');
    }
    window.SVShow = window.SVShow || {};
    window.SVShow.blackout = !!blackoutSaved;
    /* The OSC packet writes the steps in order, going to the network once. */
    if (opts && opts.quiet) return;
    push(true);
    render();
  }

  // --------------------------------------------------------------------------
  // Durum
  // --------------------------------------------------------------------------
    function setStatus(open, displayIds, floating) {
    visOpen = open;
    if (typeof floating === 'boolean') floatingOpen = floating;
    const n = Array.isArray(displayIds) ? displayIds.length : open ? 1 : 0;
    $('statusDot').className = 'dot ' + (open ? 'on' : 'off');
    $('statusText').textContent = open ? (n > 1 ? n + ' open displays' : 'On') : 'Off';
    // In the narrow window, the writing is hidden, only the dot is visible; in status tooltip
    if ($('statusBox')) $('statusBox').title = tr($('statusText').textContent);
    // If the selection has changed, it can be reapplied while it is open.
    $('openBtn').disabled = false;
    $('closeBtn').disabled = !open;
    window.SVIcons.set($('openBtn'), 'play', open ? 'Apply Displays' : 'Open Visualizer');
    // While the visualizer is open, capture is already in progress; preview frames free
    syncPreviewSubscription();
    updateFloatingToggles();
  }

  /* audioUiKind tracks the last audio status: idle, capture, devices or err. Capture may start before the panel subscribes, so incoming levels promote idle/devices to capture. */
  let audioUiKind = 'idle';
  let audioCaptureDevice = null;
  let audioCaptureFromStatus = false; // true after onAudioSourceStatus started
  /* On retry, the same error occurs again; Closed topic with every attempt
     Do not reopen. It resets when capture starts. */
  let audioErrShown = null;

  function setAudioState(text, cls, icon) {
    const a = $('audioState');
    window.SVIcons.set(a, icon || '', text);
    a.title = text; // full text for long truncated device names
    a.className = 'audio-state' + (cls ? ' ' + cls : '');
  }

  /* Mirror loopback-helper resolveDevice + CAPTURE-START naming:
     'default' -> pickDefault device name; apps -> label; else device name.
     Joined with ' + ' so the status matches onAudioSourceStatus started. */
  function pickDefaultDeviceName() {
    const all = audioDevices || [];
    const d =
      all.find((x) => x.loopback && x.isDefault) ||
      all.find((x) => x.loopback) ||
      all.find((x) => x.kind === 'output' && x.isDefault) ||
      all.find((x) => x.kind === 'output') ||
      all.find((x) => x.isDefault) ||
      all[0] ||
      null;
    return d && d.name ? d.name : null;
  }

  function resolveSelectedCaptureLabel() {
    const audio = cfg && cfg.audio;
    const sources = (audio && Array.isArray(audio.sources) && audio.sources.length)
      ? audio.sources
      : (audio && audio.source ? [audio.source] : ['default']);
    const AA = window.SVAppAudio;
    const names = [];
    const seen = new Set();
    for (const s of sources) {
      let name = null;
      if (AA && AA.isAppSource(s)) name = s.label || s.match || null;
      else if (s === 'default') name = pickDefaultDeviceName();
      else if (s != null && s !== '') name = String(s);
      if (!name || seen.has(name)) continue;
      seen.add(name);
      names.push(name);
    }
    return names.length ? names.join(' + ') : null;
  }

  function markAudioCapturing(device) {
    if (device) audioCaptureDevice = device;
    const label = audioCaptureDevice || resolveSelectedCaptureLabel() || 'output';
    audioCaptureDevice = label;
    audioCaptureFromStatus = true;
    audioUiKind = 'capture';
    setAudioState('Capturing: ' + label, 'ok', 'record');
  }

  /* Promote waiting/device-list status when live meters show signal.
     Resolves the selected Audio Sources label so we do not need a
     re-select (started event) just to learn the device name. */
  function ensureAudioListeningFromLevels(d) {
    if (!d || audioUiKind === 'err') return;
    if (audioCaptureFromStatus && audioUiKind === 'capture') return;
    const signal = Math.max(+d.level || 0, +d.bass || 0, +d.mid || 0, +d.treble || 0);
    if (!(signal > 0.015)) return;
    const label = resolveSelectedCaptureLabel() || audioCaptureDevice;
    if (audioUiKind === 'capture' && audioCaptureDevice && audioCaptureDevice === label) return;
    audioCaptureDevice = label;
    audioUiKind = 'capture';
    if (label) setAudioState('Capturing: ' + label, 'ok', 'record');
    else setAudioState('Capturing: ' + (resolveSelectedCaptureLabel() || 'output'), 'ok', 'record');
  }

  /* It is written as scale, not width (see admin.css .meter .bar i,
     #621). Same value not rewritten: style declaration every time I write
     is considered changed. */
  function setMeter(id, v) {
    const s = 'scaleX(' + Math.min(1, Math.max(0, v || 0)).toFixed(3) + ')';
    const e = $(id);
    if (e && e.style.transform !== s) e.style.transform = s;
  }

  // --------------------------------------------------------------------------
  // Audio device diagnostics / automatic recovery
  // --------------------------------------------------------------------------
  function diagnosticText(result) {
    return window.SVI18n.audioDiagnostic(result, window.SVI18n.locale);
  }

  function applyAudioDiagnostic(result, showSuccess = false) {
    audioDevices = result?.devices || [];
    if (result?.ok) {
      // Keep an active capture label; enumerate success must not hide it.
      if (showSuccess && audioUiKind !== 'capture') {
        audioUiKind = 'devices';
        setAudioState(`${audioDevices.length} audio devices found`, 'ok', 'check');
      } else if (audioUiKind === 'capture' && !audioCaptureFromStatus) {
        // Device list just refreshed — resolve default -> real name for status.
        const label = resolveSelectedCaptureLabel();
        if (label && label !== audioCaptureDevice) {
          audioCaptureDevice = label;
          setAudioState('Capturing: ' + label, 'ok', 'record');
        }
      }
      $('banner').classList.add('hidden');
      return;
    }
    audioUiKind = 'err';
    setAudioState('Audio device diagnosis failed', 'err', 'warning');
    $('bannerDetail').textContent = diagnosticText(result);
    $('banner').classList.remove('hidden');
  }

  /* ANOTHER COPY AND SETTING CONFLICT (#564).

     The main process reports two things: other copies using the same settings folder
     (registry) and settings.json have changed outside of this copy
     (file guard). The two are separate bands, because one requires information and the other requires a decision.

     Copy line is being installed in pieces: literals like "installed", "startup"
     in separate node, version and path in separate node — where the dictionary matches the exact string
     A combined text for was never translated. */
  const COPY_KIND = { installed: 'installed', portable: 'portable', dev: 'development' };
  const COPY_ROLE = { selftest: 'self-test', screenshots: 'screenshot tool' };
  let copiesDismissed = '';
  let lastInstanceStatus = null;

  function copiesKey(list) {
    return (list || []).map((o) => o.pid + ':' + o.startedAt).sort().join(',');
  }

  function renderInstanceStatus(st) {
    lastInstanceStatus = st || null;
    const others = st && Array.isArray(st.others) ? st.others : [];
    const list = $('copiesList');
    if (list) {
      list.textContent = '';
      for (const o of others) {
        const at = new Date(o.startedAt || Date.now());
        const hhmm = String(at.getHours()).padStart(2, '0') + ':' + String(at.getMinutes()).padStart(2, '0');
        list.appendChild(el('li', null, [
          el('span', { text: COPY_ROLE[o.role] || COPY_KIND[o.kind] || String(o.kind || '') }),
          el('span', { text: ' · ' }),
          el('span', { class: 'copy-ver', text: 'v' + (o.version || '?') }),
          el('span', { text: ' · ' }),
          el('span', { text: 'started' }),
          el('span', { class: 'copy-time', text: ' ' + hhmm }),
          o.exe ? el('div', { class: 'copy-path', text: o.exe }) : null,
        ]));
      }
    }
    /* The closed warning comes back WHEN the replica set CHANGES: a newly opened
       the copy should not be hidden by an old "close". */
    const key = copiesKey(others);
    if (!others.length) copiesDismissed = '';
    $('copiesBanner').classList.toggle('hidden', !others.length || key === copiesDismissed);
    const conflict = !!(st && st.conflict);
    $('conflictBanner').classList.toggle('hidden', !conflict);
    if (!conflict) $('conflictError').classList.add('hidden');
  }

  function initInstanceBanners() {
    if (!window.api.instanceStatus) return;
    window.api.onInstanceStatus(renderInstanceStatus);
    window.api.instanceStatus().then(renderInstanceStatus).catch(() => {});
    $('copiesClose').addEventListener('click', () => {
      copiesDismissed = copiesKey(lastInstanceStatus && lastInstanceStatus.others);
      $('copiesBanner').classList.add('hidden');
    });
    const resolve = async (choice) => {
      const buttons = [$('conflictLoadBtn'), $('conflictKeepBtn')];
      buttons.forEach((b) => { b.disabled = true; });
      try {
        const r = await window.api.resolveSettingsConflict(choice);
        $('conflictError').classList.toggle('hidden', !!(r && r.ok));
      } catch {
        $('conflictError').classList.remove('hidden');
      } finally {
        buttons.forEach((b) => { b.disabled = false; });
      }
    };
    $('conflictLoadBtn').addEventListener('click', () => resolve('load'));
    $('conflictKeepBtn').addEventListener('click', () => resolve('keep'));
  }

  /* Application list INSTANT: constantly checking which application is the audio session
     is changing, caching would be misleading. */
  async function refreshAudioApps() {
    if (!window.api || !window.api.listAudioApps) return;
    try {
      audioApps = (await window.api.listAudioApps()) || [];
      if (window.api.appAudioStatus) appAudioStatus = await window.api.appAudioStatus();
    } catch (_) { audioApps = []; }
  }

  actions.toggleFloating = async () => {
    if (!window.api || !window.api.toggleFloating) return;
    try { await window.api.toggleFloating(); } catch { /* no bridge */ }
  };
  actions.floatingSizeS = () => { if (window.api && window.api.floatingSize) window.api.floatingSize('s'); };
  actions.floatingSizeM = () => { if (window.api && window.api.floatingSize) window.api.floatingSize('m'); };
  actions.floatingSizeL = () => { if (window.api && window.api.floatingSize) window.api.floatingSize('l'); };
  actions.floatingSnapBr = () => { if (window.api && window.api.floatingSnap) window.api.floatingSnap('br'); };
  actions.floatingSnapTr = () => { if (window.api && window.api.floatingSnap) window.api.floatingSnap('tr'); };
  actions.floatingSnapBl = () => { if (window.api && window.api.floatingSnap) window.api.floatingSnap('bl'); };
  actions.floatingSnapTl = () => { if (window.api && window.api.floatingSnap) window.api.floatingSnap('tl'); };

  actions.refreshDevices = async () => {
    // Do not clobber an active capture status while re-enumerating devices
    // (started handler may call refresh when a device name is missing).
    if (audioUiKind !== 'capture') {
      audioUiKind = 'idle';
      setAudioState(window.SVI18n?.locale === 'tr' ? 'Diagnosing audio devices…' : 'Diagnosing audio devices…');
    }
    const result = await window.api.diagnoseAudio();
    applyAudioDiagnostic(result, true);
    await refreshAudioApps();
    render();
  };

  actions.repairAudio = async () => {
    const button = $('repairAudioBtn');
    if (button) {
      button.disabled = true;
      button.textContent = window.SVI18n?.locale === 'tr' ? 'Repairing…' : 'Repairing…';
    }
    try {
      const result = await window.api.repairAudio();
      if (result?.cancelled) return;
      if (result?.ok) {
        applyAudioDiagnostic(result.diagnostic, true);
        render();
        return;
      }
      const diagnostic = result?.diagnostic || {};
      applyAudioDiagnostic(diagnostic, false);
      if (result?.repairError) {
        $('bannerDetail').textContent = `${result.repairError.message} [${result.repairError.code}]`;
      } else if (result?.requiresManualAction) {
        const suffix = window.SVI18n?.locale === 'tr'
          ? ' No safe automatic installation is available for this error; follow the recommendation above.'
          : ' No safe automatic installation is available for this error; follow the recommendation above.';
        $('bannerDetail').textContent = diagnosticText(diagnostic) + suffix;
      }
      $('banner').classList.remove('hidden');
    } catch (error) {
      $('bannerDetail').textContent = `${window.SVI18n?.locale === 'tr' ? 'Automatic repair could not start' : 'Automatic repair could not start'}: ${error.message}`;
      $('banner').classList.remove('hidden');
    } finally {
      if (button) {
        button.disabled = false;
        button.textContent = window.SVI18n?.locale === 'tr' ? 'Automatic Repair' : 'Automatic Repair';
      }
    }
  };

  // --------------------------------------------------------------------------
  // User color templates
  // --------------------------------------------------------------------------
  function uid(prefix) {
    return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }
  function ensurePresets() {
    if (!Array.isArray(cfg.userPresets)) cfg.userPresets = [];
    return cfg.userPresets;
  }

  actions.saveCurrentPreset = () => {
    const arr = ensurePresets();
    const colors = (cfg.background.gradient.colors || []).slice(0, 5);
    while (colors.length < 5) colors.push(colors[colors.length - 1] || '#000000');
    arr.push({ id: uid('up_'), name: 'My Template ' + (arr.length + 1), colors });
    push(true);
    render();
  };
  actions.applyUserPreset = (id) => {
    const p = ensurePresets().find((x) => x.id === id);
    if (!p) return;
    cfg.background.gradient.colors = (p.colors || []).slice();
    push(true);
    render();
  };
  actions.updateUserPreset = (id) => {
    const p = ensurePresets().find((x) => x.id === id);
    if (!p) return;
    p.colors = (cfg.background.gradient.colors || []).slice(0, 5);
    push(true);
    render();
  };
  actions.deleteUserPreset = async (id) => {
    if (!(await svConfirm('This color preset will be deleted.', { danger: true, okText: 'Delete' }))) return;
    cfg.userPresets = ensurePresets().filter((x) => x.id !== id);
    push(true);
    render();
  };
  actions.exportPresets = async () => {
    const arr = ensurePresets();
    if (!arr.length) { svToast('There are no presets to export.', 'warn'); return; }
    await window.api.exportJson('Phase-color-themes.json', { type: 'sv-presets', version: 1, presets: arr });
  };
  actions.importPresets = async () => {
    const r = await window.api.importJson('Import Color Presets');
    if (!r || !r.ok) { if (r && r.error) svToast('Import failed: ' + r.error, 'err'); return; }
    const incoming = Array.isArray(r.data) ? r.data : (r.data && r.data.presets) || [];
    if (!Array.isArray(incoming) || !incoming.length) { svToast('No presets were found in the file.', 'warn'); return; }
    const arr = ensurePresets();
    /* Colors must be as written by the panel (#rrggbb; #rgb is turned on).
       Formerly importing "#zzzzzz", "red", 123, card appears blank,
       applied, the gradient turned to gray noise. with invalid color
       the pattern is skipped and the count is reported. */
    const hex = (c) => {
      const s = typeof c === 'string' ? c.trim() : '';
      if (/^#[0-9a-f]{6}$/i.test(s)) return s.toLowerCase();
      if (/^#[0-9a-f]{3}$/i.test(s)) return ('#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3]).toLowerCase();
      return null;
    };
    let skipped = 0;
    let added = 0;
    incoming.forEach((p) => {
      const raw = p && Array.isArray(p.colors) ? p.colors.slice(0, 5) : [];
      const colors = raw.map(hex);
      if (!colors.length || colors.some((c) => !c)) { skipped++; return; }
      while (colors.length < 5) colors.push(colors[colors.length - 1]);
      arr.push({ id: uid('up_'), name: ((p && p.name) || 'Imported').toString(), colors });
      added++;
    });
    if (skipped) svToast('Templates with invalid colors skipped: ' + skipped, added ? 'warn' : 'err');
    push(true);
    render();
  };

  // --------------------------------------------------------------------------
  // Live preview setup
  // --------------------------------------------------------------------------
  function setupPreview() {
    if (!window.SVPreview) return;
    const pill = $('previewSource');

    const setPill = (live) => {
      if (!pill) return;
      pill.textContent = live ? 'Live' : 'Demo';
      pill.title = live
        ? 'Capturing real audio — click to switch back to the demo signal'
        : 'Driven by a sample signal — click to capture real audio';
      pill.classList.toggle('live', live);
      // Don't let the bars remain frozen when the real sound is cut off
      if (!live && !visOpen) ['mLevel', 'mBass', 'mMid', 'mTreble'].forEach((id) => setMeter(id, 0));
    };

    const ok = window.SVPreview.init({ onSourceChange: setPill });
    if (!ok) return; // preview failed: we don't want frames either (see syncPreviewSubscription)
    previewReady = true;
    setPill(false);
    window.SVPreview.setConfig(cfg);

    if (window.api.onNativeAudio) window.api.onNativeAudio((f) => window.SVPreview.ingest(f));

    // Actual audio capture only starts when requested. Visualizer already
    // When it is on, frames are free because capture continues; in this case automatic
    // It opens as .
    syncPreviewSubscription();

    if (pill) {
      pill.style.cursor = 'pointer';
      pill.addEventListener('click', () => {
        previewWantsLive = !previewWantsLive;
        localStorage.setItem('sv-preview-live', previewWantsLive ? '1' : '0');
        syncPreviewSubscription();
      });
    }

    // When the visualizer is closed, there is no 'audio-meter' from the main process; preview
    // If it's getting real sound, feed the level sticks through its analyzer.
    // (In the demo signal, the bars are deliberately left empty — meaning there is no real sound.)
    setInterval(() => {
      if (visOpen || !window.SVPreview.isLive() || window.SVPreview.isPaused()) return;
      const l = window.SVPreview.getLevels();
      if (!l) return;
      setMeter('mLevel', l.level);
      setMeter('mBass', l.bass);
      setMeter('mMid', l.mid);
      setMeter('mTreble', l.treble);
      ensureAudioListeningFromLevels(l);
    }, 50);

    const btn = $('previewToggle');
    if (btn) {
      btn.addEventListener('click', () => {
        const next = !window.SVPreview.isPaused();
        window.SVPreview.setPaused(next);
        window.SVIcons.set(btn, next ? 'play' : 'pause', '');
        btn.title = next ? 'Resume preview' : 'Pause preview';
        syncPreviewSubscription();
      });
    }
  }

  // Update whether the panel requests audio frames from the main process
  function syncPreviewSubscription() {
    if (!window.api.subscribePreview || !window.SVPreview) return;
    // If the preview could not be established, we do not want frames; otherwise the main process is nobody's
    // initiates a capture that he does not listen to
    if (!previewReady) {
      window.api.subscribePreview(false);
      return;
    }
    const paused = window.SVPreview.isPaused();
    const hasAnalysis = !!document.querySelector('.an-panel');
    window.api.subscribePreview(!paused && (previewWantsLive || visOpen || hasAnalysis));
  }
  window.SVAdmin = window.SVAdmin || {};
  window.SVAdmin.syncPreviewSubscription = syncPreviewSubscription;

  // --------------------------------------------------------------------------
  // Search field setup
  // --------------------------------------------------------------------------
  function setupSearch() {
    const input = $('searchInput');
    const box = $('searchResults');
    if (!input || !box) return;

    input.addEventListener('input', () => renderSearchResults(input.value));
    input.addEventListener('focus', () => {
      if (input.value.trim()) renderSearchResults(input.value);
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        input.value = '';
        box.classList.add('hidden');
        input.blur();
        return;
      }
      const items = Array.from(box.querySelectorAll('.sr-item'));
      if (!items.length) return;
      const idx = items.findIndex((x) => x.classList.contains('active'));
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const next = e.key === 'ArrowDown'
          ? Math.min(items.length - 1, idx + 1)
          : Math.max(0, idx - 1);
        items.forEach((x) => x.classList.remove('active'));
        items[next].classList.add('active');
        items[next].scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'Enter') {
        e.preventDefault();
        (items[idx < 0 ? 0 : idx] || items[0]).click();
      }
    });

    document.addEventListener('click', (e) => {
      if (!e.target.closest('.topsearch')) box.classList.add('hidden');
    });
    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) {
        e.preventDefault();
        input.focus();
        input.select();
      }
    });
  }

  // --------------------------------------------------------------------------
  // Scenes — named snapshot of the entire view
  // --------------------------------------------------------------------------
  function ensureScenes() {
    if (!Array.isArray(cfg.scenes)) cfg.scenes = [];
    return cfg.scenes;
  }

  function snapshotScene() {
    const data = {};
    SCENE_KEYS.forEach((k) => {
      if (cfg[k] !== undefined) data[k] = window.SV.clone(cfg[k]);
    });
    return data;
  }

  actions.saveScene = () => {
    const arr = ensureScenes();
    // Electron does not implement window.prompt (the call silently returns undefined), which
    // So the scene is created with the default name and the namespace is opened for editing.
    const name = tr('Scene ') + (arr.length + 1);
    const scene = { id: uid('sc_'), name, createdAt: Date.now(), data: snapshotScene() };
    arr.push(scene);
    sceneActionInFlight = true;
    activeSceneId = scene.id;
    push(true);
    sceneActionInFlight = false;
    render();
    renderScenes();
    // Select the namespace of the new scene so you can type the name immediately
    requestAnimationFrame(() => {
      const list = $('sceneList');
      const item = list && list.querySelector('.scene-item.active .scene-name');
      if (item) {
        item.focus();
        item.select();
      }
    });
  };

  actions.applyScene = (id, opts) => {
    const sc = ensureScenes().find((x) => x.id === id);
    if (!sc || !sc.data) return;
    const def = window.SV.DEFAULT_CONFIG;
    const blacked = isBlackedOut();
    const keepTransparent = !!(cfg.background && cfg.background.transparent);
    const keepKey = cfg.background && cfg.background.transparentKey;
    const keepCover = cfg.background && cfg.background.coverTaskbar;
    SCENE_KEYS.forEach((k) => {
      let val;
      if (sc.data[k] === undefined) {
        val = def[k] !== undefined ? window.SV.clone(def[k]) : undefined;
      } else if (Array.isArray(sc.data[k])) {
        val = sc.data[k].map((item) => window.SV.clone(item));
      } else if (sc.data[k] && typeof sc.data[k] === 'object') {
        val = window.SV.deepMerge(window.SV.clone(def[k] || {}), window.SV.clone(sc.data[k]));
      } else {
        val = sc.data[k];
      }
      if (blacked && blackoutSaved) {
        if (k === 'background') blackoutSaved.bg = val;
        else if (k === 'visualizer') blackoutSaved.vis = val;
        else blackoutSaved[k] = val;
      } else {
        cfg[k] = val;
      }
    });
    if (blacked && blackoutSaved) {
      if (blackoutSaved.images && Array.isArray(blackoutSaved.images.items)) {
        blackoutSaved.images.items = blackoutSaved.images.items.map((it) => window.SV.normalizeImageItem(it));
      }
    } else {
      if (cfg.images && Array.isArray(cfg.images.items)) {
        cfg.images.items = cfg.images.items.map((it) => window.SV.normalizeImageItem(it));
      }
    }
    if (window.SVLayers && window.SVLayers.syncStackState) {
      window.SVLayers.syncStackState(cfg);
    }
    /* Transparent background is the output setting; change the stage view
       It should not be closed and reinstalled. */
    if (cfg.background) {
      cfg.background.transparent = keepTransparent;
      if (keepKey != null) cfg.background.transparentKey = keepKey;
      if (keepCover != null) cfg.background.coverTaskbar = !!keepCover;
    }
    sceneActionInFlight = true;
    activeSceneId = id;
    cfg._activeSceneId = id;
    /* quiet: flag remains on so that the emphasis is not deleted in this submission.
       The caller closes it with releaseSceneAction after push. */
    if (opts && opts.quiet) return;
    push(true);
    sceneActionInFlight = false;
    render();
    renderScenes();
  };

  actions.updateScene = (id) => {
    const sc = ensureScenes().find((x) => x.id === id);
    if (!sc) return;
    sc.data = snapshotScene();
    sceneActionInFlight = true;
    activeSceneId = id;
    cfg._activeSceneId = id;
    push(true);
    sceneActionInFlight = false;
    render();
    renderScenes();
  };

  actions.renameScene = (id, name) => {
    const sc = ensureScenes().find((x) => x.id === id);
    if (!sc) return;
    sc.name = (name || '').trim() || sc.name;
    sceneActionInFlight = true; // Only the name has changed, the look remains the same
    push(true);
    sceneActionInFlight = false;
    renderScenes();
    // The stage card in the library category must also display the same name
    if (activeCategory === 'library') render();
  };

  actions.deleteScene = async (id) => {
    if (!(await svConfirm('This scene will be deleted.', { danger: true, okText: 'Delete' }))) return;
    cfg.scenes = ensureScenes().filter((x) => x.id !== id);
    if (activeSceneId === id) activeSceneId = null;
    push(true);
    render();
    renderScenes();
  };

  actions.exportScenes = async () => {
    const arr = ensureScenes();
    if (!arr.length) { svToast('There are no scenes to export.', 'warn'); return; }
    await window.api.exportJson('phase-scenes.json', { type: 'sv-scenes', version: 1, scenes: arr });
  };

  actions.importScenes = async () => {
    const r = await window.api.importJson('Import Scenes');
    if (!r || !r.ok) { if (r && r.error) svToast('Import failed: ' + r.error, 'err'); return; }
    const incoming = Array.isArray(r.data) ? r.data : (r.data && r.data.scenes) || [];
    if (!Array.isArray(incoming) || !incoming.length) { svToast('No scenes found in the file.', 'warn'); return; }
    const arr = ensureScenes();
    incoming.forEach((s) => {
      if (!s || !s.data) return;
      arr.push({
        id: uid('sc_'),
        name: (s.name || 'Imported').toString(),
        createdAt: s.createdAt || Date.now(),
        data: s.data,
      });
    });
    push(true);
    render();
    renderScenes();
  };

  // Scene list in right dock
  function renderScenes() {
    const host = $('sceneList');
    if (!host) return;
    host.innerHTML = '';
    const arr = ensureScenes();
    // Sorting by drag-and-drop or arrow keys; row of user
    sortableList(host, ensureScenes, '.scene-item', () => { push(true); renderScenes(); });
    if (!arr.length) {
      host.appendChild(
        el('div', { class: 'scene-empty', text: tr('No saved scenes. Save the current view with "Save".') })
      );
      return;
    }
    arr.forEach((sc) => {
      const thumb = el('div', {
        class: 'scene-thumb',
        title: tr('Apply this scene'),
        style: 'background:' + sceneGradient(sc),
        onclick: () => actions.applyScene(sc.id),
      });
      const name = el('input', { class: 'scene-name', type: 'text', value: (sc.name || tr('Scene')), title: tr('Scene name') });
      name.addEventListener('change', () => actions.renameScene(sc.id, name.value));
      host.appendChild(
        el('div', { class: 'scene-item' + (sc.id === activeSceneId ? ' active' : '') }, [
          dragHandle(tr('Move scene')),
          thumb,
          el('div', { class: 'scene-main' }, [name, el('div', { class: 'scene-meta', text: sceneSummary(sc) })]),
          el('div', { class: 'scene-acts' }, [
            el('button', { class: 'icon-btn small', type: 'button', icon: 'refresh', title: tr('Update with current view'), onclick: () => actions.updateScene(sc.id) }),
            el('button', { class: 'icon-btn small', type: 'button', icon: 'trash', title: tr('Delete'), onclick: () => actions.deleteScene(sc.id) }),
          ]),
        ])
      );
    });
  }

  // --------------------------------------------------------------------------
  // Import/export all settings
  // User's own content (color templates and scenes) is NOT included in the backup
  // and is preserved during import; They both have their own export.
  // --------------------------------------------------------------------------
  const USER_CONTENT_KEYS = ['userPresets', 'scenes'];

  function cloneWithoutUserContent(value) {
    const cloned = JSON.parse(JSON.stringify(value || {}));
    USER_CONTENT_KEYS.forEach((k) => delete cloned[k]);
    return cloned;
  }

  actions.exportAllSettings = async () => {
    const settings = cloneWithoutUserContent(cfg);
    settings.display = settings.display || {};
    settings.display.ids = selectedDisplayIds.slice();
    settings.display.id = selectedDisplayIds[0] != null ? selectedDisplayIds[0] : null;
    const result = await window.api.exportJson('phase-settings.json', {
      type: 'cayadev-visualizer-settings',
      version: 1,
      appVersion: '1.3.1',
      exportedAt: new Date().toISOString(),
      excludes: USER_CONTENT_KEYS.slice(),
      settings,
    });
    if (result && result.error) svToast('Could not export settings: ' + result.error, 'err');
  };

  actions.importAllSettings = async () => {
    const result = await window.api.importJson('Import CAYADEV Visualizer Settings');
    if (!result || !result.ok) {
      if (result && result.error) svToast('Could not import settings: ' + result.error, 'err');
      return;
    }
    const payload = result.data;
    const incoming = payload && payload.type === 'cayadev-visualizer-settings' ? payload.settings : null;
    if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) {
      svToast('Этот файл не является корректной резервной копией настроек Phase Visualizer.', 'err');
      return;
    }
    const proceed = await svConfirm('Current settings will be replaced with the values in the backup. Your color presets and scenes will be preserved.', { okText: 'Import' });
    if (!proceed) return;

    // Protect user content regardless of backup
    const preservedPresets = Array.isArray(cfg.userPresets) ? cfg.userPresets : [];
    const preservedScenes = Array.isArray(cfg.scenes) ? cfg.scenes : [];
    const sanitized = cloneWithoutUserContent(incoming);
    cfg = window.SV.deepMerge(window.SV.defaultConfig(), sanitized);
    // Backup from another machine may carry resources that do not work on this machine
    platformAdjust(cfg);
    cfg.userPresets = preservedPresets;
    cfg.scenes = preservedScenes;
    if (cfg.images && Array.isArray(cfg.images.items)) {
      cfg.images.items = cfg.images.items.map((item) => window.SV.normalizeImageItem(item));
    }
    adoptDisplaySelection(cfg.display);
    renderDisplays();
    push(true);
    render();
    renderScenes();
    svToast('Settings imported successfully. Your color presets and scenes were left unchanged.', 'ok');
  };

  // --------------------------------------------------------------------------
  // Background settings import/export
  // --------------------------------------------------------------------------
  actions.exportBackground = async () => {
    await window.api.exportJson('phase-background.json', { type: 'sv-background', version: 1, background: cfg.background });
  };
  actions.importBackground = async () => {
    const r = await window.api.importJson('Import Background Settings');
    if (!r || !r.ok) { if (r && r.error) svToast('Import failed: ' + r.error, 'err'); return; }
    const bg = r.data && (r.data.background || (r.data.type && r.data.gradient ? r.data : null));
    if (!bg) { svToast('This is not a valid background file.', 'err'); return; }
    const def = window.SV.defaultConfig().background;
    cfg.background = window.SV.deepMerge(def, bg);
    push(true);
    render();
  };

  // --------------------------------------------------------------------------
  // Additional visual objects
  // --------------------------------------------------------------------------
  function pickImageFile(cb) {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.style.display = 'none';
    input.addEventListener('change', () => {
      const file = input.files && input.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async () => { if (await imageOk(reader.result)) cb(reader.result); };
      reader.readAsDataURL(file);
    });
    document.body.appendChild(input);
    input.click();
    setTimeout(() => input.remove(), 1000);
  }
  function ensureImages() {
    if (!cfg.images) cfg.images = { enabled: false, items: [] };
    if (!Array.isArray(cfg.images.items)) cfg.images.items = [];
    return cfg.images;
  }

  actions.addImage = () => {
    pickImageFile((dataUrl) => {
      const imgs = ensureImages();
      const item = window.SV.imageItem({ src: dataUrl, name: 'Image ' + (imgs.items.length + 1) });
      imgs.items.push(item);
      imgs.enabled = true;
      push(true);
      render();
    });
  };
  actions.replaceImage = (id) => {
    pickImageFile((dataUrl) => {
      const imgs = ensureImages();
      const it = imgs.items.find((x) => x.id === id);
      if (!it) return;
      it.src = dataUrl;
      push(true);
      render();
    });
  };
  actions.removeImage = (id) => {
    const imgs = ensureImages();
    imgs.items = imgs.items.filter((x) => x.id !== id);
    push(true);
    render();
  };

  // --------------------------------------------------------------------------
  // Video export
  // --------------------------------------------------------------------------
  function setExportStatus(text, cls, icon) {
    exportStatusDetail = '';
    if(cls==='err' && window.PhaseExportErrors){const error=window.PhaseExportErrors.describe(text);text=error.message;exportStatusDetail=error.details;}
    exportStatusText = text || '';
    exportStatusCls = cls || '';
    exportStatusIcon = icon || '';
    const s = $('exportStatus');
    if (!s) return;
    window.SVIcons.set(s, exportStatusIcon, exportStatusText);
    s.className = 'export-status' + (exportStatusCls ? ' ' + exportStatusCls : '');
    const details=$('exportErrorDetails'),technical=$('exportErrorText');
    if(details)details.hidden=!exportStatusDetail;
    if(technical)technical.textContent=exportStatusDetail;
  }

  function setExportUI(active) {
    const run = $('exportRunBtn');
    const cancel = $('exportCancelBtn');
    const bar = $('exportProgressBar');
    const fill = $('exportProgressFill');
    if (run) run.disabled = active;
    if (cancel) cancel.style.display = active ? 'inline-flex' : 'none';
    if (bar) bar.style.display = active ? 'block' : 'none';
    if (!active) exportPct = 0;
    if (fill) fill.style.width = (active ? exportPct : 0) + '%';
  }

  actions.runExport = async () => {
    if (exporting) return;
    if (!exportAudioPath) {
      setExportStatus('Choose an audio file first.', 'err');
      return;
    }
    const base = (exportAudioName || 'Phase-Visualizer').replace(/\.[^.]+$/, '');
    const outputPath = await window.api.pickExportOutput(base + '.mp4');
    if (!outputPath) return;

    push(true); // Send the latest visual settings to the main process
    exporting = true;
    setExportUI(true);
    setExportStatus('Preparing…');

    const r = await window.api.startExport({
      audioPath: exportAudioPath,
      outputPath,
      resolution: cfg.export.resolution,
      fps: cfg.export.fps,
      quality: cfg.export.quality,
      encoder: cfg.export.encoder,
      speed: cfg.export.speed,
    }).catch(error => ({ok:false,error:String(error.message || error)}));
    if (!r || !r.ok) {
      exporting = false;
      setExportUI(false);
      setExportStatus((r && r.error) || 'Could not start', 'err', 'warning');
      return;
    }
  };

  async function init() {
    // Icons in static HTML (top bar, bands, dock): without waiting for settings
    if (window.SVIcons) window.SVIcons.hydrate(document);
    /* Report the selected interface language to the main process AT THE FIRST (dialogs, screen
       names, publication pages). When the screen list is requested before this, the language
       After the change, the names remained in the old language ("Display 1 (Primary)"). */
    try { window.api.setUiLanguage(window.SVI18n.locale); } catch { /* Translation is not available. */ }
    const saved = await window.api.getSettings();
    if (saved) cfg = window.SV.deepMerge(window.SV.defaultConfig(), window.SVPhaseConfig.strip(saved));
    if (window.PhaseSceneUX) window.PhaseSceneUX.ensure(cfg, true);
    if (window.SVLayers && window.SVLayers.syncStackState) {
      window.SVLayers.syncStackState(cfg);
    }

    // Complete old/missing visual objects with default fields
    if (cfg.images && Array.isArray(cfg.images.items)) {
      cfg.images.items = cfg.images.items.map((it) => window.SV.normalizeImageItem(it));
    }
    if (!Array.isArray(cfg.userPresets)) cfg.userPresets = [];
    if (!Array.isArray(cfg.scenes)) cfg.scenes = [];

    displays = await window.api.getDisplays();
    /* The old records kept a single identity, the new identity is not permanent; both of them
       The matcher also solves it. The primary screen is selected at first startup. */
    const displayFixed = adoptDisplaySelection(cfg.display);
    const audioDiagnostic = await window.api.diagnoseAudio();
    audioDevices = audioDiagnostic?.devices || [];
    // Prefetch capture label from selected sources so meter promote has a name.
    audioCaptureDevice = resolveSelectedCaptureLabel();
    await refreshAudioApps();
    // Is there a GPU (NVENC) encoder? Otherwise force it to the CPU.
    try { gpuAvailable = !!(await window.api.gpuAvailable()); } catch { gpuAvailable = false; }
    platformDefaults = null;

    // Restore interface state
    const advBox = $('advToggle');
    if (advBox) advBox.checked = advancedOn;
    if (!CATEGORIES.some((c) => c.id === activeCategory)) activeCategory = CATEGORIES[0].id;
    if (platformAdjust(cfg)) push(true);


    // Studio presets (user's own shader/variation designs).
    // Since render() will look at these, they must be loaded BEFORE DRAWING.
    /* Incoming records should not be lost while the list request is in progress. listener
       If set after the reply, the broadcast is dropped, setUser writes the old list
       and the preset will not appear in the interface until reboot. */
    let presetsReady = false;
    const earlyPresetDeltas = [];
    let presetGen = 0;
    let presetCatchBusy = false;
    const onPresetDelta = (d) => {
      if (!presetsReady) { earlyPresetDeltas.push(d); return; }
      if (d && d.gen) presetGen = Math.max(presetGen, Number(d.gen) || 0);
      const S = window.SVPresets;
      const ups = (d && Array.isArray(d.upsert)) ? d.upsert : [];
      const studio = ups.some((p) => p && p.kind !== 'milkdrop') ||
        (d && Array.isArray(d.remove) ? d.remove : []).some((id) => {
          const p = S && S.get ? S.get(id) : null;
          return !!p && p.kind !== 'milkdrop';
        });
      /* If the selected MilkDrop source has changed in the file, a copy of the panel will also be
         let it change. The publication writes this into the setting; keep it here too
         stops the slider from returning old text. */
      if (cfg && cfg.milkdrop) {
        for (let i = 0; i < ups.length; i++) {
          const p = ups[i];
          if (p && p.kind === 'milkdrop' && p.id === cfg.milkdrop.presetId && typeof p.source === 'string' && p.source !== cfg.milkdrop.source) {
            cfg.milkdrop = Object.assign({}, cfg.milkdrop, { source: p.source, name: p.name || cfg.milkdrop.name });
            break;
          }
        }
      }
      if (S && S.applyDelta) S.applyDelta(d);
      scheduleRender(PRESET_CATS);
      if (studio && window.SVPreview && window.SVPreview.notePresets) window.SVPreview.notePresets();
      else if (window.SVPreview) window.SVPreview.setConfig(cfg);
    };
    async function catchPresets() {
      if (!window.api.presetsSince || presetCatchBusy) return;
      presetCatchBusy = true;
      try {
        const page = await window.api.presetsSince(presetGen);
        if (!page) return;
        const nextGen = Number(page.gen) || 0;
        if (page.reset || page.bulk) {
          presetGen = nextGen;
          window.SVPresets.setUser(await window.api.listPresets());
          scheduleRender(PRESET_CATS);
          if (window.SVPreview && window.SVPreview.notePresets) window.SVPreview.notePresets();
          else if (window.SVPreview) window.SVPreview.setConfig(cfg);
          return;
        }
        presetGen = nextGen;
        const up = page.upsert || [];
        const rm = page.remove || [];
        if (!up.length && !rm.length) return;
        onPresetDelta({ upsert: up, remove: rm, gen: nextGen });
      } catch { /* If the main process is closed, the next round will try */ }
      finally { presetCatchBusy = false; }
    }
    if (window.api.onPresetsDelta) window.api.onPresetsDelta(onPresetDelta);
    let headGen = 0;
    try {
      if (window.api.presetsHead) {
        const head = await window.api.presetsHead();
        headGen = head && Number(head.gen) || 0;
      }
    } catch { headGen = 0; }
    try {
      window.SVPresets.setUser(await window.api.listPresets());
    } catch { /* If there is no preset, continue with the built-ins */ }
    presetsReady = true;
    let maxEarly = 0;
    for (let i = 0; i < earlyPresetDeltas.length; i++) {
      const d = earlyPresetDeltas[i];
      if (d && d.gen) maxEarly = Math.max(maxEarly, Number(d.gen) || 0);
      onPresetDelta(d);
    }
    try {
      if (window.api.presetsSince) {
        const page = await window.api.presetsSince(headGen);
        if (page) {
          presetGen = Math.max(maxEarly, Number(page.gen) || 0);
          if (page.reset || page.bulk) {
            try { window.SVPresets.setUser(await window.api.listPresets()); } catch { /* List is not available. */ }
            render();
            if (window.SVPreview && window.SVPreview.notePresets) window.SVPreview.notePresets();
          } else if ((page.upsert && page.upsert.length) || (page.remove && page.remove.length)) {
            onPresetDelta({ upsert: page.upsert || [], remove: page.remove || [], gen: page.gen });
          }
        }
      }
    } catch { /* If there is no capture, just broadcast */ }
    presetGen = Math.max(presetGen, maxEarly);
    /* Backup polling. Main process and file monitor after each MCP request
       When it sees a change, it already publishes the difference; This is a lonely escapee
       catches the broadcast. Every 400 ms, the names of the folder containing 10 thousand presets
       was making it read from the beginning in the main process (#695). */

    window.addEventListener('focus', () => { catchPresets(); });
    window.api.onPresets((list) => {
      window.SVPresets.setUser(list);
      scheduleRender(PRESET_CATS);
      if (window.SVPreview && window.SVPreview.notePresets) window.SVPreview.notePresets();
      else if (window.SVPreview) window.SVPreview.setConfig(cfg);
    });

    // Change from remote (phone / OBS page): panel's
    // its own copy is refreshed and not sent back — otherwise it would be an infinite loop.
    window.api.onExternalConfig((incoming) => {
      cfg = window.SV.deepMerge(window.SV.defaultConfig(), incoming);
      // The main process is in a new configuration; May my next post be complete.
      sentSig = null;
      /* MCP and phone send the same configuration. Screen selection is a separate
         It was standing in the variable; Even though render() draws the cfg, the menu shows the old box
         leaving it marked. Select and highlight scene as on click
         Draw it to the current state, then run the same drawing. */
      if (cfg.display && displays.length) {
        adoptDisplaySelection(cfg.display);
        renderDisplays();
      }
      if (Object.prototype.hasOwnProperty.call(cfg, '_activeSceneId')) {
        activeSceneId = cfg._activeSceneId || null;
      }
      const blackBtn = $('blackoutBtn');
      if (blackBtn) blackBtn.classList.toggle('on', !!(cfg && cfg.isBlackout) || isBlackedOut());
      scheduleRender();
      renderScenes();
      /* render() sets up the preview before correcting the layer panel cfg.
         Let the output and preview see the same cfg without opening and closing the panel. */
      if (window.SVPreview) window.SVPreview.setConfig(cfg);
    });

    // Other copies using the same settings folder and settings conflict (#564)
    initInstanceBanners();

    // Control surfaces (MIDI/OSC)
    // Tempo engine and automatic VJ loop
    if (window.SVAutoVJ) window.SVAutoVJ.init();
    if (window.SVAspectPanel) window.SVAspectPanel.init();
    if (window.SVMappingPanel) window.SVMappingPanel.init();
    if (window.SVMilkdropPanel) window.SVMilkdropPanel.init();
    // Broadcast server status
    // Camera list (for media layer)
    if (window.SVMediaPanel) window.SVMediaPanel.init();

    const sectionsEl = $('sections');
    if (sectionsEl) {
      sectionsEl.addEventListener('pointerdown', (e) => { noteTouch(e); holdPointer(); }, true);
      sectionsEl.addEventListener('keydown', noteTouch, true);
      sectionsEl.addEventListener('change', releasePointer, true);
      sectionsEl.addEventListener('focusout', releasePointer, true);
    }
    window.addEventListener('beforeunload', flushConfig);
    window.addEventListener('pointerup', releasePointer, true);
    window.addEventListener('pointercancel', releasePointer, true);
    window.addEventListener('blur', releasePointer);

    renderDisplays();
    render();
    renderScenes();
    // Record the paired or first selected screen
    if (displayFixed) push(true);
    setupPreview();
    setupSearch();
    applyAudioDiagnostic(audioDiagnostic, false);

    visOpen = await window.api.visualizerIsOpen();
    setStatus(visOpen);

    // Olaylar
    setupDisplayMenu();
    $('openBtn').addEventListener('click', async (e) => {
      /* There is no screen to open when the selection is empty. Instead of staying silent, open the menu.
         Clicking on the document would immediately close the menu back. */
      if (!selectedDisplayIds.length) {
        e.stopPropagation();
        const menu = $('displayMenu');
        if (menu) menu.classList.remove('hidden');
        const dBtn = $('displayBtn');
        if (dBtn) dBtn.setAttribute('aria-expanded', 'true');
        svToast(tr('Choose a display for the visualizer first.'), 'warn');
        return;
      }
      try { const r=await window.api.openVisualizer(selectedDisplayIds);if(r?.ok===false)throw new Error(r.message||r.code); }
      catch(err) { svToast('Не удалось открыть визуализатор: '+String(err.message||err),'err'); }
      push(true); // send the latest configuration
    });
    $('closeBtn').addEventListener('click', () => window.api.closeVisualizer());
    $('blackoutBtn')?.addEventListener('click', toggleBlackout);
    $('resetBtn').addEventListener('click', async () => {
      if (!(await svConfirm('All settings will return to their defaults. Your color presets and scenes are preserved.', { danger: true, okText: 'Reset everything' }))) return;
      const sources = cfg.audio.sources ? cfg.audio.sources.slice() : ['default'];
      // User content (color templates and scenes) is preserved on reset
      const presets = Array.isArray(cfg.userPresets) ? cfg.userPresets.slice() : [];
      const scenes = Array.isArray(cfg.scenes) ? cfg.scenes.slice() : [];
      cfg = window.SV.defaultConfig();
      platformAdjust(cfg);
      cfg.audio.sources = sources;
      cfg.userPresets = presets;
      cfg.scenes = scenes;
      activeSceneId = null;
      push(true);
      render();
      renderScenes();
    });

    /* Top right gear → single Settings category (no modal). */
    const settingsBtn = $('settingsBtn');
    if (settingsBtn) {
      settingsBtn.addEventListener('click', () => setCategory('settings'));
    }

    // Advanced settings key + category reset
    $('advToggle').addEventListener('change', (e) => setAdvanced(e.target.checked));
    $('catResetBtn').addEventListener('click', () => resetCategory(activeCategory));

    // Scene buttons on right dock
    $('sceneSaveBtn').addEventListener('click', () => actions.saveScene());
    $('sceneExportBtn').addEventListener('click', () => actions.exportScenes());
    $('sceneImportBtn').addEventListener('click', () => actions.importScenes());

    /* Uncaught error in main process: application did not stop, user still
       let it know (see src/main/fault-guard.js). The same message does not come often. */
    if (window.api.onMainFault) {
      window.api.onMainFault((info) => {
        const what = info && info.message ? ' ' + info.message : '';
        svToast(tr('An unexpected error occurred; the app keeps running.') + what, 'warn');
      });
    }
    // Actions from the phone call the actual application on the panel
    if (window.api.onRemoteAction) {
      window.api.onRemoteAction((action) => {
        if (action === 'blackout') toggleBlackout();
      });
    }
    /* Accident protection feedback. When ESC is blocked, the user presses the key.
       He presses it and sees that nothing happens; what to do
       If we don't tell you, it will think the application has crashed. */
    if (window.api.onProtectionBlocked) {
      window.api.onProtectionBlocked(() => {
        svToast(tr('Closing with Esc is off. Use the Close button or Ctrl+Shift+Q.'), 'warn');
      });
    }
    if (window.api.onProtectionRecovered) {
      window.api.onProtectionRecovered((id) => {
        svToast(tr('The visualizer window closed unexpectedly; accidental-close protection reopened it.'), 'ok');
        // Activate the buttons immediately and query the status when the crash protection reopens the window
        if (window.api.getVisualizerStatus) {
          window.api.getVisualizerStatus().then((d) => {
            if (d && typeof d.open === 'boolean') setStatus(d.open, d.displayIds);
          }).catch(() => setStatus(true, id != null ? [id] : null));
        } else {
          setStatus(true, id != null ? [id] : null);
        }
      });
    }
    if (window.api.onProtectionGaveUp) {
      window.api.onProtectionGaveUp(() => {
        svToast(tr('The visualizer window keeps closing; accidental-close protection has stopped reopening it.'), 'err');
      });
    }
    if (window.api.onRequestConfirmClose) {
      window.api.onRequestConfirmClose(async () => {
        if (document.querySelector('.ask-backdrop')) return;
        const confirmed = await svConfirm(
          tr('Close Phase Visualizer? The visualization windows and control panel will close.'),
          {
            title: tr('Close Application'),
            okText: tr('Close Application'),
            cancelText: tr('Cancel'),
            danger: true,
            defaultCancel: true,
          }
        );
        if (confirmed && window.api.confirmCloseApproved) {
          window.api.confirmCloseApproved();
        }
      });
    }
    if (window.api.onNowPlaying) {
      window.api.onNowPlaying((st) => {
        window.SVNowLive = window.SVNowLive || { state: null };
        window.SVNowLive.state = st;
        if (typeof syncDynamicThemePreview === 'function') syncDynamicThemePreview(st);
        handleDynamicThemeTrackUpdate(st);
      });
    }
    if (window.SVLyricsClock && window.SVLyricsClock.install) window.SVLyricsClock.install(window.api);
    if (window.SVLyricsSync && window.SVLyricsSync.installLibrary) {
      window.SVLyricsSync.installLibrary(window.api, () => {
        const ae = document.activeElement;
        if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA')) return;
        if (document.getElementById('sections')) scheduleRender(['scene', 'library']);
      });
    }
    window.api.onVisualizerStatus((d) => setStatus(d.open, d.displayIds, d.floating));

    /* K1 admin notice: refresh when preview stack flips WebGL→solid fallback. */
    let fallbackUiRaf = 0;
    window.addEventListener('sv-gradient-webgl-fallback', () => {
      if (fallbackUiRaf) return;
      fallbackUiRaf = requestAnimationFrame(() => {
        fallbackUiRaf = 0;
        const want = !!(window.SVLayers
          && typeof window.SVLayers.isGradientWebGLFallback === 'function'
          && window.SVLayers.isGradientWebGLFallback());
        const has = !!document.querySelector('[data-sv-webgl-fallback-note]');
        if (want !== has) scheduleRender(['scene']);
      });
    });

    // Different control system (Heartbeat / Status Assurance):
    // With crash protection in case of window re-opening, crash or IPC delays
    // It guarantees that the button state and visualizer state match 100% with reality.
    const syncVisualizerStatusFromMain = async () => {
      if (!window.api || !window.api.getVisualizerStatus) return;
      try {
        const st = await window.api.getVisualizerStatus();
        if (st && typeof st.open === 'boolean') {
          const closeBtn = $('closeBtn');
          const isMismatched = (st.open !== visOpen) || (closeBtn && closeBtn.disabled === st.open);
          if (isMismatched) {
            setStatus(st.open, st.displayIds, st.floating);
          }
        }
      } catch {}
    };

    setInterval(() => {
      if (!document.hidden) syncVisualizerStatusFromMain();
    }, 1000);

    window.addEventListener('focus', syncVisualizerStatusFromMain);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) syncVisualizerStatusFromMain();
    });
    window.api.onDisplaysChanged((list) => {
      displays = list;
      /* Its identity may change when the screen is reattached; selection watch is available. */
      const moved = adoptDisplaySelection(cfg.display);
      renderDisplays();
      if (moved) push(true);
    });
    window.api.onAudioMeter((d) => {
      /* MilkDrop `monitor` value is written directly to the DOM, resetting the panel
         not by drawing: the setting would be if the panel were redrawn every frame
         The focus and cursor position in the fields would be lost. */
      window.SVMdMonitor = d.mdMonitor;
      const mv = document.getElementById('mdMonitorVal');
      if (mv) {
        const txt = (d.mdMonitor === null || d.mdMonitor === undefined)
          ? '—' : Number(d.mdMonitor).toFixed(4);
        // Retyping the same text unplugs the knot and breaks the layout
        if (mv.textContent !== txt) mv.textContent = txt;
      }
      /* The preset drawn by the automatic transition at that moment. The selection is not written to the settings
         (shared/milkdrop-cycle.js): panel shows what is on the screen, also preview
         He can only learn what to watch from here. MilkDrop if there is no field
         it is not scratching and there is nothing to trace. */
      window.SVMdFollow = d.mdPreset ? Object.assign({ at: performance.now() }, d.mdPreset) : null;
      /* The preset shown also goes to history and point stars (#569):
         "back" can also return to the one selected by the automatic switch. Message
         does not depend on requestAnimationFrame; cover the visualizer panel
         is coming too. */
      if (window.SVMilkdropPanel && window.SVMilkdropPanel.noteLive) {
        window.SVMilkdropPanel.noteLive(d.mdPreset);
      }
      const lv = document.getElementById('mdLiveName');
      if (lv) {
        const adsiz = window.SVI18n && window.SVI18n.t ? window.SVI18n.t('Untitled') : 'Untitled';
        const nm = d.mdPreset && d.mdPreset.id ? (d.mdPreset.name || adsiz) : lv.getAttribute('data-cfg');
        if (nm !== null && lv.textContent !== nm) lv.textContent = nm;
      }
      setMeter('mLevel', d.level);
      setMeter('mBass', d.bass);
      setMeter('mMid', d.mid);
      setMeter('mTreble', d.treble);
      ensureAudioListeningFromLevels(d);
    });
    window.api.onAudioSourceStatus((s) => {
      if (s.type === 'started') {
        markAudioCapturing(s.device || 'output');
        audioErrShown = null;
        $('banner').classList.add('hidden');
        // If any of the launched devices are not in the list, refresh the list
        if (s.device) {
          const devNames = s.device.split(' + ');
          const anyMissing = devNames.some((n) => n !== 'default' && !audioDevices.some((d) => d.name === n));
          if (anyMissing) actions.refreshDevices();
        }
      } else if (s.type === 'no-loopback') {
        /* There is no device that outputs system sound on this platform. It's not a mistake,
           an incomplete installation: CoreAudio on macOS does not loopback and
           the user needs to install a virtual device such as BlackHole.
           Staying silent explains why the user doesn't see anything
           It would mean he didn't understand. */
        audioUiKind = 'err';
        setAudioState('System audio cannot be captured', 'err', 'warning');
        $('bannerDetail').textContent = s.message || 'No audio output device found on this system.';
        $('banner').classList.remove('hidden');
      } else if (s.type === 'error') {
        audioUiKind = 'err';
        setAudioState('Could not capture audio', 'err', 'warning');
        const msg = s.message || 'Could not capture output device.';
        if (msg !== audioErrShown) {
          audioErrShown = msg;
          $('bannerDetail').textContent = msg;
          $('banner').classList.remove('hidden');
        }
      } else if (s.type === 'exited') {
        /* The assistant shut down unexpectedly; The main process is rebuilding.
           When "started" comes on, the situation will correct itself. Just before a mistake
           If it has arrived, its label remains: why is it written there? */
        if (audioUiKind === 'err') return;
        audioUiKind = 'idle';
        audioCaptureFromStatus = false;
        setAudioState('Audio capture stopped, reconnecting…', 'warn', 'warning');
      }
    });

    $('repairAudioBtn').addEventListener('click', actions.repairAudio);
    $('bannerClose').addEventListener('click', () => $('banner').classList.add('hidden'));

    // Video export events
    let exportEnc = '';
    window.api.onExportProgress((d) => {
      if (d.phase === 'start') {
        exportEnc = d.encoder === 'gpu' ? 'GPU/NVENC' : 'CPU/libx264';
        return;
      }
      if (d.phase === 'encode') {
        exportPct = 100;
        const fill = $('exportProgressFill');
        if (fill) fill.style.width = '100%';
        setExportStatus('Encoding (' + exportEnc + ')… frames complete, writing video.');
        return;
      }
      const pct = d.total ? Math.round((d.done / d.total) * 100) : 0;
      exportPct = pct;
      const fill = $('exportProgressFill');
      if (fill) fill.style.width = pct + '%';
      setExportStatus('Rendering [' + exportEnc + ']… ' + pct + '%  (' + d.done + ' / ' + d.total + ' frames)');
    });
    window.api.onExportDone((d) => {
      exporting = false;
      setExportUI(false);
      if (d.status === 'done') {
        const enc = d.encoder === 'gpu' ? 'GPU/NVENC' : 'CPU/libx264';
        setExportStatus('Completed (' + enc + ') → ' + d.output, 'ok', 'check-circle');
      } else if (d.status === 'cancelled') {
        setExportStatus('Cancelled.');
      } else {
        setExportStatus(d.message || 'Export failed.', 'err', 'warning');
      }
    });

    // Also send to main process on startup (persistence + synchronous)
    push(true);
  }

  // If an error occurs during startup, the panel will not remain blank: show the reason on the screen
  function showFatal(err) {
    const msg = (err && (err.stack || err.message)) || String(err);
    console.error('[admin] init failed', err);
    const root = $('sections');
    if (!root) return;
    root.innerHTML = '';
    root.classList.add('single');
    const card = el('div', { class: 'card wide' }, [
      el('div', { class: 'card-head' }, [
        el('span', { class: 'ico', icon: 'warning' }),
        el('div', { class: 'ch-main' }, [
          el('h3', { text: 'Could not initialize panel' }),
          el('div', { class: 'desc', text: 'Restart the application. If the issue persists, report the details below.' }),
        ]),
      ]),
    ]);
    const pre = el('div', { class: 'settings-io-note' });
    pre.style.whiteSpace = 'pre-wrap';
    pre.style.userSelect = 'text';
    pre.textContent = msg;
    card.appendChild(pre);
    root.appendChild(card);
  }

  /* A small control surface for self-testing.

     It just measures, doesn't change anything. The only purpose here is
     ensure that the configuration roots reported by partitions are actually at default
     verify equivalent: a misspelled stem silently disappears
     counted and the reset button for that section would not appear at all. */
  window.SVAdminDebug = {
    checkSectionRoots() {
      const bad = [];
      let withRoots = 0;
      let resettable = 0;
      sectionSchema().forEach((sec) => {
        if (sec.roots && sec.roots.length) {
          withRoots++;
          sec.roots.forEach((r) => {
            if (defaultAt(r) === undefined) bad.push(sec.id + '.' + r);
          });
        }
        if (sectionPaths(sec).length) resettable++;
      });
      return { bad, withRoots, resettable };
    },

    /* Logical attribute checking.

       el() was once calling setAttribute('disabled', false); in HTML
       button disabled="false" because the EXISTENCE of this attribute is deterministic
       CLOSED was born with . Record, Snapshot and MilkDrop import
       The buttons did not work at all. Self-testing confirms this in the real DOM. */
    checkBoolAttrs() {
      const off = el('button', { disabled: false, text: 'x' });
      const on = el('button', { disabled: true, text: 'x' });
      const box = el('input', { type: 'checkbox', checked: false });
      return {
        offDisabled: off.disabled,   // should be false
        onDisabled: on.disabled,     // must be true
        boxChecked: box.checked,     // should be false
        offHasAttr: off.hasAttribute('disabled'),
      };
    },
  };

  init().catch(showFatal);
})();
