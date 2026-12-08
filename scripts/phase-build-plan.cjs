/* Phase Visualizer. Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
// Read-only preparation checker. No processes, dependency imports, downloads or extraction.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const ROOT=path.resolve(__dirname,'..');
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const digestValid=d=>d&&['sha256','sha512'].includes(d.algorithm)&&(
  d.encoding==='hex'&&new RegExp('^[a-f0-9]{'+(d.algorithm==='sha256'?64:128)+'}$').test(d.value)||
  d.encoding==='base64'&&/^[A-Za-z0-9+/]+={0,2}$/.test(d.value)&&Buffer.from(d.value,'base64').length===(d.algorithm==='sha256'?32:64));
function verifyBytes(input,bytes){if(!digestValid(input.digest))throw Error('INVALID_DIGEST');const actual=crypto.createHash(input.digest.algorithm).update(bytes).digest(input.digest.encoding);if(actual!==input.digest.value)throw Error('INPUT_HASH_MISMATCH');return true;}
function allowedUrl(value){try{const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password&&!u.search&&!u.hash&&(
  u.hostname==='github.com'&&/^\/(electron\/electron|almoghamdani\/audify|eugeneware\/ffmpeg-static|electron-userland\/electron-builder-binaries)\/releases\/download\//.test(u.pathname)||
  u.hostname==='api.nuget.org'&&u.pathname.startsWith('/v3-flatcontainer/')||
  u.hostname==='builds.dotnet.microsoft.com'&&u.pathname.startsWith('/dotnet/Sdk/'))&&!/\/latest(?:\/|$)/i.test(u.pathname);}catch{return false;}}
function validateModel(lock,recipe,payload,pkg){
  const issues=[],need=(ok,reason)=>{if(!ok)issues.push(reason);};
  need(lock.executionAuthorized===false&&recipe.execute===false&&payload.internal.executionAuthorized===false,'Execution must remain unauthorized');
  need(lock.inputsReady===false&&lock.tools.dotnet.restoreGraphVerified===false,'Do not claim hydrated inputs or evaluated NuGet graph');
  need(lock.platform==='win32'&&lock.arch==='x64','Only Windows x64');
  need(lock.npm.lifecycle===false&&lock.npm.networkDuringBuild===false,'No lifecycle or build-time network');
  need(lock.npm.packageManager===pkg.packageManager&&lock.npm.packageManager==='pnpm@11.25.0','Package manager must remain pinned');
  need(lock.tools.node.version==='24.19.0'&&/^[a-f0-9]{64}$/.test(lock.tools.node.sha256),'Pin trusted Node tool');
  need(lock.tools.dotnet.version==='8.0.427'&&lock.tools.dotnet.runtime==='8.0.33'&&lock.tools.dotnet.windowsRef==='10.0.19041.56','Pin SDK/runtime/Windows reference pack');
  need(lock.audio.fallback.startsWith('none')&&lock.audio.doNotDisableRunAsNodeFuse===true,'Do not change audio transport or silently rebuild');
  const ids=new Set();
  for(const input of lock.inputs){need(!ids.has(input.id),'Duplicate input '+input.id);ids.add(input.id);need(allowedUrl(input.url),'Unapproved URL '+input.id);need(digestValid(input.digest),'Missing hash '+input.id);need(typeof input.version==='string'&&!/[~^*\s]|latest/i.test(input.version),'Unpinned input '+input.id);}
  need(lock.inputs.length===16,'Unexpected binary/NuGet input set');
  const audio=lock.inputs.find(x=>x.id==='audify-win-x64-napi10'),audioNames=audio?.members?.map(x=>x.name).sort();
  need(JSON.stringify(audioNames)===JSON.stringify(['build/Release/audify.node','build/Release/opus.dll','build/Release/rtaudio.dll']),'Complete audify native payload required');
  need(audio?.members?.every(x=>x.type==='0'&&x.peMachine===0x8664&&/^[a-f0-9]{64}$/.test(x.sha256)&&x.size>0),'Invalid native member receipt');
  need(pkg.main==='scripts/phase-development-gate.cjs'&&pkg.build.beforeBuild==='scripts/phase-build-gate.cjs'&&pkg.build.beforePack==='scripts/phase-build-gate.cjs','Startup/build guards retained');
  need(pkg.build.forceCodeSigning===true&&payload.release.forceCodeSigning===true,'Release signing must remain required');
  need(payload.internal.target==='dir'&&payload.internal.installerAllowed===false&&payload.internal.publish==='never'&&payload.internal.developmentLabelRequired===true,'Unsigned internal profile must never produce installer/publish');
  need(JSON.stringify(payload.asarUnpack)===JSON.stringify(pkg.build.asarUnpack),'Worker unpack closure drift');
  for(const suffix of ['audify.node','opus.dll','rtaudio.dll'])need(payload.required.some(x=>x.endsWith('/'+suffix)),'Missing required '+suffix);
  for(const file of [...payload.required,...payload.requiredInsideAsar])need(typeof file==='string'&&!file.startsWith('/')&&!/[\\:]|(?:^|\/)\.\.(?:\/|$)/.test(file),'Unsafe payload path');
  need(recipe.shell===false&&recipe.environment.clearInherited===true,'No shell/inherited build environment');
  need(recipe.network.installRestoreBuildPack.startsWith('deny'),'OS-level offline build required');
  const steps=new Set();
  for(const step of recipe.commands){need(!steps.has(step.id),'Duplicate recipe step');need(step.after.every(x=>steps.has(x)),'Recipe order invalid: '+step.id);steps.add(step.id);need([6,7].includes(step.phase),'No executable step authorized in phase 4');need(!step.args||step.args.every(x=>typeof x==='string'),'Commands must use argument arrays');}
  const install=recipe.commands.find(x=>x.id==='install-offline');
  for(const flag of ['--offline','--frozen-lockfile','--ignore-scripts','--ignore-pnpmfile'])need(install.args.includes(flag),'Missing install constraint '+flag);
  const publish=recipe.commands.find(x=>x.id==='native-publish');need(publish.args.includes('--no-restore'),'Publish must not restore implicitly');
  const bootstrap=recipe.commands.find(x=>x.id==='native-bootstrap-lock');need(bootstrap.network==='deny'&&bootstrap.args.includes('--configfile'),'Bootstrap must be offline and explicit');
  const internal=recipe.commands.find(x=>x.id==='pack-internal-directory');need(internal.args.includes('--dir')&&internal.args.includes('never')&&!internal.args.includes('nsis'),'Internal command must remain directory-only');
  need(lock.blockers.length>=6,'Readiness blockers must be recorded');return issues;
}
function inspect(root=ROOT){
  const read=file=>{const b=fs.readFileSync(path.join(root,file));if(b.length>4*1024**2)throw Error('Preparation file too large');return b.toString('utf8');};
  const json=file=>JSON.parse(read(file));
  const lock=json('config/build-preparation/inputs.lock.json'),recipe=json('config/build-preparation/recipe.json'),payload=json('config/build-preparation/payload.json'),pkg=json('package.json');
  const issues=validateModel(lock,recipe,payload,pkg);
  if(hash(fs.readFileSync(path.join(root,lock.npm.lock)))!==lock.npm.sha256)issues.push('npm lock changed');
  if(hash(fs.readFileSync(path.join(root,lock.npm.inventory)))!==lock.npm.inventorySha256)issues.push('Existing dependency inventory changed');
  const receiptFile=lock.tools.pnpm.receipt,receipt=json(receiptFile);
  if(hash(Buffer.from(read(receiptFile)))!==lock.tools.pnpm.receiptSha256||receipt.version!==lock.tools.pnpm.version||receipt.files.length!==lock.tools.pnpm.fileCount)issues.push('Trusted pnpm receipt changed');
  for(const f of receipt.files)if(!/^[a-f0-9]{64}$/.test(f.sha256)||f.path.includes('..')||path.isAbsolute(f.path))issues.push('Invalid pnpm tool receipt');
  const global=json('global.json');if(global.sdk.version!==lock.tools.dotnet.version||global.sdk.rollForward!=='disable'||global.sdk.allowPrerelease!==false)issues.push('SDK may roll forward');
  const props=read('native/Directory.Build.props'),target=read('native/Directory.Build.targets'),nuget=read('native/nuget.offline.config');
  for(const marker of ['<RuntimeFrameworkVersion>8.0.33</RuntimeFrameworkVersion>','<RestoreLockedMode>true</RestoreLockedMode>','<RestoreIgnoreFailedSources>false</RestoreIgnoreFailedSources>','<NuGetAudit>false</NuGetAudit>'])if(!props.includes(marker))issues.push('Missing native pin '+marker);
  if(!target.includes('BeforeTargets="Restore;PrepareForBuild;Publish"')||!target.includes('<Error ')||target.includes('Condition='))issues.push('Native guard is conditional/missing');
  if(!nuget.includes('<clear />')||!nuget.includes('../.phase-build/inputs/nuget-feed')||/https?:/.test(nuget)||!nuget.includes('value="require"'))issues.push('NuGet source/signature policy drift');
  for(const f of ['scripts/prepare-smtc.js','scripts/prepare-app-audio.js','scripts/rebuild-audify.js','scripts/gen-icons.js']){const t=read(f);if(!t.includes("require('./phase-development-gate.cjs');")||/spawn|execFile|require\(['"](?:electron|sharp|child_process)['"]\)/.test(t))issues.push('Direct legacy execution remains: '+f);}
  if(!read('scripts/phase-build-probes.cjs').includes("require('./phase-development-gate.cjs');"))issues.push('Foreign-code probes must remain blocked');
  if(!read('scripts/phase-windows-icons.cjs').includes("require('./phase-development-gate.cjs');"))issues.push('Icon generation must remain blocked');
  return {schemaVersion:1,date:'2026-10-27',staticPreparationPassed:issues.length===0,executionAuthorized:false,executionReady:false,releaseReady:false,npmPackages:lock.npm.count,pinnedExternalInputs:lock.inputs.length,pnpmToolFiles:receipt.files.length,audifyNativeMembers:3,recipeSteps:recipe.commands.length,issues,blockers:lock.blockers,
    notRun:['npm dependency/project lifecycle','dotnet/MSBuild/restore/compiler','downloaded native payloads and DLLs','sharp/asar/tar/builder code','app/Electron/audio/GPU/installer/signatures'],
    compatibility:'Prepared guarded probes and payload checks; no runtime compatibility claim.'};
}
if(require.main===module){if(process.argv.length>2){process.stderr.write('Read-only checker: execution/download arguments are forbidden.\n');process.exitCode=1;}else{try{const r=inspect();process.stdout.write(JSON.stringify(r,null,2)+'\n');if(r.issues.length)process.exitCode=1;}catch(e){process.stderr.write(e.message+'\n');process.exitCode=1;}}}
module.exports={validateModel,verifyBytes,allowedUrl,inspect};
