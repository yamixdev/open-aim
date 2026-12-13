import * as T from '/studio/vendor/three.module.js';
import {buildProp, reloadTracks} from './equipment.mjs';
import {firstPerson} from './first-person.mjs';
import {createMotion} from './motion.mjs';
import {createBlades} from './blades.mjs';

const root = '/jett-body/';
const supported = new Set(['classic','shorty','frenzy','ghost','sheriff','stinger','spectre',
  'bucky','judge','bulldog','guardian','vandal','phantom','marshal','outlaw','operator',
  'ares','odin','melee']);
async function asset(url, type) {
  const response = await fetch(url);
  if (!response.ok) throw Error(url+' '+response.status);
  return response[type]();
}

function geometry(spec, bytes, full) {
  const g = new T.BufferGeometry();
  const attr = (name, field, width, Type=Float32Array, normalized=false) =>
    g.setAttribute(name,new T.BufferAttribute(new Type(bytes,...spec[field]),width,normalized));
  attr('position','positions',3);
  attr('normal','normals',3);
  attr('uv','uv',2);
  attr('skinIndex','joints',4,Uint8Array);
  attr('skinWeight','weights',4,Uint8Array,true);
  g.setIndex(new T.BufferAttribute(new Uint16Array(bytes,...(full?spec.full:spec.local)),1));
  if (full) {
    let offset=0;
    spec.groups.forEach((count,index)=>{
      g.addGroup(offset,count*3,index===3?0:index);
      offset+=count*3;
    });
  }
  return g;
}

// The world uses a cached static shadow map. Project one animated silhouette
// separately, without invalidating the entire map or drawing viewmodel arms.
function createShadow(world, stage, rig, bones) {
  const size=4.4, half=size/2;
  const target=new T.WebGLRenderTarget(512,512,{depthBuffer:false,format:T.RedFormat,
    generateMipmaps:true,minFilter:T.LinearMipmapLinearFilter});
  const sun=new T.OrthographicCamera(-half,half,half,-half,.1,18);
  sun.rotation.x=-Math.PI/2;
  const mat=new T.MeshBasicMaterial({map:target.texture,color:0x101421,transparent:true,
    depthWrite:false,polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-2});
  const feet=['L','R'].map(side=>({
    heel:bones.find(b=>b.name===side+'_Foot'),toe:bones.find(b=>b.name===side+'_Toe'),
    contact:new T.Vector3()
  }));
  const anchor=new T.Vector3();
  mat.onBeforeCompile=shader=>{
    shader.uniforms.contactL={value:feet[0].contact};
    shader.uniforms.contactR={value:feet[1].contact};
    shader.uniforms.anchor={value:anchor};
    shader.fragmentShader=`
      uniform vec3 contactL, contactR, anchor;
      float contact(vec2 p, vec3 foot) {
        vec2 d = (p-foot.xy)*4.6;
        float a = max(0.,1.-dot(d,d));
        return foot.z*a*a;
      }
    `+shader.fragmentShader.replace('#include <map_fragment>',`
      vec2 p = (vMapUv-.5)*${size};
      float spread = smoothstep(.08,1.55,length(p-anchor.xy)+anchor.z);
      float mask = textureLod(map,vMapUv,.35+1.12*spread).r;
      float ao = contact(p,contactL)+contact(p,contactR);
      diffuseColor.a *= mask*(1.-.19*spread)+ao*.72;
    `);
  };
  const plane=new T.Mesh(new T.PlaneGeometry(size,size),mat);
  plane.rotation.x=-Math.PI/2;
  plane.name='Jett ground shadow';
  plane.frustumCulled=false;
  world.add(plane);
  const color=new T.Color(), lightDir=new T.Vector3(), shear=new T.Matrix4();
  let light, floor, prev, lastDraw, nextLightCheck=-Infinity;
  const orientation=new T.Quaternion();
  const points=['L_Hand','R_Hand','Head'].map(name=>({
    bone:bones.find(b=>b.name===name),last:new T.Vector3(),now:new T.Vector3()
  }));
  function draw(renderer,time,player,position) {
    if (time<prev || time-prev>.4) { lastDraw=undefined; nextLightCheck=-Infinity; floor=null; }
    if (player.grounded || floor==null || position.y<floor) floor=position.y;
    if (plane.parent!==world) world.add(plane);
    prev=time;
    const elevation=Math.max(0,position.y-floor);
    plane.visible=renderer.shadowMap.enabled;
    if (!plane.visible) return;
    if ((!light && time>=nextLightCheck) || (light && (!light.parent || (light.parent!==world && !light.parent.parent)))) {
      light=null;
      nextLightCheck=time+1;
      world.traverse(o=>{if(o.isDirectionalLight && o.castShadow) light=o;});
    }
    if (light) lightDir.subVectors(light.position,light.target.position).normalize();
    else lightDir.set(-.42,.84,.35);
    const k=1/Math.max(.5,lightDir.y);
    const sx=-lightDir.x*k, sz=-lightDir.z*k;
    const x=position.x+sx*(elevation+.9), z=position.z+sz*(elevation+.9);
    plane.position.set(x,floor+.008,z);
    mat.opacity=.36/(1+elevation*.25);
    anchor.set(position.x-x,z-position.z,elevation);
    for (const {heel,toe,contact} of feet) {
      const a=heel.matrixWorld.elements, b=toe.matrixWorld.elements;
      contact.set((a[12]+b[12])*.5-x,z-(a[14]+b[14])*.5,
        Math.max(0,Math.min(1,1-(b[13]-floor-.055)*6)));
    }
    let moving=!player.grounded || Math.abs(player.velocity.x)+Math.abs(player.velocity.y)>.05;
    for (const {bone,last,now} of points) {
      now.setFromMatrixPosition(bone.matrixWorld).sub(position);
      if (last.distanceToSquared(now)>.0001) moving=true;
    }
    const rate=moving || Math.abs(orientation.dot(rig.quaternion))<.99999 ? 90 : 48;
    if (time>=lastDraw && time-lastDraw<1/rate) return;
    lastDraw=time;
    for (const {last,now} of points) last.copy(now);
    orientation.copy(rig.quaternion);
    sun.position.set(x,floor+9+elevation,z);
    // In this top-down view the ground is at z=-height. Shear along sunlight.
    const height=9+elevation;
    shear.set(1,0,sx,height*sx, 0,1,-sz,-height*sz, 0,0,1,0, 0,0,0,1);
    sun.updateProjectionMatrix();
    sun.projectionMatrix.multiply(shear);
    sun.projectionMatrixInverse.copy(sun.projectionMatrix).invert();
    const old=renderer.getRenderTarget(), alpha=renderer.getClearAlpha(), auto=renderer.autoClear;
    const pending=renderer.shadowMap.needsUpdate;
    renderer.getClearColor(color);
    try {
      renderer.shadowMap.needsUpdate=false;
      renderer.setRenderTarget(target);
      renderer.setClearColor(0,0);
      renderer.autoClear=true;
      renderer.render(stage,sun);
    } finally {
      renderer.shadowMap.needsUpdate=pending;
      renderer.setRenderTarget(old);
      renderer.setClearColor(color,alpha);
      renderer.autoClear=auto;
    }
  }
  return {draw,plane,invalidate(){lastDraw=undefined;},dispose(){
    plane.removeFromParent();plane.geometry.dispose();mat.dispose();target.dispose();
  }};
}

// MRAE blue holds baked occlusion. Reuse the roughness texture lookup.
export function shadeBody(shader) {
  shader.fragmentShader=shader.fragmentShader.replace('#include <roughnessmap_fragment>',`
    #include <roughnessmap_fragment>
    #ifdef USE_ROUGHNESSMAP
      diffuseColor.rgb *= mix(.72,1.,texelRoughness.b);
      roughnessFactor = max(.78,roughnessFactor);
    #endif
  `).replace('#include <transmission_fragment>',`
    #include <transmission_fragment>
    totalSpecular *= .12;
  `);
}

function createWind(spec, bytes, textures) {
  const g=new T.BufferGeometry();
  g.setAttribute('position',new T.BufferAttribute(new Float32Array(bytes,...spec.positions),3));
  g.setAttribute('uv',new T.BufferAttribute(new Float32Array(bytes,...spec.uv),2));
  g.setIndex(new T.BufferAttribute(new Uint16Array(bytes,...spec.index),1));
  const map=textures.wind, alphaMap=textures.blur;
  map.wrapS=map.wrapT=alphaMap.wrapS=alphaMap.wrapT=T.RepeatWrapping;
  const material=new T.MeshBasicMaterial({map,alphaMap,color:0x97eaff,transparent:true,
    blending:T.AdditiveBlending,side:T.DoubleSide,depthWrite:false,toneMapped:false});
  material.forceSinglePass=true;
  const wind=new T.Mesh(g,material);
  wind.scale.set(.021,.021,.015);
  wind.rotation.order='YXZ';
  wind.rotation.x=-Math.PI/2;
  wind.name='Wushu wind';
  return wind;
}

export function createRig(spec,bytes,withLocal=false) {
  const bind=new Float32Array(bytes,...spec.bind);
  const bones=spec.names.map((name,i)=>{
    const bone=new T.Bone();
    bone.name=name;
    bone.position.fromArray(bind,7*i);
    bone.quaternion.fromArray(bind,7*i+3);
    return bone;
  });
  spec.parents.forEach((id,i)=>{if(id>=0) bones[id].add(bones[i]);});
  bones[0].updateMatrixWorld(true);
  const skel=new T.Skeleton(bones);
  let dashBones, dashSkeleton;
  if (withLocal) {
    dashBones=bones.map(b=>b.clone(false));
    spec.parents.forEach((id,i)=>{if(id>=0) dashBones[id].add(dashBones[i]);});
    dashSkeleton=new T.Skeleton(dashBones,skel.boneInverses);
  }
  const animate=createMotion(spec,bytes,bones,T,dashBones);
  return {bones,skel,animate,dashSkeleton,mesh:geometry(spec,bytes,true)};
}

export async function createBody(world, equipment) {
  const [spec,bytes]=await Promise.all([asset(root+'body.json','json'),asset(root+'body.bin','arrayBuffer')]);
  const textures={};
  function releaseMaps() {
    for (const texture of Object.values(textures)) {
      texture.image.close();
      texture.dispose();
    }
  }
  const sources={albedo:'DF.webp',normal:'NM.webp',packed:'MRAE.webp',wind:'wind_wrap.png',blur:'wind_wrap_blur.png'};
  const loaded=await Promise.allSettled(Object.entries(sources).map(async ([name,file])=>{
    const bitmap=await createImageBitmap(await asset(root+file,'blob'),{premultiplyAlpha:'none',colorSpaceConversion:'none'});
    const map=textures[name]=new T.Texture(bitmap);
    map.flipY=false;
    if (name==='albedo') map.colorSpace=T.SRGBColorSpace;
    map.needsUpdate=true;
  }));
  const failed=loaded.find(result=>result.status==='rejected');
  if (failed) { releaseMaps(); throw failed.reason; }

  const {bones,skel,animate,mesh,dashSkeleton}=createRig(spec,bytes,true);
  const stage=new T.Scene(), rig=new T.Group();
  stage.add(rig);
  rig.add(bones[0]);
  const silhouette=new T.MeshBasicMaterial({side:T.DoubleSide,depthWrite:false});
  const full=new T.SkinnedMesh(mesh,silhouette);
  full.bind(skel,new T.Matrix4());
  full.frustumCulled=false;
  rig.add(full);

  const material=new T.MeshStandardMaterial({map:textures.albedo,normalMap:textures.normal,
    normalScale:new T.Vector2(.65,-.65),roughnessMap:textures.packed,roughness:1,
    emissiveMap:textures.albedo,emissive:0xffffff,emissiveIntensity:.18});
  // Keep the upper chest behind the near plane in the local pass only.
  // The actual skeleton, foot contacts and shadow retain the authored pose.
  const direction=new T.Vector3(), eye=new T.Vector3(), pullback={value:0};
  const room=new T.Vector4(2,2,2,2), probe=new T.Vector3(Infinity,0,0);
  material.onBeforeCompile=shader=>{
    shadeBody(shader);
    shader.uniforms.viewForward={value:direction};
    shader.uniforms.eyePos={value:eye};
    shader.uniforms.bodyDistance=pullback;
    shader.uniforms.bodyRoom={value:room};
    shader.vertexShader='uniform vec3 viewForward; uniform vec3 eyePos; uniform float bodyDistance; uniform vec4 bodyRoom;\n'+shader.vertexShader.replace('#include <project_vertex>', `
      vec4 mvPosition = modelMatrix * vec4(transformed, 1.);
      float below = eyePos.y - mvPosition.y;
      float push = 1.0 - smoothstep(.11,.83,below);
      mvPosition.xyz -= viewForward * (.61 * push);
      mvPosition = viewMatrix * mvPosition;
      // Move only the apparent viewpoint on the local body. Preserve
      // world depth so the feet don't sink into the ground.
      mvPosition.xy *= max(.1,-mvPosition.z)/(max(.1,-mvPosition.z)+bodyDistance);
      // Pull the whole mesh along the view rays. This changes only depth,
      // keeping the projected ankles, knees and hips in the original pose.
      float clearance=min(min(bodyRoom.x,bodyRoom.y),min(bodyRoom.z,bodyRoom.w));
      mvPosition.xyz *= clamp((clearance-.025)/.88,.18,1.);
      gl_Position = projectionMatrix * mvPosition;
      // Use bind height (cm), not animated Y. Even at wide FOV the
      // open shoulder boundary must stay below the bottom of the frame.
      float torso = smoothstep(110.,151.,position.z);
      gl_Position.y -= torso * max(0.,gl_Position.y+1.4*gl_Position.w);
      gl_Position.x *= 1.+.65*torso;
    `);
  };
  const local=new T.SkinnedMesh(geometry(spec,bytes,false),material);
  local.name='Wushu 1P torso and legs';
  local.bind(skel,new T.Matrix4());
  local.frustumCulled=false;
  local.receiveShadow=true;
  local.matrixAutoUpdate=false;
  const wind=createWind(spec.wind,bytes,textures);
  const shadow=createShadow(world,stage,rig,bones);
  const items=new Map(), attachment=bones[spec.names.indexOf('R_WeaponPoint')];
  const tracks=reloadTracks(spec,bytes);
  let disposed=false, active, prop;
  function selectItem(key,pack) {
    // Pack identity changes on a skin swap even when the slot stays the same.
    const usePack=pack && (key==='vandal'||key==='phantom'||key==='melee');
    const form=key==='melee' && globalThis.__aimNaru?.form==='kunai'?'kunai':'katana';
    const id=usePack ? (form==='kunai'?pack.manifest:pack) : key;
    if (id===active) return;
    if (prop) { prop.reset?.(); prop.item.visible=false; }
    active=id;
    prop=items.get(id);
    shadow.invalidate();
    if (prop) { prop.item.visible=true; return; }
    if (!key || items.has(id)) return;
    if (key==='bladestorm') {
      prop=createBlades(T,spec.blades,bytes,silhouette);
      attachment.add(prop.item);
      items.set(id,prop);
      return;
    }
    if (usePack) {
      try {
        prop=buildProp(T,pack,tracks[key],silhouette,form);
        attachment.add(prop.item);
        items.set(id,prop);
        return;
      } catch (e) { console.warn('Jett skin attachment',e); }
    }
    if (key==='melee') return;
    items.set(id,null);
    equipment(key).then(pack=>{
      if (!pack || disposed) return;
      const item=new T.Group();
      for (const part of pack.parts) item.add(new T.Mesh(part.geometry,silhouette));
      item.position.fromArray(pack.attach.t);
      item.quaternion.fromArray(pack.attach.q);
      // The bot renderer uses Unreal Y, while ActorX has already mirrored Y.
      item.position.y*=-1;
      item.quaternion.x*=-1;
      item.quaternion.z*=-1;
      item.scale.y=-1;
      item.visible=id===active;
      attachment.add(item);
      const entry={item};
      if (item.visible) prop=entry;
      shadow.invalidate();
      items.set(id,entry);
    }).catch(e=>{items.delete(id);console.warn('Jett shadow attachment',e);});
  }
  const forward=new T.Vector3();
  const look={yaw:0,pitch:0};
  function update(view, p, time, state) {
    const {camera,renderer}=view;
    camera.getWorldDirection(forward);
    look.yaw=Math.atan2(-forward.x,-forward.z);
    look.pitch=Math.asin(Math.max(-1,Math.min(1,forward.y)));
    eye.copy(camera.position);
    if (state.clearance && probe.distanceToSquared(p.position)>.000225) {
      probe.copy(p.position);
      room.set(state.clearance(probe,-1,0),state.clearance(probe,0,-1),
        state.clearance(probe,1,0),state.clearance(probe,0,1));
    }
    pullback.value=firstPerson.distance*.01;
    direction.set(-Math.sin(look.yaw),0,-Math.cos(look.yaw));
    const pose=animate(p,time,look,state);
    selectItem(pose.wind>0?null:pose.bladePose?'bladestorm':supported.has(state.weapon)?state.weapon:null,state.pack);
    if (pose.bladePose) prop?.updatePose?.(pose.bladePose);
    rig.rotation.set(-Math.PI/2,pose.yaw+Math.PI/2,0,'YXZ');
    rig.scale.setScalar(.01);
    const offset=.145;
    rig.position.set(camera.position.x+Math.sin(pose.yaw)*offset,
      p.position.y,camera.position.z+Math.cos(pose.yaw)*offset);
    prop?.update?.(state.reload,state.reloadDuration||2.5,stage,p.position.y,pose.equipPull);
    stage.updateMatrixWorld(true);
    local.matrix.copy(rig.matrixWorld);
    local.matrixWorldNeedsUpdate=true;
    local.visible=forward.y<-.05;
    local.skeleton=pose.dashWeight>0 ? dashSkeleton : skel;
    if (local.visible && local.skeleton===dashSkeleton) {
      const root=dashSkeleton.bones[0];
      root.updateMatrixWorld(true);
      for (const bone of dashSkeleton.bones) bone.matrixWorld.premultiply(rig.matrixWorld);
    }
    wind.visible=pose.wind>0;
    if (wind.visible) {
      wind.position.copy(rig.position);
      wind.position.y+=.36;
      wind.rotation.y=time*6;
      textures.wind.offset.x=time*.7;
      wind.material.opacity=.6*pose.wind;
    }
    shadow.draw(renderer,time,p,rig.position);
  }
  function hide() {
    probe.x=Infinity;
    prop?.reset?.();
    shadow.invalidate();
    local.visible=wind.visible=shadow.plane.visible=false;
  }
  hide();
  world.add(local,wind);
  return {update,hide,stage,local,full,rig,bones,dispose(){
    disposed=true;
    shadow.dispose();
    for (const obj of [local,wind,full]) {
      obj.removeFromParent();
      obj.geometry.dispose();
      obj.material.dispose();
    }
    skel.dispose();
    dashSkeleton.dispose();
    for (const entry of items.values()) entry?.dispose?.();
    items.clear();
    releaseMaps();
  }};
}

export function jettDisplay(view, equipment) {
  let loading, body, closed=false, retryAfter=0;
  function fail(e) {
    retryAfter=performance.now()+(body?100:3000);
    if (!body) loading=null;
    body?.hide();
    console.warn('Jett body unavailable',e);
  }
  return {
    frame(visible,player,time,state) {
      if (closed || performance.now()<retryAfter) return;
      const agent=globalThis.__aimScenarioAgent ?? globalThis.localStorage?.getItem('aim-agent') ?? 'jett';
      const model=globalThis.__aimPlayerModel || globalThis.localStorage?.getItem('es-player-model') || 'jett';
      if (!visible || agent!=='jett' || model!=='jett') { body?.hide(); return; }
      if (!loading) loading=createBody(view.scene,equipment).then(b=>{
        if (closed) b.dispose(); else body=b;
      }).catch(fail);
      if (body) try { body.update(view,player,time,state); } catch (e) { fail(e); }
    },
    dispose() { closed=true;body?.dispose(); }
  };
}
