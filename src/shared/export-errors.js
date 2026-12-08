/* Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
(() => {
 function describe(value){
  const details=String(value||'').slice(0,12000);
  let message;
  if(/PHASE_IPC_DENIED|PHASE_FRAME_ORDER_OR_SIZE/.test(details))message='Передача кадров остановлена: не удалось проверить данные. Повторите экспорт; при повторной ошибке сохраните технические подробности.';
  else if(/PHASE_RESOURCE_DENIED/.test(details))message='Доступ к выбранному файлу завершён. Выберите аудиофайл и место сохранения заново.';
  else if(/nvenc|nvidia|cuda/i.test(details))message='Кодировщик NVIDIA недоступен или сообщил об ошибке. Выберите CPU и повторите экспорт.';
  else if(/ENOSPC|No space left/i.test(details))message='Недостаточно свободного места для видео. Освободите место и повторите экспорт.';
  else if(/EACCES|EPERM|permission denied/i.test(details))message='Не удалось записать видео. Выберите доступную папку сохранения.';
  else message='Не удалось завершить экспорт. Проверьте выбранный файл и параметры; подробности доступны ниже.';
  return {message,details};
 }
 const api={describe};
 if(typeof module!=='undefined')module.exports=api;
 if(typeof window!=='undefined')window.PhaseExportErrors=api;
})();
