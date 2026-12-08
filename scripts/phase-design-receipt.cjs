/* Phase Visualizer. Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{createRequire}=require('node:module');
const root=path.resolve(__dirname,'..'),source=path.resolve(process.argv[2]||''),output=path.resolve(process.argv[3]||'');
if(process.argv.length<4||process.argv.length>5)throw Error('Usage: phase-design-receipt <prepared-source> <win-unpacked> [--revision14|--revision15]');
const revision14=process.argv[4]==='--revision14';
const revision15=process.argv[4]==='--revision15';
const revision16=process.argv[4]==='--revision16';
if(process.argv[4]&&!revision14&&!revision15&&!revision16)throw Error('Unknown receipt revision');
const asar=createRequire(path.join(source,'package.json'))('@electron/asar'),archive=path.join(output,'resources/app.asar');
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const files=[];function walk(dir){for(const e of fs.readdirSync(path.join(root,dir),{withFileTypes:true})){const rel=dir+'/'+e.name;if(e.isDirectory())walk(rel);else files.push(rel);}}
walk('src');walk('assets/phase');
const matches=[],mismatches=[];
for(const file of files){try{const actual=hash(asar.extractFile(archive,path.normalize(file))),expected=hash(fs.readFileSync(path.join(root,file)));if(actual!==expected)mismatches.push(file);else matches.push({path:file,sha256:actual});}catch(e){mismatches.push({path:file,error:e.message});}}
const baseline=JSON.parse(fs.readFileSync(path.join(root,'docs/architecture/protected-core.json')));
const approved=new Map(JSON.parse(fs.readFileSync(path.join(root,'docs/development/integration-removal.json'))).approvedProtectedEdits.map(x=>[x.path,x.afterGitBlobSha1]));
const protectedFailures=[];for(const file of baseline.files){const b=fs.readFileSync(path.join(root,file.path)),git=crypto.createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex');if(git!==(approved.get(file.path)||file.gitBlobSha1))protectedFailures.push(file.path);}
const receipt={date:new Date().toISOString(),sourceBaseline:'88c5d45f8bb19533a9d3255c56d979ee40fe38be',matchedFiles:matches.length,mismatches,protectedFiles:baseline.files.length,protectedFailures,protectedEditsThisDesign:['src/shared/presets-shaders.js'],protectedEditReason:'Revision 1.3 adds two local GLSL presets; every existing shader definition is hash-checked. Audio and output rendering pipeline unchanged.',files:matches,artifacts:{asarSha256:hash(fs.readFileSync(archive)),exeSha256:hash(fs.readFileSync(path.join(output,revision16?'Phase Visualizer Preview.exe':'Phase Visualizer Test.exe')))}};
if(revision14)Object.assign(receipt,{sourceBaseline:'3c9aed41987f1c668fb918554aaff2d727d2189b',protectedEditsThisDesign:['src/shared/defaults.js','src/shared/presets-shaders.js','src/visualizer/modes/shaderhost.js'],protectedEditReason:'Revision 1.4: PHASE default text; compatible NMS scene components; shader background uses the compositor size once. Original shader definitions remain hash-checked.'});
if(revision15)Object.assign(receipt,{sourceBaseline:'abf7aeaafd3cdbe2707fefb8e55f7ac15d46836c',protectedEditsThisDesign:baseline.files.map(x=>x.path),protectedEditReason:'Revision 1.5: English source comments and captions. Prior shader algorithms are token-checked; only Phase Flowing Light and NMS speed bounds intentionally change. See english-source-proof.json and the revision report.'});
if(revision16)Object.assign(receipt,{sourceBaseline:'2a0dea9bfe7c79ea3aad6e9d5c4b98a36b456482',protectedEditsThisDesign:baseline.files.filter(x=>approved.has(x.path)).map(x=>x.path),protectedEditReason:'Revision 1.6: bounded export transport, Now Playing timing and English source comments; existing GPU shader algorithms retained. See RESULT-1.6.md for runtime evidence and production release gates.'});
const receiptDir=path.join(root,revision16?'docs/design/validation-1.6':revision15?'docs/design/validation-1.5':revision14?'docs/design/validation-1.4':'docs/design/validation');
fs.mkdirSync(receiptDir,{recursive:true});
fs.writeFileSync(path.join(receiptDir,'package-receipt.json'),JSON.stringify(receipt,null,2)+'\n');
console.log(JSON.stringify({matched:matches.length,mismatches,protectedFiles:baseline.files.length,protectedFailures}));
if(mismatches.length||protectedFailures.length)process.exitCode=1;
