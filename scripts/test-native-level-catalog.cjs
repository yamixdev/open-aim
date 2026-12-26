const test=require("node:test");
const assert=require("node:assert/strict");
const {available}=require("../app/skin-level-catalog.js");
test("Native level choices are advertised only for installed compatible packs",()=>{
  const document={skins:[{family:"prime-vandal",base:["prime-vandal"],levels:[
    {look:"prime-l1",lookOff:["fireSound","banner"]},{look:"prime-l2",lookOff:["fireClip"]},{}]}]};
  assert.deepEqual(available(document,()=>false),[]);
  assert.deepEqual(available(document,id=>id==="prime-l1"),[
    {family:"prime-vandal",base:["prime-vandal"],levels:[1,3],top:3}]);
  assert.deepEqual(available(document,id=>id==="prime-l2"),[]);
  document.skins[0].levels[0].look="../outside";
  assert.deepEqual(available(document,()=>true),[]);
});

test("Native catalog only exposes installed pack variants and preserves color banner mappings",t=>{
  const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
  const {installedVariants,installed}=require("../app/skin-level-catalog.js");
  const source=path.resolve(__dirname,"../native");
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"native-catalog-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const models=path.join(root,"viewmodels");
  fs.mkdirSync(models);
  const variants=()=>installedVariants(source,[root],root);
  const file=path.join(models,"popmonz-phantom-purple.pack");
  fs.writeFileSync(file,"AIMVALPK");
  assert.deepEqual(variants(),[]);
  const pack=Buffer.alloc(37);
  pack.write("AIMVALPK");pack.writeUInt32LE(1,8);pack.writeBigUInt64LE(1n,20);
  fs.writeFileSync(file,pack);
  const [purple]=variants();
  assert.equal(purple.family,"popmonz-phantom");
  assert.equal(purple.hasPreview,false);
  const registry=require("../native/data/skins/registry.json").skins.filter(s=>s.packOnly);
  assert.equal(registry.length,28);
  const ids=registry.flatMap(s=>s.variants.map(v=>v.id));
  assert.equal(new Set(ids).size,101);
  const levels=require("../native/data/skins/levels.json").skins;
  for(const id of ids)assert.ok(levels.some(row=>row.ids.includes(id)),id);
  for(const id of ids)fs.writeFileSync(path.join(models,id+".pack"),pack);
  assert.equal(variants().length,101);
  assert.deepEqual(installed(root,source),[]);
  fs.writeFileSync(path.join(models,"araxys-vandal-lv2.pack"),pack);
  assert.ok(installed(root,source).some(row=>row.family==="araxys-vandal"));
  pack.writeBigUInt64LE(2n,20);
  fs.writeFileSync(file,pack);
  assert.equal(variants().length,100);
});
