'use strict';
const crypto=require('node:crypto');
const dgram=require('node:dgram');
const os=require('node:os');
const {isIPv4}=require('node:net');
const {Match,options,profile}=require('./mp-match.cjs');
const PORT=27841;
function addresses(){
  const list=[];
  for(const [name,items] of Object.entries(os.networkInterfaces())){
    for(const {family,internal,address} of items){
      if(family!=='IPv4'||internal||address.startsWith('169.254.'))continue;
      list.push({name,address,tailscale:/tailscale/i.test(name)});
    }
  }
  return list.sort((a,b)=>Number(b.tailscale)-Number(a.tailscale));
}
function valid(ip){
  return typeof ip==='string'&&isIPv4(ip)&&+ip.split('.')[0]>0 && +ip.split('.')[0]<224 &&
    !ip.endsWith('.255')&&!ip.startsWith('169.254.');
}
function invite(ip,key){
  if(!valid(ip))throw Error('Enter the host IPv4 address');
  return 'OA1-'+Buffer.concat([Buffer.from(ip.split('.').map(Number)),key]).toString('base64url');
}
function decode(code){
  if(typeof code!=='string'||!/^OA1-[\w-]{27}$/.test(code))throw Error('Invalid room code');
  const bytes=Buffer.from(code.slice(4),'base64url');
  const ip=bytes.subarray(0,4).join('.');
  if(!valid(ip)||bytes.toString('base64url')!==code.slice(4))throw Error('Invalid room code');
  return {ip,key:bytes.subarray(4)};
}

// Each direction has its own key. The authenticated sequence rejects stale packets.
function channel(secret,host){
  const derive=tag=>crypto.createHmac('sha256',secret).update(tag).digest();
  const tx=derive(host?'state':'input'),rx=derive(host?'input':'state');
  let sent=0,received=0;
  return {
    seal(message){
      const nonce=crypto.randomBytes(12);
      nonce.writeUInt32BE(++sent,8);
      const cipher=crypto.createCipheriv('aes-256-gcm',tx,nonce);
      return Buffer.concat([nonce,cipher.update(JSON.stringify(message)),cipher.final(),cipher.getAuthTag()]);
    },
    open(buf){
      if(buf.length<30||buf.length>1400)return;
      const seq=buf.readUInt32BE(8);
      if(seq<=received)return;
      try{
        const cipher=crypto.createDecipheriv('aes-256-gcm',rx,buf.subarray(0,12));
        cipher.setAuthTag(buf.subarray(-16));
        const msg=JSON.parse(Buffer.concat([cipher.update(buf.subarray(12,-16)),cipher.final()]).toString());
        if(!msg||typeof msg!=='object')return;
        received=seq;
        return msg;
      }catch{return;}
    }
  };
}

function room(init,emit,port=PORT){
  const {host,physics,maps}=init;
  let cfg=options(init.cfg),players=[null,null],peer,wire,code,game,closed=false;
  let last=performance.now(),next=last,heartbeat=0,ping=0,echo=0,serial=0;
  let ready=false,quota=0,reset=0,timer;
  const socket=dgram.createSocket('udp4');
  const local=host?0:1;
  players[local]=profile(init.player);
  const rotate=()=>{
    const key=crypto.randomBytes(16);
    code=invite(init.external||init.address,key);
    wire=channel(key,true);
    peer=null;
    players[1]=null;
    game=null;
    ping=echo=0;
  };
  if(host){
    if(init.address!=='127.0.0.1'&&!addresses().some(a=>a.address===init.address))throw Error('Network adapter unavailable');
    rotate();
  }else{
    const {ip,key}=decode(init.code);
    peer={address:ip,port};
    wire=channel(key,false);
  }
  function send(data){
    if(!closed&&peer)socket.send(wire.seal(data),peer.port,peer.address);
  }
  function lobby(){
    const now=Math.floor(performance.now());
    heartbeat=now+180;
    if(host){
      const data={cfg,players,serial,playing:!!game,ping};
      emit({type:'room',...data,code});
      send({...data,stamp:now});
    }else send({player:players[1],echo,ready,serial});
  }
  function close(reason){
    if(closed)return;
    closed=true;
    clearTimeout(timer);
    const release=()=>{try{socket.close();}catch{}};
    // dgram queues the send. Closing immediately can discard the leave notification.
    if(peer&&!reason)socket.send(wire.seal({leave:true}),peer.port,peer.address,release);
    else release();
    if(reason)emit({type:'error',reason});
  }
  socket.on('error',e=>close(e.code==='EADDRINUSE'?'UDP 27841 is already in use':e.message));
  socket.on('message',(buf,remote)=>{
    if(closed||peer&&(remote.address!==peer.address||remote.port!==peer.port))return;
    const now=performance.now();
    if(now>reset){quota=0;reset=now+1000;}
    if(++quota>384)return;
    const msg=wire.open(buf);
    if(!msg)return;
    if(msg.leave){
      if(host){rotate();lobby();}else close('The host closed the room');
      return;
    }
    last=now;
    if(host){
      if(msg.player&&typeof msg.player==='object'){
        const first=!peer;
        peer=remote;
        const pick=profile(msg.player);
        if(game)pick.weapon=players[1].weapon;
        if(!game||pick.weapon===msg.player.weapon)players[1]=pick;
        if(game&&serial===msg.serial&&msg.ready===true)game.ready[1]=true;
        if(first)lobby();
      }
      if(Number.isFinite(msg.echo)&&msg.echo>0&&msg.echo!==echo){
        echo=msg.echo;ping=Math.max(0,Math.min(999,Math.round(now-echo)));
      }
      if(game&&msg.serial===serial&&msg.input)game.input(1,msg.input);
    }else if(msg.state&&msg.serial===serial){
      const s=msg.state;
      if(Array.isArray(s.units)&&s.units.length===(cfg.mode==='bots'?2+cfg.bots:2)&&
        s.units.every(u=>Array.isArray(u)&&u.length===18&&u.every(Number.isFinite)&&[0,1].includes(u[16]))&&
        Array.isArray(s.score)&&s.score.length===2&&s.score.every(Number.isInteger)&&
        [s.tick,s.round,s.left,s.winner].every(Number.isSafeInteger)&&
        (!s.feed||Array.isArray(s.feed)&&s.feed.length===3&&s.feed.every(Number.isSafeInteger))&&
        ['loading','prep','live','result','end'].includes(s.phase))
        emit({type:'state',state:s,serial});
    }else if(msg.cfg&&Array.isArray(msg.players)&&msg.players.length===2&&msg.players.every(Boolean)&&
      [msg.serial,msg.ping,msg.stamp].every(Number.isSafeInteger)){
      if(msg.serial!==serial){ready=false;serial=msg.serial;}
      echo=msg.stamp;
      cfg=options(msg.cfg);
      emit({type:'room',players:msg.players.map(profile),cfg,serial,playing:!!msg.playing,ping:msg.ping});
      lobby();
    }
  });
  function pump(){
    if(closed)return;
    const now=performance.now();
    if(peer&&now-last>8000){
      if(!host)return close('No response from host. Check the code, network and UDP 27841.');
      rotate();lobby();
    }
    if(now>=heartbeat)lobby();
    if(!game)next=now+10;
    else{
      // Advance by elapsed time, not by the number of Windows timer callbacks.
      next=Math.max(next,now-250);
      let publish=false;
      while(next<=now){
        game.step();
        next+=1000/128;
        if(!(game.tick%2))publish=true;
      }
      if(game.phase==='abort'){game=null;lobby();}
      else if(publish){
        const state=game.snapshot();
        emit({type:'state',state,serial});
        send({state,serial});
      }
    }
    timer=setTimeout(pump,Math.max(1,next-performance.now()-.6));
  }
  socket.bind(host?port:0,host?init.address:'0.0.0.0',()=>{next=performance.now();pump();});
  return {close,port:()=>socket.address().port,command(msg){
    if(closed)return;
    if(msg.type==='profile'){
      const player=profile(msg.player);
      if(game&&players[local].weapon!==player.weapon)return;
      players[local]=player;
      if(game)game.players[local]=player;
      lobby();
    }
    if(host&&msg.type==='config'&&!game){cfg=options(msg.cfg);lobby();}
    if(host&&msg.type==='start'&&peer&&!game){
      game=new Match(physics,maps[cfg.map],cfg,players);
      serial++;next=performance.now();lobby();
    }
    if(host&&msg.type==='stop'){game=null;lobby();}
    if(msg.serial!==serial)return;
    if(msg.type==='ready'){
      if(host&&game)game.ready[0]=true;
      else if(!host){ready=true;lobby();}
    }
    if(msg.type==='input'){
      if(host)game?.input(0,msg.input);
      else send({input:msg.input,serial,echo});
    }
  }};
}
module.exports={addresses,invite,decode,channel,room};
