/* Phase Visualizer. Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
(() => {
  const themes = Object.freeze({graphite:'Графит', black:'Аналог · Чёрный', ivory:'Аналог · Слоновая кость', cognac:'Аналог · Коньячный'});
  const accents = Object.freeze({blue:['Голубой','#69d8f7'], amber:['Янтарный','#f2b85a'], purple:['Фиолетовый','#b59aff'],turquoise:['Turquoise','#55dec7'],mint:['Mint','#96e5b5'],lime:['Lime','#cae87b'],coral:['Coral','#ffa48f'],pink:['Pink','#f5a5d6']});
  const key = 'phase-appearance-v1';
  let state = {theme:'graphite', accent:'blue'};
  try { const saved=JSON.parse(localStorage.getItem(key)||'null'); if(saved && themes[saved.theme] && accents[saved.accent])state={theme:saved.theme,accent:saved.accent}; } catch { /* damaged UI preference: safe defaults */ }
  function apply(next, persist=true) {
    if(!themes[next.theme] || !accents[next.accent])return false;
    state={theme:next.theme,accent:next.accent};
    document.documentElement.dataset.phaseTheme=state.theme;
    document.documentElement.style.setProperty('--phase-accent',accents[state.accent][1]);
    const logo=document.querySelector('.brand-logo');
    if(logo)logo.src='../../assets/phase/'+(state.theme==='graphite'?'flow-01.svg':'flow-01-brass.svg');
    document.querySelectorAll('.phase-theme-select').forEach(n=>{n.value=state.theme;});
    if(persist)try{localStorage.setItem(key,JSON.stringify(state));}catch{return false;}
    return true;
  }
  function panel() {
    const el=SVPanel.el, list=el('div',{class:'phase-appearance-list','aria-label':'Оформление'});
    const sample=el('div',{class:'phase-appearance-sample'});
    const message=el('p',{class:'phase-inline-note',role:'status','aria-live':'polite'});
    const render=()=>{
      sample.replaceChildren(el('h3',{text:themes[state.theme]}),el('p',{text:'Образец оформления интерфейса'}),el('div',{class:'phase-sample-wave','aria-hidden':'true'}),el('button',{class:'btn primary',type:'button',text:'Основное действие'}),el('label',{text:'Intensity'},[el('input',{type:'range',min:0,max:100,value:60,'aria-label':'Образец ползунка'})]));
      list.querySelectorAll('button[data-theme]').forEach(b=>{b.classList.toggle('active',b.dataset.theme===state.theme);b.setAttribute('aria-pressed',String(b.dataset.theme===state.theme));});
    };
    for(const [id,name]of Object.entries(themes))list.appendChild(el('button',{type:'button',class:'btn ghost','data-theme':id,text:name,onclick:()=>{const ok=apply({...state,theme:id});render();message.textContent=ok?'Оформление сохранено':'Не удалось сохранить оформление. Изменение действует до закрытия окна.';}}));
    const colors=el('div',{class:'phase-accent-choices'});
    for(const [id,[name,color]]of Object.entries(accents))colors.appendChild(el('button',{type:'button',class:'btn ghost',text:name,title:'Акцент интерфейса: '+name,onclick:()=>{const ok=apply({...state,accent:id});render();message.textContent=ok?'Акцент интерфейса сохранён':'Не удалось сохранить акцент';}},[el('span',{class:'phase-color-dot',style:'background:'+color,'aria-hidden':'true'})]));
    render();
    return el('div',{class:'phase-appearance'},[el('div',{},[list,el('div',{class:'phase-accent-settings'},[el('p',{text:'Interface accent'}),colors,el('p',{class:'dim-hint',text:'Accent applies to Graphite only. Scene colors are configured separately.'})]),message]),sample]);
  }
  function init(){
    apply(state,false);
    const select=document.querySelector('.phase-theme-select');
    if(select){for(const[id,name]of Object.entries(themes)){const o=document.createElement('option');o.value=id;o.textContent=name;select.append(o);}select.value=state.theme;select.addEventListener('change',()=>{apply({...state,theme:select.value});if(document.querySelector('[data-card="phase-appearance"]'))SVPanel.rerender();});}
  }
  apply(state,false);
  window.PhaseAppearance=Object.freeze({panel,apply,state:()=>({...state}),themes,accents});
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init,{once:true});else init();
})();
