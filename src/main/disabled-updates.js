/* Phase Visualizer. Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
// Pure data only: no network, shell, filesystem or child process dependencies.
function state(current) {
  return Object.freeze({
    status: 'disabled', current, mode: 'off', auto: false, installable: false,
    ok: false, code: 'TRUSTED_UPDATER_NOT_IMPLEMENTED',
    error: 'Обновления отключены до внедрения TUF и проверки подписи издателя.',
  });
}
module.exports = { state };
