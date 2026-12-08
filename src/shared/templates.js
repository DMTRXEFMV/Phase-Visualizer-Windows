/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Ready-made scene templates.

   The first person to open the app gets 47 modes, 31 backgrounds, 40 effects and 98 formulas.
   encounters. This is not an option but a stroke. That's why templates exist:
   by (club, ambiance, streaming, lyrics, screensaver) and genre
   grouped finished scenes, all applied with one click.

   Each template touches ONLY the part of the configuration that sets the scene:
   background, visualizer, palette, effects chain, modulation and transition.
   User's preferences such as audio device, screen selection, broadcast settings, lighting, etc.
   areas of its own installation are preserved — try a template installation
   should not spoil it. */
(function () {
  // Short post: color palette
  const pal = (...colors) => ({ background: { gradient: { colors } } });

  // Template description
  const T = (id, group, name, desc, patch) => ({ id, group, name, desc, patch });

  // Effect chain entry
  const fx = (type, params) => ({ type, enabled: true, opacity: 1, params: params || {} });

  // Modulation routing
  const mod = (source, target, min, max, extra) =>
    Object.assign({ id: 'tpl_' + source + '_' + target.replace(/\W/g, ''), enabled: true, source, target, min, max, mode: 'set', curve: 'linear', amount: 1 }, extra || {});

  const V = (type, over) => ({ visualizer: Object.assign({ type }, over || {}) });
  const B = (type, over) => ({ background: Object.assign({ type }, over || {}) });

  // Merge multiple parts into one patch (deep)
  function merge(...parts) {
    const out = {};
    const deep = (dst, src) => {
      for (const k in src) {
        const v = src[k];
        if (v && typeof v === 'object' && !Array.isArray(v)) {
          dst[k] = dst[k] && typeof dst[k] === 'object' && !Array.isArray(dst[k]) ? dst[k] : {};
          deep(dst[k], v);
        } else {
          dst[k] = v;
        }
      }
    };
    for (const p of parts) deep(out, p);
    return out;
  }

  const TEMPLATES = [
    // ====================== CLUB / STAGE =======================
    T('club-strobe', 'Club', 'Strobe Wall', 'Hard bars, bloom, and a wall that flares on every beat.',
      merge(
        B('grid', { gradient: { speed: 0.8, audioReactivity: 1, brightness: 1.1 } }),
        V('blocks', { barCount: 96, glow: 0.8, gap: 0.2, rainbow: false, color: '#ff2d55', color2: '#00e5ff' }),
        pal('#ff2d55', '#ff8a00', '#00e5ff', '#7c5cff', '#ffffff'),
        { postfx: [fx('bloom', { threshold: 0.4, intensity: 1.5, radius: 3 }), fx('chroma', { amount: 0.006 })] },
        { modulation: { routes: [mod('anKick', 'postfx.0.params.intensity', 0.8, 2.6, { curve: 'exp' })] } },
        { transition: { type: 'flash', duration: 0.35, unit: 'seconds' } }
      )),

    T('club-tunnel', 'Club', 'Hyper Tunnel', 'An endless tunnel that breathes with the bass.',
      merge(
        B('corridor', { gradient: { brightness: 1.35, audioReactivity: 1.1, speed: 0.8 } }),
        V('tunnel', { glow: 0.85, thickness: 0.7, rainbow: true, barCount: 140 }),
        pal('#1a0033', '#7c3aed', '#00e5ff', '#ff2d95', '#ffe066'),
        { postfx: [fx('bloom', { threshold: 0.35, intensity: 1.5 }), fx('zoomblur', { strength: 0.18 })] },
        { modulation: { routes: [mod('bass', 'postfx.1.params.strength', 0, 0.45, { curve: 'exp' })] } },
        { transition: { type: 'zoom', duration: 0.5 } }
      )),

    T('club-laser', 'Club', 'Laser Grid', 'Moiré grids in laser colors.',
      merge(
        B('grid'), V('moire', { glow: 0.9, barCount: 200, rainbow: false, color: '#00ff9d', color2: '#ff0066' }),
        pal('#00ff9d', '#00e5ff', '#ff0066', '#ffee00'),
        { postfx: [fx('bloom', { threshold: 0.3, intensity: 1.8 }), fx('starfilter', { len: 0.06 })] },
        { transition: { type: 'wipe', duration: 0.4 } }
      )),

    T('club-mandala', 'Club', 'Mandala Drop', 'A symmetric mandala that opens and closes on the beat.',
      merge(
        B('nebula'), V('mandala', { glow: 0.75, barCount: 128 }),
        pal('#2b0055', '#ff007a', '#ffb300', '#00ffe1'),
        { postfx: [fx('bloom', { intensity: 1.2 }), fx('kaleido', { slices: 8 })] },
        { modulation: { routes: [mod('anKick', 'visualizer.glow', 0.3, 1, { curve: 'exp' })] } }
      )),

    T('club-strobefloor', 'Club', 'Strobe Floor', 'An isometric city where every band is a tower.',
      merge(
        B('hexpulse'), V('isocity', { thickness: 0.7, barCount: 140 }),
        pal('#06060f', '#3d5afe', '#00e5ff', '#ff4081'),
        { postfx: [fx('bloom', { intensity: 0.9 }), fx('vignette', { amount: 0.4 })] }
      )),

    T('club-fireworks', 'Club', 'Fireworks', 'Fireworks on every beat.',
      merge(
        B('starfield'), V('fireworks', { glow: 0.8, sensitivity: 0.9 }),
        pal('#050510', '#ffcc00', '#ff3b30', '#34c759', '#5ac8fa'),
        { postfx: [fx('bloom', { threshold: 0.45, intensity: 1.4 })] }
      )),

    T('club-milkdrop', 'Club', 'MilkDrop Flow', 'Classic MilkDrop flow, with feedback.',
      merge(V('milkdrop'), B('solid', { solidColor: '#000000' }),
        pal('#0a0020', '#7c4dff', '#00e5ff', '#ff4081'),
        { postfx: [fx('bloom', { intensity: 0.7 })] })),

    T('club-attractor', 'Club', 'Strange Attractor', 'Strange attractors that change on the beat.',
      merge(B('solid', { solidColor: '#03030a' }), V('attractorfield', { glow: 0.6, thickness: 0.6 }),
        pal('#00e5ff', '#7c5cff', '#ff2d95', '#ffffff'),
        { postfx: [fx('bloom', { intensity: 1.3 }), fx('trails', { amount: 0.4 })] })),

    // ======================= AMBIENCE ========================
    T('amb-aurora', 'Ambient', 'Aurora', 'Slow northern lights over a calm wave.',
      merge(B('aurora', { gradient: { speed: 0.25, brightness: 0.9 } }), V('wave', { thickness: 0.3, glow: 0.4, lineWidth: 2 }),
        pal('#04121f', '#0f8a7a', '#3ad6c0', '#a3e4ff'),
        { postfx: [fx('bloom', { threshold: 0.6, intensity: 0.6 }), fx('grain', { amount: 0.06 })] },
        { transition: { type: 'crossfade', duration: 2.5 } })),

    T('amb-ink', 'Ambient', 'Ink in Water', 'Ink clouds, very slow.',
      merge(B('ink', { gradient: { speed: 0.18 } }), V('none'),
        pal('#0a0a12', '#2b3a67', '#6b4e9e', '#c86dd7'),
        { postfx: [fx('grain', { amount: 0.08 }), fx('vignette', { amount: 0.35 })] },
        { transition: { type: 'crossfade', duration: 3 } })),

    T('amb-contours', 'Ambient', 'Topography', 'Contour lines, the calm of a map.',
      merge(B('contours'), V('none'),
        pal('#07110d', '#1f5c4a', '#4fbf9a', '#d7f5e8'),
        { postfx: [fx('grain', { amount: 0.05 })] })),

    T('amb-caustics', 'Ambient', 'Underwater', 'Light refracted through a water surface.',
      merge(B('caustics'), V('none'),
        pal('#021018', '#0b4a63', '#28a3c4', '#bff2ff'),
        { postfx: [fx('blur', { radius: 1.2 }), fx('vignette', { amount: 0.3 })] })),

    T('amb-embers', 'Ambient', 'Embers', 'Rising embers.',
      merge(B('embers'), V('none'),
        pal('#120602', '#7a2a06', '#e0651b', '#ffc46b'),
        { postfx: [fx('bloom', { threshold: 0.5, intensity: 1 })] })),

    T('amb-liquid', 'Ambient', 'Liquid Metal', 'Bands of liquid metal.',
      merge(B('liquid'), V('none'),
        pal('#0b0b10', '#4a4f63', '#9aa6c2', '#e8eeff'),
        { postfx: [fx('sharpen', { amount: 0.6 })] })),

    T('amb-globe', 'Ambient', 'Night Globe', 'A rotating globe mesh.',
      merge(B('globe'), V('none'),
        pal('#02030a', '#1b3a6b', '#3f8ad6', '#a9d8ff'),
        { postfx: [fx('bloom', { intensity: 0.7 })] })),

    T('amb-flow', 'Ambient', 'Flow Field', 'Trails drifting through a noise field.',
      merge(B('solid', { solidColor: '#05060b' }), V('flowfield', { thickness: 0.4, lineWidth: 2 }),
        pal('#0a1220', '#2e6f8e', '#63c7b2', '#f2e9c9'),
        { postfx: [fx('bloom', { intensity: 0.6 })] })),

    T('amb-interference', 'Ambient', 'Interference', 'A wave interference pattern.',
      merge(B('solid', { solidColor: '#03040a' }), V('interference', { thickness: 0.5 }),
        pal('#001018', '#0a5a6e', '#3fd0c9', '#eaf7ff'))),

    // ======================== YAYIN / OBS ========================
    T('str-corner', 'Streaming', 'Corner Bars', 'Transparent background, bars in the lower corner.',
      merge(B('transparent'), V('bars', { barCount: 64, position: 'bottom', glow: 0.5, gap: 0.4, rainbow: false, color: '#7c5cff', color2: '#21d4fd' }),
        pal('#7c5cff', '#21d4fd', '#ff4ecd'),
        { postfx: [] })),

    T('str-wave', 'Streaming', 'Clean Wave', 'Transparent, a thin waveform line.',
      merge(B('transparent'), V('wave', { thickness: 0.22, lineWidth: 3, glow: 0.45, rainbow: false, color: '#ffffff', color2: '#7c5cff' }),
        pal('#ffffff', '#7c5cff'))),

    T('str-ring', 'Streaming', 'Ring Meter', 'A transparent circular spectrum, for framing an avatar.',
      merge(B('transparent'), V('circular', { barCount: 96, glow: 0.5, thickness: 0.35 }),
        pal('#00e5ff', '#7c5cff', '#ff4ecd'))),

    T('str-scope', 'Streaming', 'Scope Overlay', 'A transparent oscilloscope with phosphor persistence.',
      merge(B('transparent'), V('scope', { thickness: 0.75, lineWidth: 2, rainbow: false, color: '#4ade80' }),
        pal('#4ade80', '#22d3ee'))),

    T('str-lowerthird', 'Streaming', 'Lower Third', 'A dot matrix along the lower third.',
      merge(B('transparent'), V('dots', { barCount: 72, position: 'bottom', glow: 0.4 }),
        pal('#ff8a00', '#ff2d55', '#7c5cff'))),

    T('str-meter', 'Streaming', 'Studio Meters', 'Goniometer — for checking the stereo image.',
      merge(B('solid', { solidColor: '#07070c' }), V('goniometer', { glow: 0.3, rainbow: false, color: '#7dd3fc' }),
        pal('#7dd3fc', '#a78bfa'))),

    /* ====================== MUSIC VIDEO ======================

       Official channel and song video layout. Conscious of club/VJ material
       separately: limited number of bars, muted colour, logo BEHIND the bars
       not a placement that it stands NEXT to and the track/artist name underneath.

       They are all built with a stack of layers, because this order requires them to be in the same scene.
       multiple blocks of text and separate placement of bars. texts piece
       He feeds on his knowledge; They show a placeholder when empty.

       The logo area is filled with the user's own image (from the Logo card). template
       It does not change the logo file, only adjusts its location and size. */

    // common parts
    ...(() => {
      /* Calm, slow, vertical floor that reacts little to sound. No grain: on the cards
         floor should remain flat and clean (user feedback, 10.10; formerly
         0.1–0.2 grains made the ground look sandy). */
      const ground = (over) => B('gradient', {
        gradient: merge({
          style: 'soft', speed: 0.1, drift: 0.02, wander: 0.2, orbit: 0.15,
          swirl: 0.1, scale: 1.6, warp: 0.08, audioReactivity: 0.22,
          brightness: 0.9, audioBrightness: 0.5, audioHue: 0, grain: 0, vignette: 0.42,
        }, over || {}),
      });

      // Margin: bars and card aligned on the same vertical line
      const M = 0.07;

      // Bars in broadcast order: few, thin, no rainbows
      const barLayer = (id, over) => ({
        id, name: 'Bars', kind: 'visualizer', type: 'bars',
        settings: { visualizer: Object.assign({
          barCount: 64, gap: 0.42, rainbow: false, cap: false, glow: 0.18,
          position: 'bottom', sensitivity: 0.7, mirror: false,
          barSpan: 1 - 2 * M, barCenterX: 0.5, barHeight: 0.3, baseline: 0.62,
          spectrum: { scale: 'log', amplitude: 'db', floorDb: -38, attack: 0.012, release: 0.22, spread: 0.2, smooth: 0.3 },
        }, over || {}) },
      });

      /* Card: artist, single "Song Playing" with cover and track name next to it
         in the layer. The cover is placed next to the text by the engine and the text
         is centered vertically on the block; `anchor:'group'` with x on the left of the cover
         is the edge. In the past, the logo and two text layers were located separately:
         The distance between the cover and the text is wide at 16:9 and narrow at 9:16, the text is on the cover.
         It was sliding down accordingly. If there is no cover, the text sits on the edge. */
      const card = (id, over) => ({
        id, name: 'Now Playing', kind: 'nowplaying', type: 'nowplaying',
        settings: {
          visualizer: { glow: 0 },
          nowplaying: merge({
            enabled: true, source: 'system', mode: 'always', animation: 'fade', speed: 'normal', style: 'modern',
            coverOverlay: true, coverSource: 'auto', coverSide: 'left', anchor: 'group', placeholder: true,
            coverFit: 'cover', coverSize: 0.19, coverGap: 0.14, coverRadius: 0.06, coverAudioScale: 0,
            show: { title: true, artist: true, album: false, appName: false, elapsed: false, remaining: false, total: false, bar: false },
            oneLine: false, uppercase: false,
            x: M, y: 0.82, align: 'left', vAlign: 'middle', size: 0.058, weight: 800, lineGap: 0.3, maxWidth: 0.6,
            scrollLongTitles: true,
            colorMode: 'custom', useCustomColor: true, color: '#ffffff', colorDim: '#cfcfd8', colorBar: '#ffffff',
            outline: 0, shadow: 0.25, audioScale: 0, opacity: 1,
          }, over || {}),
        },
      });

      const stack = (...layers) => ({ layerStack: { enabled: true }, layers });
      const bg = (id) => ({ id, name: 'Ground', kind: 'background', type: 'gradient' });

      return [
        T('bc-label', 'Music Video', 'Label Card',
          'Official channel layout: a wide bar strip with the cover and track details beneath it.',
          merge(
            ground({ brightness: 0.85 }),
            pal('#0b0405', '#1a0709', '#4a0d14', '#b8121f', '#ff2d3a'),
            stack(
              bg('bcl_bg'),
              barLayer('bcl_bars', { color: '#ff2d3a', barCount: 72, barHeight: 0.32, baseline: 0.64 }),
              card('bcl_card')
            ),
            { postfx: [fx('bloom', { threshold: 0.72, intensity: 0.35, radius: 2 })] }
          )),

        T('bc-artwork', 'Music Video', 'Artwork Card',
          'A large cover on the left with the track details beside it, bars above.',
          merge(
            ground({ brightness: 0.8 }),
            pal('#0a0406', '#210a10', '#5c1220', '#c81f33', '#ff5566'),
            stack(
              bg('bca_bg'),
              barLayer('bca_bars', { color: '#ff4757', barCount: 80, barHeight: 0.28, baseline: 0.52 }),
              card('bca_card', { coverSize: 0.27, size: 0.066, y: 0.78, coverRadius: 0.05 })
            ),
            { postfx: [fx('bloom', { threshold: 0.75, intensity: 0.3 })] }
          )),

        T('bc-line', 'Music Video', 'Baseline Bars',
          'Bars sitting on a bright baseline with a large title below.',
          merge(
            ground({ brightness: 0.75, vignette: 0.5 }),
            pal('#0a0410', '#1b0726', '#4a0f52', '#c81d8e', '#ff2d95'),
            stack(
              bg('bcn_bg'),
              barLayer('bcn_bars', { color: '#ff2d95', barCount: 110, gap: 0.3, glow: 0.32, barHeight: 0.3, baseline: 0.6 }),
              card('bcn_card', { coverSize: 0.17, size: 0.074, y: 0.79, coverRadius: 0.5 })
            ),
            { postfx: [fx('bloom', { threshold: 0.6, intensity: 0.55 })] }
          )),

        T('bc-amber', 'Music Video', 'Amber Room',
          'A ground falling from dark to warm amber, with a bar strip across the middle.',
          merge(
            ground({ brightness: 0.9 }),
            pal('#080806', '#161405', '#4a4406', '#c9b40b', '#f5e050'),
            stack(
              bg('bcm_bg'),
              barLayer('bcm_bars', { color: '#e8d21a', barCount: 60, gap: 0.45, barHeight: 0.3, baseline: 0.62 }),
              card('bcm_card', { colorDim: '#e9dfb0' })
            ),
            { postfx: [fx('bloom', { threshold: 0.78, intensity: 0.28 })] }
          )),

        T('bc-minimal', 'Music Video', 'Minimal White',
          'Thin white bars on a plain dark ground -- the most restrained layout.',
          merge(
            ground({ brightness: 0.5, vignette: 0.55, audioReactivity: 0.1 }),
            pal('#0a0908', '#141210', '#241f1b', '#3a322c', '#4a403a'),
            stack(
              bg('bcw_bg'),
              barLayer('bcw_bars', { color: '#ffffff', barCount: 96, gap: 0.55, glow: 0.04, barHeight: 0.22, baseline: 0.6 }),
              card('bcw_card', { coverSize: 0.16, size: 0.05, weight: 700, coverRadius: 0.03, y: 0.81 })
            ),
            { postfx: [] }
          )),

        T('bc-quiet', 'Music Video', 'Quiet Frame',
          'An almost empty frame: a small card along the bottom with thin bars beside it.',
          merge(
            ground({ brightness: 0.4, vignette: 0.6, audioReactivity: 0.08 }),
            pal('#050506', '#0b0b0e', '#131318', '#1c1c24', '#2a2a36'),
            stack(
              bg('bcq_bg'),
              card('bcq_card', { coverSize: 0.12, size: 0.04, weight: 700, y: 0.86, coverRadius: 0.08, maxWidth: 0.42 }),
              barLayer('bcq_bars', { color: '#ffffff', barCount: 40, gap: 0.55, glow: 0.04,
                barSpan: 0.24, barCenterX: 1 - M - 0.12, barHeight: 0.1, baseline: 0.92 })
            ),
            { postfx: [] }
          )),

        T('bc-corner', 'Music Video', 'Corner Meter',
          'The card bottom-left, the bars bottom-right, both on the same baseline.',
          merge(
            ground({ brightness: 0.65, vignette: 0.5 }),
            pal('#04070a', '#0a1420', '#12304a', '#1d6fa8', '#38bdf8'),
            stack(
              bg('bcc_bg'),
              card('bcc_card', { coverSize: 0.15, size: 0.048, y: 0.845, maxWidth: 0.34 }),
              barLayer('bcc_bars', { color: '#38bdf8', barCount: 48, gap: 0.4,
                barSpan: 0.3, barCenterX: 1 - M - 0.15, barHeight: 0.2, baseline: 0.92 })
            ),
            { postfx: [fx('bloom', { threshold: 0.8, intensity: 0.22 })] }
          )),

        T('bc-center', 'Music Video', 'Centre Strip',
          'Cover and title in the centre with a narrow bar strip below -- symmetrical and calm.',
          merge(
            ground({ brightness: 0.75, vignette: 0.45 }),
            pal('#06060a', '#0d0d18', '#1c1b3a', '#3f3a8c', '#8b7bff'),
            stack(
              bg('bcs_bg'),
              card('bcs_card', { coverSide: 'top', align: 'center', anchor: 'text', x: 0.5, y: 0.5,
                coverSize: 0.26, coverGap: 0.1, size: 0.052, maxWidth: 0.7 }),
              barLayer('bcs_bars', { color: '#8b7bff', barCount: 72, gap: 0.4, position: 'center',
                barSpan: 0.5, barHeight: 0.1, baseline: 0.82 })
            ),
            { postfx: [fx('bloom', { threshold: 0.72, intensity: 0.35 })] }
          )),

        // Additional cards (10.10)
        T('bc-wave', 'Music Video', 'Wave Card',
          'A soft wave across the whole screen, with the cover and track details beneath it.',
          merge(
            ground({ brightness: 0.8 }),
            pal('#03070d', '#081a2b', '#0e3d5c', '#1aa3c9', '#7ee8fa'),
            stack(
              bg('bcv_bg'),
              { id: 'bcv_wave', name: 'Wave', kind: 'visualizer', type: 'wave',
                settings: { visualizer: { thickness: 0.2, lineWidth: 3, glow: 0.4, rainbow: false, color: '#7ee8fa', color2: '#1aa3c9', sensitivity: 0.75 } },
                transform: { x: 0, y: -0.12, scale: 1, rotate: 0, flipX: false, flipY: false } },
              card('bcv_card')
            ),
            { postfx: [fx('bloom', { threshold: 0.6, intensity: 0.45 })] }
          )),

        T('bc-ring', 'Music Video', 'Cover Ring',
          'A round cover in the centre ringed by a circular spectrum, track details below.',
          merge(
            ground({ brightness: 0.7, vignette: 0.5 }),
            pal('#06040c', '#120a24', '#2c1857', '#7c4dff', '#c3a6ff'),
            stack(
              bg('bcr_bg'),
              { id: 'bcr_ring', name: 'Ring', kind: 'visualizer', type: 'circular',
                settings: { visualizer: { barCount: 120, glow: 0.35, rainbow: false, color: '#c3a6ff', color2: '#7c4dff', sensitivity: 0.55, thickness: 0.35 } },
                transform: { x: 0, y: -0.08, scale: 1, rotate: 0, flipX: false, flipY: false } },
              { id: 'bcr_cover', name: 'Cover', kind: 'logo',
                settings: { logo: { enabled: true, source: 'auto', scale: 0.3, x: 0.5, y: 0.42, cornerRadius: 0.5, pulse: 0.03, glow: 0, opacity: 1 } } },
              card('bcr_card', { coverOverlay: false, align: 'center', anchor: 'text', x: 0.5, y: 0.88, size: 0.05, maxWidth: 0.8 })
            ),
            { postfx: [fx('bloom', { threshold: 0.65, intensity: 0.4 })] }
          )),

        T('bc-stage', 'Music Video', 'Stage Card',
          'A large cover and title centred on the left half, bars on the right half.',
          merge(
            ground({ brightness: 0.75 }),
            pal('#050807', '#0b1a14', '#14402e', '#22a06b', '#7cf0b4'),
            stack(
              bg('bct_bg'),
              card('bct_card', { coverSide: 'top', anchor: 'text', x: M + 0.02, y: 0.56, coverSize: 0.34, coverGap: 0.08, size: 0.06, maxWidth: 0.36 }),
              barLayer('bct_bars', { color: '#7cf0b4', barCount: 48, gap: 0.42, barSpan: 0.42, barCenterX: 1 - M - 0.21, barHeight: 0.42, baseline: 0.72 })
            ),
            { postfx: [fx('bloom', { threshold: 0.7, intensity: 0.32 })] }
          )),
      ];
    })(),

    /* ==================== MUSIC BACKGROUND ====================

       A simple, full-screen visualizer in the background while music is playing; ahead
       the song playing alone. Visualizer layer dim (opacity), card
       remains readable. Difference from club templates: calm pace, few effects. */
    ...(() => {
      const card = (id, over) => ({
        id, name: 'Now Playing', kind: 'nowplaying', type: 'nowplaying',
        settings: {
          visualizer: { glow: 0 },
          nowplaying: merge({
            enabled: true, source: 'system', mode: 'always', animation: 'fade', speed: 'normal', style: 'modern',
            coverOverlay: true, coverSource: 'auto', coverSide: 'left', anchor: 'group', placeholder: true,
            coverFit: 'cover', coverSize: 0.17, coverGap: 0.14, coverRadius: 0.06, coverAudioScale: 0,
            show: { title: true, artist: true, album: false, appName: false, elapsed: false, remaining: false, total: false, bar: false },
            oneLine: false, uppercase: false,
            x: 0.07, y: 0.83, align: 'left', vAlign: 'middle', size: 0.054, weight: 800, lineGap: 0.3, maxWidth: 0.6,
            scrollLongTitles: true,
            colorMode: 'custom', useCustomColor: true, color: '#ffffff', colorDim: '#d6d6e0', colorBar: '#ffffff',
            outline: 0, shadow: 0.45, audioScale: 0, opacity: 1,
          }, over || {}),
        },
      });
      const centred = (id, over) => card(id, merge({ coverSide: 'top', align: 'center', anchor: 'text', x: 0.5, y: 0.6,
        coverSize: 0.3, coverGap: 0.09, size: 0.056, maxWidth: 0.8 }, over || {}));
      const vis = (id, name, type, opacity, settings) => ({ id, name, kind: 'visualizer', type, opacity, settings: { visualizer: settings || {} } });
      const stack = (...layers) => ({ layerStack: { enabled: true }, layers });

      return [
        T('np-aurora', 'Music Backdrop', 'Aurora Backdrop',
          'Slow northern lights and a thin wave behind, the cover and track details in the centre.',
          merge(
            B('aurora', { gradient: { speed: 0.22, brightness: 0.8, grain: 0 } }),
            pal('#04121f', '#0f8a7a', '#3ad6c0', '#a3e4ff', '#e8fbff'),
            stack(
              { id: 'npa_bg', name: 'Ground', kind: 'background', type: 'aurora' },
              Object.assign(vis('npa_wave', 'Wave', 'wave', 0.7, { thickness: 0.24, lineWidth: 2, glow: 0.35, rainbow: false, color: '#a3e4ff', color2: '#3ad6c0', sensitivity: 0.7 }),
                { transform: { x: 0, y: 0.32, scale: 1, rotate: 0, flipX: false, flipY: false } }),
              centred('npa_card', { y: 0.5 })
            ),
            { postfx: [fx('bloom', { threshold: 0.6, intensity: 0.45 }), fx('vignette', { amount: 0.35 })] },
            { transition: { type: 'crossfade', duration: 2 } }
          )),

        T('np-flow', 'Music Backdrop', 'Flow Backdrop',
          'Fine trails flowing with the sound behind, the cover and track details bottom-left.',
          merge(
            B('solid', { solidColor: '#05060b' }),
            pal('#0a1220', '#2e6f8e', '#63c7b2', '#f2e9c9', '#ffffff'),
            stack(
              { id: 'npf_bg', name: 'Ground', kind: 'background', type: 'solid' },
              vis('npf_flow', 'Flow', 'flowfield', 1, { thickness: 0.6, lineWidth: 3, sensitivity: 0.9, glow: 0.4 }),
              card('npf_card')
            ),
            { postfx: [fx('bloom', { intensity: 0.5 }), fx('vignette', { amount: 0.45 })] },
            { transition: { type: 'crossfade', duration: 2 } }
          )),

        T('np-nebula', 'Music Backdrop', 'Nebula Backdrop',
          'A slow nebula and helix behind, a large cover in the centre.',
          merge(
            B('nebula', { gradient: { speed: 0.2, brightness: 1, grain: 0 } }),
            pal('#0b0620', '#3b1d7a', '#7c3aed', '#22d3ee', '#f0abfc'),
            stack(
              { id: 'npn_bg', name: 'Ground', kind: 'background', type: 'nebula' },
              Object.assign(vis('npn_dna', 'Spiral', 'dna', 0.55, { thickness: 0.5, glow: 0.4, sensitivity: 0.7 }),
                { transform: { x: 0, y: 0.34, scale: 1, rotate: 90, flipX: false, flipY: false } }),
              centred('npn_card', { coverSize: 0.34, y: 0.48 })
            ),
            { postfx: [fx('bloom', { intensity: 0.6 }), fx('vignette', { amount: 0.4 })] },
            { transition: { type: 'crossfade', duration: 2 } }
          )),

        T('np-milkdrop', 'Music Backdrop', 'MilkDrop Backdrop',
          'A dimmed MilkDrop flow behind, the cover and track details bottom-left.',
          merge(
            V('milkdrop'), B('solid', { solidColor: '#000000' }),
            pal('#0a0020', '#7c4dff', '#00e5ff', '#ff4081'),
            stack(
              { id: 'npm_bg', name: 'Ground', kind: 'background', type: 'solid' },
              vis('npm_md', 'MilkDrop', 'milkdrop', 0.55),
              card('npm_card')
            ),
            { postfx: [fx('vignette', { amount: 0.5 })] }
          )),

        T('np-galaxy', 'Music Backdrop', 'Galaxy Backdrop',
          'A turning star disc behind, the cover and track details bottom-left.',
          merge(
            B('starfield'),
            pal('#02020a', '#4338ca', '#0ea5e9', '#fde68a', '#ffffff'),
            stack(
              { id: 'npg_bg', name: 'Ground', kind: 'background', type: 'starfield' },
              Object.assign(vis('npg_galaxy', 'Galaxy', 'galaxy', 0.9, { glow: 0.6, thickness: 0.6, sensitivity: 0.8 }),
                { transform: { x: 0.18, y: -0.08, scale: 1.6, rotate: 0, flipX: false, flipY: false } }),
              card('npg_card')
            ),
            { postfx: [fx('bloom', { intensity: 0.7 })] }
          )),

        T('np-glow', 'Music Backdrop', 'Soft Glow',
          'A soft color field breathing with the sound behind, the cover in the centre.',
          merge(
            B('gradient', { gradient: { style: 'soft', speed: 0.18, warp: 0.2, audioReactivity: 0.5, brightness: 0.85, audioBrightness: 0.8, grain: 0, vignette: 0.45 } }),
            pal('#0b0b1e', '#3a1c71', '#d76d77', '#ffaf7b', '#1b1b3a'),
            stack(
              { id: 'npw_bg', name: 'Ground', kind: 'background', type: 'gradient' },
              centred('npw_card')
            ),
            { postfx: [] },
            { transition: { type: 'crossfade', duration: 2 } }
          )),
      ];
    })(),

    // ====================== LYRICS / MUSIC ======================
    T('mus-chroma', 'Music', 'Chroma Wheel', 'Pitch classes and the detected chord.',
      merge(B('solid', { solidColor: '#08080f' }), V('chromawheel', { glow: 0.5 }),
        pal('#f87171', '#fbbf24', '#4ade80', '#22d3ee', '#a78bfa', '#f472b6'))),

    T('mus-dna', 'Music', 'Helix', 'A double helix that opens with the spectrum.',
      merge(B('nebula'), V('dna', { thickness: 0.55, glow: 0.6 }),
        pal('#0b0620', '#7c3aed', '#22d3ee', '#f0abfc'),
        { postfx: [fx('bloom', { intensity: 0.9 })] })),

    T('mus-ribbons', 'Music', 'Silk Ribbons', 'Flowing ribbons.',
      merge(B('ribbons'), V('ribbon', { thickness: 0.4, glow: 0.5 }),
        pal('#100a20', '#5b21b6', '#db2777', '#fbbf24'))),

    T('mus-strings', 'Music', 'Strings', 'Vibrating strings.',
      merge(B('solid', { solidColor: '#06060c' }), V('ropes', { lineWidth: 3, glow: 0.55, barCount: 160 }),
        pal('#f59e0b', '#ef4444', '#8b5cf6', '#06b6d4'))),

    T('mus-piano', 'Music', 'Spectrogram', 'A scrolling time-frequency surface.',
      merge(B('solid', { solidColor: '#04040a' }), V('spectrogram', { barCount: 220 }),
        pal('#020617', '#1d4ed8', '#06b6d4', '#fde047', '#ffffff'))),

    T('mus-galaxy', 'Music', 'Galaxy', 'A rotating disc of stars.',
      merge(B('starfield'), V('galaxy', { glow: 0.6, thickness: 0.5 }),
        pal('#02020a', '#4338ca', '#0ea5e9', '#fde68a'),
        { postfx: [fx('bloom', { intensity: 1.1 })] })),

    // Screen saver
    T('scr-plasma', 'Screensaver', 'Plasma', 'Classic plasma, flowing forever.',
      merge(B('plasma'), V('none'),
        pal('#1a0033', '#7c3aed', '#06b6d4', '#f0abfc'))),

    T('scr-stained', 'Screensaver', 'Stained Glass', 'Stained glass cells.',
      merge(B('stained'), V('none'),
        pal('#0a0512', '#b91c1c', '#f59e0b', '#0891b2', '#7c3aed'))),

    T('scr-circuit', 'Screensaver', 'Circuit', 'Signals travelling across a circuit board.',
      merge(B('circuit'), V('none'),
        pal('#020806', '#0f766e', '#22d3ee', '#a3e635'))),

    T('scr-wireframe', 'Screensaver', 'Wire Tunnel', 'A wireframe tunnel.',
      merge(B('wireframe'), V('none'),
        pal('#04040d', '#3b0764', '#7c3aed', '#e879f9'))),

    T('scr-sand', 'Screensaver', 'Dunes', 'Sand flowing sideways.',
      merge(B('sand'), V('none'),
        pal('#160e06', '#78350f', '#d97706', '#fcd34d'))),

    T('scr-prism', 'Screensaver', 'Prism', 'Radial prism slices.',
      merge(B('prism'), V('none'),
        pal('#05030a', '#4c1d95', '#0ea5e9', '#fbbf24'),
        { postfx: [fx('bloom', { intensity: 0.8 })] })),

    // ============================ 3B ============================
    T('geo-klein', '3D Geometry', 'Klein Bottle', 'A surface that passes through itself.',
      merge(B('nebula'), V('geometry'),
        { geometry: { family: 'surface', formula: 'klein', render: 'wireframe', deform: 0.35, colorMode: 'normal', spin: 0.25 } },
        pal('#0a0618', '#6d28d9', '#06b6d4', '#f472b6'),
        { postfx: [fx('bloom', { intensity: 0.9 })] })),

    T('geo-lorenz', '3D Geometry', 'Lorenz', 'The butterfly attractor.',
      merge(B('solid', { solidColor: '#03030a' }), V('geometry'),
        { geometry: { family: 'attractor', formula: 'lorenz', render: 'points', attractorPoints: 90000, colorMode: 'depth', spin: 0.18, tilt: 0.45, zoom: 1.15, pointSize: 1.6, alpha: 0.85 } },
        pal('#00e5ff', '#7c5cff', '#ff2d95'),
        { postfx: [fx('bloom', { intensity: 1.2 })] })),

    T('geo-supershape', '3D Geometry', 'Supershape', 'The Gielis supershape.',
      merge(B('aurora'), V('geometry'),
        { geometry: { family: 'surface', formula: 'gielis3d', render: 'surface', deform: 0.5, colorMode: 'palette', spin: 0.3 } },
        pal('#07131a', '#0e7490', '#22d3ee', '#fde68a'))),

    T('geo-knot', '3D Geometry', 'Trefoil Tube', 'A tube swept along a trefoil knot.',
      merge(B('solid', { solidColor: '#05040c' }), V('geometry'),
        { geometry: { family: 'surface', formula: 'trefoilTube', render: 'surface', deform: 0.3, colorMode: 'normal', spin: 0.4 } },
        pal('#1e1b4b', '#7c3aed', '#f472b6', '#fef08a'),
        { postfx: [fx('bloom', { intensity: 0.8 })] })),

    T('geo-chladni', '3D Geometry', 'Chladni', 'Vibration node patterns.',
      merge(B('solid', { solidColor: '#060606' }), V('geometry'),
        { geometry: { family: 'surface', formula: 'chladni', render: 'points', resolution: 160, deform: 0.8, colorMode: 'spectrum' } },
        pal('#0b0b0b', '#e5e5e5', '#fbbf24'))),

    T('geo-rose', '3D Geometry', 'Rose Curve', 'The rose curve.',
      merge(B('ink'), V('geometry'),
        { geometry: { family: 'curve2d', formula: 'rose', render: 'wireframe', deform: 0.4, colorMode: 'palette', spin: 0.15 } },
        pal('#150520', '#be185d', '#f472b6', '#fbcfe8'))),

    T('geo-chua', '3D Geometry', 'Chua Circuit', 'Double-scroll electronic chaos.',
      merge(B('solid', { solidColor: '#02040a' }), V('geometry'),
        { geometry: { family: 'attractor', formula: 'chua', render: 'points', attractorPoints: 80000, colorMode: 'depth', spin: 0.25 } },
        pal('#022c43', '#0891b2', '#34d399', '#fef3c7'),
        { postfx: [fx('bloom', { intensity: 1 })] })),

    T('geo-mobius', '3D Geometry', 'Mobius', 'A one-sided strip.',
      merge(B('nebula'), V('geometry'),
        { geometry: { family: 'surface', formula: 'mobius', render: 'surface', deform: 0.4, colorMode: 'normal', spin: 0.3 } },
        pal('#0f0a1e', '#4c1d95', '#c026d3', '#fde047'))),

    // =========================== TYPES ===========================
    T('gen-techno', 'Type', 'Techno', 'Hard, single color, high contrast.',
      merge(B('grid'), V('centerBars', { barCount: 128, glow: 0.7, gap: 0.15, rainbow: false, color: '#ffffff', color2: '#ff0033' }),
        pal('#000000', '#ff0033', '#ffffff'),
        { postfx: [fx('bloom', { threshold: 0.5, intensity: 1.3 }), fx('crt', { amount: 0.3 })] },
        { modulation: { routes: [mod('anKick', 'visualizer.glow', 0.3, 1.1, { curve: 'exp' })] } })),

    T('gen-house', 'Type', 'House', 'Warm, round, fluid.',
      merge(B('liquid'), V('orb', { glow: 0.6, thickness: 0.5 }),
        pal('#2a1206', '#c2410c', '#fb923c', '#fde68a'),
        { postfx: [fx('bloom', { intensity: 1 })] })),

    T('gen-dnb', 'Type', 'Drum & Bass', 'Fast, fragmented, glitched.',
      merge(B('hexgrid'), V('truchet', { barCount: 180, glow: 0.6 }),
        pal('#050010', '#00ff88', '#00b3ff', '#ff0066'),
        { postfx: [fx('glitch', { amount: 0.35 }), fx('bloom', { intensity: 1.1 })] },
        { modulation: { routes: [mod('anSnare', 'postfx.0.params.amount', 0.05, 0.8, { curve: 'exp' })] } })),

    T('gen-hiphop', 'Type', 'Hip-Hop', 'Thick bars in gold tones.',
      merge(B('city'), V('bars', { barCount: 48, gap: 0.5, glow: 0.5, rainbow: false, color: '#f59e0b', color2: '#b45309' }),
        pal('#0c0a09', '#78350f', '#f59e0b', '#fde68a'),
        { postfx: [fx('vhs', { noise: 0.15, bleed: 0.005 })] })),

    T('gen-lofi', 'Type', 'Lo-Fi', 'Soft, grainy, nostalgic.',
      merge(B('bokeh', { gradient: { speed: 0.3 } }), V('wave', { thickness: 0.25, lineWidth: 2, glow: 0.3 }),
        pal('#1c1917', '#78716c', '#d6d3d1', '#fca5a5'),
        { postfx: [fx('grain', { amount: 0.18 }), fx('vhs', { noise: 0.1 }), fx('vignette', { amount: 0.45 })] })),

    T('gen-synthwave', 'Type', 'Synthwave', 'A neon grid under a purple sky.',
      merge(B('grid'), V('skyline', { barCount: 64, glow: 0.8, rainbow: false, color: '#ff2d95', color2: '#00e5ff' }),
        pal('#1a0033', '#ff2d95', '#7c3aed', '#00e5ff', '#fbbf24'),
        { postfx: [fx('bloom', { intensity: 1.4 }), fx('crt', { amount: 0.25 }), fx('chroma', { amount: 0.004 })] })),

    T('gen-rock', 'Type', 'Rock', 'Hard edges and lightning.',
      merge(B('solid', { solidColor: '#0a0a0a' }), V('lightning', { glow: 0.7, lineWidth: 3, rainbow: false, color: '#f8fafc', color2: '#fbbf24' }),
        pal('#0a0a0a', '#525252', '#f8fafc', '#fbbf24'),
        { postfx: [fx('bloom', { intensity: 1.2 }), fx('grain', { amount: 0.12 })] })),

    T('gen-metal', 'Type', 'Metal', 'Charcoal and embers.',
      merge(B('embers'), V('starburst', { barCount: 96, glow: 0.7, rainbow: false, color: '#dc2626', color2: '#f97316' }),
        pal('#0a0a0a', '#7f1d1d', '#dc2626', '#f97316'),
        { postfx: [fx('bloom', { intensity: 1.3 }), fx('edge', { amount: 0.3 })] })),

    T('gen-jazz', 'Type', 'Jazz', 'Warm, fluid, colored by the chord.',
      merge(B('ink'), V('lissajous', { lineWidth: 2, glow: 0.5, thickness: 0.4 }),
        pal('#1a120b', '#7c2d12', '#d97706', '#fef3c7'),
        { modulation: { routes: [mod('anChordRoot', 'background.gradient.hueShift', 0, 1, { smooth: 0.8 })] } })),

    T('gen-classical', 'Type', 'Classical', 'Restrained, in gold.',
      merge(B('waves', { gradient: { speed: 0.25 } }), V('radialWave', { thickness: 0.3, glow: 0.4 }),
        pal('#0f0d0a', '#44403c', '#a8a29e', '#e7e5e4', '#d4af37'))),

    T('gen-ambient', 'Type', 'Ambient', 'Almost motionless.',
      merge(B('nebula', { gradient: { speed: 0.12, brightness: 0.75 } }), V('none'),
        pal('#04060b', '#1e3a5f', '#4a7fa5', '#c9e4f0'),
        { postfx: [fx('grain', { amount: 0.06 })] },
        { transition: { type: 'crossfade', duration: 4 } })),

    T('gen-pop', 'Type', 'Pop', 'Bright, colorful, busy.',
      merge(B('mosaic'), V('pinwheel', { barCount: 72, glow: 0.65 }),
        pal('#ff4ecd', '#ffd23f', '#3ddc97', '#4d9de0'),
        { postfx: [fx('bloom', { intensity: 1 })] })),

    T('gen-trance', 'Type', 'Trance', 'Long builds, wide space.',
      merge(B('spiral'), V('vortex', { glow: 0.7, barCount: 120 }),
        pal('#020617', '#1e40af', '#06b6d4', '#a5f3fc'),
        { postfx: [fx('bloom', { intensity: 1.2 }), fx('zoomblur', { strength: 0.12 })] },
        { modulation: { routes: [mod('anLoudness', 'postfx.1.params.strength', 0, 0.3, { smooth: 0.4 })] } })),

    T('gen-dubstep', 'Type', 'Dubstep', 'Heavy drops, block displacement.',
      merge(B('hexgrid'), V('blocks', { barCount: 64, gap: 0.25, glow: 0.6 }),
        pal('#0a0a0a', '#84cc16', '#22d3ee', '#f43f5e'),
        { postfx: [fx('datamosh', { amount: 0.1 }), fx('bloom', { intensity: 1.1 })] },
        { modulation: { routes: [mod('bass', 'postfx.0.params.amount', 0.02, 0.3, { curve: 'exp3' })] } })),

    T('gen-chiptune', 'Type', 'Chiptune', 'Pixels and a limited palette.',
      merge(B('grid'), V('dots', { barCount: 48, glow: 0.3 }),
        pal('#0f380f', '#306230', '#8bac0f', '#9bbc0f'),
        { postfx: [fx('pixelate', { size: 6 }), fx('dither', { levels: 4 })] })),

    T('gen-experimental', 'Type', 'Experimental', 'The feel of reaction-diffusion.',
      merge(B('solid', { solidColor: '#000000' }), V('voronoi', { thickness: 0.7 }),
        pal('#000000', '#ffffff', '#ff0000'),
        { postfx: [fx('threshold', { level: 0.42 }), fx('edge', { amount: 0.5 })] })),

    // ========================= PRESENTATION / EVENT =========================
    T('evt-minimal', 'Event', 'Minimal Line', 'A single line, white on black.',
      merge(B('solid', { solidColor: '#000000' }), V('wave', { thickness: 0.18, lineWidth: 2, glow: 0.2, rainbow: false, color: '#ffffff', color2: '#ffffff' }),
        pal('#000000', '#ffffff'))),

    T('evt-corporate', 'Event', 'Corporate', 'Calm blue, orderly.',
      merge(B('network'), V('bars', { barCount: 80, gap: 0.4, glow: 0.3, rainbow: false, color: '#3b82f6', color2: '#93c5fd' }),
        pal('#0f172a', '#1e40af', '#3b82f6', '#dbeafe'))),

    T('evt-gala', 'Event', 'Gala', 'Gold and black.',
      merge(B('bokeh'), V('arcs', { barCount: 96, glow: 0.6, rainbow: false, color: '#d4af37', color2: '#fff8dc' }),
        pal('#0a0a0a', '#8b6f1f', '#d4af37', '#fff8dc'),
        { postfx: [fx('bloom', { intensity: 1 }), fx('starfilter', { len: 0.04 })] })),

    T('evt-festival', 'Event', 'Festival', 'High saturation, broad movement.',
      merge(B('spiral'), V('kaleido', { barCount: 120, glow: 0.7 }),
        pal('#ff006e', '#fb5607', '#ffbe0b', '#8338ec', '#3a86ff'),
        { postfx: [fx('bloom', { intensity: 1.3 }), fx('chroma', { amount: 0.005 })] })),

    T('evt-projection', 'Event', 'Projection Test', 'A grid and contrast for alignment.',
      merge(B('grid'), V('none'),
        pal('#000000', '#ffffff', '#00ff00', '#ff0000'),
        { mapping: { enabled: true, outputs: { default: null } } })),
  ];

  // Applies a template to the configuration; It does not touch the user's installation.
  const SCENE_KEYS = [
    'background', 'visualizer', 'geometry', 'postfx', 'layers', 'layerStack', 'logo',
    'modulation', 'transition', 'custom', 'milkdrop', 'images', 'feedback',
  ];

  /* Apply the template.

     Only the STAGE fields change. Audio device, display selection, broadcast
     Installation areas such as server, lighting, control mappings are protected —
     Trying out a template shouldn't break the user's setup.

     Stages first revert to DEFAULT. If we don't do this, from the previous template
     a remaining effects chain or modulation routing to the new scene.
     gets leaked and the user thinks "the template is corrupt".

     env: { defaultConfig, deepMerge, clone } — equivalents of window.SV. */
  function getLayersApi(env) {
    if (env && env.layers) return env.layers;
    if (typeof window !== 'undefined' && window.SVLayers) return window.SVLayers;
    if (typeof require !== 'undefined') {
      try { return require('../visualizer/layers.js'); } catch { }
    }
    return null;
  }

  /* Factory reset for Ready Templates card.

     Mirrors apply()'s SCENE_KEYS wipe + user-setup preserves, without
     merging a template patch. Keeps audio/display/stream/lighting intact
     and restores logo identity + transparent-window flags the same way
     apply() does, so the card badge can clear permanently. */
  function resetScene(cfg, env) {
    if (!cfg || !env) return cfg;
    const { defaultConfig, clone } = env;
    const def = defaultConfig();
    const keepTransparent = !!(cfg.background && cfg.background.transparent);
    const keepKey = cfg.background && cfg.background.transparentKey;
    const keepCover = cfg.background && cfg.background.coverTaskbar;
    const logoSrc = (cfg.logo && cfg.logo.src) || null;
    const logoLibraryId = (cfg.logo && cfg.logo.libraryId) || null;
    const logoKind = (cfg.logo && cfg.logo.kind) || null;
    const logoSource = (cfg.logo && cfg.logo.source) || null;
    const logoEnabled = cfg.logo && typeof cfg.logo.enabled === 'boolean' ? cfg.logo.enabled : null;
    for (const k of SCENE_KEYS) {
      if (def[k] !== undefined) cfg[k] = clone(def[k]);
    }
    if (cfg.logo) {
      if (logoSrc) cfg.logo.src = logoSrc;
      if (logoLibraryId) cfg.logo.libraryId = logoLibraryId;
      if (logoKind) cfg.logo.kind = logoKind;
      if (logoSource) cfg.logo.source = logoSource;
      if (logoEnabled !== null) cfg.logo.enabled = logoEnabled;
    }
    if (cfg.background) {
      cfg.background.transparent = keepTransparent;
      if (keepKey != null) cfg.background.transparentKey = keepKey;
      if (keepCover != null) cfg.background.coverTaskbar = !!keepCover;
    }
    return cfg;
  }

  function apply(cfg, tpl, env) {
    if (!cfg || !tpl || !env) return cfg;
    const { defaultConfig, deepMerge, clone } = env;
    const out = clone(cfg);
    const def = defaultConfig();
    /* The logo IMAGE and its active state are the user's own workspace content.
       Its layout and size may vary with the template, but the file itself and
       unless the user's on/off preferences are explicitly stated in the template.
       is preserved — otherwise trying another template will remove the user's logo or
       would turn off the layer stack layout. */
    const keepTransparent = !!(cfg.background && cfg.background.transparent);
    const keepKey = cfg.background && cfg.background.transparentKey;
    const keepCover = cfg.background && cfg.background.coverTaskbar;
    const logoSrc = (cfg.logo && cfg.logo.src) || null;
    const logoLibraryId = (cfg.logo && cfg.logo.libraryId) || null;
    const logoKind = (cfg.logo && cfg.logo.kind) || null;
    const logoSource = (cfg.logo && cfg.logo.source) || null;
    const logoEnabled = cfg.logo && typeof cfg.logo.enabled === 'boolean' ? cfg.logo.enabled : null;
    const layerStackEnabled = cfg.layerStack && typeof cfg.layerStack.enabled === 'boolean' ? cfg.layerStack.enabled : null;
    const userLogo = (cfg.logo && typeof cfg.logo === 'object') ? clone(cfg.logo) : null;
    for (const k of SCENE_KEYS) {
      if (def[k] !== undefined) out[k] = clone(def[k]);
    }
    if (logoSrc) out.logo.src = logoSrc;
    if (logoLibraryId) out.logo.libraryId = logoLibraryId;
    if (logoKind) out.logo.kind = logoKind;
    if (logoSource) out.logo.source = logoSource;
    const merged = deepMerge(out, tpl.patch);
    if (!tpl.patch.logo && userLogo) {
      merged.logo = Object.assign({}, userLogo);
    } else {
      if (logoEnabled !== null && (!tpl.patch.logo || tpl.patch.logo.enabled === undefined)) {
        merged.logo = merged.logo || {};
        merged.logo.enabled = logoEnabled;
      }
      if (logoSrc) {
        merged.logo = merged.logo || {};
        merged.logo.src = logoSrc;
      }
      if (logoLibraryId) {
        merged.logo = merged.logo || {};
        merged.logo.libraryId = logoLibraryId;
      }
      if (logoKind) {
        merged.logo = merged.logo || {};
        merged.logo.kind = logoKind;
      }
      if (logoSource) {
        merged.logo = merged.logo || {};
        merged.logo.source = logoSource;
      }
    }
    if (layerStackEnabled !== null && (!tpl.patch.layerStack || tpl.patch.layerStack.enabled === undefined)) {
      merged.layerStack = merged.layerStack || {};
      merged.layerStack.enabled = layerStackEnabled;
    }
    /* Lists pass directly. deepMerge does not merge arrays and this
       deliberate: the effects chain of a template should not be added ABOVE the previous one,
       It should REPLACE him. */
    if (tpl.patch.postfx) merged.postfx = clone(tpl.patch.postfx);
    const layersApi = getLayersApi(env);
    if (tpl.patch.layers) {
      merged.layers = clone(tpl.patch.layers);
      merged.layers.forEach((ly) => {
        if (ly && ly.kind === 'logo') {
          ly.settings = ly.settings || {};
          ly.settings.logo = ly.settings.logo || {};
          if (logoSrc) ly.settings.logo.src = logoSrc;
          if (logoLibraryId) ly.settings.logo.libraryId = logoLibraryId;
          if (logoKind) ly.settings.logo.kind = logoKind;
          if (logoSource) ly.settings.logo.source = logoSource;
        }
      });
    } else if (layerStackEnabled) {
      // If there is no layer list open in the template and the layer stack is open,
      // old layers (texts, old logos, etc.) left over from the previous template
      // previous visualizers) to avoid overlapping
      // layers are resynthesized from the clean scene of the new template.
      if (layersApi && typeof layersApi.synthesize === 'function') {
        merged.layers = layersApi.synthesize(merged);
      } else {
        merged.layers = [];
      }
    } else {
      merged.layers = [];
    }
    if (tpl.patch.modulation && tpl.patch.modulation.routes) {
      merged.modulation = merged.modulation || clone(def.modulation);
      merged.modulation.routes = clone(tpl.patch.modulation.routes);
    }
    if (merged.background) {
      merged.background.transparent = keepTransparent;
      if (keepKey != null) merged.background.transparentKey = keepKey;
      if (keepCover != null) merged.background.coverTaskbar = !!keepCover;
    }
    giveFxIds(merged);
    return merged;
  }

  /* The template's effects were written anonymously (fx()); Added from panel
     gets ID. Unidentified effect cannot be targeted with `effectId` in MCP,
     could only be selected sequentially. The format is as in postfx.js. */
  let fxSeq = 0;
  function giveFxIds(cfg) {
    const give = (list) => {
      if (!Array.isArray(list)) return;
      for (const f of list) {
        if (f && typeof f === 'object' && !f.id) {
          fxSeq = (fxSeq + 1) % 0x7fffffff;
          f.id = 'fx_' + Date.now().toString(36) + '_' + fxSeq.toString(36) + Math.floor(Math.random() * 0xffff).toString(36);
        }
      }
    };
    give(cfg.postfx);
    (Array.isArray(cfg.layers) ? cfg.layers : []).forEach((l) => { if (l) give(l.postfx); });
  }

  function groups() {
    const out = [];
    for (const t of TEMPLATES) if (out.indexOf(t.group) < 0) out.push(t.group);
    return out;
  }

  const api = { TEMPLATES, SCENE_KEYS, apply, resetScene, groups };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.SVTemplates = api;
})();
