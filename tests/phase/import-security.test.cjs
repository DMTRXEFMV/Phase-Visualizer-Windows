/* Phase Visualizer. Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),zlib=require('node:zlib'),crypto=require('node:crypto');
const zip=require('../../src/main/phase-zip'),policy=require('../../src/main/phase-import-policy');
const {createFileBroker}=require('../../src/main/phase-files'),{createTransactions}=require('../../src/main/phase-transactions');
function archive(files) {
  const locals=[],central=[];let offset=0;
  for(const f of files) {
    const name=Buffer.from(f.name),body=Buffer.from(f.data||''),raw=f.method===8?zlib.deflateRawSync(body):body,size=f.size??body.length,crc=zip.crc32(body),flags=0x800|(f.descriptor?8:0);
    const lh=Buffer.alloc(30);lh.writeUInt32LE(0x04034b50);lh.writeUInt16LE(20,4);lh.writeUInt16LE(flags,6);lh.writeUInt16LE(f.method||0,8);lh.writeUInt32LE(f.descriptor?0:crc,14);lh.writeUInt32LE(f.descriptor?0:raw.length,18);lh.writeUInt32LE(f.descriptor?0:size,22);lh.writeUInt16LE(name.length,26);
    const ch=Buffer.alloc(46);ch.writeUInt32LE(0x02014b50);ch.writeUInt16LE(20,4);ch.writeUInt16LE(20,6);ch.writeUInt16LE(flags,8);ch.writeUInt16LE(f.method||0,10);ch.writeUInt32LE(crc,16);ch.writeUInt32LE(raw.length,20);ch.writeUInt32LE(size,24);ch.writeUInt16LE(name.length,28);ch.writeUInt32LE(f.attrs||0,38);ch.writeUInt32LE(offset,42);
    const dd=f.descriptor?Buffer.alloc(16):Buffer.alloc(0);if(f.descriptor){dd.writeUInt32LE(0x08074b50);dd.writeUInt32LE(crc,4);dd.writeUInt32LE(raw.length,8);dd.writeUInt32LE(size,12);}
    const local=Buffer.concat([lh,name,raw,dd]);locals.push(local);central.push(Buffer.concat([ch,name]));offset+=local.length;
  }
  const cd=Buffer.concat(central),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(files.length,8);end.writeUInt16LE(files.length,10);end.writeUInt32LE(cd.length,12);end.writeUInt32LE(offset,16);
  return {buffer:Buffer.concat([...locals,cd,end]),cdOffset:offset,cdSize:cd.length,locals};
}
function reader(buffer,limits){let maxRead=0;const f={openSync:()=>1,closeSync:()=>{},fstatSync:()=>({size:buffer.length,mtimeMs:0,isFile:()=>true}),readSync:(_fd,out,off,len,pos)=>{maxRead=Math.max(maxRead,len);return buffer.copy(out,off,pos,pos+len);}};return {open:()=>zip.createReader(f,limits).open('fixture.zip'),maxRead:()=>maxRead};}
test('stored, deflated, UTF-8 and streaming-descriptor ZIP entries remain readable',()=>{
  const a=archive([{name:'Набор/пресет.milk',data:'[preset00]\nzoom=1;',method:8},{name:'textures/a.png',data:'texture',descriptor:true}]);
  const r=reader(a.buffer).open();assert.equal(r.read(r.entries[0],1024).toString(),'[preset00]\nzoom=1;');assert.equal(r.read(r.entries[1],1024).toString(),'texture');r.close();assert.throws(()=>r.read(r.entries[0]));assert.equal(zip.crc32(Buffer.from('123456789')),0xcbf43926);
});
test('ZIP rejects unsafe/duplicate names and Unix symlinks before extraction',()=>{
  for(const name of ['../escape.milk','a/../../x','C:/x','/root','a//x','x:stream','CON.png','a./x','a\\..\\x'])assert.throws(()=>reader(archive([{name,data:'x'}]).buffer).open(),/BAD_NAME/);
  assert.throws(()=>reader(archive([{name:'A.milk'},{name:'a.milk'}]).buffer).open(),/DUPLICATE_NAME/);
  assert.throws(()=>reader(archive([{name:'link.milk',attrs:(0xa1ff<<16)>>>0}]).buffer).open(),/UNSAFE_ENTRY/);
});
test('ZIP allocation budgets apply to central directory, entries, ratio and total expansion',()=>{
  const a=archive([{name:'a.milk',data:'x'}]);const b=Buffer.from(a.buffer);b.writeUInt32LE(64*1024**2+1,b.length-10);assert.throws(()=>reader(b).open(),/DIRECTORY_LIMIT/);
  assert.throws(()=>reader(a.buffer,{entries:0}).open(),/TOO_MANY_ENTRIES/);
  assert.throws(()=>reader(archive([{name:'a.milk',data:'xxxx'}]).buffer,{expanded:3}).open(),/EXPANDED_LIMIT/);
  assert.throws(()=>reader(archive([{name:'a.milk',data:'x'.repeat(2*1024**2),method:8}]).buffer).open(),/SUSPICIOUS_RATIO/);
  const r=reader(archive([{name:'a.milk',data:'xxxx'}]).buffer,{readTotal:5}).open();assert.equal(r.read(r.entries[0],4).length,4);assert.throws(()=>r.read(r.entries[0],4),/READ_TOTAL_LIMIT/);r.close();
});
test('ZIP lies, damaged CRC, forged entry objects and truncated bytes fail',()=>{
  let a=archive([{name:'a.milk',data:'x'.repeat(1000),method:8,size:1}]),r=reader(a.buffer).open();assert.throws(()=>r.read(r.entries[0],1),/INFLATE/);r.close();
  a=archive([{name:'a.milk',data:'abc'}]);a.buffer[30+Buffer.byteLength('a.milk')]=120;r=reader(a.buffer).open();assert.throws(()=>r.read(r.entries[0],10),/CRC/);assert.throws(()=>r.read({...r.entries[0]},10),/ENTRY_ID/);r.close();
  assert.throws(()=>reader(a.buffer.subarray(0,a.buffer.length-1)).open());
});
test('ZIP64 accepts bounded metadata and rejects values beyond safe integers',()=>{
  const a=archive([{name:'a.milk',data:'hello'}]),prefix=a.buffer.subarray(0,a.buffer.length-22),rec=Buffer.alloc(56),loc=Buffer.alloc(20),end=Buffer.from(a.buffer.subarray(-22));
  rec.writeUInt32LE(0x06064b50);rec.writeBigUInt64LE(44n,4);rec.writeBigUInt64LE(1n,24);rec.writeBigUInt64LE(1n,32);rec.writeBigUInt64LE(BigInt(a.cdSize),40);rec.writeBigUInt64LE(BigInt(a.cdOffset),48);
  loc.writeUInt32LE(0x07064b50);loc.writeBigUInt64LE(BigInt(prefix.length),8);loc.writeUInt32LE(1,16);end.writeUInt16LE(65535,8);end.writeUInt16LE(65535,10);end.writeUInt32LE(0xffffffff,12);end.writeUInt32LE(0xffffffff,16);
  let r=reader(Buffer.concat([prefix,rec,loc,end])).open();assert.equal(r.read(r.entries[0],5).toString(),'hello');r.close();
  rec.writeBigUInt64LE(9007199254740992n,48);assert.throws(()=>reader(Buffer.concat([prefix,rec,loc,end])).open(),/ZIP64_RANGE/);
});
function png(w,h){const b=Buffer.alloc(33);Buffer.from([137,80,78,71,13,10,26,10]).copy(b);b.writeUInt32BE(13,8);b.write('IHDR',12);b.writeUInt32BE(w,16);b.writeUInt32BE(h,20);b[24]=8;b[25]=6;return b;}
test('image metadata limits are checked without a native decoder',()=>{
  assert.deepEqual(policy.imageInfo(png(640,480)),{width:640,height:480,frames:1});
  for(const b of [png(100000,100000),png(0,1),Buffer.from('not an image'),png(64,64).subarray(0,20)])assert.throws(()=>policy.imageInfo(b));
  const gif=Buffer.concat([Buffer.from('474946383961010001000000002c00000000010001000002024401003b','hex')]);assert.deepEqual(policy.imageInfo(gif),{width:1,height:1,frames:1});
});
test('JSON/preset limits preserve MilkDrop, GLSL/HLSL and reject prototype/bomb structures',()=>{
  const p={id:'md_test',name:'Русский',source:'[preset00]\nper_frame_1=q1=sin(time);',glsl:'uniform sampler2D sampler_worms; void main(){}',hlsl:'float4 shader_body(float2 uv) { return float4(uv,0,1); }'};
  assert.deepEqual(policy.validatePreset(p),p);assert.deepEqual(policy.parseJSON(JSON.stringify(p)),p);assert.deepEqual(policy.parseJSON('\uFEFF'+JSON.stringify(p)),p);
  assert.throws(()=>policy.parseJSON('{"constructor":{}}'));assert.throws(()=>policy.validatePreset({...p,id:'../x'}));assert.throws(()=>policy.validatePreset({...p,source:'x'.repeat(policy.LIMITS.preset)}));
  const data='data:image/png;base64,'+png(100000,1).toString('base64');assert.throws(()=>policy.validateObject({layers:[{settings:{images:{src:data}}}]}));
});
function fixture(t,{maxBytes,failTo}={}) {
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'phase-txn-policy-'));t.after(()=>{assert.ok(path.resolve(base).startsWith(path.resolve(os.tmpdir())+path.sep));assert.match(path.basename(base),/^phase-txn-policy-/);fs.rmSync(base,{recursive:true,force:true});});
  const app=path.join(base,'app');fs.mkdirSync(app);const options={managedRoot:path.join(base,'profile'),appRoot:app,tempParent:base};let failures=0;
  if(failTo)options.fs=new Proxy(fs,{get:(target,key)=>key==='renameSync'?(a,b)=>{if(path.basename(b)===failTo&&failures++===0)throw Error('Injected disk failure');return target.renameSync(a,b);}:target[key]});
  const b=createFileBroker(options),tx=createTransactions(b,maxBytes?{maxBytes}:{});b.setInterceptor(tx.overlay,tx.defer);return {base,b,tx,options};
}
test('transaction stages preset and texture files and publishes only after full commit',async t=>{
  const {b,tx}=fixture(t),a=path.join(b.managedRoot,'preset.json'),c=path.join(b.managedRoot,'texture.png');b.fs.writeFileSync(a,'old');let published=false;
  const result=await tx.run(async()=>{b.fs.writeFileSync(a,'new');await b.fs.promises.writeFile(c,png(2,2));assert.equal(b.fs.readFileSync(a,'utf8'),'new');assert.equal(fs.readFileSync(a,'utf8'),'old');assert.equal(fs.existsSync(c),false);b.deferCommit(()=>published=true);assert.equal(published,false);return {ok:true};});
  assert.equal(result.ok,true);assert.equal(fs.readFileSync(a,'utf8'),'new');assert.ok(fs.existsSync(c));assert.ok(published);assert.deepEqual(fs.readdirSync(path.join(b.managedRoot,'.phase-transactions')),[]);
});
test('aborted and oversized imports leave existing files unchanged',async t=>{
  const {b,tx}=fixture(t,{maxBytes:8}),file=path.join(b.managedRoot,'preset.json');b.fs.writeFileSync(file,'old');
  await assert.rejects(tx.run(()=>{b.fs.writeFileSync(file,'new');throw Error('cancel');}),/cancel/);assert.equal(fs.readFileSync(file,'utf8'),'old');
  await assert.rejects(tx.run(()=>{try{b.fs.writeFileSync(file,'too much data');}catch{}return {ok:true};}),/LIMIT/);assert.equal(fs.readFileSync(file,'utf8'),'old');
});
test('failure during publication rolls back already replaced targets',async t=>{
  const {b,tx}=fixture(t,{failTo:'second.json'}),first=path.join(b.managedRoot,'first.json'),second=path.join(b.managedRoot,'second.json');
  // Seed through native tooling so fault injection applies only to transaction publication.
  fs.writeFileSync(first,'first-old');fs.writeFileSync(second,'second-old');
  await assert.rejects(tx.run(()=>{b.fs.writeFileSync(first,'first-new');b.fs.writeFileSync(second,'second-new');return {ok:true};}));
  assert.equal(fs.readFileSync(first,'utf8'),'first-old');assert.equal(fs.readFileSync(second,'utf8'),'second-old');
});
test('navigation cancellation during commit rolls back all targets',async t=>{
  const {b,tx}=fixture(t),a=path.join(b.managedRoot,'a.json'),c=path.join(b.managedRoot,'b.json');let checks=0;b.fs.writeFileSync(a,'old');
  await assert.rejects(tx.run(()=>{b.fs.writeFileSync(a,'new');b.fs.writeFileSync(c,'new');return {ok:true};},{isCurrent:()=>++checks<3}),/CANCELLED/);
  assert.equal(fs.readFileSync(a,'utf8'),'old');assert.equal(fs.existsSync(c),false);
});
test('transaction copy uses bounded asynchronous I/O and staged read view',async t=>{
  const {b,tx}=fixture(t),source=path.join(b.tempRoot,'source.bin'),dest=path.join(b.managedRoot,'media.bin');b.fs.writeFileSync(source,Buffer.alloc(2*1024**2,3));
  await tx.run(async()=>{await b.fs.promises.copyFile(source,dest);assert.equal((await b.fs.promises.readFile(dest)).length,2*1024**2);assert.equal(fs.existsSync(dest),false);return {ok:true};});
  assert.equal(fs.statSync(dest).size,2*1024**2);
});
test('crash journal recovery restores originals and refuses paths outside the profile',t=>{
  const {b,tx}=fixture(t),dir=path.join(b.managedRoot,'.phase-transactions','txn_'+ 'a'.repeat(32)),file=path.join(b.managedRoot,'preset.json');fs.mkdirSync(dir);
  const digest=x=>crypto.createHash('sha256').update(x).digest('hex');fs.writeFileSync(file,'new');fs.writeFileSync(path.join(dir,'old_0'),'old');fs.writeFileSync(path.join(dir,'stage_0'),'new');
  const journal={version:1,state:'prepared',entries:[{relative:'preset.json',backup:'old_0',stage:'stage_0',oldHash:digest('old'),newHash:digest('new')}]};
  fs.writeFileSync(path.join(dir,'journal.json'),JSON.stringify(journal));tx.recover();assert.equal(fs.readFileSync(file,'utf8'),'old');assert.equal(fs.existsSync(dir),false);
  fs.mkdirSync(dir);journal.entries[0].relative='../../outside.json';fs.writeFileSync(path.join(dir,'journal.json'),JSON.stringify(journal));assert.throws(()=>tx.recover());
});
test('all import entry points use transactions and original engines are never loaded by these tests',()=>{
  const main=fs.readFileSync(path.join(__dirname,'../../src/main/main.js'),'utf8');assert.ok(main.includes('imports.isTransactional(ctx.channel)'));assert.ok(main.includes('imports.recover()'));
  for(const name of ['presets:save-many','milkdrop:library-import','logo-lib:import','media-lib:import','lyrics-lib:import'])assert.ok(require('../../src/main/phase-transactions').COMMANDS.has(name));
  const store=fs.readFileSync(path.join(__dirname,'../../src/main/presets-store.js'),'utf8');assert.ok(store.includes('deferCommit(publish)'));assert.ok(store.includes('PHASE_PRESET_BATCH_INVALID'));
});
test('original built-in MilkDrop sources pass byte-preserving bounded import as data',()=>{
  const source=fs.readFileSync(path.join(__dirname,'../../src/shared/presets-milkdrop.js'),'utf8');
  const corpus=[...source.matchAll(/MD\('([^']+)'[\s\S]*?,\s*`([\s\S]*?)`\)/g)];assert.ok(corpus.length>=5);
  for(const [,id,text]of corpus){policy.validatePreset({id,kind:'milkdrop',source:text});const r=reader(archive([{name:id+'.milk',data:text,method:8}]).buffer).open();assert.deepEqual(r.read(r.entries[0],512*1024),Buffer.from(text));r.close();}
});
test('staged pixel bombs fail before any library file is published',async t=>{
  const {b,tx}=fixture(t),old=path.join(b.managedRoot,'preset.json'),image=path.join(b.managedRoot,'bad.png');b.fs.writeFileSync(old,'old');
  await assert.rejects(tx.run(()=>{b.fs.writeFileSync(old,'new');b.fs.writeFileSync(image,png(100000,1));return {ok:true};}),/IMAGE_LIMIT/);
  assert.equal(fs.readFileSync(old,'utf8'),'old');assert.equal(fs.existsSync(image),false);
});
test('concurrent import is denied and replaces no existing data',async t=>{
  const {tx}=fixture(t);let release;const pending=tx.run(()=>new Promise(r=>release=r));
  await assert.rejects(tx.run(()=>({ok:true})),/BUSY/);release({ok:true});assert.deepEqual(await pending,{ok:true});
});
