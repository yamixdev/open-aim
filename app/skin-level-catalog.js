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
      try {const s=fs.statSync(path.join(r,dir,look+".pack"));return s.isFile()&&s.size>0;}catch{return false;}
    }));
    return available(data,hasPack);
  } catch{return [];}
}
module.exports={available,installed};
