/* Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
// Repack the verified internal runtime while retaining unpacked native modules and integrity records.
'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const root=path.resolve(__dirname,'..');
const base=process.env.PHASE_VERIFIED_RUNTIME||path.join(process.env.LOCALAPPDATA,'Programs','Phase Visualizer Preview');
const out=path.join(root,'.phase-build','hal');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const original=fs.readFileSync(path.join(base,'resources','app.asar'));
if(hash(original)!=='89eb6058d3d1bd2781402e6664e1cf9ecb4461cb2790bbb1869ede5d766e4e75')throw Error('Unexpected base ASAR');
const revision=process.env.PHASE_REVISION || require('node:child_process').execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
if(!/^[a-f0-9]{40}$/.test(revision))throw Error('Expected the full source commit for this build');
const exe='Phase Visualizer Preview.exe';
if(hash(fs.readFileSync(path.join(base,exe)))!=='1c766aea6e7eb8e6c76caeb064c4f1b5b7e488f3ec65b7e354fc43c113f41d70')throw Error('Unexpected runtime');
const offset=8+original.readUInt32LE(4);
const readHeader=()=>JSON.parse(original.subarray(16,16+original.readUInt32LE(12)));
function pack(version,file,qa){
  const tree=readHeader(),buffers=[];
  let size=0;
  tree.files.scripts.files['phase-local-channel-entry.cjs']={};
  tree.files.src.files.main.files['phase-local-channel.js']={};
  tree.files.src.files.main.files['phase-github-channel.js']={};
  tree.files.config.files.release.files['github-root.json']={};
  if(qa)tree.files.scripts.files['phase-channel-acceptance.cjs']={};
  function visit(entries,parent){
    for(const [name,item] of Object.entries(entries)){
      const rel=parent+name;
      if(item.files){visit(item.files,rel+'/');continue;}
      if(item.unpacked||item.link)continue;
      let bytes=original.subarray(offset+Number(item.offset),offset+Number(item.offset)+item.size);
      if(rel.startsWith('src/')||rel==='scripts/phase-local-channel-entry.cjs'||rel==='scripts/phase-channel-acceptance.cjs')bytes=fs.readFileSync(path.join(root,rel));
      if(rel.startsWith('config/release/'))bytes=fs.readFileSync(path.join(root,rel));
      if(rel==='package.json'){
        const source=require('../package.json');
        const online=version===source.version&&!qa;
        const pkg={name:source.name,productName:'Phase Visualizer',description:source.description,author:source.author,license:source.license,homepage:source.homepage,repository:source.repository,version,main:'scripts/phase-local-channel-entry.cjs',phaseInternalTest:false,phaseLocalChannel:true,phaseGithubChannel:online,phaseChannel:online?'GitHub Releases':'локальный',phaseBuildCommit:revision};
        bytes=Buffer.from(JSON.stringify(pkg,null,2));
      }
      if(qa==='exit'&&rel==='scripts/phase-local-channel-entry.cjs')bytes=Buffer.from("require('electron').app.exit(23);");
      else if(qa&&rel==='scripts/phase-local-channel-entry.cjs')bytes=Buffer.concat([bytes,Buffer.from("\nrequire('./phase-channel-acceptance.cjs').run();\n")]);
      item.size=bytes.length;item.offset=String(size);size+=bytes.length;buffers.push(bytes);
      const blockSize=4194304,blocks=[];
      for(let i=0;i<bytes.length;i+=blockSize)blocks.push(hash(bytes.subarray(i,i+blockSize)));
      item.integrity={algorithm:'SHA256',hash:hash(bytes),blockSize,blocks};
    }
  }
  visit(tree.files,'');
  const json=Buffer.from(JSON.stringify(tree)),header=Buffer.alloc(16+Math.ceil(json.length/4)*4);
  header.writeUInt32LE(4);header.writeUInt32LE(header.length-8,4);header.writeUInt32LE(header.length-12,8);header.writeUInt32LE(json.length,12);json.copy(header,16);
  fs.writeFileSync(file,Buffer.concat([header,...buffers]));
}
fs.mkdirSync(out,{recursive:true});
const target=process.argv.find(v=>v.startsWith('--target='))?.slice(9)||require('../package.json').version;
if(!/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(target))throw Error('Invalid target version');
for(const version of ['0.1.1',target])pack(version,path.join(out,version+'.asar'),false);
if(process.argv.includes('--qa')){
  pack('0.1.1',path.join(out,'qa.asar'),true);
  pack('0.1.3',path.join(out,'qa-early-exit.asar'),'exit');
}
const runtime=path.join(out,'runtime');
fs.mkdirSync(runtime,{recursive:true});
for(const entry of fs.readdirSync(base)){
  if(/^Uninstall |^test-results$|profile$/i.test(entry))continue;
  fs.cpSync(path.join(base,entry),path.join(runtime,entry===exe?'Phase Visualizer.exe':entry),{recursive:true,filter:f=>path.basename(f)!=='app.asar'});
}
fs.copyFileSync(path.join(out,'0.1.1.asar'),path.join(runtime,'resources','app.asar'));

