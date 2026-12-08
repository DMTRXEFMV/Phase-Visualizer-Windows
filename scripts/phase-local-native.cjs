/* Phase Visualizer. Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const root=path.resolve(__dirname,'..');
function main(){
  const scope=JSON.parse(fs.readFileSync(path.join(root,'config/stage-6/execution-scope.json')));
  if(!scope.authorization.mainPcExecution)throw Error('Ordinary local execution is not authorized');
  const b=path.resolve(process.argv[2]||'');if(!process.argv[2]||!b.startsWith(path.join(root,'.phase-build')+path.sep))throw Error('Unexpected build root');
  const env=JSON.parse(fs.readFileSync(path.join(b,'build-env.json'))),s=env.PHASE_SOURCE_ROOT||path.join(b,'source'),lock=JSON.parse(fs.readFileSync(path.join(root,'config/build-preparation/inputs.lock.json')));
  Object.assign(env,{DOTNET_GENERATE_ASPNET_CERTIFICATE:'false',DOTNET_ADD_GLOBAL_TOOLS_TO_PATH:'false',DOTNET_NOLOGO:'1'});
  const dotnet=path.join(env.DOTNET_ROOT,'dotnet.exe');
  function run(exe,args,id){
    console.log('Running '+id);const r=cp.spawnSync(exe,args,{cwd:s,env,encoding:'utf8',windowsHide:true,maxBuffer:16*1024**2,timeout:240000});
    fs.writeFileSync(path.join(b,id+'.log'),(r.stdout||'')+(r.stderr||''));
    if(r.status!==0)throw Error(id+' failed: '+((r.stdout||'')+(r.stderr||'')).slice(-2200));console.log(id+' passed');
  }
  for(const input of lock.inputs.filter(x=>x.scope==='native-restore')){
    const file=path.join(b,'inputs',input.id);require('./phase-build-plan.cjs').verifyBytes(input,fs.readFileSync(file));
    run(dotnet,['nuget','verify',file,'--all','--certificate-fingerprint','566A31882BE208BE4422F7CFD66ED09F5D4524A5994F50CCC8B05EC0528C1353','--certificate-fingerprint','9A1B131BEE0605433056A4EA3815478A8E177961A968C6C0027C1093D1FEB630'],input.id+'-signature');
  }
  for(const [dir,project] of [['smtc-helper','SmtcHelper.csproj'],['app-audio-helper','AppAudioHelper.csproj']]){
    const nativeRoot=env.PHASE_NATIVE_ROOT || path.join(s,'native');
    const p=path.join(nativeRoot,dir,project),config=path.join(nativeRoot,'nuget.offline.config');
    run(dotnet,['restore',p,'--configfile',config,'--packages',env.NUGET_PACKAGES,'--runtime','win-x64','--use-lock-file','-p:RestoreLockedMode=false','-p:NuGetAudit=false','--disable-parallel'],dir+'-bootstrap');
    const graph=JSON.parse(fs.readFileSync(path.join(nativeRoot,dir,'packages.lock.json')));
    for(const group of Object.values(graph.dependencies))for(const [id,pkg]of Object.entries(group)){
      const pin=lock.inputs.find(x=>x.id==='nuget-'+id.toLowerCase());
      if(!pin||pkg.resolved!==pin.version)throw Error('Unexpected NuGet graph: '+id+' '+pkg.resolved);
    }
    const assets=JSON.parse(fs.readFileSync(path.join(nativeRoot,dir,'obj/project.assets.json')));
    for(const fw of Object.values(assets.project.frameworks))for(const item of fw.downloadDependencies||[]){
      const pin=lock.inputs.find(x=>x.id==='nuget-'+item.name.toLowerCase());
      if(!pin||item.version!==`[${pin.version}, ${pin.version}]`)throw Error('Unexpected targeting/runtime pack: '+item.name+' '+item.version);
    }
    run(dotnet,['restore',p,'--configfile',config,'--packages',env.NUGET_PACKAGES,'--runtime','win-x64','--locked-mode','-p:NuGetAudit=false','--disable-parallel'],dir+'-locked');
    run(dotnet,['publish',p,'--configuration','Release','--runtime','win-x64','--self-contained','true','--no-restore','-p:UseSharedCompilation=false','-p:Deterministic=true','-p:ContinuousIntegrationBuild=true','-p:PublishReadyToRun=false'],dir+'-publish');
    const published=path.join(nativeRoot,dir,'bin/Release/net8.0-windows10.0.19041.0/win-x64/publish');
    const expected=path.join(s,'native',dir,'bin/Release/net8.0-windows10.0.19041.0/win-x64/publish');
    for(const file of fs.readdirSync(published))if(file!==dir+'.exe'&&!file.endsWith('.pdb'))throw Error('Unexpected native sidecar: '+file);
    fs.mkdirSync(expected,{recursive:true});fs.cpSync(published,expected,{recursive:true});
  }
  run(process.execPath,['scripts/phase-build-probes.cjs',path.join(s,'.phase-build/probe-fixtures')],'compatibility-probes');
  run(process.execPath,['scripts/phase-windows-icons.cjs'],'icons');
}
if(require.main===module)try{main();}catch(e){console.error(e.message);process.exitCode=1;}
