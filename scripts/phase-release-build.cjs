/* Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
// Explicit release candidate builder; legacy development gates and lifecycle policy remain intact.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),crypto=require('node:crypto');
const root=path.resolve(__dirname,'..'),release=require('../config/release/release.json');
const b=path.resolve(process.argv[2]||''),mode=process.argv[3];
if(!b.startsWith(path.join(root,'.phase-build')+path.sep)||!['internal-dir','internal-installer','production'].includes(mode))throw Error('Explicit build directory and mode required');
if(!release.authorization.localBuildAndTest||!release.authorization.installerAndUpdater)throw Error('Release candidate execution not authorized');
if(mode==='production')throw Error('Production release is gated until signing identity, TUF root and release approval are provisioned.');
const env=JSON.parse(fs.readFileSync(path.join(b,'build-env.json'))),source=env.PHASE_SOURCE_ROOT;
const output=path.join(process.env.LOCALAPPDATA,'PhaseVisualizerBuild','20261029-revision16-app');
if(!source||!path.isAbsolute(source))throw Error('Prepared dependency tree required');
for(const name of ['src','assets/phase','licenses','LICENSE','THIRD_PARTY_NOTICES.md','config/release'])fs.cpSync(path.join(root,name),path.join(source,name),{recursive:true});
for(const name of ['phase-installed-entry.cjs','phase-builder-driver.cjs','phase-local-entry.cjs','phase-revision16-acceptance.cjs','phase-revision16-extra.cjs','phase-revision16-showcase.cjs'])if(fs.existsSync(path.join(root,'scripts',name)))fs.copyFileSync(path.join(root,'scripts',name),path.join(source,'scripts',name));
const pkg=JSON.parse(fs.readFileSync(path.join(root,'package.json')));
pkg.version=release.version;pkg.main='scripts/phase-installed-entry.cjs';
pkg.phaseInternalTest=true;pkg.phaseChannel='beta · внутренний кандидат';
pkg.phaseBuildCommit=cp.execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim()+'+revision16';
pkg.build={...pkg.build,appId:release.previewAppId,productName:release.previewProductName,forceCodeSigning:false,
 directories:{output,buildResources:path.join(source,'build')},electronVersion:'43.8.3',electronDist:path.join(b,'electron'),
 beforeBuild:null,beforePack:null,publish:null,toolsets:{nsis:'1.2.1'},
 files:[...pkg.build.files,'config/release/**/*','scripts/phase-installed-entry.cjs','scripts/phase-local-entry.cjs','scripts/phase-revision16-*.cjs'],
 win:{...pkg.build.win,signAndEditExecutable:true,signExecutable:false},
 nsis:{...pkg.build.nsis,deleteAppDataOnUninstall:false,shortcutName:release.previewProductName,artifactName:'Phase-Visualizer-Preview-${version}-windows-x64-setup.exe'},
 extraMetadata:{main:'scripts/phase-installed-entry.cjs',phaseInternalTest:true,phaseChannel:pkg.phaseChannel,phaseBuildCommit:pkg.phaseBuildCommit}
};
const helper=path.join(source,'native/update-verifier/publish/phase-update-verifier.exe');
if(fs.existsSync(helper))pkg.build.win.extraResources=[...pkg.build.win.extraResources,{from:helper,to:'bin/phase-update-verifier.exe'}];
fs.writeFileSync(path.join(source,'package.json'),JSON.stringify(pkg,null,2)+'\n');
Object.assign(env,{PATH:'',ELECTRON_BUILDER_7ZIP_PATH:path.join(b,'7zip/7zip/bin/7za.exe'),ELECTRON_BUILDER_RCEDIT_PATH:path.join(b,'rcedit'),CSC_IDENTITY_AUTO_DISCOVERY:'false',PHASE_PNPM_CLI:path.join(path.dirname(path.dirname(process.execPath)),'node_modules/pnpm/bin/pnpm.cjs')});
if(fs.existsSync(path.join(b,'nsis/Bin/makensis.exe')))env.ELECTRON_BUILDER_NSIS_DIR=path.join(b,'nsis');
const args=[path.join(source,'scripts/phase-builder-driver.cjs'),'--win',...(mode==='internal-dir'?['--dir']:['nsis']),'--x64','--publish','never'];
const r=cp.spawnSync(process.execPath,args,{cwd:source,env,encoding:'utf8',windowsHide:true,timeout:600000,maxBuffer:16*1024**2});
fs.writeFileSync(path.join(b,'revision16-'+mode+'.log'),(r.stdout||'')+(r.stderr||''));
console.log(((r.stdout||'')+(r.stderr||'')).slice(-5500));
if(r.status!==0)process.exitCode=1;else{
 const artifacts=fs.readdirSync(output).filter(x=>x.endsWith('.exe')).map(name=>({name,sha256:crypto.createHash('sha256').update(fs.readFileSync(path.join(output,name))).digest('hex')}));
 fs.writeFileSync(path.join(b,'revision16-package.json'),JSON.stringify({version:release.version,mode,output,unsigned:true,public:false,artifacts},null,2));
 console.log('Private candidate: '+output);
}
