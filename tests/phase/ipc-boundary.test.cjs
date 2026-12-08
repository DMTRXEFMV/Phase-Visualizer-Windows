/* Phase Visualizer. Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {EventEmitter}=require('node:events'),path=require('node:path'),fs=require('node:fs');
const {pathToFileURL}=require('node:url');
const {createBoundary,rules,payloadSize}=require('../../src/main/phase-ipc');
test('actual MilkDrop live packets include a bounded bar counter',()=>{
  const live={id:null,name:null,base:'',cut:false,blend:null,seed:null,next:null,bars:null};
  for(const bars of [null,{bpm:120,count:2,of:8,noTempo:false},{bpm:0,count:0,of:0,noTempo:true}]) {
    const packet={...live,bars};assert.ok(rules['on:md-live'].validate([packet]));
    assert.ok(rules['on:audio-meter'].validate([{level:0.2,mdPreset:packet}]));
  }
  for(const bars of [{bpm:Infinity,count:0,of:0,noTempo:false},{bpm:120,count:-1,of:8,noTempo:false},{bpm:120,count:0,of:8,noTempo:false,extra:1}]) assert.equal(rules['on:md-live'].validate([{...live,bars}]),false);
  assert.equal(rules['on:md-live'].validate([{...live,unknown:true}]),false);
});
function fixture(role='admin') {
  const callbacks=new Map(),raw={on:(c,f)=>callbacks.set('on:'+c,f),handle:(c,f)=>callbacks.set('handle:'+c,f),removeListener:(c,f)=>{assert.equal(callbacks.get('on:'+c),f);callbacks.delete('on:'+c);}};
  let time=0;const boundary=createBoundary(raw,{now:()=>time});
  const wc=new EventEmitter(),file=path.resolve('test-page.html');
  wc.mainFrame={url:pathToFileURL(file).href};wc.getURL=()=>wc.mainFrame.url;wc.isDestroyed=()=>false;wc.setWindowOpenHandler=f=>{wc.open=f;};
  boundary.registerWindow({webContents:wc},role,file);
  const event={sender:wc,senderFrame:wc.mainFrame};
  return {callbacks,boundary,wc,event,tick:()=>time+=1000};
}

test('Windows page spelling is case insensitive without accepting another page or query',{skip:process.platform!=='win32'},()=>{
  const f=fixture();let calls=0;f.boundary.handle('open-visualizer',()=>++calls);
  f.wc.mainFrame.url=f.wc.mainFrame.url.toLowerCase();
  assert.equal(f.callbacks.get('handle:open-visualizer')(f.event,[123]),1);
  f.wc.mainFrame.url+='?different';assert.throws(()=>f.callbacks.get('handle:open-visualizer')(f.event,[123]),/DENIED/);
});
test('all retained main registrations and all preload calls have declared role policies',()=>{
  // Source is data. Do not import main/preloads or execute original code.
  const main=fs.readFileSync(path.join(__dirname,'../../src/main/main.js'),'utf8');
  for(const m of main.matchAll(/ipcMain\.(on|handle)\('([^']+)'\s*,/g))assert.ok(rules[m[1]+':'+m[2]],m[0]);
  for(const name of ['admin','visualizer','thumbs','exporter']) {
    const source=fs.readFileSync(path.join(__dirname,'../../src/main/preload-'+name+'.js'),'utf8');
    for(const m of source.matchAll(/ipcRenderer\.(invoke|send)\('([^']+)'/g)) {
      const kind=m[1]==='invoke'?'handle':'on',r=rules[kind+':'+m[2]];
      assert.ok(r,m[0]);assert.ok(r.roles.includes(name)||(name==='visualizer'&&r.roles.includes('floating')),m[0]);
    }
  }
  assert.equal((main.match(/ipcMain\.registerWindow\(/g)||[]).length,5);
  assert.equal((main.match(/sandbox: true/g)||[]).length,5);
  assert.ok(!main.includes("require('./nav-guard').install"));
});
test('role, exact page, main frame and sender identity are mandatory',()=>{
  const f=fixture();let calls=0;f.boundary.handle('get-settings',()=>++calls);const fn=f.callbacks.get('handle:get-settings');
  assert.equal(fn(f.event),1);
  for(const event of [{...f.event,sender:{}},{...f.event,senderFrame:{}},{}])assert.throws(()=>fn(event),/PHASE_IPC_DENIED/);
  f.wc.mainFrame.url+='?injected';assert.throws(()=>fn(f.event),/DENIED/);assert.equal(calls,1);
  const vis=fixture('visualizer');vis.boundary.handle('presets:delete',()=>{throw Error('must not run');});
  assert.throws(()=>vis.callbacks.get('handle:presets:delete')(vis.event,'preset1'),/DENIED/);
});
test('unknown commands fail registration; navigation and crashes revoke identity',()=>{
  const f=fixture();assert.throws(()=>f.boundary.on('arbitrary',()=>{}),/Unregistered/);
  const c=f.boundary.context(f.event);assert.ok(f.boundary.isCurrent(c));
  f.wc.emit('did-start-navigation',{},'https://evil.example',false,true);
  assert.equal(f.boundary.context(f.event),null);assert.equal(f.boundary.isCurrent(c),false);
  f.wc.emit('did-finish-load');assert.ok(f.boundary.context(f.event));
  f.wc.emit('render-process-gone');assert.equal(f.boundary.context(f.event),null);
  assert.deepEqual(f.wc.open({url:'https://example.com'}),{action:'deny'});
  let prevented=0;for(const n of ['will-navigate','will-frame-navigate','will-redirect','will-attach-webview'])f.wc.emit(n,{preventDefault:()=>prevented++});
  assert.equal(prevented,4);
});
test('schemas reject malformed arguments while shader source stays data',()=>{
  const f=fixture();f.boundary.handle('presets:save',(_e,x)=>x);
  const fn=f.callbacks.get('handle:presets:save');
  assert.throws(()=>fn(f.event,[]),/DENIED/);assert.throws(()=>fn(f.event,{id:'../../x'}),/DENIED/);
  const shader={id:'usr_fixture',name:'Русский пресет',glsl:'void main(){gl_FragColor=vec4(1.);}',hlsl:'float4 shader_body() : SV_Target {return 1;}',milk:'per_frame_1=q1=sin(time);'};
  assert.deepEqual(fn(f.event,shader),shader);
  f.boundary.on('preview:subscribe',()=>{throw Error('must not run');});
  assert.doesNotThrow(()=>f.callbacks.get('on:preview:subscribe')(f.event,'yes'));
});
test('payload traversal rejects dangerous keys, accessors, cycles, nesting and size',()=>{
  const x={};x.self=x;assert.throws(()=>payloadSize(x,1024));
  assert.throws(()=>payloadSize(JSON.parse('{"__proto__":{}}'),1024));
  const getter={};Object.defineProperty(getter,'x',{enumerable:true,get(){throw Error('getter executed');}});
  assert.throws(()=>payloadSize(getter,1024),/ACCESSOR/);
  assert.throws(()=>payloadSize(new Uint8Array(1025),1024),/LIMIT/);
  let deep={};for(let i=0;i<50;i++)deep={deep};assert.throws(()=>payloadSize(deep,10000),/LIMIT/);
  assert.throws(()=>payloadSize({x:Infinity},1024));
});
test('global interaction lock and concurrency release even on failure',async()=>{
  const a=fixture();let finish;a.boundary.handle('presets:import-milk',()=>new Promise(r=>finish=r));
  const fn=a.callbacks.get('handle:presets:import-milk'),pending=fn(a.event);
  assert.throws(()=>fn(a.event),/DENIED/);finish('done');assert.equal(await pending,'done');
  const again=fn(a.event);finish('again');assert.equal(await again,'again');
});
test('rate limits apply per window and command and refill',()=>{
  const f=fixture();let count=0;f.boundary.on('md-live',()=>count++);const fn=f.callbacks.get('on:md-live');
  for(let i=0;i<241;i++)fn(f.event,{});assert.equal(count,240);f.tick();fn(f.event,{});assert.equal(count,241);
});
test('only registered output roles may send audio and only audio permission is granted',()=>{
  const f=fixture('visualizer');f.boundary.on('audio-meter',(_e,x)=>x);
  assert.deepEqual(f.callbacks.get('on:audio-meter')(f.event,{level:0.4,mdPreset:null}),{level:0.4,mdPreset:null});
  for(const p of ['midi','midiSysex','camera','notifications','clipboard-read'])assert.equal(f.boundary.permission(f.wc,p),false);
  assert.equal(f.boundary.permission(f.wc,'media',{mediaTypes:['video']}),false);
  assert.equal(f.boundary.permission(f.wc,'media',{mediaTypes:['audio','video']}),false);
  assert.equal(f.boundary.permission(f.wc,'media',{mediaTypes:['audio']}),true);
  assert.equal(f.boundary.permission(f.wc,'media',{mediaType:'audio',isMainFrame:false}),false);
  const hidden=fixture('thumbs');assert.equal(hidden.boundary.permission(hidden.wc,'media',{mediaTypes:['audio']}),false);
});
test('bounded exporter frames and separate graphics roles are retained',()=>{
  const f=fixture('exporter');f.boundary.handle('export:frame',(_e,b,i)=>[b.byteLength,i]);
  assert.deepEqual(f.callbacks.get('handle:export:frame')(f.event,new Uint8Array(3840*2160*4),1),[33177600,1]);
  for(const r of ['admin','visualizer','floating','thumbs','exporter'])assert.ok(rules['handle:milkdrop:texture'].roles.includes(r));
  assert.ok(rules['handle:export:start'].validate([{audioPath:'res_a',outputPath:'res_b',resolution:'2160p',fps:60,quality:'high',encoder:'gpu',speed:'quality'}]));
});
test('known navigation commit permits early preload IPC before finish-load',()=>{
  const f=fixture('thumbs');let ready=false;f.boundary.on('thumbs:ready',()=>ready=true);
  const old=f.boundary.context(f.event);f.wc.emit('did-start-navigation',{},f.wc.getURL(),false,true);assert.equal(f.boundary.isCurrent(old),false);
  f.wc.emit('did-navigate');f.callbacks.get('on:thumbs:ready')(f.event);assert.equal(ready,true);
});
