/* Phase Visualizer. Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
(() => {
  // UI-only subclass. No extra renderer/audio engine and no changes to output LayerStack.
  // Capture immediately after the layer's mask/effects, before composition/global postfx.
  const targets=new Map();
  let scanAt=0, enabled=true;
  const stats={copies:0,copyMs:0,errors:0,scans:0};
  function scan(now){
    if(now<scanAt)return;scanAt=now+250;stats.scans++;
    targets.clear();
    if(!enabled||document.hidden)return;
    const viewport=document.getElementById('sections')?.getBoundingClientRect();
    for(const canvas of document.querySelectorAll('canvas.phase-layer-thumb')){
      const r=canvas.getBoundingClientRect();
      if(!r.width||!r.height||r.bottom<Math.max(0,viewport?.top||0)||r.top>Math.min(innerHeight,viewport?.bottom||innerHeight))continue;
      targets.set(canvas.dataset.layerId,{canvas,last:canvas._phaseLast||0});
      const l=window.SVPanel?.cfg()?.layers?.find(l=>l.id===canvas.dataset.layerId);
      const solo=window.SVPanel?.cfg()?.layers?.some(l=>l.solo&&l.enabled!==false&&!l.muted);
      if(l&&(l.enabled===false||l.muted||(solo&&!l.solo))){
        canvas.getContext('2d').clearRect(0,0,canvas.width,canvas.height);
        canvas.nextElementSibling.textContent=l.enabled===false?'Выключен':l.muted?'M · Скрыт':'Скрыт Solo';
        targets.delete(canvas.dataset.layerId);
      }
    }
  }
  class PhasePreviewStack extends window.SVLayers.LayerStack {
    _covered(e,i,floor){
      // Covered layers are drawn only while their own visible thumbnail needs a frame.
      scan(performance.now());
      const target=targets.get(e.layer?.id);
      if(target && performance.now()-target.last>=100)return false;
      return super._covered(e,i,floor);
    }
    _drawEntry(e,audio,cfg,t,dt,live){
      super._drawEntry(e,audio,cfg,t,dt,live);
      const now=performance.now();scan(now);
      const target=targets.get(e.layer?.id);
      if(!target||now-target.last<100)return;
      const l=live||e.layer,canvas=target.canvas,ctx=canvas.getContext('2d');
      const begin=performance.now();
      ctx.clearRect(0,0,canvas.width,canvas.height);
      const status=canvas.nextElementSibling;
      try{
        if(l.enabled===false||l.muted){if(status)status.textContent=l.muted?'M · Скрыт':'Выключен';}
        else if(e.mode?.gl?.isContextLost?.()){if(status)status.textContent='Восстановление GPU';}
        else if(e.canvas?.width&&e.canvas?.height){
          const d=this._dynamics(l,audio,cfg);
          ctx.save();ctx.globalAlpha=d.opacity;ctx.translate(canvas.width/2+d.x*canvas.width,canvas.height/2+d.y*canvas.height);ctx.rotate(d.rotate*Math.PI/180);ctx.scale(d.flipX?-d.scale:d.scale,d.flipY?-d.scale:d.scale);
          ctx.drawImage(e.canvas,-canvas.width/2,-canvas.height/2,canvas.width,canvas.height);ctx.restore();
          if(status)status.textContent=window.SVPreview?.isPaused()?'Pause':window.SVPreview?.isLive()?'LIVE':'Demo';
          stats.copies++;
        }else if(status)status.textContent='Нет кадра';
      }catch{stats.errors++;if(status)status.textContent='Нет предпросмотра';}
      target.last=canvas._phaseLast=now;stats.copyMs+=performance.now()-begin;
    }
  }
  function thumbnail(id){
    const el=SVPanel.el;
    return el('span',{class:'phase-layer-preview'},[el('canvas',{class:'phase-layer-thumb',width:224,height:126,'data-layer-id':id,'aria-label':'Предпросмотр отдельного слоя'}),el('span',{class:'phase-thumb-state',text:'Ожидание'})]);
  }
  window.PhaseLayerPreview={Stack:PhasePreviewStack,thumbnail,stats:()=>({...stats,visible:targets.size}),enable(value){enabled=!!value;scanAt=0;targets.clear();},invalidate(){scanAt=0;},paused(value){document.querySelectorAll('.phase-thumb-state').forEach(s=>{if(value)s.textContent='Pause';});}};
})();
