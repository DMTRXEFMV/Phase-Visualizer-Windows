# Этап 4 — подготовка воспроизводимой Windows-сборки

Дата: 27.10.2026. Основа: `e07404d`, [принятый план](../WORKING_BUILD_PLAN.md).
Подготовлен процесс, входы и проверки. Сборка/restore/компиляция/приложение **не
выполнялись**. Этот этап не является результатом проверки ABI, GPU или установщика.

## Результат и граница этапа

- [inputs.lock.json](../../config/build-preparation/inputs.lock.json): 16 внешних
  артефактов с точными URL/версиями/хешами; прежний npm lock с 356 пакетами сохранён.
- [recipe.json](../../config/build-preparation/recipe.json): десять упорядоченных
  операций, команды как массивы аргументов, полномочия и стоп-условия.
- [payload.json](../../config/build-preparation/payload.json): состав Windows
  пакета, ASAR/unpack, helpers, DLL, fuses и доказательства комплектности.
- [pnpm-tool-receipt.json](../../config/build-preparation/pnpm-tool-receipt.json):
  451 файл уже доверенного установленного pnpm 11.25.0; отдельно закреплён SHA256
  имеющегося Node 24.19.0. Это инструменты разработчика, не внешние runtime приложения.
- [phase-build-plan.cjs](../../scripts/phase-build-plan.cjs): проверяет только
  файлы/JSON/хеши; не запускает процессы, не скачивает и не загружает зависимости.
- [phase-build-probes.cjs](../../scripts/phase-build-probes.cjs): подготовленные
  проверки tar/ASAR/sharp за безусловной блокировкой. [Windows ICO generator](../../scripts/phase-windows-icons.cjs)
  тоже заблокирован; использует утверждённый на этапе 5 SVG, без ICNS и внешних ссылок.

Проверить подготовку сейчас разрешено только доверенным Node:

```powershell
& $phaseNode 'scripts/phase-build-plan.cjs'
```

`$phaseNode` — заранее выбранный доверенный абсолютный путь, а не поиск через PATH.
Проверка не принимает `--execute` и не имеет режима автоматического допуска.

## Закреплённые входы

| Компонент | Выбранный вход | Основание хеша / действие |
|---|---|---|
| npm | pnpm 11.25.0, действующий pnpm-lock.yaml | Прежние SRI и версии; новый общий аудит/scan не проводился |
| Electron | 43.8.3, win32-x64 ZIP | SHA256 из checksums.json внутри SRI-проверенного electron npm archive |
| audify | 1.10.1, N-API 10, win32-x64 | GitHub release digest и проверенный SHA256 архива; три проверенных файла |
| .NET SDK | 8.0.427, win-x64 ZIP | SHA512 из Microsoft release metadata; rollForward запрещён |
| .NET runtime/host/ref | 8.0.33 | SHA512 NuGet catalog; SDK BundledVersions согласован с этой версией |
| WinRT reference | Microsoft.Windows.SDK.NET.Ref 10.0.19041.56 | SHA512 NuGet catalog; совпадает с net8/windows19041 записью SDK |
| Trimmer | Microsoft.NET.ILLink.Tasks 8.0.33 | SHA512 NuGet catalog, implicit pack закреплён выбранным SDK |
| FFmpeg | npm wrapper 5.3.0; payload b6.1.1 | Отдельные хеши gzip, распакованного exe, README и LICENSE; install.js не запускается |
| Sharp | 0.35.5 и его win32-x64 optional package | Уже существующий npm lock; без global libvips и source rebuild |
| Builder | 26.15.3; 7zip@1.0.0, nsis@1.2.1, win-codesign@1.1.0 | Toolset URL/SHA256 из SRI-проверенного app-builder-lib; современные wrapper-наборы обозначены beta в его схеме |

Полные хеши записаны один раз в inputs.lock.json и npm lock/inventory, не
переписываются из непроверенного локального кеша. SHA256 DLL/addon из audify
относится к **входам до нашей подписи**; после подписи нужен отдельный пакетный receipt.

При подготовке получены только метаданные, выбранные npm-архивы как данные,
небольшой audify-архив и диапазоны SDK ZIP с BundledVersions.props. Audify archive
и три его PE x64 файла прочитаны/хешированы без LoadLibrary/require/запуска.
Полный SDK/Electron/FFmpeg/toolset кеш не скачан и не установлен. HTTP Range
чтение SDK-метаданных не означает проверку SHA512 всего SDK ZIP; она обязательна
до распаковки на сборщике. Release/API hash не является подписью издателя или
доказательством соответствия бинарника исходному C++.

## Аудиомодуль: один явный маршрут

Для первой внутренней сборки выбран один зафиксированный prebuilt audify N-API 10.
Архив содержит **audify.node, opus.dll и rtaudio.dll** в build/Release. Копирование
только audify.node запрещено. В исходной упаковке audify каталог уже распаковывается
целиком; контракт дополнительно проверяет каждую DLL.

Старая rebuild-обёртка не задавала полноценного CMake-маршрута audify (его binding.gyp
пустой, npm rebuild вызывает cmake-js). Не используем её как фиктивное доказательство
сборки. prepare-smtc/prepare-app-audio/rebuild-audify/gen-icons теперь безусловно
переходят в guard, включая прямой запуск файла. Нет автоматического перехода на
CMake, скачивания prebuild-install или поиска инструментов в PATH.

Проверка загрузки N-API обязательна **в комплектном Electron RunAsNode** после
разрешения, не только в Node разработчика. Если бинарник не подходит — остановка
с конкретной ошибкой и отдельный закреплённый source/CMake рецепт. Не возвращать
внешний Node и не менять транспорт PCM ради обхода ошибки. RunAsNode fuse пока
не отключать. Доказательство DLL import/VC-runtime closure на чистой Windows ещё
нужно получить; указанные три файла не являются заявлением, что ОС уже имеет
все возможные системные prerequisites.

## .NET: подготовка без запуска MSBuild

global.json фиксирует SDK; native/Directory.Build.props фиксирует runtime,
deterministic build и locked restore. Исходные csproj/C# не изменены: single-file,
self-contained, trimming и BuiltInComInteropSupport сохранены. Directory.Build.targets
содержит безусловную ошибку перед Restore/PrepareForBuild/Publish. Никакой property
или переменной для её обхода не добавлено.

Офлайн-feed разрешает только пять закреплённых nupkg: Windows SDK Ref, ILLink,
NETCore runtime.win-x64, host.win-x64 и NETCore ref. Их опубликованные metadata
dependency groups не содержат дополнительных пакетов. Это **ожидаемый набор
входов**, не выдуманный результат NuGet resolver. packages.lock.json и project.assets.json
SDK ещё не создавал; их наличие/совпадение не заявляется.

После допуска этапа 6 и проверяемого снятия native guard только в изолированной
копии выполняется один **офлайн bootstrap** с `RestoreLockedMode=false` и
`--use-lock-file`, затем граф/PackageDownload/contentHash проверяются по input lock.
Новые ID/версии/источники — остановка. Фактические locks/receipts сохраняются;
следующий restore уже `--locked-mode`, publish — только `--no-restore`.
Такой bootstrap не открывает сеть и не разрешает произвольные URL.

nuget.offline.config очищает источники и указывает локальный feed; signature
validation требуется. Не отключать проверку подписи/SSL и не устанавливать
сертификаты в доверенные хранилища для исправления restore. Если проверка цепочки
в изоляции не проходит, зафиксировать причину и остановиться. NuGetAudit=false
подавляет неявный сетевой advisory-запрос при restore; новый аудит на этом этапе
не проводился и это свойство не считается доказательством безопасности пакетов.

## Последовательность разрешённой будущей сборки

Точные argv находятся в recipe.json; этот раздел **не даёт разрешения выполнять их**.

1. Создать чистую Windows x64 VM/учётную запись без личных папок, браузерных
   профилей, GitHub/облачных токенов и подключённых дисков. Перенести только
   зафиксированное Git-дерево и подготовленные входы. Не копировать untracked
   файлы, .env, пользовательские конфиги и учётные данные с рабочего ПК.
2. На отдельном этапе получения данных разрешить только явные vendor URL,
   проверить полный hash перед распаковкой, создать новый приватный кеш и
   pnpm-store. Не запускать содержимое архивов. Проверить пути/ссылки при распаковке.
   Подготовить SDK и все toolset/nuget/npm кеши; фиксировать файл/URL/hash в receipt.
3. Отключить исходящую сеть на уровне ОС для build/restore и всех дочерних процессов.
   Очистить среду по recipe.json; пути к Node/pnpm/dotnet задавать абсолютно.
   Выполнить pnpm offline/frozen/ignore-scripts/ignore-pnpmfile. Никакого `npx`,
   `pnpm dlx`, Corepack auto-download, npm lifecycle или automatic native rebuild.
4. Разложить все три файла audify; FFmpeg распаковать в фиксированный ffmpeg-static
   путь, сверить хеш exe и положить README/LICENSE. Electron распаковать целиком,
   не выбирать несколько DLL по догадке. Удалённые интеграции не возвращать.
5. Получить и зафиксировать офлайн NuGet graph, выполнить locked restore и publish
   каждого helper. Сверить publish directory: один обязательный exe; PDB можно
   не поставлять. Неожиданные необходимые DLL/json — ошибка, а не молчаливое удаление.
6. Запустить подготовленные tar create/list/extract, ASAR unpack/read и sharp probes
   после отдельного снятия их guard в разрешённой копии. Это проверяет выбранные
   пути tar 7.5.22; совместимость всех неиспользуемых старых tar callers не заявлять.
7. После этапа 5 интерфейса/бренда выполнить подготовленный Windows icon generator.
   Он выдаёт ICO (DIB для размеров до 128, PNG 256) и logo-256.png, без macOS-артефактов.
8. Подготовить **проверяемый internal-only builder config**: extraMetadata.main
   указывает runtime entry, electronDist — проверенный локальный дистрибутив;
   все пути/кеши фиксированы. В этой отдельной конфигурации после допуска допустим
   forceCodeSigning=false **только для `--dir --publish never`**, с явной development
   маркировкой. Нельзя производить установщик или публичный артефакт. Корневой
   package.json остаётся с forceCodeSigning=true и guard; готового bypass config нет.
9. Собрать каталог, проверить полный member inventory/ASAR/unpacked closure,
   источники/лицензии, отсутствие лишних данных и ожидаемые хеши до исполнения.
   Только затем — разрешённые аудио/GPU/permission/recovery испытания этапа 6.
10. Подписанный NSIS, данные/удаление и подписи — этап 7. TUF/Authenticode updater
    остаётся отдельной работой; текущий обновлятор выключен.

Для GPU-приёмки нужна изоляция с реальным аппаратным ускорением и зафиксированным
GPU/драйвером. Software GPU/WARP в VM не даёт основания судить о производительности
на ПК пользователя. Образ VM, параметры и аппаратная конфигурация ещё не выбраны;
сейчас никакие VM/службы не создавались.

## Остановка и критерий завершения подготовки

Критерий этапа 4: источники/версии/хеши, полный обязательный native payload,
офлайн-порядок команд, различие internal/release, guards и метод проверки
совместимости записаны и проверяются собственным read-only checker.

До исполнения ещё нужны разрешение, изолированная среда/кеш, фактический NuGet
graph/lock и одобренная internal-конфигурация. Эти действия входят в подготовленную
последовательность этапа 6; они не замещаются результатом статических тестов.
Для выпуска дополнительно нужны лицензии/соответствующие исходники FFmpeg/SBOM,
издатель/подпись и приёмка установщика. npm advisory report не покрывает безопасность
нативного FFmpeg payload; готовность его публичной поставки не заявляется.

Неожиданный download, недостающий файл, несовпадение hash, подпись/restore failure,
неподходящий N-API или попытка получить unsigned installer немедленно останавливают
маршрут. Никаких winget, установки доверия, PATH/runtime/PowerShell fallback.

## Доказательства и источники

[stage-4-validation.json](stage-4-validation.json) содержит фактические проверки,
границы исполнения и подтверждение сохранности защищённого ядра. Прошлые отчёты
остаются снимками своих этапов; новые версии npm lock/аудио/шейдеров не вводились.

Первичные источники, прочитанные как данные:

- [Electron native modules](https://www.electronjs.org/docs/latest/tutorial/using-native-node-modules),
  [SRI-pinned electron archive](https://registry.npmjs.org/electron/-/electron-43.8.3.tgz).
- [audify v1.10.1 release metadata](https://api.github.com/repos/almoghamdani/audify/releases/tags/v1.10.1).
- [Microsoft .NET 8 release metadata](https://builds.dotnet.microsoft.com/dotnet/release-metadata/8.0/releases.json),
  [NuGet restore and implicit publish restore](https://learn.microsoft.com/en-us/dotnet/core/tools/dotnet-restore).
- [Microsoft Windows SDK Ref catalog](https://api.nuget.org/v3/catalog0/data/2024.11.12.02.18.52/microsoft.windows.sdk.net.ref.10.0.19041.56.json).
- [FFmpeg binary release metadata](https://api.github.com/repos/eugeneware/ffmpeg-static/releases/tags/b6.1.1).
- [SRI-pinned app-builder-lib](https://registry.npmjs.org/app-builder-lib/-/app-builder-lib-26.15.3.tgz):
  scheme.json, out/toolsets/windows.js, out/toolsets/7zip.js и download cache code;
  архив прочитан, ни один его модуль не исполнялся.
