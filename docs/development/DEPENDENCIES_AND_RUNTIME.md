# Обновление зависимостей и удаление runtime fallback

> Снимок до этапов 1–3. Последующие IPC/file/import изменения и их ограничения:
> [актуальный отчёт](STAGES_1_3.md). Зависимости на этих этапах не пересматривались.

Дата: 27.10.2026. Основа изменения — commit 9d7c7f8c0f04c7cf089251eb9b270e5be58e16d4. Статус: статическая подготовка; запуск приложения и упаковка заблокированы.

## Зависимости

Electron обновлён 43.6.0 → **43.8.3**, в пределах одной основной ветки. sharp обновлён 0.34.5 → **0.35.5**. audify оставлен **1.10.1**, чтобы не менять аудиобэкенд одновременно с политикой запуска.

Удалён неиспользуемый прямой @electron/packager: scripts/src его не импортировали, а в его цепочке остался extract-zip с известными high-замечаниями без опубликованного исправления. Для сохраняющихся инструментов задан tar **7.5.22** вместо уязвимых старых версий. Override tar пересекает прежние major-ограничения части инструментов; совместимость их API ещё требуется проверить до запуска сборки.

[Полный отчёт](dependency-remediation.json), [инвентарь точных версий и SRI](dependency-lock-inventory.json). Проверены метаданные и совпадение registry integrity **всех 356** пакетов нового lock. Повторный pnpm audit вернул **0 известных advisories**. Это не доказательство отсутствия неизвестных уязвимостей и не полный аудит native-бинарников.

Lock пересчитан штатным **уже установленным pnpm 11.25.0**. Использованы --lockfile-only, --ignore-scripts и --ignore-pnpmfile; код project/dependency lifecycle и hooks не выполнялся. Повторная проверка frozen lock прошла. node_modules и native outputs не созданы.

Авторитетный файл теперь **pnpm-lock.yaml**, версия менеджера закреплена в package.json. package-lock.json удалён, чтобы не сохранять два несовместимых активных lock-файла. Предыдущий lock и результаты его проверки остаются в Git-истории. JSON-инвентарь в документации служит проверочным снимком и не заменяет lock.

Для будущей сборки задан nodeLinker: hoisted; runtime-launch-policy.js включён в asarUnpack, поскольку app-capture.js загружается из app.asar.unpacked. Проверка фактической комплектности пакета ещё not-run.

Источники: [Electron Releases](https://releases.electronjs.org/release?channel=stable), [pnpm lockfile-only / ignore-scripts](https://pnpm.io/cli/install), [electron-builder: изменения pnpm collector](https://www.electron.build/changelog/). Использование менеджера разработки не создаёт зависимости от Node/pnpm на ПК конечного пользователя.

## Запуск аудио

native-audio.js больше не ищет внешний Node через PATH, where, shell, стандартные каталоги, менеджеры версий или developer runtime. Единственный запуск — **process.execPath комплектного Electron** с ELECTRON_RUN_AS_NODE=1. Аргументы helper остаются фиксированными, shell:false; диагностический перебор runtime удалён.

Передаваемая среда содержит только необходимые Windows-поля и явный режим запуска. Не наследуются PATH, NODE_OPTIONS, NODE_PATH, DOTNET_STARTUP_HOOKS, профилировщики, proxy/секреты и прочие произвольные переменные.

Существующий stdout-аудиоконтракт сохранён. **audio-frame.js, loopback-helper.js, FFT, Hann/dB, mix/stereo и visualizer/audio.js не изменены**. Тело parseFrames также совпадает с предыдущей ревизией. utilityProcess остаётся отдельной будущей миграцией после ABI/lifecycle-прототипа: менять транспорт без разрешённого исполнения и проверки сейчас не требуется. До такой миграции нельзя отключать RunAsNode fuse, необходимый действующему комплектному worker.

## Комплектные native helpers

SMTC и per-app capture запускают только smtc-helper.exe/app-audio-helper.exe в resources/bin. Для Node-режима путь может быть выведен из фиксированной структуры resources/app.asar[.unpacked]/src/main. Поиск в developer build, пользовательских каталогах или PATH отсутствует.

Helper должен быть обычным файлом; прямой symlink и UNC/относительные пути отклоняются. Аргументы фиксированы, shell выключен, cwd — каталог helper, среда очищена. Это не полная защита от всех parent reparse/TOCTOU/DLL-hijacking ситуаций: проверка целостности/подписей пакета и правила установки остаются обязательными.

Из media-session.js удалены PowerShell backend, SCRIPT, EncodedCommand/ExecutionPolicy Bypass и все переходы к shell при ошибке, exit или timeout. При отсутствии helper функция сообщает недоступность. Число последовательных неудач ограничено; повтор после исчерпания требует выключения/включения функции. Тела differs и _onLine, которые задают поля и временные якоря трека, сохранены побайтно.

Дополнительно удалён FFmpeg fallback через PATH. В отложенном видеоэкспорте допускается только фиксированный ffmpeg.exe из ffmpeg-static внутри комплекта; JS этого пакета для поиска пути больше не вызывается. Его install/download и лицензии всё ещё требуют отдельного решения до включения экспорта в стабильную поставку.

## Сохранность визуализаций и проверка

Из 92 контрольных файлов **88 совпадают с исходной v3.1.5 побайтно**. Четыре контролируемых изменения — два прежних удаления сетевых ветвей renderer/media и две текущие политики запуска native-audio/app-capture. MilkDrop/GLSL/HLSL, формулы, postfx, layers/mapper, preview, аудиоматематика и native C# захват не изменены.

[Реестр границ и сохранённых парсеров](runtime-hardening.json), [результаты проверок](runtime-validation.json). Выполнены 65 тестов нового кода Phase с fake filesystem и чистыми политиками; исходные runtime-модули читаются как текст. Скачанный npm-код, исходное приложение, Electron, helpers и upstream tests не исполнялись.

Успешные unit/static проверки не заменяют Windows ABI, аудиоустройства, sleep/wake/crash, реальные GPU-кадры, native-build compatibility или 8-часовой прогон. Далее нужны полный IPC/file/import hardening, подготовка изолированного тестового окружения, проверка native supply chain и только затем разрешённая runtime-приёмка. M1/M2 целиком и готовность выпуска не заявляются.
