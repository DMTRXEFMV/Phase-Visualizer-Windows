/* Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const [build, revision] = process.argv.slice(2);
if (!build || !/^[a-f0-9]{40}$/.test(revision)) throw Error('Expected build directory and source commit');
const source = path.join(build, 'source');
const app = path.join(build, 'app');
const tools = path.join(build, 'tools/node_modules');
const pkg = require(path.join(source, 'package.json'));
const lock = require(path.join(source, 'config/build-preparation/inputs.lock.json'));
const asar = require(path.join(tools, '@electron/asar'));
const inputs = path.join(build, 'inputs');
const resources = path.join(build, 'runtime/resources');

async function assemble() {
  const modules = path.join(app, 'node_modules');
  const tar = require(path.join(tools, 'tar'));
  const audify = path.join(modules, 'audify');
  await tar.x({file:path.join(inputs,'audify-win-x64-napi10'),cwd:audify,strict:true});
  for (const member of lock.inputs.find(i=>i.id==='audify-win-x64-napi10').members) {
    const actual = crypto.createHash('sha256').update(fs.readFileSync(path.join(audify,member.name))).digest('hex');
    if (actual !== member.sha256) throw Error('Native audio module mismatch');
  }
  const ff = path.join(modules,'ffmpeg-static/ffmpeg.exe');
  const bytes = zlib.gunzipSync(fs.readFileSync(path.join(inputs,'ffmpeg-ffmpeg-win32-x64.gz')),{maxOutputLength:256*1024*1024});
  if (crypto.createHash('sha256').update(bytes).digest('hex') !== lock.inputs.find(i=>i.id==='ffmpeg-ffmpeg-win32-x64').digest.value) throw Error('FFmpeg mismatch');
  fs.writeFileSync(ff,bytes);
  for (const ext of ['README','LICENSE']) fs.copyFileSync(path.join(inputs,'ffmpeg-win32-x64.'+ext),ff+'.'+ext);

  // Only runtime files enter the archive. Keep pnpm metadata, links and build tools out.
  const stage = path.join(build,'stage');
  fs.mkdirSync(stage);
  fs.cpSync(modules,path.join(stage,'node_modules'),{recursive:true,filter:f=>!path.relative(modules,f).split(path.sep).some(n=>n.startsWith('.') && n!=='.')});
  for (const name of ['src','assets','licenses','locales','LICENSE','THIRD_PARTY_NOTICES.md','config/release','scripts/phase-local-channel-entry.cjs']) {
    const dest = path.join(stage,name);
    fs.mkdirSync(path.dirname(dest),{recursive:true});
    fs.cpSync(path.join(source,name),dest,{recursive:true});
  }
  fs.mkdirSync(path.join(stage,'build'));
  fs.copyFileSync(path.join(source,'assets/phase/flow-01.ico'),path.join(stage,'build/icon.ico'));
  fs.writeFileSync(path.join(stage,'package.json'),JSON.stringify({
    name:pkg.name,version:pkg.version,productName:'Phase Visualizer',description:pkg.description,
    author:pkg.author,license:pkg.license,homepage:pkg.homepage,repository:pkg.repository,
    main:'scripts/phase-local-channel-entry.cjs',phaseLocalChannel:true,phaseGithubChannel:true,
    phaseChannel:'GitHub Releases',phaseBuildCommit:revision
  },null,2));
  const archive = path.join(resources,'app.asar');
  const patterns = pkg.build.asarUnpack.map(glob=>'**/'+glob);
  await asar.createPackageWithOptions(stage,archive,{unpack:'{'+patterns.join(',')+'}'});
  for (const file of ['node_modules/ffmpeg-static/ffmpeg.exe','node_modules/audify/build/Release/audify.node','src/main/loopback-helper.js','src/shared/audio-devices.js']) {
    if (!fs.statSync(path.join(archive+'.unpacked',file)).size) throw Error('Unpacked file missing: '+file);
  }
  if (JSON.parse(asar.extractFile(archive,'package.json')).phaseBuildCommit !== revision) throw Error('Incorrect source revision');
}
assemble().catch(error=>{console.error(error);process.exitCode=1;});
