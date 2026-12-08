/* Phase Visualizer. Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process');
const root=path.resolve(__dirname,'..'),scope=JSON.parse(fs.readFileSync(path.join(root,'config/stage-6/execution-scope.json')));
if(!scope.authorization.mainPcExecution)throw Error('Ordinary local execution is not authorized');
const b=path.resolve(process.argv[2]||'');if(!process.argv[2]||!b.startsWith(path.join(root,'.phase-build')+path.sep))throw Error('Unexpected build root');
const out=path.join(process.env.LOCALAPPDATA,'PhaseVisualizerBuild/20261027-app/win-unpacked'),all=JSON.parse(fs.readFileSync(path.join(b,'build-env.json'))),env={};
for(const key of ['SystemRoot','WINDIR','USERPROFILE','APPDATA','LOCALAPPDATA','TEMP','TMP'])if(all[key])env[key]=all[key];
env.TEMP=env.TMP=path.join(out,'test-temp');fs.mkdirSync(env.TEMP,{recursive:true});
const quick=process.argv.includes('--quick'),design=process.argv.includes('--design'),args=[design?'--phase-design-acceptance':'--phase-acceptance','--smoke',...(quick?['--phase-quick']:[])];
const child=spawn(path.join(out,'Phase Visualizer Test.exe'),args,{cwd:out,env,windowsHide:true,stdio:['ignore','pipe','pipe']});
const log=fs.createWriteStream(path.join(b,design?'design-acceptance.log':quick?'acceptance-quick.log':'acceptance.log'));
child.stdout.pipe(log,{end:false});child.stderr.pipe(log,{end:false});
const timer=setTimeout(()=>child.kill(),270000);
child.on('exit',(code,signal)=>{clearTimeout(timer);log.end();console.log(JSON.stringify({exitCode:code,signal,report:path.join(out,design?'test-results/design/runtime.json':'test-results/runtime.json')}));process.exitCode=code===0?0:1;});
child.on('error',e=>{console.error(e.message);process.exitCode=1;});
