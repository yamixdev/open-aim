const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const site = path.resolve(__dirname, '../app/site');
const rig = require('../app/site/jett-body/body.json');
const file = fs.readFileSync(path.join(site, 'jett-body/body.bin'));
const bytes = file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength);
const array = (key, Type=Float32Array) => new Type(bytes, ...rig[key]);

test('Wushu hands use the game rig and normalized byte weights', () => {
  const arms = require('../app/site/aim-viewmodel/jett-player-arms.json').arms;
  const data = fs.readFileSync(path.join(site, 'aim-viewmodel/jett-player-arms.bin'));
  assert.ok(fs.existsSync(path.join(site, 'aim-viewmodel', arms.texture)));
  for (const pack of ['phantom','kuronami-jettview','xenohunter-knife']) {
    assert.deepEqual(arms.skeleton,require('../app/site/aim-viewmodel/'+pack+'.json').arms.skeleton);
  }
  assert.equal(data.length,arms.verts*40+arms.tris*6);
  for (let i=0;i<arms.verts;i++) {
    let sum=0;
    for (let j=0;j<4;j++) {
      assert.ok(data[arms.verts*32+4*i+j]<arms.skeleton.names.length);
      sum+=data[arms.verts*36+4*i+j];
    }
    assert.equal(sum,255);
  }
});

test('local index excludes head and arms, full shadow still has both', () => {
  const ids=array('joints',Uint8Array), weights=array('weights',Uint8Array);
  function regions(key) {
    const found=new Set();
    for (const v of array(key,Uint16Array)) {
      let i=ids[v*4];
      assert.ok(weights[v*4]>0);
      while (i>=0) { found.add(rig.names[i]); i=rig.parents[i]; }
    }
    return found;
  }
  const visible=regions('local'), full=regions('full');
  for (const region of ['Head','Neck','R_Hand','L_Hand','L_Shoulder','R_Shoulder']) {
    assert.ok(full.has(region));
    assert.ok(!visible.has(region));
  }
  for (const region of ['Spine1','Pelvis','L_Knee','R_Knee','L_Foot','R_Foot']) assert.ok(visible.has(region));
});

test('face poses exclusively own eyelids, eyes and mouth, including non-unit lip scales', () => {
  const face=rig.clips['face.Idle'].bones;
  for (const [key,clip] of Object.entries(rig.clips)) {
    const facial=key.startsWith('face.');
    const data=new Float32Array(bytes,...clip.data);
    assert.equal(data.length, clip.frames*clip.bones.length*(facial?10:7),key);
    assert.ok(clip.duration>0 && data.every(Number.isFinite),key);
    if (facial) assert.deepEqual(clip.bones,face);
    else assert.ok(!clip.bones.some(id=>face.includes(id)),key);
  }
  assert.ok(face.includes(rig.names.indexOf('L_Eyeball')));
  const i=face.indexOf(rig.names.indexOf('Mouth_Top'));
  assert.ok(new Float32Array(bytes,...rig.clips['face.Idle'].data)[10*i+7]>1.2);
});

test('pose stays finite across movement, actions, crouch, ability and timeline resets', async () => {
  const T=await import('../app/studio/vendor/three.core.js');
  const {createMotion}=await import('../app/site/jett-body/motion.mjs');
  const bind=array('bind'), bones=rig.names.map((name,i)=>{
    const bone=new T.Bone();
    bone.position.fromArray(bind,7*i);
    bone.quaternion.fromArray(bind,7*i+3);
    return bone;
  });
  const pose=createMotion(rig,bytes,bones,T), look={yaw:0,pitch:0};
  const p={velocity:{x:0,y:0},grounded:true,crouchAmount:0};
  const state={weapon:'vandal',walk:false};
  const bone=name=>bones[rig.names.indexOf(name)];
  pose(p,0,look,state);
  const height=bone('Splitter').position.z, eye=bone('L_Eyeball').position.clone();
  assert.ok(eye.distanceTo(new T.Vector3(3.46,3.02,9.87))<.1);
  p.crouchAmount=1;
  pose(p,.1,look,state);
  assert.ok(height-bone('Splitter').position.z>25);
  for (const weapon of ['vandal','phantom','melee']) {
    for(let i=0;i<480;i++){
      const time=i/120;
      look.pitch=Math.sin(time*3)*1.5;
      look.yaw=i<46 ? time*4 : 0;
      p.velocity={x:i<50?0:4*Math.cos(time*2),y:i<50?0:4*Math.sin(time*2)};
      p.grounded=i<300||i>=400;
      p.gliding=i>360;
      p.equipTick=0;
      p.crouchAmount=i<240?1:0;
      const out=pose(p,time,look,{weapon,walk:i<125,ads:i<100?.5:0,
        reload:i<240?time:null,hit:{at:1,combo:2},shot:2.1,kit:{dash:{at:2.1,dir:'N'},updraft:{at:2.8}}});
      assert.ok(Number.isFinite(out.yaw+out.wind));
      for (const b of bones) {
        assert.ok(Number.isFinite(b.position.lengthSq()+b.scale.lengthSq()));
        assert.ok(Math.abs(b.quaternion.lengthSq()-1)<.00001);
      }
    }
  }
});

test('the two game bundle paths stay identical', () => {
  for (const name of ['OkAdunfX.js','DXHU7cEs.js','Dc2Dm9E6.js','CnrSARj_.js','BiMsX6Xn.js','Hwnlm6zD.js','index.uPZ7wDgX.js']) {
    assert.ok(fs.readFileSync(path.join(site,'next/js',name)).equals(
      fs.readFileSync(path.join(site,'_assets/r20261021-1/next/js',name))));
  }
});

test('active clips keep pitch, ease through crouch and finish equip at 1.8 seconds', async () => {
  const T=await import('../app/studio/vendor/three.core.js');
  const {createMotion}=await import('../app/site/jett-body/motion.mjs');
  const bones=rig.names.map(()=>new T.Bone());
  rig.parents.forEach((parent,i)=>{if(parent>=0) bones[parent].add(bones[i]);});
  const pose=createMotion(rig,bytes,bones,T);
  const player={velocity:{x:0,y:0},grounded:true};
  const weaponPoint=bones[rig.names.indexOf('R_WeaponPoint')];
  const height=()=>bones[rig.names.indexOf('Splitter')].position.z;
  function sample(time,pitch,state) {
    pose(player,time,{yaw:0,pitch},state);
    return weaponPoint.getWorldQuaternion(new T.Quaternion());
  }
  for (const weapon of ['vandal','phantom','melee']) {
    for (const action of [{},{reload:1.1},{shot:1.13},{hit:{at:1,heavy:true}},{hit:{at:1,combo:2}}]) {
      player.equipTick=0;
      const state={weapon,...action};
      const neutral=sample(1.2,0,state);
      assert.ok(neutral.angleTo(sample(1.2,-1,state))>.6,weapon);
      assert.ok(neutral.angleTo(sample(1.2,1,state))>.6,weapon);
    }
    if (weapon==='melee') break;
    sample(0,0,{weapon});
    const active=sample(.46,0,{weapon});
    const idle=sample(1.8,0,{weapon});
    assert.ok(active.angleTo(idle)>.05);
    delete player.equipTick;
    assert.ok(sample(1.8,0,{weapon}).angleTo(idle)<.001);
  }
  const standing=height();
  player.crouchAmount=1;
  sample(1.21,-1,{weapon:'melee'});
  assert.ok(standing-height()>0 && standing-height()<4);
});

test('3P uses a single right blade and animated reload parts, including embedded Recon magazines', async () => {
  const T=await import('../app/studio/vendor/three.core.js');
  const {buildProp,reloadTracks}=await import('../app/site/jett-body/equipment.mjs');
  const tracks=reloadTracks(rig,bytes);
  const stage=new T.Scene(), mat=new T.MeshBasicMaterial();
  for (const name of ['kuronami-jettview','default-vandal','black-market-vandal','rgx-vandal-blue','prime-vandal','phantom','recon-phantom','blastx-phantom','legion-vandal']) {
    const file=path.join(site,'aim-viewmodel',name);
    const manifest=JSON.parse(fs.readFileSync(file+'.json'));
    const source=fs.readFileSync(file+'.bin');
    const blob=source.buffer.slice(source.byteOffset,source.byteOffset+source.byteLength);
    const motion=tracks[name.includes('phantom')?'phantom':'vandal'];
    const melee=name.startsWith('kuronami');
    const prop=buildProp(T,{manifest,blob},melee?null:motion,mat);
    if (melee) {
      const index=prop.item.children.find(o=>o.isMesh).geometry.index.array;
      const joint=new Uint8Array(blob,manifest.offsets['gun.mesh'][0]+32*manifest.gun.verts);
      assert.ok(index.length>500 && index.length<manifest.gun.tris*3);
      for (const i of index) assert.ok(manifest.gun.skeleton.names[joint[4*i]].startsWith('R:'));
    } else {
      assert.ok(prop.mag.children.length && prop.slide.children.length,name);
      prop.update(null,2.5,stage,0,1);
      assert.ok(prop.slide.position.x < -5 && prop.mag.position.length()===0,name);
      prop.update(null,2.5,stage,0,0);
      assert.equal(prop.slide.position.length(),0);
      prop.item.position.y=2;
      prop.item.scale.setScalar(.01);
      const frame=i=>prop.update(i*2.5/(motion.frames-1),2.5,stage,0);
      frame(motion.release+.1);
      assert.ok(prop.dropped.parent===stage && !prop.mag.visible);
      frame(28);
      assert.ok(prop.mag.visible && prop.mag.position.length()>5,name);
      frame(60);
      assert.ok(prop.slide.position.length()>5,name);
      prop.update(null,2.5,stage,0);
      assert.ok(!prop.dropped.parent && prop.mag.visible);
      assert.equal(prop.mag.position.length()+prop.slide.position.length(),0);
    }
    prop.dispose();
  }
  mat.dispose();
});

test('equip follows grip frames and yields to interrupted actions', async () => {
  const T=await import('../app/studio/vendor/three.core.js');
  const {createMotion,rifleEquipSeconds}=await import('../app/site/jett-body/motion.mjs');
  assert.equal(rifleEquipSeconds,1.8);
  for (const weapon of ['vandal','phantom']) {
    const pose=createMotion(rig,bytes,rig.names.map(()=>new T.Bone()),T);
    const p={velocity:{x:0,y:0},grounded:true,equipTick:0};
    const sample=(frame,extra)=>pose(p,frame*rifleEquipSeconds/(rig.clips[weapon+'.equip'].frames-1),
      {yaw:0,pitch:-1.3},{weapon,...extra}).equipPull;
    assert.equal(sample(2),0);
    assert.ok(sample(weapon==='vandal'?9:13)>.99);
    assert.equal(sample(18),0);
    assert.equal(sample(40),0);
    assert.equal(sample(13,{reload:.2}),0);
    assert.equal(sample(14,{shot:.35}),0);
  }
});

test('dash keeps the local torso near the standing pose without changing the shadow', async () => {
  const T=await import('../app/studio/vendor/three.core.js');
  const {createMotion}=await import('../app/site/jett-body/motion.mjs');
  const make=()=>rig.names.map(()=>new T.Bone());
  const full=make(), local=make(), reference=make();
  const pose=createMotion(rig,bytes,full,T,local), other=createMotion(rig,bytes,reference,T);
  const p={velocity:{x:0,y:0},grounded:true};
  const index=rig.names.indexOf('Splitter'), look={yaw:0,pitch:-1.55};
  pose(p,0,look,{weapon:'vandal'});
  const base=full[index].position.clone();
  let at=0;
  for(const dir of ['N','S','E','W','NE','NW','SE','SW']) {
    at++;
    const state={weapon:'vandal',kit:{dash:{dir,at}}};
    for(let i=1;i<=46;i++) {
      const time=at+i*.01;
      const frame=pose(p,time,look,state);
      other(p,time,look,state);
      if (frame.dashWeight>0) assert.ok(local[index].position.distanceTo(base)<9,dir);
      assert.ok(full[index].position.distanceTo(reference[index].position)<.001);
      if(i===22) assert.ok(full[index].position.distanceTo(base)>15,dir);
    }
  }
});

test('first-person controls clamp inputs and keep the original zoom at full ADS', async () => {
  const {cameraZoom,setFirstPerson}=await import('../app/site/jett-body/first-person.mjs');
  assert.equal(setFirstPerson('fov',300),115);
  assert.equal(setFirstPerson('distance',999),25);
  assert.equal(cameraZoom(1,0),103/115);
  assert.equal(cameraZoom(2,1),2);
  assert.equal(setFirstPerson('fov',NaN),103);
  assert.equal(setFirstPerson('distance',-1),0);
  assert.equal(cameraZoom(1,0),1);
});

test('phase search recognizes equivalent quaternions and preserves unknown joints', async () => {
  const {matchPhase}=await import('../app/site/jett-body/transitions.mjs');
  const bone={quaternion:{x:0,y:0,z:0,w:1}};
  const clip={frames:3,stride:7,tracks:[[{bone,offset:0}]],
    keys:[0,0,0,1,0,0,0, 0,0,0,0,0,0,-1, 0,0,0,1,0,0,0]};
  assert.equal(matchPhase(clip,new Set([bone]),0),.5);
  assert.equal(matchPhase(clip,new Set(),.3),.3);
});

test('reversals, interrupted transitions and landing start from the displayed legs', async () => {
  const T=await import('../app/studio/vendor/three.core.js');
  const {createMotion}=await import('../app/site/jett-body/motion.mjs');
  const bones=rig.names.map(()=>new T.Bone()), pose=createMotion(rig,bytes,bones,T);
  const p={velocity:{x:5,y:0},grounded:true},look={yaw:0,pitch:0};
  const indices=['Splitter','L_Hip','R_Hip','L_Knee','R_Knee','L_Foot','R_Foot'].map(n=>rig.names.indexOf(n));
  const sample=time=>{
    pose(p,time,look,{weapon:'vandal'});
    return indices.map(i=>[bones[i].position.clone(),bones[i].quaternion.clone().normalize()]);
  };
  let last=sample(0);
  for (let i=1;i<=175;i++) {
    if ([30,35,42].includes(i)) p.velocity.x*=-1;
    p.grounded=i<60 || i>=130;
    const now=sample(i/120);
    if ([30,35,42,60,130].includes(i)) {
      for (let j=0;j<last.length;j++) {
        assert.ok(last[j][0].distanceTo(now[j][0])<1e-5);
        assert.ok(last[j][1].angleTo(now[j][1])<1e-5);
      }
    }
    last=now;
  }
  assert.ok(last[1][1].angleTo(sample(1.55)[1][1])>.01);
  const reset=sample(0);
  const fresh=createMotion(rig,bytes,bones,T);
  fresh(p,0,look,{weapon:'vandal'});
  assert.ok(reset[1][1].angleTo(bones[indices[1]].quaternion.normalize())<1e-5);
});

test('ability slots mix upper/lower clips with independent fades and ignore absent clips', async () => {
  const {playAbility}=await import('../app/site/jett-body/transitions.mjs');
  const clips={lift:{tracks:[[1],[]]},wave:{tracks:[[],[1]]}};
  const calls=[],sample=(...args)=>calls.push(args);
  const slot={lower:'lift',upper:'wave',duration:1,at:1,fadeLower:.25,fadeUpper:.125};
  playAbility(clips,sample,slot,1.125);
  assert.deepEqual(calls,[['lift',.125,.5,0],['wave',.125,1,1]]);
  playAbility(clips,sample,slot,2);
  playAbility(clips,sample,{clip:'missing',at:1,duration:1},1.125);
  assert.equal(calls.length,2);
});

test('bot contacts batch visible feet, skip air, clear stale spots and survive pool reuse', async () => {
  const T=await import('../app/studio/vendor/three.core.js');
  const {createContacts}=await import('../app/site/jett-body/contacts.mjs');
  const parent=new T.Group(), root=new T.Group(), foot=new T.Bone(), toe=new T.Bone();
  parent.add(root);root.add(foot);foot.add(toe);
  root.position.set(7,1,3);root.updateMatrix();
  foot.position.x=.15;foot.updateMatrix();
  const model={root,skin:{bones:[toe]}},batch=createContacts(parent,['L_Toe'],T);
  batch.begin();
  for (let i=0;i<20;i++) batch.add(model,1,{grounded:true});
  batch.end();
  const mesh=parent.children[1];
  assert.equal(parent.children.length,2);
  assert.equal(mesh.geometry.drawRange.count,20*2*6);
  assert.ok(Math.abs(mesh.geometry.attributes.position.getX(4)-(7.15-.204))<1e-5);
  batch.begin();
  batch.add(model,1,{behavior:{airAnim:{phase:2}}});
  batch.end();
  assert.equal(mesh.visible,false);
  assert.equal(mesh.geometry.drawRange.count,0);
  batch.dispose();
  assert.equal(parent.children.length,1);
  batch.begin();batch.add(model,1,{});batch.end();
  assert.equal(parent.children[1].visible,true);
  batch.dispose();
});
