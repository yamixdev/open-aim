'use strict';
const path=require('node:path');
const {addresses}=require('./mp-room.cjs');
const {ranks}=require('./mp-match.cjs');

module.exports=function register(win,origin,site,scenes){
  const {ipcMain,utilityProcess}=require('electron');
  const wc=win.webContents;
  const url=origin+'/multiplayer/index.html';
  const allowed=e=>e.sender===wc&&e.senderFrame===wc.mainFrame&&e.senderFrame.url===url;
  const physicsFile=path.join(site,'multiplayer','physics.mjs');
  let child,maps;
  function stop(){
    const old=child;
    child=null;
    if(!old)return;
    old.postMessage({type:'leave'});
    const timeout=setTimeout(()=>old.kill(),750);
    old.once('exit',()=>clearTimeout(timeout));
  }
  wc.on('did-start-navigation',details=>{
    if(details.isMainFrame&&!details.isSameDocument)stop();
  });
  wc.on('destroyed',stop);
  wc.on('render-process-gone',stop);
  ipcMain.handle('mp:info',e=>{
    if(!allowed(e))return;
    if(!maps){
      const {codes,arena}=require(physicsFile);
      maps=Object.fromEntries(Object.entries(codes).map(([id,code])=>{
        const doc=scenes[code].doc;
        return [id,arena(typeof doc==='string'?JSON.parse(doc):doc)];
      }));
    }
    return {maps,addresses:addresses(),ranks:Object.keys(ranks)};
  });
  ipcMain.on('mp:command',(e,msg)=>{
    if(!allowed(e)||!maps||!msg)return;
    if(msg.type==='leave')return stop();
    if(msg.type==='init'){
      if(child)return;
      const proc=child=utilityProcess.fork(path.join(__dirname,'mp-process.cjs'),[],{serviceName:'Open Aim Multiplayer'});
      proc.on('message',data=>{
        if(child!==proc||wc.isDestroyed())return;
        wc.send('mp:event',data);
        if(data.type==='error')stop();
      });
      proc.on('exit',()=>{
        if(child!==proc)return;
        child=null;
        if(!wc.isDestroyed())wc.send('mp:event',{type:'error',reason:'The match process stopped'});
      });
      proc.postMessage({...msg,physicsFile,maps});
    }else if(['start','stop','config','profile','ready','input'].includes(msg.type))child?.postMessage(msg);
  });
};
