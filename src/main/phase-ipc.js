/* Phase Visualizer. Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
// Pure boundary: no Electron import, no loading application modules in policy tests.
const { pathToFileURL } = require('node:url');
const ADMIN = ['admin'], OUTPUT = ['visualizer', 'floating'];
const READERS = [...ADMIN, ...OUTPUT], TEXTURES = [...READERS, 'thumbs', 'exporter'];
const MiB = 1024 * 1024;
const isRecord = x => x !== null && typeof x === 'object' && !Array.isArray(x) &&
  (Object.getPrototypeOf(x) === Object.prototype || Object.getPrototypeOf(x) === null);
const str = (x, n = 256) => typeof x === 'string' && x.length <= n;
const id = x => str(x, 160) && /^[A-Za-z0-9_-]+$/.test(x);
const opt = test => x => x === undefined || test(x);
const num = x => typeof x === 'number' && Number.isFinite(x);
const integer = x => Number.isSafeInteger(x) && x >= 0;
const bool = x => typeof x === 'boolean';
const oneOf = values => x => values.includes(x);
const arrayOf = (test, n) => x => Array.isArray(x) && x.length <= n && x.every(test);
const object = (required, optional = {}) => x => isRecord(x) &&
  Object.entries(required).every(([k, v]) => Object.hasOwn(x, k) && v(x[k])) &&
  Object.entries(x).every(([k, v]) => Object.hasOwn(required, k) ||
    (Object.hasOwn(optional, k) && (v===undefined||optional[k](v))));
const tuple = (...tests) => args => args.length <= tests.length && tests.every((t, i) => t(args[i]));
const noArgs = tuple();
const bytes = x => x instanceof ArrayBuffer || ArrayBuffer.isView(x);
const nullable = test => x => x === null || test(x);
const preset = x => isRecord(x) && opt(id)(x.id) && opt(v => str(v, 1024))(x.name);
const anchor = nullable(object({ playing: bool, time: num, epoch: num, rate: num }, { loop: nullable(object({enabled: bool, start: num, end: num})) }));
const mdBars = nullable(object({ bpm: x=>num(x)&&x>=0&&x<=1000, count: x=>num(x)&&x>=0&&x<=1e9, of: x=>num(x)&&x>=0&&x<=1e9, noTempo: bool }));
const md = x => isRecord(x) && Object.keys(x).every(k => ['id','name','base','cut','blend','seed','next','bars'].includes(k)) &&
  ['id','name','base','next'].every(k => opt(nullable(v => str(v, 2048)))(x[k])) &&
  opt(bool)(x.cut) && opt(nullable(num))(x.blend) && opt(nullable(Number.isSafeInteger))(x.seed) && opt(mdBars)(x.bars);
const rules = Object.create(null);
function add(kind, names, roles, validate = noArgs, options = {}) {
  for (const channel of names.split(' ')) {
    const key = kind + ':' + channel;
    if (rules[key]) throw new Error('Duplicate IPC policy ' + key);
    rules[key] = Object.freeze({ kind, channel, roles, validate, maxBytes: 64 * 1024,
      perSecond: 120, burst: 240, inFlight: 8, ...options });
  }
}
add('on', 'ui-language', ADMIN, tuple(oneOf(['tr','en','ru','ru-RU'])));
add('on', 'confirm-close-approved', ADMIN);
add('handle', 'updates:state updates:check updates:skip updates:download updates:install', ADMIN);
add('handle', 'updates:open', ADMIN, tuple(oneOf(['asset','release'])));
add('handle', 'get-displays get-output-devices app-audio:list app-audio:status diagnose-audio repair-audio get-settings instances:status floating:toggle floating:is-open', ADMIN);
add('handle', 'app:information', ADMIN);
add('handle', 'app:open-information', ADMIN, tuple(oneOf(['data','project'])), {perSecond:1,burst:2});
for (const kind of ['on','handle']) {
  add(kind, 'floating:snap', ['admin','floating'], tuple(oneOf(['tl','tr','bl','br'])));
  add(kind, 'floating:size', ['admin','floating'], tuple(oneOf(['s','m','l'])));
}
add('on', 'floating:close', ['floating']);
add('on', 'visualizer:geometry-lock', READERS, tuple(bool));
add('handle', 'visualizer:geometry-lock-get', READERS);
add('handle', 'open-visualizer', ADMIN, tuple(opt(x => Number.isSafeInteger(x) || arrayOf(Number.isSafeInteger, 32)(x))));
add('handle', 'close-visualizer', ADMIN, tuple(opt(Number.isSafeInteger)));
add('on', 'show-clock', ADMIN, tuple(anchor));
add('handle', 'visualizer-open-displays visualizer-is-open get-visualizer-status', ADMIN);
add('on', 'update-config patch-config', ADMIN, tuple(isRecord), { maxBytes: 16 * MiB, perSecond: 60, burst: 120 });
add('on', 'lyrics-clock', ADMIN, tuple(object({run:oneOf(['play','pause','stop']), time:num, epoch:num})));
add('handle', 'settings-conflict:resolve', ADMIN, tuple(oneOf(['keep','load'])));
add('on', 'preview:subscribe nowplaying:subscribe', ADMIN, tuple(bool));
add('on', 'nowplaying:preview', ADMIN, tuple(nullable(id)), {perSecond:2,burst:4});
add('handle', 'request-config', OUTPUT);
add('handle', 'file:export-json', ADMIN, tuple(opt(x=>str(x,256)), x=>x!==undefined), {maxBytes:16*MiB, group:'interaction', inFlight:1});
add('handle', 'file:import-json', ADMIN, tuple(opt(x=>str(x,256))), {group:'interaction',inFlight:1});
add('on', 'md-live', ADMIN, tuple(md));
add('on', 'audio-meter', OUTPUT, tuple(x=>isRecord(x) && opt(nullable(md))(x.mdPreset)), {maxBytes:64*1024,perSecond:120,burst:240});
add('on', 'visualizer-message', OUTPUT, tuple(x=>isRecord(x)||str(x,4096)));
add('on', 'report-audio-devices report-video-devices', READERS, tuple(arrayOf(isRecord,256)));
add('handle', 'presets:list presets:head', READERS);
add('handle', 'presets:since', READERS, tuple(integer));
add('handle', 'presets:save', ADMIN, tuple(preset), {maxBytes:512*1024});
add('handle', 'presets:delete', ADMIN, tuple(id));
add('handle', 'presets:save-many', ADMIN, tuple(arrayOf(preset,20000)), {maxBytes:64*MiB,group:'interaction',inFlight:1});
add('handle', 'presets:import-milk presets:import-text milkdrop:pick-textures milkdrop:pick-sprites milkdrop:library-discover logo-lib:import media-lib:import lyrics-lib:import media:pick-video export:pick-audio', ADMIN, noArgs, {group:'interaction',inFlight:1});
add('handle', 'presets:open-folder', ADMIN);
const recordOpts=object({}, {format:oneOf(['mp4','gif','webm']),gifFps:num,gifWidth:num});
add('handle', 'record:save', ADMIN, tuple(x=>bytes(x)||object({data:bytes},{opts:recordOpts})(x),opt(recordOpts)), {maxBytes:256*MiB,group:'interaction',inFlight:1,perSecond:2,burst:2});
add('handle', 'record:snapshot snapshot:save', ADMIN, tuple(x=>str(x,32*MiB)||object({dataUrl:x=>str(x,32*MiB)})(x)), {maxBytes:64*MiB,group:'interaction',inFlight:1});
add('handle', 'milkdrop:textures', TEXTURES);
add('handle', 'milkdrop:texture', TEXTURES, tuple(x=>str(x,256)&&x.length>0&&!/[\\/:\x00-\x1f]/.test(x)&&x!=='.'&&x!=='..'), {perSecond:256,burst:512,inFlight:32});
add('handle', 'milkdrop:library-pick', ADMIN, tuple(oneOf(['zip','folder'])), {group:'interaction',inFlight:1});
add('handle', 'milkdrop:library-rescan milkdrop:library-import', ADMIN, tuple(id), {group:'interaction',inFlight:1});
add('on', 'thumbs:ready', ['thumbs']);
add('on', 'thumbs:done', ['thumbs'], tuple(id,isRecord), {maxBytes:4*MiB});
add('handle', 'milkdrop:thumbs', ADMIN, tuple(arrayOf(id,512)));
add('handle', 'milkdrop:sprites', ADMIN);
add('handle', 'milkdrop:sprite', READERS, tuple(object({op:oneOf(['launch','kill','newest','oldest','all'])},{num:x=>str(x,2)&&/^\d{1,2}$/.test(x)})));
add('handle', 'milkdrop:sprite-image', READERS, tuple(id));
add('handle', 'logo-lib:list media-lib:list lyrics-lib:list nowplaying:status', ADMIN);
add('handle', 'lyrics-lib:snapshot nowplaying:current', READERS);
add('handle', 'logo-lib:read lyrics-lib:read', READERS, tuple(id));
add('handle', 'logo-lib:remove media-lib:remove lyrics-lib:remove', ADMIN, tuple(id));
add('handle', 'lyrics-lib:update', ADMIN, tuple(id,object({}, {title:x=>str(x,1024),artist:x=>str(x,1024),album:x=>str(x,1024),text:x=>str(x,2*MiB),source:x=>str(x,2*MiB),offset:num})), {maxBytes:4*MiB});
add('handle', 'export:gpu-available export:cancel', ADMIN);
add('handle', 'export:pick-output', ADMIN, tuple(opt(x=>str(x,256))), {group:'interaction',inFlight:1});
add('handle', 'export:start', ADMIN, tuple(object({audioPath:x=>str(x,160),outputPath:x=>str(x,160)},{resolution:oneOf(['720p','1080p','1440p','2160p']),fps:oneOf([30,60]),encoder:oneOf(['gpu','cpu']),speed:oneOf(['fast','balanced','quality']),quality:x=>str(x,32)})), {inFlight:1});
add('handle', 'export:frame', ['exporter'], tuple(bytes,opt(integer)), {maxBytes:128*MiB,inFlight:1,perSecond:240,burst:240});
add('on', 'export:ready', ['exporter'], tuple(integer));
add('on', 'export:progress', ['exporter'], tuple(object({done:integer,total:integer})));
add('on', 'export:finish export:cancelled', ['exporter']);
add('on', 'export:error', ['exporter'], tuple(x=>str(x,4096)));
Object.freeze(rules);

function payloadSize(value, maxBytes) {
  let size=0,nodes=0;
  const seen=new Set();
  function visit(x, depth) {
    if (++nodes>1500000||depth>48) throw new Error('PHASE_IPC_LIMIT');
    if (x===null||x===undefined) size+=4;
    else if (typeof x==='boolean'||typeof x==='number') { if(typeof x==='number'&&!Number.isFinite(x)) throw new Error('PHASE_IPC_VALUE'); size+=8; }
    else if (typeof x==='string') size+=Buffer.byteLength(x,'utf8');
    else if (bytes(x)) size+=x.byteLength;
    else if (Array.isArray(x)||isRecord(x)) {
      if(seen.has(x)) throw new Error('PHASE_IPC_CYCLE');
      seen.add(x);
      for(const k of Object.keys(x)) {
        if(['__proto__','prototype','constructor'].includes(k)) throw new Error('PHASE_IPC_KEY');
        size+=Buffer.byteLength(k,'utf8');
        const desc=Object.getOwnPropertyDescriptor(x,k);
        if(!desc||!Object.hasOwn(desc,'value')) throw new Error('PHASE_IPC_ACCESSOR');
        visit(desc.value,depth+1);
        if(size>maxBytes) throw new Error('PHASE_IPC_LIMIT');
      }
      seen.delete(x);
    } else throw new Error('PHASE_IPC_VALUE');
    if(size>maxBytes) throw new Error('PHASE_IPC_LIMIT');
  }
  visit(value,0); return size;
}
function canonicalPage(target) {
  try { const u=new URL(target); if(u.protocol!=='file:'||u.host||u.username||u.password||u.search) return null; u.hash=''; if(process.platform==='win32')u.pathname=u.pathname.toLowerCase(); return u.href; } catch { return null; }
}
function createBoundary(raw, {now=()=>Date.now(), run=(_context, fn)=>fn(), onRevoke=()=>{},onReject=()=>{}}={}) {
  const windows=new Map(), registrations=new Map(), groups=new Set();
  let epoch=0;
  function context(event) {
    const wc=event&&event.sender, entry=windows.get(wc);
    if(!entry||!entry.active||wc.isDestroyed()||!event.senderFrame||event.senderFrame!==wc.mainFrame) return null;
    if(canonicalPage(event.senderFrame.url)!==entry.page||canonicalPage(wc.getURL())!==entry.page) return null;
    return {role:entry.role,webContents:wc,epoch:entry.epoch};
  }
  function revoke(wc) { const entry=windows.get(wc);if(entry){entry.active=false;entry.epoch=++epoch;entry.buckets.clear();onRevoke(wc);} }
  function registerWindow(win,role,file) {
    if(!TEXTURES.includes(role)) throw new Error('PHASE_WINDOW_ROLE');
    const wc=win.webContents, page=canonicalPage(pathToFileURL(file).href);
    const entry={role,page,active:true,epoch:++epoch,buckets:new Map()};
    windows.set(wc,entry);
    wc.setWindowOpenHandler(()=>({action:'deny'}));
    for(const name of ['will-navigate','will-frame-navigate','will-redirect','will-attach-webview']) wc.on(name,(event)=>{event.preventDefault();});
    wc.on('did-start-navigation',(_e,_url,inPlace,main)=>{if(main&&!inPlace) revoke(wc);});
    // Navigation commits before page scripts request settings / thumbs:ready.
    // Do not wait for did-finish-load, which can occur after these messages.
    const committed=()=>{if(canonicalPage(wc.getURL())===page&&!entry.active){entry.active=true;entry.epoch=++epoch;}};
    wc.on('did-navigate',committed);
    wc.on('did-finish-load',committed);
    wc.on('render-process-gone',()=>revoke(wc));
    wc.on('destroyed',()=>{revoke(wc);windows.delete(wc);});
    return entry;
  }
  function register(kind,channel,callback) {
    const rule=rules[kind+':'+channel];
    if(!rule) throw new Error('Unregistered Phase IPC: '+kind+':'+channel);
    const wrapped=(event,...args)=>{
      let acquired=false, bucket, ctx;
      const report=()=>{const entry=ctx&&windows.get(ctx.webContents);if(entry&&(entry.lastRejected===undefined||now()-entry.lastRejected>=1000)){entry.lastRejected=now();onReject({role:ctx.role,channel,code:'PHASE_IPC_DENIED'});}};
      const fail=()=>{report();if(kind==='handle') throw new Error('PHASE_IPC_DENIED');};
      try {
        ctx=context(event);
        if(!ctx||!rule.roles.includes(ctx.role)) return fail();
        payloadSize(args,rule.maxBytes);
        if(!rule.validate(args)) return fail();
        const entry=windows.get(event.sender),key=kind+':'+channel,t=now();
        bucket=entry.buckets.get(key)||{tokens:rule.burst,at:t,active:0};
        bucket.tokens=Math.min(rule.burst,bucket.tokens+Math.max(0,t-bucket.at)*rule.perSecond/1000);bucket.at=t;
        entry.buckets.set(key,bucket);
        if(bucket.tokens<1||bucket.active>=rule.inFlight||(rule.group&&groups.has(rule.group))) return fail();
        bucket.tokens--;bucket.active++;if(rule.group)groups.add(rule.group);acquired=true;
      } catch { return fail(); }
      const release=()=>{if(acquired){acquired=false;bucket.active--;if(rule.group)groups.delete(rule.group);}};
      try {
        const result=run({...ctx,channel,kind},()=>callback(event,...args));
        if(result&&typeof result.then==='function') return result.finally(release).catch(err=>{report();if(kind==='handle')throw err;});
        release();return result;
      } catch(err) {release();report();if(kind==='handle')throw err;}
    };
    registrations.set(callback,{kind,channel,wrapped});
    raw[kind](channel,wrapped);
  }
  function permission(wc,permission,details={}) {
    const frame=wc&&wc.mainFrame,ctx=context({sender:wc,senderFrame:frame});
    if(!ctx||!READERS.includes(ctx.role)) return false;
    if(permission==='fullscreen')return true;
    if(permission!=='media'||details.isMainFrame===false)return false;
    if(details.requestingUrl&&canonicalPage(details.requestingUrl)!==canonicalPage(frame.url))return false;
    return details.mediaType==='audio'||(Array.isArray(details.mediaTypes)&&details.mediaTypes.length>0&&details.mediaTypes.every(t=>t==='audio'));
  }
  function installSession(sess) {
    sess.setPermissionRequestHandler((wc,p,cb,d)=>cb(permission(wc,p,d)));
    sess.setPermissionCheckHandler((wc,p,_origin,d)=>permission(wc,p,d));
    sess.setDevicePermissionHandler(()=>false);
    if(sess.setDisplayMediaRequestHandler)sess.setDisplayMediaRequestHandler((_r,cb)=>cb({}));
  }
  return {on:(c,fn)=>register('on',c,fn),handle:(c,fn)=>register('handle',c,fn),
    removeListener:(c,fn)=>{const r=registrations.get(fn);if(r&&r.channel===c){raw.removeListener(c,r.wrapped);registrations.delete(fn);}},
    registerWindow,context,revoke,permission,installSession,
    isCurrent:ctx=>{const e=ctx&&windows.get(ctx.webContents);return !!(e&&e.active&&e.epoch===ctx.epoch);}};
}
module.exports={rules,createBoundary,payloadSize,canonicalPage,isRecord};
