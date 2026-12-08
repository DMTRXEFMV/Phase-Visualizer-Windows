/* Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
// Run on the publisher's Windows machine. The repository receives only public keys.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),cp=require('node:child_process');
const {canonicalize}=require('@tufjs/canonical-json');
const root=path.resolve(__dirname,'..'),cfg=path.join(root,'config/release/github-root.json');
const store=path.join(process.env.LOCALAPPDATA,'DMTRXEFMV Signing','Phase-Windows');
const pwsh=process.env.PHASE_PWSH;
if(!pwsh||!path.isAbsolute(pwsh))throw Error('Set PHASE_PWSH to an absolute PowerShell 7 executable');
function protect(data,encrypt){
  const method=encrypt?'Protect':'Unprotect';
  const cmd="$ErrorActionPreference='Stop'; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd()); [Console]::Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::"+method+"($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)))";
  return Buffer.from(cp.execFileSync(pwsh,['-NoProfile','-NonInteractive','-Command',cmd],{input:data.toString('base64'),windowsHide:true,stdio:['pipe','pipe','inherit']}).toString(),'base64');
}
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const expires=days=>new Date(Date.now()+days*86400000).toISOString();
function envelope(signed,ids){
  const bytes=Buffer.from(canonicalize(signed));
  const signatures=ids.map(keyid=>{
    const der=protect(fs.readFileSync(path.join(store,keyid+'.dpapi')),false);
    try{return {keyid,sig:crypto.sign(null,bytes,crypto.createPrivateKey({key:der,format:'der',type:'pkcs8'})).toString('hex')};}
    finally{der.fill(0);}
  });
  return Buffer.from(JSON.stringify({signed,signatures})+'\n');
}
if(process.argv[2]==='init'){
  if(fs.existsSync(cfg)||fs.existsSync(store))throw Error('Root or key directory already exists');
  fs.mkdirSync(store,{recursive:true});
  const keys={},roles={};
  for(const name of ['root','targets','snapshot','timestamp']){
    const threshold=name==='root'?2:1,keyids=[];
    for(let i=0;i<threshold;i++){
      const pair=crypto.generateKeyPairSync('ed25519'),value={keytype:'ed25519',scheme:'ed25519',keyval:{public:pair.publicKey.export({format:'der',type:'spki'}).subarray(-32).toString('hex')}};
      const id=sha(canonicalize(value)),der=pair.privateKey.export({format:'der',type:'pkcs8'});
      try{fs.writeFileSync(path.join(store,id+'.dpapi'),protect(der,true),{flag:'wx'});}finally{der.fill(0);}
      keys[id]=value;keyids.push(id);
    }
    roles[name]={keyids,threshold};
  }
  fs.writeFileSync(cfg,envelope({_type:'root',spec_version:'1.0.31',version:1,expires:expires(730),consistent_snapshot:false,keys,roles},roles.root.keyids),{flag:'wx'});
}else if(process.argv[2]==='sign'){
  const dir=path.resolve(process.argv[3]),version=require('../package.json').version;
  const roles=JSON.parse(fs.readFileSync(cfg)).signed.roles;
  const serial=Math.floor(Date.now()/1000),targets={};
  const info=b=>({length:b.length,hashes:{sha256:sha(b)}});
  for(const name of ['release.txt','release.sig',version+'.asar'])targets[name]=info(fs.readFileSync(path.join(dir,name)));
  const save=(role,days,extra)=>{
    const bytes=envelope({_type:role,spec_version:'1.0.31',version:serial,expires:expires(days),...extra},roles[role].keyids);
    fs.writeFileSync(path.join(dir,role+'.json'),bytes);
    return {version:serial,...info(bytes)};
  };
  const t=save('targets',90,{targets}),s=save('snapshot',90,{meta:{'targets.json':t}});
  save('timestamp',30,{meta:{'snapshot.json':s}});
}else throw Error('Expected init or sign <release directory>');
