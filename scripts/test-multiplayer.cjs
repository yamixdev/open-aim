'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {Match,options,profile,ranks}=require('../app/mp-match.cjs');
const {room,channel,invite,decode}=require('../app/mp-room.cjs');
const ph=require('../app/site/multiplayer/physics.mjs');
// A clean checkout has the scenario sources, but no generated training-set.json.
const scenes=[
  require('../scenarios/aim-rush-boxyard.json'),
  require('../scenarios/aim-rush-layout-1.json'),
  require('../scenarios/aim-rush-layout-2.json')
];
const maps=Object.fromEntries(Object.entries(ph.codes).map(([id,code])=>{
  const source=scenes.find(({item})=>item.shareCode===code);
  assert.ok(source,`Missing scenario for ${id} (${code})`);
  const {doc}=source.scene;
  return [id,ph.arena(typeof doc==='string'?JSON.parse(doc):doc)];
}));
const empty={bounds:[-20,20,-20,20],boxes:[],home:[{x:0,y:0,z:5},{x:1,y:0,z:5}],away:[{x:0,y:0,z:-5}]};

function match(cfg={},map=empty){
  const g=new Match(ph,map,cfg,[{},{weapon:'phantom'}]);
  g.ready.fill(true);
  g.step();
  return g;
}
function advance(g,n){for(let i=0;i<n;i++)g.step();}
function input(g,k,id=0,yaw=0){
  g.input(id,{seq:g.tick,k,round:g.number,seen:g.tick,pitch:0,yaw});
}
test('multiplayer uses English source labels and has Russian translations',()=>{
  const ru=require('../app/i18n/ru.json');
  const read=file=>readFileSync(join(__dirname,'../app/site/multiplayer',file),'utf8');
  const html=read('index.html');
  assert.match(html,/<html lang="en">/);
  assert.match(html,/src="\/_aim_lang\/loader\.js"/);
  for(const file of ['index.html','room.mjs','game.mjs','hands.mjs']){
    const source=read(file);
    assert.doesNotMatch(source,/\p{Script=Cyrillic}/u,file);
    for(const [,label] of source.matchAll(/\bt\('([^']+)'\)/g)){
      assert.ok(ru[label],`${file}: missing translation for ${label}`);
    }
  }
  for(const rank of Object.keys(ranks))assert.ok(ru[rank[0].toUpperCase()+rank.slice(1)],rank);
  assert.throws(()=>decode('invalid'),err=>err.message==='Invalid room code'&&!!ru[err.message]);
});
test('room settings and loadout allow only supported choices',()=>{
  assert.equal(options().limit,10);
  assert.equal(options({limit:51}).limit,10);
  assert.equal(options({limit:50}).limit,50);
  assert.equal(options({rank:'mirror'}).rank,'gold');
  assert.equal(options({bots:7}).bots,3);
  assert.equal(profile({weapon:'operator',skin:'../file'}).skin,'default-vandal');
  assert.equal(profile({weapon:'phantom',skin:'oni-phantom'}).skin,'oni-phantom');
});
for(const [id,map] of Object.entries(maps)){
  test(id+' · opposing sides, legal spawn points and all 45 co-op settings',()=>{
    for(const p of [...map.home,...map.away])assert.ok(!ph.blocked(map,p.x,p.z));
    for(const rank of Object.keys(ranks))for(let bots=1;bots<=5;bots++){
      const g=match({map:id,mode:'bots',rank,bots},map);
      assert.equal(g.units.length,bots+2);
      assert.ok(g.units[0].z*g.units[1].z>0);
      assert.equal(new Set(g.units.map(p=>[p.x,p.z].join())).size,g.units.length);
      for(const b of g.units.slice(2))assert.ok(b.z*g.units[0].z<0);
      assert.ok(Buffer.byteLength(JSON.stringify({state:g.snapshot(),serial:1}))+28<1200);
    }
    const duel=match({map:id},map);
    assert.equal(duel.units.length,2);
    assert.ok(duel.units[0].z*duel.units[1].z<0);
  });
  test(id+' · bot can reach the survivor after the host dies',()=>{
    const g=match({map:id,mode:'bots',rank:'radiant',bots:1},map);
    g.units[0].hp=0;
    advance(g,641);
    assert.equal(g.phase,'live');
    for(let i=0;i<11000&&g.phase==='live';i++)g.step();
    assert.equal(g.units[2].target,1);
    assert.equal(g.units[1].hp,0);
    assert.deepEqual(g.score,[0,1]);
  });
}
test('loading waits for both peers, then 640 ticks of look-only prep and 11520 live ticks',()=>{
  const g=new Match(ph,empty,{},[{},{}]);
  g.ready[0]=true;
  advance(g,1000);assert.equal(g.phase,'loading');
  g.ready[1]=true;g.step();
  for(let i=0;i<640;i++){
    assert.equal(g.phase,'prep');
    input(g,1|128|256,0,1.3);
    g.step();
  }
  assert.equal(g.units[0].z,5);
  assert.equal(g.units[0].yaw,1.3);
  assert.equal(g.units[0].ammo,25);
  assert.equal(g.units[0].input.k,0);
  advance(g,11519);assert.equal(g.phase,'live');
  g.step();assert.equal(g.phase,'result');
  assert.equal(g.winner,-1);
  assert.deepEqual(g.score,[0,0]);
  advance(g,384);assert.equal(g.number,2);
  assert.equal(g.phase,'prep');
});
test('one life, persistent kills, per-round reset and first to two',()=>{
  const g=match({limit:2});
  for(let n=1;n<=2;n++){
    advance(g,640);
    const [a,b]=g.units;
    input(g,128,0,Math.atan2(a.x-b.x,a.z-b.z));g.step();
    assert.equal(g.units[1].hp,0);
    assert.equal(g.units[0].kills,n);
    assert.deepEqual(g.score,[n,0]);
    advance(g,384);
    if(n===1)assert.equal(g.units[1].hp,100);
  }
  assert.equal(g.phase,'end');
  advance(g,1000);assert.deepEqual(g.score,[2,0]);
});
test('cover stops damage and movement, friendly fire is off, a co-op wipe scores once',()=>{
  const g=match({mode:'bots',bots:1},{...empty,boxes:[{x:0,z:0,w:4,d:1,c:1,s:0,h:3}]});
  advance(g,640);
  Object.assign(g.units[1],{x:0,z:3});
  for(let i=0;i<150;i++){input(g,129);g.step();}
  assert.equal(g.units[1].hp,100);
  assert.equal(g.units[2].hp,100);
  assert.ok(g.units[0].z>1.3);
  g.units[2].hp=0;g.step();advance(g,10);
  assert.deepEqual(g.score,[1,0]);
});
test('100 HP, partial reloads, two spare magazines, no refill on switch, reset next round',()=>{
  for(const [id,max] of [25,30].entries()){
    const g=match(),p=g.units[id];
    advance(g,640);
    assert.deepEqual([p.hp,p.ammo,p.reserve],[100,max,max*2]);
    p.ammo-=7;
    input(g,512,id);g.step();
    assert.ok(p.reload);
    input(g,1024,id);g.step();
    assert.deepEqual([p.reload,p.ammo,p.reserve],[0,max-7,max*2]);
    for(const [ammo,reserve] of [[max,2*max-7],[max,max-7],[max-7,0]]){
      input(g,512,id);g.step();
      advance(g,320);
      assert.deepEqual([p.ammo,p.reserve],[ammo,reserve]);
      p.ammo=0;
    }
    input(g,512|128,id);g.step();
    assert.deepEqual([p.reload,p.ammo,p.reserve],[0,0,0]);
    g.startRound();
    const packet=g.snapshot().units[id];
    assert.deepEqual([packet[9],packet[10],packet[17]],[100,max,max*2]);
  }
});
test('frame metrics distinguish 1% and 0.1% low',()=>{
  const m=require('../app/site/aim-ui/frame-metrics.mjs').createFrameMetrics();
  for(let i=0;i<1000;i++)m.frame(i*5);
  m.frame(5045);
  const stats=m.snapshot(5045);
  assert.ok(stats.lowReady);
  assert.equal(stats.pointOnePercentLow,20);
  assert.ok(stats.onePercentLow>stats.pointOnePercentLow);
});
test('authenticated invite, direction separation, tamper and replay rejection',()=>{
  const secret=randomBytes(16),code=invite('127.0.0.1',secret);
  assert.deepEqual(decode(code),{ip:'127.0.0.1',key:secret});
  assert.throws(()=>decode('invalid'));
  const server=channel(secret,true),client=channel(secret,false);
  const bytes=client.seal({ready:true});
  assert.equal(client.open(bytes),undefined);
  const edited=Buffer.from(bytes);edited[17]^=1;
  assert.equal(server.open(edited),undefined);
  assert.deepEqual(server.open(bytes),{ready:true});
  assert.equal(server.open(bytes),undefined);
});
test('two UDP peers, host control, synced skins, disconnect and code rotation',{timeout:8000},async t=>{
  const events=[[],[]],rooms=[];
  t.after(()=>rooms.forEach(r=>r.close()));
  async function wait(id,ok){
    const end=performance.now()+2500;
    while(performance.now()<end){
      const event=events[id].find(ok);
      if(event)return event;
      await new Promise(resolve=>setTimeout(resolve,10));
    }
    assert.fail('Timed out: '+JSON.stringify(events[id].slice(-1)));
  }
  const init={address:'127.0.0.1',maps,physics:ph};
  rooms.push(room({...init,host:true},e=>events[0].push(e),0));
  const {code}=await wait(0,e=>e.code);
  rooms.push(room({...init,host:false,code},e=>events[1].push(e),rooms[0].port()));
  await wait(1,e=>e.players?.[1]);
  rooms[1].command({type:'config',cfg:{limit:3}});
  rooms[1].command({type:'start'});
  rooms[0].command({type:'start'});
  const data=await wait(1,e=>e.playing);
  assert.equal(data.cfg.limit,10);
  for(const r of rooms)r.command({type:'ready',serial:data.serial});
  await wait(1,e=>e.state?.phase==='prep');
  rooms[1].command({type:'profile',player:{skin:'prime-vandal',melee:'kuronami'}});
  await wait(0,e=>e.players?.[1]?.skin==='prime-vandal'&&e.players[1].melee==='kuronami');
  rooms[1].close();
  await wait(0,e=>e.code&&e.code!==code&&!e.playing&&!e.players[1]);
});
