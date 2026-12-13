import * as T from '/studio/vendor/three.module.js';
import {buildProp} from './equipment.mjs';
import {skinBinary} from '/aim-viewmodel/skin-files.mjs';
import {applyMeridianChroma,meridianSkin} from '/aim-viewmodel/vandal-runtime.mjs';

const loader=new T.TextureLoader();
export async function texture(path,color=true) {
  const map=await loader.loadAsync(path);
  if (color) map.colorSpace=T.SRGBColorSpace;
  map.flipY=false;
  map.anisotropy=4;
  return map;
}

export async function prop(id,weapon,track,{sharedMaps,loadTexture=texture}={}) {
  const aliases={'half-life-crowbar':'prime-axe-crowbar','damascus-karambit':'champions-2021-karambit',
    'champions-2021-karambit-mvp':'champions-2021-karambit',default:weapon==='melee'?'knife':'phantom'};
  const name=aliases[id]||id, meridian=meridianSkin(name);
  const base='/aim-viewmodel/';
  const [json,blob]=await Promise.all([
    fetch(base+(meridian?.manifest??name)+'.json').then(r=>r.json()),
    fetch(base+skinBinary(name)+'.bin').then(r=>r.arrayBuffer())]);
  const manifest=applyMeridianChroma(json,meridian);
  const maps=sharedMaps||new Map(), materials=[];
  async function surface(spec, fallback) {
    const file=spec.materialMaps?.map||spec.colorMap||fallback;
    if (file && !maps.has(file)) maps.set(file,loadTexture(base+file));
    const map=await maps.get(file);
    if (map) map.wrapS=map.wrapT=T.RepeatWrapping;
    const [r,g,b,a=1]=spec.baseColorFactor||[1,1,1];
    const mat=new T.MeshStandardMaterial({map:map||null,color:new T.Color(r,g,b),
      roughness:.62,side:T.DoubleSide,transparent:a<1,opacity:a});
    materials.push(mat);
    return mat;
  }
  const main=await Promise.all((manifest.skinMaterials||[{}]).map((spec,i)=>
    surface(spec,i===0||spec.baseColorTexture?manifest.gun.texture:null)));
  const silencer=manifest.silencer && await surface({},manifest.silencer.texture);
  const model=buildProp(T,{manifest,blob},track,(key,i)=>
    key==='silencer'?silencer:main[i]||main[0],'katana',true);
  const release=model.dispose;
  model.dispose=()=>{
    release();
    for (const mat of materials) mat.dispose();
    if (!sharedMaps) for (const map of maps.values()) map.then(t=>t.dispose());
  };
  return model;
}
