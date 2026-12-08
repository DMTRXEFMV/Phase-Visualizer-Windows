/* Phase Visualizer. Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
(() => {
  const clone = value => JSON.parse(JSON.stringify(value));
  const names = new Set(['Background','Visualizer','Media','Visual Objects','Visual Objects (back)','Visual Objects (front)','Text','Lyrics','Artist Name','Now Playing','Logo']);
  // Only upstream factory captions are repaired. A renamed layer is explicitly marked.
  function localize(cfg) {
    for (const l of cfg.layers || []) {
      if (l.phaseCustomName) continue;
      const original=l.phaseAutoName||l.name;
      const english=window.SVI18n.createTranslator?.('en')(original)||original;
      if(names.has(english))l.phaseAutoName=english;
      if (!l.phaseAutoName && names.has(l.name)) l.phaseAutoName=l.name;
      if (l.phaseAutoName && names.has(l.phaseAutoName)) l.name = window.SVI18n.t(l.phaseAutoName);
    }
    return cfg;
  }
  function ensure(cfg, initial = false) {
    cfg.layerStack ||= {};
    if (initial && cfg.layerStack.phaseUiVersion !== 1) {
      // Existing explicit layer arrays are preserved; the legacy scene is backed up
      // by the original compositor's switch before its equivalent layers are made.
      if (cfg.layerStack.enabled===false && cfg.layers?.length) {
        cfg.layerStack.phaseInactiveLayers=clone(cfg.layers);
        cfg.layers=[];
      }
      window.SVLayers.setStackEnabled(cfg, true);
      cfg.layerStack.phaseUiVersion = 1;
    } else if (cfg.layerStack.enabled == null) {
      window.SVLayers.setStackEnabled(cfg, true);
      cfg.layerStack.phaseUiVersion = 1;
    }
    return localize(cfg);
  }
  function canMove(list, from, to) {
    if (from < 0 || to < 0 || from >= list.length || to >= list.length) return false;
    return !list.slice(Math.min(from,to),Math.max(from,to)+1).some(l=>l.locked);
  }
  function reorder(list, id, target) {
    const from=list.findIndex(l=>l.id===id);
    if (!canMove(list,from,target)) return false;
    list.splice(target,0,list.splice(from,1)[0]);return true;
  }
  function grip(list, layer, onChange) {
    const el=window.SVPanel.el;
    const button=el('button',{class:'btn ghost tiny phase-layer-grip',type:'button',icon:'grip',title:'Drag layer · Alt + ↑ / ↓','aria-label':'Drag layer',disabled:!!layer.locked});
    button.addEventListener('keydown',e=>{
      if(!e.altKey||!['ArrowUp','ArrowDown'].includes(e.key))return;
      e.preventDefault();const i=list.findIndex(l=>l.id===layer.id);
      if(reorder(list,layer.id,i+(e.key==='ArrowUp'?1:-1)))onChange();
    });
    button.addEventListener('pointerdown',start=>{
      if(start.button!==0||layer.locked)return;
      const card=button.closest('.stack-item.layer'),parent=card.parentElement;
      const origin=list.findIndex(l=>l.id===layer.id),before=[...parent.children];
      let scroll=parent;
      while(scroll && !(scroll.scrollHeight>scroll.clientHeight+1 && /auto|scroll/.test(getComputedStyle(scroll).overflowY)))scroll=scroll.parentElement;
      scroll ||= document.getElementById('sections');
      let dragging=false,ghost=null,target=origin,y=start.clientY,x=start.clientX,frame=0;
      const cards=()=>[...parent.querySelectorAll(':scope > .stack-item.layer')];
      const cleanup=()=>{
        cancelAnimationFrame(frame);document.removeEventListener('pointermove',move);document.removeEventListener('pointerup',up);document.removeEventListener('pointercancel',cancel);document.removeEventListener('keydown',key);
        window.removeEventListener('blur',cancel);
        ghost?.remove();card.classList.remove('phase-drag-placeholder');document.body.classList.remove('phase-dragging');
      };
      const restore=()=>{for(const node of before)parent.appendChild(node);};
      const cancel=()=>{cleanup();restore();button.focus();};
      const key=e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();cancel();}};
      const position=()=>{
        if(!dragging)return;
        ghost.style.top=(y-26)+'px';ghost.style.left=(x-40)+'px';
        const candidates=cards().filter(n=>n!==card);
        const hit=candidates.find(n=>{const r=n.getBoundingClientRect();return y>=r.top&&y<=r.bottom;});
        if(hit){
          const r=hit.getBoundingClientRect();
          const order=cards().filter(n=>n!==card);const at=order.indexOf(hit)+(y>r.top+r.height/2?1:0);order.splice(at,0,card);
          const proposed=order.length-1-at;
          if(canMove(list,origin,proposed)){
            const old=new Map(cards().map(n=>[n,n.getBoundingClientRect().top]));
            parent.insertBefore(card,order[at+1]||hit.nextSibling);
            target=proposed;
            if(!matchMedia('(prefers-reduced-motion: reduce)').matches)for(const n of cards()){
              const dy=old.get(n)-n.getBoundingClientRect().top;
              if(dy&&n!==card)n.animate([{transform:`translateY(${dy}px)`},{transform:'translateY(0)'}],{duration:140,easing:'ease-out'});
            }
          }
        }
      };
      const tick=()=>{
        if(!dragging)return;const r=scroll.getBoundingClientRect();
        const delta=y<r.top+44?-Math.min(16,(r.top+44-y)/3):y>r.bottom-44?Math.min(16,(y-r.bottom+44)/3):0;
        if(delta){scroll.scrollTop+=delta;position();}frame=requestAnimationFrame(tick);
      };
      const move=e=>{
        x=e.clientX;y=e.clientY;
        if(!dragging&&Math.hypot(x-start.clientX,y-start.clientY)<5)return;
        e.preventDefault();
        if(!dragging){
          dragging=true;const head=card.querySelector('.layer-head');ghost=head.cloneNode(true);
          const r=head.getBoundingClientRect();ghost.style.width=r.width+'px';ghost.classList.add('phase-layer-ghost');ghost.setAttribute('aria-hidden','true');
          const original=head.querySelector('canvas'),copy=ghost.querySelector('canvas');if(original&&copy)copy.getContext('2d').drawImage(original,0,0);
          document.body.append(ghost);card.classList.add('phase-drag-placeholder');document.body.classList.add('phase-dragging');frame=requestAnimationFrame(tick);
        }
        position();
      };
      const up=()=>{cleanup();restore();if(dragging&&target!==origin&&reorder(list,layer.id,target))onChange();};
      document.addEventListener('pointermove',move,{passive:false});document.addEventListener('pointerup',up,{once:true});document.addEventListener('pointercancel',cancel,{once:true});document.addEventListener('keydown',key);
      window.addEventListener('blur',cancel,{once:true});
    });
    return button;
  }
  function modified(cfg,defaults,path,fallback){
    if(!['layers','layerStack.enabled'].includes(path))return fallback(path);
    const base=clone(defaults);ensure(base,true);
    if(path==='layerStack.enabled')return cfg.layerStack?.enabled!==base.layerStack.enabled;
    const clean=layers=>(layers||[]).map(l=>{const x=clone(l);delete x.phaseAutoName;delete x.phaseCustomName;return x;});
    return JSON.stringify(clean(cfg.layers))!==JSON.stringify(clean(base.layers));
  }
  window.PhaseSceneUX={clone,localize,ensure,canMove,reorder,grip,modified};
})();
