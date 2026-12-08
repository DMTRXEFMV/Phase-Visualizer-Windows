/* Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
const {app,dialog,shell}=require('electron');
const path=require('node:path');
const fs=require('node:fs');
const {randomUUID}=require('node:crypto');
const name='Phase Visualizer';
// Older installations keep their settings and update trust under this identifier.
const dataDirectory='Phase Visualizer Local';
app.setName(name);
const slot=path.basename(path.dirname(process.execPath));
const base=path.join(app.getPath('appData'),dataDirectory,'profiles');
const profile=path.join(base,slot);
fs.mkdirSync(base,{recursive:true});
if(!fs.existsSync(profile)){
  const source=path.join(app.getPath('appData'),'Phase Visualizer Preview');
  const flag=path.resolve(path.dirname(process.execPath),'../../copy-preview');
  if(fs.existsSync(flag)&&fs.existsSync(path.join(source,'settings.json'))){
    const tmp=path.join(base,'import-'+randomUUID());
    try {
      require('../src/main/phase-profile-copy').snapshot(source,tmp);
      fs.renameSync(tmp,profile);
    }catch(error){dialog.showErrorBox(name,'Не удалось скопировать профиль Preview: '+error.message);app.exit(1);return;}
  }else fs.mkdirSync(profile);
}
app.setPath('userData',profile);
if(!app.requestSingleInstanceLock()){app.quit();return;}
app.on('second-instance',()=>{
  const win=require('electron').BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().includes('/admin/'));
  if(win){if(win.isMinimized())win.restore();win.show();win.focus();}
});
app.setPath('sessionData',path.join(profile,'session'));
app.setAppLogsPath(path.join(app.getPath('appData'),dataDirectory,'Logs'));
function migrateStartMenuShortcut() {
  if(process.platform!=='win32')return;
  const programs=path.join(app.getPath('appData'),'Microsoft','Windows','Start Menu','Programs');
  const oldLink=path.join(programs,'Phase Visualizer Local.lnk');
  const newLink=path.join(programs,'Phase Visualizer.lnk');
  const launcher=path.resolve(path.dirname(process.execPath),'../..','Phase Channel.exe');
  const pointsToLauncher=file=>shell.readShortcutLink(file).target.toLowerCase()===launcher.toLowerCase();
  if(!fs.existsSync(oldLink)||!pointsToLauncher(oldLink))return;
  if(!fs.existsSync(newLink))fs.copyFileSync(oldLink,newLink,fs.constants.COPYFILE_EXCL);
  if(pointsToLauncher(newLink))fs.unlinkSync(oldLink);
}
app.whenReady().then(migrateStartMenuShortcut).catch(error=>console.warn('Start menu shortcut:',error.message));
require('../src/main/main');

