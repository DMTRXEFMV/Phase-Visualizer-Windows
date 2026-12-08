/* Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{createRequire}=require('node:module');
const root=path.resolve(__dirname,'..'),source=path.resolve(process.argv[2]||'');
if(!process.argv[2]||!fs.existsSync(path.join(source,'node_modules')))throw Error('Prepared dependency tree required');
const components=[],seen=new Set(),notices=[];
function locate(name,parent){const req=createRequire(path.join(parent,'package.json'));try{return req.resolve(name+'/package.json');}catch{let dir=path.dirname(req.resolve(name));while(dir!==path.dirname(dir)){const file=path.join(dir,'package.json');if(fs.existsSync(file)&&JSON.parse(fs.readFileSync(file)).name===name)return file;dir=path.dirname(dir);}throw Error('Missing package '+name);}}
function collect(name,parent){const file=locate(name,parent),pkg=JSON.parse(fs.readFileSync(file)),dir=path.dirname(file),id=pkg.name+'@'+pkg.version;if(seen.has(id))return;seen.add(id);
 const files=fs.readdirSync(dir).filter(x=>/^licen[sc]e|^copying|^notice/i.test(x)&&fs.statSync(path.join(dir,x)).isFile());
 components.push({type:'library',name:pkg.name,version:pkg.version,purl:'pkg:npm/'+encodeURIComponent(pkg.name)+'@'+pkg.version,licenses:pkg.license?[{license:{name:typeof pkg.license==='string'?pkg.license:JSON.stringify(pkg.license)}}]:[],properties:[{name:'phase:license-files',value:files.join(', ')}]});
 for(const f of files)notices.push('\n\n=== '+id+' / '+f+' ===\n\n'+fs.readFileSync(path.join(dir,f),'utf8'));
 for(const dep of Object.keys(pkg.dependencies||{}))collect(dep,dir);
}
for(const name of Object.keys(require('../package.json').dependencies))collect(name,source);
const native=[['Electron','43.8.3','MIT; bundled Chromium notices'],['.NET runtime','8.0.33','MIT; bundled .NET notices'],['FFmpeg (Gyan essentials)','6.1.1','GPL-3.0-or-later'],['Audiowide','Regular','OFL-1.1'],['RtAudio / Opus','audify 1.10.1 native build','See native notices']];
for(const [name,version,license]of native)components.push({type:'library',name,version,licenses:[{license:{name:license}}]});
const ff=path.join(source,'node_modules/ffmpeg-static');for(const f of ['ffmpeg.exe.LICENSE','ffmpeg.exe.README'])notices.push('\n\n=== '+f+' ===\n\n'+fs.readFileSync(path.join(ff,f),'utf8'));
const output=path.join(root,'licenses/RELEASE-DEPENDENCIES.txt');fs.writeFileSync(output,'Phase Visualizer dependency notices. Generated from the prepared, locked runtime tree.\nThese licenses are not replaced by Phase MIT.\n'+notices.join(''));
const bom={bomFormat:'CycloneDX',specVersion:'1.6',version:1,metadata:{component:{type:'application',name:'Phase Visualizer',version:require('../config/release/release.json').version},properties:[{name:'phase:scope',value:'Prepared runtime packages and native inventory; not a complete license clearance. FFmpeg corresponding-source redistribution and native dependency closure remain release gates.'}]},components};
fs.writeFileSync(path.join(root,'docs/development/release-sbom.cdx.json'),JSON.stringify(bom,null,2)+'\n');
console.log(JSON.stringify({components:components.length,noticeSha256:crypto.createHash('sha256').update(fs.readFileSync(output)).digest('hex')}));
