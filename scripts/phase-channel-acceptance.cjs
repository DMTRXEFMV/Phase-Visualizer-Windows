/* Installed only in a disposable QA slot. No IPC test methods or debug port. */
'use strict';
const fs=require('node:fs'),path=require('node:path');
const {app,BrowserWindow,dialog}=require('electron');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function run(){
 const root=path.resolve(path.dirname(process.execPath),'../..'),out=path.join(root,'results');
 fs.mkdirSync(out,{recursive:true});
 if(fs.existsSync(path.join(out,'before-update.json')))return;
 const write=(file,value)=>fs.writeFileSync(path.join(out,file),JSON.stringify(value,null,2));
 try{
  await app.whenReady();
  let admin;
  for(let i=0;i<120;i++){admin=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('/admin/'));
    if(admin&&await admin.webContents.executeJavaScript('Boolean(window.SVPanel?.cfg() && document.querySelector("[data-card]"))').catch(()=>false))break;await wait(300);}
  const ev=s=>admin.webContents.executeJavaScript(s,true);
  await ev('window.__audioStatus=[];api.onAudioSourceStatus(s=>window.__audioStatus.push([s.type,s.message]));true');
  const old=await ev('JSON.stringify(SVPanel.cfg().layers)');
  await ev(`(()=>{const cfg=SVPanel.cfg(),p=SVPresets.get('phase_hal_lens'),scene=PhaseLibrary.configure(p,cfg);
    scene.layers[3].settings.custom.params.phase_hal_core={uGain:0.76};PhaseLibrary.applyPreset(p,scene);
    document.getElementById('sceneSaveBtn').click();SVPanel.push(true);})()`);
  await wait(600);
  await ev('(async()=>api.openVisualizer((await api.getDisplays())[0].id))()');
  await wait(1400);
  const visual=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('/visualizer/'));
  visual.setFullScreen(false);visual.setAlwaysOnTop(false);visual.setContentSize(960,540);
  await wait(900);
  const shaders=await visual.webContents.executeJavaScript('SVStage.stack().entries.map(e=>({id:e.layer.presetId,program:!!e.mode?.host?.program,error:e.mode?.lastError}))');
  if(shaders.length!==5||!shaders.every(e=>e.program&&!e.error))throw Error(JSON.stringify(shaders));
  const motion=await ev(`(()=>{const p=SVPresets.get('phase_hal_glint'),h=new SVShaderHost();h.resize(480,270);
    if(!h.setSource(p.shader,p.controls).ok)throw Error('Glint shader');
    function centre(treble,gain){h.render({treble,bass:0,level:0,mid:0},{},0.7,1/60,p.controls,{uGain:1,uMotion:gain});
      const b=new Uint8Array(480*270*4);h.gl.readPixels(0,0,480,270,h.gl.RGBA,h.gl.UNSIGNED_BYTE,b);
      let n=0,x=0,y=0;for(let i=0;i<b.length;i+=4){const a=b[i+3];n+=a;x+=(i/4%480)*a;y+=Math.floor(i/4/480)*a;}return [x/n,y/n];}
    const still=centre(0,1),high=centre(0.7,1),off=centre(0.7,0);h.dispose();
    return {travel:Math.hypot(high[0]-still[0],high[1]-still[1]),off:Math.hypot(off[0]-still[0],off[1]-still[1])};})()`);
  write('treble.json',motion);
  if(!(motion.travel>2&&motion.off<0.02))throw Error('Treble motion regression');
  fs.writeFileSync(path.join(out,'HAL.png'),(await visual.webContents.capturePage()).toPNG());
  const readLevel=()=>visual.webContents.executeJavaScript(`(()=>{const h=SVStage.stack().entries.find(e=>e.layer.presetId==='phase_hal_glow').mode.host;
    return ['sv_level','sv_bass'].map(n=>h.gl.getUniform(h.program,h.gl.getUniformLocation(h.program,n)));})()`);
  const luminance=async()=>{
    const img=await visual.webContents.capturePage(),{width,height}=img.getSize(),b=img.toBitmap();
    let sum=0,count=0;
    for(let y=Math.floor(height*0.43);y<height*0.56;y+=2)for(let x=Math.floor(width*0.52);x<width*0.60;x+=2){
      sum+=b[4*(y*width+x)+2];count++;
    }
    return sum/count;
  };
  const quiet=await readLevel(),quietRed=await luminance();
  await ev(`(async()=>{const ctx=new AudioContext();window.__tone=ctx;await ctx.resume();
    const o=ctx.createOscillator(),g=ctx.createGain();o.frequency.value=110;
    g.gain.setValueAtTime(0,ctx.currentTime);g.gain.linearRampToValueAtTime(0.13,ctx.currentTime+0.12);
    g.gain.setValueAtTime(0.13,ctx.currentTime+3.1);g.gain.linearRampToValueAtTime(0,ctx.currentTime+3.2);
    o.connect(g).connect(ctx.destination);o.start();o.stop(ctx.currentTime+3.25);return ctx.state;})()`);
  const samples=[];for(let i=0;i<8;i++){await wait(190);samples.push({levels:await readLevel(),red:await luminance()});}
  await ev('window.__tone.close()');
  const peak=Math.max(...samples.map(s=>s.levels[1])),red=Math.max(...samples.map(s=>s.red));
  write('live-audio.json',{quiet,quietRed,peak,red,samples,status:await ev('window.__audioStatus')});
  // Other players may already be audible at the baseline. Verify live capture here;
  // the exported silence / bass sequence supplies the controlled pixel comparison.
  if(!(peak>0.015&&samples.some(s=>s.levels[0]>0)))throw Error('No live audio at shader input; see live-audio.json');
  await ev('api.closeVisualizer()');await wait(450);
  await ev('api.toggleFloating()');await wait(1200);
  const floating=BrowserWindow.getAllWindows().some(w=>w.webContents.getURL().includes('/visualizer/')&&w.isVisible());
  if(!floating)throw Error('Floating output did not open');
  if(floating)await ev('api.toggleFloating()');
  await ev('api.closeVisualizer()');
  const rate=48000,wave=Buffer.alloc(44+3*rate*2);
  wave.write('RIFF');wave.writeUInt32LE(wave.length-8,4);wave.write('WAVEfmt ',8);wave.writeUInt32LE(16,16);wave.writeUInt16LE(1,20);wave.writeUInt16LE(1,22);wave.writeUInt32LE(rate,24);wave.writeUInt32LE(rate*2,28);wave.writeUInt16LE(2,32);wave.writeUInt16LE(16,34);wave.write('data',36);wave.writeUInt32LE(wave.length-44,40);
  for(let i=rate;i<3*rate;i++)wave.writeInt16LE(Math.round(8000*Math.sin(i*2*Math.PI*100/rate)*(i%rate<rate*0.68?1:0)),44+2*i);
  const wav=path.join(out,'tone.wav'),mp4=path.join(out,'HAL.mp4');fs.writeFileSync(wav,wave);
  dialog.showOpenDialog=async()=>({canceled:false,filePaths:[wav]});
  dialog.showSaveDialog=async()=>({canceled:false,filePath:mp4});
  await ev(`(async()=>{api.onExportDone(r=>window.__done=r);const audio=await api.pickExportAudio(),output=await api.pickExportOutput('HAL.mp4');return api.startExport({audioPath:audio.id,outputPath:output,resolution:'720p',fps:30,encoder:'cpu',quality:'visually-lossless',speed:'quality'})})()`);
  let result;for(let i=0;i<150;i++){result=await ev('window.__done');if(result)break;await wait(400);}
  if(result?.status!=='done')throw Error('Export: '+JSON.stringify(result));
  const checked=await ev('api.updatesCheck()'),staged=await ev('api.updatesDownload()');
  if(!staged.installable)throw Error(JSON.stringify({checked,staged}));
  write('before-update.json',{oldLayers:JSON.parse(old).length,shaders,floating,exportBytes:fs.statSync(mp4).size,checked,staged});
  await ev('api.updatesInstall()');
 }catch(e){write('error.json',{error:String(e.stack)});app.exit(1);}
}
module.exports={run};

