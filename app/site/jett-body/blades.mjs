// Both meshes keep the same longitudinal X axis in the bind pose.
export function shadeBlade(material) {
  const compile=material.onBeforeCompile;
  material.onBeforeCompile=function(shader,renderer) {
    compile.call(this,shader,renderer);
    shader.vertexShader='varying float bladeEdge;\n'+shader.vertexShader.replace(
      '#include <begin_vertex>', '#include <begin_vertex>\n bladeEdge=smoothstep(-1.,7.,position.x);');
    shader.fragmentShader='varying float bladeEdge;\n'+shader.fragmentShader.replace(
      '#include <emissivemap_fragment>',`
        #include <emissivemap_fragment>
        float rim = 1.-abs(dot(normal,normalize(vViewPosition)));
        totalEmissiveRadiance += diffuseColor.rgb*.24 +
          vec3(.16,.76,.9)*bladeEdge*(.045+.78*rim*rim);
      `);
  };
}

// Run the two FP tracks on one normalized clock. They can have different
// frame counts (especially the landing). Throws and equipment overlay this.
export function bladeLocomotion(clip,arms,markers,capture,blend) {
  const clips={};
  for (const key of ['Idle','Walk','Run','Jump','Jumpland']) {
    const loop=key==='Jump'||key==='Jumpland'?'once':'loop';
    clips[key]=[clip('armsX'+key,loop),clip(key==='Idle'?'gunIdle':'gunX'+key,loop)];
  }
  const buffer=bones=>new Float32Array(bones.length*10);
  const a=buffer(arms),b=buffer(markers),fromA=buffer(arms),fromB=buffer(markers);
  let mode,at,last,transition;
  return state=>{
    const time=state.seconds;
    if (time<last || time-last>.4) mode=null;
    const landing=mode==='Jump'||(mode==='Jumpland' && time-at<clips.Jumpland[0].duration);
    const next=state.grounded===false?'Jump':landing?'Jumpland':
      state.speed>.22?(state.gait==='walk'?'Walk':'Run'):'Idle';
    if (mode!==next) {
      transition=!!mode;
      if (mode) { fromA.set(a);fromB.set(b); }
      at=time;
      mode=next;
    }
    const [arm,knife]=clips[mode], age=time-at;
    arm.sample(age,arms);
    knife.sample(age*knife.duration/arm.duration,markers);
    if (transition && age<.105) {
      const t=age/.105,weight=1-t*t*(3-2*t);
      blend(arms,fromA,weight);
      blend(markers,fromB,weight);
    }
    capture(arms,a);
    capture(markers,b);
    last=time;
  };
}

export function createBlades(T,spec,bytes,material) {
  const geometry=new T.BufferGeometry();
  for (const [name,key,size] of [['position','positions',3],['normal','normals',3],['uv','uv',2]])
    geometry.setAttribute(name,new T.BufferAttribute(new Float32Array(bytes,...spec[key]),size));
  geometry.setIndex(new T.BufferAttribute(new Uint16Array(bytes,...spec.index),1));
  const item=new T.Group();
  item.name='Blade Storm';
  for(let i=1;i<=5;i++){
    const blade=new T.Mesh(geometry,material);
    blade.name='Knife'+i;
    blade.castShadow=true;
    item.add(blade);
  }
  const tracks={};
  for(const [name,clip] of Object.entries(spec.clips))
    tracks[name]={...clip,keys:new Float32Array(bytes,...clip.data)};
  const q=new T.Quaternion(),p=new T.Vector3();
  function sample(blade,index,clip,phase,weight) {
    const f=Math.min(1,Math.max(0,phase))*(clip.frames-1), i=Math.floor(f);
    const a=7*(i*5+index),b=7*(Math.min(clip.frames-1,i+1)*5+index);
    const keys=clip.keys;
    p.set(keys[a]+(keys[b]-keys[a])*(f-i),keys[a+1]+(keys[b+1]-keys[a+1])*(f-i),
      keys[a+2]+(keys[b+2]-keys[a+2])*(f-i));
    blade.position.lerp(p,weight);
    q.fromArray(keys,a+3).slerp(end.fromArray(keys,b+3),f-i);
    blade.quaternion.slerp(q,weight);
  }
  const end=new T.Quaternion();
  return {item,updatePose({time,equip,quick,count}){
    const clip=quick?tracks.QuickEquip:tracks.Equip;
    const phase=equip/clip.duration;
    for (let i=0;i<5;i++) {
      const blade=item.children[i];
      blade.visible=i<count;
      if (!blade.visible) continue;
      sample(blade,i,tracks.Idle,(time%tracks.Idle.duration)/tracks.Idle.duration,1);
      if (phase>=0 && phase<1) sample(blade,i,clip,phase,Math.min(1,(1-phase)*10));
    }
  },dispose(){item.removeFromParent();geometry.dispose();}};
}
