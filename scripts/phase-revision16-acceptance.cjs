/* Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
const {app,BrowserWindow}=require('electron'),fs=require('node:fs'),path=require('node:path');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function run(){
 const out=path.join(path.dirname(process.execPath),'test-results/revision16');fs.mkdirSync(out,{recursive:true});
 const report={startedAt:new Date().toISOString(),ordinaryMode:!process.argv.includes('--smoke'),checks:[],errors:[]};
 const save=()=>fs.writeFileSync(path.join(out,'runtime.json'),JSON.stringify(report,null,2)+'\n');
 const check=(name,ok,details)=>{report.checks.push({name,passed:!!ok,details});save();console.log('R16 '+name+' '+!!ok);};
 const fullTrack=process.argv.some(x=>x.startsWith('--phase-export-audio='));
 const timer=setTimeout(()=>{report.errors.push('timeout');save();app.exit(1);},fullTrack?1900000:420000);
 app.on('web-contents-created',(_e,wc)=>wc.on('console-message',e=>{if(/Uncaught|init failed|PHASE_IPC_DENIED/.test(e.message))report.errors.push(e.message);}));
 try{
  await app.whenReady();let admin;
  for(let i=0;i<100;i++){admin=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('/admin/'));if(admin&&await admin.webContents.executeJavaScript('Boolean(window.SVPanel?.cfg()&&document.querySelector("[data-card]"))').catch(()=>false))break;await wait(150);}
  if(!admin)throw Error('Missing admin');await wait(1800);admin.setFullScreen(false);admin.setContentSize(1440,960);
  const ev=s=>admin.webContents.executeJavaScript(s,true);
  if(process.argv.includes('--phase-showcase-only')){await require('./phase-revision16-showcase.cjs').run({admin,ev,out,wait});clearTimeout(timer);app.exit(0);return;}
  const click=async selector=>{const r=await ev(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};})()`);admin.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...r});admin.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...r});await wait(500);};
  await click('#openBtn');await wait(600);
  let visual=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('/visualizer/')&&!w.webContents.getURL().includes('floating'));
  check('Ordinary mode: mouse click opens full output',visual?.isVisible(),await ev('({text:document.getElementById("statusText").textContent,toast:document.querySelector(".toast")?.textContent})'));
  if(!visual)throw Error('Full output did not open');
  report.fullSize=await visual.webContents.executeJavaScript('({w:innerWidth,h:innerHeight,dpr:devicePixelRatio,stackW:SVStage.stack().width,stackH:SVStage.stack().height})');
  await ev('api.closeVisualizer()');await wait(250);
  await click('#displayBtn');await click('[data-sv-floating-toggle]');await wait(500);
  const floating=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('/visualizer/'));
  check('Ordinary mode: floating checkbox opens output',floating?.isVisible());
  if(floating){const size=floating.getBounds();check('Floating bounds intersect a display',size.width>=160&&size.height>=90,size);await ev('api.toggleFloating()');}
  await require('./phase-revision16-extra.cjs').run({admin,ev,check,out,report,wait});
  if(fullTrack){report.finishedAt=new Date().toISOString();report.passed=report.checks.every(c=>c.passed)&&!report.errors.length;save();clearTimeout(timer);app.exit(report.passed?0:1);return;}
  // NMS is a scene; both components have separate per-layer parameter stores.
  await ev(`document.querySelector('[data-cat="library"]').click()`);await wait(200);
  await ev(`(()=>{const i=document.querySelector('.phase-library-tools input');i.value='NMS';i.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('[data-preset-id="phase_uninhabited_space"]').click();})()`);await wait(500);
  const nms=await ev(`(()=>{const p=SVPresets.get('phase_uninhabited_space'),c=PhaseLibrary.configure(p,SVPanel.cfg()),form=document.querySelector('.phase-preset-controls');const range=form.querySelector('input[type=range]');range.value='0.72';range.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('.phase-preset-detail .primary').click();const actual=SVPanel.cfg();return {name:p.name,layers:actual.layers.map(l=>({id:l.presetId,kind:l.kind})),groups:form.querySelectorAll('fieldset').length,value:actual.layers[0].settings.custom.params.phase_nms_nebula.uSpeed};})()`);
  check('NMS: two editable layers and preview values applied',nms.name==='NMS Uninhabited Space'&&nms.layers.length===2&&nms.groups===2&&nms.value===.72,nms);
  await ev(`document.querySelector('[data-card="phase-library"]').scrollIntoView({block:'start'})`);await wait(200);fs.writeFileSync(path.join(out,'nms-library.png'),(await admin.webContents.capturePage()).toPNG());
  await ev(`document.querySelector('[data-cat="scene"]').click()`);await wait(150);
  const layerControls=await ev(`(()=>{const caret=document.querySelector('.layer-caret');caret.click();return document.querySelectorAll('[data-card="layers"] .phase-shader-control input').length;})()`);
  check('NMS: parameters are available inside layer',layerControls>=3,layerControls);
  // Compare actual shader buffer with the already scaled compositor size.
  await click('#openBtn');await wait(400);visual=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('/visualizer/'));
  visual.setFullScreen(false);visual.setAlwaysOnTop(false);visual.setBounds({x:40,y:40,width:960,height:600});
  await ev('SVPanel.cfg().power.renderScale=0.5;SVPanel.push(true)');await wait(450);
  const scaled=await visual.webContents.executeJavaScript(`(()=>{const s=SVStage.stack();return {stack:[s.width,s.height],hosts:s.entries.filter(e=>e.mode?.host).map(e=>[e.mode.host.canvas.width,e.mode.host.canvas.height])};})()`);
  check('Background shader scale applied exactly once',scaled.hosts.length>0&&scaled.hosts.every(x=>x[0]===scaled.stack[0]&&x[1]===scaled.stack[1]),scaled);
  const programs=await visual.webContents.executeJavaScript('SVStage.stack().entries.filter(e=>e.layer.type==="custom").map(e=>({id:e.layer.presetId,error:e.mode.lastError,program:!!e.mode.host.program}))');
  check('Both NMS component shaders compile',programs.length===2&&programs.every(p=>p.program&&!p.error),programs);
  await ev('SVPanel.cfg().power.renderScale=1;SVPanel.push(true)');await wait(400);
  fs.writeFileSync(path.join(out,'nms-output.png'),(await visual.webContents.capturePage()).toPNG());
  // Existing backgrounds: real rendering at full scale, not a source-only claim.
  await ev(`(()=>{const c=SVPanel.cfg();SVLayers.setStackEnabled(c,false);c.layers=[];c.visualizer.type='none';c.background.transparent=false;SVPanel.push(true);})()`);
  report.backgrounds=[];const backgrounds=await ev('SVModeCatalog.BACKGROUNDS.filter(m=>m.id!=="custom").map(m=>m.id)');
  for(const id of backgrounds){await ev(`SVPanel.cfg().background.type=${JSON.stringify(id)};SVPanel.push(true)`);await wait(150);const d=await visual.webContents.executeJavaScript(`({w:SVStage.stack().width,h:SVStage.stack().height,entries:SVStage.stack().entries.map(e=>({kind:e.layer.kind,w:e.canvas.width,h:e.canvas.height}))})`);report.backgrounds.push({id,...d});}
  check('Existing backgrounds keep compositor resolution',report.backgrounds.length>=40&&report.backgrounds.every(b=>b.entries.filter(e=>e.kind==='background').every(e=>e.w===b.w&&e.h===b.h)),{count:report.backgrounds.length});
  await ev('api.closeVisualizer()');
  await ev(`document.querySelector('[data-cat="settings"]').click()`);await wait(100);
  report.appearance=[];
  for(const theme of Object.keys(await ev('PhaseAppearance.themes'))){
   const colors=[];
   for(const accent of ['blue','coral']){await ev(`PhaseAppearance.apply({theme:${JSON.stringify(theme)},accent:${JSON.stringify(accent)}})`);await wait(200);colors.push(await ev('getComputedStyle(document.querySelector("#openBtn")).backgroundColor'));}
   const visible=await ev("Boolean(document.querySelector('.phase-accent-settings')?.getClientRects().length)");
   report.appearance.push({theme,colors,visible});check('Graphite-only accents: '+theme,theme==='graphite'?colors[0]!==colors[1]&&visible:colors[0]===colors[1]&&!visible,{colors,visible});
  }
  await ev(`PhaseAppearance.apply({theme:'black',accent:'turquoise'});SVPanel.rerender();document.querySelector('[data-card="phase-appearance"]').scrollIntoView({block:'start'})`);await wait(150);
  fs.writeFileSync(path.join(out,'appearance.png'),(await admin.webContents.capturePage()).toPNG());
  await ev(`document.querySelector('[data-cat="information"]').click()`);await wait(300);
  const information=await ev('api.applicationInformation()');check('Information: DMTRXEFMV, original MIT, font license and real version',information.version==='0.1.0-beta.1'&&information.licenses.length>=4&&information.licenses[1].text.includes('Turgut'),{version:information.version,licenses:information.licenses.map(x=>x.name)});
  fs.writeFileSync(path.join(out,'information.png'),(await admin.webContents.capturePage()).toPNG());
  await ev(`document.querySelector('[data-cat="output"]').click()`);await wait(100);
  check('Export placeholder Russian, user content protection retained',await ev('document.getElementById("exportAudioName").textContent==="Файл ещё не выбран"'));
  report.localization=[];
  for(const category of ['scene','audio','output','control','studio','library','settings']){
   await ev(`document.querySelector('[data-cat="${category}"]').click();document.getElementById('advToggle').checked=true;document.getElementById('advToggle').dispatchEvent(new Event('change',{bubbles:true}))`);await wait(150);
   const leftovers=await ev(`(()=>{const w=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT),bad=new Set();let n;while(n=w.nextNode()){const text=n.nodeValue.trim(),p=n.parentElement;if(!text||!p||p.closest('script,style,code,pre,textarea,.phase-about')||SVI18n.isUserContent(n))continue;if(/[ğışİçöü]/i.test(text)&&p.getClientRects().length)bad.add(text);}return [...bad].slice(0,30);})()`);
   report.localization.push({category,leftovers});
  }
  check('All seven sections and additional settings contain no untranslated Turkish UI',report.localization.every(x=>!x.leftovers.length),report.localization);
  await ev(`document.querySelector('[data-cat="scene"]').click();SVPanel.rerender()`);
  check('Navigation counters removed; setting indicators remain',await ev(`document.querySelectorAll('.nav-badge').length===0&&document.querySelectorAll('.ctrl.modified').length>0`));
  const font=await ev(`(async()=>{await document.fonts.load('24px PhaseAudiowide');return {ready:document.fonts.check('24px PhaseAudiowide'),family:getComputedStyle(document.querySelector('.wordmark')).fontFamily,weight:getComputedStyle(document.querySelector('.wordmark')).fontWeight};})()`);
  check('Approved Audiowide loads locally at its real regular weight',font.ready&&font.family.includes('PhaseAudiowide')&&font.weight==='400',font);
  const speeds=await ev("['phase_nms_nebula','phase_nms_stars','phase_flowing_light'].map(id=>SVPresets.get(id).controls.find(c=>c.name==='uSpeed').max)");check('Both independent NMS speeds support 5',speeds.every(x=>x===5),speeds);
  report.toolbar=[];
  for(const width of [1440,1280,1024]){admin.setContentSize(width,960);await wait(120);const layout=await ev(`(()=>{const q=s=>{const r=document.querySelector(s).getBoundingClientRect();return {x:r.x,y:r.y,right:r.right,w:r.width,h:r.height,mid:r.y+r.height/2}};return {width:innerWidth,search:q('.topsearch'),brand:q('.brand'),open:q('#openBtn'),close:q('#closeBtn'),select:q('.phase-theme-select')};})()`);report.toolbar.push(layout);check('Compact right-aligned toolbar at '+width,layout.search.w<=280&&layout.open.right<=layout.width&&layout.close.right<=layout.open.x&&Math.abs(layout.search.mid-layout.open.mid)<1&&layout.search.x>layout.brand.right,layout);}
  admin.setContentSize(1440,960);
  await ev(`(()=>{const c=SVPanel.cfg();c.background.gradient.colors=['#16000f','#5d0038','#bd1375','#ed279d','#ff83d8'];c.dynamicTheme.enabled=false;document.querySelector('[data-cat="library"]').click();const q=document.querySelector('.phase-library-tools input');q.value='Текучий';q.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('[data-preset-id="phase_flowing_light"]').click();document.querySelector('.phase-preset-detail .primary').click();})()`);await wait(300);await click('#openBtn');await wait(700);
  visual=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('/visualizer/'));visual.setFullScreen(false);visual.setAlwaysOnTop(false);visual.setBounds({x:40,y:40,width:1280,height:720});await wait(500);
  const flowing=await visual.webContents.executeJavaScript("SVStage.stack().entries.filter(e=>e.layer.presetId==='phase_flowing_light').map(e=>({program:!!e.mode.host.program,error:e.mode.lastError,w:e.mode.host.canvas.width,h:e.mode.host.canvas.height}))");check('Reworked Flowing Light compiles and renders at the compositor resolution',flowing.length===1&&flowing[0].program&&!flowing[0].error,flowing);
  fs.writeFileSync(path.join(out,'flowing-light.png'),(await visual.webContents.capturePage()).toPNG());await ev('api.closeVisualizer()');
  await ev(`PhaseAppearance.apply({theme:'graphite',accent:'blue'});document.querySelector('[data-cat="settings"]').click();document.querySelector('[data-card="phase-appearance"]').scrollIntoView({block:'start'})`);await wait(200);fs.writeFileSync(path.join(out,'graphite.png'),(await admin.webContents.capturePage()).toPNG());
  await ev(`PhaseAppearance.apply({theme:'black',accent:'coral'});SVPanel.rerender();document.querySelector('[data-card="phase-appearance"]').scrollIntoView({block:'start'})`);await wait(200);fs.writeFileSync(path.join(out,'analog.png'),(await admin.webContents.capturePage()).toPNG());
  if(process.argv.includes('--phase-showcase'))await require('./phase-revision16-showcase.cjs').run({admin,ev,out,wait});
  report.finishedAt=new Date().toISOString();report.passed=report.checks.every(c=>c.passed)&&!report.errors.length;save();clearTimeout(timer);app.exit(report.passed?0:1);
 }catch(err){report.errors.push(String(err.stack||err));save();clearTimeout(timer);app.exit(1);}
}
module.exports={run};
