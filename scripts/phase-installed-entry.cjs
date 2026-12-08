/* Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
const {app}=require('electron'),path=require('node:path'),fs=require('node:fs');
const pkg=require('../package.json');
const name=pkg.phaseInternalTest?'Phase Visualizer Preview':'Phase Visualizer';
app.setName(name);
const acceptance=pkg.phaseInternalTest&&process.argv.includes('--phase-revision16');
const profile=acceptance?path.join(path.dirname(process.execPath),process.argv.includes('--phase-showcase-only')?'revision16-demo-profile':'revision16-test-profile'):path.join(app.getPath('appData'),name);
const local=path.join(process.env.LOCALAPPDATA||app.getPath('appData'),name);
fs.mkdirSync(profile,{recursive:true});fs.mkdirSync(local,{recursive:true});
app.setPath('userData',profile);app.setPath('sessionData',path.join(profile,'session'));
app.commandLine.appendSwitch('disk-cache-dir',path.join(local,'Cache'));
app.setAppLogsPath(path.join(local,'Logs'));
require('../src/main/main.js');
if(acceptance)require('./phase-revision16-acceptance.cjs').run();
