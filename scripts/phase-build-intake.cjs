/* Phase Visualizer. Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
// Data acquisition only. Does not import, extract, install or execute downloaded content.
const fs=require('node:fs'),path=require('node:path'),https=require('node:https'),crypto=require('node:crypto');
const {pipeline}=require('node:stream/promises'),{Transform}=require('node:stream');
const root=path.resolve(__dirname,'..');
const lock=JSON.parse(fs.readFileSync(path.join(root,'config/build-preparation/inputs.lock.json'),'utf8'));
const origins=new Set(['github.com','release-assets.githubusercontent.com','objects.githubusercontent.com','builds.dotnet.microsoft.com','api.nuget.org','globalcdn.nuget.org']);
function request(url,depth=0){
  const u=new URL(url);if(u.protocol!=='https:'||u.username||u.password||!origins.has(u.hostname)||depth>5)throw Error('Unapproved input redirect');
  return new Promise((resolve,reject)=>{const req=https.get(u,{headers:{'User-Agent':'Phase-Visualizer-build-intake','Accept':'application/octet-stream'}},res=>{
    if([301,302,303,307,308].includes(res.statusCode)){res.resume();try{resolve(request(new URL(res.headers.location,u).href,depth+1));}catch(e){reject(e);}return;}
    if(res.statusCode!==200){res.resume();reject(Error('HTTP '+res.statusCode+' for '+u.hostname+u.pathname));return;}resolve(res);
  });req.setTimeout(60000,()=>req.destroy(Error('Input request timeout')));req.on('error',reject);});
}
async function digest(file,spec){const h=crypto.createHash(spec.algorithm);for await(const chunk of fs.createReadStream(file))h.update(chunk);return h.digest(spec.encoding);}
async function acquire(input,cache){
  if(!/^[a-z0-9._@-]+$/i.test(input.id))throw Error('Invalid input id');
  const target=path.join(cache,input.id),spec=input.digest;
  if(fs.existsSync(target)){if(await digest(target,spec)!==spec.value)throw Error('Cached input mismatch: '+input.id);return {id:input.id,bytes:fs.statSync(target).size,digest:spec,cached:true};}
  const partial=target+'.partial';if(fs.existsSync(partial))throw Error('Partial input exists: '+input.id);
  const h=crypto.createHash(spec.algorithm);let bytes=0;
  const response=await request(input.url);
  await pipeline(response,new Transform({transform(chunk,enc,done){bytes+=chunk.length;if(bytes>1536*1024**2)return done(Error('Input exceeds budget'));h.update(chunk);done(null,chunk);}}),fs.createWriteStream(partial,{flags:'wx'}));
  if(h.digest(spec.encoding)!==spec.value)throw Error('Input hash mismatch: '+input.id);
  fs.renameSync(partial,target);console.log('Verified '+input.id+' ('+bytes+' bytes)');return {id:input.id,bytes,digest:spec,url:input.url};
}
async function main(){
  const cache=path.resolve(process.argv[2]||'');
  if(!process.argv[2]||!cache.startsWith(path.join(root,'.phase-build')+path.sep))throw Error('An explicit project .phase-build cache is required');
  fs.mkdirSync(cache,{recursive:true});if(fs.lstatSync(cache).isSymbolicLink())throw Error('Cache cannot be a link');
  const inputs=lock.inputs.filter(x=>x.scope!=='installer'&&x.id!=='ffmpeg-ffmpeg-win32-x64');
  const receipt=[];let next=0;
  await Promise.all(Array.from({length:3},async()=>{while(next<inputs.length){const input=inputs[next++];receipt.push(await acquire(input,cache));}}));
  fs.writeFileSync(path.join(cache,'receipt.json'),JSON.stringify({createdAt:new Date().toISOString(),inputs:receipt.sort((a,b)=>a.id.localeCompare(b.id)),extracted:false,executed:false},null,2)+'\n');
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=1;});
module.exports={digest};
