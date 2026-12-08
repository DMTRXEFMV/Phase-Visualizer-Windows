/* Phase Visualizer. Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
const path=require('node:path'),{Readable}=require('node:stream');
const MIME={'.mp4':'video/mp4','.m4v':'video/mp4','.mov':'video/quicktime','.webm':'video/webm','.mkv':'video/x-matroska','.avi':'video/x-msvideo'};
function rangeOf(header,size) {
  if(!header)return null;
  const m=/^bytes=(\d*)-(\d*)$/.exec(header);
  if(!m||(!m[1]&&!m[2]))throw Error('PHASE_RANGE');
  let start,end;
  if(!m[1]){const n=Number(m[2]);if(!Number.isSafeInteger(n)||n<=0)throw Error('PHASE_RANGE');start=Math.max(0,size-n);end=size-1;}
  else{start=Number(m[1]);end=m[2]?Number(m[2]):size-1;}
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||start>=size||end<start)throw Error('PHASE_RANGE');
  return {start,end:Math.min(end,size-1)};
}
function serve(broker,request) {
  const headers={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'GET, HEAD, OPTIONS','Access-Control-Allow-Headers':'Range','Access-Control-Expose-Headers':'Accept-Ranges, Content-Length, Content-Range, Content-Type'};
  if(request.method==='OPTIONS')return new Response(null,{status:204,headers});
  if(!['GET','HEAD'].includes(request.method))return new Response(null,{status:405,headers});
  let opened;
  try {
    const u=new URL(request.url);
    if(u.protocol!=='sv-media:'||u.hostname!=='local'||u.search||u.hash||!/^\/res_[a-f0-9]{48}$/.test(u.pathname))throw Error('PHASE_RESOURCE');
    const file=broker.resolve(u.pathname.slice(1)),mime=MIME[path.extname(file).toLowerCase()];
    if(!mime)return new Response(null,{status:415,headers});
    opened=broker.openRead(file);const size=opened.stat.size;
    let range;try{range=rangeOf(request.headers.get('range'),size);}catch{broker.close(opened.fd);opened=null;return new Response(null,{status:416,headers:{...headers,'Content-Range':'bytes */'+size}});}
    Object.assign(headers,{'Content-Type':mime,'Content-Length':String(range?range.end-range.start+1:size),'Accept-Ranges':'bytes'});
    if(range)headers['Content-Range']=`bytes ${range.start}-${range.end}/${size}`;
    if(request.method==='HEAD'||size===0){broker.close(opened.fd);opened=null;return new Response(null,{status:range?206:200,headers});}
    const stream=broker.stream(file,range||{},opened);opened=null;
    return new Response(Readable.toWeb(stream),{status:range?206:200,headers});
  }catch{if(opened)broker.close(opened.fd);return new Response(null,{status:403,headers});}
}
module.exports={rangeOf,serve};
