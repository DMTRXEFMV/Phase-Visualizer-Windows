/* Phase Visualizer. Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const root=path.resolve(__dirname,'..');
const scope=JSON.parse(fs.readFileSync(path.join(root,'config/stage-6/execution-scope.json')));
if(!scope.authorization.mainPcExecution)throw Error('Ordinary local execution is not authorized');
const b=path.resolve(process.argv[2]||'');
if(!process.argv[2]||!b.startsWith(path.join(root,'.phase-build')+path.sep))throw Error('Unexpected build root');
const env=JSON.parse(fs.readFileSync(path.join(b,'build-env.json'))),source=env.PHASE_SOURCE_ROOT||path.join(b,'source');
const name=process.argv.includes('--revision15')?'20261029-revision15-app':process.argv.includes('--revision14')?'20261029-app':'20261027-app';
const output=path.join(process.env.LOCALAPPDATA,'PhaseVisualizerBuild',name);
const profile=path.join(output,'win-unpacked/test-profile');
const savedProfile=path.join(b,'saved-test-profile-'+Date.now());
if(fs.existsSync(profile))fs.cpSync(profile,savedProfile,{recursive:true});
const pkg=JSON.parse(fs.readFileSync(path.join(root,'package.json')));
pkg.main='scripts/phase-local-entry.cjs';
pkg.build={...pkg.build,productName:'Phase Visualizer Test',forceCodeSigning:false,
  directories:{output,buildResources:path.join(source,'build')},electronVersion:'43.8.3',electronDist:path.join(b,'electron'),
  files:[...pkg.build.files,'scripts/phase-local-entry.cjs','scripts/phase-local-acceptance.cjs','scripts/phase-design-acceptance.cjs','scripts/phase-revision14-acceptance.cjs','scripts/phase-revision15-acceptance.cjs'],
  beforeBuild:null,beforePack:null,
  win:{...pkg.build.win,signAndEditExecutable:false},
  extraMetadata:{main:'scripts/phase-local-entry.cjs',phaseInternalTest:true},
};
for(const file of ['phase-local-entry.cjs','phase-local-acceptance.cjs','phase-design-acceptance.cjs','phase-revision14-acceptance.cjs','phase-revision15-acceptance.cjs'])fs.copyFileSync(path.join(root,'scripts',file),path.join(source,'scripts',file));
fs.writeFileSync(path.join(source,'package.json'),JSON.stringify(pkg,null,2)+'\n');
env.ELECTRON_BUILDER_7ZIP_PATH=path.join(b,'7zip/7zip/bin/7za.exe');
env.ELECTRON_BUILDER_RCEDIT_PATH=path.join(b,'rcedit');
env.DOTNET_GENERATE_ASPNET_CERTIFICATE='false';
// The collector reads a captured tree; no shell or PATH tool lookup is needed.
env.PATH='';
env.PHASE_PNPM_CLI=env.PHASE_PNPM_CLI||path.join(path.dirname(path.dirname(process.execPath)),'node_modules/pnpm/bin/pnpm.cjs');
fs.copyFileSync(path.join(root,'scripts/phase-builder-driver.cjs'),path.join(source,'scripts/phase-builder-driver.cjs'));
fs.writeFileSync(path.join(b,'internal-builder.json'),JSON.stringify(pkg.build,null,2)+'\n');
const result=cp.spawnSync(process.execPath,[path.join(source,'scripts/phase-builder-driver.cjs'),'--win','--x64','--dir','--publish','never'],{cwd:source,env,encoding:'utf8',windowsHide:true,timeout:240000,maxBuffer:16*1024**2});
fs.writeFileSync(path.join(b,'pack.log'),(result.stdout||'')+(result.stderr||''));
console.log(((result.stdout||'')+(result.stderr||'')).slice(-6000));
if(result.status!==0)process.exitCode=1;else {
 if(fs.existsSync(savedProfile))fs.cpSync(savedProfile,profile,{recursive:true});
 console.log('Internal directory built at '+output);
}
