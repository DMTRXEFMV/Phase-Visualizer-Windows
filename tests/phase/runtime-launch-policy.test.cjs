/* Phase Visualizer. Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const policy=require('../../src/main/runtime-launch-policy.js');
test('child environment keeps Windows essentials and strips runtime injection, PATH and secrets',()=>{
 const input={SystemRoot:'C:\\Windows',TEMP:'C:\\Temp',PATH:'C:\\Bad',NODE_OPTIONS:'--require evil.js',NODE_PATH:'C:\\Bad',DOTNET_STARTUP_HOOKS:'evil.dll',COR_ENABLE_PROFILING:'1',HTTPS_PROXY:'secret',TOKEN:'secret'};
 const result=policy.cleanEnvironment(input);
 assert.deepEqual(result,{SystemRoot:'C:\\Windows',TEMP:'C:\\Temp'});assert.equal(input.PATH,'C:\\Bad');
});
test('Windows environment keys are normalized case insensitively',()=>assert.deepEqual(policy.cleanEnvironment({SYSTEMROOT:'C:\\Windows',temp:'C:\\Temp'}),{SystemRoot:'C:\\Windows',TEMP:'C:\\Temp'}));
test('audio runner uses one explicit packaged executable with Node mode',()=>{
 const r=policy.audioRunner('C:\\Phase\\Phase Visualizer.exe',{PATH:'C:\\Bad',NODE_OPTIONS:'--inspect',SystemRoot:'C:\\Windows'});
 assert.equal(r.exe,'C:\\Phase\\Phase Visualizer.exe');assert.equal(r.kind,'self');assert.equal(r.env.ELECTRON_RUN_AS_NODE,'1');
 assert.equal(r.env.PATH,undefined);assert.equal(r.env.NODE_OPTIONS,undefined);
});
for(const file of ['node','node.exe','.\\node.exe','\\\\server\\app.exe','C:\\Phase\\app.cmd','https://host/app.exe'])test('reject nonlocal or implicit runtime '+file,()=>assert.throws(()=>policy.audioRunner(file,{})));
test('packaged metadata helper has a fixed absolute path',()=>assert.equal(policy.helperCandidate('smtc-helper.exe','C:\\Phase\\resources','ignored'),'C:\\Phase\\resources\\bin\\smtc-helper.exe'));
for(const suffix of ['app.asar','app.asar.unpacked'])test('worker can derive packaged resources from '+suffix,()=>assert.equal(policy.helperCandidate('app-audio-helper.exe',undefined,'C:\\Phase\\resources\\'+suffix+'\\src\\main'),'C:\\Phase\\resources\\bin\\app-audio-helper.exe'));
test('no development, unknown-name or UNC helper lookup',()=>{
 assert.equal(policy.helperCandidate('app-audio-helper.exe',undefined,'C:\\Repo\\src\\main'),null);
 assert.equal(policy.helperCandidate('evil.exe','C:\\Phase\\resources',''),null);
 assert.equal(policy.helperCandidate('smtc-helper.exe','\\\\server\\resources',''),null);
 assert.equal(policy.helperCandidate('smtc-helper.exe','C:\\User\\build',''),null);
});
test('missing native binary fails closed without alternatives',()=>{
 let seen=[];const fake={lstatSync(p){seen.push(p);throw Error('missing');}};
 assert.equal(policy.installedHelper('smtc-helper.exe','C:\\Phase\\resources','',fake),null);
 assert.deepEqual(seen,['C:\\Phase\\resources\\bin\\smtc-helper.exe']);
});
test('native helper symlink and non-file are rejected',()=>{
 for(const info of [{isFile:()=>true,isSymbolicLink:()=>true},{isFile:()=>false,isSymbolicLink:()=>false}])assert.equal(policy.installedHelper('smtc-helper.exe','C:\\Phase\\resources','',{lstatSync:()=>info}),null);
});
test('regular packaged helper is selected without starting it',()=>assert.equal(policy.installedHelper('smtc-helper.exe','C:\\Phase\\resources','',{lstatSync:()=>({isFile:()=>true,isSymbolicLink:()=>false})}),'C:\\Phase\\resources\\bin\\smtc-helper.exe'));
test('static runtime contracts and remediation record are consistent',()=>{
 assert.deepEqual(require('../../scripts/phase-runtime-check.cjs').inspect(path.resolve(__dirname,'../..')).failures,[]);
});
