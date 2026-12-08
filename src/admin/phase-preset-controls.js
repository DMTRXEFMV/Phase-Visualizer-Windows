/* Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
(() => {
  function controls(p,cfg,change,store) {
    const el=SVPanel.el;
    if(!store){cfg.custom ||= {};cfg.custom.params ||= {};store=cfg.custom.params[p.id] ||= {};}
    return (p.controls||[]).map(c=>{
      const caption=p.builtin?SVI18n.t(c.label||c.name):c.label||c.name;
      const value=()=>store[c.name]??c.default;
      const val=el('span',{class:'val',text:typeof value()==='number'?Number(value()).toFixed(2):''});
      const input=el('input',{type:c.type==='toggle'?'checkbox':c.type==='color'?'color':'range',min:c.min??0,max:c.max??1,step:c.step??0.01,value:value(),'aria-label':caption});
      input.dataset.uniform=c.name;
      if(c.type==='toggle')input.checked=!!value();
      input.addEventListener('input',()=>{
        store[c.name]=c.type==='toggle'?input.checked:c.type==='color'?input.value:Number(input.value);
        val.textContent=typeof store[c.name]==='number'?store[c.name].toFixed(2):'';change();
      });
      return el('label',{class:'phase-shader-control'},[el('span',{class:'row'},[el('span',{text:caption,translate:'no'}),val]),input]);
    });
  }
  function layer(l,cfg,change){
    const p=SVPresets.get(l.presetId);if(!p)return [];
    l.settings ||= {};l.settings.custom ||= {};l.settings.custom.params ||= {};
    const store=l.settings.custom.params[p.id] ||= JSON.parse(JSON.stringify(cfg.custom?.params?.[p.id]||{}));
    return controls(p,cfg,change,store);
  }
  function scene(cfg,change){
    const el=SVPanel.el,wrap=el('div',{class:'phase-preset-controls'});
    const eye=cfg.layers?.filter(l=>l.presetId?.startsWith('phase_hal_'))||[];
    if(eye.length>=4){
      const box=el('fieldset',{},[el('legend',{text:'Положение глаза'})]);
      for(const [name,label,min,max] of [['scale','Размер',0.15,1.3],['x','По горизонтали',-0.5,0.5],['y','По вертикали',-0.5,0.5]]){
        const slider=el('input',{type:'range',min,max,step:0.01,value:eye[0].transform[name],'aria-label':label});
        slider.addEventListener('input',()=>{
          for(const part of eye)part.transform[name]=Number(slider.value);
          change();
        });
        box.append(el('label',{class:'phase-shader-control'},[el('span',{text:label}),slider]));
      }
      for(const [param,label] of [['uReaction','Отклик яркости'],['uMotion','Движение от высоких частот']]){
        const parts=eye.filter(l=>SVPresets.get(l.presetId)?.controls.some(c=>c.name===param));
        if(!parts.length)continue;
        const first=parts[0],value=first.settings.custom.params[first.presetId]?.[param]??1;
        const input=el('input',{type:'range',min:0,max:2,step:0.02,value,'aria-label':label});
        input.addEventListener('input',()=>{
          for(const l of parts){
            const params=l.settings.custom.params[l.presetId] ||= {};
            params[param]=Number(input.value);
          }
          change();
          for(const control of wrap.querySelectorAll('fieldset:not(:first-child) input')){
            if(control.dataset.uniform===param){control.value=input.value;control.closest('label').querySelector('.val').textContent=Number(input.value).toFixed(2);}
          }
        });
        box.append(el('label',{class:'phase-shader-control'},[el('span',{text:label}),input]));
      }
      wrap.append(box);
    }
    for(const l of cfg.layers||[]){
      if(l.type!=='custom')continue;const p=SVPresets.get(l.presetId);if(!p?.controls?.length)continue;
      wrap.append(el('fieldset',{},[el('legend',{text:l.name||SVI18n.t(p.name)}),...layer(l,cfg,change)]));
    }
      return wrap;
  }
  window.PhasePresetControls={controls,layer,scene};
})();
