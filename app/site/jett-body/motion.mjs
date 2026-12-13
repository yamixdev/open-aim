import {matchPhase,poseTransition,playAbility} from './transitions.mjs';
// Sample the exported ActorX tracks in local bone space, in centimetres.
// An upper action must never rewind a stride or overwrite the pelvis.
const compass = ['N','NE','E','SE','S','SW','W','NW'];
const clamp = x => Math.max(0, Math.min(1, x));
const cycle = x => x - Math.floor(x);
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const age = (time, at) => at == null ? Infinity : time - at;
const smooth = x => x*x*(3-2*x);
const envelope = (t, duration, fade) => smooth(clamp(Math.min(t, duration - t) / fade));
export const rifleEquipSeconds=1.8;

export function createMotion(spec, bytes, bones, T, localBones) {
  const pos = new T.Vector3(), rot = new T.Quaternion(), end = new T.Quaternion();
  const spine = bones[spec.names.indexOf('Spine1')];
  const splitter = bones[spec.names.indexOf('Splitter')];
  const upAxis = new T.Vector3();
  // Apply pitch after the action, in character space. Rotate both clavicles
  // about the same pivot so a two-handed grip survives the extra rotation.
  const spineIds=['Spine1','Spine2','Spine3','Spine4'].map(n=>spec.names.indexOf(n));
  const chain=spineIds.map(i=>bones[i]);
  const localChain=localBones && spineIds.map(i=>localBones[i]);
  const localSplitter=localBones?.[spec.names.indexOf('Splitter')];
  const fractions=[.11,.16,.17,.16];
  const shoulders=['L_Clavicle','R_Clavicle'].map(n=>bones[spec.names.indexOf(n)]);
  const neck=bones[spec.names.indexOf('Neck')];
  const parentQ=new T.Quaternion(), pitchAxis=new T.Vector3(), pivot=new T.Vector3();
  function bendSpine(angle,base,links) {
    parentQ.copy(base.quaternion);
    for (let i=0;i<links.length;i++) {
      pitchAxis.set(0,1,0).applyQuaternion(end.copy(parentQ).invert());
      links[i].quaternion.premultiply(rot.setFromAxisAngle(pitchAxis,-angle*fractions[i]));
      parentQ.multiply(links[i].quaternion);
    }
  }
  function bend(angle) {
    bendSpine(angle,splitter,chain);
    pitchAxis.set(0,1,0).applyQuaternion(end.copy(parentQ).invert());
    rot.setFromAxisAngle(pitchAxis,-angle*.4);
    pivot.addVectors(shoulders[0].position,shoulders[1].position).multiplyScalar(.5);
    for (const b of shoulders) {
      b.position.sub(pivot).applyQuaternion(rot).add(pivot);
      b.quaternion.premultiply(rot);
    }
    neck.quaternion.premultiply(rot);
  }
  const clips = {};
  for (const [key, src] of Object.entries(spec.clips)) {
    const {bones: ids, data, frames, duration} = src;
    const tracks = [[], [], []], face=key.startsWith('face.'), width=face?10:7;
    ids.forEach((id, i) => tracks[face?2:spec.upper[id]].push({bone:bones[id], offset:width*i}));
    clips[key] = {tracks, frames, duration, stride:width*ids.length, keys:new Float32Array(bytes, ...data)};
  }
  function layer(key, phase, weight, part) {
    if (weight <= .0001) return;
    const {frames, stride, keys, tracks} = clips[key];
    const frame = clamp(phase)*(frames-1), first = Math.floor(frame);
    const a = first*stride, b = Math.min(first+1,frames-1)*stride, f = frame-first;
    for (const {bone,offset} of tracks[part]) {
      const i = a+offset, j = b+offset;
      pos.set(keys[i]+f*(keys[j]-keys[i]),keys[i+1]+f*(keys[j+1]-keys[i+1]),keys[i+2]+f*(keys[j+2]-keys[i+2]));
      rot.fromArray(keys,i+3).slerp(end.fromArray(keys,j+3),f);
      bone.position.lerp(pos,weight);
      bone.quaternion.slerp(rot,weight);
      if (part===2) {
        pos.set(keys[i+7]+f*(keys[j+7]-keys[i+7]),keys[i+8]+f*(keys[j+8]-keys[i+8]),keys[i+9]+f*(keys[j+9]-keys[i+9]));
        bone.scale.lerp(pos,weight);
      }
    }
  }

  let last, yaw, stride = 0, speed = 0, walk = 0, heading = 0, turn, airborne, landed, dash;
  let turnSide, dashDir, crouch, cancelledAt, previousEquip, previousMode;
  const joints=new Set(['L_Hip','L_Knee','L_Foot','R_Hip','R_Knee','R_Foot']
    .map(name=>bones[spec.names.indexOf(name)]));
  const lower=poseTransition(clips.idle.tracks[0].map(t=>t.bone),T);
  const upper=poseTransition(clips['vandal.idle'].tracks[1].map(t=>t.bone),T);
  const updraft={lower:'upLB',upper:'upUB',duration:.75,fadeLower:.13,fadeUpper:.11};
  const burstSlot={duration:.46,fade:.085};
  let previousGait, previousAction;
  function directional(gait, amount) {
    // A tiny negative heading can round to a full turn after wrapping.
    const sector = (cycle(heading/(2*Math.PI))*8)%8, base = Math.floor(sector), blend = sector-base;
    // Preserve the combined weight of the two neighbouring directions.
    const second = blend*amount;
    layer(gait+compass[base],stride,second<1 ? (amount-second)/(1-second) : 0,0);
    layer(gait+compass[(base+1)%8],stride,second,0);
  }
  function action(key, t, fade = .09, duration = clips[key].duration) {
    layer(key,t/duration,envelope(t,duration,fade),1);
  }
  function update(p, time, look, state) {
    const reset = last == null || time < last || time-last > .4;
    const dt = reset ? 0 : time-last;
    last = time;
    const {velocity:v, grounded} = p;
    const target = clamp(p.crouchAmount || 0), velocity = Math.hypot(v.x,v.y);
    crouch = reset ? target : crouch+(target-crouch)*(1-Math.exp(-dt*14));
    const amount = smooth(crouch);
    const forward = -v.x*Math.sin(look.yaw)-v.y*Math.cos(look.yaw);
    const right = v.x*Math.cos(look.yaw)-v.y*Math.sin(look.yaw);
    if (reset) {
      yaw = look.yaw;
      turn = landed = airborne = dash = undefined;
      speed = velocity;
      walk = Number(!!state.walk);
      heading = Math.atan2(right,forward);
      stride = 0;
    }
    const ease = 1-Math.exp(-dt*22);
    speed += (velocity-speed)*ease;
    walk += (Number(!!state.walk)-walk)*ease;
    const change=velocity>.08 ? wrap(Math.atan2(right,forward)-heading) : 0;
    const reverse=Math.abs(change)>Math.PI*.52;
    if (velocity > .08) {
      // Reversing a strafe should never visit the forward/backward clips.
      heading += change*(reverse || speed<.35?1:ease);
      if (grounded) stride = cycle(stride+dt*Math.min(2.4,velocity/(3.25-1.05*walk-.85*amount)));
    }
    if (!grounded) airborne ??= time;
    else if (airborne != null) { landed=time; airborne=undefined; }
    const moving = clamp(speed/1.35), delta = wrap(look.yaw-yaw);
    if (Math.abs(delta)>.48 && grounded && moving<.15 && age(time,turn)>.32) {
      turn=time;
      turnSide=delta>0?'L':'R';
    }
    const turning = age(time,turn);
    if (moving>.1 || !grounded || turning<.4 || Math.abs(delta)>.8) yaw += delta*ease;
    // At rest let the feet stay planted, but keep the torso facing the camera heading.
    // Limit lag during a fast turn so the knees never face the opposite way.
    yaw = look.yaw-Math.max(-.57,Math.min(.57,wrap(look.yaw-yaw)));
    const gait=!grounded ? (p.gliding?'glide':'air') : speed<.15 ? 'idle' :
      amount>.5 ? 'CrouchWalk' : walk>.5 ? 'Walk' : 'Run';
    const switchStep=!reset && (gait!==previousGait || (reverse && grounded && gait!=='idle'));
    if (switchStep && grounded && gait!=='idle') {
      const direction=compass[Math.round(cycle(heading/(2*Math.PI))*8)%8];
      stride=matchPhase(clips[gait+direction],joints,stride);
    }
    previousGait=gait;
    layer('idle',cycle(time/clips.idle.duration),1,0);
    layer('crouch',cycle(time/clips.crouch.duration),amount,0);
    directional('Run',moving);
    directional('Walk',moving*walk);
    directional('CrouchWalk',moving*amount);
    if (turning<.42) {
      const w=envelope(turning,.42,.12)*(1-moving);
      layer('turn'+turnSide,turning/.42,w*(1-amount),0);
      layer('low'+turnSide,turning/.42,w*amount,0);
    }
    const air = age(time,airborne);
    if (!grounded) {
      layer('jump',.06+Math.min(air,.45)*.55,clamp(air/.11),0);
      layer('fall',cycle(air),clamp((air-.26)/.18),0);
      if (p.gliding) layer('glide',cycle(air/clips.glide.duration),clamp(air/.18),0);
    } else {
      const t = age(time,landed);
      if (t<.32) layer('land',t/.32,envelope(t,.32,.11)*(1-.55*moving),0);
    }

    lower(time,reset,switchStep ? (reverse?.105:.135) : 0);
    const blades=!!p.bsActive || state.weapon==='bladestorm';
    const mode = blades?'blades':state.weapon==='melee' ? 'melee' : state.weapon==='phantom' ? 'phantom' : 'vandal';
    const switchMode=mode!==previousMode;
    const prefix = mode+'.';
    const idle=blades?'blades.Idle':prefix+'idle';
    layer(idle,cycle(time/clips[idle].duration),1,1);
    if (!blades) layer(prefix+'low', cycle(time/clips[prefix+'low'].duration),amount,1);
    if (state.ads && mode!=='melee' && !blades) {
      layer(prefix+'ads',0,state.ads*(1-amount),1);
      layer(prefix+'lowAds',0,state.ads*amount,1);
    }
    const start = p.equipTick == null ? null : p.equipTick/128;
    const quick=blades && state.quickEquip===true;
    const equipKey=blades?(quick?'blades.QuickEquip':'blades.Equip'):prefix+'equip';
    const equipped = age(time,start), duration=blades?clips[equipKey].duration:mode==='melee'?.75:rifleEquipSeconds;
    if (reset || start!==previousEquip || mode!==previousMode) cancelledAt=undefined;
    previousMode=mode;
    previousEquip=start;
    const reload=!blades && state.reload!=null && state.reload>=0 && mode!=='melee';
    const hit=state.hit;
    const attacking=mode==='melee' ? hit && !hit.inspect && hit.at>=(start??0) :
      reload || state.shot>=(start??0) || state.ads>.01;
    if (attacking) cancelledAt ??= time;
    let equipPull=0;
    if (equipped>=0 && equipped<duration) {
      const fade=cancelledAt==null?1:1-smooth(clamp((time-cancelledAt)/.1));
      const phase=equipped/duration, weight=fade*envelope(equipped,duration,.15);
      layer(equipKey,phase,weight,1);
      // The equip export has no GNTP track. Match the grip and release
      // frames in the two TP clips, sampling the same clock as the wrist.
      if (!blades && mode!=='melee' && !attacking && cancelledAt==null) {
        const frame=phase*(clips[prefix+'equip'].frames-1);
        const pull=mode==='vandal'?(frame-4)/3:(frame-10)/3;
        const release=mode==='vandal'?(17-frame)/2.5:(16-frame)/2.5;
        equipPull=weight*smooth(clamp(Math.min(pull,release)));
      }
    }
    if (blades) {
      if (state.shot>=(start??0)) {
        const index=p.bsLastThrow??state.kit?.throwIndex??1;
        const burst=p.bsLastBurst===Math.round(state.shot*128) || state.kit?.burst;
        action(burst?'blades.RightClickAttack':index%2?'blades.Attack01':'blades.Attack02',time-state.shot,.075);
      }
    } else if (mode==='melee') {
      if (attacking)
        action(prefix+(hit.heavy?'heavy':'swing'+((hit.combo||0)%4)),time-hit.at,hit.heavy?.16:.105,hit.heavy?1:.5);
    } else if (reload) action(prefix+'reload',state.reload,.11,state.reloadDuration||2.5);
    else {
      const t = age(time,state.shot);
      if (t<.24 && state.shot>=(start??0)) action(prefix+'fire',t,.055,.24);
    }
    const currentAction=blades?state.shot:reload?'reload':mode==='melee' && attacking ? hit.at : null;
    const interrupted=previousAction!=null && previousAction!==currentAction;
    upper(time,reset,switchMode?.12:interrupted?.075:0);
    previousAction=currentAction;
    updraft.at=state.kit?.updraft?.at;
    const up=age(time,updraft.at);
    playAbility(clips,layer,updraft,time);
    playAbility(clips,layer,state.ability,time);
    const d = state.kit?.dash;
    if (d && d.at!==dash) {
      dash=d.at;
      dashDir=velocity>2 ? compass[Math.round(cycle(heading/(2*Math.PI))*8)%8] : compass.includes(d.dir)?d.dir:'N';
      burstSlot.clip='dash'+dashDir;
    }
    const burst = age(time,dash), dashWeight=envelope(burst,.46,.085);
    const pitch=Math.max(-1.39,Math.min(1.39,look.pitch))*(mode==='melee'?.65:1);
    if (dashWeight>0) {
      // Keep the 1P torso under the camera. The unmodified 3P dash can
      // lower the neck by 50 cm and move the waist outside the cut mesh.
      if (localBones) {
        for (let i=0;i<localBones.length;i++) {
          localBones[i].position.copy(bones[i].position);
          localBones[i].quaternion.copy(bones[i].quaternion);
        }
      }
      burstSlot.at=dash;
      playAbility(clips,layer,burstSlot,time);
    }
    const wind=Math.max(envelope(up,.75,.11),dashWeight);
    bend(pitch*(1-wind));
    upAxis.set(0,0,1).applyQuaternion(end.copy(splitter.quaternion).invert());
    spine.quaternion.premultiply(rot.setFromAxisAngle(upAxis,look.yaw-yaw));
    if (dashWeight>0 && localBones) {
      // Blend the leg motion, but keep the hip translation and torso tilt
      // close to locomotion. Use a separate skeleton only during the burst.
      for (let i=0;i<localBones.length;i++) {
        const b=localBones[i], src=bones[i];
        const weight=spec.upper[i] || src===splitter ? .1 : .65;
        b.position.lerp(src.position,weight);
        b.quaternion.slerp(src.quaternion,weight);
      }
      bendSpine(pitch*.9,localSplitter,localChain);
      upAxis.set(0,0,1).applyQuaternion(end.copy(localSplitter.quaternion).invert());
      localChain[0].quaternion.premultiply(rot.setFromAxisAngle(upAxis,.9*(look.yaw-yaw)));
    }
    const face=mode==='melee'?'face.Melee':'face.Idle';
    layer(face,cycle(time/clips[face].duration),1,2);
    if (state.ads) layer('face.ADS',cycle(time/clips['face.ADS'].duration),state.ads,2);
    const shot=age(time,state.shot);
    if (shot<.44 && mode!=='melee') layer(state.ads>.5?'face.ADS_Firing':'face.Firing',shot,envelope(shot,.44,.12),2);
    const bladePose=blades?{time,quick,equip:cancelledAt==null?equipped:Infinity,
      count:p.bsKnives??state.kit?.knives??5}:null;
    return {yaw, wind:Math.max(envelope(up,.65,.16),dashWeight), mode, equipPull, dashWeight,bladePose};
  }
  return update;
}
