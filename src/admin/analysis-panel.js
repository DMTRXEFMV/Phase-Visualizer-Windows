/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Audio analysis panel — live measurements.

   He has two jobs. First, information: tempo, tonality, chord, loudness, stereo condition
   and the note class distribution appears in one place. Second diagnosis: a scene to sound
   If there is no response, is the problem with the signal (source muted, single channel, stuck)?
   It can be understood at a glance from here whether it is in the orientation or in the direction.

   The panel does not install its own analyzer; reads the results of the engine in the preview,
   so the number appearing here is the same as the number driving the image on the screen. */
(function () {
  const P = () => window.SVPanel;
  const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const tr = (t) => (window.SVI18n && typeof window.SVI18n.t === 'function' ? window.SVI18n.t(t) : t);

  let timer = 0;
  let bannerEl = null;
  let currentGuardSwitch = null;
  const live = []; // { el, read, fmt }

  function readout(label, read, fmt) {
    const el = P().el;
    const val = el('span', { class: 'an-val', text: '—' });
    live.push({ el: val, read, fmt: fmt || ((v) => (typeof v === 'number' ? v.toFixed(2) : String(v))) });
    return el('div', { class: 'an-row' }, [
      el('span', { class: 'an-lbl', text: tr(label) }),
      val,
    ]);
  }

  function bar(label, read) {
    const el = P().el;
    const fill = el('i');
    const track = el('span', { class: 'an-bar' }, [fill]);
    live.push({ el: fill, read, bar: true });
    return el('div', { class: 'an-row' }, [
      el('span', { class: 'an-lbl', text: tr(label) }),
      track,
    ]);
  }

  function panel() {
    const el = P().el;
    live.length = 0;

    const an = () => {
      const prev = window.SVPreview;
      if (!prev || !prev.isLive()) return null;
      const eng = prev.audioEngine && prev.audioEngine();
      const a = eng && eng.analysis;
      if (!a || a.silent) return null;
      return a;
    };

    // --- Smart Silence Filter Toolbar ---
    const guardEnabled = P().get ? (P().get('audio.humGuard') !== false) : true;
    const guardSwitch = el('input', {
      type: 'checkbox',
      'data-path': 'audio.humGuard',
      onchange: (e) => {
        const val = e.target.checked;
        if (P().set) P().set('audio.humGuard', val);
        const prev = window.SVPreview;
        const eng = prev && prev.audioEngine && prev.audioEngine();
        if (eng) {
          if (eng.cfg) eng.cfg.humGuard = val;
          if (eng.analysis) eng.analysis.humGuard = val;
        }
        if (P().syncToggles) P().syncToggles('audio.humGuard', val);
        else {
          document.querySelectorAll('input[type="checkbox"][data-path="audio.humGuard"]').forEach((box) => {
            if (box.checked !== val) box.checked = val;
          });
        }
        if (bannerEl) {
          const isHum = !!(eng && eng.analysis && eng.analysis.humDetected);
          bannerEl.style.display = (!val && isHum) ? 'flex' : 'none';
        }
        if (P().push) P().push(true);
      },
    });
    guardSwitch.checked = guardEnabled;
    currentGuardSwitch = guardSwitch;

    const toolbar = el('div', { class: 'an-toolbar' }, [
      el('div', { class: 'an-toolbar-info' }, [
        el('div', { class: 'an-toolbar-title', text: tr('Smart Silence Filter') }),
        el('div', { class: 'an-toolbar-desc', text: tr('Filters 50/60 Hz hardware hum and idle noise floor') }),
      ]),
      el('label', { class: 'switch' }, [guardSwitch, el('span', { class: 'track' })]),
    ]);

    // --- Bottom Noise Warning Tape ---
    const bannerBtn = el('button', {
      class: 'an-banner-btn',
      text: tr('Enable Filter'),
      onclick: () => {
        guardSwitch.checked = true;
        if (P().set) P().set('audio.humGuard', true);
        const prev = window.SVPreview;
        const eng = prev && prev.audioEngine && prev.audioEngine();
        if (eng) {
          if (eng.cfg) eng.cfg.humGuard = true;
          if (eng.analysis) eng.analysis.humGuard = true;
        }
        if (bannerEl) bannerEl.style.display = 'none';
        if (P().syncToggles) P().syncToggles('audio.humGuard', true);
        else {
          document.querySelectorAll('input[type="checkbox"][data-path="audio.humGuard"]').forEach((box) => {
            if (box.checked !== true) box.checked = true;
          });
        }
        if (P().push) P().push(true);
        if (P().toast) P().toast(tr('Smart Silence Filter enabled.'));
      },
    });

    bannerEl = el('div', { class: 'an-banner', style: 'display:none;' }, [
      el('span', { class: 'an-banner-text', icon: 'bolt', text: tr('Hardware noise floor / mains hum detected (50/60 Hz). You can enable the Smart Silence Filter to switch to corrected mode.') }),
      bannerBtn,
    ]);

    // ---note class circle ----------------------------------------
    const wheel = el('div', { class: 'an-chroma' });
    const cells = [];
    for (let i = 0; i < 12; i++) {
      const fill = el('i');
      const cell = el('div', { class: 'an-note' }, [
        el('span', { class: 'an-note-name', text: NOTE_NAMES[i] }),
        el('span', { class: 'an-note-bar' }, [fill]),
      ]);
      cells.push(fill);
      wheel.appendChild(cell);
    }

    const nodes = [
      bannerEl,
      toolbar,
      el('div', { class: 'an-grid' }, [
        el('div', { class: 'an-col' }, [
          el('h4', { text: tr('Musical') }),
          readout('Key', () => { const a = an(); return a ? a.key.name : '—'; }, String),
          readout('Chord', () => { const a = an(); return a ? a.chord.name : '—'; }, String),
          readout('Pitch', () => {
            const a = an();
            if (!a || !a.pitch.hz) return '—';
            return a.pitch.note + ' · ' + a.pitch.hz.toFixed(1) + ' Hz';
          }, String),
          bar('Chord Confidence', () => { const a = an(); return a ? a.chord.confidence : 0; }),
        ]),
        el('div', { class: 'an-col' }, [
          el('h4', { text: tr('Level') }),
          bar('Loudness', () => { const a = an(); return a ? a.loudness : 0; }),
          bar('Peak', () => { const a = an(); return a ? a.peak : 0; }),
          bar('Dynamics', () => { const a = an(); return a ? a.dynamics : 0; }),
          readout('Status', () => {
            const a = an();
            if (!a || a.silent) return tr('silent');
            return tr('signal present');
          }, String),
        ]),
        el('div', { class: 'an-col' }, [
          el('h4', { text: tr('Timbre') }),
          bar('Spectral Centroid', () => { const a = an(); return a ? a.centroid : 0; }),
          bar('Spectral Flatness', () => { const a = an(); return a ? a.flatness : 0; }),
          bar('Spectral Rolloff', () => { const a = an(); return a ? a.rolloff : 0; }),
          bar('Spectral Flux', () => { const a = an(); return a ? a.flux : 0; }),
        ]),
        el('div', { class: 'an-col' }, [
          el('h4', { text: tr('Structure') }),
          bar('Harmonic Ratio', () => { const a = an(); return a ? a.harmonic : 0; }),
          bar('Percussive Ratio', () => { const a = an(); return a ? a.percussive : 0; }),
          bar('Stereo Width', () => { const a = an(); return a ? a.width : 0; }),
          readout('Stereo Correlation', () => { const a = an(); return a ? a.correlation : 0; },
            (v) => (typeof v === 'number' && v > 0 ? v.toFixed(2) : '—')),
        ]),
        el('div', { class: 'an-col' }, [
          el('h4', { text: tr('Drums') }),
          bar('Bass Drum', () => { const a = an(); return a ? a.bands.kick : 0; }),
          bar('Snare', () => { const a = an(); return a ? a.bands.snare : 0; }),
          bar('Hi-Hat', () => { const a = an(); return a ? a.bands.hat : 0; }),
        ]),
      ]),
      el('div', { class: 'ctrl' }, [
        el('label', { class: 'lbl', text: tr('Pitch Classes') }),
        wheel,
      ]),
      el('div', { class: 'studio-note dim-hint', text: tr('Every measurement here can be used as a source in the modulation matrix. If a scene does not react to audio, check here first: is signal coming through, single channel, or below silence threshold? Smart Silence Filter causes no loss in music (except ultra-quiet pure test signals below 115 Hz). Can be disabled for raw analysis on clean studio hardware.') }),
    ];

    // Chroma cells are added to the live list (marked separately because they are filled vertically)
    for (let i = 0; i < 12; i++) {
      live.push({
        el: cells[i],
        bar: true,
        vertical: true,
        read: () => {
          const a = an();
          if (!a || a.silent) return 0;
          let max = 0;
          for (let k = 0; k < 12; k++) if (a.chromaSmooth[k] > max) max = a.chromaSmooth[k];
          return max > 1e-6 ? a.chromaSmooth[i] / max : 0;
        },
      });
    }

    start();
    return el('div', { class: 'an-panel' }, nodes);
  }

  function start() {
    if (timer) clearInterval(timer);
    if (window.api && window.api.subscribePreview) {
      window.api.subscribePreview(true);
    }
    timer = setInterval(() => {
      let alive = false;
      for (const item of live) {
        if (!item.el || !item.el.isConnected) continue;
        alive = true;
        const v = item.read();
        if (item.bar) {
          const p = Math.max(0, Math.min(1, typeof v === 'number' ? v : 0));
          if (item.vertical) item.el.style.height = (p * 100).toFixed(1) + '%';
          else item.el.style.width = (p * 100).toFixed(1) + '%';
        } else {
          const rawText = item.fmt(v);
          const text = tr(rawText);
          if (item.el.textContent !== text) item.el.textContent = text;
        }
      }

      if (currentGuardSwitch && currentGuardSwitch.isConnected) {
        const expected = P().get ? (P().get('audio.humGuard') !== false) : true;
        if (currentGuardSwitch.checked !== expected) {
          currentGuardSwitch.checked = expected;
        }
      }

      if (bannerEl && bannerEl.isConnected) {
        const prev = window.SVPreview;
        const eng = prev && prev.audioEngine && prev.audioEngine();
        const a = eng && eng.analysis;
        const isHum = !!(a && a.humDetected);
        const isOff = P().get ? (P().get('audio.humGuard') === false) : false;
        const targetDisplay = (isHum && isOff) ? 'flex' : 'none';
        if (bannerEl.style.display !== targetDisplay) {
          bannerEl.style.display = targetDisplay;
        }
      }

      if (!alive) {
        clearInterval(timer);
        timer = 0;
        if (window.SVAdmin && typeof window.SVAdmin.syncPreviewSubscription === 'function') {
          window.SVAdmin.syncPreviewSubscription();
        }
      }
    }, 100);
  }

  window.SVAnalysisPanel = { panel };
})();
