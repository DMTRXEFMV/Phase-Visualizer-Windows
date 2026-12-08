/* Phase Visualizer. Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
// Only Phase-authored modules are loaded; upstream files are parsed as JSON/data.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { validatePackage, dependencyHash } = require('../../scripts/phase-static-check.cjs');
const root = path.resolve(__dirname, '../..');
const original = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const clone = () => structuredClone(original);
test('checked-in package has no unguarded install/runtime entry', () => {
  assert.deepEqual(validatePackage(original, 'ignore-scripts=true\n'), []);
});
for (const hook of ['postinstall', 'preinstall', 'install', 'prepare', 'prestart', 'posttest']) {
  test('reject npm lifecycle injection: ' + hook, () => {
    const pkg = clone(); pkg.scripts[hook] = 'node dangerous.js';
    assert.ok(validatePackage(pkg, 'ignore-scripts=true').length);
  });
}
const mutations = [
  ['runtime entry', pkg => { pkg.main = 'src/main/main.js'; }],
  ['start bypass', pkg => { pkg.scripts.start = 'electron .'; }],
  ['packaging bypass', pkg => { pkg.build.beforePack = undefined; }],
  ['certificate installer hook', pkg => { pkg.build.nsis.include = 'scripts/installer.nsh'; }],
  ['post-pack executable patch', pkg => { pkg.build.afterPack = 'scripts/after-pack.js'; }],
  ['identity payload', pkg => { pkg.build.win.extraResources.push({from:'build/identity',to:'identity'}); }],
  ['unsigned release', pkg => { pkg.build.forceCodeSigning = false; }],
  ['per-machine default', pkg => { pkg.build.nsis.perMachine = true; }],
  ['installer autorun', pkg => { pkg.build.nsis.runAfterFinish = true; }],
];
for (const [name, mutate] of mutations) test('reject unsafe packaging change: ' + name, () => {
  const pkg = clone(); mutate(pkg);
  assert.ok(validatePackage(pkg, 'ignore-scripts=true').length);
});
test('reject dependency lifecycle being re-enabled', () => {
  assert.ok(validatePackage(original, 'ignore-scripts=false').length);
});
test('lock graph detects a changed dependency even when root metadata matches', () => {
  const lock = {packages:{'':{name:'phase-visualizer'},'node_modules/example':{version:'1.0.0',integrity:'sha512-old'}}};
  const changed = structuredClone(lock);
  changed.packages['node_modules/example'].integrity = 'sha512-new';
  assert.notEqual(dependencyHash(lock), dependencyHash(changed));
});
test('own startup gate exits before importing application code, without environment bypass', () => {
  const result = spawnSync(process.execPath, [path.join(root, 'scripts/phase-development-gate.cjs')], {
    encoding:'utf8', windowsHide:true, timeout:5000,
    env:{...process.env,PHASE_ALLOW_UNREVIEWED:'1'},
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /заблокированы/);
});
test('direct builder guard rejects before packaging', async () => {
  const guard = require('../../scripts/phase-build-gate.cjs');
  await assert.rejects(guard(), /упаковка заблокирована/);
});
test('disabled updater has no installable state', () => {
  const disabled = require('../../src/main/disabled-updates.js');
  const state = disabled.state('0.1.0-dev.0');
  assert.equal(state.installable, false);
  assert.equal(state.mode, 'off');
  assert.equal(state.auto, false);
  assert.equal(Object.isFrozen(state), true);
});
