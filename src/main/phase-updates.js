/* Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),cp=require('node:child_process');
const policy=require('./phase-update-policy'),{RestrictedFetcher}=require('./phase-update-fetcher');
function safeDir(dir){
 const absolute=path.resolve(dir);let current=path.parse(absolute).root;
 for(const part of absolute.slice(current.length).split(path.sep).filter(Boolean)){
  current=path.join(current,part);if(!fs.existsSync(current))fs.mkdirSync(current);
  const st=fs.lstatSync(current);if(st.isSymbolicLink()||!st.isDirectory())throw Error('UPDATE_UNSAFE_DIRECTORY');
 }
 return absolute;
}
function create({app,notify=()=>{},shell}){
 const release=JSON.parse(fs.readFileSync(path.join(app.getAppPath(),'config/release/release.json'),'utf8'));
 const rootPath=path.join(app.getAppPath(),'config/release/root.json');
 const rootBytes=fs.existsSync(rootPath)?fs.readFileSync(rootPath):null;
 const configured=policy.ready(release,rootBytes),current=app.getVersion();
 let state={status:configured?'idle':'disabled',current,mode:'manual',auto:false,installable:false,configured,
  message:configured?'Обновления проверяются только по вашей команде.':'Канал обновлений ещё не активирован: ожидаются подпись издателя и доверенные ключи. Загрузка и установка заблокированы.'};
 let busy=false,controller,client,fetcher,candidate,target,installer;
 const base=path.join(app.getPath('userData'),'updates');
 const set=patch=>{state={...state,...patch};notify('updates:status',{...state});return {...state};};
 const execute=async action=>{
  if(!configured)return {...state};if(busy)return {...state,ok:false,code:'UPDATE_BUSY'};
  busy=true;controller=new AbortController();try{return await action();}
  catch(e){candidate=null;target=null;installer=null;return set({status:'error',installable:false,ok:false,message:controller.signal.aborted?'Действие отменено. Текущая версия сохранена.':'Не удалось проверить обновление. Текущая версия сохранена.',details:String(e.message).slice(0,1500)});}
  finally{busy=false;}
 };
 async function verifier(file,launch=false){
  const helper=path.join(process.resourcesPath,'bin/phase-update-verifier.exe');
  if(!fs.existsSync(helper))throw Error('UPDATE_VERIFIER_MISSING');
  const sha256=target.hashes.sha256;if(!/^[a-f0-9]{64}$/.test(sha256||''))throw Error('UPDATE_HASH_REQUIRED');
  // Arguments originate only from verified metadata and fixed application paths, never renderer input.
  const args=[launch?'launch':'verify',file,sha256,String(target.length),candidate.version];
  return new Promise((resolve,reject)=>{
   const child=cp.spawn(helper,args,{shell:false,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{SystemRoot:process.env.SystemRoot,windir:process.env.windir,TEMP:app.getPath('temp'),TMP:app.getPath('temp')}});
   let output='',settled=false;const timer=setTimeout(()=>{child.kill();reject(Error('UPDATE_VERIFIER_TIMEOUT'));},90000);
   child.stdout.on('data',chunk=>{output+=chunk.toString();if(output.length>8192){child.kill();return;}
    if(launch&&output.includes('PHASE_INSTALLER_STARTED')){settled=true;clearTimeout(timer);child.unref();resolve({started:true});}
   });child.on('error',e=>{clearTimeout(timer);reject(e);});
   child.on('exit',code=>{clearTimeout(timer);if(!settled){if(code===0&&!launch)resolve({verified:true});else reject(Error('UPDATE_SIGNATURE_REJECTED: '+code));}});
  });
 }
 return {
  state:()=>({...state}),
  cancel:()=>{controller?.abort();return {...state};},
  check:()=>execute(async()=>{
   candidate=null;target=null;installer=null;
   set({status:'checking',installable:false,details:null,message:'Проверка подписанных сведений о выпуске…'});
   safeDir(base);const metadata=safeDir(path.join(base,'metadata')),staging=safeDir(path.join(base,'staging'));
   // Rebuild the root chain from the embedded pin; persisted timestamp/snapshot state
   // still enforces rollback checks. A modified cached root cannot introduce trust.
   const cachedRoot=path.join(metadata,'root.json');fs.writeFileSync(cachedRoot,rootBytes);
   const {Updater}=require('tuf-js');
   fetcher=new RestrictedFetcher(staging,controller.signal);
   client=new Updater({metadataDir:metadata,metadataBaseUrl:release.trust.metadataBaseUrl,targetDir:staging,targetBaseUrl:release.trust.targetBaseUrl,fetcher,config:{maxRootRotations:32,maxDelegations:8,rootMaxLength:256*1024,timestampMaxLength:64*1024,snapshotMaxLength:512*1024,targetsMaxLength:1024*1024,prefixTargetsWithHash:false}});
   await client.refresh();const entry=await client.getTargetInfo('phase-'+release.channel+'-windows-x64.json');
   if(!entry||entry.length>64*1024)throw Error('UPDATE_MANIFEST_MISSING');
   const manifestFile=path.join(staging,crypto.randomUUID()+'.json');await client.downloadTarget(entry,manifestFile);
   let data;try{data=JSON.parse(fs.readFileSync(manifestFile,'utf8'));}finally{fs.unlinkSync(manifestFile);}
   const semver=require('semver');
   let highest=current;const highFile=path.join(base,'highest-version.json');if(fs.existsSync(highFile))highest=JSON.parse(fs.readFileSync(highFile)).version;
   candidate=policy.manifest(data,release,current,highest,semver);
   if(candidate.version===current)return set({status:'current',message:'Установлена актуальная версия.'});
   target=await client.getTargetInfo(candidate.target);
   if(!target||target.length<1024||target.length>1024**3||!/^[a-f0-9]{64}$/.test(target.hashes.sha256||''))throw Error('UPDATE_TARGET_REJECTED');
   fs.writeFileSync(highFile,JSON.stringify({version:candidate.version}));
   return set({status:'available',version:candidate.version,notes:candidate.notes,message:'Доступна версия '+candidate.version+'. Установка начнётся только по вашей команде.'});
  }),
  download:()=>execute(async()=>{
   if(!candidate||!target)throw Error('UPDATE_CHECK_REQUIRED');
   set({status:'downloading',message:'Загрузка и проверка установщика…',installable:false});
   // The previous check's signal remains valid; cancel aborts both download and check fetchers.
   fetcher.signal=controller.signal;
   await client.refresh();const fresh=await client.getTargetInfo(candidate.target);
   if(!fresh||fresh.hashes.sha256!==target.hashes.sha256||fresh.length!==target.length)throw Error('UPDATE_TARGET_CHANGED');
   installer=path.join(base,'staging',crypto.randomUUID()+'.exe');await client.downloadTarget(target,installer);
   await verifier(installer);return set({status:'ready',installable:true,message:'Подписи и целостность проверены. Можно установить версию '+candidate.version+'.'});
  }),
  install:()=>execute(async()=>{
   if(!installer||!candidate||!state.installable)throw Error('UPDATE_DOWNLOAD_REQUIRED');
   fetcher.signal=controller.signal;await client.refresh();
   const fresh=await client.getTargetInfo(candidate.target);
   if(!fresh||fresh.hashes.sha256!==target.hashes.sha256||fresh.length!==target.length)throw Error('UPDATE_TARGET_CHANGED');
   await target.verify(fs.createReadStream(installer));await verifier(installer);
   // Data backup precedes any external installer and remains available if the user cancels it.
   const backupParent=safeDir(path.join(path.dirname(app.getPath('userData')),'Phase Visualizer Backups'));
   require('./phase-profile-copy').snapshot(app.getPath('userData'),path.join(backupParent,'before-'+candidate.version+'-'+Date.now()));
   const result=await verifier(installer,true);if(!result.started)throw Error('UPDATE_INSTALLER_NOT_STARTED');
   set({status:'installing',installable:false,message:'Установщик запущен. Настройки сохранены.'});
   setImmediate(()=>app.quit());return {...state};
  }),
  open:async()=>{await shell.openExternal('https://github.com/DMTRXEFMV/Phase-Visualizer-Windows/releases');return {...state};},
 };
}
module.exports={create,safeDir};
