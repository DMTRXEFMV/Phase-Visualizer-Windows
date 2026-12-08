/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Performance look — nothing but deck, carry and blackout.
 *
 * To be read from a distance in a dark room and probably used in a hurry:
 * targets are large, contrast is high, every slot is accessible from the keyboard.
 *
 * NOT A SEPARATE WINDOW, but a full-screen layer on top of the panel. reason
 * architecture: the sole owner of the configuration is the admin panel. a second panel
 * window would be two printers of the same setting and this would happen everywhere in the project
 * the very problem that is deliberately avoided (see admin/autovj.js topic).
 * If the operator wants the view on his own screen, the panel window can be transferred to that screen.
 * moved; visualizer windows already run on separate screens. */
(function () {
  const P = () => window.SVPanel;
  const CD = () => window.SVClipDeck;
  const DP = () => window.SVClipDeckPanel;

  let host = null;
  let timer = 0;
  let cursorRow = 0;
  /* Column letters: 1..9 selects row, a..p selects column. Number+letter distinction,
     so that it can be used with one hand and without looking. */
  const COL_KEYS = 'abcdefghijklmnop';

  function deckSpec() {
    const c = P().cfg().clipdeck;
    const list = Array.isArray(c.decks) && c.decks.length ? c.decks : [{ id: 'deck', name: 'A' }];
    return list.find((d) => d.id === c.activeDeck) || list[0];
  }

  function transport() {
    const tp = window.SVTimelinePanel;
    return tp && tp.transport ? tp.transport() : null;
  }
  function clockNow() {
    const tr = transport();
    return tr ? tr.time : 0;
  }

  /* Slot preview: colors of the referenced scene. In the stage dock
     Same method used.

     An actual frame is NOT captured: so apply the visualizer to that scene.
     It would be necessary to change the scene for the sake of preview. Color
     It is distinguishable from afar in the dark and does not spoil anything. */
  function slotPreview(slot) {
    if (!slot || !slot.ref) return '';
    if (slot.type !== 'scene') return '';
    const scenes = (P().cfg().scenes || []);
    const sc = scenes.find((x) => x && x.id === slot.ref);
    const bg = sc && sc.data && sc.data.background;
    if (!bg) return '';
    if (bg.type === 'solid') return bg.solidColor || '';
    const cols = (bg.gradient && bg.gradient.colors) || [];
    if (!cols.length) return '';
    return 'linear-gradient(135deg,' + cols.join(',') + ')';
  }

  function open() {
    if (host) return;
    const el = P().el;
    const deck = CD().makeDeck(deckSpec());

    host = el('div', { class: 'perf-view' });
    host.tabIndex = 0;

    const clock = el('span', { class: 'perf-clock', text: '1.1' });
    const stop = el('button', { class: 'perf-btn', type: 'button', text: 'Stop Everything' });
    stop.addEventListener('click', () => {
      DP().engine().stopAll();
      paint();
    });
    const black = el('button', { class: 'perf-btn danger', type: 'button', text: 'Blackout' });
    black.addEventListener('click', () => P().toggleBlackout());
    const close = el('button', { class: 'perf-btn', type: 'button', text: 'Close' });
    close.addEventListener('click', hide);
    host.appendChild(el('div', { class: 'perf-head' }, [clock, stop, black, close]));

    const grid = el('div', { class: 'perf-grid' });
    grid.style.gridTemplateColumns = 'minmax(90px, auto) repeat(' + deck.cols + ', 1fr)';

    grid.appendChild(el('div', { class: 'perf-corner' }));
    for (let c = 0; c < deck.cols; c++) {
      // Column name same as panel (#637): letter if no name; shortcut letter always first
      const cn = DP().colName ? DP().colName(deck, c) : '';
      const letter = COL_KEYS[c].toUpperCase();
      const st = el('button', { class: 'perf-stopcol', type: 'button', title: 'Stop this column', text: letter + (cn && cn !== letter ? ' · ' + cn : '') }, [el('span', { class: 'perf-stopico', icon: 'stop' })]);
      const cc = c;
      st.addEventListener('click', () => {
        DP().engine().stopColumn(deckSpec().id, cc);
        paint();
      });
      grid.appendChild(st);
    }

    for (let r = 0; r < deck.rows; r++) {
      const rn = deck.rowNames[r] || String(r + 1);
      const rb = el('button', { class: 'perf-row', type: 'button', id: 'pvr-' + r, text: (r < 9 ? r + 1 + ' · ' : '') + rn });
      const rr = r;
      rb.addEventListener('click', () => {
        cursorRow = rr;
        DP().launchRow(rr);
        paint();
      });
      grid.appendChild(rb);

      for (let c = 0; c < deck.cols; c++) {
        const slot = CD().getSlot(deck, r, c);
        const cell = el('button', {
          class: 'perf-cell' + (slot ? ' filled' : ''),
          type: 'button',
          id: 'pvc-' + r + '-' + c,
        });
        const prev = slotPreview(slot);
        if (prev) cell.appendChild(el('span', { class: 'perf-thumb', style: 'background:' + prev }));
        /* Same appearance as panel (#637): color stripe, legible name (stage ID
           not) and playback progress. */
        if (slot) {
          cell.appendChild(el('span', { class: 'perf-color', style: 'background:' + DP().slotColor(slot) }));
          if (cell.style && cell.style.setProperty) cell.style.setProperty('--slot', DP().slotColor(slot));
        }
        cell.appendChild(el('span', { class: 'perf-name', icon: slot ? DP().TYPE_ICONS[slot.type] : '', text: slot ? DP().slotLabel(slot) : '' }));
        if (slot) cell.appendChild(el('span', { class: 'perf-progwrap' }, [el('span', { class: 'perf-prog' })]));
        cell.appendChild(el('span', { class: 'perf-count', text: '' }));
        const rr2 = r;
        const cc2 = c;
        /* Slot in gate mode plays while pressed (#637 CD-2); others
           Click to fire. */
        const gate = !!(slot && slot.ref && slot.launch === 'gate');
        cell.addEventListener('click', () => {
          cursorRow = rr2;
          if (slot && !gate) DP().launchSlot(rr2, cc2);
          paint();
        });
        if (gate) {
          cell.addEventListener('mousedown', (e) => {
            if (e.button != null && e.button !== 0) return;
            cursorRow = rr2;
            DP().launchSlot(rr2, cc2);
            const up = () => {
              window.removeEventListener('mouseup', up);
              if (DP().releaseSlot) DP().releaseSlot(rr2, cc2);
              paint();
            };
            window.addEventListener('mouseup', up);
            paint();
          });
        }
        grid.appendChild(cell);
      }
    }
    host.appendChild(grid);
    host.appendChild(
      el('div', {
        class: 'perf-hint',
        text: '1-9 selects a row, A-P fires a slot, Enter launches the row, Esc leaves.',
      })
    );

    host.addEventListener('keydown', onKey);
    // Door mode: when the key is released, the column returns to the previous slot
    host.addEventListener('keyup', onKeyUp);
    document.body.appendChild(host);
    host.focus();
    timer = setInterval(paint, 100);
    paint();
  }

  function onKey(e) {
    if (e.key === 'Escape') {
      hide();
      e.preventDefault();
      return;
    }
    const deck = CD().makeDeck(deckSpec());
    if (e.key >= '1' && e.key <= '9') {
      cursorRow = Math.min(deck.rows - 1, Number(e.key) - 1);
      paint();
      e.preventDefault();
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      cursorRow = Math.max(0, Math.min(deck.rows - 1, cursorRow + (e.key === 'ArrowDown' ? 1 : -1)));
      paint();
      e.preventDefault();
      return;
    }
    if (e.key === 'Enter') {
      DP().launchRow(cursorRow);
      paint();
      e.preventDefault();
      return;
    }
    const col = COL_KEYS.indexOf(String(e.key).toLowerCase());
    if (col >= 0 && col < deck.cols) {
      // Key repeat not second press (on/off mode would vibrate)
      if (!e.repeat) DP().launchSlot(cursorRow, col);
      paint();
      e.preventDefault();
    }
  }

  function onKeyUp(e) {
    const deck = CD().makeDeck(deckSpec());
    const col = COL_KEYS.indexOf(String(e.key).toLowerCase());
    if (String(e.key).length !== 1 || col < 0 || col >= deck.cols || !DP().releaseSlot) return;
    DP().releaseSlot(cursorRow, col);
    paint();
  }

  function paint() {
    if (!host || !host.isConnected) return;
    const deck = CD().makeDeck(deckSpec());
    const engine = DP().engine();
    const now = clockNow();

    const tr = transport();
    const clock = host.querySelector('.perf-clock');
    if (clock && tr) {
      const b = tr.bars();
      clock.textContent = b.bar + '.' + b.beat;
    }

    // Only the slots of this deck: playing in another deck should not burn the same cell.
    const activeList = engine.activeSlots().filter((a) => a.deckId === deck.id);
    const active = new Set(activeList.map((a) => a.slot.row + ':' + a.slot.col));
    const tempo = tr && tr.tl ? tr.tl.tempo : null;
    const prog = new Map(activeList.map((a) => [a.slot.row + ':' + a.slot.col, DP().progressOf(a, now, tempo)]));
    const armed = new Map(engine.armed.filter((a) => a.deckId === deck.id).map((a) => [a.slot.row + ':' + a.slot.col, a.at]));

    for (let r = 0; r < deck.rows; r++) {
      const rowNode = host.querySelector('#pvr-' + r);
      if (rowNode) rowNode.classList.toggle('cursor', r === cursorRow);
      for (let c = 0; c < deck.cols; c++) {
        const node = host.querySelector('#pvc-' + r + '-' + c);
        if (!node) continue;
        const key = r + ':' + c;
        node.classList.toggle('active', active.has(key));
        node.classList.toggle('armed', armed.has(key));
        node.classList.toggle('cursor', r === cursorRow);
        const cd = node.querySelector('.perf-count');
        /* The countdown only appears in the prepared slot; number to each cell
           Writing would be unreadable noise in the dark. */
        if (cd) cd.textContent = armed.has(key) ? Math.max(0, armed.get(key) - now).toFixed(1) : '';
        const pg = node.querySelector('.perf-prog');
        if (pg) pg.style.width = ((prog.get(key) || 0) * 100).toFixed(1) + '%';
      }
    }
  }

  function hide() {
    if (timer) {
      clearInterval(timer);
      timer = 0;
    }
    if (host && host.parentNode) host.parentNode.removeChild(host);
    host = null;
  }

  function isOpen() {
    return !!host;
  }

  if (typeof window !== 'undefined') window.SVPerformView = { open, hide, isOpen };
})();
