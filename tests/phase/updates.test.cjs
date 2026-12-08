/* Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const policy=require('../../src/main/phase-update-policy'),release=require('../../config/release/release.json');
const semver=require('semver'),{Updater}=require('tuf-js'),m=require('@tufjs/models');
const {Role}=require('@tufjs/models/dist/role');
test('update URLs are confined to exact GitHub release namespace and its redirect CDN',()=>{
 assert.equal(policy.urlAllowed(release.trust.metadataBaseUrl),true);
 for(const url of ['http://github.com/DMTRXEFMV/Phase-Visualizer-Windows/releases/download/x','https://github.com.evil.test/DMTRXEFMV/Phase-Visualizer-Windows/releases/download/x','https://github.com/other/repo/releases/download/a','https://user@github.com/DMTRXEFMV/Phase-Visualizer-Windows/releases/download/a','file:///C:/evil.exe','https://release-assets.githubusercontent.com/a'])assert.equal(policy.urlAllowed(url),false,url);
 assert.equal(policy.urlAllowed('https://release-assets.githubusercontent.com/a?token=sample',true),true);
 assert.equal(policy.urlAllowed('https://evil.test/a',true),false);
});
test('unconfigured production trust rejects all operations before network or process execution',async()=>{
 const root=path.resolve(__dirname,'../..');let notifications=0;
 const updater=require('../../src/main/phase-updates').create({app:{getAppPath:()=>root,getVersion:()=>release.version,getPath:()=>os.tmpdir()},notify:()=>notifications++,shell:{openExternal(){throw Error('Unexpected external action');}}});
 for(const action of ['state','check','download','install']){const r=await updater[action]();assert.equal(r.configured,false);assert.equal(r.installable,false);assert.equal(r.status,'disabled');}
 assert.equal(notifications,0);assert.equal(policy.ready(release,Buffer.from('{}')),false);
});
test('release policy rejects other products, channels, architectures, rollback and arbitrary target paths',()=>{
 const next=semver.inc(release.version,'patch')+'-beta.';
 const version=next+'2';
 const good={schema:1,appId:release.appId,channel:'beta',architecture:'x64',version,notes:'Test',target:'v'+version+'/Phase-Visualizer-'+version+'-windows-x64-setup.exe'};
 assert.equal(policy.manifest(good,release,release.version,release.version,semver).version,good.version);
 for(const patch of [{appId:'other'},{channel:'stable'},{architecture:'arm64'},{target:'../evil.exe'},{target:'https://evil.test/a.exe'},{version:'0.0.1'},{notes:'x'.repeat(12001)}])assert.throws(()=>policy.manifest({...good,...patch},release,release.version,release.version,semver));
 assert.throws(()=>policy.manifest(good,release,release.version,next+'3',semver));
});
function fixture(){
 const {publicKey,privateKey}=crypto.generateKeyPairSync('ed25519'),keyID='fixture-key';
 const key=new m.Key({keyID,keyType:'ed25519',scheme:'ed25519',keyVal:{public:publicKey.export({type:'spki',format:'der'}).subarray(-32).toString('hex')}});
 const future=new Date(Date.now()+3600000).toISOString(),roles=Object.fromEntries(['root','timestamp','snapshot','targets'].map(r=>[r,new Role({keyIDs:[keyID],threshold:1})]));
 const sign=signed=>{const meta=new m.Metadata(signed);meta.sign(bytes=>new m.Signature({keyID,sig:crypto.sign(null,bytes,privateKey).toString('hex')}));return Buffer.from(JSON.stringify(meta.toJSON()));};
 const root=sign(new m.Root({expires:future,version:1,keys:{[keyID]:key},roles,consistentSnapshot:false}));
 let files;
 function releaseFiles(version=1,expires=future){
  const payload=Buffer.from('authentic fixture payload '+version),hash=crypto.createHash('sha256').update(payload).digest('hex');
  const targets=sign(new m.Targets({version,expires:future,targets:{'setup.exe':new m.TargetFile({path:'setup.exe',length:payload.length,hashes:{sha256:hash}})}}));
  const descriptor=bytes=>new m.MetaFile({version,length:bytes.length,hashes:{sha256:crypto.createHash('sha256').update(bytes).digest('hex')}});
  const snapshot=sign(new m.Snapshot({version,expires:future,meta:{'targets.json':descriptor(targets)}}));
  const timestamp=sign(new m.Timestamp({version,expires,snapshotMeta:descriptor(snapshot)}));
  files={'timestamp.json':timestamp,'snapshot.json':snapshot,'targets.json':targets,'setup.exe':payload};
 }
 releaseFiles();
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'phase-tuf-test-'));fs.writeFileSync(path.join(dir,'root.json'),root);
 const fetcher={async downloadBytes(url,max){const data=files[new URL(url).pathname.slice(1)];if(!data){const {DownloadHTTPError}=require('tuf-js/dist/error');throw new DownloadHTTPError('Missing',404);}if(data.length>max)throw Error('size');return data;},async downloadFile(url,max,fn){const p=path.join(dir,'download.part');fs.writeFileSync(p,await this.downloadBytes(url,max));try{return await fn(p);}finally{fs.unlinkSync(p);}}};
 const client=()=>new Updater({metadataDir:dir,metadataBaseUrl:'https://fixture.invalid/',targetBaseUrl:'https://fixture.invalid/',targetDir:dir,fetcher});
 return {client,releaseFiles,dir,files:()=>files,cleanup:()=>fs.rmSync(dir,{recursive:true,force:true})};
}
test('actual TUF client accepts valid metadata and rejects a tampered package',async()=>{
 const f=fixture();try{const u=f.client();await u.refresh();const t=await u.getTargetInfo('setup.exe');assert.ok(t);await u.downloadTarget(t,path.join(f.dir,'good.exe'));f.files()['setup.exe']=Buffer.from('changed');await assert.rejects(u.downloadTarget(t,path.join(f.dir,'bad.exe')));}finally{f.cleanup();}
});
test('actual TUF client rejects expiry, foreign signatures, rollback and mixed metadata',async()=>{
 for(const attack of ['expired','signature','rollback','mixed']){const f=fixture();try{
  if(attack==='rollback'){f.releaseFiles(2);await f.client().refresh();f.releaseFiles(1);}
  if(attack==='expired')f.releaseFiles(1,new Date(Date.now()-10000).toISOString());
  if(attack==='signature'){const data=JSON.parse(f.files()['timestamp.json']);data.signatures[0].sig='00'.repeat(64);f.files()['timestamp.json']=Buffer.from(JSON.stringify(data));}
  if(attack==='mixed'){const old=Buffer.from(f.files()['targets.json']);f.releaseFiles(2);f.files()['targets.json']=old;}
  await assert.rejects(f.client().refresh(),undefined,attack);
 }finally{f.cleanup();}}
});
test('profile snapshot preserves settings and library but excludes locks and update staging',()=>{
 const parent=fs.mkdtempSync(path.join(os.tmpdir(),'phase-profile-test-')),source=path.join(parent,'source'),target=path.join(parent,'copy');fs.mkdirSync(source);fs.writeFileSync(path.join(source,'settings.json'),'{"layers":[{"id":"mine"}]}');fs.writeFileSync(path.join(source,'LOCK'),'busy');fs.mkdirSync(path.join(source,'presets'));fs.writeFileSync(path.join(source,'presets','mine.json'),'{}');fs.mkdirSync(path.join(source,'updates'));fs.writeFileSync(path.join(source,'updates','setup.exe'),'untrusted');
 try{const receipt=require('../../src/main/phase-profile-copy').snapshot(source,target);assert.equal(receipt.files,2);assert.equal(fs.readFileSync(path.join(target,'settings.json'),'utf8'),fs.readFileSync(path.join(source,'settings.json'),'utf8'));assert.equal(fs.existsSync(path.join(target,'LOCK')),false);assert.equal(fs.existsSync(path.join(target,'updates')),false);assert.throws(()=>require('../../src/main/phase-profile-copy').snapshot(source,target));}finally{fs.rmSync(parent,{recursive:true,force:true});}
});
