/* Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
(() => {
  function panel() {
    const el=window.SVPanel.el;
    const status=el('p',{class:'phase-inline-note',role:'status',text:'Загрузка сведений…'});
    const details=el('div',{class:'phase-information-details'});
    const licenses=el('details',{class:'phase-licenses'},[el('summary',{text:'Лицензии и сторонние компоненты'})]);
    const wrap=el('div',{class:'phase-information'},[
      el('p',{text:'Музыкальные визуализации для Windows. Захват звука, слои, MilkDrop и собственные шейдеры.'}),
      status,details,licenses,
    ]);
    const act=async destination=>{try{const r=await window.api.openInformation(destination);if(!r.ok)status.textContent=r.error;}catch{status.textContent='Не удалось открыть выбранный раздел.';}};
    window.api.applicationInformation().then(info=>{
      status.textContent=`Версия ${info.version} · ${info.channel} · Windows x64`;
      const summary=`Phase Visualizer ${info.version}\nРазработка DMTRXEFMV\nСборка: ${info.commit}\nКанал: ${info.channel}`;
      details.replaceChildren(
        el('p',{text:'Сборка: '+info.commit}),
        el('p',{text:'Настройки и библиотека: '+info.dataPath,translate:'no'}),
        el('div',{class:'phase-info-actions'},[
          el('button',{class:'btn',type:'button',text:'Открыть папку данных',onclick:()=>act('data')}),
          el('button',{class:'btn',type:'button',text:'Проект на GitHub',onclick:()=>act('project')}),
          el('button',{class:'btn',type:'button',text:'Скопировать сведения о сборке',onclick:async()=>{try{await navigator.clipboard.writeText(summary);status.textContent='Сведения о сборке скопированы.';}catch{status.textContent='Не удалось скопировать сведения.';}}}),
        ]),
        el('details',{},[el('summary',{text:'Что нового'}),el('p',{text:'Исправления названий треков и экспорта, оформление, вкладка «Информация», русский интерфейс и подготовка установки и обновлений.'})]),
      );
      licenses.append(el('p',{text:'Phase Visualizer основан на SoundVisualizer. Автор исходного проекта — Çağan Turgut (CaYatur / CaYaDev). Исходная основа — MIT. Разработка и изменения Phase Visualizer — DMTRXEFMV.'}));
      for(const item of info.licenses)licenses.append(el('details',{},[el('summary',{text:item.name}),el('pre',{text:item.text,translate:'no'})]));
    }).catch(()=>{status.textContent='Не удалось прочитать сведения о сборке.';});
    return wrap;
  }
  window.PhaseInformation={panel};
})();
