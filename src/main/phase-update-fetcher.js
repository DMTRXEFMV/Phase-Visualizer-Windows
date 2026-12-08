/* Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
const fs=require('node:fs'),path=require('node:path'),https=require('node:https'),crypto=require('node:crypto');
const {pipeline}=require('node:stream/promises'),{Transform}=require('node:stream');
const {urlAllowed}=require('./phase-update-policy');
class RestrictedFetcher{
 constructor(staging,signal){this.staging=staging;this.signal=signal;}
 async response(url,signal,redirects=0){
  if(!urlAllowed(url,redirects>0)||redirects>3)throw Error('UPDATE_URL_REJECTED');
  return new Promise((resolve,reject)=>{
   const req=https.get(url,{signal,headers:{'User-Agent':'Phase-Visualizer/secure-updater','Accept-Encoding':'identity'},rejectUnauthorized:true},res=>{
    if([301,302,303,307,308].includes(res.statusCode)){res.resume();if(!res.headers.location)return reject(Error('UPDATE_REDIRECT_REJECTED'));this.response(new URL(res.headers.location,url).href,signal,redirects+1).then(resolve,reject);return;}
    if(res.statusCode!==200){res.resume();const {DownloadHTTPError}=require('tuf-js/dist/error');reject(new DownloadHTTPError('Update HTTP failure',res.statusCode));return;}
    if(res.headers['content-encoding']&&res.headers['content-encoding']!=='identity'){res.resume();reject(Error('UPDATE_ENCODING_REJECTED'));return;}
    resolve(res);
   });req.on('error',reject);req.setTimeout(15000,()=>req.destroy(Error('UPDATE_IDLE_TIMEOUT')));
  });
 }
 async downloadFile(url,maxLength,handler){
  if(!Number.isSafeInteger(maxLength)||maxLength<1||maxLength>1024**3)throw Error('UPDATE_SIZE_REJECTED');
  const signal=AbortSignal.any([this.signal,AbortSignal.timeout(maxLength>2**20?600000:30000)]);
  const free=fs.statfsSync(this.staging);if(free.bavail*free.bsize<maxLength+64*1024**2)throw Error('UPDATE_DISK_FULL');
  const file=path.join(this.staging,crypto.randomUUID()+'.part');let size=0;
  try{
   const res=await this.response(url,signal);
   if(Number(res.headers['content-length']||0)>maxLength){res.destroy();throw Error('UPDATE_SIZE_REJECTED');}
   const limit=new Transform({transform(chunk,_encoding,next){size+=chunk.length;next(size>maxLength?Error('UPDATE_SIZE_REJECTED'):null,chunk);}});
   await pipeline(res,limit,fs.createWriteStream(file,{flags:'wx',mode:0o600}),{signal});
   return await handler(file);
  }finally{try{fs.unlinkSync(file);}catch(e){if(e.code!=='ENOENT')throw e;}}
 }
 async downloadBytes(url,maxLength){return this.downloadFile(url,maxLength,async file=>fs.readFileSync(file));}
}
module.exports={RestrictedFetcher};
