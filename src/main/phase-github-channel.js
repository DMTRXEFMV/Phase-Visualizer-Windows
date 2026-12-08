/* Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {Updater}=require('tuf-js'),semver=require('semver');
const {RestrictedFetcher}=require('./phase-update-fetcher');
const remote='https://github.com/DMTRXEFMV/Phase-Visualizer-Windows/releases/latest/download/';
const rootBytes=()=>fs.readFileSync(path.resolve(__dirname,'../../config/release/github-root.json'));
function target(client,name,min,max){
  return client.getTargetInfo(name).then(t=>{
    if(!t||!Number.isSafeInteger(t.length)||t.length<min||t.length>max||!/^[a-f0-9]{64}$/.test(t.hashes.sha256||''))throw Error('Недопустимый пакет выпуска.');
    return t;
  });
}
async function inspect(dir,current,signal) {
  fs.mkdirSync(dir,{recursive:true});
  // Start each verification with the root from the running, trusted application.
  fs.writeFileSync(path.join(dir,'root.json'),rootBytes());
  const client=new Updater({metadataDir:dir,metadataBaseUrl:remote,targetBaseUrl:remote,targetDir:dir,fetcher:new RestrictedFetcher(dir,signal),config:{prefixTargetsWithHash:false,maxRootRotations:16,maxDelegations:4,rootMaxLength:262144,timestampMaxLength:65536,snapshotMaxLength:262144,targetsMaxLength:524288}});
  await client.refresh();
  const desc=await target(client,'release.txt',32,8192);
  const temp=fs.mkdtempSync(path.join(dir,'read-'));
  let raw;
  try{const file=path.join(temp,'release.txt');await client.downloadTarget(desc,file);raw=fs.readFileSync(file);}finally{fs.rmSync(temp,{recursive:true,force:true});}
  const [product,runtime,version,hash,length,expiry,notes,...extra]=raw.toString('utf8').trimEnd().split('\n');
  if(product!=='Phase Visualizer Local'||runtime!=='phase-win-x64-electron43-r16'||!/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(version)||!semver.valid(version)||semver.lt(version,current)||!/^\d{4}-\d{2}-\d{2}$/.test(expiry)||!(Date.parse(expiry)>Date.now())||!notes||extra.length)throw Error('Версия или срок действия выпуска не подходят.');
  const archive=await target(client,version+'.asar',1024,128*1024*1024);
  if(archive.length!==Number(length)||archive.hashes.sha256!==hash.toLowerCase())throw Error('Описание и архив относятся к разным выпускам.');
  const signature=await target(client,'release.sig',64,1024);
  return {version,notes,identity:desc.hashes.sha256,async stage(feed){
    const temp=fs.mkdtempSync(path.join(feed,'.download-'));
    try{
      await client.downloadTarget(archive,path.join(temp,archive.path));
      await client.downloadTarget(signature,path.join(temp,'release.sig'));
      fs.writeFileSync(path.join(temp,'release.txt'),raw,{flag:'wx'});
      for(const name of [archive.path,'release.sig','release.txt'])fs.renameSync(path.join(temp,name),path.join(feed,name));
    }finally{fs.rmSync(temp,{recursive:true,force:true});}
  }};
}
module.exports={inspect};
