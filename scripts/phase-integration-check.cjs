/* Phase Visualizer. Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
// Literal source checks. Never evaluates imported source; not a whole-program proof.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
function listFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? listFiles(path.join(dir,e.name)) : [path.join(dir,e.name)]);
}
function inspect(root) {
  const failures = [], read = p => fs.readFileSync(path.join(root,p),'utf8');
  const record = JSON.parse(read('docs/development/integration-removal.json'));
  for (const c of record.changes) if (c.change === 'removed' && fs.existsSync(path.join(root,c.path))) failures.push('Removed integration returned: '+c.path);
  const files = listFiles(path.join(root,'src'));
  for (const file of files.filter(p => /\.js$/.test(p))) {
    const text = fs.readFileSync(file,'utf8'), rel = path.relative(root,file).replaceAll('\\','/');
    const updateTransport=rel==='src/main/phase-update-fetcher.js';
    const networkModule=/require\(\s*['"](?:node:)?(?:http|https|net|tls|dgram|dns)['"]/g;
    if ([...text.matchAll(networkModule)].some(m=>!updateTransport||m[0]!=="require('node:https'") || /\bnew\s+WebSocket\s*\(|\bcreateServer\s*\(/.test(text)) failures.push('Network primitive in '+rel);
    for (const match of text.matchAll(/require\(\s*['"](\.\.?\/[^'"]+)['"]\s*\)/g)) {
      const target = path.resolve(path.dirname(file),match[1]);
      if (![target,target+'.js',target+'.cjs',path.join(target,'index.js')].some(p=>fs.existsSync(p))) failures.push('Unresolved relative module: '+rel+' -> '+match[1]);
    }
  }
  const main = read('src/main/main.js');
  const preloads = read('src/main/preload-admin.js')+read('src/main/preload-visualizer.js');
  if (/(?:ipcMain|ipcRenderer)\.(?:on|handle|send|invoke)\(\s*['"](?:mcp:|lighting:|openrgb:|artnet:|osc:|oscout:|osc-hit|stream:|texture:|cam-|tempo:)/.test(main+preloads)) failures.push('Removed integration IPC is exposed');
  if (!/notifyAdmin\('audio-meter', data\)/.test(main) || !/relayMdFollow\(e.sender, data.mdPreset\)/.test(main)) failures.push('Local meter/follow relay missing');
  if (!/anyVisualizerOpen\(\) \|\| previewSubscribed/.test(main)) failures.push('Local capture demand missing');
  for (const token of ["sendToVisualizers('native-audio', frame)","if (previewSubscribed) notifyAdmin('native-audio', frame)","sendToVisualizers('lyrics-clock', anchor)"]) if (!main.includes(token)) failures.push('Local delivery lost: '+token);
  for (const file of files.filter(p=>/\.html$/.test(p))) {
    const text=fs.readFileSync(file,'utf8');
    for(const match of text.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/g)) {
      if (/^[a-z]+:/i.test(match[1]) || !fs.existsSync(path.resolve(path.dirname(file),match[1]))) failures.push('Missing or external HTML script: '+path.relative(root,file)+' -> '+match[1]);
    }
  }
  const baseline = JSON.parse(read('docs/architecture/protected-core.json'));
  const order=[...read('src/visualizer/index.html').matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/g)].map(m=>m[1]);
  if(JSON.stringify(order)!==JSON.stringify(baseline.visualizerScriptOrder)) failures.push('Visualizer script order changed');
  for(const f of record.retainedLocalActionFunctions) {
    const text=read(f.targetPath),a=new RegExp('^  (?:async )?function '+f.name+'\\(','m').exec(text);
    if(!a) { failures.push('Missing local action '+f.name);continue; }
    const tail=text.slice(a.index),b=/^  }\n/m.exec(tail);
    if(!b||crypto.createHash('sha256').update(tail.slice(0,b.index+b[0].length)).digest('hex')!==(f.englishSourceSha256||f.sha256)) failures.push('Local action implementation changed '+f.name);
  }
  const lock=JSON.parse(read('docs/development/dependency-lock-inventory.json'));
  if(Object.keys(lock.packages).some(p=>p.includes('@napolab/texture-bridge'))) failures.push('Texture bridge dependency remains');
  return {sourceFilesInspected:files.length,removedFiles:record.changes.filter(c=>c.change==='removed').length,retainedLocalFunctions:record.retainedLocalActionFunctions.length,visualizerScripts:order.length,failures};
}
if(require.main===module) {const result=inspect(path.resolve(__dirname,'..'));console.log(JSON.stringify(result,null,2));if(result.failures.length)process.exitCode=1;}
module.exports={inspect};
