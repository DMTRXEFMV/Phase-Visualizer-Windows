/* Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
const fs=require('node:fs'),path=require('node:path');
function information(app) {
 const root=app.getAppPath(),pkg=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8'));
 const files=[['Phase Visualizer — MIT','LICENSE'],['SoundVisualizer — MIT','licenses/SoundVisualizer-LICENSE'],['Сторонние компоненты','THIRD_PARTY_NOTICES.md'],['Audiowide — SIL OFL','assets/phase/fonts/Audiowide-OFL.txt'],['Лицензии зависимостей сборки','licenses/RELEASE-DEPENDENCIES.txt']];
 const licenses=files.map(([name,file])=>({name,text:fs.readFileSync(path.join(root,file),'utf8')}));
 return {version:app.getVersion(),channel:pkg.phaseChannel||'внутренняя тестовая сборка',commit:pkg.phaseBuildCommit||'локальные изменения',dataPath:app.getPath('userData'),licenses};
}
module.exports={information};
