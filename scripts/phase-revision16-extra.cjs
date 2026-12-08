/* Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
const fs=require('node:fs'),path=require('node:path'),{BrowserWindow,dialog,app}=require('electron');
function wave(file,seconds){const rate=48000,n=rate*seconds,b=Buffer.alloc(44+n*4);b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(2,22);b.writeUInt32LE(rate,24);b.writeUInt32LE(rate*4,28);b.writeUInt16LE(4,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(n*4,40);for(let i=0;i<n;i++){const t=i/rate,v=Math.round(9000*Math.sin(t*2*Math.PI*220)*(0.35+0.65*Math.exp(-8*(t%0.5))));b.writeInt16LE(v,44+i*4);b.writeInt16LE(v,46+i*4);}fs.writeFileSync(file,b);}
async function run({admin,ev,check,out,report,wait}){
 const saved=await ev('JSON.stringify(SVPanel.cfg())');
 report.userScene={layers:JSON.parse(saved).layers?.length||0};
 check('Updater fails closed without publisher/root',!(await ev('api.updatesState()')).configured);
 // Exercise the actual role/file/frame IPC boundary. Only the test dialog result is substituted.
 const originalOpen=dialog.showOpenDialog,originalSave=dialog.showSaveDialog;
 const long=path.join(out,'phase-audio-test-8s.wav'),short=path.join(out,'phase-audio-test-2s.wav');wave(long,8);wave(short,2);
 await ev('window.__phaseExportDone=null;api.onExportDone(x=>window.__phaseExportDone=x);true');
 report.exports=[];
 async function exportOne(name,encoder,audio,cancel=false){
  const output=path.join(out,name+'.mp4');dialog.showOpenDialog=async()=>({canceled:false,filePaths:[audio]});dialog.showSaveDialog=async()=>({canceled:false,filePath:output});
  await ev('window.__phaseExportDone=null');const pick=await ev('api.pickExportAudio()');const target=await ev('api.pickExportOutput("test.mp4")');
  const options={audioPath:pick.id,outputPath:target,resolution:encoder==='gpu'?'1080p':'720p',fps:encoder==='gpu'?60:30,encoder,quality:'visually-lossless',speed:'quality'};
  const started=await ev('api.startExport('+JSON.stringify(options)+')');
  if(cancel){await wait(450);await ev('api.cancelExport()');}
  let result;for(let i=0;i<9000;i++){result=await ev('window.__phaseExportDone');if(result||started?.ok===false)break;await wait(200);}
  const item={name,encoder,started,result,readableName:pick.name,bytes:fs.existsSync(output)?fs.statSync(output).size:0};report.exports.push(item);
  check('Export '+name,cancel?result?.status==='cancelled'||result?.status==='canceled':result?.status==='done'&&item.bytes>1024,item);
 }
 try{if(!process.argv.includes('--phase-ui-only')){
  const requested=process.argv.find(x=>x.startsWith('--phase-export-audio='));
  if(requested){await exportOne('full-user-track','gpu',requested.slice('--phase-export-audio='.length));return;}
  const gpu=await ev('api.gpuAvailable()');report.gpuEncoder=gpu;
  if(gpu?.available||gpu===true)await exportOne('gpu-user-scene','gpu',long);
  else check('NVENC available for requested acceptance',false,gpu);
  await exportOne('cpu-short','cpu',short);
  await exportOne('cancel','cpu',long,true);
  await exportOne('retry-after-cancel','cpu',short);
 }
 }finally{dialog.showOpenDialog=originalOpen;dialog.showSaveDialog=originalSave;}
 await ev(`(()=>{const c=SVPanel.cfg();c.layers=[SVLayers.makeNowPlayingLayer({nowplaying:{enabled:true,source:'manual',manual:{title:'Phase Visualizer',artist:'DMTRXEFMV'},mode:'onChange',speed:'slow',holdSeconds:null,animDuration:null}})];SVLayers.setStackEnabled(c,true);SVPanel.push(true);})()`);
 await ev('(async()=>api.openVisualizer((await api.getDisplays())[0].id))()');await wait(1000);
 const visual=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('/visualizer/'));
 if(visual){visual.setFullScreen(false);visual.setAlwaysOnTop(false);visual.setBounds({x:60,y:60,width:960,height:540});}
 const sample=()=>visual.webContents.executeJavaScript(`(()=>{const e=SVStage.stack().entries.find(e=>e.mode?.tracker);if(!e)return null;const c=e.cfg?.nowplaying||{mode:'onChange',speed:'slow',holdSeconds:null,animDuration:null};return {id:e.layer.id,key:e.mode.tracker.key,changedAt:e.mode.tracker.changedAt,age:e.mode.tracker.ageAt(Date.now()),alpha:SVNowPlaying.envelope(e.mode.tracker.ageAt(Date.now()),c).alpha};})()`);
 const initial=await sample();await wait(1200);const repeated=await sample();
 check('Now Playing holds for the slow default and stable metadata does not reset it',initial&&repeated?.alpha===1&&initial.changedAt===repeated.changedAt,{initial,repeated});
 await wait(4700);const holding=await sample();await wait(2800);const faded=await sample();
 check('Now Playing visibly holds until seven seconds then fades',holding?.alpha===1&&faded?.alpha===0,{holding,faded});
 if(initial){await ev('api.nowPlayingPreview('+JSON.stringify(initial.id)+')');await wait(200);const replay=await sample();check('Test appearance reaches full output through bounded IPC',replay?.changedAt>initial.changedAt,{replay});}
 await ev('api.closeVisualizer()');
 await ev(`(()=>{const c=SVPanel.cfg(),s=JSON.parse(${JSON.stringify(saved)});for(const k of Object.keys(c))delete c[k];Object.assign(c,s);SVPanel.push(true);SVPanel.rerender();})()`);
}
module.exports={run};
