/* Phase Visualizer. Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
const {app,BrowserWindow}=require('electron'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function run(){
 const dir=path.join(path.dirname(process.execPath),'test-results/design');fs.mkdirSync(dir,{recursive:true});
 const report={startedAt:new Date().toISOString(),checks:[],errors:[],limitations:['Local Windows smoke; not an OS DPI matrix, clean-PC certification or eight-hour VIS run.']};
 const save=()=>fs.writeFileSync(path.join(dir,'runtime.json'),JSON.stringify(report,null,2)+'\n');
 const check=(name,passed,details)=>{report.checks.push({name,passed:!!passed,details});save();console.log('DESIGN_CHECK '+name+' '+!!passed);};
 app.on('web-contents-created',(_e,wc)=>{wc.on('console-message',e=>{if(e.level==='error')report.errors.push(e.message);});wc.on('render-process-gone',(_e,d)=>report.errors.push(d.reason));});
 const timer=setTimeout(()=>{report.errors.push('timeout');save();app.exit(1);},220000);
 try{
  await app.whenReady();let admin;
  for(let i=0;i<120;i++){admin=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('/admin/index.html'));if(admin&&await admin.webContents.executeJavaScript('Boolean(window.SVPanel?.cfg() && window.PhaseAppearance && document.querySelector("#sections")?.children.length)').catch(()=>false))break;await wait(250);}
  if(!admin)throw Error('No admin window');admin.setFullScreen(false);admin.setContentSize(1440,1000);
  const ev=s=>admin.webContents.executeJavaScript(s,true);
  const nav=async id=>{await ev(`document.querySelector('[data-cat="${id}"]').click()`);await wait(350);};
  await revision13(admin,dir,check,ev,nav,report);
  await ev(`(()=>{const c=SVPanel.cfg();c.nowplaying.enabled=false;c.dynamicTheme.enabled=false;c.layerStack.enabled=false;c.layers=[];SVPanel.apply();})()`);
  await nav('scene');
  check('Header actions and seven categories',await ev(`!document.getElementById('blackoutBtn')&&!document.getElementById('settingsBtn')&&document.querySelectorAll('.nav-item[data-cat]').length===7`));
  const color=await ev(`(()=>{const card=document.querySelector('[data-card="colorPresets"]');if(!card)return {missing:true};const props=['color','backgroundColor','backgroundImage','borderColor','borderRadius','fontFamily','fontSize','fontWeight','padding','gap','display','gridTemplateColumns'];const snap=()=>[card,...card.querySelectorAll('*')].map(n=>({tag:n.tagName,class:n.className,text:n.textContent,css:Object.fromEntries(props.map(k=>[k,getComputedStyle(n)[k]]))}));const css=[...document.styleSheets].find(s=>s.href?.endsWith('/phase-design.css'));const width=card.getBoundingClientRect().width;card.style.width=width+'px';const old=PhaseAppearance.state();css.disabled=true;const base=snap();css.disabled=false;const diffs={};for(const theme of Object.keys(PhaseAppearance.themes)){PhaseAppearance.apply({...old,theme},false);const next=snap();diffs[theme]=next.flatMap((n,i)=>Object.keys(n.css).filter(k=>n.css[k]!==base[i]?.css[k]).map(k=>({i,tag:n.tag,property:k,base:base[i]?.css[k],actual:n.css[k]}))).slice(0,25);}PhaseAppearance.apply(old,false);card.style.width='';return {nodes:base.length,schemes:SV.GRADIENT_PRESETS.length,diffs};})()`);
  check('Original color block computed styles in all four themes',!color.missing&&Object.values(color.diffs).every(x=>!x.length),color);
  const scheme=await ev(`(()=>{const c=SVPanel.cfg();c.visualizer.colorMode='custom';const index=7;document.querySelectorAll('[data-card="colorPresets"] .preset')[index].click();return {applied:JSON.stringify(SVPanel.cfg().background.gradient.colors)===JSON.stringify(SV.GRADIENT_PRESETS[index].colors),mode:SVPanel.cfg().visualizer.colorMode,points:document.querySelectorAll('[data-card="colorPresets"] input[type="color"]').length};})()`);
  check('Original color scheme applies immediately without changing color mode',scheme.applied&&scheme.mode==='custom'&&scheme.points===5,scheme);
  const themes=await ev(`(()=>{const before=JSON.stringify(SVPanel.cfg());for(const theme of Object.keys(PhaseAppearance.themes))PhaseAppearance.apply({theme,accent:'purple'});return {unchanged:before===JSON.stringify(SVPanel.cfg()),saved:JSON.parse(localStorage.getItem('phase-appearance-v1'))};})()`);
  check('Appearance leaves scene untouched and persists',themes.unchanged&&themes.saved.theme==='cognac',themes);
  await nav('settings');
  for(const theme of ['graphite','black','ivory','cognac']){
    await ev(`PhaseAppearance.apply({theme:'${theme}',accent:'blue'});SVPanel.rerender();document.querySelector('[data-card="phase-appearance"]').scrollIntoView({block:'start'})`);await wait(200);
    fs.writeFileSync(path.join(dir,'appearance-'+theme+'.png'),(await admin.webContents.capturePage()).toPNG());
  }
  await ev(`PhaseAppearance.apply({theme:'graphite',accent:'blue'})`);
  await nav('scene');
  await ev(`(()=>{const c=SVPanel.cfg();c.layerStack.enabled=true;c.layers=[SVLayers.normalizeLayer({id:'design-bg',name:'Фон',kind:'background',type:'solid',settings:{background:{type:'solid',solidColor:'#c02040'}}}),SVLayers.normalizeLayer({id:'design-wave',name:'Волна',kind:'visualizer',type:'wave'}),SVLayers.normalizeLayer({id:'design-bars',name:'Спектр',kind:'visualizer',type:'bars'})];SVPanel.apply();document.querySelector('.phase-layer-thumb').scrollIntoView({block:'center'});})()`);await wait(1800);
  const thumbs=await ev(`({stats:PhaseLayerPreview.stats(),states:[...document.querySelectorAll('.phase-thumb-state')].map(n=>n.textContent),pixels:[...document.querySelectorAll('.phase-layer-thumb')].map(c=>{const a=c.getContext('2d').getImageData(0,0,c.width,c.height).data;let opaque=0;for(let i=3;i<a.length;i+=4)if(a[i])opaque++;return {id:c.dataset.layerId,opaque};})})`);
  check('Live layer thumbnails use existing render',thumbs.stats.copies>0&&thumbs.pixels.every(x=>x.opaque>0)&&thumbs.stats.errors===0,thumbs);
  fs.writeFileSync(path.join(dir,'scene.png'),(await admin.webContents.capturePage()).toPNG());
  for(const mode of ['milkdrop','custom']){
    await ev(`(()=>{const c=SVPanel.cfg();const l=c.layers.find(l=>l.id==='design-bars');l.type='${mode}';if('${mode}'==='custom'){const p=SVPresets.byKind('visualizer').find(p=>p.engine==='shader');l.presetId=p.id;c.custom.visualizerId=p.id;}SVPanel.apply();document.querySelector('[data-layer-id="design-bars"]').scrollIntoView({block:'center'});})()`);await wait(900);
    const sampled=await ev(`(()=>{const c=document.querySelector('[data-layer-id="design-bars"]');const bytes=c.getContext('2d').getImageData(0,0,c.width,c.height).data;const colors=new Set();for(let i=0;i<bytes.length;i+=40)colors.add(bytes.slice(i,i+4).join());return {colors:colors.size,state:c.nextElementSibling.textContent,stats:PhaseLayerPreview.stats()};})()`);
    check(mode+' thumbnail uses actual GPU result',sampled.colors>2&&sampled.stats.errors===0,sampled);
  }
  await ev(`(()=>{const l=SVPanel.cfg().layers.find(l=>l.id==='design-bars');l.type='bars';delete l.presetId;SVPanel.apply();})()`);await wait(300);
  const rename=await ev(`(()=>{const before=SVPanel.cfg().layers.map(l=>l.id);document.querySelector('.phase-rename-button').click();let i=document.querySelector('.phase-rename input');i.value='';i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));const empty=!!document.querySelector('.phase-rename-error')?.textContent;i.value='Мой спектр';i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));const saved=SVPanel.cfg().layers.find(l=>l.id==='design-bars')?.name;document.querySelector('.phase-rename-button').click();i=document.querySelector('.phase-rename input');i.value='Отмена имени';i.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));return {empty,saved,cancel:SVPanel.cfg().layers.find(l=>l.id==='design-bars')?.name===saved,ids:JSON.stringify(before)===JSON.stringify(SVPanel.cfg().layers.map(l=>l.id))};})()`);
  check('Layer rename, empty validation, Escape and IDs',rename.empty&&rename.saved==='Мой спектр'&&rename.cancel&&rename.ids,rename);
  const lock=await ev(`(()=>{const c=SVPanel.cfg();c.layers.find(l=>l.id==='design-bars').locked=true;SVPanel.apply();const head=document.querySelector('[data-layer-id="design-bars"]').closest('.layer-head');const result={rename:head.querySelector('.phase-rename-button').disabled,remove:head.querySelector('.layer-del').disabled,order:[...head.querySelectorAll('.layer-ord button')].every(b=>b.disabled)};c.layers.find(l=>l.id==='design-bars').locked=false;SVPanel.apply();return result;})()`);check('Locked layer keeps edit protection',Object.values(lock).every(Boolean),lock);
  await ev('SVPreview.setPaused(true)');await wait(350);const paused=await ev('PhaseLayerPreview.stats().copies');await wait(350);check('Pause stops thumbnail copies',paused===await ev('PhaseLayerPreview.stats().copies'));await ev('SVPreview.setPaused(false)');
  await nav('audio');await wait(500);const hidden=await ev('PhaseLayerPreview.stats().copies');await wait(450);check('Hidden cards stop thumbnail work',hidden===await ev('PhaseLayerPreview.stats().copies'));
  await nav('library');await ev(`document.querySelector('[data-card="phase-library"]').scrollIntoView({block:'start'})`);
  const selection=await ev(`(()=>{window.__phaseBeforeSelection=JSON.stringify(SVPanel.cfg());const row=document.querySelector('.phase-preset-row');row.click();return {same:__phaseBeforeSelection===JSON.stringify(SVPanel.cfg()),count:document.querySelectorAll('.phase-preset-row').length,canvas:!!document.querySelector('.phase-library-canvas')};})()`);await wait(1600);
  check('Preset selection is separate from application',selection.same&&selection.canvas&&selection.count>0,selection);
  const preview=await ev(`(()=>{const c=document.querySelector('.phase-library-canvas'),p=c.getContext('2d').getImageData(0,0,c.width,c.height).data;const colors=new Set();for(let i=0;i<p.length;i+=200)colors.add(p.slice(i,i+4).join());return {colors:colors.size,unchanged:__phaseBeforeSelection===JSON.stringify(SVPanel.cfg())};})()`);check('Selected preset renders without changing output',preview.colors>1&&preview.unchanged,preview);
  fs.writeFileSync(path.join(dir,'library.png'),(await admin.webContents.capturePage()).toPNG());
  const application=await ev(`(()=>{const row=document.querySelector('.phase-preset-row.selected');const id=row.dataset.presetId;document.querySelector('.phase-preset-detail .primary').click();const p=SVPresets.get(id);return {id,active:PhaseLibrary.applied(p,SVPanel.cfg())};})()`);check('Explicit Apply selects the real preset',application.active,application);
  const empty=await ev(`(()=>{const i=document.querySelector('.phase-library-tools input');i.value='no-such-preset-7390283';i.dispatchEvent(new Event('input',{bubbles:true}));return document.querySelector('.phase-preset-list').textContent.includes('Пресеты не найдены');})()`);check('Empty library search has an inline explanation',empty);
  await nav('scene');
  const display=await ev('api.getDisplays().then(ds=>ds[0]?.id)');await ev(`api.openVisualizer([${JSON.stringify(display)}])`);await wait(1000);
  const visual=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('/visualizer/index.html'));
  if(visual){visual.setFullScreen(false);visual.setAlwaysOnTop(false);visual.setBounds({x:60,y:60,width:960,height:600});admin.focus();}
  await ev(`(()=>{const c=SVPanel.cfg();c.layerStack.enabled=true;c.layers=[SVLayers.normalizeLayer({id:'perf-bg',kind:'background',type:'gradient'}),SVLayers.normalizeLayer({id:'perf-wave',kind:'visualizer',type:'wave'}),SVLayers.normalizeLayer({id:'perf-bars',kind:'visualizer',type:'bars'})];SVPanel.apply();document.querySelector('.phase-layer-thumb').scrollIntoView({block:'center'});})()`);await wait(700);
  const perf=[];
  if(visual)for(const enabled of [false,true,true,false]){
    await ev(`PhaseLayerPreview.enable(${enabled})`);await wait(400);
    const sample=await visual.webContents.executeJavaScript(`new Promise(resolve=>{const intervals=[],costs=[],s=SVStage.stack(),original=s.draw;let previous=0;const start=performance.now();s.draw=function(...args){const t=performance.now();if(previous)intervals.push(t-previous);previous=t;try{return original.apply(this,args);}finally{costs.push(performance.now()-t);}};setTimeout(()=>{s.draw=original;const q=(a,p)=>a.slice().sort((a,b)=>a-b)[Math.min(a.length-1,Math.floor(a.length*p))];resolve({frames:costs.length,median:q(costs,.5),p95:q(costs,.95),intervalMedian:q(intervals,.5),intervalP95:q(intervals,.95)});},2400)})`);perf.push({enabled,...sample});
  }
  report.performance=perf;check('Output renderer continues with thumbnails',perf.length===4&&perf.every(p=>p.frames>20),perf);
  if(perf.length===4){const avg=(on,k)=>perf.filter(p=>p.enabled===on).reduce((s,p)=>s+p[k],0)/2;report.performanceComparison=Object.fromEntries(['median','p95','intervalMedian','intervalP95'].map(k=>[k,{off:avg(false,k),on:avg(true,k),deltaPercent:(avg(true,k)/avg(false,k)-1)*100}]));}
  await ev('PhaseLayerPreview.enable(true);api.closeVisualizer()');
  await nav('settings');
  report.layout=[];
  for(const zoom of [1,1.25,1.5,2]){
    admin.setContentSize(1280,720);admin.webContents.setZoomFactor(zoom);await wait(300);
    const layout=await ev(`({width:innerWidth,horizontalOverflow:document.documentElement.scrollWidth>innerWidth+2,dockVisible:getComputedStyle(document.querySelector('.dock')).display!=='none',openVisible:(()=>{const r=document.getElementById('openBtn').getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight})()})`);report.layout.push({zoom,...layout});
    fs.writeFileSync(path.join(dir,'settings-zoom-'+zoom+'.png'),(await admin.webContents.capturePage()).toPNG());
  }
  check('Narrow layouts retain output actions and dock',report.layout.every(x=>!x.horizontalOverflow&&x.dockVisible&&x.openVisible),report.layout);
  admin.webContents.setZoomFactor(1);admin.setContentSize(1440,1000);
  await ev(`PhaseAppearance.apply({theme:'ivory',accent:'purple'})`);await admin.webContents.reload();await wait(1700);
  const persistence=await ev(`({theme:PhaseAppearance.state().theme,accent:PhaseAppearance.state().accent})`);check('Appearance survives renderer reload',persistence.theme==='ivory'&&persistence.accent==='purple',persistence);
  await ev(`PhaseAppearance.apply({theme:'graphite',accent:'blue'})`);
  report.finishedAt=new Date().toISOString();report.passed=report.checks.every(x=>x.passed)&&report.errors.length===0;save();clearTimeout(timer);console.log('DESIGN_RESULT '+report.passed);app.exit(report.passed?0:1);
 }catch(e){report.errors.push(e.stack||String(e));save();clearTimeout(timer);console.error(e);app.exit(1);}
}
module.exports={run};

async function revision13(admin,dir,check,ev,nav,report){
 await nav('scene');
 check('1.3 Layers enabled on migrated profile',await ev('SVPanel.cfg().layerStack.enabled===true && SVPanel.cfg().layerStack.phaseUiVersion===1'));
 check('1.3 Inactive old layers retained while classic appearance is migrated',await ev(`(()=>{const c=SV.defaultConfig();c.layerStack.enabled=false;c.layers=[SVLayers.normalizeLayer({id:'hidden-old',kind:'background',type:'starfield'})];c.background.type='solid';c.visualizer.type='wave';PhaseSceneUX.ensure(c,true);return c.layerStack.phaseInactiveLayers[0].id==='hidden-old'&&c.layers.some(l=>l.kind==='background'&&l.type==='solid')&&c.layers.some(l=>l.kind==='visualizer'&&l.type==='wave');})()`));
 const layout=[];
 for(const width of [1920,1440,1280,1024,800,640]){
  admin.setContentSize(width,960);await wait(120);
  layout.push(await ev(`(()=>{const ids=['.topsearch','.phase-theme-select','#displayBtn','#closeBtn','#openBtn'],rs=ids.map(s=>document.querySelector(s).getBoundingClientRect()),logo=document.querySelector('.brand-logo').getBoundingClientRect();return {width:innerWidth,heights:rs.map(r=>r.height),centres:rs.map(r=>r.top+r.height/2),logo:logo.top+logo.height/2,inside:rs.every(r=>r.left>=0&&r.right<=innerWidth),right:rs.at(-1).right,closeLeft:rs.at(-2).right<=rs.at(-1).left,overflow:document.documentElement.scrollWidth>innerWidth+2};})()`));
 }
 report.revisionLayout=layout;
 check('1.3 Single toolbar row, equal controls, centred logo',layout.every(x=>x.inside&&!x.overflow&&x.closeLeft&&Math.max(...x.centres)-Math.min(...x.centres)<2&&x.heights.every(h=>h===38)&&Math.abs(x.logo-x.centres[0])<2),layout);
 admin.setContentSize(1440,1000);
 await ev(`(()=>{localStorage.setItem('sv-layers-open','[]');const c=SVPanel.cfg();c.transition.enabled=false;c.dynamicTheme.enabled=false;c.layerStack.enabled=true;c.layers=[SVLayers.normalizeLayer({id:'revision-bg',name:'Arkaplan',kind:'background',type:'underwater'}),SVLayers.normalizeLayer({id:'revision-wave',name:'Görselleştirici',kind:'visualizer',type:'wave'}),SVLayers.normalizeLayer({id:'revision-bars',name:'Мой спектр',phaseCustomName:true,kind:'visualizer',type:'bars'})];SVPanel.apply();document.querySelector('[data-card="layers"]').scrollIntoView({block:'start'});})()`);await wait(150);
 const names=await ev(`SVPanel.cfg().layers.map(l=>l.name)`);
 check('1.3 Factory names translated; user name retained',names.join('|')==='Фон|Визуализация|Мой спектр',names);
 check('1.3 Layers directly below colour themes',await ev(`(()=>{const cards=[...document.querySelectorAll('#sections>[data-card]')].map(n=>n.dataset.card);return cards.indexOf('layers')===cards.indexOf('colorPresets')+1;})()`));
 const pencil=await ev(`(()=>{const head=document.querySelector('.layer-head'),p=head.querySelector('.phase-rename-button'),n=head.querySelector('.layer-name');return {before:p.nextElementSibling===n,distance:n.getBoundingClientRect().left-p.getBoundingClientRect().right};})()`);
 check('1.3 Pencil immediately before layer name',pencil.before&&pencil.distance>=0&&pencil.distance<=12,pencil);
 const drag=await ev(`(()=>{const a=document.querySelector('[data-id="revision-bars"]'),b=document.querySelector('[data-id="revision-bg"]');a.scrollIntoView({block:'center'});const g=a.querySelector('.phase-layer-grip'),r=g.getBoundingClientRect(),end=b.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;g.dispatchEvent(new PointerEvent('pointerdown',{button:0,clientX:x,clientY:y,bubbles:true}));document.dispatchEvent(new PointerEvent('pointermove',{clientX:x,clientY:y+8,bubbles:true}));document.dispatchEvent(new PointerEvent('pointermove',{clientX:x,clientY:end.bottom-6,bubbles:true}));document.dispatchEvent(new PointerEvent('pointerup',{clientX:x,clientY:end.bottom-6,bubbles:true}));return SVPanel.cfg().layers.map(l=>l.id);})()`);
 check('1.3 Pointer drag reorders actual layer configuration',drag.join('|')==='revision-bars|revision-bg|revision-wave',drag);
 const cancel=await ev(`(()=>{const before=JSON.stringify(SVPanel.cfg().layers),g=document.querySelector('.phase-layer-grip'),r=g.getBoundingClientRect();g.dispatchEvent(new PointerEvent('pointerdown',{button:0,clientX:r.x,clientY:r.y,bubbles:true}));document.dispatchEvent(new PointerEvent('pointermove',{clientX:r.x,clientY:r.y+12,bubbles:true}));document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));return before===JSON.stringify(SVPanel.cfg().layers)&&!document.querySelector('.phase-layer-ghost');})()`);
 check('1.3 Escape cancels drag without changing configuration',cancel);
 check('1.3 Locked layer is a reorder barrier',await ev(`(()=>{const c=SVPanel.cfg();c.layers[1].locked=true;const before=JSON.stringify(c.layers),ok=PhaseSceneUX.reorder(c.layers,c.layers[0].id,2);c.layers[1].locked=false;return !ok&&JSON.parse(before).map(l=>l.id).join()===c.layers.map(l=>l.id).join();})()`));
 await ev(`document.querySelector('[data-id="revision-bg"] .layer-caret').click()`);await wait(150);
 const positions=()=>ev(`(()=>{const c=document.querySelector('[data-id="revision-bg"]');return Object.fromEntries([...c.querySelectorAll('.layer-body>.ctrl')].map(n=>[n.dataset.anchor,{x:n.offsetLeft,y:n.offsetTop}]));})()`);
 const before=await positions();
 await ev(`document.querySelector('[data-id="revision-bg"] .phase-inline-color .segment button').click()`);await wait(150);
 const after=await positions();
 check('1.3 Solid colour beside mode without moving other controls',JSON.stringify(before)===JSON.stringify(after)&&await ev(`Boolean(document.querySelector('[data-id="revision-bg"] .phase-inline-color input[type=color]'))`),{before,after});
 await ev(`document.querySelector('[data-id="revision-bg"] .layer-caret').click()`);await nav('studio');
 await ev(`(()=>{const c=SVPanel.cfg();SVLayers.setStackEnabled(c,false);c.visualizer.type='custom';SVPanel.apply();})()`);await nav('scene');await wait(150);
 const captions=await ev(`(()=>{const buttons=[...document.querySelectorAll('.card:not([data-card="colorPresets"]) .segment button')];return {turkish:buttons.filter(b=>/[ğışİçöü]/i.test(b.textContent)).map(b=>b.textContent),overflow:buttons.filter(b=>b.scrollWidth>b.clientWidth+1||b.scrollHeight>b.clientHeight+1).map(b=>b.textContent)};})()`);
 check('1.3 Built-in Studio captions and mode buttons fit',!captions.turkish.length&&!captions.overflow.length,captions);
 await nav('library');
 const setup=await ev(`(()=>{const c=SVPanel.cfg();c.layerStack.enabled=true;c.layers=[SVLayers.normalizeLayer({id:'kept-layer',name:'Своя сцена',kind:'visualizer',type:'bars'})];c.background.solidColor='#00ff00';c.background.type='solid';c.custom.params.phase_flowing_light={uGlow:1.2};c.dynamicTheme.enabled=false;window.__revisionPrevious=PhaseLibrary.snapshot(c);window.__revisionAudio=JSON.stringify(c.audio);window.__revisionDisplay=JSON.stringify(c.display);SVPanel.apply();const i=document.querySelector('.phase-library-tools input');i.value='Текучий свет';i.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('[data-preset-id="phase_flowing_light"]').click();return true;})()`);await wait(1000);
 fs.writeFileSync(path.join(dir,'revision-library-flow.png'),(await admin.webContents.capturePage()).toPNG());
 const applied=await ev(`(()=>{const before=JSON.stringify(PhaseLibrary.snapshot(SVPanel.cfg()));document.querySelector('.phase-preset-detail .primary').click();const c=SVPanel.cfg();return {selectionDidNotApply:before===JSON.stringify(__revisionPrevious),type:c.layers[0]?.type,preset:c.layers[0]?.presetId,layers:c.layers.length,glow:c.custom.params.phase_flowing_light.uGlow,oldLayer:c.layers.some(l=>l.id==='kept-layer'),audio:JSON.stringify(c.audio)===__revisionAudio,display:JSON.stringify(c.display)===__revisionDisplay};})()`);
 check('1.3 Apply includes preview background, parameters and scene composition',applied.selectionDidNotApply&&applied.type==='custom'&&applied.preset==='phase_flowing_light'&&applied.layers===1&&applied.glow===1.2&&!applied.oldLayer&&applied.audio&&applied.display,applied);
 const undone=await ev(`(()=>{document.querySelector('.phase-undo-preset').click();return JSON.stringify(PhaseLibrary.snapshot(SVPanel.cfg()))===JSON.stringify(__revisionPrevious);})()`);
 check('1.3 Undo restores complete previous visual scene',undone);
 const added=await ev(`(()=>{const before=JSON.stringify(SVPanel.cfg().layers),n=SVPanel.cfg().layers.length;document.querySelector('.phase-add-preset-layer').click();const c=SVPanel.cfg();return {count:c.layers.length,kept:JSON.stringify(c.layers.slice(0,n))===before,id:c.layers.at(-1)?.presetId};})()`);
 check('1.3 Add as layer preserves existing composition',added.count===2&&added.kept&&added.id==='phase_flowing_light',added);
 // Compile/render with the real shared WebGL host, compare at the same time/audio.
 const shader=await ev(`(()=>{const results=[];for(const id of ['phase_flowing_light','phase_uninhabited_space']){const p=SVPresets.get(id),host=new SVShaderHost(480,270);host.resize(480,270);const compiled=host.setSource(p.shader,p.controls),cfg=SV.defaultConfig(),audio=SVPreview.audioEngine();cfg.background.gradient.colors=['#140713','#671b57','#d52b95','#ff65c4','#ffb7eb'];const start=performance.now();let rendered=false;for(let i=0;i<8;i++)rendered=host.render(audio,cfg,12+i*.016,.016,p.controls,SVPresets.paramValues(p,{}));const target=document.createElement('canvas');target.width=480;target.height=270;const ctx=target.getContext('2d');ctx.drawImage(host.canvas,0,0);const px=ctx.getImageData(0,0,480,270).data,colors=new Set();let lit=0;for(let i=0;i<px.length;i+=40){colors.add(px.slice(i,i+3).join());if(px[i]+px[i+1]+px[i+2]>40)lit++;}results.push({id,compiled,rendered,colors:colors.size,lit,submitMs:(performance.now()-start)/8,png:target.toDataURL()});host.dispose();}return results;})()`);
 for(const s of shader){fs.writeFileSync(path.join(dir,s.id+'.png'),Buffer.from(s.png.split(',')[1],'base64'));delete s.png;}
 report.revisionShaders=shader;
 check('1.3 New presets compile and draw on actual WebGL2',shader.every(s=>s.compiled.ok&&s.rendered&&s.colors>10&&s.lit>100),shader);
 await nav('scene');
 await ev(`(()=>{const c=SVPanel.cfg();SVLayers.setStackEnabled(c,true);c.layers=[SVLayers.normalizeLayer({id:'ui-long-bg',name:'Фон',kind:'background',type:'underwater'}),SVLayers.normalizeLayer({id:'ui-long-wave',name:'Визуализация',kind:'visualizer',type:'wave'})];SVPanel.apply();document.querySelector('[data-card="layers"]').scrollIntoView({block:'start'});})()`);await wait(200);
 fs.writeFileSync(path.join(dir,'revision-scene.png'),(await admin.webContents.capturePage()).toPNG());
 for(const theme of ['graphite','black','ivory','cognac']){
  await ev(`PhaseAppearance.apply({theme:'${theme}',accent:'coral'});document.querySelector('.layer-caret').click()`);await wait(150);
  fs.writeFileSync(path.join(dir,'revision-'+theme+'.png'),(await admin.webContents.capturePage()).toPNG());
 }
 await ev(`PhaseAppearance.apply({theme:'graphite',accent:'blue'})`);
}
