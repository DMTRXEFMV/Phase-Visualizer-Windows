/* Phase Visualizer. Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
// Included only in the explicitly authorized, unsigned local-test directory.
const {app}=require('electron'),fs=require('node:fs'),path=require('node:path');
const base=path.dirname(process.execPath),profile=path.join(base,process.argv.includes('--phase-revision15')?'revision15-test-profile':process.argv.includes('--phase-revision14')?'revision14-test-profile':process.argv.includes('--phase-design-acceptance')?'design-test-profile':process.argv.includes('--phase-acceptance')?'acceptance-test-profile':'test-profile');
fs.mkdirSync(profile,{recursive:true});
app.setName('Phase Visualizer — локальный тест');
app.setPath('userData',profile);app.setPath('sessionData',path.join(profile,'session'));
require('../src/main/main.js');
if(process.argv.includes('--phase-acceptance'))require('./phase-local-acceptance.cjs').run();
if(process.argv.includes('--phase-design-acceptance'))require('./phase-design-acceptance.cjs').run();

if(process.argv.includes('--phase-revision14'))require('./phase-revision14-acceptance.cjs').run();

if(process.argv.includes('--phase-revision15'))require('./phase-revision15-acceptance.cjs').run();
