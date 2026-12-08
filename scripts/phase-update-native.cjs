/* Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const root=path.resolve(__dirname,'..'),b=path.resolve(process.argv[2]||'');
if(!b.startsWith(path.join(root,'.phase-build')+path.sep)||!require('../config/release/release.json').authorization.installerAndUpdater)throw Error('Explicit authorized build required');
const env=JSON.parse(fs.readFileSync(path.join(b,'build-env.json'))),native=env.PHASE_NATIVE_ROOT,project=path.join(native,'update-verifier/UpdateVerifier.csproj');
fs.cpSync(path.join(root,'native/update-verifier'),path.dirname(project),{recursive:true});
const dotnet=path.join(env.DOTNET_ROOT,'dotnet.exe');
const run=(name,args)=>{const r=cp.spawnSync(dotnet,args,{cwd:native,env,windowsHide:true,encoding:'utf8',timeout:240000,maxBuffer:8*1024**2});fs.writeFileSync(path.join(b,name+'.log'),(r.stdout||'')+(r.stderr||''));if(r.status!==0)throw Error(((r.stdout||'')+(r.stderr||'')).slice(-3000));console.log(name+' passed');};
run('update-verifier-restore',['restore',project,'--configfile',path.join(native,'nuget.offline.config'),'--packages',env.NUGET_PACKAGES,'--runtime','win-x64','--use-lock-file','-p:RestoreLockedMode=false','-p:NuGetAudit=false','--disable-parallel']);
const lock=require('../config/build-preparation/inputs.lock.json'),assets=JSON.parse(fs.readFileSync(path.join(path.dirname(project),'obj/project.assets.json')));
for(const fw of Object.values(assets.project.frameworks))for(const item of fw.downloadDependencies||[]){const pin=lock.inputs.find(x=>x.id==='nuget-'+item.name.toLowerCase());if(!pin||item.version!==`[${pin.version}, ${pin.version}]`)throw Error('Unpinned native input: '+item.name);}
const output=path.join(env.PHASE_SOURCE_ROOT,'native/update-verifier/publish');
run('update-verifier-publish',['publish',project,'-c','Release','-r','win-x64','--self-contained','true','--no-restore','-p:UseSharedCompilation=false','-p:Deterministic=true','-p:PublishReadyToRun=false','--output',output]);
console.log(output);
