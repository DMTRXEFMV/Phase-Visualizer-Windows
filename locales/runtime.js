/* Phase Visualizer. Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT
 * Translation data derives from SoundVisualizer, copyright (c) 2026
 * Çağan Turgut (CaYatur) — MIT; see licenses/SoundVisualizer-LICENSE.
 * Generated src/shared/i18n.js uses this Phase-authored implementation.
 */
'use strict';
(function (root) {
  const DATA = /* PHASE_TRANSLATION_DATA */ null;
  const normalize = s => String(s).replace(/\s+/g, ' ').trim();
  const language = preference => preference === 'en' ? 'en' : 'ru';
  const plural = (n, forms) => {
    const a = Math.abs(Number(n)) % 100, b = a % 10;
    return forms[a >= 11 && a <= 14 ? 2 : b === 1 ? 0 : b >= 2 && b <= 4 ? 1 : 2];
  };
  const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const dictionaries = { ru: new Map(), en: new Map() };
  for (const [source, english] of Object.entries({...DATA.legacyLayerLabels,...DATA.source})) {
    dictionaries.en.set(normalize(source), english);
    dictionaries.ru.set(normalize(source), DATA.ru[english]);
  }
  for (const [english, russian] of Object.entries(DATA.ru)) dictionaries.ru.set(normalize(english), russian);
  for (const [english, russian] of Object.entries(DATA.ru)) dictionaries.en.set(normalize(russian), english);
  dictionaries.en.set('LIVE', 'LIVE');
  const templates = {};
  for (const locale of ['ru', 'en']) {
    templates[locale] = [];
    for (const [source, target] of dictionaries[locale]) {
      if (!source.includes('{') || !target) continue;
      const names = [];
      const pattern = source.split(/(\{[a-zA-Z]+\})/).map(part => {
        if (/^\{[a-zA-Z]+\}$/.test(part)) { names.push(part.slice(1, -1)); return '(.+?)'; }
        return escape(part);
      }).join('');
      if (names.length) templates[locale].push({ regex: new RegExp('^' + pattern + '$'), names, target });
    }
  }
  function createTranslator(preference) {
    const locale=language(preference),dict=dictionaries[locale];
    function t(value,depth=0){
      if(value==null)return '';const raw=String(value),compact=normalize(raw);
      if(!compact||raw.length>16384||depth>4)return raw;
      const exact=dict.get(compact);
      if(exact!==undefined)return raw.slice(0,raw.indexOf(compact[0]))+exact+(raw.match(/\s*$/)||[''])[0];
      const text=raw.trim();let m;
      for(const item of templates[locale]){const match=item.regex.exec(text);if(!match)continue;const values=Object.fromEntries(item.names.map((name,i)=>[name,match[i+1]]));return item.target.replace(/\{([a-zA-Z]+)\}/g,(all,name)=>values[name]??all);}
      const counts={layer:['слой','слоя','слоёв'],scene:['сцена','сцены','сцен'],preset:['пресет','пресета','пресетов'],template:['шаблон','шаблона','шаблонов'],bar:['такт','такта','тактов'],process:['процесс','процесса','процессов'],line:['строка','строки','строк'],segment:['сегмент','сегмента','сегментов'],slice:['срез','среза','срезов']};
      if((m=/^(\d+) (layers?|scenes?|presets?|templates?|bars?|process(?:es)?|lines?|segments?|slices?)$/i.exec(text))){const term=m[2].toLowerCase(),key=/^process(?:es)?$/.test(term)?'process':term.replace(/s$/,'');return locale==='ru'?m[1]+' '+plural(m[1],counts[key]):raw;}
      const numbered={Layer:'Слой',Scene:'Сцена',Camera:'Камера',Parameter:'Параметр',Row:'Ряд',Track:'Дорожка',Marker:'Маркер','My Template':'Мой шаблон',Image:'Изображение'};
      if((m=/^(Layer|Scene|Camera|Parameter|Row|Track|Marker|My Template|Image) (\d+)$/.exec(text)))return locale==='ru'?numbered[m[1]]+' '+m[2]:raw;
      if((m=/^Display (\d+)( \(Primary\))?$/.exec(text)))return locale==='ru'?'Экран '+m[1]+(m[2]?' (основной)':''):raw;
      const prefixes=[
        ['Capturing: ','Захват: '],['Saved: ','Сохранено: '],['Image saved: ','Снимок сохранён: '],['Could not open the camera: ','Не удалось открыть камеру: '],['Could not open the video: ','Не удалось открыть видео: '],['Shader error: ','Ошибка шейдера: '],['Program error: ','Ошибка программы: '],['Could not start FFmpeg: ','Не удалось запустить FFmpeg: '],['FFmpeg error: ','Ошибка FFmpeg: '],['Could not write the temporary file: ','Не удалось записать временный файл: '],['Could not read the audio file: ','Не удалось прочитать аудиофайл: '],['Import failed: ','Не удалось импортировать: '],['Could not save: ','Не удалось сохранить: '],['Could not start: ','Не удалось запустить: '],['Could not start recording: ','Не удалось начать запись: '],['Could not export settings: ','Не удалось экспортировать настройки: '],['Could not import settings: ','Не удалось импортировать настройки: '],['Could not initialize panel: ','Не удалось открыть панель: '],['Detected refresh rate: ','Частота экрана: '],['Dynamic color theme applied: ','Применена динамическая тема: '],['Cannot read from system — ','Не удалось получить данные из системы — '],['Templates with invalid colors skipped: ','Пропущено тем с некорректными цветами: ']
      ];
      if(locale==='ru')for(const[source,target]of prefixes)if(text.startsWith(source))return target+text.slice(source.length);
      if((m=/^Error:\s*([\s\S]*)$/.exec(text)))return locale==='ru'?'Ошибка: '+t(m[1],depth+1):raw;
      const dynamic=[
       [/^(\d+) presets added(?: \((\d+) compile warnings\))?(?: — (\d+) files skipped)?$/,(all,a,b,c)=>'Добавлено пресетов: '+a+(b?'; предупреждений компиляции: '+b:'')+(c?'; пропущено файлов: '+c:'')],
       [/^Variation preset: base mode “(.+)” and all current settings will be saved\.$/,'Будут сохранены базовый режим «$1» и все текущие настройки.'],
       [/^(.+): image is missing$/,'$1: изображение отсутствует'],
       [/^(\d+) audio devices found$/,'Аудиоустройств найдено: $1'],[/^(\d+) presets imported\.$/,'Пресетов импортировано: $1.'],[/^(\d+) displays selected$/,'Экранов выбрано: $1'],[/^(\d+) open displays$/,'Открыто на экранах: $1'],[/^(\d+) saved$/,'Сохранено: $1'],[/^(\d+) lines read( \([^)]+\))?$/,'Строк прочитано: $1$2'],[/^(\d+) markers created\.$/,'Маркеров создано: $1.'],[/^([\d.]+) (?:s|seconds)$/,'$1 с'],[/^([\d.]+) beats$/,'$1 доли'],
       [/^[“"](.+)[”"] saved\.$/,'«$1» сохранено.'],[/^[“"](.+)[”"] (?:applied to scene|applied)\.$/,'«$1» применено к сцене.'],[/^[“"](.+)[”"] will be permanently deleted\.$/,'«$1» будет удалено безвозвратно.'],[/^[“"](.+)[”"] will lose unsaved changes\.$/,'Несохранённые изменения «$1» будут потеряны.'],[/^[“"](.+)[”"] delete\?$/,'Удалить «$1»?'],[/^Delete [“"](.+)[”"]\?$/,'Удалить «$1»?'],
       [/^Per-application capture requires Windows build (\d+) or newer; this computer has (\d+)\.$/,'Захват звука приложения требует Windows сборки $1 или новее. На этом компьютере — $2.'],[/^FFmpeg exit code (\d+)([\s\S]*)$/,'Код завершения FFmpeg: $1$2'],[/^Line (\d+): ([\s\S]*)$/,'Строка $1: $2'],[/^Could not initialize WebGL: ([\s\S]*)$/,'Не удалось запустить WebGL: $1'],[/^Showing first (\d+) of (\d+) presets; narrow your search\.$/,'Показаны первые $1 из $2 пресетов. Уточните поиск.'],[/^([\d.]+)× the pixels$/,'Пикселей в $1 раза больше'],[/^screen (\d+)×(\d+)$/,'экран $1×$2'],[/^drawing (\d+)×(\d+)$/,'отрисовка $1×$2'],[/^Encoding \((.+)\)… frames complete, writing video\.$/,'Кодирование ($1)… кадры готовы, запись видео.'],[/^Rendering \[(.+)\]… (\d+)%\s+\((\d+) \/ (\d+) frames\)$/,'Отрисовка [$1]… $2% ($3 / $4 кадров)'],[/^Completed \((.+)\) → (.+)$/,'Готово ($1) → $2'],[/^Completed \((.+)\)$/,'Готово ($1)'],[/^Recording too short: could not write a frame \((.+)\)$/,'Запись слишком короткая: не удалось записать кадр ($1)'],[/^Could not run the audio helper \(([\s\S]*)\)$/,'Не удалось запустить помощник захвата звука ($1)']
      ];
      if(locale==='ru')for(const[regex,target]of dynamic)if((m=regex.exec(text)))return typeof target==='function'?target(...m):target.replace(/\$(\d+)/g,(all,n)=>m[Number(n)]||'');
      if(locale==='ru'&&/[А-ЯЁа-яё]/.test(text))return raw;
      if((m=/^(.*) \(copy\)$/.exec(text)))return m[1]+(locale==='ru'?' (копия)':' (copy)');
      if((m=/^(\d+)\. (.+)$/.exec(text)))return m[1]+'. '+t(m[2],depth+1);
      if((m=/^(\+|＋)\s*(.+)$/.exec(text)))return m[1]+' '+t(m[2],depth+1);
      for(const separator of [' · ',' › ',' → '])if(text.includes(separator))return text.split(separator).map(part=>t(part,depth+1)).join(separator);
      return raw;
    }
    return t;
  }

  const CONTENT_SELECTOR = '[translate="no"],[data-phase-user-content],script,style,pre,code,textarea,[contenteditable]:not([contenteditable="false"]),.monaco-editor,.code-editor,.np-live,.logo-lib-name,.lyr-item-name,.md-name,.md-cell-main,.md-cell-name,.md-cur,.mdmix-name,.mdgen-name,.md-tagchip,.md-lib-name,.cd-tab,.cd-slot-name,.cd-row-name,.cd-name,.tl-insp-head,.export-filename,.up-name,#lyr-editor-title';
  function isUserContent(node) {
    const element = node.nodeType === 1 ? node : node.parentElement;
    return !!element?.closest?.(CONTENT_SELECTOR);
  }
  function translateNode(node, t) {
    if (!node || isUserContent(node)) return;
    if (node.nodeType === 3) { const next = t(node.nodeValue); if (next !== node.nodeValue) node.nodeValue = next; return; }
    if (node.nodeType !== 1 && node.nodeType !== 9) return;
    if (node.nodeType === 1) for (const attr of ['title', 'placeholder', 'aria-label', 'label']) {
      if (!node.hasAttribute(attr)) continue;
      const before = node.getAttribute(attr), after = t(before);
      if (before !== after) node.setAttribute(attr, after);
    }
    for (const child of Array.from(node.childNodes || [])) translateNode(child, t);
  }
  function audioDiagnostic(result, locale = 'ru') {
    const code = result?.error?.code || 'UNKNOWN';
    const messages = {
      NODE_NOT_FOUND: ['Комплектный runtime не найден. Переустановите проверенный выпуск Phase Visualizer.', 'The bundled runtime is missing. Reinstall a verified Phase Visualizer release.'],
      HELPER_MISSING: ['Помощник захвата звука отсутствует. Переустановите Phase Visualizer.', 'The bundled audio helper is missing. Reinstall Phase Visualizer.'],
      AUDIFY_MISSING: ['Аудиомодуль отсутствует. Переустановите Phase Visualizer.', 'The audio module is missing. Reinstall Phase Visualizer.'],
      NATIVE_ABI_MISMATCH: ['Аудиомодуль несовместим с комплектным runtime. Переустановите Phase Visualizer.', 'The audio module does not match the bundled runtime. Reinstall Phase Visualizer.'],
      ACCESS_DENIED: ['Доступ к звуку запрещён. Проверьте настройки звука и конфиденциальности Windows.', 'Audio access denied. Check Windows sound and privacy settings.'],
      DEVICE_ENUM_TIMEOUT: ['Поиск аудиоустройств занял слишком много времени. Проверьте службу звука Windows и подключение устройств.', 'Audio device detection timed out. Check Windows Audio and connected devices.'],
      NO_DEVICES: ['Аудиоустройства не найдены. Проверьте настройки звука Windows и подключение устройств.', 'No audio devices found. Check Windows sound settings and connected devices.'],
      INVALID_HELPER_OUTPUT: ['Помощник захвата звука вернул некорректные данные.', 'The audio helper returned invalid data.'],
      HELPER_EXITED: ['Помощник захвата звука неожиданно завершился.', 'The audio helper exited unexpectedly.'],
      PROCESS_START_FAILED: ['Не удалось запустить помощник захвата звука.', 'Could not start the audio helper.'],
      UNKNOWN: ['Не удалось определить аудиоустройства.', 'Audio device detection failed.']
    };
    const i = language(locale) === 'ru' ? 0 : 1;
    return (messages[code] || messages.UNKNOWN)[i] + ' [' + code + ']' + (result?.retried ? i === 0 ? ' Повторная попытка не помогла.' : ' Retrying was unsuccessful.' : '');
  }
  function scenePrompt(text) {
    // Only prompt-language aliases; seed, weights, equations and shader source stay unchanged.
    const words = [
      [/^(энерг|быстр|агрессив|вечерин|танц|взрыв)/u, 'energetic'], [/^(спокой|медлен|мягк|сон|сновид|медитац|расслаб)/u, 'calm'],
      [/^(тёпл|тепл|закат|огонь|огнен|лав|оранж|красн|осен|золот)/u, 'warm'], [/^(холод|лёд|лед|зим|син|океан|морск|снег|аркти)/u, 'cold'],
      [/^(тёмн|темн|ноч|космос|космич|глубок|тайн|чёрн|черн|тен)/u, 'dark'], [/^(ярк|неон|свет|свеч|радуг|дневн)/u, 'bright'],
      [/^(природ|лес|вод|жидк|текуч|облак|дым|органич|растен)/u, 'organic'], [/^(геометр|ретро|сетк|цифр|кибер|техн|машин|робот)/u, 'geometric'],
      [/^(минимал|прост|чист|пуст)/u, 'minimal'], [/^(плотн|сложн|хаотич|насыщ)/u, 'dense']
    ];
    return String(text || '').replace(/[\p{L}]+/gu, token => {
      const lower = token.toLocaleLowerCase('ru');
      return words.find(([re]) => re.test(lower))?.[1] || token;
    });
  }
  const api = { language, plural, createTranslator, translateNode, isUserContent, audioDiagnostic, scenePrompt, contentSelector: CONTENT_SELECTOR };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (!root?.document) return;
  let preference;
  try { preference = root.localStorage?.getItem('sv-language'); } catch { /* Russian remains the default. */ }
  api.locale = language(preference); api.t = createTranslator(api.locale);
  root.SVI18n = api;
  root.document.documentElement.lang = api.locale;
  function init() {
    translateNode(root.document.documentElement, api.t);
    if (!root.MutationObserver) return;
    const observer = new root.MutationObserver(records => {
      for (const record of records) {
        if (record.type === 'childList') for (const child of record.addedNodes) translateNode(child, api.t);
        else translateNode(record.target, api.t);
      }
    });
    observer.observe(root.document.documentElement, { childList: true, characterData: true, attributes: true, subtree: true, attributeFilter: ['title', 'placeholder', 'aria-label', 'label'] });
  }
  for (const method of ['alert', 'confirm']) if (typeof root[method] === 'function') {
    const native = root[method].bind(root); root[method] = value => native(api.t(value));
  }
  if (root.document.readyState === 'loading') root.document.addEventListener('DOMContentLoaded', init, { once: true }); else init();
})(typeof window !== 'undefined' ? window : null);
