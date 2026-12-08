/* Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');

function create({app,notify}) {
  const helper = path.resolve(path.dirname(process.execPath),'../..','Phase Channel.exe');
  const current = app.getVersion();
  const online=require('../../package.json').phaseGithubChannel===true;
  const feed=path.join(path.dirname(helper),'channel');
  const metadata=path.join(app.getPath('userData'),'updates','github-metadata');
  let state = {status:'idle',current,configured:true,installable:false,message:'Доступен локальный канал обновлений.'};
  if(online)state.message='Проверить обновления Phase Visualizer на GitHub.';
  let child,controller,selected;
  function set(patch) {
    state = {...state,...patch};
    notify('updates:status',state);
    return {...state};
  }
  async function run(op) {
    if(controller)return {...state};
    const install=op==='apply';
    if((install&&!state.installable)||(op==='stage'&&state.status!=='available'))return {...state};
    controller=new AbortController();
    set({status:{check:'checking',stage:'downloading',apply:'installing'}[op],installable:false,details:null});
    try {
      if(online){
        const release=await require('./phase-github-channel').inspect(metadata,current,controller.signal);
        if(op==='check'){
          selected=release.identity;
          const currentRelease=release.version===current;
          return set({status:currentRelease?'current':'available',version:release.version,notes:release.notes,
            message:currentRelease?'Установлена актуальная версия.':'На GitHub доступно обновление.'});
        }
        if(release.identity!==selected)throw Error('Выпуск изменился. Проверьте обновления ещё раз.');
        if(op==='stage')await release.stage(feed);
      }
      const result = await new Promise((resolve,reject)=>{
        const proc=cp.spawn(helper,install?[op,String(process.pid)]:[op],{detached:install,windowsHide:true,stdio:['ignore','pipe','pipe']});
        child=proc;
        let output='',error='';
        proc.stdout.on('data',data=>{
          output+=data;
          if(install&&output.includes('READY')){
            proc.stdout.destroy();proc.stderr.destroy();proc.unref();
            resolve('');
          }
        });
        proc.stderr.on('data',data=>{error=(error+data).slice(-2000);});
        proc.once('error',reject);
        proc.once('exit',code=>code===0?resolve(output):reject(Error(error.trim()||'Действие прервано.')));
      });
      if(install){
        setImmediate(()=>app.quit());
        return set({message:'Перезапуск и проверка сцены…'});
      }
      if(op==='stage')return set({status:'ready',installable:true,message:'Подпись и содержимое пакета проверены.'});
      const [version,notes]=result.trim().split('\n');
      return set({status:version===current?'current':'available',version,notes,message:version===current?'Установлена актуальная версия.':'Доступно обновление из локального канала.'});
    }catch(e){return set({status:'error',installable:false,message:'Обновление не выполнено.',details:e.message});}
    finally{child=null;controller=null;}
  }
  return {state:()=>({...state}),check:()=>run('check'),download:()=>run('stage'),install:()=>run('apply'),
    open:()=>({...state}),cancel:()=>{if(state.status!=='installing'){controller?.abort();child?.kill();}return {...state};}};
}

function confirmWindow(app,win) {
  if(!process.argv.includes('--phase-confirm-launch'))return;
  const slot=path.basename(path.dirname(process.execPath));
  const profile=app.getPath('userData');
  const expected=JSON.parse(fs.readFileSync(path.join(profile,'settings.json'),'utf8'));
  const check=async()=>{
    if(win.isDestroyed())return;
    const actual=await win.webContents.executeJavaScript(
      'window.SVPanel?.cfg() && document.querySelector("[data-card]") ? JSON.stringify((SVPanel.cfg().layers||[]).map(l=>[l.id,l.name,l.presetId])) : null'
    ).catch(()=>null);
    if(!actual){setTimeout(check,250);return;}
    const layers=(expected.layers||[]).map(l=>[l.id,l.name,l.presetId]);
    if(JSON.stringify(layers)!==actual)return;
    const marker=path.join(profile,'.ready-'+slot);
    fs.writeFileSync(marker+'.tmp',slot,{flag:'wx'});
    fs.renameSync(marker+'.tmp',marker);
  };
  win.webContents.once('did-finish-load',()=>{check().catch(()=>{});});
}
module.exports={create,confirmWindow};
