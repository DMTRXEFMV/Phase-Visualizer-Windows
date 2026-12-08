/* Phase Visualizer. Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
const nativeFs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {AsyncLocalStorage}=require('node:async_hooks');
const {fileURLToPath}=require('node:url');
const scope=new AsyncLocalStorage();
const MAX_READ=64*1024*1024,MAX_GRANTS=4096;
function localPath(value,platform=process.platform) {
  if(typeof value!=='string'||!value||/[\x00-\x1f]/.test(value))throw Error('PHASE_PATH');
  if(platform==='win32') {
    if(!/^[A-Za-z]:[\\/]/.test(value)||/^[\\/]{2}/.test(value)||value.slice(2).includes(':'))throw Error('PHASE_PATH');
    for(const part of value.slice(3).split(/[\\/]/).filter((p,_i,a)=>p||a.length!==1)) {
      if(!part||part==='.'||part==='..'||/[. ]$/.test(part)||/[<>"|?*]/.test(part)||/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part))throw Error('PHASE_PATH');
    }
    return path.win32.normalize(value);
  }
  if(!path.isAbsolute(value)||value.split(path.sep).includes('..'))throw Error('PHASE_PATH');
  return path.normalize(value);
}
const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
function within(root,file) {const r=path.relative(root,file);return r===''||(!r.startsWith('..'+path.sep)&&r!=='..'&&!path.isAbsolute(r));}
function identity(a,b){return a.dev===b.dev&&a.ino===b.ino;}
function createFileBroker({fs=nativeFs,managedRoot,appRoot,tempParent}) {
  managedRoot=localPath(managedRoot);appRoot=localPath(appRoot);tempParent=localPath(tempParent);
  // No recursive deletion outside this dedicated directory.
  const tempRoot=path.join(tempParent,'Phase-Visualizer');
  const grants=new Map(),fds=new Set(),transient=new Set();
  function chain(file,missing=false) {
    file=localPath(file);const root=path.parse(file).root;
    let cur=root,st=fs.lstatSync(root);
    if(st.isSymbolicLink())throw Error('PHASE_REPARSE');
    const parts=file.slice(root.length).split(path.sep).filter(Boolean);
    for(let i=0;i<parts.length;i++) {
      cur=path.join(cur,parts[i]);
      try {st=fs.lstatSync(cur);}catch(e){if(missing&&e.code==='ENOENT')return {file,exists:false,parent:cur};throw e;}
      if(st.isSymbolicLink())throw Error('PHASE_REPARSE');
      if(i<parts.length-1&&!st.isDirectory()&&!(st.isFile()&&/\.asar$/i.test(cur)&&within(cur,appRoot)))throw Error('PHASE_NOT_DIRECTORY');
    }
    return {file,exists:true,stat:st};
  }
  function permitted(file,write=false) {
    if(transient.has(file))return true;
    if(within(managedRoot,file)||within(tempRoot,file))return true;
    if(!write&&(within(appRoot,file)||(/\.asar$/i.test(appRoot)&&within(appRoot+'.unpacked',file))))return true;
    for(const g of grants.values())if((!write||g.write)&&(g.directory?within(g.file,file):same(g.file,file)))return true;
    return false;
  }
  function check(file,write=false,{missing=false}={}) {
    file=localPath(file);if(!permitted(file,write))throw Error('PHASE_FILE_DENIED');
    return chain(file,missing);
  }
  function mkdir(file,options) {check(file,true,{missing:true});fs.mkdirSync(file,options);check(file,true);}
  // The profile must exist before grants can be persisted. Ancestors are checked first.
  chain(managedRoot,true);fs.mkdirSync(managedRoot,{recursive:true});chain(managedRoot);
  chain(tempRoot,true);fs.mkdirSync(tempRoot,{recursive:true});chain(tempRoot);
  const grantFile=path.join(managedRoot,'phase-file-grants.json');
  function openRead(file) {
    const before=check(file);
    if(!before.stat.isFile())throw Error('PHASE_NOT_FILE');
    const fd=fs.openSync(before.file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
    try {
      const actual=fs.fstatSync(fd),after=check(file);
      if(!actual.isFile()||!identity(before.stat,actual)||!identity(actual,after.stat))throw Error('PHASE_FILE_CHANGED');
      fds.add(fd);return {fd,stat:actual};
    }catch(e){fs.closeSync(fd);throw e;}
  }
  function close(fd){if(!fds.delete(fd))throw Error('PHASE_FD');fs.closeSync(fd);}
  function read(file,options,maxBytes=MAX_READ) {
    const {fd,stat}=openRead(file);
    try {
      if(!Number.isSafeInteger(stat.size)||stat.size>maxBytes)throw Error('PHASE_READ_LIMIT');
      // Read a bounded snapshot; readFile(fd) can grow without a limit if a writer races it.
      const out=Buffer.alloc(stat.size);let offset=0;
      while(offset<out.length){const n=fs.readSync(fd,out,offset,out.length-offset,offset);if(!n)throw Error('PHASE_FILE_CHANGED');offset+=n;}
      const after=fs.fstatSync(fd);if(after.size!==stat.size||after.mtimeMs!==stat.mtimeMs)throw Error('PHASE_FILE_CHANGED');
      const encoding=typeof options==='string'?options:options&&options.encoding;
      return encoding?out.toString(encoding):out;
    }finally{close(fd);}
  }
  function atomicWrite(file,data,options) {
    const target=check(file,true,{missing:true}).file,parent=path.dirname(target);
    const parentBefore=chain(parent).stat;
    if(!parentBefore.isDirectory())throw Error('PHASE_NOT_DIRECTORY');
    const old=fs.existsSync(target)?check(target,true).stat:null;
    if(old&&(!old.isFile()||old.nlink>1))throw Error('PHASE_LINK');
    if(old&&path.extname(target)==='.json'&&old.size>MAX_READ)throw Error('PHASE_BACKUP_LIMIT');
    const temp=path.join(parent,'.phase-'+crypto.randomBytes(16).toString('hex')+'.tmp');
    const backup=target+'.phase-backup';
    for(const f of [temp,temp+'.bak',backup])transient.add(f);
    let fd;
    try {
      fd=fs.openSync(temp,'wx',0o600);
      if(!identity(parentBefore,chain(parent).stat))throw Error('PHASE_PARENT_CHANGED');
      fs.writeFileSync(fd,data,typeof options==='string'?options:{encoding:options&&options.encoding});fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;
      const current=check(target,true,{missing:true});
      if(!identity(parentBefore,chain(parent).stat)||(old?!current.exists||!identity(old,current.stat):current.exists))throw Error('PHASE_FILE_CHANGED');
      // Back up settings/profile JSON before replacing it. Never follow a backup link.
      if(old&&path.extname(target)==='.json'&&!target.endsWith('.phase-backup.json')&&old.size<=MAX_READ) {
        check(backup,true,{missing:true});
        if(fs.existsSync(backup)&&!fs.lstatSync(backup).isFile())throw Error('PHASE_BACKUP');
        fs.copyFileSync(target,temp+'.bak',fs.constants.COPYFILE_EXCL);
        check(backup,true,{missing:true});fs.renameSync(temp+'.bak',backup);
      }
      check(temp,true);fs.renameSync(temp,target);
      if(!identity(parentBefore,chain(parent).stat))throw Error('PHASE_PARENT_CHANGED');
      return undefined;
    }finally {
      if(fd!==undefined)fs.closeSync(fd);
      for(const f of [temp,temp+'.bak'])try{check(f,true);fs.unlinkSync(f);}catch{/* already committed/absent or unsafe to clean */}
      for(const f of [temp,temp+'.bak',backup])transient.delete(f);
    }
  }
  function saveGrants(){atomicWrite(grantFile,JSON.stringify({version:1,grants:[...grants].filter(([,g])=>g.persist).map(([id,g])=>({id,file:g.file,directory:g.directory}))}));}
  function grant(file,{directory=false,write=false,persist=false}={}) {
    file=localPath(file);const actual=chain(file,write);
    if(!write&&(!actual.exists||(directory?!actual.stat.isDirectory():!actual.stat.isFile())))throw Error('PHASE_SELECTION');
    if(write)chain(path.dirname(file));
    if(grants.size>=MAX_GRANTS)throw Error('PHASE_GRANT_LIMIT');
    const id='res_'+crypto.randomBytes(24).toString('hex');
    grants.set(id,{file,directory,write,persist,context:scope.getStore()||null});
    if(persist)saveGrants();return id;
  }
  function resolve(id,write=false) {
    const g=typeof id==='string'&&grants.get(id);
    if(!g||write&&!g.write)throw Error('PHASE_RESOURCE_DENIED');
    check(g.file,write,{missing:write});return g.file;
  }
  function revoke(wc) {for(const [id,g]of grants)if(g.context&&g.context.webContents===wc&&!g.persist)grants.delete(id);}
  function expose(file,{persist=true,directory=false}={}) {
    file=check(file).file;
    for(const [id,g]of grants)if(g.persist===persist&&g.directory===directory&&same(g.file,file)&&!g.write)return id;
    return grant(file,{persist,directory});
  }
  try {
    if(fs.existsSync(grantFile)) {
      const data=JSON.parse(read(grantFile,'utf8',2*1024*1024));
      if(data.version===1&&Array.isArray(data.grants)&&data.grants.length<=MAX_GRANTS)for(const g of data.grants) {
        if(!g||!/^res_[a-f0-9]{48}$/.test(g.id)||typeof g.directory!=='boolean')continue;
        try {const f=localPath(g.file);const st=chain(f).stat;if(g.directory?!st.isDirectory():!st.isFile())continue;grants.set(g.id,{file:f,directory:g.directory,write:false,persist:true,context:null});}catch{/* missing/moved selection needs re-selection */}
      }
    }
  }catch{/* corrupt grants fail closed; original file is retained */}
  function approvedFileURL(value) {
    try{const file=fileURLToPath(value);return within(path.join(appRoot,'src'),file)||within(path.join(appRoot,'assets'),file)||within(path.join(appRoot,'build'),file);}catch{return false;}
  }
  function stream(file,options={},opened) {
    const {fd}=opened||openRead(file);
    // createReadStream owns the already verified handle; no second pathname open.
    fds.delete(fd);return fs.createReadStream(null,{...options,fd,autoClose:true});
  }
  function copy(from,to,flags) {
    const target=check(to,true,{missing:true}).file,parent=path.dirname(target),parentStat=chain(parent).stat;
    const {fd,stat}=openRead(from);let out;
    const temp=path.join(parent,'.phase-copy-'+crypto.randomBytes(16).toString('hex'));
    transient.add(temp);
    try {
      if(flags===fs.constants.COPYFILE_EXCL&&fs.existsSync(target))throw Object.assign(Error('EEXIST'),{code:'EEXIST'});
      out=fs.openSync(temp,'wx',0o600);const chunk=Buffer.alloc(Math.min(1024*1024,Math.max(1,stat.size)));
      let pos=0;while(pos<stat.size){const n=fs.readSync(fd,chunk,0,Math.min(chunk.length,stat.size-pos),pos);if(!n)throw Error('PHASE_FILE_CHANGED');let written=0;while(written<n)written+=fs.writeSync(out,chunk,written,n-written);pos+=n;}
      const after=fs.fstatSync(fd);if(after.size!==stat.size||after.mtimeMs!==stat.mtimeMs)throw Error('PHASE_FILE_CHANGED');
      fs.fsyncSync(out);fs.closeSync(out);out=undefined;check(temp,true);check(target,true,{missing:true});
      if(flags===fs.constants.COPYFILE_EXCL&&fs.existsSync(target))throw Object.assign(Error('EEXIST'),{code:'EEXIST'});
      if(!identity(parentStat,chain(parent).stat))throw Error('PHASE_PARENT_CHANGED');
      fs.renameSync(temp,target);
    }finally {if(out!==undefined)fs.closeSync(out);close(fd);try{check(temp,true);fs.unlinkSync(temp);}catch{}transient.delete(temp);}
  }
  async function copyAsync(from,to,flags) {
    const target=check(to,true,{missing:true}).file,parent=path.dirname(target),parentStat=chain(parent).stat;
    const {fd,stat}=openRead(from);let out;
    const temp=path.join(parent,'.phase-copy-'+crypto.randomBytes(16).toString('hex'));transient.add(temp);
    try {
      if(flags===fs.constants.COPYFILE_EXCL&&fs.existsSync(target))throw Object.assign(Error('EEXIST'),{code:'EEXIST'});
      out=fs.openSync(temp,'wx',0o600);const chunk=Buffer.alloc(Math.min(1024*1024,Math.max(1,stat.size)));
      let pos=0;while(pos<stat.size){const n=await new Promise((r,j)=>fs.read(fd,chunk,0,Math.min(chunk.length,stat.size-pos),pos,(e,n)=>e?j(e):r(n)));if(!n)throw Error('PHASE_FILE_CHANGED');let written=0;while(written<n)written+=await new Promise((r,j)=>fs.write(out,chunk,written,n-written,(e,n)=>e?j(e):r(n)));pos+=n;}
      const after=fs.fstatSync(fd);if(after.size!==stat.size||after.mtimeMs!==stat.mtimeMs)throw Error('PHASE_FILE_CHANGED');
      fs.fsyncSync(out);fs.closeSync(out);out=undefined;check(temp,true);check(target,true,{missing:true});
      if(flags===fs.constants.COPYFILE_EXCL&&fs.existsSync(target))throw Object.assign(Error('EEXIST'),{code:'EEXIST'});
      if(!identity(parentStat,chain(parent).stat))throw Error('PHASE_PARENT_CHANGED');fs.renameSync(temp,target);
    }finally {if(out!==undefined)fs.closeSync(out);close(fd);try{check(temp,true);fs.unlinkSync(temp);}catch{}transient.delete(temp);}
  }
  async function readAsync(file,options,maxBytes=MAX_READ) {
    const {fd,stat}=openRead(file);
    try {
      if(!Number.isSafeInteger(stat.size)||stat.size>maxBytes)throw Error('PHASE_READ_LIMIT');
      const out=Buffer.alloc(stat.size);let pos=0;
      while(pos<out.length){const n=await new Promise((r,j)=>fs.read(fd,out,pos,Math.min(1024*1024,out.length-pos),pos,(e,n)=>e?j(e):r(n)));if(!n)throw Error('PHASE_FILE_CHANGED');pos+=n;}
      const after=fs.fstatSync(fd);if(after.size!==stat.size||after.mtimeMs!==stat.mtimeMs)throw Error('PHASE_FILE_CHANGED');
      const encoding=typeof options==='string'?options:options&&options.encoding;return encoding?out.toString(encoding):out;
    }finally{close(fd);}
  }
  const methods={
    readFileSync:read,writeFileSync:atomicWrite,
    existsSync:file=>{try{return check(file).exists;}catch{return false;}},
    statSync:(file,...args)=>{const c=check(file);return fs.statSync(c.file,...args);},
    lstatSync:(file,...args)=>{check(file);return fs.lstatSync(file,...args);},
    realpathSync:file=>{check(file);return fs.realpathSync(file);},
    readdirSync:(file,options)=>{
      check(file);const dir=fs.opendirSync(file),out=[];
      try{let entry;while((entry=dir.readSync())){if(out.length>=200000)throw Error('PHASE_DIRECTORY_LIMIT');out.push(options&&options.withFileTypes?entry:entry.name);}}finally{dir.closeSync();}
      return out;
    },
    mkdirSync:mkdir,
    unlinkSync:file=>{check(file,true);return fs.unlinkSync(file);},
    renameSync:(from,to)=>{check(from,true);check(to,true,{missing:true});return fs.renameSync(from,to);},
    copyFileSync:copy,
    openSync:(file,flags)=>{if(flags!=='r')throw Error('PHASE_OPEN_FLAGS');return openRead(file).fd;},
    readSync:(fd,...args)=>{if(!fds.has(fd))throw Error('PHASE_FD');return fs.readSync(fd,...args);},
    fstatSync:(fd,...args)=>{if(!fds.has(fd))throw Error('PHASE_FD');return fs.fstatSync(fd,...args);},
    closeSync:close,createReadStream:stream,
    watch:(file,...args)=>{check(file);return fs.watch(file,...args);},
    mkdtempSync:prefix=>{check(path.dirname(prefix),true);return fs.mkdtempSync(prefix);},
    appendFileSync:(file,data)=>{let before=Buffer.alloc(0);if(methods.existsSync(file))before=read(file);atomicWrite(file,Buffer.concat([before,Buffer.from(data)]));},
  };
  let interceptor=null,deferrer=null;
  const asyncMethods={};
  for(const name of ['readFile','writeFile','stat','lstat','realpath','readdir','mkdir','unlink','rename','copyFile','mkdtemp','appendFile'])asyncMethods[name]=async(...args)=>facade[name+'Sync'](...args);
  for(const [name,fn]of [['readFile',readAsync],['copyFile',copyAsync]])asyncMethods[name]=async(...args)=>{if(interceptor){const result=interceptor(name,args);if(result.handled)return result.result;}return fn(...args);};
  const facade=new Proxy({}, {get:(_t,key)=>{
    if(key==='promises')return asyncMethods;
    if(key==='constants')return fs.constants;
    if(Object.hasOwn(methods,key))return interceptor?(...args)=>{const r=interceptor(key,args);return r.handled?r.result:methods[key](...args);}:methods[key];
    throw Error('PHASE_UNSUPPORTED_FS:'+String(key));
  }});
  function dialogFacade(dialog,boundary) {
    function current(){const ctx=scope.getStore();if(!ctx||!boundary.isCurrent(ctx))throw Error('PHASE_DIALOG_CONTEXT');return ctx;}
    async function selected(kind,args) {
      const ctx=current();const opts=args[args.length-1];
      // Caller-provided default names cannot navigate the save dialog to a path.
      if(opts&&typeof opts.defaultPath==='string') {
        if(['file:export-json','export:pick-output'].includes(ctx.channel))opts.defaultPath=path.basename(opts.defaultPath);
        else if(path.isAbsolute(opts.defaultPath)){try{localPath(opts.defaultPath);}catch{opts.defaultPath=path.basename(opts.defaultPath);}}
        else opts.defaultPath=path.basename(opts.defaultPath);
      }
      const result=await dialog[kind](...args);
      if(!boundary.isCurrent(ctx))throw Error('PHASE_DIALOG_REVOKED');
      if(result.canceled)return result;
      if(kind==='showOpenDialog') {
        if(result.filePaths.length>20000)throw Error('PHASE_SELECTION_LIMIT');
        const directory=!!(opts&&opts.properties&&opts.properties.includes('openDirectory'));
        for(const file of result.filePaths)grant(file,{directory});
      }else if(result.filePath)grant(result.filePath,{write:true});
      return result;
    }
    return new Proxy(dialog,{get:(target,key)=>['showOpenDialog','showSaveDialog'].includes(key)?(...args)=>selected(key,args):target[key]});
  }
  return {fs:facade,read,readAsync,copyAsync,atomicWrite,grant,resolve,expose,revoke,check,chain,openRead,close,stream,managedRoot,tempRoot,approvedFileURL,dialogFacade,setInterceptor:(value,defer)=>{interceptor=value;deferrer=defer;},deferCommit:fn=>deferrer?deferrer(fn):false,
    run:(ctx,fn)=>scope.run(ctx,fn),current:()=>scope.getStore(),transactionRoot:()=>{const d=path.join(tempRoot,'txn-'+crypto.randomBytes(16).toString('hex'));mkdir(d,{recursive:false});return d;}};
}
let singleton=null;
function configure(options){if(singleton)throw Error('PHASE_FILES_ALREADY_CONFIGURED');singleton=createFileBroker(options);return singleton;}
const singletonFs=new Proxy({}, {get:(_target,key)=>{if(!singleton)throw Error('PHASE_FILES_NOT_CONFIGURED');return singleton.fs[key];}});
module.exports={createFileBroker,localPath,within,configure,fs:singletonFs,get:()=>{if(!singleton)throw Error('PHASE_FILES_NOT_CONFIGURED');return singleton;}};
