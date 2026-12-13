'use strict';
const {RANKS}=require('./enemy-rank.js');
const ranks=Object.fromEntries(RANKS.slice(1).map(([id,,rules])=>[id,rules]));
const catalog=require('./collection.js').filter(w=>['vandal','phantom','melee'].includes(w.id));
const skins=Object.fromEntries(catalog.map(w=>[w.id,w.skins.map(s=>s.id)]));
const integer=(n,min,max,fallback)=>Number.isInteger(n)&&n>=min&&n<=max?n:fallback;
function options(v={}){
  return {map:['aimrush1','aimrush2','boxyard'].includes(v.map)?v.map:'boxyard',
    mode:v.mode==='bots'?'bots':'duel',bots:integer(v.bots,1,5,3),
    rank:typeof v.rank==='string'&&Object.hasOwn(ranks,v.rank)?v.rank:'gold',limit:integer(v.limit,1,50,10)};
}
function profile(v={}){
  const weapon=v.weapon==='phantom'?'phantom':'vandal';
  return {name:(typeof v.name==='string'?v.name:'').replace(/[^\p{L}\p{N} _.-]/gu,'').trim().slice(0,16)||'Jett',
    weapon,skin:skins[weapon].includes(v.skin)?v.skin:skins[weapon][0],
    melee:skins.melee.includes(v.melee)?v.melee:'default'};
}

const distance=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z);
const point=(p,eye)=>({x:p.x,y:eye(p),z:p.z});
const round=x=>Math.round(x*1000)/1000;

// Build one distance field per living teammate. Bots share it until the target changes cells.
function navigation(map,blocked){
  const [x0,x1,z0,z1]=map.bounds,w=Math.ceil((x1-x0)*2),n=w*Math.ceil((z1-z0)*2);
  const x=i=>x0+(i%w+.5)/2,z=i=>z0+(Math.floor(i/w)+.5)/2;
  const cell=p=>Math.floor((p.z-z0)*2)*w+Math.floor((p.x-x0)*2);
  const open=Uint8Array.from({length:n},(_,i)=>+!blocked(map,x(i),z(i),.38));
  const fields=[],queue=new Int32Array(n);
  return (bot,target)=>{
    let goal=cell(target);
    const neighbors=[-1,1,-w,w];
    if(!open[goal])goal=neighbors.map(d=>goal+d).find(i=>open[i])??goal;
    let field=fields[target.id];
    if(field?.goal!==goal){
      const cost=new Int32Array(n).fill(99999);
      cost[goal]=0;
      queue[0]=goal;
      for(let i=0,end=1;i<end;i++){
        const a=queue[i];
        for(const d of neighbors){
          const b=a+d;
          if(open[b]&&cost[b]===99999){cost[b]=cost[a]+1;queue[end++]=b;}
        }
      }
      fields[target.id]=field={cost,goal};
    }
    let here=cell(bot);
    if(!field.cost[here])return target;
    for(const d of neighbors){
      const next=cell(bot)+d;
      if(field.cost[next]<field.cost[here])here=next;
    }
    return {x:x(here),z:z(here)};
  };
}

class Match {
  constructor(physics,map,config,players){
    this.physics=physics;
    this.map=map;
    this.path=navigation(map,physics.blocked);
    this.cfg=options(config);
    this.players=players.map(profile);
    this.score=[0,0];
    this.tick=this.number=0;
    this.startRound();
    this.phase='loading';
    this.until=128*90;
    this.ready=[false,false];
  }
  startRound(){
    const {map,cfg}=this,coop=cfg.mode==='bots';
    this.phase='prep';
    this.until=this.tick+640;
    this.winner=-1;
    this.number++;
    this.history=[];
    this.feed=null;
    this.units=Array.from({length:coop?2+cfg.bots:2},(_,id)=>{
      const team=+(id>=(coop?2:1));
      const spots=team?map.away:map.home;
      const pos=spots[(this.number-1+(team?id-(coop?2:1):id))%spots.length];
      const yaw=Math.atan2(pos.x,pos.z);
      const ammo=this.players[id]?.weapon==='phantom'?30:25;
      return {...pos,id,team,yaw,pitch:0,vx:0,vz:0,vy:0,low:0,hp:100,
        kills:this.units?.[id]?.kills||0,ammo,reserve:ammo*2,
        next:0,reload:0,shot:-999,knife:false,ack:0,input:{yaw,pitch:0,k:0},last:0};
    });
  }
  input(id,v){
    if(!v || v.round!==this.number || ![v.yaw,v.pitch,v.seq,v.k].every(Number.isFinite))return;
    const p=this.units[id];
    if(!p.hp||v.seq<=p.ack||!Number.isSafeInteger(v.seq))return;
    p.ack=v.seq;
    p.last=this.tick;
    p.yaw=v.yaw%(2*Math.PI);
    p.pitch=this.physics.clamp(v.pitch,-1.55,1.55);
    p.input={yaw:p.yaw,pitch:p.pitch,k:this.phase==='live'?v.k&2047:v.k&1024};
    if(this.phase==='prep')p.knife=!!(p.input.k&1024);
    p.rewind=this.physics.clamp(this.tick-integer(v.seen,0,this.tick,this.tick),0,25);
  }
  visible(a,b){
    const from=point(a,this.physics.eye);
    const dir={x:b.x-a.x,y:this.physics.eye(b)-from.y,z:b.z-a.z};
    return !this.map.boxes.some(o=>this.physics.rayBox(from,dir,o)<1);
  }
  think(p){
    const {tick,units,cfg}=this,rank=ranks[cfg.rank];
    if(tick%8===p.id%8 || !units[p.target]?.hp){
      const alive=units.slice(0,2).filter(t=>t.hp);
      const cost=t=>distance(t,p)+(this.visible(p,t)?0:100)-(t.id===p.target?1:0);
      const target=alive.sort((a,b)=>cost(a)-cost(b))[0];
      if(!target)return;
      const sees=this.visible(p,target);
      if(!p.sees||p.target!==target.id){
        const [lo,hi]=rank.reaction;
        p.react=tick+128*(lo+Math.random()*(hi-lo));
      }
      p.target=target.id;
      p.sees=sees;
      p.goal=sees?target:this.path(p,target);
    }
    const t=units[p.target],goal=p.goal;
    if(!goal||!t?.hp)return;
    const yaw=Math.atan2(p.x-goal.x,p.z-goal.z);
    const strafe=Math.sin(tick/73+p.id)>0?4:8;
    const k=p.knife?1025:!p.sees||distance(p,t)>12?1:distance(p,t)<2?2:strafe;
    this.physics.move(p,{k,yaw},this.map);
    p.yaw=yaw;
    if(!p.sees||tick<p.react)return;
    const noise=()=>rank.error*(Math.random()-.5)*Math.PI/90;
    p.yaw+=noise();
    p.pitch=Math.atan2(this.physics.eye(t)-this.physics.eye(p)-(rank.heads?.03:.34),distance(p,t))+noise();
    this.attack(p);
  }
  attack(p){
    const {tick,physics}=this;
    if(tick<p.next||p.reload)return;
    const phantom=this.players[p.id]?.weapon==='phantom';
    if(!p.knife&&!p.ammo){
      if(p.reserve)p.reload=tick+320;
      else if(p.id>=2)p.knife=true;
      return;
    }
    if(!p.knife)p.ammo--;
    p.shot=tick;
    p.next=tick+(p.knife?65:p.id>=2?24:phantom?12:14);
    const origin=point(p,physics.eye);
    const spread=p.knife||p.id>1?0:(Math.hypot(p.vx,p.vz)>3?.043:.002);
    const yaw=p.yaw+(Math.random()-.5)*spread,pitch=p.pitch+(Math.random()-.5)*spread;
    const v={x:-Math.sin(yaw)*Math.cos(pitch),y:Math.sin(pitch),z:-Math.cos(yaw)*Math.cos(pitch)};
    let nearest=p.knife?2:100,hit,head=false;
    for(const box of this.map.boxes)nearest=Math.min(nearest,physics.rayBox(origin,v,box));
    const poses=this.history.at(-1-(p.rewind||0))||this.units;
    for(const t of this.units){
      if(!t.hp||t.team===p.team)continue;
      const q=poses[t.id],height=physics.eye(q)-q.y-.15;
      const body=physics.rayBox(origin,v,{...q,w:.235,d:.235,h:height});
      const top=physics.rayBox(origin,v,{...q,y:q.y+height,w:.14,d:.14,h:.32});
      if(Math.min(body,top)<nearest){nearest=Math.min(body,top);hit=t;head=top<body;}
    }
    if(!hit)return;
    const damage=p.knife?75:phantom?(nearest>20?35:39)*(head?4:1):head?160:40;
    hit.hp=Math.max(0,hit.hp-damage);
    if(!hit.hp){
      p.kills++;
      this.feed=[p.id,hit.id,tick];
    }
  }
  step(){
    this.tick++;
    if(this.phase==='loading'){
      if(this.ready.every(Boolean)){this.phase='prep';this.until=this.tick+640;}
      else if(this.tick>=this.until)this.phase='abort';
      return;
    }
    if(this.phase==='prep'){
      if(this.tick>=this.until){this.phase='live';this.until=this.tick+11520;}
      return;
    }
    if(this.phase==='result'){
      if(this.tick>=this.until)this.startRound();
      return;
    }
    if(this.phase!=='live')return;
    this.history.push(this.units.map(({x,y,z,low})=>({x,y,z,low})));
    if(this.history.length>26)this.history.shift();
    for(const p of this.units){
      if(!p.hp)continue;
      const max=this.players[p.id]?.weapon==='phantom'?30:25;
      if(p.reload&&p.reload<=this.tick){
        const amount=Math.min(max-p.ammo,p.reserve);
        p.ammo+=amount;
        p.reserve-=amount;
        p.reload=0;
      }
      if(p.id>=2){this.think(p);continue;}
      if(this.tick-p.last>30)p.input.k=0;
      const k=p.input.k;
      if(p.knife!==!!(k&1024)){p.knife=!p.knife;p.reload=0;p.next=Math.max(p.next,this.tick+32);}
      this.physics.move(p,p.input,this.map);
      if((k&512)&&!p.knife&&p.ammo<max&&p.reserve&&!p.reload)p.reload=this.tick+320;
      if(k&128)this.attack(p);
    }
    const alive=[0,0];
    for(const p of this.units)alive[p.team]+=p.hp;
    if(!alive[0]||!alive[1]||this.tick>=this.until){
      this.winner=alive[0]===alive[1]?-1:+(alive[1]>alive[0]);
      if(this.winner>=0)this.score[this.winner]++;
      this.phase=this.score.includes(this.cfg.limit)?'end':'result';
      this.until=this.tick+384;
    }
  }
  snapshot(){
    return {tick:this.tick,round:this.number,phase:this.phase,left:Math.max(0,this.until-this.tick),
      score:this.score,winner:this.winner,feed:this.feed,units:this.units.map(p=>
        [p.x,p.y,p.z,p.yaw,p.pitch,p.vx,p.vy,p.vz,p.low].map(round)
          .concat(p.hp,p.ammo,p.reload,p.shot,+p.knife,p.kills,p.ack,p.team,p.reserve))};
  }
}
module.exports={Match,options,profile,ranks,skins};
