import * as T from '/studio/vendor/three.module.js';
import {createRig,shadeBody} from '/jett-body/body.mjs';
import {reloadTracks} from '/jett-body/equipment.mjs';
import {texture,prop} from '/jett-body/prop.mjs';

// The two bundled Aim Rush GLBs are flat, uncompressed triangle meshes with embedded PNGs.
async function layout(id,scene){
  const bytes=await fetch('/aim-maps/'+id+'.glb').then(r=>r.arrayBuffer());
  const length=new DataView(bytes).getUint32(12,true);
  const doc=JSON.parse(new TextDecoder().decode(new Uint8Array(bytes,20,length)));
  const buffer=i=>28+length+(doc.bufferViews[i].byteOffset||0);
  const attribute=i=>{
    const a=doc.accessors[i],size={VEC2:2,VEC3:3,SCALAR:1}[a.type];
    const Type={5126:Float32Array,5125:Uint32Array,5123:Uint16Array}[a.componentType];
    return new T.BufferAttribute(new Type(bytes,buffer(a.bufferView)+(a.byteOffset||0),size*a.count),size);
  };
  const maps=await Promise.all(doc.images.map(async image=>{
    const i=image.bufferView;
    const url=URL.createObjectURL(new Blob([new Uint8Array(bytes,buffer(i),doc.bufferViews[i].byteLength)],{type:image.mimeType}));
    try{
      const map=await texture(url);
      map.wrapS=map.wrapT=T.RepeatWrapping;
      return map;
    }finally{URL.revokeObjectURL(url);}
  }));
  const materials=doc.materials.map(m=>{
    const p=m.pbrMetallicRoughness,tex=p.baseColorTexture;
    return new T.MeshLambertMaterial({color:new T.Color(...p.baseColorFactor.slice(0,3)),
      map:tex?maps[doc.textures[tex.index].source]:null,side:T.DoubleSide});
  });
  for(const mesh of doc.meshes)for(const p of mesh.primitives){
    // Both exports contain decorative primitives with all-NaN positions.
    const position=attribute(p.attributes.POSITION);
    if(!position.array.every(Number.isFinite))continue;
    const g=new T.BufferGeometry();
    g.setAttribute('position',position);
    if(p.attributes.NORMAL!=null)g.setAttribute('normal',attribute(p.attributes.NORMAL));
    else g.computeVertexNormals();
    if(p.attributes.TEXCOORD_0!=null)g.setAttribute('uv',attribute(p.attributes.TEXCOORD_0));
    if(p.indices!=null)g.setIndex(attribute(p.indices));
    scene.add(new T.Mesh(g,materials[p.material]));
  }
}

function yard(map,scene){
  const edge=new T.LineBasicMaterial({color:0x493d34});
  for(const b of map.blocks){
    const {x,y,z}=b.size;
    const mesh=new T.Mesh(new T.BoxGeometry(x,y,z),new T.MeshLambertMaterial({color:b.color}));
    mesh.position.copy(b.position);
    mesh.rotation.y=b.rotationY;
    if(!b.id.startsWith('arena')&&b.id!=='ground'){
      mesh.add(new T.LineSegments(new T.EdgesGeometry(mesh.geometry),edge));
      const trim=new T.MeshLambertMaterial({color:0x554d49});
      for(const height of [-1,1]){
        const band=new T.Mesh(new T.BoxGeometry(x+.02,.11,z+.02),trim);
        band.position.y=height*(y/2-.15);
        mesh.add(band);
      }
    }
    scene.add(mesh);
  }
  const lines=new T.GridHelper(40,20,0xa39e92,0xa39e92);
  lines.position.y=.002;
  scene.add(lines);
}

// A distant prop occupies only a fraction of the screen. Decode at a smaller
// size before uploading, while retaining full detail on the first-person model.
async function propTexture(url){
  const blob=await fetch(url).then(r=>r.blob());
  const image=await createImageBitmap(blob,{resizeWidth:512,resizeQuality:'medium',premultiplyAlpha:'none'});
  const map=new T.Texture(image);
  map.colorSpace=T.SRGBColorSpace;
  map.flipY=false;
  map.needsUpdate=true;
  map.addEventListener('dispose',()=>image.close());
  return map;
}

async function characters(scene,count,renderer,botMaps){
  const root='/jett-body/';
  const [spec,bytes,base,hair,eyes]=await Promise.all([
    fetch(root+'body.json').then(r=>r.json()),fetch(root+'body.bin').then(r=>r.arrayBuffer()),
    texture(root+'DF.webp'),texture(root+'Hair_DF.webp'),texture(root+'eyes.png')]);
  const tracks=reloadTracks(spec,bytes);
  const body=new T.MeshStandardMaterial({map:base,roughness:.88});
  body.onBeforeCompile=shadeBody;
  const materials=[body,new T.MeshLambertMaterial({map:hair}),new T.MeshBasicMaterial({map:eyes,transparent:true})];
  return Array.from({length:count},(_,index)=>{
    const {mesh,skel,animate,bones}=createRig(spec,bytes);
    const model=new T.SkinnedMesh(mesh,materials);
    model.bind(skel,new T.Matrix4());
    model.frustumCulled=false;
    const hand=bones[spec.names.indexOf('R_WeaponPoint')];
    const group=new T.Group();
    group.add(bones[0],model);group.scale.setScalar(.01);
    group.rotation.x=-Math.PI/2;
    scene.add(group);
    const equipped=new Map(),wanted=new Map();
    let closed=false;
    async function set(weapon,id){
      if(wanted.get(weapon)===id)return;
      wanted.set(weapon,id);
      const next=await prop(id,weapon,tracks[weapon],{sharedMaps:index>=2?botMaps:null,loadTexture:propTexture});
      if(closed||wanted.get(weapon)!==id){next.dispose();return;}
      const textures=new Set();
      next.item.traverse(o=>{if(o.material?.map)textures.add(o.material.map);});
      for(const texture of textures)renderer.initTexture(texture);
      equipped.get(weapon)?.dispose();
      equipped.set(weapon,next);
      next.item.visible=false;
      hand.add(next.item);
    }
    return {
      equip(p){return Promise.all([set(p.weapon,p.skin),set('melee',p.melee)]);},
      update(p,weapon,time,visible){
        group.visible=visible&&p.hp>0;
        if(!group.visible)return;
        group.position.set(p.x,p.y,p.z);
        const state={weapon,walk:Math.hypot(p.vx,p.vz)<3.1};
        if(p.reload)state.reload=2.5+time-p.reload/128;
        if(p.shot>0){
          if(p.knife)state.hit={at:p.shot/128,heavy:false,combo:0};
          else state.shot=p.shot/128;
        }
        const pose=animate({velocity:{x:p.vx,y:p.vz},grounded:!p.y,crouchAmount:p.low},time,p,state);
        group.rotation.set(-Math.PI/2,pose.yaw+Math.PI/2,0,'YXZ');
        for(const [key,model] of equipped){
          model.item.visible=key===weapon;
          if(model.item.visible)model.update(state.reload,2.5,scene,0,pose.equipPull);
        }
      },
      dispose(){closed=true;skel.dispose();for(const m of equipped.values())m.dispose();}
    };
  });
}
export async function world(renderer,id,map,count){
  const scene=new T.Scene(),camera=new T.PerspectiveCamera(70,1,.025,120);
  scene.background=new T.Color(0xa6c0d0);
  const sun=new T.DirectionalLight(0xfff1de,1.65);
  sun.position.set(6,14,-4);
  scene.add(sun,new T.HemisphereLight(0xe4f6ff,0xffe6d9,1.75));
  const botMaps=new Map();
  const [models]=await Promise.all([characters(scene,count,renderer,botMaps),id==='boxyard'?yard(map,scene):layout(id,scene)]);
  const planes=new T.Frustum(),vp=new T.Matrix4(),bounds=new T.Sphere(new T.Vector3(),1.7);
  function cull(){
    camera.updateMatrixWorld();
    planes.setFromProjectionMatrix(vp.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse));
  }
  function visible(p){
    bounds.center.set(p.x,p.y+.9,p.z);
    return planes.intersectsSphere(bounds);
  }
  return {scene,camera,models,cull,visible,dispose(){
    for(const model of models)model.dispose();
    for(const map of botMaps.values())map.then(t=>t.dispose());
    const materials=new Set();
    scene.traverse(o=>{
      o.geometry?.dispose();
      for(const m of [].concat(o.material||[]))materials.add(m);
    });
    for(const m of materials){m.map?.dispose();m.dispose();}
  }};
}
