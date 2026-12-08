/* Phase Visualizer. Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const root = path.resolve(__dirname, '../..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
// Entire executable implementation was replaced by Phase; imported strings are JSON data.
const i18n = require('../../src/shared/i18n.js');
const t = i18n.createTranslator('ru');
test('Russian is the default, including migrated auto/Turkish preferences', () => {
  for (const preference of [undefined, null, '', 'auto', 'tr', 'de', 'ru']) assert.equal(i18n.language(preference), 'ru');
  assert.equal(i18n.language('en'), 'en');
});
test('all inventoried source captions have reviewed Russian translations', () => {
  const source = JSON.parse(read('locales/source-en.json')), ru = JSON.parse(read('locales/ru-RU.json'));
  assert.ok(Object.keys(source).length >= 2500);
  for (const [tr, en] of Object.entries(source)) {
    assert.equal(typeof ru[en], 'string', en);
    assert.equal(t(tr), ru[en], tr);
    assert.equal(t(en), ru[en], en);
  }
});
test('Theme terminology, LIVE and technical notation follow the approved glossary', () => {
  for (const source of ['Palette', 'Color Theme', 'Color Preset']) assert.equal(t(source), 'Тема');
  for (const source of ['Live', 'live', 'LIVE']) assert.equal(t(source), 'LIVE');
  for (const source of ['FFT', 'BPM', 'HLSL', 'GLSL', 'MilkDrop', 'sv_media', 'iChannel3', 'q64', 'warp_1=`float3(1,2,3)`;', 'postfx.0.params.strength']) assert.equal(t(source), source);
  assert.equal(t('Settings'), 'Настройки');
});
test('Russian counts use correct forms across tens and teens', () => {
  for (const [n, word] of [[1,'слой'],[2,'слоя'],[5,'слоёв'],[11,'слоёв'],[21,'слой'],[22,'слоя'],[111,'слоёв'],[114,'слоёв']]) assert.equal(t(n + ' layers'), n + ' ' + word);
  assert.equal(t("Scene 2"), 'Сцена 2');
  assert.equal(t("Display 1 (Primary)"), 'Экран 1 (основной)');
});
test('dynamic messages preserve device, preset, file and compiler text', () => {
  assert.equal(t("Capturing: Forest"), 'Захват: Forest');
  assert.equal(t('Delete “Forest”?'), 'Удалить «Forest»?');
  assert.equal(t('“Forest” saved.'), '«Forest» сохранено.');
  assert.equal(t("Shader error: error X3000: float3($1, $&)"), 'Ошибка шейдера: error X3000: float3($1, $&)');
  assert.equal(t('Saved: C:\\Forest\\Night.milk'), 'Сохранено: C:\\Forest\\Night.milk');
  assert.equal(t("Line 4: $& is not defined"), 'Строка 4: $& is not defined');
  assert.equal(t('Saved: C:\\My  Music\\Night.milk'), 'Сохранено: C:\\My  Music\\Night.milk');
  assert.equal(t("Capturing: Forest · Night"), 'Захват: Forest · Night');
  assert.equal(t(t("Capturing: Forest · Night")), 'Захват: Forest · Night');
  assert.equal(t('Rendering [H.264]… 25%  (10 / 40 frames)'), 'Отрисовка [H.264]… 25% (10 / 40 кадров)');
  assert.equal(t('Error: PHASE_IMPORT_TOO_LARGE'), 'Ошибка: PHASE_IMPORT_TOO_LARGE');
  assert.equal(t('PHASE_IMPORT_TOO_LARGE'), 'PHASE_IMPORT_TOO_LARGE');
  assert.equal(t("Imported. Shader compilation failed; see the editor."), 'Импортировано. Шейдер не компилируется; ошибка показана в редакторе.');
});
test('templates interpolate without translating names or replacement tokens', () => {
  assert.equal(t("“Forest”: 12 presets, 5 textures, 2 MB."), '«Forest»: пресеты — 12, текстуры — 5, объём — 2 МБ.');
  assert.equal(t('12 presets added, 3 duplicates skipped.'), 'Добавлено пресетов: 12. Пропущено дубликатов: 3.');
});
test('dictionary outputs survive repeated DOM observation without translating embedded names', () => {
  const ru=JSON.parse(read('locales/ru-RU.json'));
  for (const value of Object.values(ru)) assert.equal(t(value),value);
});
function element(tag, attributes = {}, children = []) {
  const e = { nodeType: 1, tagName: tag.toUpperCase(), attributes: { ...attributes }, childNodes: children,
    hasAttribute(k) { return Object.hasOwn(this.attributes, k); }, getAttribute(k) { return this.attributes[k]; },
    setAttribute(k, v) { this.attributes[k] = v; },
    closest(selector) {
      for (let node = this; node; node = node.parentElement) {
        if (node.attributes?.translate === 'no' || Object.hasOwn(node.attributes || {}, 'data-phase-user-content')) return node;
        if (['SCRIPT','STYLE','PRE','CODE','TEXTAREA'].includes(node.tagName)) return node;
        if (node.attributes?.contenteditable && node.attributes.contenteditable !== 'false') return node;
        for (const c of (node.attributes?.class || '').split(' ')) if (c && selector.split(',').includes('.' + c)) return node;
      }
      return null;
    }
  };
  for (const child of children) child.parentElement = e;
  return e;
}
const text = nodeValue => ({ nodeType: 3, nodeValue });
test('DOM translation excludes source code, editable input and marked user data', () => {
  for (const [tag, attrs] of [['script',{}],['style',{}],['code',{}],['pre',{}],['textarea',{}],['div',{contenteditable:'true'}],['div',{translate:'no'}],['span',{'data-phase-user-content':''}],...['np-live','md-name','md-cur','logo-lib-name','lyr-item-name','cd-tab','export-filename'].map(c=>['div',{class:c}])]) {
    const node = text('Forest'), parent = element(tag, attrs, [element('b',{},[node])]);
    i18n.translateNode(parent, t); assert.equal(node.nodeValue, 'Forest', tag + JSON.stringify(attrs));
  }
  const node = text('Settings'), div = element('div', {title:'Settings'},[node]);
  i18n.translateNode(div,t); assert.equal(node.nodeValue,'Настройки'); assert.equal(div.attributes.title,'Настройки');
  const input=element('input',{value:'Forest',placeholder:'Preset name','data-id':'Forest'});input.value='Forest';
  i18n.translateNode(input,t);assert.equal(input.value,'Forest');assert.equal(input.attributes.value,'Forest');assert.equal(input.attributes['data-id'],'Forest');assert.equal(input.attributes.placeholder,'Название пресета');
});
test('audio errors recommend bundled installation and retain machine codes', () => {
  for (const code of ['NODE_NOT_FOUND','HELPER_MISSING','AUDIFY_MISSING','NATIVE_ABI_MISMATCH','ACCESS_DENIED','DEVICE_ENUM_TIMEOUT','NO_DEVICES','INVALID_HELPER_OUTPUT','HELPER_EXITED','PROCESS_START_FAILED','UNKNOWN','PHASE_UNEXPECTED']) {
    const result=i18n.audioDiagnostic({error:{code,message:'Install Node.js from PATH'},retried:true});
    assert.ok(result.includes('['+code+']'));assert.ok(!result.includes('PATH'));assert.ok(result.includes('Повторная попытка'));
  }
});
test('Russian prompt aliases leave existing English and shader text out of the translation path', () => {
  assert.equal(i18n.scenePrompt('спокойное лесное утро'), 'calm organic утро');
  assert.equal(i18n.scenePrompt('энергичный неон'), 'energetic bright');
  assert.equal(i18n.scenePrompt('dark cinematic space'), 'dark cinematic space');
});
test('generated source is reproducible and has no legacy MCP translator', () => {
  assert.equal(read('src/shared/i18n.js'),require('../../scripts/phase-localization-build.cjs').build());
  assert.ok(!/MCP_I18N|mcpText|eval\(|new Function/.test(read('locales/runtime.js')));
});
test('browser initialization uses Russian without system locale or storage access', () => {
  const document={documentElement:{lang:''},readyState:'loading',addEventListener(){}};
  const window={document, navigator:{language:'tr-TR'},get localStorage(){throw Error('blocked');}};
  // Executes only the new Phase-authored runtime; dictionaries are data.
  vm.runInNewContext(read('src/shared/i18n.js'),{window});
  assert.equal(document.documentElement.lang,'ru');assert.equal(window.SVI18n.t('Settings'),'Настройки');
});
test('native dialog captions are covered, with Russian IPC and instance metadata', () => {
  const main=read('src/main/main.js'), ru=JSON.parse(read('locales/ru-RU.json'));
  for (const match of main.matchAll(/trUi\(\s*'([^']*)',\s*'([^']*)'\s*\)/g)) assert.ok(ru[match[2].trim()],match[2]);
  assert.ok(main.includes("locale !== 'ru' && locale !== 'en'"));
  assert.ok(read('src/main/instances.js').includes("x.locale === 'ru'"));
  assert.ok(!read('src/admin/admin.js').includes("tr(sc.name || 'Sahne')"));
});
test('manual update controls remain gated by verified backend state', () => {
  const source=read('src/admin/updates-panel.js');
  assert.ok(source.includes('!s.configured||working'));
  assert.ok(source.includes('s.installable?'));
  assert.ok(!/setInterval|setTimeout|window\.open|shell\./.test(source));
  assert.ok(read('src/admin/index.html').includes('id="repairAudioBtn" class="btn small" hidden'));
});
