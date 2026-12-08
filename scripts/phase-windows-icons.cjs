/*
 * Windows ICO DIB layout derived from SoundVisualizer gen-icons.js.
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * Phase preparation/guard: Copyright (c) 2026 DMTRXEFMV.
 * SPDX-License-Identifier: MIT
 */
'use strict';
// Remains unconditional until the stage-6 execution authorization.
require('./phase-development-gate.cjs');

const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..'),input=path.join(root,'assets','phase','flow-01.svg'),build=path.join(root,'build');
async function main(){
  const svg=fs.readFileSync(input);
  if(svg.length>1024*1024||/<!DOCTYPE|<!ENTITY|\b(?:href|src)\s*=\s*['"](?!#)|url\(\s*['"]?(?:https?:|file:|\/\/)/i.test(svg.toString('utf8')))throw Error('Icon must be the approved self-contained SVG');
  const sharp=require('sharp'),images=[];
  for(const size of [16,20,24,32,40,48,64,96,128,256]) {
    const image=sharp(svg,{density:384,limitInputPixels:64*1024**2}).resize(size,size,{fit:'contain',background:{r:0,g:0,b:0,alpha:0}});
    let bytes;
    if(size===256)bytes=await image.png().toBuffer();
    else {
      const rgba=await image.ensureAlpha().raw().toBuffer(),header=Buffer.alloc(40),pixels=Buffer.alloc(size*size*4),mask=Buffer.alloc(Math.ceil(size/32)*4*size);
      header.writeUInt32LE(40);header.writeInt32LE(size,4);header.writeInt32LE(size*2,8);header.writeUInt16LE(1,12);header.writeUInt16LE(32,14);
      for(let y=0;y<size;y++)for(let x=0;x<size;x++){const a=((size-y-1)*size+x)*4,b=(y*size+x)*4;pixels[b]=rgba[a+2];pixels[b+1]=rgba[a+1];pixels[b+2]=rgba[a];pixels[b+3]=rgba[a+3];}
      bytes=Buffer.concat([header,pixels,mask]);
    }
    images.push({size,bytes});
  }
  const header=Buffer.alloc(6),directory=Buffer.alloc(images.length*16);header.writeUInt16LE(1,2);header.writeUInt16LE(images.length,4);let offset=6+directory.length;
  images.forEach(({size,bytes},i)=>{const p=i*16;directory[p]=size===256?0:size;directory[p+1]=size===256?0:size;directory.writeUInt16LE(1,p+4);directory.writeUInt16LE(32,p+6);directory.writeUInt32LE(bytes.length,p+8);directory.writeUInt32LE(offset,p+12);offset+=bytes.length;});
  fs.mkdirSync(build,{recursive:true});fs.writeFileSync(path.join(build,'icon.ico'),Buffer.concat([header,directory,...images.map(i=>i.bytes)]));
  fs.writeFileSync(path.join(root,'assets','logo-256.png'),await sharp(svg,{density:384,limitInputPixels:64*1024**2}).resize(256,256).png().toBuffer());
}
main().catch(error=>{process.stderr.write(error.message+'\n');process.exitCode=1;});
