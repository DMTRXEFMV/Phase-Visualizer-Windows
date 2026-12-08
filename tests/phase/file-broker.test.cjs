/* Phase Visualizer. Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createFileBroker,localPath}=require('../../src/main/phase-files');
const media=require('../../src/main/phase-media');
function fixture(t){const base=fs.mkdtempSync(path.join(os.tmpdir(),'phase-own-policy-'));t.after(()=>{assert.ok(path.resolve(base).startsWith(path.resolve(os.tmpdir())+path.sep));assert.match(path.basename(base),/^phase-own-policy-/);fs.rmSync(base,{recursive:true,force:true});});const managed=path.join(base,'profile'),app=path.join(base,'app'),external=path.join(base,'external');fs.mkdirSync(app);fs.mkdirSync(external);const options={managedRoot:managed,appRoot:app,tempParent:base};return {base,managed,app,external,options,b:createFileBroker(options)};}
test('Windows path grammar rejects network, devices, traversal, ADS and aliases',()=>{
  for(const s of ['node','C:relative','\\\\server\\file','\\\\?\\C:\\file','C:\\a\\..\\b','C:\\a:stream','C:\\NUL.png','C:\\COM¹.jpg','C:\\a.\\b','C:\\x\\bad?.png','C:\\x\u0000'])assert.throws(()=>localPath(s,'win32'),s);
  assert.equal(localPath('C:\\Русский каталог\\image.png','win32'),'C:\\Русский каталог\\image.png');
});
test('configuration paths cannot grant read or write authority',t=>{
  const {b,external,managed}=fixture(t),secret=path.join(external,'secret.json');fs.writeFileSync(secret,'secret');
  assert.throws(()=>b.fs.readFileSync(secret),/DENIED/);assert.throws(()=>b.resolve(secret),/DENIED/);
  assert.throws(()=>b.fs.writeFileSync(secret,'changed'),/DENIED/);assert.equal(fs.readFileSync(secret,'utf8'),'secret');
  const file=path.join(managed,'settings.json');b.fs.writeFileSync(file,'old');b.fs.writeFileSync(file,'new');
  assert.equal(b.fs.readFileSync(file,'utf8'),'new');assert.equal(b.fs.readFileSync(file+'.phase-backup','utf8'),'old');
});
test('selection IDs persist independently of imported settings and do not widen writes',t=>{
  const {b,external,options}=fixture(t),file=path.join(external,'video.mp4');fs.writeFileSync(file,'clip');
  const token=b.grant(file,{persist:true});assert.match(token,/^res_[a-f0-9]{48}$/);assert.equal(b.resolve(token),file);
  assert.throws(()=>b.resolve(token,true));assert.throws(()=>b.fs.writeFileSync(file,'bad'));
  const restarted=createFileBroker(options);assert.equal(restarted.resolve(token),file);
  assert.throws(()=>restarted.resolve(file));assert.equal(restarted.fs.readFileSync(file,'utf8'),'clip');
});
test('revoking a window clears temporary selections',t=>{
  const {b,external}=fixture(t),file=path.join(external,'a.wav');fs.writeFileSync(file,'audio');const wc={};
  const token=b.run({webContents:wc},()=>b.grant(file));assert.equal(b.resolve(token),file);b.revoke(wc);assert.throws(()=>b.resolve(token));
});
test('save dialog authorizes one destination and atomic writes retain existing data on error',t=>{
  const {b,external}=fixture(t),file=path.join(external,'out.json');fs.writeFileSync(file,'original');b.grant(file,{write:true});
  b.fs.writeFileSync(file,'replacement');assert.equal(fs.readFileSync(file,'utf8'),'replacement');assert.equal(fs.readFileSync(file+'.phase-backup','utf8'),'original');
  assert.throws(()=>b.fs.writeFileSync(path.join(external,'other.json'),'bad'));
  assert.deepEqual(fs.readdirSync(external).sort(),['out.json','out.json.phase-backup']);
});
test('directory grants reject prefix siblings and junction escapes',t=>{
  const {b,external,managed}=fixture(t);b.grant(external,{directory:true});
  const sibling=external+'-other';fs.mkdirSync(sibling);fs.writeFileSync(path.join(sibling,'secret.txt'),'secret');
  assert.throws(()=>b.fs.readFileSync(path.join(sibling,'secret.txt')));
  const link=path.join(managed,'escape');fs.symlinkSync(sibling,link,'junction');
  assert.throws(()=>b.fs.readFileSync(path.join(link,'secret.txt')),/REPARSE/);
  assert.throws(()=>b.fs.writeFileSync(path.join(link,'new.txt'),'bad'),/REPARSE/);
});
test('bounded reads detect growth and copied files use verified source handles',t=>{
  const {b,external,managed}=fixture(t),file=path.join(external,'a.bin');fs.writeFileSync(file,Buffer.alloc(2048,7));b.grant(file);
  assert.throws(()=>b.read(file,undefined,1024),/LIMIT/);
  const out=path.join(managed,'out.bin');b.fs.copyFileSync(file,out);assert.deepEqual(b.fs.readFileSync(out),Buffer.alloc(2048,7));
  assert.throws(()=>b.fs.openSync(out,'w'),/FLAGS/);assert.throws(()=>b.fs.readSync(999,Buffer.alloc(1),0,1,0),/FD/);
});
test('read streams preserve byte ranges from an already opened file',async t=>{
  const {b,external}=fixture(t),file=path.join(external,'v.mp4');fs.writeFileSync(file,'0123456789');b.grant(file);
  const chunks=[];for await(const c of b.fs.createReadStream(file,{start:3,end:6}))chunks.push(c);
  assert.equal(Buffer.concat(chunks).toString(),'3456');
});
test('file URL requests expose only bundled UI/assets, not selected or profile files',t=>{
  const {b,managed,app,external}=fixture(t),{pathToFileURL}=require('node:url');
  assert.ok(b.approvedFileURL(pathToFileURL(path.join(app,'src','admin','index.html')).href));
  for(const p of [path.join(managed,'settings.json'),path.join(external,'secret'),path.join(app,'.git','config')])assert.equal(b.approvedFileURL(pathToFileURL(p).href),false);
});
test('dialog completion after navigation cannot grant a resource',async t=>{
  const {b,external}=fixture(t),file=path.join(external,'a.mp4');fs.writeFileSync(file,'data');let current=true;
  const dialogs=b.dialogFacade({showOpenDialog:async()=>{current=false;return {canceled:false,filePaths:[file]};}},{isCurrent:()=>current});
  await assert.rejects(b.run({webContents:{}},()=>dialogs.showOpenDialog({}, {properties:['openFile']})),/REVOKED/);
  assert.throws(()=>b.fs.readFileSync(file),/DENIED/);
});
test('opaque media protocol preserves GET, HEAD and suffix Range without accepting paths',async t=>{
  const {b,external}=fixture(t),file=path.join(external,'v.mp4');fs.writeFileSync(file,'0123456789');const id=b.grant(file);
  const request=(url,method='GET',range)=>({url,method,headers:new Headers(range?{range}:{})});
  const url='sv-media://local/'+id;
  let r=media.serve(b,request(url,'GET','bytes=3-6'));assert.equal(r.status,206);assert.equal(r.headers.get('content-range'),'bytes 3-6/10');assert.equal(await r.text(),'3456');
  r=media.serve(b,request(url,'HEAD'));assert.equal(r.status,200);assert.equal(r.headers.get('content-length'),'10');assert.equal(await r.text(),'');
  r=media.serve(b,request(url,'GET','bytes=-2'));assert.equal(await r.text(),'89');
  for(const range of ['bytes=10-','bytes=0-1,3-4','bytes=-0','bytes=99999999999999999-'])assert.equal(media.serve(b,request(url,'GET',range)).status,416);
  assert.equal(media.serve(b,request('sv-media://local/'+encodeURIComponent(file))).status,403);
  assert.equal(media.serve(b,request(url,'POST')).status,405);
});
test('all IPC-reachable libraries use the filesystem broker and no home discovery remains',()=>{
  for(const name of ['main','presets-store','logo-library','media-library','lyrics-library','milkdrop-textures','milkdrop-sprite-files','milkdrop-thumbs','settings-guard','instances','video-decode','milkdrop-import','zip-reader']) {
    const text=fs.readFileSync(path.join(__dirname,'../../src/main/'+name+'.js'),'utf8');
    assert.ok(!/require\(['"](?:node:)?fs['"]\)/.test(text),name);
  }
  const main=fs.readFileSync(path.join(__dirname,'../../src/main/main.js'),'utf8');
  assert.ok(!main.includes('mdImport.discover('));assert.ok(!main.includes('isConfiguredMedia('));
  assert.ok(main.includes("require('./phase-media').serve(fileBroker, request)"));
  assert.ok(main.includes('allowFile: fileBroker.approvedFileURL'));
});
test('renderer default names cannot send the save dialog to a network path',async t=>{
  const {b}=fixture(t);let received;const dialogs=b.dialogFacade({showSaveDialog:async(_parent,opts)=>{received=opts.defaultPath;return {canceled:true};}},{isCurrent:()=>true});
  await b.run({webContents:{},channel:'file:export-json'},()=>dialogs.showSaveDialog({}, {defaultPath:'\\\\server\\share\\export.json'}));assert.equal(received,'export.json');
});
test('oversized original JSON is retained when a bounded backup cannot be made',t=>{
  const {b,managed}=fixture(t),file=path.join(managed,'settings.json'),fd=fs.openSync(file,'w');fs.ftruncateSync(fd,64*1024**2+1);fs.closeSync(fd);
  assert.throws(()=>b.fs.writeFileSync(file,'{}'),/BACKUP_LIMIT/);assert.equal(fs.statSync(file).size,64*1024**2+1);
});
