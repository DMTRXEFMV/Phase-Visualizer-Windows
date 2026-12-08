/* Phase Visualizer. Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
// Build-copy adapter: retain builder's pnpm collector, invoke the pinned CLI directly,
// without its Windows .cmd/PowerShell bridge. Never included in the application.
const fs=require('node:fs'),path=require('node:path');
const source=path.resolve(__dirname,'..');
if(JSON.parse(fs.readFileSync(path.join(source,'node_modules/app-builder-lib/package.json'))).version!=='26.15.3')throw Error('Unexpected builder version');
const cli=process.env.PHASE_PNPM_CLI;
if(!cli||!path.isAbsolute(cli)||!fs.existsSync(cli))throw Error('Pinned pnpm CLI required');
const captured=JSON.parse(fs.readFileSync(process.env.PHASE_COLLECTOR_INPUTS));
if(captured.version.trim()!=='11.25.0')throw Error('Unexpected captured pnpm version');
JSON.parse(captured.list);
const {PnpmNodeModulesCollector}=require(path.join(source,'node_modules/app-builder-lib/out/node-module-collector/pnpmNodeModulesCollector.js'));
PnpmNodeModulesCollector.prototype.streamCollectorCommandToFile=function(command,args,cwd,output){
  if(!/^pnpm(?:\.cmd)?$/i.test(path.basename(command))||!['list','--version','config'].includes(args[0]))throw Error('Unexpected collector command');
  // Snapshot before staging native payload. Collector queries must not re-materialize pnpm's store.
  fs.writeFileSync(output,captured[args[0]==='--version'?'version':args[0]]);
  return Promise.resolve();

};
require(path.join(source,'node_modules/electron-builder/cli.js'));
