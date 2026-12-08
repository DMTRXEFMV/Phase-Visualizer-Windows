/* Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
const {app,dialog}=require('electron');
const path=require('node:path');
const fs=require('node:fs');
const {randomUUID}=require('node:crypto');
const name='Phase Visualizer Local';
app.setName(name);
const slot=path.basename(path.dirname(process.execPath));
const base=path.join(app.getPath('appData'),name,'profiles');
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
app.setAppLogsPath(path.join(app.getPath('appData'),name,'Logs'));
require('../src/main/main');

