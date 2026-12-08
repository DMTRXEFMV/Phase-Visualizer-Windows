/* Phase Visualizer. Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
(() => {
  let selected='',query='',filter='all',dispose=null,page=0;
  let previous=null;
  const thumbnails=new Map();
  const SCENE_KEYS=Object.freeze(['background','visualizer','geometry','postfx','layers','layerStack','layerGroups','crossfade','logo','text','nowplaying','modulation','transition','custom','milkdrop','milkdropControl','images','feedback','dynamicTheme','isBlackout']);
  const clone=v=>JSON.parse(JSON.stringify(v));
  const halParts=[['surround','Фон · Бордовая дымка'],['lens','Линза'],['glow','Красное свечение'],['core','Ядро'],['glint','Блик']];
  function snapshot(cfg){const out={};for(const k of SCENE_KEYS)if(cfg[k]!==undefined)out[k]=clone(cfg[k]);return out;}
  function restore(target,scene){for(const k of SCENE_KEYS){if(scene[k]===undefined)delete target[k];else target[k]=clone(scene[k]);}}
  function type(p){if(p.id==='phase_hal_lens')return 'Сцена · 5 слоёв';if(p.id==='phase_uninhabited_space')return 'Scene · 2 layers';return p.kind==='milkdrop'?'MilkDrop':p.engine==='shader'?(p.kind==='background'?'Shader · Background':'Shader · Visualizer'):'Variation';}
  function configure(p,base){
    const cfg=SV.defaultConfig();
    cfg.nowplaying.enabled=false;cfg.dynamicTheme.enabled=false;
    cfg.layerStack.enabled=false;cfg.layers=[];
    if(base){
      cfg.background.gradient.colors=clone(base.background.gradient.colors);
      cfg.dynamicTheme=clone(base.dynamicTheme);
      if(base.milkdropControl)cfg.milkdropControl=clone(base.milkdropControl);
      if(base.custom?.params?.[p.id])cfg.custom.params[p.id]=clone(base.custom.params[p.id]);
    }
    if(p.kind==='background')cfg.visualizer.type='none';
    if(p.kind==='milkdrop')SVMilkdropPanel.load(cfg,p);else SVStudio.applyPresetToCfg(cfg,p);
    if(window.PhaseSceneUX){window.SVLayers.setStackEnabled(cfg,true);window.PhaseSceneUX.localize(cfg);cfg.layerStack.phaseUiVersion=1;}
    if(p.id==='phase_uninhabited_space'&&window.SVLayers){
      const saved=base?.custom?.params?.[p.id]||{};
      cfg.layers=[SVLayers.normalizeLayer({id:'phase-nms-bg',kind:'background',type:'custom',presetId:'phase_nms_nebula',name:SVI18n.t('Nebula'),settings:{custom:{params:{phase_nms_nebula:clone(base?.custom?.params?.phase_nms_nebula||{})}}}}),
        SVLayers.normalizeLayer({id:'phase-nms-stars',kind:'visualizer',type:'custom',presetId:'phase_nms_stars',name:SVI18n.t('Stars'),settings:{custom:{params:{phase_nms_stars:clone(base?.custom?.params?.phase_nms_stars||saved)}}}})];
      cfg.layerStack.enabled=true;
    }
    if(p.id==='phase_hal_lens'){
      cfg.dynamicTheme.enabled=false;
      cfg.layers=halParts.map(([part,name])=>SVLayers.normalizeLayer({
        kind:part==='surround'?'background':'visualizer',type:'custom',name,
        presetId:'phase_hal_'+part,settings:{custom:{params:{}}}
      }));
      cfg.layerStack.enabled=true;
    }
    return cfg;
  }
  function syncPalette(cfg,base){
    if(!cfg.dynamicTheme?.enabled||!base?.background?.gradient?.colors)return;
    cfg.background.gradient.colors=clone(base.background.gradient.colors);
    for(const l of cfg.layers||[]){
      if(l.settings?.background?.gradient)l.settings.background.gradient.colors=clone(cfg.background.gradient.colors);
    }
  }
  function applyPreset(p,prepared){
    const cfg=SVPanel.cfg(),scene=prepared||configure(p,cfg);
    syncPalette(scene,cfg);previous=snapshot(cfg);restore(cfg,snapshot(scene));SVPanel.apply();
  }
  function undo(){if(!previous)return false;restore(SVPanel.cfg(),previous);previous=null;SVPanel.apply();return true;}
  function addLayer(p,prepared){
    const cfg=SVPanel.cfg(),scene=prepared||configure(p,cfg);
    const source=(scene.layers||[]).filter(l=>p.kind==='background'?l.kind==='background':l.kind==='visualizer').at(-1);
    if(!source)throw Error('No layer source');
    previous=snapshot(cfg);window.SVLayers.setStackEnabled(cfg,true);
    const layer=window.SVLayers.normalizeLayer({...clone(source),id:null,name:p.builtin?SVI18n.t(p.name):p.name,phaseCustomName:true});
    if(p.id==='phase_uninhabited_space'||p.id==='phase_hal_lens')for(const component of scene.layers)cfg.layers.push(window.SVLayers.normalizeLayer({...clone(component),id:null}));else cfg.layers.push(layer);cfg.custom ||= {};cfg.custom.params ||= {};
    if(scene.custom?.params?.[p.id])cfg.custom.params[p.id]=clone(scene.custom.params[p.id]);
    if(p.kind==='milkdrop'){cfg.milkdrop=clone(scene.milkdrop);cfg.milkdropControl=clone(scene.milkdropControl);}
    SVPanel.apply();return layer.id;
  }
  function applied(p,c){
    if(p.kind==='milkdrop')return c.milkdrop?.presetId===p.id&&(c.visualizer.type==='milkdrop'||c.layers?.some(l=>l.enabled!==false&&l.type==='milkdrop'));
    if(p.engine==='shader')return (c[p.kind]?.type==='custom'&&c.custom?.[p.kind==='background'?'backgroundId':'visualizerId']===p.id)||c.layers?.some(l=>l.enabled!==false&&l.presetId===p.id);
    return false; // Variations have no persistent resource identity in the original model.
  }
  function panel(){
    if(dispose)dispose();
    const el=SVPanel.el, list=el('div',{class:'phase-preset-list','aria-label':'Визуальные пресеты'}),detail=el('div',{class:'phase-preset-detail'});
    let stack=null,raf=0,last=0,stopped=false;
    const stop=()=>{if(raf)cancelAnimationFrame(raf);raf=0;if(stack){stack.dispose();stack=null;}};
    dispose=()=>{stopped=true;stop();};
    function show(p){
      stop();detail.replaceChildren();if(!p){detail.append(el('p',{text:'Выберите пресет для предпросмотра'}));return;}
      const title=p.builtin?SVI18n.t(p.name):p.name;
      const canvas=el('canvas',{class:'phase-library-canvas',width:480,height:270,'aria-label':'Предпросмотр выбранного пресета'});
      const note=el('p',{class:'phase-inline-note',role:'status',text:'Preview leaves the current scene unchanged. Audio follows the main preview.'});
      let prepared;
      try{prepared=configure(p,SVPanel.cfg());}catch{note.textContent='Не удалось подготовить пресет.';}
      const apply=el('button',{class:'btn primary',type:'button',text:'Apply',onclick:()=>{
        const current=SVPresets.get(p.id);if(!current){note.textContent='Пресет удалён. Выберите другой.';return;}
        try{if(!prepared)throw Error('No preview');applyPreset(current,prepared);}catch{note.textContent='Не удалось применить пресет. Проверьте его в исходном редакторе.';}
      }});
      detail.append(el('h3',{text:title,translate:'no'}),el('p',{text:type(p)}),canvas,el('p',{text:p.builtin?SVI18n.t(p.description||''):p.description||'',translate:'no'}),apply,
        el('button',{class:'btn ghost phase-add-preset-layer',type:'button',text:'Add as layer',onclick:()=>{try{if(!prepared)throw Error('No preview');addLayer(p,prepared);}catch{note.textContent='Не удалось добавить слой.';}}}),
        el('button',{class:'btn ghost phase-undo-preset',type:'button',text:'Undo application',disabled:!previous,onclick:undo}),
        el('button',{class:'btn ghost',type:'button',text:'Экспортировать',onclick:async()=>{try{const r=await api.exportJson('phase-preset.svpreset',SVPresets.normalize(p));note.textContent=r?.error?'Не удалось экспортировать пресет':r?.canceled?'Экспорт отменён':'Экспорт завершён';}catch{note.textContent='Не удалось экспортировать пресет';}}}),note);
      if(prepared&&window.PhasePresetControls)detail.insertBefore(PhasePresetControls.scene(prepared,()=>{if(stack)stack.setConfig(prepared);}),apply);
      try{
        const cfg=prepared;if(!cfg)throw Error('No preview');stack=new SVLayers.LayerStack(null);stack.setConfig(cfg);stack.resize(480,270);stack.setPostFX(cfg.postfx||[]);
        const ctx=canvas.getContext('2d');
        const started=performance.now();let captured=false;
        const loop=now=>{
          if(stopped||!canvas.isConnected){stop();return;}
          raf=requestAnimationFrame(loop);
          if(document.hidden||now-last<66)return;
          const dt=last?Math.min(.1,(now-last)/1000):.016;last=now;
          const audio=SVPreview.audioEngine();if(!audio)return;
          const width=Math.min(2048,Math.max(480,Math.round(canvas.clientWidth*(window.devicePixelRatio||1))));
          const height=Math.round(width*9/16);if(canvas.width!==width||canvas.height!==height){canvas.width=width;canvas.height=height;stack.resize(width,height);}
          try{syncPalette(cfg,SVPanel.cfg());stack.drawTo(ctx,audio,cfg,now/1000,dt);
            if(!captured&&now-started>600){
              captured=true;const thumb=document.createElement('canvas');thumb.width=112;thumb.height=63;thumb.getContext('2d').drawImage(canvas,0,0,112,63);
              try{thumbnails.set(p.id,thumb.toDataURL('image/png'));if(thumbnails.size>64)thumbnails.delete(thumbnails.keys().next().value);render();}catch{/* Imported media may prevent a snapshot; live preview remains available. */}
            }
          }catch{note.textContent='Предпросмотр недоступен. Откройте пресет в исходном редакторе.';stop();}
        };
        // Start after the panel is mounted by the existing synchronous renderer.
        raf=requestAnimationFrame(loop);
      }catch{note.textContent='Предпросмотр недоступен. Исходные инструменты MilkDrop и Studio сохранены.';stop();}
    }
    function render(){
      list.replaceChildren();const q=query.trim().toLocaleLowerCase('ru');
      const items=SVPresets.all().filter(p=>!p.hiddenInLibrary&&(filter==='all'||(filter==='milkdrop'?p.kind==='milkdrop':filter==='shader'?p.engine==='shader':p.engine==='variation'))&&[p.name,p.description,type(p),p.builtin?SVI18n.t(p.name):''].join(' ').toLocaleLowerCase('ru').includes(q));
      const pages=Math.max(1,Math.ceil(items.length/100));page=Math.min(page,pages-1);
      for(const p of items.slice(page*100,(page+1)*100)){
        const row=el('button',{type:'button',class:'phase-preset-row'+(selected===p.id?' selected':''),'data-preset-id':p.id,'aria-pressed':String(selected===p.id),onclick:()=>{selected=p.id;render();show(SVPresets.get(selected));}},[
          thumbnails.has(p.id)?el('img',{class:'phase-resource-thumb',src:thumbnails.get(p.id),alt:''}):el('span',{class:'phase-resource-kind',text:p.kind==='milkdrop'?'MD':p.engine==='shader'?'GLSL':'VAR','aria-hidden':'true'}),
          el('span',{},[el('b',{text:p.builtin?SVI18n.t(p.name):p.name,translate:'no'}),el('small',{text:type(p)})]),
          applied(p,SVPanel.cfg())?el('span',{class:'phase-active-label',text:'Активен'}):null]);list.append(row);
      }
      if(!items.length)list.append(el('p',{role:'status',text:'Пресеты не найдены. Измените запрос или сбросьте фильтры.'}));
      if(pages>1)list.append(el('div',{class:'phase-library-tools'},[el('button',{class:'btn ghost',type:'button',text:'Previous',disabled:page===0,onclick:()=>{page--;render();list.scrollTop=0;}}),el('span',{text:(page+1)+' / '+pages}),el('button',{class:'btn ghost',type:'button',text:'Next',disabled:page===pages-1,onclick:()=>{page++;render();list.scrollTop=0;}})]));
    }
    const input=el('input',{type:'search',class:'p-in',value:query,placeholder:'Поиск пресетов…','aria-label':'Поиск пресетов',oninput:e=>{query=e.target.value;page=0;render();}});
    const select=el('select',{'aria-label':'Тип пресета',onchange:e=>{filter=e.target.value;page=0;render();}});
    for(const[id,label]of [['all','All Files'],['milkdrop','MilkDrop'],['shader','Шейдеры'],['variation','Вариации']]){const o=el('option',{value:id,text:label});o.selected=id===filter;select.append(o);}
    render();show(SVPresets.get(selected));
    return el('div',{class:'phase-library'},[el('div',{class:'phase-library-tools'},[input,select,el('button',{class:'btn ghost',type:'button',text:'Сбросить фильтры',onclick:()=>{query='';filter='all';input.value='';select.value='all';render();}}),el('button',{class:'btn ghost',type:'button',text:'Импортировать',onclick:()=>SVStudio.importAny()})]),el('div',{class:'phase-library-body'},[list,detail])]);
  }
  window.PhaseLibrary={panel,configure,applied,applyPreset,addLayer,undo,snapshot};
})();
