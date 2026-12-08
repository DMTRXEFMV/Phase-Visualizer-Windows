/*
 * SoundVisualizer — CaYaDev Audio Visualizer
 * Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com
 * https://github.com/CaYatur/SoundVisualizer
 * SPDX-License-Identifier: MIT
 */
'use strict';
/* Phase-owned manual update presentation. */
(function () {
  let state,root;
  function paint(s){state=s;if(!root)return;const el=SVPanel.el,working=['checking','downloading','installing'].includes(s.status);
    const action=(label,name,disabled=false)=>el('button',{class:'btn',type:'button',text:label,disabled,onclick:async()=>{try{paint(await api[name]());}catch{paint({...state,message:'Не удалось выполнить действие. Попробуйте ещё раз.'});}}});
    root.replaceChildren(el('p',{text:s.message,role:'status'}),el('p',{class:'dim',text:'Windows x64 · '+s.current+' · Автоматические проверки выключены'}));
    if(s.version)root.append(el('p',{text:'Новая версия: '+s.version}));
    if(s.notes)root.append(el('pre',{text:s.notes,translate:'no'}));
    root.append(el('div',{class:'phase-info-actions'},[
      action('Проверить обновления','updatesCheck',!s.configured||working),
      ...(['available'].includes(s.status)?[action('Скачать','updatesDownload')]:[]),
      ...(s.installable?[action('Установить и перезапустить','updatesInstall')]:[]),
      ...(working&&s.status!=='installing'?[action('Отмена','updatesSkip')]:[]),
    ]));
    if(s.details)root.append(el('details',{},[el('summary',{text:'Технические подробности'}),el('pre',{text:s.details,translate:'no'})]));
  }
  function panel() {
    root=SVPanel.el('div',{class:'upd-panel'});if(state)paint(state);else root.textContent='Загрузка состояния обновлений…';api.updatesState().then(paint);return root;
  }
  window.SVUpdatesPanel = { panel, init(){api.onUpdatesStatus(paint);} };
})();
