/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Media layer panel — webcam or video file.

   The camera list is retrieved with enumerateDevices; labels only allowed once
   once exported it comes full, so when the layer is opened for the first time the list
   is read again. */
(function () {
  const P = () => window.SVPanel;
  let cameras = [];
  let started = false;

  async function refreshCameras() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      cameras = all.filter((d) => d.kind === 'videoinput').map((d) => ({ id: d.deviceId, label: d.label }));
    } catch { cameras = []; }
  }

  function panel() {
    const el = P().el;
    const cfg = P().cfg();
    const m = cfg.media;
    const nodes = [];

    const enable = el('input', {
      type: 'checkbox',
      onchange: async (e) => {
        m.enabled = e.target.checked;
        P().push(true);
        if (m.enabled) { await refreshCameras(); }
        P().rerender();
      },
    });
    enable.checked = !!m.enabled;
    nodes.push(P().row('Media Layer', el('label', { class: 'switch' }, [enable, el('span', { class: 'track' })])));

    if (!m.enabled) {
      nodes.push(el('div', { class: 'studio-note', text: 'Places your camera or a video file into the scene as a layer. Kaleidoscope, hue shift, and audio-driven zoom can be applied; Studio shaders can also read it as sv_media (iChannel3).' }));
      return el('div', {}, nodes);
    }

    nodes.push(
      P().segment('Source', 'media.source', [
        { value: 'webcam', icon: 'camera', label: 'Camera' },
        { value: 'file', icon: 'film', label: 'Video File' },
      ], { rebuild: true })
    );

    if (m.source === 'webcam') {
      const sel = el('select', { onchange: (e) => {
        m.deviceId = e.target.value;
        const cam = cameras.find((c) => c && c.id === m.deviceId);
        m.deviceLabel = m.deviceId ? ((cam && cam.label) || '') : '';
        P().push(true);
      } });
      const def = el('option', { value: '', text: 'Default camera' });
      if (!m.deviceId) def.selected = true;
      sel.appendChild(def);
      cameras.forEach((c, i) => {
        const o = el('option', { value: c.id, translate: 'no', text: c.label || window.SVI18n.t('Camera ' + (i + 1)) });
        if (m.deviceId === c.id) o.selected = true;
        sel.appendChild(o);
      });
      nodes.push(P().row('Camera', sel));
      const fault = window.SVMediaWarning ? window.SVMediaWarning(m.deviceId || '') : '';
      if (fault) nodes.push(el('div', { class: 'studio-note media-fault', text: fault }));
      nodes.push(
        el('button', {
          class: 'btn ghost small', type: 'button', icon: 'refresh', text: 'Refresh Cameras',
          onclick: async () => { await refreshCameras(); P().rerender(); },
        })
      );
    } else {
      nodes.push(
        el('div', { class: 'ctrl' }, [
          el('div', { class: 'row' }, [
            el('label', { class: 'lbl', text: 'Video File' }),
            el('span', { class: 'dim-hint', translate: 'no', text: m.file ? (m.fileName || window.SVI18n.t('selected')) : window.SVI18n.t('not selected') }),
          ]),
          el('button', {
            class: 'btn small', type: 'button', icon: 'film', text: 'Choose Video',
            onclick: async () => {
              const r = await window.api.pickVideo();
              if (!r) return;
              m.file = r.url;
              m.fileName = r.name;
              m.libraryId = '';
              P().push(true);
              P().rerender();
            },
          }),
        ])
      );
      if (window.SVMediaLibUi) {
        nodes.push(window.SVMediaLibUi.mount({
          selectedId: m.libraryId || '',
          onPick: (it) => {
            if (!it || !it.url) return;
            m.source = 'file';
            m.file = it.url;
            m.fileName = it.name || '';
            m.libraryId = it.id || '';
            m.enabled = true;
            P().push(true);
            P().rerender();
          },
          onRemove: (it) => {
            if (!window.SVMediaLibUi.forget(P().cfg(), it)) return;
            P().push(true);
            P().rerender();
          },
        }));
      }
      const loop = el('input', { type: 'checkbox', onchange: (e) => { m.loop = e.target.checked; P().push(true); } });
      loop.checked = m.loop !== false;
      nodes.push(P().row('Loop Playback', el('label', { class: 'switch' }, [loop, el('span', { class: 'track' })])));
    }

    nodes.push(
      P().segment('Layer', 'media.layer', [
        { value: 'back', label: 'Back' },
        { value: 'front', label: 'Front' },
      ])
    );
    nodes.push(
      P().segment('Fit', 'media.fit', [
        { value: 'cover', label: 'Cover' },
        { value: 'contain', label: 'Contain' },
        { value: 'stretch', label: 'Stretch' },
      ])
    );
    nodes.push(P().slider('Opacity', 'media.opacity', { min: 0, max: 1, step: 0.02, percent: true, noExtend: true }));
    nodes.push(
      P().segment('Blend', 'media.blend', [
        { value: 'normal', label: 'Normal' },
        { value: 'screen', label: 'Display' },
        { value: 'add', label: 'Add' },
        { value: 'multiply', label: 'Multiply' },
      ])
    );

    const mirror = el('input', { type: 'checkbox', onchange: (e) => { m.mirror = e.target.checked; P().push(true); } });
    mirror.checked = !!m.mirror;
    nodes.push(P().row('Mirror', el('label', { class: 'switch' }, [mirror, el('span', { class: 'track' })])));

    nodes.push(P().slider('Kaleidoscope Slices', 'media.kaleido', { min: 0, max: 12, step: 1, fmt: (v) => (v < 3 ? 'off' : Math.round(v) + ' dilim') }));
    nodes.push(P().slider('Hue Shift', 'media.hue', { min: 0, max: 1, step: 0.01, percent: true, noExtend: true }));
    nodes.push(P().slider('Saturation', 'media.saturate', { min: 0, max: 3, step: 0.05 }));
    nodes.push(P().slider('Bass → Zoom', 'media.audioZoom', { min: 0, max: 1, step: 0.01, percent: true }));
    nodes.push(P().slider('Bass → Opacity', 'media.audioOpacity', { min: 0, max: 1, step: 0.02, percent: true, noExtend: true }));

    return el('div', {}, nodes);
  }

  async function init() {
    if (started) return;
    started = true;
    await refreshCameras();
    if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
      navigator.mediaDevices.addEventListener('devicechange', refreshCameras);
    }
  }

  window.SVMediaPanel = { panel, init };
})();
