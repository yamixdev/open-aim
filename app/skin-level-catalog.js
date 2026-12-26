"use strict";
const fs = require("node:fs"), path = require("node:path");
const id = v => typeof v === "string" && /^[a-z0-9_-]{1,64}$/.test(v);
const supported = new Set(["banner","finisher","equipSound","reloadSound","inspectSound","fireSound",
  "equipFx","reloadFx","inspectFx","fireFx"]);
function available(document, hasPack) {
  if (!Array.isArray(document?.skins)) return [];
  const result = [];
  for (const skin of document.skins) {
    if (!id(skin.family) || !Array.isArray(skin.base) || !skin.base.every(id) ||
        !Array.isArray(skin.levels) || skin.levels.length < 2 || skin.levels.length > 9) continue;
    const top = skin.levels.length;
    const levels = skin.levels.flatMap((level,i) => {
      if (i===top-1) return [top];
      const off = level.lookOff || [], rows = level.lookRows || {};
      return id(level.look) && Array.isArray(off) && off.every(p=>supported.has(p)) &&
        Object.keys(rows).length===0 && hasPack(level.look) ? [i+1] : [];
    });
    if (levels.length>1) result.push({family:skin.family,base:skin.base,levels,top});
  }
  return result;
}
function installed(root, dataRoot=root, extraRoots=[]) {
  try {
    const data=JSON.parse(fs.readFileSync(path.join(dataRoot,"data/skins/levels.json"),"utf8"));
    const roots=[root,dataRoot,path.join(root,"assets-local"),...extraRoots].filter(Boolean);
    const hasPack=look=>roots.some(r=>["content/aim-viewmodel","content/viewmodels","viewmodels"].some(dir=>{
      return presentPack(path.join(r,dir,look+".pack"));
    }));
    return available(data,hasPack);
  } catch{return [];}
}
// Read only the fixed header here. The native loader checks the checksum before use.
function presentPack(file) {
  let fd;
  try {
    fd=fs.openSync(file,"r");
    const stat=fs.fstatSync(fd), header=Buffer.alloc(36);
    return stat.isFile() && stat.size>36 && fs.readSync(fd,header,0,36,0)===36 &&
      header.toString("latin1",0,8)==="AIMVALPK" && header.readUInt32LE(8)===1 &&
      header.readBigUInt64LE(20)===BigInt(stat.size-36);
  } catch {return false;}
  finally {if(fd!==undefined)fs.closeSync(fd);}
}

function installedVariants(dataRoot, contentRoots, site) {
  let registry;
  try {registry=JSON.parse(fs.readFileSync(path.join(dataRoot,"data/skins/registry.json"),"utf8"));}
  catch {return [];}
  const result=[], seen=new Set();
  const label=s=>typeof s==="string" && s.length>0 && s.length<=96 && !/[<>"&]/.test(s);
  for(const entry of Array.isArray(registry?.skins)?registry.skins:[]) {
    if(entry?.packOnly!==true || !id(entry.family) || !id(entry.weapon) ||
       !label(entry.name) || !Array.isArray(entry.variants))continue;
    for(const v of entry.variants) {
      if(!id(v?.id) || seen.has(v.id) || !label(v.label) || !/^#[0-9a-f]{6}$/i.test(v.swatch))continue;
      if(!contentRoots.some(root=>root && presentPack(path.join(root,"viewmodels",v.id+".pack"))))continue;
      seen.add(v.id);
      result.push({weapon:entry.weapon,family:entry.family,name:entry.name,id:v.id,variant:v.label,
        swatch:v.swatch,hasPreview:fs.existsSync(path.join(site,"aim-ui/collection",entry.weapon+"--"+v.id+".png"))});
    }
  }
  return result;
}
module.exports={available,installed,installedVariants};
