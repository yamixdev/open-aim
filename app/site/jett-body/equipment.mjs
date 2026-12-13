// The first-person loader has already resolved the selected variant, shared
// binary, and alternate kit. Only borrow its data, never its animated bones.
function region(bone, form) {
  if (bone.startsWith('L:') || bone==='Magazine_Extra') return -1;
  if (bone.startsWith('R:Chain_jnt_') && Number(bone.slice(12))>7) return -1;
  if (bone===(form==='kunai'?'Katana_J':'Kunai_J')) return -1;
  if (bone==='Magazine_Main' || /^Bullet\d*$/.test(bone)) return 1;
  if (['Charging_Handle','Bolt','JiggleBone','Rear_Slide'].includes(bone)) return 2;
  return 0;
}

export function buildProp(T, pack, motion, material, form, textured=false) {
  const {manifest:info,blob}=pack;
  const item=new T.Group(), mag=new T.Group(), slide=new T.Group();
  item.name=info.skin?.id || 'standard';
  item.quaternion.fromArray(info.attach.q).normalize();
  // The melee clip uses reverse grip. Long handles sit above the thumb.
  if (/^(prime-axe|soulstrife|kogitsune|champions-2024-blade)/.test(item.name) ||
      (item.name.startsWith('naru-kami') && form!=='kunai')) item.rotateX(Math.PI);
  item.add(mag,slide);
  const names=info.gun.skeleton.names;
  const zones=names.map(name=>region(name,form));
  const owned=[];
  for (const key of ['gun','magazine','silencer']) {
    if (!info[key] || !info.offsets[key+'.mesh']) continue;
    const [offset,length]=info.offsets[key+'.mesh'];
    const {verts:n,tris}=info[key];
    // Some packed meshes start on a two-byte boundary.
    const data=blob.slice(offset,offset+length);
    const ids=new Uint8Array(data,32*n,4*n);
    const index=new Uint16Array(data,40*n,3*tris);
    const groups=new Map();
    const ranges=textured?info[key].groups:null;
    let cursor=0;
    for (let i=0;i<index.length;i+=3) {
      const a=index[i],b=index[i+1],c=index[i+2];
      const part=key==='magazine'?1:key==='silencer'?0:zones[ids[4*a]];
      if (part<0) continue;
      while (ranges?.[cursor+1]?.start<=i) cursor++;
      const zone=part+3*(ranges?.[cursor]?.materialIndex??0);
      if (!groups.has(zone)) groups.set(zone,[]);
      groups.get(zone).push(a,b,c);
    }
    const attr=(at,size)=>new T.BufferAttribute(new Float32Array(data,at,n*size),size);
    const positions=attr(0,3);
    const normals=textured && attr(n*12,3), uv=textured && attr(n*24,2);
    groups.forEach((indices,i)=>{
      if (!indices.length) return;
      const geo=new T.BufferGeometry();
      geo.setAttribute('position',positions);
      if (textured) {
        geo.setAttribute('normal',normals);
        geo.setAttribute('uv',uv);
      }
      geo.setIndex(indices);
      owned.push(geo);
      const mesh=new T.Mesh(geo,typeof material==='function'?material(key,Math.floor(i/3)):material);
      mesh.castShadow=textured;
      mesh.frustumCulled=false;
      [item,mag,slide][i%3].add(mesh);
    });
  }

  const dropped=mag.clone();
  const q=new T.Quaternion(), pivot=new T.Vector3(), next=new T.Vector3();
  const atRelease=new T.Vector3(), orientation=new T.Quaternion();
  let released=false;
  function sample(group,frame,start) {
    const {keys,frames}=motion, first=Math.floor(frame), t=frame-first;
    const a=first*14+start, b=Math.min(first+1,frames-1)*14+start;
    group.quaternion.fromArray(keys,a+3).slerp(q.fromArray(keys,b+3),t);
    pivot.fromArray(keys,start).applyQuaternion(group.quaternion);
    group.position.fromArray(keys,a).lerp(next.fromArray(keys,b),t).sub(pivot);
  }
  function reset() {
    released=false;
    dropped.removeFromParent();
    mag.visible=true;
    for (const obj of [mag,slide]) {
      obj.position.set(0,0,0);
      obj.quaternion.identity();
    }
  }
  function update(seconds,duration,stage,floor,equipPull=0) {
    if (!motion) return;
    if (seconds==null || seconds<0 || seconds>=duration) {
      if (released || mag.position.lengthSq() || !mag.visible) reset();
      slide.position.set(motion.travel*equipPull,0,0);
      slide.quaternion.identity();
      return;
    }
    const frame=seconds/duration*(motion.frames-1);
    const release=motion.release;
    sample(slide,frame,7);
    if (frame<release) {
      if (released) reset();
      sample(mag,frame,0);
      mag.visible=true;
      return;
    }
    // GNTP reuses its main socket for the replacement. Detach the old
    // mesh once, before the socket jumps back from below the floor.
    if (!released) {
      released=true;
      if (frame<release+3) {
        sample(mag,release,0);
        mag.updateWorldMatrix(true,false);
        mag.matrixWorld.decompose(atRelease,orientation,dropped.scale);
        stage.add(dropped);
      }
    }
    mag.visible=frame>=motion.pickup;
    if (mag.visible) sample(mag,frame,0);
    if (dropped.parent) {
      const t=(frame-release)*duration/(motion.frames-1);
      dropped.position.copy(atRelease);
      dropped.position.y-=1.5*t+4.905*t*t;
      dropped.quaternion.copy(orientation);
      dropped.rotateX(t*2.7);
      if (dropped.position.y<floor+.07 || t>.75) dropped.removeFromParent();
    }
  }
  return {item,mag,slide,dropped,update,reset,dispose(){
    reset();
    item.removeFromParent();
    for (const g of owned) g.dispose();
  }};
}

export function reloadTracks(spec,bytes) {
  const tracks={};
  for (const [mode,{frames,data}] of Object.entries(spec.reload)) {
    const ak=mode==='vandal';
    const keys=new Float32Array(bytes,...data);
    let travel=0;
    for (let i=7;i<keys.length;i+=14) travel=Math.min(travel,keys[i]-keys[7]);
    tracks[mode]={frames,keys,travel,release:ak?10:13,pickup:ak?18:25};
  }
  return tracks;
}
