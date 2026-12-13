// Clips use local [xyz, quaternion] tracks. Only search on a gait change,
// never while sampling a continuous stride. q and -q represent the same pose.
export function matchPhase(clip, joints, stride, samples=16) {
  const {frames,keys,tracks,stride:width}=clip;
  const features=tracks[0].filter(track=>joints.has(track.bone));
  if (!features.length || frames<2) return stride;
  let best=Infinity, phase=stride;
  const count=Math.min(samples,frames-1);
  for (let i=0;i<count;i++) {
    const frame=Math.round(i*(frames-1)/count), t=frame/(frames-1);
    const gap=Math.abs(stride-t);
    // Prefer continuing the step when several poses have the same cost.
    let cost=.12*Math.min(gap,1-gap)**2;
    for (const {bone,offset} of features) {
      const q=bone.quaternion, j=frame*width+offset+3;
      const dot=q.x*keys[j]+q.y*keys[j+1]+q.z*keys[j+2]+q.w*keys[j+3];
      cost+=1-dot*dot;
    }
    if (cost<best) { best=cost; phase=t; }
  }
  return phase;
}

// Capture the difference between the last displayed pose and the new clip
// once. Decay that difference on top of the moving target, even on interrupts.
// Call before applying aim offsets, so camera response stays immediate.
export function poseTransition(bones,T) {
  const cache=bones.map(bone=>({bone,p:new T.Vector3(),q:new T.Quaternion(),
    dp:new T.Vector3(),dq:new T.Quaternion()}));
  const rotation=new T.Quaternion();
  let end=-Infinity, duration, ready=false;
  return function apply(time,reset,fade=0) {
    if (reset) { end=-Infinity; ready=false; }
    const start=ready && fade>0;
    if (start) { duration=fade; end=time+duration; }
    const t=end>time?Math.min(1,(end-time)/duration):0;
    const weight=t*t*(3-2*t);
    for (const {bone,p,q,dp,dq} of cache) {
      if (start) {
        dp.subVectors(p,bone.position);
        dq.copy(bone.quaternion).invert().premultiply(q).normalize();
      }
      if (weight>0) {
        bone.position.addScaledVector(dp,weight);
        bone.quaternion.premultiply(rotation.identity().slerp(dq,weight)).normalize();
      }
      p.copy(bone.position);
      q.copy(bone.quaternion);
    }
    ready=true;
  };
}

// A slot can specify one full-body clip, or separate upper/lower clips.
// Unknown or expired actions leave the base pose intact.
export function playAbility(clips,layer,slot,time) {
  if (!slot) return 0;
  const elapsed=time-slot.at;
  const duration=slot.duration ?? clips[slot.clip ?? slot.upper ?? slot.lower]?.duration;
  if (!(elapsed>=0 && elapsed<duration)) return 0;
  const phase=elapsed/duration;
  let weight=0;
  for (let part=0;part<2;part++) {
    const key=(part===0?slot.lower:slot.upper) ?? slot.clip;
    if (!clips[key]?.tracks?.[part]?.length) continue;
    const fade=(part===0?slot.fadeLower:slot.fadeUpper) ?? slot.fade ?? .1;
    const t=fade>0?Math.min(1,elapsed/fade,(duration-elapsed)/fade):1;
    const w=t*t*(3-2*t);
    layer(key,phase,w,part);
    weight=Math.max(weight,w);
  }
  return weight;
}
