/* Phase Visualizer. Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
// Unconditional. Removing this line requires the stage-6 execution authorization
// and a reviewed isolated-copy change. No environment-variable bypass exists.
require('./phase-development-gate.cjs');

// Prepared compatibility probes below are NOT EXECUTED during stage 4.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const root=path.resolve(__dirname,'..'),allowed=path.join(root,'.phase-build','probe-fixtures');
if(!process.argv[2]||path.resolve(process.argv[2])!==allowed)throw Error('Unexpected probe directory');
fs.mkdirSync(allowed,{recursive:true});
const work=fs.mkdtempSync(path.join(allowed,'run-'));
function version(name,expected){assert.equal(JSON.parse(fs.readFileSync(path.join(root,'node_modules',name,'package.json'),'utf8')).version,expected);}
async function main(){
  version('tar','7.5.22');version('@electron/asar','3.4.1');version('sharp','0.35.5');
  const tar=require('tar'),asar=require('@electron/asar'),sharp=require('sharp');
  const source=path.join(work,'source'),out=path.join(work,'extracted');fs.mkdirSync(source);fs.mkdirSync(out);
  fs.writeFileSync(path.join(source,'marker.txt'),'Phase fixture — Русский');
  fs.writeFileSync(path.join(source,'payload.bin'),Buffer.from([0,1,2,3]));
  const archive=path.join(work,'fixture.tar.gz');await tar.c({cwd:source,file:archive,gzip:true},['marker.txt','payload.bin']);
  const names=[];await tar.t({file:archive,onentry:entry=>names.push(entry.path)});assert.deepEqual(names.sort(),['marker.txt','payload.bin']);
  await tar.x({cwd:out,file:archive});assert.deepEqual(fs.readFileSync(path.join(out,'payload.bin')),Buffer.from([0,1,2,3]));
  const app=path.join(work,'fixture.asar');await asar.createPackageWithOptions(source,app,{unpack:'*.bin'});
  assert.ok(asar.listPackage(app).some(n=>n.endsWith('marker.txt')));assert.equal(asar.extractFile(app,'marker.txt').toString(),'Phase fixture — Русский');
  assert.ok(fs.existsSync(app+'.unpacked/payload.bin'));
  const png=await sharp({create:{width:1,height:1,channels:4,background:{r:0,g:0,b:0,alpha:1}}}).png().toBuffer();
  assert.equal(png.readUInt32BE(16),1);assert.equal(png.readUInt32BE(20),1);
  fs.writeFileSync(path.join(work,'probe-result.json'),JSON.stringify({passed:['tar create/list/extract','asar pack/unpack/read','sharp win32 native PNG'],sha256:crypto.createHash('sha256').update(png).digest('hex'),audioAndGpu:'not tested by this probe'},null,2));
}
main().catch(error=>{process.stderr.write(error.message+'\n');process.exitCode=1;});
