/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Studio — editor where the user creates his own visualizer/background presets.

   Two engines:
     • Variation — a snapshot of the settings of a ready-made mod. No code; "right now
       It means "name and save the view I see on the screen."
     • Shader — WebGL2 fragment shader. The entry point is the same as Shadertoy
       (mainImage), with sound uniforms and user-defined
       sliders are added.

   Why shader was chosen: The GPU driver already sands the shader. from the internet
   a downloaded preset to the file system, network, or application memory.
   cannot access — unlike a plugin system that runs arbitrary JavaScript. */
(function () {
  const P = () => window.SVPanel;
  const IS = () => window.SVPresets;
  const trStudio = (s) => (window.SVI18n && window.SVI18n.t ? window.SVI18n.t(s) : s);

  let selectedId = null;
  let draft = null; // working copy of the edited preset
  let dirty = false;
  let sidebarScroll = 0;
  let host = null; // preview shader engine
  let previewCanvas = null;
  let previewRaf = 0;
  let compileState = { ok: true, message: '', line: 0 };
  let compileTimer = null;

  const STARTER_SHADER = `// Your own visualizer.
// Available inputs:
//   sv_resolution, sv_time, sv_level, sv_bass, sv_mid, sv_treble, sv_beat
// sv_spec(x) -> spectrum value at position 0..1
//   sv_waveAt(x) -> waveform (-1..1)
//   sv_col(x)    -> color from the five-color scene theme
// sv_prev -> previous frame (feedback), sv_media -> camera/video
// You can also add your own sliders below (Parameters section).

void mainImage(out vec4 fragColor, in vec2 fragCoord) {
  vec2 uv = (fragCoord - 0.5 * sv_resolution) / min(sv_resolution.x, sv_resolution.y);
  float r = length(uv);
  float a = atan(uv.y, uv.x);

  float spec = sv_spec(clamp(r * 1.6, 0.0, 1.0));
  float ring = smoothstep(0.02, 0.0, abs(r - 0.25 - spec * 0.25));

  vec3 col = sv_col(fract(a / 6.2831853 + sv_time * 0.05)) * ring;
  col += sv_col(0.5) * exp(-r * 5.0) * sv_bass * 0.8;

  fragColor = vec4(col, clamp(ring + sv_bass * 0.2, 0.0, 1.0));
}`;

  // ==========================================================================
  // GLSL renklendirme
  //
  // No full parser needed: text is first escaped as HTML, then
  // separated into tokens in a single pass. Order of precedence matters — comment and number
  // If not caught first, the keyword rule falls within them.
  // ==========================================================================
  const KEYWORDS = /\b(void|return|if|else|for|while|break|continue|discard|const|uniform|in|out|inout|struct|precision|highp|mediump|lowp|true|false)\b/g;
  const TYPES = /\b(float|int|bool|vec2|vec3|vec4|ivec2|ivec3|ivec4|bvec2|bvec3|bvec4|mat2|mat3|mat4|sampler2D)\b/g;
  const BUILTINS = /\b(sv_time|sv_resolution|sv_level|sv_bass|sv_mid|sv_treble|sv_beat|sv_spec|sv_waveAt|sv_col|sv_prev|sv_media|sv_palette|sv_hueRotate|sv_spectrum|sv_wave|iTime|iResolution|iMouse|iFrame|iTimeDelta|iChannel0|iChannel1|iChannel2|iChannel3|mainImage|gl_FragCoord|texture|mix|clamp|smoothstep|fract|floor|ceil|abs|sin|cos|tan|atan|pow|exp|log|sqrt|min|max|length|normalize|dot|cross|mod|step|sign|reflect)\b/g;

  function highlight(src) {
    let s = src
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
    // Comments and numbers first; To avoid getting into them later.
    // placeholder is used.
    /* When the sequence number was written as a NUMBER, the number rule caught it too:
       The comment "//Shadertoy" appeared as "0" in the editor. number special
       It is written with usage area characters; no rules apply to them. */
    const holds = [];
    const hold = (cls, text) => {
      holds.push('<span class="' + cls + '">' + text + '</span>');
      const n = String(holds.length - 1).replace(/\d/g, (d) => String.fromCharCode(0xe000 + Number(d)));
      return '\u0000' + n + '\u0000';
    };
    s = s.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (m) => hold('c-com', m));
    s = s.replace(/^[ \t]*#[^\n]*/gm, (m) => hold('c-pre', m));
    s = s.replace(/\b\d+\.?\d*(e[-+]?\d+)?\b/gi, (m) => hold('c-num', m));
    s = s.replace(TYPES, '<span class="c-typ">$1</span>');
    s = s.replace(KEYWORDS, '<span class="c-kw">$1</span>');
    s = s.replace(BUILTINS, '<span class="c-fn">$1</span>');
    s = s.replace(/\u0000([\ue000-\ue009]+)\u0000/g, (m, n) => holds[+n.replace(/[\ue000-\ue009]/g, (c) => c.charCodeAt(0) - 0xe000)]);
    return s;
  }

  // ==========================================================================
  // Code editor — line number, coloring, tab, error line
  // ==========================================================================
  function codeEditor(value, onChange) {
    const el = P().el;
    const gutter = el('div', { class: 'code-gutter' });
    const code = el('code');
    const pre = el('pre', { class: 'code-hl' }, [code]);
    const ta = el('textarea', {
      class: 'code-input',
      spellcheck: 'false',
      autocomplete: 'off',
      autocapitalize: 'off',
    });
    ta.value = value || '';

    const sync = () => {
      code.innerHTML = highlight(ta.value) + '\n';
      const lines = ta.value.split('\n').length;
      let g = '';
      for (let i = 1; i <= lines; i++) g += i + '\n';
      gutter.textContent = g;
      markError();
    };
    const scroll = () => {
      pre.scrollTop = ta.scrollTop;
      pre.scrollLeft = ta.scrollLeft;
      gutter.scrollTop = ta.scrollTop;
    };

    const errLine = el('div', { class: 'code-errline' });
    function markError() {
      if (compileState.ok || !compileState.line) {
        errLine.style.display = 'none';
        return;
      }
      const lineH = ta.scrollHeight / Math.max(1, ta.value.split('\n').length);
      errLine.style.display = 'block';
      errLine.style.top = (compileState.line - 1) * lineH - ta.scrollTop + 'px';
      errLine.style.height = lineH + 'px';
    }

    ta.addEventListener('input', () => { sync(); onChange(ta.value); });
    ta.addEventListener('scroll', () => { scroll(); markError(); });
    // Add indent, not tab key focus
    ta.addEventListener('keydown', (e) => {
      if (e.key !== 'Tab') return;
      e.preventDefault();
      const s = ta.selectionStart;
      const en = ta.selectionEnd;
      ta.value = ta.value.slice(0, s) + '  ' + ta.value.slice(en);
      ta.selectionStart = ta.selectionEnd = s + 2;
      sync();
      onChange(ta.value);
    });

    const wrap = el('div', { class: 'code-editor' }, [gutter, el('div', { class: 'code-body' }, [errLine, pre, ta])]);
    sync();
    wrap.refresh = sync;
    wrap.textarea = ta;
    return wrap;
  }

  // ==========================================================================
  // Preview
  // ==========================================================================
  function ensureHost() {
    if (host) return host;
    try { host = new window.SVShaderHost({ transparent: true }); } catch { host = null; }
    return host;
  }

  function startPreview() {
    stopPreview();
    if (!previewCanvas) return;
    const ctx = previewCanvas.getContext('2d');
    const h = ensureHost();
    if (!h) return;
    let last = 0;
    const loop = (now) => {
      previewRaf = requestAnimationFrame(loop);
      if (!previewCanvas.isConnected) { stopPreview(); return; }
      if (now - last < 22) return; // ~45 FPS
      const dt = last ? Math.min(0.05, (now - last) / 1000) : 0.016;
      last = now;
      const rect = previewCanvas.getBoundingClientRect();
      const w = Math.max(2, Math.round(rect.width));
      const hh = Math.max(2, Math.round(rect.height));
      if (previewCanvas.width !== w || previewCanvas.height !== hh) {
        previewCanvas.width = w;
        previewCanvas.height = hh;
      }
      h.resize(w, hh);
      const audio = window.SVPreview && window.SVPreview.audioEngine ? window.SVPreview.audioEngine() : null;
      const cfg = P().cfg();
      ctx.clearRect(0, 0, w, hh);
      if (!compileState.ok || !draft) return;
      const values = valuesFor(draft);
      if (h.render(audio, cfg, now / 1000, dt, draft.controls, values)) {
        ctx.drawImage(h.canvas, 0, 0, w, hh);
      }
    };
    previewRaf = requestAnimationFrame(loop);
  }

  function stopPreview() {
    if (previewRaf) cancelAnimationFrame(previewRaf);
    previewRaf = 0;
  }

  function valuesFor(preset) {
    const out = {};
    for (const c of preset.controls || []) out[c.name] = c.value == null ? c.default : c.value;
    return out;
  }

  function compileNow() {
    if (!draft || draft.engine !== 'shader') { compileState = { ok: true, message: '', line: 0 }; return; }
    const h = ensureHost();
    if (!h) { compileState = { ok: false, message: 'WebGL2 unavailable.', line: 0, noGl: true }; return; }
    h.resize(64, 64);
    const r = h.setSource(draft.shader, draft.controls);
    compileState = r.ok
      ? { ok: true, message: 'Compiled.', line: 0 }
      : { ok: false, message: r.error.message, line: r.error.line || 0 };
  }

  // ==========================================================================
  // Preset operations
  // ==========================================================================
  function newShader(kind) {
    return IS().normalize({
      name: kind === 'background' ? 'New Background' : 'New Visualizer',
      kind,
      engine: 'shader',
      shader: STARTER_SHADER,
      controls: [
        { name: 'uAmount', label: 'Amount', type: 'slider', min: 0, max: 2, step: 0.01, default: 1 },
      ],
    });
  }

  /* Current view. With the stack open, the first live layer draws the screen and
     classic `visualizer.type` deliberately 'none'; variation used to be her
     was capturing (base 'none', settings not that of the layer). */
  function currentLook(cfg, kind) {
    const L = window.SVLayers;
    const section = kind === 'background' ? 'background' : 'visualizer';
    if (L && L.stackOn && L.firstLayerIndex && L.layerConfig && L.stackOn(cfg)) {
      const i = L.firstLayerIndex(cfg, section);
      if (i >= 0) return L.layerConfig(cfg, cfg.layers[i]);
    }
    return cfg;
  }

  function newVariation(kind) {
    const look = currentLook(P().cfg(), kind);
    return IS().normalize({
      name: kind === 'background' ? 'My Background Variation' : 'My Visualizer',
      kind,
      engine: 'variation',
      base: kind === 'background' ? look.background.type : look.visualizer.type,
      overrides:
        kind === 'background'
          ? { background: JSON.parse(JSON.stringify(look.background)) }
          : { visualizer: JSON.parse(JSON.stringify(look.visualizer)), feedback: JSON.parse(JSON.stringify(look.feedback || {})) },
    });
  }

  /* Saved/deleted immediately to the common list (#574). Change publication also
     comes, but may come after the IPC response; They both give the same result,
     So applying it twice is harmless. */
  function adopt(delta) {
    const S = IS();
    if (S && typeof S.applyDelta === 'function') S.applyDelta(delta);
  }

  function selectPreset(id) {
    const p = IS().get(id);
    const sb = document.querySelector('.studio-sidebar');
    if (sb) sidebarScroll = sb.scrollTop;
    selectedId = id;
    draft = p ? JSON.parse(JSON.stringify(p)) : null;
    // Move saved parameter values to draft (appear live in the editor)
    if (draft) {
      const saved = (P().cfg().custom.params || {})[draft.id] || {};
      for (const c of draft.controls || []) if (c.name in saved) c.value = saved[c.name];
    }
    dirty = false;
    compileNow();
    P().rerender();
  }

  /* true if saved. Shaders that don't compile can also be saved (half job)
     stored) but the user is warned. */
  async function saveDraft() {
    if (!draft) return false;
    if (draft.builtin) {
      // Builtins cannot be changed: editing continues through the copy
      const baseName = trStudio(draft.name);
      draft = IS().normalize(Object.assign({}, draft, { id: null, builtin: false, name: baseName + ' (copy)' }));
    }
    const toSave = JSON.parse(JSON.stringify(draft));
    // Parameter values are kept in the configuration, not in the preset
    const values = {};
    for (const c of toSave.controls || []) {
      if (c.value != null) values[c.name] = c.value;
      delete c.value;
    }
    const r = await window.api.savePreset(toSave);
    if (!r.ok) {
      P().toast(r.error === 'TOO_LARGE' ? 'Preset is too large (over 512 KB).' : 'Kaydedilemedi: ' + r.error, 'err');
      return false;
    }
    adopt({ upsert: [r.preset] });
    const cfg = P().cfg();
    cfg.custom.params = cfg.custom.params || {};
    if (Object.keys(values).length) cfg.custom.params[r.preset.id] = values;
    P().push(true);
    selectedId = r.preset.id;
    dirty = false;
    P().rerender();
    if (shaderBroken()) P().toast('“' + r.preset.name + '” saved, but the shader does not compile.', 'warn');
    else P().toast('“' + r.preset.name + '” saved.', 'ok');
    return true;
  }

  // Isn't the sketch shader compiling now (unknown unless it's WebGL, not a hindrance)
  function shaderBroken() {
    if (!draft || draft.engine !== 'shader') return false;
    return !!(compileState && compileState.ok === false && !compileState.noGl);
  }

  /* What to do if the draft is not saved? If there is no change, it will not ask.
     In the past, clicking on another preset would discard the edit without warning. */
  async function confirmDiscard() {
    if (!dirty || !draft) return true;
    return P().confirm('“' + (draft.name || '') + '” will lose unsaved changes.', { danger: true, okText: 'Discard Changes' });
  }

  async function guardedSelect(id) {
    if (id === selectedId && !dirty) return;
    if (!(await confirmDiscard())) return;
    selectPreset(id);
  }

  async function startDraft(make) {
    if (!(await confirmDiscard())) return;
    draft = make();
    selectedId = null;
    dirty = true;
    compileNow();
    P().rerender();
  }

  /* The screen draws the SAVED version of the preset with its ID; unsaved code
     can't go on stage. In the past, the button applied the last recording, the old version was displayed on the screen.
     was staying; Nothing was happening in the new (never saved) draft either.
     A shader that was not compiled was called "applied" and the output remained empty. */
  async function applyToScene() {
    if (!draft) return;
    if (draft.engine === 'shader') {
      clearTimeout(compileTimer);
      compileNow();
      if (shaderBroken()) {
        P().rerender();
        P().toast('The shader does not compile, so it was not applied. Fix the error first.', 'err');
        return;
      }
    }
    if (dirty || !selectedId) {
      const ok = await P().confirm(
        'Save this preset before using it in a scene. ' + (draft.builtin ? 'The built-in preset stays unchanged; your own copy will be saved.' : 'Changes will be saved.'),
        { okText: 'Save and Apply' }
      );
      if (!ok) return;
      if (!(await saveDraft())) return;
    }
    const cfg = P().cfg();
    const p = IS().get(selectedId) || draft;
    applyPresetToCfg(cfg, p);
    P().push(true);
    P().rerender();
    P().toast('“' + p.name + '” applied to scene.', 'ok');
  }

  // Application of the preset to the scene (separate so that it can be tested without a panel)
  function applyPresetToCfg(cfg, p) {
    const L = window.SVLayers;
    if (p.engine === 'variation') {
      // Variation: apply saved set pieces directly to the scene
      for (const key of Object.keys(p.overrides || {})) {
        cfg[key] = window.SV.deepMerge(cfg[key] || {}, p.overrides[key]);
      }
      /* The classic type can be 'none' when the stack is open; old caught in pile
         A variation may also carry 'none'. A visible type is selected. */
      const real = (x) => (x && x !== 'none' ? x : null);
      if (p.kind !== 'background' && L && L.adoptVisualizer) {
        L.adoptVisualizer(cfg, {
          type: real(p.overrides && p.overrides.visualizer && p.overrides.visualizer.type) || real(p.base)
            || real(cfg.visualizer && cfg.visualizer.type) || 'bars',
          visualizer: p.overrides && p.overrides.visualizer,
        });
      }
      // Background variation to the first background layer in the stack (its copy was overwhelming the overall area)
      if (p.kind === 'background' && L && L.adoptBackground) {
        L.adoptBackground(cfg, {
          type: (p.overrides && p.overrides.background && p.overrides.background.type) || p.base || cfg.background.type,
          background: p.overrides && p.overrides.background,
        });
      }
    } else if (p.kind === 'background') {
      cfg.background.type = 'custom';
      cfg.custom.backgroundId = p.id;
      if (L && L.adoptBackground) L.adoptBackground(cfg, { type: 'custom', presetId: p.id });
    } else {
      cfg.visualizer.type = 'custom';
      cfg.custom.visualizerId = p.id;
      if (L && L.adoptVisualizer) L.adoptVisualizer(cfg, { type: 'custom', presetId: p.id });
    }
  }

  async function exportPreset(asPack) {
    const list = asPack ? IS().user() : [draft];
    if (!list.length || !list[0]) { P().toast('No presets to export.', 'err'); return; }
    /* The package also includes favorites, labels and scores of MilkDrop presets.
       (#576); The recording is in each preset's own 'library' area. */
    const ML = window.SVMilkdropLibrary;
    const lib = P().cfg().milkdropLibrary;
    const libraryOf = ML ? (p) => ML.packEntry(lib, p.id) : null;
    const data = asPack ? IS().makePack(list, { name: 'Набор пресетов Phase Visualizer' }, libraryOf) : IS().normalize(list[0]);
    const name = asPack ? 'phase-presets.svpack' : slug(list[0].name) + '.svpreset';
    const r = await window.api.exportJson(name, data);
    if (r && r.ok) P().toast('Written to file.', 'ok');
  }

  function slug(s) {
    return String(s || 'preset').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'preset';
  }

  // Import: both our own format and Shadertoy / ISF / MilkDrop
  async function importAny() {
    if (!(await confirmDiscard())) return;
    const r = await window.api.importShaderText();
    if (!r || !r.ok) {
      if (r && r.error === 'FILE_TOO_LARGE') P().toast('File too large (over 2 MB).', 'err');
      return;
    }
    const ext = r.ext;
    let result = null;

    if (ext === '.json' || ext === '.svpreset' || ext === '.svpack') {
      let data;
      try { data = JSON.parse(r.text); } catch { P().toast('JSON could not be parsed.', 'err'); return; }
      const read = IS().readImported(data);
      if (!read.ok) { P().toast(read.error, 'err'); return; }
      const saved = await window.api.savePresets(read.presets);
      adopt({ upsert: (saved && saved.saved) || [] });
      // Favorites, tags and points that come with the package can be converted into new IDs (#576)
      const ML = window.SVMilkdropLibrary;
      const cfg = P().cfg();
      if (ML && read.library && Object.keys(read.library).length) {
        const lib = cfg.milkdropLibrary || (cfg.milkdropLibrary = {});
        if (ML.adopt(lib, read.library, (saved && saved.saved) || [])) P().push(true);
      }
      P().toast(read.presets.length + ' presets imported.', 'ok');
      if (saved.saved && saved.saved[0]) selectPreset(saved.saved[0].id);
      return;
    }

    if (ext === '.milk') result = IS().fromMilk(r.text, r.name);
    else if (/\/\*\s*\{/.test(r.text) && /INPUTS|ISFVSN/.test(r.text)) result = IS().fromISF(r.text, r.name);
    else result = IS().fromShadertoy(r.text, r.name);

    if (!result.ok) { P().toast(result.error, 'err'); return; }
    const saveRes = await window.api.savePreset(result.preset);
    if (!saveRes.ok) { P().toast('Kaydedilemedi: ' + saveRes.error, 'err'); return; }
    adopt({ upsert: [saveRes.preset] });
    selectPreset(saveRes.preset.id);
    const note = (result.notes || []).join(' ');
    /* The uncompiled file is also saved (so that it can be corrected) but
       There used to be no warning; The error only appeared as a line in the editor. */
    if (shaderBroken()) P().toast('Imported. Shader compilation failed; see the editor.' + (note ? ' ' + note : ''), 'warn');
    else P().toast('Imported.' + (note ? ' ' + note : ''), 'ok');
  }

  /* Does a scene (or current view) use this Studio preset?
     In classic mode `custom.visualizerId/backgroundId` is type 'custom',
     `presetId` of the layer in the stack or `custom` layer without ID
     the general identity he inherits. */
  function usesPreset(data, id) {
    if (!data || !id) return false;
    const c = data.custom || {};
    const layers = Array.isArray(data.layers) ? data.layers : [];
    if (layers.some((l) => l && l.presetId === id)) return true;
    const inherits = (kind) => layers.some((l) => l && l.kind === kind && l.type === 'custom' && !l.presetId);
    if (c.visualizerId === id && ((data.visualizer && data.visualizer.type === 'custom') || inherits('visualizer'))) return true;
    if (c.backgroundId === id && ((data.background && data.background.type === 'custom') || inherits('background'))) return true;
    return false;
  }
  function presetUsers(cfg, id) {
    const scenes = (Array.isArray(cfg && cfg.scenes) ? cfg.scenes : [])
      .filter((sc) => sc && usesPreset(sc.data, id))
      .map((sc) => sc.name || sc.id);
    return { scenes, live: usesPreset(cfg, id) };
  }

  /* The delete confirmation tells you where the preset is used. used to be lonely
     It was said that it would be "permanently deleted"; layer applied after the stage
     It was staying in "Visualizer · Studio", not drawing anything. */
  function deleteMessage(cfg, p) {
    const u = presetUsers(cfg, p.id);
    let msg = '“' + p.name + '” will be permanently deleted.';
    if (u.scenes.length) msg += ' Used in these scenes: ' + u.scenes.join(', ') + '. Those scenes will show an empty image.';
    if (u.live) msg += ' It is also used in the current view.';
    return msg;
  }

  async function deleteDraft() {
    if (!draft || draft.builtin) return;
    if (!(await P().confirm(deleteMessage(P().cfg(), draft), { danger: true, okText: 'Delete' }))) return;
    await window.api.deletePreset(draft.id);
    adopt({ remove: [draft.id] });
    selectedId = null;
    draft = null;
    P().rerender();
  }

  // ==========================================================================
  // interface
  // ==========================================================================
  function presetList() {
    const el = P().el;
    const list = IS().all();
    const host = el('div', { class: 'studio-list' });
    const groups = [
      ['Visualizer', list.filter((p) => p.kind === 'visualizer')],
      ['Background', list.filter((p) => p.kind === 'background')],
    ];
    for (const [title, items] of groups) {
      host.appendChild(el('div', { class: 'studio-group', text: trStudio(title) }));
      if (!items.length) {
        host.appendChild(el('div', { class: 'studio-empty', text: 'None yet.' }));
        continue;
      }
      for (const p of items) {
        host.appendChild(
          el(
            'button',
            {
              class: 'studio-item' + (p.id === selectedId ? ' active' : ''),
              type: 'button',
              translate: p.builtin ? 'yes' : 'no',
              title: p.builtin ? trStudio(p.description || p.name) : (p.description || p.name),
              onclick: () => guardedSelect(p.id),
            },
            [
              el('span', { class: 'si-name', translate: p.builtin ? 'yes' : 'no', text: p.builtin ? trStudio(p.name) : p.name }),
              el('span', { class: 'si-tag', text: trStudio(p.builtin ? 'built-in' : p.engine === 'shader' ? 'shader' : 'variation') }),
            ]
          )
        );
      }
    }
    return host;
  }

  function paramsEditor() {
    const el = P().el;
    const host = el('div', { class: 'studio-params' });
    (draft.controls || []).forEach((c, i) => {
      const nameIn = el('input', {
        class: 'p-in', type: 'text', value: c.name, placeholder: 'uName',
        oninput: (e) => {
          const v = e.target.value.trim();
          if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(v)) { c.name = v; markDirty(); scheduleCompile(); }
        },
      });
      const labelVal = draft.builtin ? trStudio(c.label || c.name) : (c.label || c.name);
      const labelIn = el('input', {
        class: 'p-in', type: 'text', value: labelVal, placeholder: trStudio('Label'),
        oninput: (e) => { c.label = e.target.value; markDirty(); },
      });
      const typeSel = el('select', {
        class: 'p-in',
        onchange: (e) => {
          c.type = e.target.value;
          c.default = c.type === 'color' ? '#3aa6ff' : c.type === 'toggle' ? true : 1;
          delete c.value;
          markDirty();
          scheduleCompile();
          P().rerender();
        },
      });
      [['slider', 'Slider'], ['toggle', 'Toggle'], ['color', 'Color']].forEach(([v, t]) => {
        const o = el('option', { value: v, text: trStudio(t) });
        if (c.type === v) o.selected = true;
        typeSel.appendChild(o);
      });

      const extras = [];
      if (c.type === 'slider' || !c.type) {
        for (const [key, ph] of [['min', 'min'], ['max', 'max'], ['step', 'step'], ['default', 'default']]) {
          extras.push(
            el('input', {
              class: 'p-in p-num', type: 'number', step: 'any', placeholder: trStudio(ph),
              value: c[key] == null ? '' : c[key],
              oninput: (e) => { c[key] = parseFloat(e.target.value); markDirty(); },
            })
          );
        }
      } else if (c.type === 'color') {
        extras.push(
          el('input', {
            class: 'p-in', type: 'color', value: c.default || '#3aa6ff',
            oninput: (e) => { c.default = e.target.value; markDirty(); },
          })
        );
      } else {
        const t = el('input', { type: 'checkbox', onchange: (e) => { c.default = e.target.checked; markDirty(); } });
        t.checked = !!c.default;
        extras.push(el('label', { class: 'switch small' }, [t, el('span', { class: 'track' })]));
      }

      const del = el('button', {
        class: 'btn ghost small', type: 'button', icon: 'x', title: 'Remove parameter',
        onclick: () => { draft.controls.splice(i, 1); markDirty(); scheduleCompile(); P().rerender(); },
      });

      host.appendChild(el('div', { class: 'studio-param' }, [nameIn, labelIn, typeSel, ...extras, del]));
    });

    host.appendChild(
      el('button', {
        class: 'btn ghost small', type: 'button', icon: 'plus', text: 'Add Parameter',
        onclick: () => {
          draft.controls = draft.controls || [];
          draft.controls.push({
            name: 'uParam' + (draft.controls.length + 1),
            label: 'Parametre ' + (draft.controls.length + 1),
            type: 'slider', min: 0, max: 1, step: 0.01, default: 0.5,
          });
          markDirty();
          scheduleCompile();
          P().rerender();
        },
      })
    );
    return host;
  }

  function markDirty() {
    dirty = true;
    const b = document.getElementById('studioSave');
    if (b) b.classList.add('primary');
  }

  function scheduleCompile() {
    clearTimeout(compileTimer);
    compileTimer = setTimeout(() => {
      compileNow();
      const st = document.getElementById('studioStatus');
      if (st) {
        st.className = 'studio-status ' + (compileState.ok ? 'ok' : 'err');
        const msg = compileState.ok
          ? 'Compiled'
          : (compileState.line ? 'Row ' + compileState.line + ': ' : '') + compileState.message;
        if (window.SVIcons) window.SVIcons.set(st, compileState.ok ? 'check' : 'x', msg);
        else st.textContent = msg;
      }
      const ed = document.getElementById('studioCode');
      if (ed && ed.refresh) ed.refresh();
    }, 350);
  }

  function editor() {
    const el = P().el;
    if (!draft) {
      return el('div', { class: 'studio-hint' }, [
        el('p', { text: 'Select a preset from the left or create a new one.' }),
        el('p', { class: 'dim', text: 'Variation: names and saves the current look, no code required. Shader: write your own effect from scratch.' }),
      ]);
    }

    const nameVal = draft.builtin ? trStudio(draft.name) : draft.name;
    const nameIn = el('input', {
      class: 'p-in wide', type: 'text', value: nameVal, placeholder: trStudio('Preset name'),
      oninput: (e) => { draft.name = e.target.value.slice(0, 60); markDirty(); },
    });
    const descVal = draft.builtin ? trStudio(draft.description || '') : (draft.description || '');
    const descIn = el('input', {
      class: 'p-in wide', type: 'text', value: descVal, placeholder: trStudio('Short description (optional)'),
      oninput: (e) => { draft.description = e.target.value.slice(0, 160); markDirty(); },
    });

    const kindSeg = el('div', { class: 'segment' });
    [['visualizer', 'Visualizer'], ['background', 'Background']].forEach(([v, t]) => {
      kindSeg.appendChild(
        el('button', {
          class: draft.kind === v ? 'active' : '', type: 'button', text: trStudio(t),
          onclick: () => { draft.kind = v; markDirty(); P().rerender(); },
        })
      );
    });

    const rows = [
      P().row('Name', nameIn),
      P().row('Type', kindSeg),
      P().row('Description', descIn),
    ];

    if (draft.builtin) {
      rows.push(el('div', { class: 'studio-note', text: trStudio('This is a built-in preset. Saving creates your own copy; the original is preserved.') }));
    }

    if (draft.engine === 'variation') {
      rows.push(
        el('div', { class: 'studio-note' }, [
          el('span', { text: trStudio('Variation preset: base mode “' + (draft.base || '—') + '” and all current settings will be saved. ') }),
        ])
      );
      rows.push(
        el('button', {
          class: 'btn ghost small', type: 'button', icon: 'refresh', text: trStudio('Update with Current View'),
          onclick: () => {
            const look = currentLook(P().cfg(), draft.kind);
            draft.base = draft.kind === 'background' ? look.background.type : look.visualizer.type;
            draft.overrides =
              draft.kind === 'background'
                ? { background: JSON.parse(JSON.stringify(look.background)) }
                : { visualizer: JSON.parse(JSON.stringify(look.visualizer)), feedback: JSON.parse(JSON.stringify(look.feedback || {})) };
            markDirty();
            P().toast(trStudio('Variation updated with current view.'), 'ok');
          },
        })
      );
    } else {
      // --- shader editor ---
      const status = el('div', {
        id: 'studioStatus',
        class: 'studio-status ' + (compileState.ok ? 'ok' : 'err'),
        icon: compileState.ok ? 'check' : 'x',
        text: compileState.ok
          ? trStudio('Compiled')
          : (compileState.line ? trStudio('Row ') + compileState.line + ': ' : '') + trStudio(compileState.message),
      });
      const ed = codeEditor(draft.shader, (v) => { draft.shader = v; markDirty(); scheduleCompile(); });
      ed.id = 'studioCode';

      previewCanvas = el('canvas', { class: 'studio-preview-canvas' });
      const preview = el('div', { class: 'studio-preview' }, [previewCanvas, el('span', { class: 'sp-badge', text: trStudio('live') })]);

      rows.push(
        el('div', { class: 'studio-editor-grid' }, [
          el('div', { class: 'studio-code-col' }, [status, ed]),
          el('div', { class: 'studio-side-col' }, [preview, el('div', { class: 'studio-group', text: trStudio('Parameters') }), paramsEditor()]),
        ])
      );
      setTimeout(startPreview, 0);
    }

    const actions = el('div', { class: 'studio-actions' }, [
      el('button', { id: 'studioSave', class: 'btn ' + (dirty ? 'primary' : ''), type: 'button', icon: 'save', text: 'Save', onclick: saveDraft }),
      el('button', { class: 'btn', type: 'button', icon: 'play', text: 'Use In Scene', onclick: applyToScene }),
      el('button', {
        class: 'btn ghost small', type: 'button', icon: 'copy', text: 'Duplicate',
        onclick: () => {
          draft = IS().normalize(Object.assign({}, draft, { id: null, builtin: false, name: draft.name + ' 2' }));
          selectedId = null;
          markDirty();
          P().rerender();
        },
      }),
      el('button', { class: 'btn ghost small', type: 'button', icon: 'export', text: 'Export', onclick: () => exportPreset(false) }),
      draft.builtin
        ? null
        : el('button', { class: 'btn ghost small danger', type: 'button', icon: 'trash', text: 'Delete', onclick: deleteDraft }),
    ]);
    rows.push(actions);

    return el('div', { class: 'studio-editor' }, rows);
  }

  // Compact preset selector visible on stage board
  function picker(kind) {
    const el = P().el;
    const cfg = P().cfg();
    const items = IS().byKind(kind).filter((p) => p.engine === 'shader');
    const path = kind === 'background' ? 'custom.backgroundId' : 'custom.visualizerId';
    const current = P().get(path);

    if (!items.length) {
      return el('div', { class: 'ctrl studio-note', text: 'No Studio preset yet. Create one from the Studio tab.' });
    }

    const seg = el('div', { class: 'segment' });
    items.forEach((p) => {
      seg.appendChild(
        el('button', {
          class: p.id === current ? 'active' : '', translate: 'no', type: 'button', text: p.builtin ? window.SVI18n.t(p.name) : p.name, title: p.builtin ? window.SVI18n.t(p.description || '') : p.description || '',
          onclick: () => { P().set(path, p.id); P().push(true); P().rerender(); },
        })
      );
    });

    const nodes = [el('div', { class: 'ctrl' }, [el('div', { class: 'row' }, [el('label', { class: 'lbl', text: 'Studio Preset' })]), seg])];

    // Selected preset's own sliders
    const active = IS().get(current);
    if (active && active.controls && active.controls.length) {
      cfg.custom.params = cfg.custom.params || {};
      const store = (cfg.custom.params[active.id] = cfg.custom.params[active.id] || {});
      for (const c of active.controls) {
        const cur = c.name in store ? store[c.name] : c.default;
        if (c.type === 'color') {
          const inp = el('input', {
            type: 'color', value: cur || '#ffffff',
            oninput: (e) => { store[c.name] = e.target.value; P().push(false); },
          });
          nodes.push(P().row(trStudio(c.label || c.name), inp));
        } else if (c.type === 'toggle') {
          const inp = el('input', { type: 'checkbox', onchange: (e) => { store[c.name] = e.target.checked; P().push(false); } });
          inp.checked = !!cur;
          nodes.push(P().row(trStudio(c.label || c.name), el('label', { class: 'switch' }, [inp, el('span', { class: 'track' })])));
        } else {
          const val = el('span', { class: 'val', text: (+cur).toFixed(2) });
          const inp = el('input', {
            type: 'range',
            min: c.min == null ? 0 : c.min,
            max: c.max == null ? 1 : c.max,
            step: c.step == null ? 0.01 : c.step,
            value: cur,
            oninput: (e) => {
              const v = parseFloat(e.target.value);
              store[c.name] = v;
              val.textContent = v.toFixed(2);
              P().push(false);
            },
          });
          nodes.push(
            el('div', { class: 'ctrl' }, [
              el('div', { class: 'row' }, [el('label', { class: 'lbl', text: trStudio(c.label || c.name) }), val]),
              inp,
            ])
          );
        }
      }
    }
    return el('div', {}, nodes);
  }

  function panel() {
    const el = P().el;
    stopPreview();
    const toolbar = el('div', { class: 'studio-toolbar' }, [
      el('button', { class: 'btn small', type: 'button', icon: 'plus', text: trStudio('Shader'), title: trStudio('GLSL shader from scratch'), onclick: () => startDraft(() => newShader('visualizer')) }),
      el('button', { class: 'btn small', type: 'button', icon: 'plus', text: trStudio('Variation'), title: trStudio('Save current view as preset'), onclick: () => startDraft(() => newVariation('visualizer')) }),
      el('button', { class: 'btn ghost small', type: 'button', icon: 'import', text: trStudio('Import'), title: trStudio('Shadertoy / ISF / MilkDrop / .svpreset / .svpack'), onclick: importAny }),
      el('button', { class: 'btn ghost small', type: 'button', icon: 'box', text: trStudio('Export Pack'), title: trStudio('Share all your presets in a single file'), onclick: () => exportPreset(true) }),
      el('button', { class: 'btn ghost small', type: 'button', icon: 'folder', text: trStudio('Folder'), title: trStudio('Open presets folder'), onclick: () => window.api.openPresetsFolder() }),
    ]);

    const sidebar = el('div', {
      class: 'studio-sidebar',
      onscroll: (e) => { sidebarScroll = e.target.scrollTop; },
    }, [presetList()]);

    if (sidebarScroll > 0) {
      setTimeout(() => {
        sidebar.scrollTop = sidebarScroll;
        const active = sidebar.querySelector('.studio-item.active');
        if (active) active.scrollIntoView({ block: 'nearest' });
      }, 0);
    }

    return el('div', { class: 'studio' }, [
      toolbar,
      el('div', { class: 'studio-body' }, [
        sidebar,
        el('div', { class: 'studio-main' }, [editor()]),
      ]),
    ]);
  }

  window.SVStudio = { importAny, panel, picker, selectPreset, currentLook, applyPresetToCfg, presetUsers, deleteMessage, highlight };
})();
