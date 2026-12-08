/* Phase Visualizer. Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
// Reads translation JSON as data; never loads upstream/application code.
const fs = require('node:fs'), path = require('node:path');
const ROOT = path.resolve(__dirname, '..');
function build(root = ROOT) {
  const read = p => fs.readFileSync(path.join(root, p), 'utf8');
  const source = JSON.parse(read('locales/source-en.json')), ru = JSON.parse(read('locales/ru-RU.json'));
  for (const en of Object.values(source)) if (typeof ru[en] !== 'string' || !ru[en].trim()) throw Error('Missing Russian translation: ' + en);
  for (const [en, translated] of Object.entries(ru)) {
    const slots = s => (s.match(/\{[a-zA-Z]+\}/g) || []).sort().join('|');
    if (slots(en) !== slots(translated)) throw Error('Placeholder mismatch: ' + en);
  }
  const template = read('locales/runtime.js'), marker = '/* PHASE_TRANSLATION_DATA */ null';
  if (template.split(marker).length !== 2) throw Error('Expected one data marker');
  return template.replace(marker, () => JSON.stringify({ source, ru, legacyLayerLabels: JSON.parse(read('locales/legacy-layer-labels.json')) }, null, 2));
}
if (require.main === module) {
  const target = path.join(ROOT, 'src/shared/i18n.js'), result = build();
  if (process.argv.includes('--check')) {
    if (fs.readFileSync(target, 'utf8') !== result) throw Error('Generated localization is stale');
    console.log('Localization data and generated source agree.');
  } else { fs.writeFileSync(target, result); console.log('Generated Phase localization.'); }
}
module.exports = { build };
