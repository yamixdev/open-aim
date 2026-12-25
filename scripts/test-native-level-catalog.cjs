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
