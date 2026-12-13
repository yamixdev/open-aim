// Standalone inspection for the local server. No training state or save data.
import * as T from '/studio/vendor/three.module.js';
import {createRig,shadeBody} from './body.mjs';
import {createBlades,shadeBlade} from './blades.mjs';
import {reloadTracks} from './equipment.mjs';
import {prop,texture} from './prop.mjs';

const t=window.__aimLang.t;
const $ = id=>document.getElementById(id);
const canvas=document.querySelector('canvas');

async function catalog() {
  const weapons=await fetch('./catalog.json').then(r=>r.json());
  for (const weapon of weapons) {
    const group=document.createElement('optgroup');
    group.label=weapon.label;
    for (const skin of weapon.skins) {
      const label=[skin.name,skin.level && 'Lv '+skin.level,skin.variant].filter(Boolean).join(' · ');
      const option=new Option(label,skin.id);
      option.dataset.slot=weapon.id;
      group.append(option);
    }
    $('equipment').append(group);
  }
  const blades=new Option(t('Jett · X · Blade Storm'),'bladestorm');
  blades.dataset.slot='bladestorm';
  $('equipment').append(blades);
}

async function start() {
  const scene=new T.Scene(), camera=new T.PerspectiveCamera(33,1,.02,30);
  const renderer=new T.WebGLRenderer({canvas,alpha:true,antialias:true});
  renderer.setPixelRatio(Math.min(2,devicePixelRatio));
  renderer.shadowMap.enabled=true;
  renderer.shadowMap.type=T.PCFShadowMap;
  const [spec,bytes,base,normal,hair,eyes,packed]=await Promise.all([
    fetch('./body.json').then(r=>r.json()),fetch('./body.bin').then(r=>r.arrayBuffer()),
    texture('./DF.webp'),texture('./NM.webp',false),texture('./Hair_DF.webp'),texture('./eyes.png'),texture('./MRAE.webp',false)
  ]);
  await catalog();
  const {mesh,skel,animate,bones}=createRig(spec,bytes);
  const surface=map=>new T.MeshStandardMaterial({map,roughness:.88,emissiveMap:map,emissive:0xffffff,emissiveIntensity:.25});
  const bodyMat=surface(base);
  bodyMat.normalMap=normal;
  bodyMat.roughnessMap=packed;
  bodyMat.onBeforeCompile=shadeBody;
  bodyMat.normalScale.set(.48,-.48);
  const model=new T.SkinnedMesh(mesh,[bodyMat,surface(hair),new T.MeshBasicMaterial({map:eyes,transparent:true,depthWrite:false})]);
  model.bind(skel,new T.Matrix4());
  model.castShadow=model.receiveShadow=true;
  model.frustumCulled=false;
  const root=new T.Group();
  root.add(bones[0],model);
  root.rotation.set(-Math.PI/2,Math.PI/2,0,'YXZ');
  root.scale.setScalar(.01);
  const hand=bones[spec.names.indexOf('R_WeaponPoint')], tracks=reloadTracks(spec,bytes);
  let selected, current, previousMode, since=0;
  async function select(option,weapon) {
    selected=option;
    $('status').hidden=false;
    $('status').textContent=t('Loading model…');
    const melee=weapon==='melee',blades=weapon==='bladestorm';
    const mode=$('motion');
    mode.querySelector('[value=action]').disabled=melee||blades;
    mode.querySelector('[value=heavy]').disabled=!melee&&!blades;
    if (mode.selectedOptions[0].disabled) mode.value='fire';
    current?.dispose();
    current=null;
    try {
      if (blades) {
        const map=await texture('/aim-viewmodel/bladestorm-color.png');
        if (selected!==option) {map.dispose();return;}
        const material=new T.MeshStandardMaterial({map,roughness:.43,metalness:.38,side:T.DoubleSide});
        shadeBlade(material);
        current=createBlades(T,spec.blades,bytes,material);
        const release=current.dispose;
        current.dispose=()=>{release();material.dispose();map.dispose();};
        hand.add(current.item);
        $('status').hidden=true;
        return;
      }
      const next=await prop(option.value,weapon,tracks[weapon]);
      if (selected!==option || current) { next.dispose(); return; }
      current=next;
      hand.add(next.item);
      $('status').hidden=true;
    } catch (e) {
      console.error(e);
      if (selected===option) $('status').textContent=t('Failed to load item');
    }
  }
  const ground=new T.Mesh(new T.PlaneGeometry(30,30),new T.ShadowMaterial({opacity:.34}));
  ground.rotation.x=-Math.PI/2;
  ground.receiveShadow=true;
  const key=new T.DirectionalLight(0xfff3e7,1.8), rim=new T.DirectionalLight(0x87ceff,2);
  key.position.set(3,5,-4);
  key.castShadow=true;
  key.shadow.normalBias=.012;
  key.shadow.mapSize.set(1024,1024);
  Object.assign(key.shadow.camera,{left:-2,right:2,top:2,bottom:-2});
  key.shadow.camera.updateProjectionMatrix();
  rim.position.set(-2,3,2);
  scene.add(root,ground,key,rim,new T.HemisphereLight(0xf8faff,0xe5dced,1.55));
  function resize(){
    camera.aspect=innerWidth/innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(innerWidth,innerHeight,false);
  }
  window.addEventListener('resize',resize);
  resize();
  let angle=1, distance=4.7, elevation=.09, paused=false, close=false, last=performance.now(),time=0;
  $('pause').onclick=()=>{paused=!paused;$('pause').textContent=paused?t('Resume'):t('Pause');};
  $('face').onclick=()=>{
    close=!close;
    $('face').setAttribute('aria-pressed',String(close));
    angle=close?.26:1;
    distance=close?.88:4.7;
    elevation=close?.015:.09;
  };
  canvas.onpointerdown=e=>canvas.setPointerCapture(e.pointerId);
  canvas.onpointermove=e=>{
    if(!canvas.hasPointerCapture(e.pointerId))return;
    angle+=e.movementX*.009;
    elevation=Math.max(-.35,Math.min(1.35,elevation+e.movementY*.006));
  };
  canvas.onwheel=e=>{distance=Math.max(.56,Math.min(10,distance*Math.exp(e.deltaY*.001)));};
  const aim=new T.Vector3(), player={velocity:{x:0,y:0},grounded:true,crouchAmount:0};
  $('status').hidden=true;
  renderer.setAnimationLoop(now=>{
    const dt=paused?0:Math.min(.1,(now-last)/1000);
    time+=dt;last=now;
    const option=$('equipment').selectedOptions[0], weapon=option.dataset.slot, mode=$('motion').value;
    if (option!==selected || mode!==previousMode) {
      previousMode=mode;
      since=time;
      if (option!==selected) select(option,weapon);
    }
    const cycle=(time-since)%3;
    player.velocity.x=mode==='side'?4:0;
    player.velocity.y=({run:-5.4,walk:-3,creep:-1.6})[mode]||0;
    player.crouchAmount+=((mode==='low'||mode==='creep'?1:0)-player.crouchAmount)*(1-Math.exp(-dt*13));
    const jump=mode==='jump'?time%1.65:2;
    player.grounded=jump>=.8;
    root.position.y=Math.max(0,5*jump*(.8-jump));
    const state={weapon,walk:mode==='walk'||mode==='creep'};
    if (weapon==='bladestorm' && (mode==='fire'||mode==='heavy')) {
      const burst=mode==='heavy', n=Math.floor(cycle/.55);
      state.shot=burst?time-cycle:time-cycle+n*.55;
      state.kit={burst,throwIndex:n+1,knives:burst?0:Math.max(0,4-n)};
    }
    player.equipTick=mode==='equip' ? (time-cycle)*128 : null;
    if (mode==='action' && weapon!=='melee' && cycle<2.5) state.reload=cycle;
    if (mode==='fire' || mode==='heavy' || (mode==='action' && weapon==='melee')) {
      const heavy=mode==='heavy', interval=heavy?1.25:.65;
      if (weapon==='melee') state.hit={at:time-(time-since)%interval,heavy,combo:Math.floor((time-since)/interval)%4};
      else if (weapon!=='bladestorm') state.shot=time-(time-since)%.32;
    }
    const pose=animate(player,time,{yaw:0,pitch:Number($('pitch').value)},state);
    current?.update?.(state.reload,2.5,scene,0,pose.equipPull);
    if(pose.bladePose)current?.updatePose?.(pose.bladePose);
    if(close) bones[spec.names.indexOf('Head')].getWorldPosition(aim);
    else aim.set(0,.98-.24*player.crouchAmount,0);
    const radius=distance*Math.max(1,.82/camera.aspect);
    camera.position.set(Math.sin(angle)*Math.cos(elevation),Math.sin(elevation),-Math.cos(angle)*Math.cos(elevation)).multiplyScalar(radius).add(aim);
    camera.lookAt(aim);
    renderer.render(scene,camera);
  });
}
start().catch(e=>{console.error(e);$('status').textContent=t('Failed to load model.')+' '+e.message;});
