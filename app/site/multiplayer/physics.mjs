export const HZ=128, DT=1/HZ;
export const clamp=(v,min,max)=>Math.max(min,Math.min(max,v));
export const keys={forward:1,back:2,left:4,right:8,jump:16,crouch:32,walk:64,fire:128,ads:256,reload:512,knife:1024};
export const eye=p=>p.y+1.6-.48*p.low;
export const codes={boxyard:'a17a008000000120',aimrush1:'a17a005000000110',aimrush2:'a17a005000000120'};

// Same oriented footprints and arena limits as the Aim Rush hunter grid.
export function arena(doc) {
  const {solids,bounds}=doc.actors[0].behaviors.find(b=>b.live===2);
  const boxes=[];
  for(let i=0;i<solids.length;i+=6){
    const [x,z,w,d,c,s]=solids.slice(i,i+6);
    const block=doc.blocks.find(b=>b.position.x===x && b.position.z===z);
    const h=block?block.size.y:doc.environment.map==='aimrush1'?2.41:w<.9?.805:2.3;
    boxes.push({x,z,w,d,c,s,h});
  }
  return {boxes,bounds,blocks:doc.blocks,home:doc.playerSpawns.map(s=>s.position),
    away:doc.dispatchers.map(d=>d.routes[0].at)};
}

export function blocked(map,x,z,r=.32,y=0){
  const [l,h,a,b]=map.bounds;
  if(x<l+r||x>h-r||z<a+r||z>b-r)return true;
  return map.boxes.some(o=>{
    if(y>=o.h)return false;
    const dx=x-o.x,dz=z-o.z;
    return Math.abs(dx*o.c+dz*o.s)<o.w+r && Math.abs(dz*o.c-dx*o.s)<o.d+r;
  });
}

// Intersect a world-space ray with a box in its local axes.
export function rayBox(p,v,o){
  const dx=p.x-o.x,dz=p.z-o.z,c=o.c??1,s=o.s??0;
  let near=0,far=Infinity;
  function slab(a,b,lo,hi){
    if(Math.abs(b)<1e-8)return a>=lo&&a<=hi;
    const t=(lo-a)/b,u=(hi-a)/b;
    near=Math.max(near,Math.min(t,u));
    far=Math.min(far,Math.max(t,u));
    return near<=far;
  }
  return slab(dx*c+dz*s,v.x*c+v.z*s,-o.w,o.w) &&
    slab(dz*c-dx*s,v.z*c-v.x*s,-o.d,o.d) &&
    slab(p.y,v.y,o.y??0,(o.y??0)+o.h)?near:Infinity;
}

export function move(p,input,map){
  const k=input.k;
  const f=!!(k&1)-!!(k&2),r=!!(k&8)-!!(k&4);
  const speed=(k&keys.crouch?2:k&keys.walk?3:k&keys.knife?6.75:k&keys.ads?4:5.4)/Math.max(1,Math.hypot(f,r));
  const c=Math.cos(input.yaw),s=Math.sin(input.yaw);
  p.low=clamp(p.low+((k&keys.crouch)?1:-1)*DT*7,0,1);
  const accel=DT*(p.y?13:55);
  p.vx+=clamp((c*r-s*f)*speed-p.vx,-accel,accel);
  p.vz+=clamp((-s*r-c*f)*speed-p.vz,-accel,accel);
  if(!p.y && (k&keys.jump))p.vy=6.4;
  p.vy-=19*DT;
  p.y=Math.max(0,p.y+p.vy*DT);
  if(!p.y)p.vy=0;
  const x=p.x+p.vx*DT,z=p.z+p.vz*DT;
  if(!blocked(map,x,p.z))p.x=x;
  else p.vx=0;
  if(!blocked(map,p.x,z))p.z=z;
  else p.vz=0;
}
