/* Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
const crypto=require('node:crypto');
const PREFIX='/DMTRXEFMV/Phase-Visualizer-Windows/releases/download/';
function urlAllowed(value,redirect=false){
 try{const u=new URL(value);if(u.protocol!=='https:'||u.username||u.password||u.port||u.hash)return false;
  if(u.hostname==='github.com')return (u.pathname.startsWith(PREFIX)||u.pathname.startsWith('/DMTRXEFMV/Phase-Visualizer-Windows/releases/latest/download/'))&&!u.search&&!/%2f|%5c|%2e/i.test(u.pathname);
  return redirect&&u.hostname==='release-assets.githubusercontent.com';
 }catch{return false;}
}
function ready(release,rootBytes){
 const trust=release.trust;
 return trust?.enabled===true&&Array.isArray(trust.publisherCertificateSha256)&&trust.publisherCertificateSha256.length>0&&
  trust.publisherCertificateSha256.every(p=>/^[a-f0-9]{64}$/.test(p))&&/^[a-f0-9]{64}$/.test(trust.rootSha256||'')&&
  Buffer.isBuffer(rootBytes)&&crypto.createHash('sha256').update(rootBytes).digest('hex')===trust.rootSha256&&
  urlAllowed(trust.metadataBaseUrl)&&urlAllowed(trust.targetBaseUrl);
}
function manifest(value,release,current,highest,semver){
 const m=value;
 if(!m||m.schema!==1||m.appId!==release.appId||m.channel!==release.channel||m.architecture!=='x64'||
  !semver.valid(m.version)||semver.lt(m.version,current)||(highest&&semver.lt(m.version,highest))||
  m.target!=='v'+m.version+'/Phase-Visualizer-'+m.version+'-windows-x64-setup.exe'||
  typeof m.notes!=='string'||m.notes.length>12000)throw Error('UPDATE_MANIFEST_REJECTED');
 if(release.channel==='stable'&&semver.prerelease(m.version))throw Error('UPDATE_CHANNEL_REJECTED');
 return Object.freeze({...m});
}
module.exports={urlAllowed,ready,manifest};
