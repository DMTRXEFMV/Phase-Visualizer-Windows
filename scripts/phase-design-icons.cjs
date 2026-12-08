/* Phase Visualizer. Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
const fs=require('node:fs'),path=require('node:path'),{createRequire}=require('node:module');
async function main(){
 const root=path.resolve(__dirname,'..'),source=path.resolve(process.argv[2]||'');
 if(!process.argv[2]||!fs.existsSync(path.join(source,'node_modules/sharp')))throw Error('Provide the prepared local-test source with verified dependencies');
 const requireLocal=createRequire(path.join(source,'package.json')),sharp=requireLocal('sharp');
 const svg=fs.readFileSync(path.join(root,'assets/phase/flow-01.svg'));
 const images=[];fs.mkdirSync(path.join(root,'assets/phase/icons'),{recursive:true});
 for(const size of [16,20,24,32,40,48,64,96,128,256]){
   const bytes=await sharp(svg,{density:384}).resize(size,size).png().toBuffer();
   images.push({size,bytes});fs.writeFileSync(path.join(root,'assets/phase/icons',size+'.png'),bytes);
 }
 const header=Buffer.alloc(6),directory=Buffer.alloc(images.length*16);header.writeUInt16LE(1,2);header.writeUInt16LE(images.length,4);let offset=6+directory.length;
 images.forEach(({size,bytes},i)=>{const p=i*16;directory[p]=size===256?0:size;directory[p+1]=size===256?0:size;directory.writeUInt16LE(1,p+4);directory.writeUInt16LE(32,p+6);directory.writeUInt32LE(bytes.length,p+8);directory.writeUInt32LE(offset,p+12);offset+=bytes.length;});
 const ico=Buffer.concat([header,directory,...images.map(i=>i.bytes)]);
 fs.writeFileSync(path.join(root,'assets/phase/flow-01.ico'),ico);
 fs.mkdirSync(path.join(source,'build'),{recursive:true});fs.writeFileSync(path.join(source,'build/icon.ico'),ico);
 console.log('Flow 01: ten PNG sizes and ICO generated using the prepared sharp runtime.');
}
main().catch(e=>{console.error(e);process.exitCode=1;});
