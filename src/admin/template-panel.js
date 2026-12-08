/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Ready template gallery.

   The first person to open the app gets 47 modes, 31 backgrounds, 40 effects and 98 formulas.
   encounters; This is not a starting point. Gallery by use and type
   Provides finished scenes grouped by

   Trying a template does not break the user's setup: audio device, display
   selection, broadcast and lighting settings are preserved. This is the template engine
   assurance and measured in tests/templates.test.js. */
(function () {
  const P = () => window.SVPanel;

  let group = null;
  let search = '';
  let lastApplied = '';
  let gridScroll = 0;

  function panel() {
    const el = P().el;
    const T = window.SVTemplates;
    const nodes = [];
    if (!T) return el('div', { class: 'studio-note', text: 'The template library could not be loaded.' });

    const groups = T.groups();
    if (!group || (group !== '*' && groups.indexOf(group) < 0)) group = '*';

    const grid = el('div', {
      class: 'tpl-grid',
      onscroll: (e) => { gridScroll = e.target.scrollTop; },
    });

    function renderCards() {
      grid.innerHTML = '';
      const q = search.trim().toLowerCase();
      const list = T.TEMPLATES.filter((t) => {
        if (group !== '*' && t.group !== group) return false;
        if (!q) return true;
        return (t.name + ' ' + t.desc + ' ' + t.group).toLowerCase().includes(q);
      });

      for (const t of list) {
        grid.appendChild(el('button', {
          class: 'tpl-card' + (lastApplied === t.id ? ' active' : ''),
          type: 'button',
          onclick: () => applyTemplate(t),
        }, [
          el('span', { class: 'tpl-swatch', style: swatch(t) }),
          el('span', { class: 'tpl-name', text: t.name }),
          el('span', { class: 'tpl-desc', text: t.desc }),
          el('span', { class: 'tpl-group', text: t.group }),
        ]));
      }
      if (!list.length) {
        grid.appendChild(el('div', { class: 'studio-note', text: 'No template matches the search.' }));
      }
    }

    // Grup sekmeleri
    const tabs = el('div', { class: 'tpl-tabs' });
    const allBtn = el('button', {
      class: 'btn ghost tiny' + (group === '*' ? ' active' : ''),
      type: 'button', text: 'All Files',
      onclick: () => {
        group = '*';
        updateTabs();
        renderCards();
      },
    });
    tabs.appendChild(allBtn);

    const groupBtns = [];
    for (const g of groups) {
      const b = el('button', {
        class: 'btn ghost tiny' + (group === g ? ' active' : ''),
        type: 'button', text: g,
        onclick: () => {
          group = g;
          updateTabs();
          renderCards();
        },
      });
      groupBtns.push({ btn: b, name: g });
      tabs.appendChild(b);
    }

    function updateTabs() {
      allBtn.classList.toggle('active', group === '*');
      for (const item of groupBtns) {
        item.btn.classList.toggle('active', group === item.name);
      }
    }

    nodes.push(tabs);

    const searchInput = el('input', {
      class: 'p-in', type: 'search', value: search, placeholder: 'template name or description',
      oninput: (e) => {
        search = e.target.value;
        renderCards();
      },
    });
    nodes.push(P().row('Search', searchInput));

    renderCards();
    nodes.push(grid);

    if (gridScroll > 0) {
      setTimeout(() => {
        grid.scrollTop = gridScroll;
        const active = grid.querySelector('.tpl-card.active');
        if (active) active.scrollIntoView({ block: 'nearest' });
      }, 0);
    }

    nodes.push(el('div', {
      class: 'studio-note dim-hint',
      text: 'A template only changes the scene: background, visualizer, palette, effect chain, modulation and transition. Your audio device, display selection, streaming and lighting settings stay exactly as they are.',
    }));

    return el('div', { class: 'tpl-panel' }, nodes);
  }

  // Card preview: a strip from the template's palette
  function swatch(t) {
    const cols = (t.patch.background && t.patch.background.gradient && t.patch.background.gradient.colors) ||
      ['#333', '#777'];
    const stops = cols.map((c, i) => c + ' ' + Math.round((i / cols.length) * 100) + '% ' +
      Math.round(((i + 1) / cols.length) * 100) + '%').join(', ');
    return 'background: linear-gradient(90deg, ' + stops + ')';
  }

  function applyTemplate(t) {
    const T = window.SVTemplates;
    const cur = P().cfg();
    const next = T.apply(cur, t, {
      defaultConfig: window.SV.defaultConfig,
      deepMerge: window.SV.deepMerge,
      clone: window.SV.clone,
    });
    /* The configuration object is kept by reference throughout the panel; instead of
       we change the CONTENT instead of putting a new one, otherwise open panels
       he would continue to look at the old object. */
    const gridEl = document.querySelector('.tpl-grid');
    if (gridEl) gridScroll = gridEl.scrollTop;
    for (const k of Object.keys(cur)) delete cur[k];
    Object.assign(cur, next);
    if (cur.layerStack && cur.layerStack.enabled && window.SVLayers && window.SVLayers.syncStackState) {
      window.SVLayers.syncStackState(cur);
    }
    lastApplied = t.id;
    P().apply();
    P().toast('"' + t.name + '" applied.');
  }

  window.SVTemplatePanel = {
    panel,
    clearLastApplied() { lastApplied = ''; },
  };
})();
