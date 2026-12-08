/* Phase Visualizer. Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
// Explicit local-test preparation. Root launch/release/native guards are never edited.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),crypto=require('node:crypto'),zlib=require('node:zlib');
const root=path.resolve(__dirname,'..'),scope=JSON.parse(fs.readFileSync(path.join(root,'config/stage-6/execution-scope.json')));
if(!scope.authorization.mainPcExecution)throw Error('Ordinary local execution is not authorized');
const b=path.resolve(process.argv[2]||''),mode=process.argv[3];
if(!process.argv[2]||!b.startsWith(path.join(root,'.phase-build')+path.sep)||!['init','configure','collect','payload'].includes(mode))throw Error('Usage: phase-local-prepare.cjs <project .phase-build directory> init|configure|collect|payload');
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const hash=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const lock=read(path.join(root,'config/build-preparation/inputs.lock.json'));
const toolRoot=path.dirname(path.dirname(process.execPath)),pnpm=path.join(toolRoot,'node_modules/pnpm/bin/pnpm.cjs');
if(hash(process.execPath)!==lock.tools.node.sha256||hash(pnpm)!==lock.tools.pnpm.entrySha256)throw Error('Trusted tool receipt mismatch');
const parent=path.join(process.env.LOCALAPPDATA,'PhaseVisualizerBuild');
let source=path.join(parent,'20261027-source');const native=path.join(parent,'20261027-native');
const envFile=path.join(b,'build-env.json');
function runPnpm(args,env){const r=cp.spawnSync(process.execPath,[pnpm,...args],{cwd:source,env,encoding:'utf8',windowsHide:true,maxBuffer:32*1024**2});if(r.status!==0)throw Error(r.stderr||r.stdout);return r.stdout;}
async function main(){
  if(mode==='init'){
    if(fs.existsSync(source))throw Error('Test source already exists; choose a clean reviewed build location');
    fs.mkdirSync(b,{recursive:true});fs.mkdirSync(source,{recursive:true});
    const names=cp.execFileSync('git',['ls-files','-z'],{cwd:root,encoding:'utf8'}).split('\0').filter(Boolean);
    const receipt=[];
    for(const name of names){const from=path.resolve(root,name),to=path.resolve(source,name);if(!from.startsWith(root+path.sep)||!to.startsWith(source+path.sep)||!fs.lstatSync(from).isFile())throw Error('Unexpected source entry');fs.mkdirSync(path.dirname(to),{recursive:true});fs.copyFileSync(from,to);receipt.push({path:name,sha256:hash(to)});}
    const env={};for(const [k,v]of Object.entries(process.env))if(['SYSTEMROOT','WINDIR','SYSTEMDRIVE','TEMP','TMP','COMSPEC','USERPROFILE','LOCALAPPDATA','APPDATA','PROGRAMFILES','PROGRAMFILES(X86)','PROGRAMW6432','PROGRAMDATA','COMMONPROGRAMFILES','COMMONPROGRAMFILES(X86)'].includes(k.toUpperCase()))env[k]=v;
    const npmrc=path.join(b,'empty.npmrc');fs.writeFileSync(npmrc,'ignore-scripts=true\nregistry=https://registry.npmjs.org/\n');
    Object.assign(env,{PATH:'',CI:'1',NPM_CONFIG_USERCONFIG:npmrc,NPM_CONFIG_GLOBALCONFIG:npmrc,npm_config_ignore_scripts:'true',ELECTRON_SKIP_BINARY_DOWNLOAD:'1',SHARP_IGNORE_GLOBAL_LIBVIPS:'1',DOTNET_GENERATE_ASPNET_CERTIFICATE:'false',DOTNET_ADD_GLOBAL_TOOLS_TO_PATH:'false',DOTNET_CLI_TELEMETRY_OPTOUT:'1',DOTNET_SKIP_FIRST_TIME_EXPERIENCE:'1',DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE:'true',DOTNET_MULTILEVEL_LOOKUP:'0',DOTNET_NOLOGO:'1',MSBUILDDISABLENODEREUSE:'1',DOTNET_ROOT:path.join(parent,'20261027-sdk'),DOTNET_CLI_HOME:path.join(b,'dotnet-home'),NUGET_PACKAGES:path.join(parent,'20261027-nuget'),NUGET_HTTP_CACHE_PATH:path.join(b,'nuget-http-cache'),ELECTRON_BUILDER_CACHE:path.join(b,'builder-cache'),CSC_IDENTITY_AUTO_DISCOVERY:'false',PHASE_SOURCE_ROOT:source,PHASE_NATIVE_ROOT:native,PHASE_PNPM_CLI:pnpm});
    fs.writeFileSync(envFile,JSON.stringify(env,null,2));fs.writeFileSync(path.join(b,'source-receipt.json'),JSON.stringify({files:receipt,baseCommit:cp.execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim()},null,2));
    console.log(runPnpm(['fetch','--frozen-lockfile','--ignore-scripts','--ignore-pnpmfile','--store-dir',path.join(b,'pnpm-store')],env));
    console.log(runPnpm(['install','--offline','--frozen-lockfile','--ignore-scripts','--ignore-pnpmfile','--store-dir',path.join(b,'pnpm-store')],env));
    return;
  }
  const env=read(envFile);
  source=env.PHASE_SOURCE_ROOT||source;
  if(mode==='configure'){
    if(fs.existsSync(native))throw Error('Native test copy already exists');
    fs.cpSync(path.join(source,'native'),native,{recursive:true,filter:p=>!/(?:^|[\\/])(?:bin|obj)(?:[\\/]|$)/.test(p)});
    for(const file of ['Directory.Build.props','Directory.Build.targets'])fs.copyFileSync(path.join(root,'config/stage-6',file),path.join(native,file));
    const feed=path.join(b,'nuget-feed');fs.mkdirSync(feed,{recursive:true});
    for(const input of lock.inputs.filter(x=>x.scope==='native-restore')){const file=path.join(b,'inputs',input.id);require('./phase-build-plan.cjs').verifyBytes(input,fs.readFileSync(file));fs.copyFileSync(file,path.join(feed,new URL(input.url).pathname.split('/').pop()));}
    const xml=fs.readFileSync(path.join(root,'config/stage-6/nuget.offline.template.config'),'utf8').replace('${feed}',()=>feed.replaceAll('&','&amp;').replaceAll('"','&quot;'));
    fs.writeFileSync(path.join(native,'nuget.offline.config'),xml);
    for(const file of ['phase-build-probes.cjs','phase-windows-icons.cjs']){const dest=path.join(source,'scripts',file);fs.writeFileSync(dest,fs.readFileSync(dest,'utf8').replace("require('./phase-development-gate.cjs');",'// Explicit user-authorized local test COPY.'));}
    return;
  }
  if(mode==='collect'){
    const data={version:runPnpm(['--version'],env),config:runPnpm(['config','list'],env),list:runPnpm(['list','--prod','--json','--depth','Infinity','--silent','--loglevel=error'],env)};
    JSON.parse(data.list);const dest=path.join(b,'collector-inputs.json');fs.writeFileSync(dest,JSON.stringify(data));env.PHASE_COLLECTOR_INPUTS=dest;fs.writeFileSync(envFile,JSON.stringify(env,null,2));return;
  }
  const tar=require(path.join(source,'node_modules/tar'));
  const audify=fs.realpathSync(path.join(source,'node_modules/audify')),input=lock.inputs.find(x=>x.id==='audify-win-x64-napi10');
  require('./phase-build-plan.cjs').verifyBytes(input,fs.readFileSync(path.join(b,'inputs',input.id)));
  await tar.x({file:path.join(b,'inputs',input.id),cwd:audify,strict:true});
  for(const member of input.members)if(hash(path.join(audify,member.name))!==member.sha256)throw Error('Audify member mismatch');
  const ff=fs.realpathSync(path.join(source,'node_modules/ffmpeg-static')),exe=zlib.gunzipSync(fs.readFileSync(path.join(b,'inputs/ffmpeg-ffmpeg-win32-x64.gz')),{maxOutputLength:256*1024**2});
  require('./phase-build-plan.cjs').verifyBytes(lock.inputs.find(x=>x.id==='ffmpeg-ffmpeg-win32-x64'),exe);fs.writeFileSync(path.join(ff,'ffmpeg.exe'),exe);
  for(const name of ['README','LICENSE'])fs.copyFileSync(path.join(b,'inputs/ffmpeg-win32-x64.'+name),path.join(ff,'ffmpeg.exe.'+name));
  const seven=path.join(b,'7zip');if(!fs.existsSync(seven)){fs.mkdirSync(seven);await tar.x({file:path.join(b,'inputs/7zip'),cwd:seven,strict:true});}
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
