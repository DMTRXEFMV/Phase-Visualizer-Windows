/* Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
// Own, periodic pebbled material. No downloaded photographs or texture assets.
const fs=require('node:fs'),path=require('node:path'),{createRequire}=require('node:module');
const source=path.resolve(process.argv[2]||'');
if(!process.argv[2]||!fs.existsSync(path.join(source,'node_modules/sharp')))throw Error('Provide the prepared source with verified sharp dependency');
const sharp=createRequire(path.join(source,'package.json'))('sharp');
const size=1024,cells=144,data=Buffer.alloc(size*size*4);
const random=(x,y,period)=>{x=((x%period)+period)%period;y=((y%period)+period)%period;let n=Math.imul(x,374761393)^Math.imul(y,668265263);n=Math.imul(n^(n>>>13),1274126177);return(n>>>0)/4294967295;};
for(let y=0;y<size;y++)for(let x=0;x<size;x++){
 const px=x/size*cells,py=y/size*cells,cx=Math.floor(px),cy=Math.floor(py);let first=1e6,second=1e6;
 for(let j=-1;j<=1;j++)for(let i=-1;i<=1;i++){
  const xx=cx+i,yy=cy+j,dx=px-xx-random(xx,yy,cells),dy=py-yy-random(xx+17,yy+23,cells),d=dx*dx+dy*dy;
  if(d<first){second=first;first=d;}else if(d<second)second=d;
 }
 const seam=Math.exp(-(Math.sqrt(second)-Math.sqrt(first))*30);
 const relief=(0.46-Math.sqrt(first))*0.55-seam*0.8+(random(x,y,size)-0.5)*0.28;
 const at=(y*size+x)*4,v=relief>0?240:12;
 data[at]=data[at+1]=data[at+2]=v;data[at+3]=Math.round(Math.min(20,Math.abs(relief)*20));
}
sharp(data,{raw:{width:size,height:size,channels:4}}).png().toFile(path.resolve(__dirname,'../assets/phase/leather-grain.png')).then(()=>console.log('Own seamless leather material: 1024 × 1024')).catch(e=>{console.error(e);process.exitCode=1;});
