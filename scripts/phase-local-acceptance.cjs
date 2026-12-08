/* Phase Visualizer. Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
const {app,BrowserWindow}=require('electron'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,timeout=30000){const start=Date.now();while(Date.now()-start<timeout){const value=await fn();if(value)return value;await delay(200);}throw Error('Runtime readiness timeout');}
async function run(){
  const dir=path.join(path.dirname(process.execPath),'test-results');fs.mkdirSync(dir,{recursive:true});
  const report={startedAt:new Date().toISOString(),checks:[],errors:[],modes:[],backgrounds:[],stageComplete:false};
  const save=()=>fs.writeFileSync(path.join(dir,'runtime.json'),JSON.stringify(report,null,2)+'\n');
  const check=(name,passed,details)=>{report.checks.push({name,passed,details});save();};
  app.on('web-contents-created',(_e,wc)=>{
    wc.on('console-message',e=>{if(e.level==='error')report.errors.push({kind:'console',message:e.message});});
    wc.on('render-process-gone',(_e,detail)=>report.errors.push({kind:'renderer',reason:detail.reason}));
  });
  const timeout=setTimeout(()=>{report.errors.push({kind:'timeout'});save();app.exit(1);},240000);
  try{
    await app.whenReady();
    const admin=await until(()=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('/admin/index.html')));
    await until(()=>admin.webContents.executeJavaScript('Boolean(window.SVPanel && window.SVPanel.cfg() && document.querySelector("#sections")?.children.length)').catch(()=>false));
    admin.setFullScreen(false);admin.setContentSize(1280,800);
    const evaluate=source=>admin.webContents.executeJavaScript(source,true);
    await evaluate(`(()=>{const c=window.SVPanel.cfg();c.nowplaying.enabled=false;c.dynamicTheme.enabled=false;c.layerStack.enabled=false;c.layers=[];window.SVPanel.apply();return true;})()`);
    await delay(1000);
    const ui=await evaluate(`({lang:document.documentElement.lang,title:document.title,theme:SVI18n.t('Palette'),live:SVI18n.t('Live'),fatal:document.body.innerText.includes('Panel başlatılamadı'),bools:SVAdminDebug.checkBoolAttrs(),sectionRoots:SVAdminDebug.checkSectionRoots()})`);
    check('Russian UI bootstrap',ui.lang==='ru'&&ui.theme==='Тема'&&ui.live==='LIVE'&&!ui.fatal,ui);
    check('Actual Chromium boolean attributes',!ui.bools.offDisabled&&ui.bools.onDisabled&&!ui.bools.boxChecked,ui.bools);
    fs.writeFileSync(path.join(dir,'admin-100.png'),(await admin.webContents.capturePage()).toPNG());
    report.gpu=app.getGPUFeatureStatus();
    const gpu=await app.getGPUInfo('basic');report.gpuDevices=(gpu.gpuDevice||[]).map(d=>({vendorId:d.vendorId,deviceId:d.deviceId,driverVersion:d.driverVersion,active:d.active}));
    const devices=await evaluate('window.api.getOutputDevices().then(x=>({isArray:Array.isArray(x),count:Array.isArray(x)?x.length:0,kinds:Array.isArray(x)?x.map(d=>d.kind):[],error:x?.error?.code}))');
    check('Bundled audio device enumeration',devices.isArray&&devices.count>0,devices);
    const sessions=await evaluate('window.api.listAudioApps().then(x=>({isArray:Array.isArray(x),count:Array.isArray(x)?x.length:0}))');check('Per-app helper cold start',sessions.isArray,sessions);
    const appAudio=await evaluate('window.api.appAudioStatus()');check('Per-app helper availability',!!appAudio?.available,{available:appAudio?.available,code:appAudio?.code});
    await evaluate(`(()=>{window.__phaseAudio={frames:0,maxDeviation:0,keys:[],status:null};window.api.onNativeAudio(f=>{const r=window.__phaseAudio;r.frames++;r.keys=Object.keys(f);const a=f.timeData||f.time||[];for(let i=0;i<a.length;i++)r.maxDeviation=Math.max(r.maxDeviation,Math.abs(a[i]-128));});window.api.onAudioSourceStatus(s=>{window.__phaseAudio.status=s?.state||s?.type||s?.ok;});window.api.subscribePreview(true);return true;})()`);
    await evaluate(`(async()=>{const A=window.AudioContext||window.webkitAudioContext;const a=new A();await a.resume();const o=a.createOscillator(),g=a.createGain();o.frequency.value=440;g.gain.value=0.015;o.connect(g);g.connect(a.destination);o.start();setTimeout(()=>{o.stop();a.close();},2200);return a.state;})()`);
    await delay(3000);
    const audio=await evaluate('window.__phaseAudio');check('Actual system loopback frames',audio.frames>0,audio);
    const switched=await evaluate(`(async()=>{const devices=await api.getOutputDevices();const second=devices.filter(x=>x.kind==='output')[1];if(!second)return {tested:false};const before=__phaseAudio.frames;SVPanel.cfg().audio.sources=[second.name];SVPanel.push(true);await new Promise(r=>setTimeout(r,1300));const received=__phaseAudio.frames-before;SVPanel.cfg().audio.sources=['default'];SVPanel.push(true);return {tested:true,frames:received};})()`);check('Audio device switch and restore',!switched.tested||switched.frames>0,switched);
    const perApp=await evaluate(`(async()=>{const before=__phaseAudio.frames;SVPanel.cfg().audio.sources=[{kind:'app',match:'Phase Visualizer Test.exe',mode:'include'}];SVPanel.push(true);await new Promise(r=>setTimeout(r,1800));const frames=__phaseAudio.frames-before;SVPanel.cfg().audio.sources=['default'];SVPanel.push(true);return {frames};})()`);check('Per-app capture transport',perApp.frames>0,perApp);
    const display=await evaluate('window.api.getDisplays().then(x=>x[0]?.id)');
    await evaluate(`window.api.openVisualizer([${JSON.stringify(display)}])`);
    const visual=await until(()=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('/visualizer/index.html')));
    visual.setFullScreen(false);visual.setAlwaysOnTop(false);visual.setBounds({x:80,y:80,width:960,height:600});
    await delay(1200);
    const catalog=await evaluate('({modes:SVModeCatalog.VISUALIZERS.map(m=>({id:m.id,engine:m.engine})),backgrounds:SVModeCatalog.BACKGROUNDS.map(m=>({id:m.id,engine:m.engine}))})');
    async function frame(id,kind){
      await evaluate(`(()=>{const c=SVPanel.cfg();c.${kind}.type=${JSON.stringify(id)};SVPanel.push(true);return true;})()`);
      await delay(240);
      const image=await visual.webContents.capturePage(),pixels=image.toBitmap(),colors=new Set();
      for(let i=0;i<pixels.length;i+=Math.max(4,Math.floor(pixels.length/128/4)*4))colors.add(pixels.readUInt32LE(i));
      const active=await visual.webContents.executeJavaScript('SVStage.stack().entries.map(e=>({kind:e.layer.kind,type:e.layer.type}))');
      return {id,active,width:image.getSize().width,height:image.getSize().height,sampleColors:colors.size,pngSha256:crypto.createHash('sha256').update(image.toPNG()).digest('hex')};
    }
    const shader=await evaluate(`(()=>{const p=SVPresets.byKind('visualizer').find(p=>p.engine==='shader');if(!p)return null;SVPanel.cfg().custom.visualizerId=p.id;SVPanel.push(true);return {id:p.id,engine:p.engine};})()`);
    report.shaderFixture=shader;
    for(const m of (process.argv.includes('--phase-quick')?catalog.modes.slice(0,1):catalog.modes)){if(m.engine==='studio'){report.modes.push({id:m.id,status:'needs shader fixture'});continue;}report.modes.push(await frame(m.id,'visualizer'));if(report.modes.length%20===0){console.log('Rendered modes '+report.modes.length);save();}}
    for(const m of (process.argv.includes('--phase-quick')?catalog.backgrounds.slice(0,1):catalog.backgrounds)){if(m.engine==='studio')continue;report.backgrounds.push(await frame(m.id,'background'));}
    check('Mode switching',report.modes.filter(m=>m.sampleColors!==undefined).every(m=>m.width>0&&m.height>0),{rendered:report.modes.filter(m=>m.sampleColors!==undefined).length,total:catalog.modes.length});
    await frame('bars','visualizer');await frame('gradient','background');
    fs.writeFileSync(path.join(dir,'visualizer-bars.png'),(await visual.webContents.capturePage()).toPNG());
    await frame('milkdrop','visualizer');await delay(1500);
    fs.writeFileSync(path.join(dir,'visualizer-milkdrop.png'),(await visual.webContents.capturePage()).toPNG());
    const milk=await visual.webContents.executeJavaScript('({webgl2:!!document.createElement("canvas").getContext("webgl2"),stage:!!window.SVStage?.stack()})');
    check('MilkDrop renderer and WebGL2',milk.webgl2&&milk.stage,milk);
    await evaluate('SVPanel.openSettings()');
    for(const zoom of [1,1.25,1.5,2]){admin.webContents.setZoomFactor(zoom);await delay(350);fs.writeFileSync(path.join(dir,'settings-'+Math.round(zoom*100)+'.png'),(await admin.webContents.capturePage()).toPNG());}
    admin.webContents.setZoomFactor(1);
    const text=await evaluate(`(()=>{const copy=document.body.cloneNode(true);copy.querySelectorAll(SVI18n.contentSelector+',.phase-about').forEach(n=>n.remove());return copy.textContent;})()`);report.uiResidualTurkish=[...new Set(text.split(/\r?\n/).filter(s=>/[ıİğĞşŞ]/.test(s)))].slice(0,30);
    check('Settings Russian captions',report.uiResidualTurkish.length===0,{residual:report.uiResidualTurkish});
    await evaluate('window.api.closeVisualizer()');
    report.finishedAt=new Date().toISOString();report.stageComplete=false;
    report.acceptanceNote='Runtime smoke only; no upstream frame baseline, microphone/device-switch corpus or eight-hour stability pass.';save();
    console.log('PHASE_ACCEPTANCE '+JSON.stringify({checks:report.checks.map(c=>({name:c.name,passed:c.passed})),errors:report.errors.length,modes:report.modes.length,backgrounds:report.backgrounds.length}));
    clearTimeout(timeout);app.quit();
  }catch(e){report.errors.push({kind:'harness',message:e.stack||String(e)});save();console.error(e);clearTimeout(timeout);app.exit(1);}
}
module.exports={run};
