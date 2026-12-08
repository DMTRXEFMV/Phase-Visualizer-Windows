/* Phase Visualizer. Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
// Lexical guard only. Reparse/TOCTOU protection still belongs to the file broker.
function badOutPath(value, extensions) {
  if (typeof value !== 'string' || value.length > 1024 || !/^[a-z]:[\\/]/i.test(value)) return 'Требуется абсолютный локальный путь Windows.';
  const rest = value.slice(3);
  if (/[\x00-\x1f<>:"|?*]/.test(rest)) return 'Недопустимый символ или поток ADS.';
  const parts = rest.split(/[\\/]/);
  if (parts.some(part => !part || part === '.' || part === '..' || /[. ]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) return 'Недопустимое имя файла.';
  const ext = parts.at(-1).split('.').at(-1).toLowerCase();
  return extensions.includes(ext) ? '' : 'Недопустимый формат файла.';
}
module.exports = { badOutPath };
