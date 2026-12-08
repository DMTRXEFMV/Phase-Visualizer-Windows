/* Phase Visualizer. Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
// Executes only the enumerated Phase-authored tests. Original app files are data.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{spawnSync,execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),read=p=>fs.readFileSync(path.join(root,p),'utf8');
const tests=['package-safety','integration-policy','runtime-launch-policy','ipc-boundary','file-broker','import-security'].map(n=>'tests/phase/'+n+'.test.cjs');
const result=spawnSync(process.execPath,['--test','--test-reporter=tap',...tests],{cwd:root,encoding:'utf8',windowsHide:true,timeout:60000});
if(result.error||result.status!==0){process.stderr.write(result.stdout||'');process.stderr.write(result.stderr||String(result.error||''));process.exit(1);}
const staticResult=require('./phase-static-check.cjs').inspect(root);
if(staticResult.failures.length)throw Error(JSON.stringify(staticResult.failures));
const imported=JSON.parse(read('docs/development/upstream-import.json'));
const edited=execFileSync('git',['-c','core.hooksPath=NUL','diff','--no-ext-diff','--no-textconv','--name-only','69c99db','--'],{cwd:root,encoding:'utf8',windowsHide:true}).trim().split(/\r?\n/);
const untracked=execFileSync('git',['-c','core.hooksPath=NUL','ls-files','--others','--exclude-standard'],{cwd:root,encoding:'utf8',windowsHide:true}).trim().split(/\r?\n/);
const code=[...new Set([...edited,...untracked])].filter(p=>/\.(js|cjs)$/.test(p)&&fs.existsSync(path.join(root,p))).sort();
for(const file of code){const checked=spawnSync(process.execPath,['--check',file],{cwd:root,encoding:'utf8',windowsHide:true,timeout:10000});if(checked.error||checked.status!==0)throw Error(file+': '+checked.stderr);}
const hash=p=>crypto.createHash('sha256').update(fs.readFileSync(path.join(root,p))).digest('hex');
const report={schemaVersion:1,date:'2026-10-27',baseCommit:'69c99dbf12ec4bf814511f069e1b59dc3daf2fca',
  acceptedPlan:'docs/WORKING_BUILD_PLAN.md',implementation:'stages 1, 2, 3; own policy tests and source-only integration checks',
  releaseReady:false,appAndBuildBlocked:true,dependencyGraphUnchanged:staticResult.dependencyGraphMatchesApproved,
  newGeneralAudit:false,execution:'Only trusted preinstalled Node/Git and Phase-authored policy, filesystem, ZIP, transaction and guard tests. Original source is read/hashed/syntax-checked; no upstream/dependency/Electron/native code executed.',
  phaseTests:{passed:Number(/# pass (\d+)/.exec(result.stdout)[1]),failed:Number(/# fail (\d+)/.exec(result.stdout)[1]),files:tests,output:result.stdout},
  sourceValidation:staticResult,syntaxOnlyFiles:code,
  currentIpcRegistrations:Object.keys(require('../src/main/phase-ipc').rules).length,
  changedProtectedFilesSinceBase:JSON.parse(read('docs/architecture/protected-core.json')).files.filter(f=>edited.includes(f.path)).map(f=>f.path),
  sourceChecksums:Object.fromEntries(code.map(p=>[p,hash(p)])),lockSha256:hash('pnpm-lock.yaml'),
  absentOutputs:['node_modules','dist','build','native/smtc-helper/bin','native/app-audio-helper/bin'].filter(p=>!fs.existsSync(path.join(root,p))),
  pending:['Actual Electron sender/frame/bootstrap/permission lifecycle','Windows concurrent reparse/TOCTOU/ACL/handle behavior; JS is not a proof of race freedom','ASAR and bundled native/ABI/build compatibility','Real image/video decoders and imported user corpus','Audio/GPU frames/performance/recovery and eight-hour run','Russian UI, installer/signatures and trusted updater']};
if(report.changedProtectedFilesSinceBase.length)throw Error('Unexpected protected-core change');
if(report.absentOutputs.length!==5)throw Error('Unexpected execution/build outputs');
fs.writeFileSync(path.join(root,'docs/development/stages-1-3-validation.json'),JSON.stringify(report,null,2)+'\n');
const {rules}=require('../src/main/phase-ipc');
fs.writeFileSync(path.join(root,'docs/architecture/phase-ipc-registry.json'),JSON.stringify({date:'2026-10-27',source:'src/main/phase-ipc.js',status:'static-policy-tested; runtime-not-run',commands:Object.values(rules).map(({validate,...r})=>({...r,schema:'Executable predicate in phase-ipc.js; tested without loading application'}))},null,2)+'\n');
process.stdout.write(JSON.stringify({testsPassed:report.phaseTests.passed,testsFailed:report.phaseTests.failed,ipcRegistrations:report.currentIpcRegistrations,syntaxOnlyFiles:code.length,protectedUnchanged:staticResult.protectedFilesUnchanged,newProtectedChanges:report.changedProtectedFilesSinceBase.length,dependencyGraphUnchanged:report.dependencyGraphUnchanged,releaseReady:false,manifestChanges:imported.boundaryChanges.length},null,2)+'\n');
