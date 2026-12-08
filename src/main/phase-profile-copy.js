/* Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const skip=new Set(['instances','updates','phase-copy-receipt.json','.phase-transactions','cache','code cache','gpucache','dawngraphitecache','dawnwebgpucache','shadercache','grshadercache','crashpad','crash reports','browsermetrics','lock','singletonlock','singletoncookie','singletonsocket']);
const digest=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
function regular(p){const s=fs.lstatSync(p);if(s.isSymbolicLink()||(!s.isFile()&&!s.isDirectory()))throw Error('PROFILE_UNSAFE_ENTRY');return s;}
// Copy into a new, private directory only. A failed copy never replaces a working profile.
function snapshot(source,destination,{maxBytes=4*1024**3,maxFiles=30000}={}){
 source=fs.realpathSync(source);destination=path.resolve(destination);
 if(destination===source||destination.startsWith(source+path.sep)||fs.existsSync(destination))throw Error('PROFILE_DESTINATION_EXISTS_OR_NESTED');
 const settings=path.join(source,'settings.json');if(regular(settings).size>16*1024**2)throw Error('PROFILE_INVALID_SETTINGS');
 const data=JSON.parse(fs.readFileSync(settings,'utf8'));
 if(!data||typeof data!=='object'||Array.isArray(data))throw Error('PROFILE_INVALID_SETTINGS');
 const entries=[];let bytes=0;
 function scan(dir){for(const e of fs.readdirSync(dir,{withFileTypes:true})){
  if(skip.has(e.name.toLowerCase())||e.name.endsWith('.log'))continue;
  const full=path.join(dir,e.name),st=regular(full);
  if(st.isDirectory())scan(full);else{
   if(++scan.count>maxFiles||(bytes+=st.size)>maxBytes)throw Error('PROFILE_LIMIT');
   entries.push({relative:path.relative(source,full),size:st.size,sha256:digest(full)});
  }
 }}scan.count=0;scan(source);
 fs.mkdirSync(destination,{recursive:false});
 for(const entry of entries){const from=path.join(source,entry.relative),to=path.join(destination,entry.relative);regular(from);fs.mkdirSync(path.dirname(to),{recursive:true});fs.copyFileSync(from,to,fs.constants.COPYFILE_EXCL);if(digest(from)!==entry.sha256||digest(to)!==entry.sha256)throw Error('PROFILE_CHANGED_DURING_COPY');}
 const receipt={schema:1,createdAt:new Date().toISOString(),files:entries.length,bytes,entries};
 fs.writeFileSync(path.join(destination,'phase-copy-receipt.json'),JSON.stringify(receipt,null,2),{flag:'wx'});
 return receipt;
}
module.exports={snapshot};
