/* Phase Visualizer. Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
const path=require('node:path'),fs=require('node:fs'),crypto=require('node:crypto'),{AsyncLocalStorage}=require('node:async_hooks');
const {within}=require('./phase-files');
const COMMANDS=new Set(['presets:save-many','milkdrop:library-import','logo-lib:import','media-lib:import','lyrics-lib:import','lyrics-lib:update','logo-lib:remove','media-lib:remove','lyrics-lib:remove']);
function createTransactions(broker,{maxBytes=512*1024**2,maxFiles=200000,onRollback=()=>{}}={}) {
  const context=new AsyncLocalStorage(),root=path.join(broker.managedRoot,'.phase-transactions');
  const base={},names=['readFileSync','writeFileSync','statSync','lstatSync','realpathSync','existsSync','readdirSync','copyFileSync','unlinkSync','renameSync','openSync','readSync','fstatSync','closeSync','mkdirSync'];
  for(const n of names)base[n]=broker.fs[n];
  base.mkdirSync(root,{recursive:true});
  const canonical=file=>process.platform==='win32'?path.resolve(file).toLowerCase():path.resolve(file);
  function validateStage(stage,file){if(/\.(png|jpe?g|gif|webp|bmp)$/i.test(file)){const policy=require('./phase-import-policy');policy.imageInfo(broker.read(stage,undefined,policy.LIMITS.image));}}
  function assertTarget(file){broker.check(file,true,{missing:true});if(!within(broker.managedRoot,file)||within(root,file))throw Error('PHASE_TRANSACTION_TARGET');}
  function hash(file){const fd=base.openSync(file,'r');try{const stat=base.fstatSync(fd);if(stat.size>maxBytes+64*1024**2)throw Error('PHASE_HASH_LIMIT');const h=crypto.createHash('sha256'),buf=Buffer.alloc(1024*1024);let pos=0;while(pos<stat.size){const n=base.readSync(fd,buf,0,Math.min(buf.length,stat.size-pos),pos);if(!n)throw Error('PHASE_FILE_CHANGED');h.update(buf.subarray(0,n));pos+=n;}const after=base.fstatSync(fd);if(after.size!==stat.size||after.mtimeMs!==stat.mtimeMs)throw Error('PHASE_FILE_CHANGED');return h.digest('hex');}finally{base.closeSync(fd);}}
  function cleanup(dir){broker.chain(dir);if(!within(root,dir)||!/^txn_[a-f0-9]{32}$/.test(path.basename(dir)))throw Error('PHASE_TRANSACTION_CLEANUP');for(const n of base.readdirSync(dir)){const f=path.join(dir,n);const st=broker.chain(f).stat;if(!st.isFile())throw Error('PHASE_TRANSACTION_CLEANUP');base.unlinkSync(f);}fs.rmdirSync(dir);}
  function mapped(file){const tx=context.getStore(),e=tx&&tx.entries.get(canonical(file));if(e&&e.deleted)throw Object.assign(Error('ENOENT'),{code:'ENOENT'});return e?e.stage:file;}
  function writeEntry(file,write) {
    const tx=context.getStore();assertTarget(file);
    if(!tx||tx.committing)throw Error('PHASE_TRANSACTION_CONTEXT');
    try {
      const key=canonical(file),old=tx.entries.get(key),stage=path.join(tx.dir,'stage_'+tx.seq++);
      write(stage);validateStage(stage,file);const size=base.statSync(stage).size;
      tx.bytes+=size-(old&&!old.deleted?base.statSync(old.stage).size:0);
      if(tx.bytes>maxBytes||(!old&&tx.entries.size>=maxFiles))throw Error('PHASE_IMPORT_LIMIT');
      tx.entries.set(key,{file,stage,deleted:false});
      if(old&&!old.deleted)base.unlinkSync(old.stage);
      return undefined;
    }catch(e){tx.failed=e;throw e;}
  }
  function overlay(method,args) {
    const tx=context.getStore();if(!tx||tx.committing)return {handled:false};
    try {
      if(method==='readFile')return {handled:true,result:broker.readAsync(mapped(args[0]),args[1])};
      if(method==='copyFile')return {handled:true,result:(async()=>{
        try {
          const file=args[1];assertTarget(file);const key=canonical(file),old=tx.entries.get(key),stage=path.join(tx.dir,'stage_'+tx.seq++);
          await broker.copyAsync(mapped(args[0]),stage,args[2]);validateStage(stage,file);const size=base.statSync(stage).size;
          tx.bytes+=size-(old&&!old.deleted?base.statSync(old.stage).size:0);
          if(tx.bytes>maxBytes||(!old&&tx.entries.size>=maxFiles))throw Error('PHASE_IMPORT_LIMIT');
          tx.entries.set(key,{file,stage,deleted:false});if(old&&!old.deleted)base.unlinkSync(old.stage);
        }catch(e){tx.failed=e;throw e;}
      })()};
      if(method==='writeFileSync')return {handled:true,result:writeEntry(args[0],stage=>base.writeFileSync(stage,args[1],args[2]))};
      if(method==='copyFileSync')return {handled:true,result:writeEntry(args[1],stage=>base.copyFileSync(mapped(args[0]),stage,args[2]))};
      if(method==='unlinkSync'){assertTarget(args[0]);const old=tx.entries.get(canonical(args[0]));if(old&&!old.deleted){tx.bytes-=base.statSync(old.stage).size;base.unlinkSync(old.stage);}tx.entries.set(canonical(args[0]),{file:args[0],deleted:true});return {handled:true};}
      if(method==='renameSync'){writeEntry(args[1],stage=>base.copyFileSync(mapped(args[0]),stage));overlay('unlinkSync',[args[0]]);return {handled:true};}
      if(method==='readdirSync') {
        const original=base.readdirSync(...args),dir=canonical(args[0]),dirents=!!(args[1]&&args[1].withFileTypes),items=new Map(original.map(x=>[dirents?x.name:x,x]));
        for(const e of tx.entries.values())if(canonical(path.dirname(e.file))===dir){const name=path.basename(e.file);if(e.deleted)items.delete(name);else items.set(name,dirents?{name,isFile:()=>true,isDirectory:()=>false,isSymbolicLink:()=>false}:name);}
        return {handled:true,result:[...items.values()]};
      }
      if(['readFileSync','statSync','lstatSync','realpathSync','openSync','existsSync'].includes(method)) {
        try{return {handled:true,result:base[method](mapped(args[0]),...args.slice(1))};}catch(e){if(method==='existsSync')return {handled:true,result:false};throw e;}
      }
      return {handled:false};
    }catch(e){if(['writeFileSync','copyFileSync','renameSync','unlinkSync'].includes(method))tx.failed=e;throw e;}
  }
  function record(tx) {
    const entries=[];let i=0,backupBytes=0;
    for(const e of tx.entries.values()) {
      assertTarget(e.file);const before=base.existsSync(e.file),backup=path.join(tx.dir,'old_'+i);
      if(before){backupBytes+=base.statSync(e.file).size;if(backupBytes>maxBytes+64*1024**2)throw Error('PHASE_BACKUP_LIMIT');base.copyFileSync(e.file,backup);}
      entries.push({relative:path.relative(broker.managedRoot,e.file),stage:e.deleted?null:path.basename(e.stage),backup:before?path.basename(backup):null,oldHash:before?hash(backup):null,newHash:e.deleted?null:hash(e.stage)});i++;
    }
    return {version:1,state:'prepared',entries};
  }
  function validated(dir,journal) {
    if(journal.version!==1||!['prepared','committed'].includes(journal.state)||!Array.isArray(journal.entries)||journal.entries.length>maxFiles)throw Error('PHASE_RECOVERY_JOURNAL');
    return journal.entries.map(e=>{
      if(typeof e.relative!=='string'||path.isAbsolute(e.relative))throw Error('PHASE_RECOVERY_TARGET');
      const file=path.resolve(broker.managedRoot,e.relative);assertTarget(file);
      for(const name of [e.stage,e.backup])if(name!==null&&(typeof name!=='string'||!/^(stage|old)_\d+$/.test(name)))throw Error('PHASE_RECOVERY_FILE');
      for(const h of [e.oldHash,e.newHash])if(h!==null&&!/^[a-f0-9]{64}$/.test(h))throw Error('PHASE_RECOVERY_HASH');
      return {...e,file,backup:e.backup&&path.join(dir,e.backup),stage:e.stage&&path.join(dir,e.stage)};
    });
  }
  function rollback(dir,journal) {
    const entries=validated(dir,journal);
    // Preflight every entry before restoring any: preserve later manual edits.
    for(const e of entries) {
      const current=base.existsSync(e.file)?hash(e.file):null;
      if(current!==e.oldHash&&current!==e.newHash)throw Error('PHASE_RECOVERY_CONFLICT');
      if(e.backup&&hash(e.backup)!==e.oldHash)throw Error('PHASE_RECOVERY_BACKUP');
    }
    for(const e of entries){if(e.backup)base.copyFileSync(e.backup,e.file);else if(base.existsSync(e.file))base.unlinkSync(e.file);}
  }
  function recover() {
    const dirs=base.readdirSync(root);if(dirs.length>64)throw Error('PHASE_RECOVERY_LIMIT');
    for(const name of dirs) {
      if(!/^txn_[a-f0-9]{32}$/.test(name))throw Error('PHASE_RECOVERY_DIRECTORY');
      const dir=path.join(root,name);broker.chain(dir);const file=path.join(dir,'journal.json');
      if(base.existsSync(file)){const journal=JSON.parse(base.readFileSync(file,'utf8'));validated(dir,journal);if(journal.state!=='committed')rollback(dir,journal);}
      cleanup(dir);
    }
  }
  let active=false;
  async function run(fn,{isCurrent=()=>true}={}) {
    if(active)throw Error('PHASE_IMPORT_BUSY');active=true;
    const dir=path.join(root,'txn_'+crypto.randomBytes(16).toString('hex'));base.mkdirSync(dir);
    const tx={dir,entries:new Map(),seq:0,bytes:0,failed:null,committing:false,deferred:[]};let journal,committed=false;
    try {
      const result=await context.run(tx,fn);
      if(tx.failed)throw tx.failed;if(result&&result.ok===false)throw Error('PHASE_IMPORT_REJECTED');if(!isCurrent())throw Error('PHASE_IMPORT_CANCELLED');
      tx.committing=true;journal=record(tx);base.writeFileSync(path.join(dir,'journal.json'),JSON.stringify(journal));
      const entries=validated(dir,journal);
      for(let i=0;i<entries.length;i++) {
        if(!isCurrent())throw Error('PHASE_IMPORT_CANCELLED');
        const e=entries[i],current=base.existsSync(e.file)?hash(e.file):null;
        if(current!==e.oldHash)throw Error('PHASE_IMPORT_CONCURRENT_CHANGE');
        if(e.stage)await broker.copyAsync(e.stage,e.file);else if(base.existsSync(e.file))base.unlinkSync(e.file);
        if(i%50===49)await new Promise(r=>setImmediate(r));
      }
      if(!isCurrent())throw Error('PHASE_IMPORT_CANCELLED');
      journal.state='committed';base.writeFileSync(path.join(dir,'journal.json'),JSON.stringify(journal));
      committed=true;
      try{cleanup(dir);}catch{/* committed journal is cleaned at next startup */}
      for(const publish of tx.deferred)try{publish();}catch{/* data committed; publication can be refreshed */}return result;
    }catch(error) {
      try{if(journal&&!committed)rollback(dir,{...journal,state:'prepared'});cleanup(dir);}catch(recovery){error=new Error('PHASE_RECOVERY_REQUIRED: '+recovery.message);}
      if(!committed)onRollback();throw error;
    }finally{active=false;}
  }
  const defer=fn=>{const tx=context.getStore();if(!tx||tx.committing)return false;tx.deferred.push(fn);return true;};
  return {run,recover,overlay,defer,busy:()=>active,isTransactional:channel=>COMMANDS.has(channel)};
}
module.exports={createTransactions,COMMANDS};
