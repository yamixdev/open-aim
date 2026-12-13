import {bf as WebGLRenderer} from '/next/js/BiMsX6Xn.js';
import {Vector3} from '/studio/vendor/three.module.js';
import {keys,eye,move,clamp,DT} from './physics.mjs';
import {world} from './world.mjs';
import {hands} from './hands.mjs';

const t=window.__aimLang.t;
const bindings={KeyW:1,KeyS:2,KeyA:4,KeyD:8,Space:16,ControlLeft:32,ShiftLeft:64,KeyR:512};
function unpack([x,y,z,yaw,pitch,vx,vy,vz,low,hp,ammo,reload,shot,knife,kills,ack,team,reserve]){
  return {x,y,z,yaw,pitch,vx,vy,vz,low,hp,ammo,reload,shot,knife,kills,ack,team,reserve};
}
function interpolate(a,b,t){
  const out={...b};
  for(const key of ['x','y','z','pitch','low'])out[key]=a[key]+(b[key]-a[key])*t;
  const d=b.yaw-a.yaw;
  out.yaw=a.yaw+Math.atan2(Math.sin(d),Math.cos(d))*t;
  return out;
}
const bot={weapon:'vandal',skin:'default-vandal',melee:'default'};

export async function createGame({$,send,host,room,map,player,fail}){
  const canvas=$('view'),id=host?0:1,cfg=room.cfg,coop=cfg.mode==='bots';
  const count=coop?cfg.bots+2:2;
  const renderer=new WebGLRenderer({canvas,antialias:true});
  const sensitivity=clamp(parseFloat(localStorage.getItem('al-sensitivity-v1'))||.35,.001,10);
  const vm=hands(renderer,$('status'));
  const stage=await world(renderer,cfg.map,map,count);
  const {scene,camera,models}=stage;
  let players=room.players,ping=0,stopped=false;
  const name=i=>players[i]?.name||t('Bot')+' '+(i-1);
  const selected=i=>players[i]||bot;
  const prepareModels=()=>Promise.all(models.map((m,i)=>i===id?null:m.equip(selected(i))));
  const resize=()=>{
    renderer.setSize(innerWidth,innerHeight,false);
    camera.aspect=innerWidth/innerHeight;
    camera.updateProjectionMatrix();
  };
  resize();
  await Promise.all([vm.select(player),prepareModels().then(()=>renderer.compileAsync(scene,camera))]);
  document.body.classList.add('al-training-active');
  let state,predicted,queue=[],history=[],seq=0,k=0,yaw=0,pitch=0,ads=0,seen=0;
  let last=performance.now(),arrival=last,accumulator=0,frameId,offsetX=0,offsetZ=0;
  const events=new AbortController();
  const on=(key,fn)=>window.addEventListener(key,fn,{signal:events.signal});
  const locked=()=>document.pointerLockElement===canvas;
  const canPlay=()=>locked()&&state?.phase==='live'&&state.units[id].hp>0;
  const reset=()=>{
    k&=keys.knife;
    if(state?.phase==='live')send('input',{input:{seq:++seq,k,yaw,pitch,round:state.round,seen}});
  };
  function pause(){
    reset();
    window.__aimRenderStop?.();
    if(locked())document.exitPointerLock();
    $('pause').hidden=false;
  }
  async function resume(){
    if(state?.phase==='end')return;
    try{await canvas.requestPointerLock();}
    catch{$('status').textContent=t('Click the play button again to capture the mouse.');}
  }
  document.addEventListener('pointerlockchange',()=>{
    $('pause').hidden=locked();
    if(!locked()){reset();window.__aimRenderStop?.();}
    else {
      $('resume').textContent=t('Back to game');
      send('ready');
    }
  },{signal:events.signal});
  on('resize',resize);
  on('blur',reset);
  on('contextmenu',e=>e.preventDefault());
  on('keydown',e=>{
    if(e.code==='Tab'||e.code==='Escape'){
      e.preventDefault();
      if(!e.repeat&&locked())pause();
      return;
    }
    if(!locked())return;
    if(e.code==='Digit1')k&=~keys.knife;
    if(e.code==='Digit3')k|=keys.knife;
    if(canPlay())k|=bindings[e.code]||0;
  });
  on('keyup',e=>{k&=~(bindings[e.code]||0);});
  on('wheel',e=>{
    if(!locked()||!e.deltaY)return;
    if(e.deltaY>0)k|=keys.knife;
    else k&=~keys.knife;
  });
  on('mousemove',e=>{
    if(!locked()||!state?.units[id].hp)return;
    const sens=sensitivity*.07*Math.PI/180*(1-.2*ads);
    yaw-=e.movementX*sens;
    pitch=clamp(pitch-e.movementY*sens,-1.55,1.55);
  });
  const button=b=>b===0?keys.fire:b===2?keys.ads:0;
  on('mousedown',e=>{if(canPlay())k|=button(e.button);});
  on('mouseup',e=>{k&=~button(e.button);});
  const sounds={};
  for(const [weapon,path] of Object.entries({vandal:'/aim-audio/default-weapons/vandal.ogg',phantom:'/media/phantom.DuBbxa-f.ogg'})){
    sounds[weapon]=Array.from({length:6},()=>new Audio(path));
  }
  let sound=0;
  function receive(s){
    if(stopped||s.tick<=state?.tick)return;
    const units=s.units.map(unpack),me=units[id];
    if(s.round!==state?.round){
      k=0;yaw=me.yaw;pitch=me.pitch;queue=[];history=[];seen=0;
    }
    for(const [i,p] of units.entries()){
      if(p.shot>0&&p.shot!==state?.units[i].shot&&!p.knife){
        const bank=sounds[selected(i).weapon],clip=bank[sound++%bank.length];
        clip.volume=i===id?.23:.09;
        clip.currentTime=0;
        clip.play().catch(()=>{});
      }
    }
    arrival=performance.now();
    // Replay the local steps the server has not yet acknowledged.
    queue=queue.filter(q=>q.seq>me.ack);
    const previous=predicted;
    predicted={...me};
    if(s.phase==='live'&&me.hp)for(const cmd of queue)move(predicted,cmd,map);
    if(previous&&state.round===s.round&&s.phase==='live'&&me.hp){
      offsetX+=previous.x-predicted.x;
      offsetZ+=previous.z-predicted.z;
      if(Math.hypot(offsetX,offsetZ)>.32)offsetX=offsetZ=0;
    }else offsetX=offsetZ=0;
    if(s.phase==='end'&&state?.phase!=='end'){
      window.__aimRoundCollection.close();
      pause();$('heading').textContent=s.winner===me.team?t('Match won'):t('Match lost');
      $('resume').hidden=true;
    }
    state={...s,units};
    history.push(state);
    if(history.length>16)history.shift();
  }
  // The text changes far less often than the camera.
  const text=(key,value)=>{
    const node=$(key),next=String(value);
    if(node.textContent!==next)node.textContent=next;
  };
  let shownWeapon,previousState;
  const marker=new Vector3();
  function hud(me,view,poses){
    const {phase,left,score,winner,tick,feed,units}=state;
    if(state!==previousState){
      previousState=state;
      const secs=Math.ceil(left/128),mine=me.team,p=units[view];
      text('ours',score[mine]);text('theirs',score[1-mine]);
      text('clock',phase==='live'?Math.floor(secs/60)+':'+String(secs%60).padStart(2,'0'):phase==='prep'?secs:'—');
      text('banner',phase==='loading'?t('Waiting for players'):phase==='prep'?t('Warmup'):
        phase==='live'?view!==id?t('Spectating')+' · '+name(view):'':
        winner===-1?t('Draw'):winner===mine?t('Victory'):t('Defeat'));
      text('feed',feed&&tick-feed[2]<440?name(feed[0])+'  ›  '+name(feed[1]):'');
      text('hp',p.hp);
      $('health').classList.toggle('low',p.hp<35);
      $('ammo').hidden=!!p.knife;
      text('mag',p.reload?t('Reloading'):p.ammo);
      $('mag').classList.toggle('loading',!!p.reload);
      text('reserve','/ '+p.reserve);
      const weapon=selected(view).weapon;
      if(weapon!==shownWeapon){
        shownWeapon=weapon;
        $('rifleIcon').src='/local/equipment-icons/'+weapon+'.png';
        $('rifleIcon').alt=weapon;
      }
      $('rifle').classList.toggle('active',!p.knife);
      $('knife').classList.toggle('active',!!p.knife);
      if(!$('pause').hidden)text('stats',units.map((u,i)=>name(i)+'   ·   '+t('Kills')+' '+u.kills+'   ·   '+u.hp+' HP').join('\n'));
    }
    if(!coop)return;
    const friend=poses[1-id],tag=$('ally');
    const v=marker.set(friend.x,eye(friend)+.52,friend.z).project(camera);
    const show=view===id&&friend.hp>0&&Math.abs(v.z)<1&&Math.abs(v.x)<1&&Math.abs(v.y)<1;
    if(tag.hidden===show)tag.hidden=!show;
    if(show){
      text('ally','◆ '+name(1-id));
      tag.style.left=(v.x+1)*50+'%';tag.style.top=(1-v.y)*50+'%';
    }
  }
  function draw(now){
    if(stopped)return;
    if(!state)return;
    const playing=locked()&&['live','prep'].includes(state.phase);
    if(!playing&&now-last<100)return;
    if(!playing&&document.querySelector('dialog.es-round-collection[open]'))return;
    const dt=clamp((now-last)/1000,0,.08);last=now;
    const me=state.units[id];
    if(!locked())accumulator=0;
    else accumulator+=dt;
    while(accumulator>=DT){
      accumulator-=DT;
      if(!me.hp||!['live','prep'].includes(state.phase))continue;
      const cmd={seq:++seq,k:canPlay()?k:k&keys.knife,yaw,pitch,round:state.round,seen};
      if(state.phase==='live'){
        move(predicted,cmd,map);
        queue.push(cmd);
        if(queue.length>32)queue.shift();
      }
      send('input',{input:cmd});
    }
    seen=Math.max(0,Math.floor(state.tick-4+(now-arrival)*.128));
    while(history.length>2&&history[1].tick<seen)history.shift();
    const [a,b=a]=history;
    const alpha=clamp((seen-a.tick)/(b.tick-a.tick||1),0,1);
    const poses=b.units.map((u,i)=>interpolate(a.units[i],u,alpha));
    const view=coop&&!me.hp&&state.units[1-id].hp?1-id:id;
    const p=view===id?{...predicted,yaw,pitch}:poses[view];
    const time=(state.tick+clamp((now-arrival)*.128,0,3))/128;
    const decay=Math.exp(-dt*30);
    offsetX*=decay;offsetZ*=decay;
    camera.position.set(p.x+offsetX,eye(p),p.z+offsetZ);
    camera.rotation.set(p.pitch,p.yaw,0,'YXZ');
    const aim=canPlay()&&(k&keys.ads)&&!p.knife;
    ads=clamp(ads+(aim?1:-1)*dt*7,0,1);
    camera.fov=360/Math.PI*Math.atan(Math.tan((103-20*ads)*Math.PI/360)*9/16);
    camera.updateProjectionMatrix();
    stage.cull();
    for(const [i,m] of models.entries()){
      const q=poses[i];
      m.update(q,q.knife?'melee':selected(i).weapon,time,i!==view&&stage.visible(q));
    }
    renderer.render(scene,camera);
    if(view===id&&me.hp)vm.render(camera,p,time,ads);
    hud(me,view,poses);
    window.__aimRenderComplete?.(performance.now(),playing);
  }
  function frame(now){
    try{
      draw(now);
      if(!stopped)frameId=requestAnimationFrame(frame);
    }catch(error){
      console.error(error.stack);
      fail(t('Rendering error')+' · '+error.message);
    }
  }
  function dispose(){
    stopped=true;cancelAnimationFrame(frameId);
    window.__aimRenderStop?.();
    document.body.classList.remove('al-training-active');
    delete window.__aimMatchPing;
    events.abort();stage.dispose();vm.dispose();renderer.dispose();
  }
  frameId=requestAnimationFrame(frame);
  return {receive,pause,resume,dispose,
    sync(data){
      const before=players[1-id],next=data.players[1-id];
      players=data.players;
      window.__aimMatchPing=ping=data.ping;
      text('ping',ping+' ms');
      if(before.skin!==next.skin||before.melee!==next.melee)models[1-id].equip(next).catch(e=>{if(!stopped)$('status').textContent=e.message;});
    },
    slot:()=>state?.units[id].knife?'melee':player.weapon,
    equip:vm.select,previewSkin:vm.preview,cancelPreview:vm.cancelPreview
  };
}
