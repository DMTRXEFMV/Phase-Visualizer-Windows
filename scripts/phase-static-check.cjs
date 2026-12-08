/* Phase Visualizer. Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
// Inspects upstream sources as bytes/JSON only. Never require() or execute them.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const ROOT = path.resolve(__dirname, '..');
const GATE = 'node scripts/phase-development-gate.cjs';
const BLOCKED = [
  'scripts/installer.nsh', 'scripts/after-pack.js', 'scripts/prepare-identity.js',
  'scripts/prepare-lighting.js', 'scripts/prepare-runtime.js',
  'scripts/release-assets.js', 'scripts/appimage-update-info.sh', 'scripts/pack-mac.js',
  'src/main/updater.js', 'src/main/update-install.js', 'scripts/start.js',
];
function validatePackage(pkg, npmrc) {
  const issues = [];
  const demand = (condition, issue) => { if (!condition) issues.push(issue); };
  demand(pkg.private === true, 'Package publication must be disabled');
  demand(pkg.name === 'phase-visualizer', 'Unexpected package identity');
  demand(pkg.main === 'scripts/phase-development-gate.cjs', 'Runtime entry must remain guarded');
  const scripts = pkg.scripts || {};
  const allowed = new Set(['start', 'dev', 'dist:win', 'pack:dir', 'rebuild:audio', 'prepare:smtc', 'prepare:appaudio', 'check:runtime', 'check:static', 'test']);
  for (const [name, command] of Object.entries(scripts)) {
    demand(allowed.has(name), 'Unexpected npm script: ' + name);
    if (!['check:static', 'test'].includes(name)) demand(command === GATE, 'Unsafe npm entry: ' + name);
  }
  for (const name of allowed) demand(Object.hasOwn(scripts, name), 'Missing controlled entry: ' + name);
  demand(scripts['check:static'] === 'node scripts/phase-static-check.cjs', 'Unexpected static checker');
  demand(scripts.test === 'node --test tests/phase/package-safety.test.cjs tests/phase/integration-policy.test.cjs tests/phase/runtime-launch-policy.test.cjs tests/phase/ipc-boundary.test.cjs tests/phase/file-broker.test.cjs tests/phase/import-security.test.cjs tests/phase/build-preparation.test.cjs tests/phase/localization.test.cjs tests/phase/design.test.cjs', 'Unexpected test entry');
  demand(npmrc.trim() === 'ignore-scripts=true', 'Dependency lifecycle must remain disabled');
  const build = pkg.build || {}, win = build.win || {}, nsis = build.nsis || {};
  demand(build.appId === 'com.dmtrxefmv.phasevisualizer' && build.productName === 'Phase Visualizer', 'Unexpected Windows identity');
  for (const hook of ['beforeBuild', 'beforePack']) demand(build[hook] === 'scripts/phase-build-gate.cjs', 'Missing build guard: ' + hook);
  const hooks = ['beforeBuild', 'beforePack', 'afterPack', 'afterSign', 'afterExtract', 'beforeSign', 'afterAllArtifactBuild', 'artifactBuildStarted', 'artifactBuildCompleted', 'onNodeModuleFile', 'electronDist'];
  for (const key of hooks) if (!['beforeBuild', 'beforePack'].includes(key)) demand(build[key] == null, 'Unreviewed builder callback: ' + key);
  demand(build.forceCodeSigning === true, 'Unsigned release builds must fail');
  demand(build.npmRebuild === false && build.nodeGypRebuild === false, 'Implicit native rebuild must remain disabled');
  demand(JSON.stringify(win.target) === JSON.stringify([{ target: 'nsis', arch: ['x64'] }]), 'Only Windows x64 NSIS is configured');
  for (const key of ['portable', 'mac', 'dmg', 'linux', 'deb', 'appImage']) demand(!Object.hasOwn(build, key), 'Unexpected platform target: ' + key);
  demand(nsis.oneClick === false && nsis.perMachine === false && nsis.allowElevation === true, 'Per-user assisted installation must be the default');
  demand(nsis.runAfterFinish === false, 'Installer must not launch an unfinished application');
  demand(JSON.stringify(nsis.installerLanguages) === '["ru_RU"]', 'Installer must use Russian');
  demand(nsis.include == null && nsis.script == null, 'Custom installer actions are not allowed');
  demand(win.extraFiles == null && build.extraFiles == null && build.extraResources == null, 'Unreviewed additional installation payload');
  const resources = win.extraResources || [];
  demand(resources.length === 2 && resources.every(r => ['bin/smtc-helper.exe', 'bin/app-audio-helper.exe'].includes(r.to) && /^native\/(smtc-helper|app-audio-helper)\//.test(r.from)), 'Unexpected native payload');
  demand(!/identity|dynamic.lighting|\.ps1|\.cer|\.msix|prepare-runtime/i.test(JSON.stringify(build)), 'Forbidden installation payload reference');
  return issues;
}
function blobHash(data) {
  return crypto.createHash('sha1').update('blob ' + data.length + '\0').update(data).digest('hex');
}
function dependencyHash(lock) {
  return crypto.createHash('sha256').update(JSON.stringify(Object.fromEntries(Object.entries(lock.packages).filter(([key]) => key !== '')))).digest('hex');
}
function inspect(root = ROOT) {
  const read = p => fs.readFileSync(path.join(root, p), 'utf8');
  const json = p => JSON.parse(read(p));
  const failures = [];
  const pkg = json('package.json'), lock = json('docs/development/dependency-lock-inventory.json');
  failures.push(...validatePackage(pkg, read('.npmrc')));
  const baseline = json('docs/architecture/protected-core.json');
  const approvedEdits = new Map(json('docs/development/integration-removal.json').approvedProtectedEdits.map(e => [e.path, e.afterGitBlobSha1]));
  for (const file of baseline.files) {
    const dest = path.join(root, file.path);
    if (!fs.existsSync(dest) || blobHash(fs.readFileSync(dest)) !== (approvedEdits.get(file.path) || file.gitBlobSha1)) failures.push('Protected core changed: ' + file.path);
  }
  const manifest = json('docs/development/upstream-import.json');
  const changes = new Map(manifest.boundaryChanges.map(c => [c.path, c]));
  let unchanged = 0, modified = 0, removed = 0, excluded = 0;
  for (const item of manifest.entries) {
    if (item.action === 'excluded') {
      excluded++;
      if (fs.existsSync(path.join(root, item.upstreamPath))) failures.push('Excluded source present: ' + item.upstreamPath);
      continue;
    }
    const file = path.join(root, item.path), change = changes.get(item.path);
    if (change?.change === 'removed') {
      removed++;
      if (fs.existsSync(file)) failures.push('Removed capability is present: ' + item.path);
    } else if (!fs.existsSync(file)) failures.push('Missing imported source: ' + item.path);
    else {
      const same = blobHash(fs.readFileSync(file)) === item.gitBlobSha1;
      if (change?.change === 'modified') {
        modified++;
        if (same) failures.push('Declared change not present: ' + item.path);
      } else if (!same) failures.push('Unrecorded upstream change: ' + item.path);
      else unchanged++;
    }
  }
  for (const file of BLOCKED) if (fs.existsSync(path.join(root, file))) failures.push('Forbidden installation source present: ' + file);
  if (fs.existsSync(path.join(root, '.github/workflows'))) failures.push('Unreviewed executable workflows present');
  if (fs.existsSync(path.join(root, 'native/dynamic-lighting'))) failures.push('Excluded lighting helper is present');
  if (crypto.createHash('sha256').update(read('pnpm-workspace.yaml')).digest('hex') !== manifest.approvedWorkspaceSha256) failures.push('Unreviewed workspace settings');
  const actualLockHash = crypto.createHash('sha256').update(read('pnpm-lock.yaml')).digest('hex');
  if (actualLockHash !== lock.sourceLockSha256 || actualLockHash !== manifest.approvedDependencyLockSha256) failures.push('pnpm lock/inventory approval mismatch');
  if (fs.existsSync(path.join(root, 'package-lock.json'))) failures.push('Multiple active package locks');
  const dependencyGraphMatchesApproved = dependencyHash(lock) === manifest.lockDependencyGraphSha256;
  if (!dependencyGraphMatchesApproved) failures.push('Resolved dependency graph changed');
  if (pkg.name !== lock.name || pkg.version !== lock.version || pkg.name !== lock.packages[''].name || pkg.version !== lock.packages[''].version) failures.push('Root lock metadata mismatch');
  for (const key of ['dependencies', 'devDependencies']) if (JSON.stringify(pkg[key]) !== JSON.stringify(lock.packages[''][key])) failures.push('Root dependency declarations mismatch: ' + key);
  const main = read('src/main/main.js');
  if (/winget|runInstaller|scheduleUpdateChecks|require\(['"]\.\/(updater|update-install)['"]\)/.test(main)) failures.push('Legacy install/update action remains in main');
  for (const p of ['scripts/rebuild-audify.js', 'scripts/prepare-smtc.js', 'scripts/prepare-app-audio.js']) {
    if (/process\.exit\(0\)/.test(read(p))) failures.push('Native preparation fails open: ' + p);
  }
  const runtime = require('./phase-runtime-check.cjs').inspect(root);
  failures.push(...runtime.failures);
  const integrations = require('./phase-integration-check.cjs').inspect(root);
  failures.push(...integrations.failures);
  const lifecyclePackages = Object.entries(lock.packages).filter(([,v]) => v.hasInstallScript).map(([p,v]) => ({path:p,version:v.version}));
  return {schemaVersion:1,upstreamCommit:manifest.upstreamCommit,protectedFiles:baseline.files.length,unchangedImportedFiles:unchanged,modifiedBoundaryFiles:modified,removedAfterImport:removed,excludedBeforeImport:excluded,dependencyPackages:Object.keys(lock.packages).length-1,dependencyLifecyclePackages:lifecyclePackages,dependencyGraphMatchesApproved,protectedFilesUnchanged:baseline.files.filter(f=>!approvedEdits.has(f.path)).length,protectedIntegrationEdits:baseline.files.filter(f=>approvedEdits.has(f.path)).length,failures,
    limitations:['Static checks only; upstream code, lifecycle and dependencies not executed.','No runtime, GPU, installer or signature validation.','IPC/file/import policies are independently tested; actual Electron dispatch, Windows races, packaged runtime/ABI and native supply-chain validation remain open.','The startup/build gate and ignore-scripts setting are development safeguards, not an OS security boundary.']};
}
if (require.main === module) {
  try {
    const result = inspect();
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    if (result.failures.length) process.exitCode = 1;
  } catch (error) {
    process.stderr.write('Статическая проверка не завершена: ' + error.message + '\n');
    process.exitCode = 1;
  }
}
module.exports = { validatePackage, dependencyHash, inspect };
