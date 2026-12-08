/* Phase Visualizer. Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
// Reads imported runtime modules as source data; does not load Electron/audify/SMTC.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
function inspect(root) {
  const read=p=>fs.readFileSync(path.join(root,p),'utf8'),failures=[];
  const audio=read('src/main/native-audio.js'),smtc=read('src/main/media-session.js'),appAudio=read('src/main/app-capture.js');
  if(/\bfindNode\s*\(|\bexternalRunner\s*\(|\bexecSync\s*\(|where node|command -v|process\.env\.(?:PATH|Path)/.test(audio+appAudio)) failures.push('External runtime/PATH discovery remains');
  if(/powershell\.exe|EncodedCommand|ExecutionPolicy|_spawnFallback|const SCRIPT\s*=/.test(smtc)) failures.push('Script metadata fallback remains');
  if(!audio.includes('launchPolicy.audioRunner(process.execPath, process.env)')) failures.push('Audio is not bound to the bundled runtime');
  if(!smtc.includes("launchPolicy.installedHelper('smtc-helper.exe', process.resourcesPath, __dirname)")) failures.push('SMTC helper not bound to packaged resources');
  if(!appAudio.includes('launchPolicy.installedHelper(EXE, process.resourcesPath, __dirname)')) failures.push('Per-app helper path is not packaged-only');
  if(/return ['"]ffmpeg['"]/.test(read('src/main/main.js'))) failures.push('FFmpeg PATH fallback remains');
  const pkg=JSON.parse(read('package.json'));
  if(pkg.packageManager!=='pnpm@11.25.0') failures.push('Package manager is not pinned');
  if(!pkg.build.asarUnpack.includes('src/main/runtime-launch-policy.js')) failures.push('Unpacked audio helper cannot load the launch policy');
  const workspace=read('pnpm-workspace.yaml');
  if(!/^nodeLinker: hoisted$/m.test(workspace)||!/^  tar: 7\.5\.22$/m.test(workspace)) failures.push('Unreviewed package-manager/native layout settings');
  const audit=JSON.parse(read('docs/development/dependency-remediation.json'));
  if(Object.values(audit.audit.metadata.vulnerabilities).some(n=>n!==0)||Object.keys(audit.audit.advisories).length) failures.push('Recorded advisory audit has findings');
  const lockHash=crypto.createHash('sha256').update(read('pnpm-lock.yaml')).digest('hex');
  if(audit.sourceLockSha256!==lockHash) {
    const delta=JSON.parse(read('docs/development/update-dependency-additions.json'));
    if(delta.baseLockSha256!==audit.sourceLockSha256||delta.sourceLockSha256!==lockHash||Object.keys(delta.advisories).length)failures.push('Advisory baseline and updater dependency delta do not match current lock');
  }
  const record=JSON.parse(read('docs/development/runtime-hardening.json'));
  for(const f of record.preservedFunctions) {
    const source=read(f.path),pattern=f.style==='method'?new RegExp('^  '+f.name+'\\(','m'):new RegExp('^function '+f.name+'\\(','m');
    const a=pattern.exec(source);if(!a){failures.push('Missing contract '+f.name);continue;}
    const tail=source.slice(a.index),b=(f.style==='method'?/^  }\n/m:/^}\n/m).exec(tail);
    if(!b||crypto.createHash('sha256').update(tail.slice(0,b.index+b[0].length)).digest('hex')!==(f.englishSourceSha256||f.sha256))failures.push('Audio/metadata parser changed: '+f.name);
  }
  return {preservedParsers:record.preservedFunctions.length,advisoryFindings:0,failures};
}
module.exports={inspect};
