import {a as load,c as create,d as equip,l as velocity} from '/next/js/DXHU7cEs.js';

const t=window.__aimLang.t;
// The stock loader resolves variants from the current page. Serialize loads so a
// second selection cannot change a first load's textures halfway through.
export function hands(renderer,status){
  window.__aimScenarioAgent='jett';
  window.__aimPlayerModel='jett';
  const cache=new Map();
  let active={},queue=Promise.resolve(),version=0,closed=false,timer;
  function trim(){
    for(const [key,model] of cache){
      if(cache.size<=4)break;
      if(model===active.gun||model===active.knife)continue;
      cache.delete(key);model.dispose();
    }
  }
  function cancelPreview(){clearTimeout(timer);}
  // Compile alone leaves texture uploads and driver setup to the first visible frame.
  // Use the same framebuffer and shader variants as gameplay, under the picker.
  async function warm(scene,camera){
    await renderer.compileAsync(scene,camera);
    if(closed)return;
    renderer.setScissor(0,0,1,1);
    renderer.setScissorTest(true);
    try{renderer.render(scene,camera);}
    finally{renderer.setScissorTest(false);}
  }
  function preview(slot,id,isOn){
    cancelPreview();
    if(isOn||closed||cache.has(slot+':'+id))return;
    timer=setTimeout(()=>{
      queue=queue.then(async()=>{
        if(closed)return;
        const key=slot==='melee'?'__aimMeleeSkin':slot==='vandal'?'__aimVandalSkin':'__aimPhantomSkin';
        try{await get(slot,id);trim();}
        finally{window[key]=window.__aimRoundCollection.equipped(slot);}
      }).catch(e=>console.warn('Skin preview',e));
    },240);
  }
  async function get(slot,id){
    const key=slot+':'+id;
    const cached=cache.get(key);
    if(cached){cache.delete(key);cache.set(key,cached);return cached;}
    const knife=slot==='melee',stem=knife?'knife':slot==='vandal'?'viewmodel':'phantom';
    window[knife?'__aimMeleeSkin':slot==='vandal'?'__aimVandalSkin':'__aimPhantomSkin']=id;
    const [pack,clip]=await Promise.all([load(stem,{jett:true,knife}),equip(stem)]);
    if(closed)return;
    if(!pack)throw Error(t('Model not loaded')+' '+id);
    const model=create(pack);
    if(clip)model.setEquip(clip);
    model.setGun('vandal');
    model.prepareMeridian?.(renderer);
    try{
      // Equip animations can change which meshes are visible. Prime that pose too.
      update(model,{vx:0,vy:0,vz:0,y:0,yaw:0,pitch:0},0,0,[],[],0,id);
      await model.warmMultiplayer(warm);
    }
    catch(e){model.dispose();throw e;}
    if(closed){model.dispose();return;}
    cache.set(key,model);
    return model;
  }
  function select(p){
    cancelPreview();
    const revision=++version;
    status.textContent=t('Preparing models…');
    const task=queue.then(async()=>{
      if(closed||revision!==version)return;
      const gun=await get(p.weapon,p.skin);
      if(closed||revision!==version)return;
      const knife=await get('melee',p.melee);
      if(closed||revision!==version)return;
      active={gun,knife,skin:p.skin};
      status.textContent='';
      trim();
    });
    queue=task.catch(e=>{status.textContent=e.message;console.error(e);});
    return task;
  }
  let previous,pressed=-1,lastShot=-1,shots=[],melee=[];
  function render(camera,p,time,ads){
    const model=p.knife?active.knife:active.gun;
    if(!model)return;
    if(previous!==model||p.shot<lastShot){
      previous=model;pressed=time;shots=[];melee=[];
    }
    if(p.shot!==lastShot&&p.shot>0){
      if(p.knife)melee.push({at:p.shot/128,heavy:false,combo:melee.length%4});
      else shots.push(p.shot/128);
    }
    lastShot=p.shot;
    if(shots.length>20)shots.shift();
    if(melee.length>6)melee.shift();
    update(model,p,time,ads,shots,melee,pressed,active.skin);
    model.render(renderer,camera);
  }
  function update(model,p,time,ads,shots,melee,pressed,skin){
    const speed=Math.hypot(p.vx,p.vz);
    model.setFovHorizontal(80-24*ads);
    model.update({seconds:time,speed,shots,melee,gait:speed<3.1?'walk':'run',
      grounded:!p.y,verticalVelocity:p.vy,cameraYaw:p.yaw,cameraPitch:p.pitch,
      selectedVandalSkin:skin,localVelocity:velocity(p.vx,p.vz,p.yaw),
      adsBlend:ads,adsLiftCm:0,hidden:false,reloadSince:p.reload?2.5+time-p.reload/128:null,
      renderTickFraction:0,equipAt:pressed,equipRate:1,fireIntervalSeconds:.1});
  }
  return {select,render,preview,cancelPreview,dispose(){
    closed=true;cancelPreview();
    for(const m of cache.values())m.dispose();
    cache.clear();
  }};
}
