/* Phase Visualizer. Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{spawnSync}=require('node:child_process');
const {inspect,validateModel,verifyBytes,allowedUrl}=require('../../scripts/phase-build-plan.cjs');
const root=path.resolve(__dirname,'../..');
const read=name=>JSON.parse(fs.readFileSync(path.join(root,name),'utf8'));
function model(){return [read('config/build-preparation/inputs.lock.json'),read('config/build-preparation/recipe.json'),read('config/build-preparation/payload.json'),read('package.json')];}
test('build preparation is consistent and makes no execution/readiness claim',()=>{
  const result=inspect(root);assert.deepEqual(result.issues,[]);assert.ok(result.staticPreparationPassed);assert.equal(result.executionReady,false);assert.equal(result.executionAuthorized,false);assert.equal(result.pinnedExternalInputs,16);assert.equal(result.pnpmToolFiles,451);
});
test('unhashed, mirrored and floating build inputs are rejected',()=>{
  for(const mutate of [m=>m[0].inputs[0].digest.value=null,m=>m[0].inputs[0].url='https://evil.example/electron.zip',m=>m[0].inputs[0].version='latest',m=>m[0].executionAuthorized=true,m=>m[0].inputs.push({...m[0].inputs[0]})]){const m=model();mutate(m);assert.ok(validateModel(...m).length);}
  for(const u of ['http://github.com/electron/electron/releases/download/v43/file.zip','file:///C:/node.exe','https://user:password@github.com/electron/electron/releases/download/v43/file.zip','https://github.com/other/repository/releases/download/v1/file.zip'])assert.equal(allowedUrl(u),false);
});
test('the audio native closure includes both DLLs, not just the addon',()=>{
  const m=model();m[0].inputs.find(x=>x.id==='audify-win-x64-napi10').members.pop();assert.ok(validateModel(...m).some(x=>/payload/.test(x)));
  const a=model();a[2].required=a[2].required.filter(x=>!x.endsWith('opus.dll'));assert.ok(validateModel(...a).some(x=>x.includes('opus.dll')));
});
test('offline constraints, ordered steps and no implicit native restore are enforced',()=>{
  for(const mutate of [m=>m[1].commands.find(x=>x.id==='install-offline').args.splice(2,1),m=>m[1].commands.find(x=>x.id==='native-publish').args=m[1].commands.find(x=>x.id==='native-publish').args.filter(x=>x!=='--no-restore'),m=>m[1].commands[0].after=['not-prepared'],m=>m[1].shell=true]){const m=model();mutate(m);assert.ok(validateModel(...m).length);}
});
test('an unsigned internal profile cannot become installer or publication',()=>{
  for(const mutate of [m=>m[2].internal.target='nsis',m=>m[2].internal.installerAllowed=true,m=>m[2].internal.publish='always',m=>m[3].build.forceCodeSigning=false]){const m=model();mutate(m);assert.ok(validateModel(...m).length);}
});
test('artifact digests verify bytes for SHA256 and SHA512, independently of filename',()=>{
  const bytes=Buffer.from('Phase pinned input');for(const [algorithm,encoding]of [['sha256','hex'],['sha512','base64']]){const input={digest:{algorithm,encoding,value:crypto.createHash(algorithm).update(bytes).digest(encoding)}};assert.ok(verifyBytes(input,bytes));assert.throws(()=>verifyBytes(input,Buffer.from('changed')),/MISMATCH/);}
});
test('prepared native projects retain original capture/COM/single-file settings as data',()=>{
  for(const f of ['native/smtc-helper/SmtcHelper.csproj','native/app-audio-helper/AppAudioHelper.csproj']){const text=fs.readFileSync(path.join(root,f),'utf8');assert.ok(text.includes('net8.0-windows10.0.19041.0'));assert.ok(text.includes('<PublishSingleFile>true</PublishSingleFile>'));assert.ok(text.includes('<SelfContained>true</SelfContained>'));}
  assert.ok(fs.readFileSync(path.join(root,'native/app-audio-helper/AppAudioHelper.csproj'),'utf8').includes('<BuiltInComInteropSupport>true</BuiltInComInteropSupport>'));
});
test('all direct legacy tools and foreign-code probes stop at the own Phase guard',()=>{
  for(const file of ['scripts/prepare-smtc.js','scripts/prepare-app-audio.js','scripts/rebuild-audify.js','scripts/gen-icons.js','scripts/phase-build-probes.cjs','scripts/phase-windows-icons.cjs']){const p=spawnSync(process.execPath,[file],{cwd:root,encoding:'utf8',windowsHide:true,timeout:5000,env:{...process.env,PHASE_ALLOW_UNREVIEWED:'1'}});assert.equal(p.error,undefined);assert.equal(p.status,1,file);assert.match(p.stderr,/заблокированы/);}
});
test('the preparation CLI has no execution or download mode',()=>{
  const result=spawnSync(process.execPath,['scripts/phase-build-plan.cjs','--execute'],{cwd:root,encoding:'utf8',windowsHide:true,timeout:5000});assert.equal(result.status,1);assert.match(result.stderr,/forbidden/);
  const text=fs.readFileSync(path.join(root,'scripts/phase-build-plan.cjs'),'utf8');assert.ok(!/require\(['"](?:node:)?child_process['"]\)|\bfetch\(/.test(text));
});
