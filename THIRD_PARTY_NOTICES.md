# Сторонний код и авторство

Phase Visualizer использует исходники SoundVisualizer v3.1.5: commit f74f2a3ff48fea363952289e37875c8ec9efb998.

Автор исходной программы: Copyright (c) 2026 Çağan Turgut (CaYatur) — CaYaDev, https://cayadev.com. Исходная лицензия MIT сохранена побайтно в [licenses/SoundVisualizer-LICENSE](licenses/SoundVisualizer-LICENSE); авторские заголовки в исходниках сохранены. Собственные изменения Phase распространяются по [MIT](LICENSE).

Происхождение каждого принятого файла и исключения: [реестр импорта](docs/development/upstream-import.json). Оригинальные README/CHANGELOG/CONTRIBUTING/ROADMAP и текстовая документация размещены в docs/upstream/v3.1.5; описания возможностей в них относятся к upstream, не к текущей готовности Phase. Демонстрационные скриншоты не перенесены, поэтому их относительные ссылки в архивных документах могут не открываться.

Для кандидата 0.1.0-beta.1 собраны тексты лицензий закреплённого runtime-дерева в `licenses/RELEASE-DEPENDENCIES.txt` и инвентарь `docs/development/release-sbom.cdx.json`. Это инвентарь компонентов, а не подтверждение полной готовности к публичному распространению бинарников.

FFmpeg 6.1.1 essentials Gyan в составе кандидата распространяется по GPL v3; его README и лицензия включены в уведомления. MIT Phase не заменяет GPL и не распространяется на все бинарные компоненты. До публичной поставки требуется комплект соответствующих исходников FFmpeg и связанных библиотек, окончательная проверка native-состава и условий его распространения. Уведомления Electron/Chromium поставляются отдельными файлами рядом с приложением; Audiowide сохраняет SIL OFL.

## Изменения Phase — DMTRXEFMV (29.10.2026)

Разработчик форка и собственных компонентов: DMTRXEFMV. Собственные Phase Flow SVG-иконки, процедурная бесшовная фактура кожи, шейдеры Phase/NMS и новый интерфейс распространяются по MIT. Исходные copyright-заголовки, licenses/SoundVisualizer-LICENSE и имена авторов импортированных пресетов сохраняются. Уведомления об исходной основе не означают авторство upstream над новыми компонентами Phase; бренд форка не меняет лицензий сторонних компонентов.

[Инвентаризация метаданных лицензий зависимостей](docs/development/DEPENDENCY_LICENSES.md). Она не подменяет проверку вложенных бинарных компонентов/ресурсов перед публичным выпуском. Архив docs/upstream сохраняет исходные названия как исторические данные.

## Audiowide — logo font (revision 1.5)

Audiowide Regular: Copyright (c) 2012 by Brian J. Bonislawsky DBA Astigmatic (AOETI), with Reserved Font Name "Audiowide". The unmodified font is distributed under SIL Open Font License 1.1; see `assets/phase/fonts/Audiowide-OFL.txt`. It is bundled locally and is not covered by Phase's MIT license. Google Fonts source and file checksum are recorded in `docs/design/logo-options-1.5/provenance.json`.

The English-source revision translates original explanatory comments and built-in captions without transferring authorship. Original copyright holders, project links and license notices remain present. Fourteen legacy factory labels are isolated as compatibility data in `locales/legacy-layer-labels.json`; they allow older saved layers to retain automatic localization without renaming user content.
