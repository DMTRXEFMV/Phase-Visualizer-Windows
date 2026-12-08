/* Phase Visualizer. Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
// Also protects direct electron-builder use with the checked-in configuration.
module.exports = async function blockUnreviewedBuild() {
  throw new Error('Phase Visualizer: упаковка заблокирована до разрешённой изолированной сборки с проверенными офлайн-входами.');
};
