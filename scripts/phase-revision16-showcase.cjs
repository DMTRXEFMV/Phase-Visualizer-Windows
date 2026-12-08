/* Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
const fs=require('node:fs'),path=require('node:path');
async function run({admin,ev,out,wait}){
 const dir=path.join(out,'showcase');fs.mkdirSync(dir,{recursive:true});
 // A separate demo profile: no personal paths, media titles or saved scenes in promotional frames.
 await ev(`(()=>{const c=SVPanel.cfg();c.scenes=[];c.background.gradient.colors=['#081528','#16495a','#4b7f9a','#79d9e9','#e5f8ff'];c.dynamicTheme.enabled=false;PhaseAppearance.apply({theme:'graphite',accent:'turquoise'});document.querySelector('[data-cat="library"]').click();const q=document.querySelector('.phase-library-tools input');q.value='NMS';q.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('[data-preset-id="phase_uninhabited_space"]').click();document.querySelector('.phase-preset-detail .primary').click();SVPanel.push(true);})()`);
 await wait(900);await ev(`document.querySelector('[data-card="phase-library"]').scrollIntoView({block:'start'})`);
 fs.writeFileSync(path.join(dir,'library.png'),(await admin.webContents.capturePage()).toPNG());
 await ev(`document.querySelector('[data-cat="scene"]').click();document.querySelector('[data-card="layers"]').scrollIntoView({block:'start'});if(document.querySelector('.layer-name').getAttribute('aria-expanded')!=='true')document.querySelector('.layer-caret').click()`);await wait(500);
 fs.writeFileSync(path.join(dir,'layers.png'),(await admin.webContents.capturePage()).toPNG());
 for(let i=0;i<48;i++){
  if(i%4===0){const value=(.2+4.5*i/47).toFixed(2);await ev(`(()=>{const input=document.querySelector('[data-card="layers"] .phase-shader-control input[type="range"]');input.value='${value}';input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));})()`);}
  fs.writeFileSync(path.join(dir,'frame-'+String(i).padStart(3,'0')+'.png'),(await admin.webContents.capturePage()).resize({width:960}).toPNG());await wait(125);
 }
}
module.exports={run};
