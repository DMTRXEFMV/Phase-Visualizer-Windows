/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
// Phase's bounded reader replaces the original parser. Upstream notices retained.
const policy = require('./phase-zip');
module.exports = { ...policy, ...policy.createReader(require('./phase-files').fs) };
