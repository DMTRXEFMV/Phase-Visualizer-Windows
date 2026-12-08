/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
/* Phase modifications: Copyright (c) 2026 DMTRXEFMV. Original notices above are retained. */
'use strict';
/* Interface icons (#665). The Phase family uses a 24-unit grid, consistent strokes, rounded caps/joins and currentColor. Icons are path data shared by SVG and Canvas Path2D, including timeline clips. SVIcons.el(name) creates SVG; SVIcons.draw(ctx,name,x,y,size) draws on Canvas; SVIcons.has(name) checks availability. The panel el() helper accepts icon names. Original authorship notices are retained. */
(function () {
  const root = typeof window !== 'undefined' ? window : globalThis;
  // Circle: two half arcs
  const C = (cx, cy, r) => `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`;
  // Rectangle with rounded corners
  const R = (x, y, w, h, r) => (r
    ? `M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}h${-(w - 2 * r)}a${r} ${r} 0 0 1 ${-r} ${-r}v${-(h - 2 * r)}a${r} ${r} 0 0 1 ${r} ${-r}z`
    : `M${x} ${y}h${w}v${h}h${-w}z`);
  // Elips
  const E = (cx, cy, rx, ry) => `M${cx - rx} ${cy}a${rx} ${ry} 0 1 0 ${2 * rx} 0a${rx} ${ry} 0 1 0 ${-2 * rx} 0z`;

  /* Description: Array [path, 'f'?]. 'f' → draw solid (no line), otherwise line. */
  const s = (d) => [d];
  const f = (d) => [d, 'f'];

  const STAR = 'M12 3.5L14.47 9.1L20.56 9.72L15.99 13.8L17.29 19.78L12 16.7L6.71 19.78L8.01 13.8L3.44 9.72L9.53 9.1Z';
  const GEAR = 'M9.70 5.28L10.15 2.89L13.85 2.89L14.30 5.28L15.12 5.62L17.14 4.25L19.75 6.86L18.38 8.88L18.72 9.70L21.11 10.15L21.11 13.85L18.72 14.30L18.38 15.12L19.75 17.14L17.14 19.75L15.12 18.38L14.30 18.72L13.85 21.11L10.15 21.11L9.70 18.72L8.88 18.38L6.86 19.75L4.25 17.14L5.62 15.12L5.28 14.30L2.89 13.85L2.89 10.15L5.28 9.70L5.62 8.88L4.25 6.86L6.86 4.25L8.88 5.62Z';
  const TRAY = 'M4 14.5v3.5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3.5';
  const SPEAKER = 'M4 9.5h3.5L12 5.5v13l-4.5-4H4z';
  const LOCK_BODY = R(5, 10.5, 14, 10, 2);

  const ICONS = {};

  // Phase Flow family: continuous, open contours on the same 24-unit grid.
  // Every named glyph has an explicit design; SVG, masks and canvas share it.
  const FLOW = {
    save:R(5,4,14,16,2)+'M9 4v5h6V4M9 20v-6h6v6',
    export:TRAY+'M12 15V4m-5 5 5-5 5 5',import:TRAY+'M12 4v11m-5-5 5 5 5-5',
    upload:'M5 16c2-4 5-4 7-11 2 7 5 7 7 11M12 5v15',download:'M5 8c2 4 5 4 7 11 2-7 5-7 7-11M12 4v15',
    trash:'M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13M10 11v5M14 11v5',
    folder:'M4 19V6a1 1 0 0 1 1-1h5l2 3h7a1 1 0 0 1 1 1v10H4z',
    'folder-open':'M4 19V6h6l2 3h7v2M4 19l3-7h14l-3 7H4z',
    file:'M6 20V4h8l4 4v12H6zM14 4v4h4',copy:R(8,8,12,12,2)+'M16 8V4H4v12h4',
    paste:R(5,5,14,15,2)+R(9,3,6,4,1)+'M9 12h6m-6 4h4',
    box:'M4 7l8-4 8 4v10l-8 4-8-4V7zm0 0 8 4 8-4M12 11v10',
    archive:R(4,4,16,16,3)+'M12 4v5m-2 3h4v4h-4z',pin:'M9 4h6M10 4v6l-3 4h10l-3-4V4M12 14v7',
    tag:'M4 5v6l9 9 7-7-9-9H5a1 1 0 0 0-1 1z'+C(8,8,1),
    search:C(10,10,6)+'M14.5 14.5 20 20',pencil:'M5 19l1-5L16 4l4 4L10 18l-5 1zM14 6l4 4',
    scissors:C(6,7,2.5)+C(6,17,2.5)+'M8 9 20 19M8 15 20 5',
    lock:R(6,10,12,10,2)+'M8 10V7a4 4 0 0 1 8 0v3M12 14v2',unlock:R(6,10,12,10,2)+'M8 10V7a4 4 0 0 1 7.5-2M12 14v2',
    check:'M4 12c3 0 4 3 6 5 3-5 6-8 10-11','check-circle':C(12,12,9)+'M7 12l3 4 7-8',
    x:'M6 6c4 4 8 8 12 12M18 6c-4 4-8 8-12 12',star:STAR,'star-fill':STAR,
    warning:'M12 4 21 20H3L12 4zM12 10v4m0 3v.1',info:C(12,12,9)+'M12 11v6m0-10v.1',dot:C(12,12,3),
    plus:'M12 5v14M5 12h14',minus:'M5 12h14',play:'M8 5v14l11-7L8 5z',pause:'M8 5v14M16 5v14',stop:R(6,6,12,12,2),record:C(12,12,6),
    next:'M5 6v12l9-6-9-6zM18 5v14',prev:'M19 6v12l-9-6 9-6zM6 5v14',
    'play-pause':'M4 6v12l8-6-8-6zM16 6v12M20 6v12',
    loop:'M4 11V9c0-2 1-3 3-3h12m-4-3 4 3-4 3M20 13v2c0 2-1 3-3 3H5m4-3-4 3 4 3',
    shuffle:'M4 6c10 0 6 12 16 12m-4-4 4 4-4 3M4 18c10 0 6-12 16-12m-4-3 4 3-4 4',
    refresh:'M20 10a8 8 0 0 0-14-3M4 14a8 8 0 0 0 14 3M6 3v4h4M18 21v-4h-4',
    reset:'M5 9a8 8 0 1 1-1 5M5 4v5h5',undo:'M9 5 4 10l5 5M4 10h10c7 0 7 9 0 9h-3',redo:'M15 5l5 5-5 5M20 10H10c-7 0-7 9 0 9h3',
    dice:R(4,4,16,16,4)+C(8,8,.8)+C(16,8,.8)+C(12,12,.8)+C(8,16,.8)+C(16,16,.8),
    cut:'M12 4v16M8 8l-4 4 4 4M16 8l4 4-4 4',
    'chevron-left':'M15 5c-2 3-4 5-7 7 3 2 5 4 7 7','chevron-right':'M9 5c2 3 4 5 7 7-3 2-5 4-7 7',
    'chevron-up':'M5 15c3-2 5-4 7-7 2 3 4 5 7 7','chevron-down':'M5 9c3 2 5 4 7 7 2-3 4-5 7-7',
    'caret-down':'M7 9l5 6 5-6','caret-right':'M9 7l6 5-6 5',
    'arrow-up':'M12 20V4M6 10l6-6 6 6','arrow-down':'M12 4v16M6 14l6 6 6-6','arrow-right':'M4 12h16M14 6l6 6-6 6',
    'corner-tl':'M19 19 5 5m0 10V5h10','corner-tr':'M5 19 19 5M9 5h10v10',
    'corner-bl':'M19 5 5 19M5 9v10h10','corner-br':'M5 5l14 14m-10 0h10V9',
    redirect:'M4 19v-5c0-4 3-7 7-7h8m-5-4 5 4-5 4',swap:'M4 8h16m-4-4 4 4-4 4M20 16H4m4-4-4 4 4 4',
    follow:'M4 12h14m-5-5 5 5-5 5M21 5v14',fullscreen:'M4 9V4h5m6 0h5v5M4 15v5h5m6 0h5v-5',
    fit:'M4 5v14M20 5v14M8 12h8m-6-3-3 3 3 3m4-6 3 3-3 3',target:C(12,12,6)+'M12 3v5m0 8v5M3 12h5m8 0h5',
    aim:C(12,12,9)+C(12,12,4),grip:'M7 7c4 0 6-2 10-2M7 13c4 0 6-2 10-2M7 19c4 0 6-2 10-2',
    'lanes-less':'M4 12h16M12 3v5m-3-3 3 3 3-3M12 21v-5m-3 3 3-3 3 3',
    'lanes-more':'M4 12h16M12 8V3m-3 3 3-3 3 3M12 16v5m-3-3 3 3 3-3',
    image:R(3,5,18,14,3)+C(8,10,1.5)+'M4 17c3-6 5-6 9-1 2-3 4-3 7 1',
    background:R(3,5,18,14,3)+'M4 16c5-8 7 5 12-3 2-3 3-2 4 0'+C(16,9,1),
    film:R(4,4,16,16,2)+'M8 4v16M16 4v16M4 9h4m8 0h4M4 15h4m8 0h4',
    clapper:'M4 10h16v10H4V10zM4 10 3 6l16-3 1 4-16 3zM8 5l3 4m3-5 3 4',
    video:R(3,6,12,12,3)+'M15 10l6-4v12l-6-4',camera:'M4 8h3l2-3h6l2 3h3v12H4V8z'+C(12,13,3),
    music:'M9 18V6l10-2v12'+E(6,18,3,2)+E(16,16,3,2),
    speaker:SPEAKER+'M15 9c3 1 3 5 0 6m3-9c5 3 5 9 0 12',mute:SPEAKER+'M16 9l5 6m0-6-5 6',
    mic:R(9,3,6,11,3)+'M6 11a6 6 0 0 0 12 0M12 17v4M9 21h6',text:'M5 8V5h14v3M12 5v15M8 20h8',
    bars:'M4 19c0-3 1-4 2-6m3 6c0-5 1-9 2-13m3 13c0-4 1-5 2-8m3 8c0-5 1-10 2-15',
    wave:'M3 15c4 0 4-9 8-9s3 12 7 12c2 0 3-3 3-5',drop:'M12 3c3 5 7 8 7 12a7 7 0 0 1-14 0c0-4 4-7 7-12zM8 15c0 2 1 3 3 3',
    code:'M8 6l-5 6 5 6M16 6l5 6-5 6M14 4l-4 16',monitor:R(3,4,18,13,3)+'M12 17v4M8 21h8',
    tv:R(3,7,18,13,3)+'M8 3l4 4 4-4',window:R(3,4,18,16,3)+'M3 9h18M7 6.5h.1m3 0h.1',phone:R(7,3,10,18,3)+'M11 17h2',
    gear:C(12,12,7)+C(12,12,2.5)+'M12 3v2m0 14v2M3 12h2m14 0h2M5.5 5.5l1.5 1.5m10 10 1.5 1.5M5.5 18.5 7 17m10-10 1.5-1.5',
    sliders:'M5 20c0-6 2-10 2-16M11 20c0-6 2-10 2-16M17 20c0-6 2-10 2-16'+C(6,12,2)+C(12,8,2)+C(18,16,2),
    keys:R(3,5,18,14,3)+'M7 9h.1m4 0h.1m4 0h.1m-8 5h.1m4 0h6',
    broadcast:C(12,12,2)+'M7 7a7 7 0 0 0 0 10M17 7a7 7 0 0 1 0 10M4 4a11 11 0 0 0 0 16M20 4a11 11 0 0 1 0 16',
    magnet:'M5 5v9a7 7 0 0 0 14 0V5h-4v9a3 3 0 0 1-6 0V5H5z',
    bulb:'M8 16c0-3-3-3-3-7a7 7 0 0 1 14 0c0 4-3 4-3 7H8zM8 19h8m-6 3h4',
    palette:'M4 8c5 1 5-5 10-4s8 6 5 10c-2 3-6-1-7 3s-5 5-8 0c-2-3-2-6 0-9zM6 10c4 1 5-3 9-3M6 15c4 1 4-3 8-3',
    rainbow:'M3 19V13a9 9 0 0 1 18 0v6M7 19v-6a5 5 0 0 1 10 0v6M11 19v-6a1 1 0 0 1 2 0v6',
    sun:C(12,12,4)+'M12 3v2m0 14v2M3 12h2m14 0h2M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2',
    moon:'M19 16A9 9 0 0 1 8 3a9 9 0 1 0 11 13z',bolt:'M13 3 5 14h6l-1 7 9-12h-7l1-6z',
    sparkles:'M9 3c0 5-2 7-6 8 4 1 6 3 6 8 1-5 3-7 7-8-4-1-6-3-7-8zM18 3v5m-2-2h4M19 16v5m-2-2h4',
    sparkle:'M12 3c1 6 3 8 9 9-6 1-8 3-9 9-1-6-3-8-9-9 6-1 8-3 9-9z',
    fog:'M3 8c5-4 6 4 11 0s5-2 7-2M3 13c5-4 6 4 11 0s5-2 7-2M3 18c5-4 6 4 11 0s5-2 7-2',
    disco:C(12,13,8)+'M12 2v3m-8 8h16M12 5c-6 5-6 11 0 16 6-5 6-11 0-16z',
    flask:'M9 3h6M10 3v7L5 18c-1 2 0 3 2 3h10c2 0 3-1 2-3l-5-8V3M7 17c4 1 4-4 9-3',
    library:R(4,4,4,16,1)+R(10,4,4,16,1)+'M16 5l4-1 3 15-4 1-3-15z',
    layers:'M3 8c4 0 5-4 9-4s5 4 9 4c-4 0-5 4-9 4S7 8 3 8zM3 13c4 0 5 4 9 4s5-4 9-4M3 18c4 0 5 4 9 4s5-4 9-4',cube:'M4 7l8-4 8 4v10l-8 4-8-4V7zm0 0 8 5 8-5M12 12v9',
    infinity:'M12 12c-8-13-13 8-5 5 4-1 6-9 10-10 8-3 3 18-5 5z',ellipse:E(12,12,9,6),
    'chart-line':'M4 4v16h16M7 15c4 0 3-7 7-4s3-4 6-5','chart-bar':'M4 4v16h16M8 16v-4m5 4V7m5 9v-6',
    list:'M8 6h12M8 12h12M8 18h12M4 6h.1m-.1 6h.1m-.1 6h.1',grid:R(4,4,6,6,1.5)+R(14,4,6,6,1.5)+R(4,14,6,6,1.5)+R(14,14,6,6,1.5),
    warp:'M3 5c6 4 12 4 18 0M3 12c6-4 12-4 18 0M3 19c6-4 12-4 18 0M8 3c4 6 4 12 0 18M16 3c-4 6-4 12 0 18',
    timeline:'M4 5v15h17M10 3v18M14 7h5v3h-5M5 14h9v3H5',
    share:C(5,12,2)+C(19,5,2)+C(19,19,2)+'M7 11l10-5M7 13l10 5',
    dna:'M7 3c0 7 10 11 10 18M17 3c0 7-10 11-10 18M8 5h8M8 19h8M9 9h6m-6 6h6',
    drum:E(12,8,8,4)+'M4 8v10c4 4 12 4 16 0V8M8 11v9m8-9v9',
    metronome:'M9 3h6l4 18H5L9 3zM12 16l6-10M6 17h12',
    hand:'M8 13V6a1.5 1.5 0 0 1 3 0v5M11 11V4a1.5 1.5 0 0 1 3 0v7M14 11V6a1.5 1.5 0 0 1 3 0v8c0 9-8 9-11 3l-2-3c-1-3 2-4 4 0',
  };
  for (const name of Object.keys(FLOW)) {
    if (!FLOW[name]) throw new Error('Missing Phase icon: ' + name);
    ICONS[name] = [s(FLOW[name])];
  }
  ICONS['star-fill']=[f(FLOW['star-fill'])];
  ICONS.dot=[f(FLOW.dot)];
  const NS = 'http://www.w3.org/2000/svg';

  function has(name) { return Object.prototype.hasOwnProperty.call(ICONS, name); }

  /* SVG element. Unknown name silently does not remain blank: 'dot' is drawn and sent to console
     is written, so that the missing icon does not leave an invisible gap in the interface. */
  function el(name, cls) {
    const def = has(name) ? ICONS[name] : ICONS.dot;
    if (!has(name) && typeof console !== 'undefined') console.warn('[icons] Unknown icon:', name);
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', 'svi svi-' + name + (cls ? ' ' + cls : ''));
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    /* Line attributes above element: even though there is no icon CSS on the page
       (broadcast server's control page) is drawn correctly. Size with CSS
       crushable; The default depends on the size of the text. */
    svg.setAttribute('width', '1.15em');
    svg.setAttribute('height', '1.15em');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.65');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    for (const [d, mode] of def) {
      const p = document.createElementNS(NS, 'path');
      p.setAttribute('d', d);
      if (mode === 'f') { p.setAttribute('fill', 'currentColor'); p.setAttribute('stroke', 'none'); }
      svg.appendChild(p);
    }
    return svg;
  }

  /* Plain SVG text (when setting up data: URL for CSS mask-image). */
  function markup(name, color) {
    const def = has(name) ? ICONS[name] : ICONS.dot;
    const c = color || '#000';
    const body = def.map(([d, mode]) => (mode === 'f'
      ? `<path d="${d}" fill="${c}"/>`
      : `<path d="${d}" fill="none" stroke="${c}" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"/>`)).join('');
    return `<svg xmlns="${NS}" viewBox="0 0 24 24">${body}</svg>`;
  }

  /* Drawing on canvas: (x,y) top left corner, size pixels. Current color of ctx
     taken from fillStyle; The line color is also equalized to it. */
  function draw(ctx, name, x, y, size) {
    if (!ctx || typeof Path2D === 'undefined') return;
    const def = has(name) ? ICONS[name] : ICONS.dot;
    const k = size / 24;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(k, k);
    ctx.strokeStyle = ctx.fillStyle;
    ctx.lineWidth = 1.65;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const [d, mode] of def) {
      const p = new Path2D(d);
      if (mode === 'f') ctx.fill(p); else ctx.stroke(p);
    }
    ctx.restore();
  }

  /* Changes the icon and text of a button together. to textContent
     typing directly deletes the icon; buttons that change status (Open/Apply,
     Fade/Remove, play/pause) uses this. The text is a separate text
     stays at node: translation maps to full text node. */
  function set(node, name, text) {
    if (!node) return node;
    while (node.firstChild) node.removeChild(node.firstChild);
    if (name) node.appendChild(el(name, text ? 'svi-lead' : ''));
    if (text) node.appendChild(document.createTextNode(text));
    node.dataset.icon = name || '';
    return node;
  }

  /* Puts the icon on [data-icon] elements in static HTML (top bar,
     alert tapes, dock buttons). The text remains as it is. second time
     If called, a second icon is not added to the same element. */
  function hydrate(root) {
    const scope = root || document;
    scope.querySelectorAll('[data-icon]').forEach((n) => {
      const name = n.getAttribute('data-icon');
      if (!name || (n.firstChild && n.firstChild.nodeType === 1 && n.firstChild.classList && n.firstChild.classList.contains('svi'))) return;
      n.insertBefore(el(name, n.textContent.trim() ? 'svi-lead' : ''), n.firstChild);
    });
  }

  const api = { el, set, draw, markup, has, hydrate, names: () => Object.keys(ICONS), ICONS };
  root.SVIcons = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
