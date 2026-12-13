const t=window.__aimLang.t;
const $=id=>document.getElementById(id);
const api=window.multiplayer,collection=window.__aimRoundCollection;
let host=false,connected=false,serial=0,match,latest,generation=0,room,starting=false;
const send=(type,data={})=>api.send({type,serial,...data});
const error=message=>$('error').textContent=message;
const settings=['map','mode','rank','bots','limit'];
const config=()=>({map:$('map').value,mode:$('mode').value,rank:$('rank').value,
  bots:+$('bots').value,limit:Math.min(50,Math.max(1,Math.trunc(+$('limit').value)||10))});
function profile(){
  const weapon=$('weapon').value;
  return {name:$('name').value.trim()||'Jett',weapon,
    skin:collection.equipped(weapon),melee:collection.equipped('melee')};
}
function waiting(on){
  $('join').disabled=$('host').disabled=on;
  $('join').textContent=on&&!host?t('Connecting…'):t('Join');
}
function connect(isHost){
  host=isHost;
  waiting(true);error('');
  localStorage.setItem('mp-name',profile().name);
  send('init',{host,address:$('address').value,external:$('external').value.trim(),
    code:$('invite').value.trim(),player:profile(),cfg:config()});
}
function finish(){
  generation++;starting=false;
  collection.close();
  $('collection').onclick=null;
  match?.dispose();match=null;latest=null;
  document.exitPointerLock();
  $('game').hidden=true;
  $('pause').hidden=true;
  $('menu').hidden=false;
}
function leave(message=''){
  send('leave');
  connected=false;room=null;
  finish();waiting(false);
  $('connect').hidden=false;
  $('room').hidden=true;
  $('code').value='';
  error(message);
}
function display(cfg){
  $('ai').hidden=cfg.mode!=='bots';
  $('mapTitle').textContent=$('map').selectedOptions[0].textContent;
  document.querySelector('.hero').style.backgroundImage='url(/aim-maps/'+cfg.map+'.cover.webp)';
}
async function start(data){
  const token=++generation;
  serial=data.serial;
  starting=true;
  $('game').hidden=false;$('menu').hidden=true;
  $('banner').textContent=t('Loading')+' · '+$('mapTitle').textContent;
  for(const id of ['clock','feed','ally','status','ping'])$(id).textContent='';
  $('stop').hidden=!host;
  $('resume').hidden=false;
  $('resume').textContent=t('Ready · Play');
  $('heading').textContent=t('Equipment');
  $('weapon').value=data.players[host?0:1].weapon;
  try{
    const {createGame}=await import('./game.mjs');
    if(token!==generation)return;
    const game=await createGame({$,send,host,room:data,map:info.maps[data.cfg.map],player:profile(),fail:leave});
    if(token!==generation){game.dispose();return;}
    match=game;starting=false;
    $('collection').onclick=()=>collection.open($('collection'),{
      slots:[profile().weapon,'melee'],
      skinWeapon:async()=>game.slot(),
      previewSkin:game.previewSkin,
      cancelPreview:game.cancelPreview,
      async refreshSkin(){
        const player=profile();
        await game.equip(player);
        if(game===match)send('profile',{player});
        return true;
      }
    });
    match.sync(room);
    if(latest)match.receive(latest);
    match.pause();
  }catch(e){console.error(e);if(token===generation)leave(t('Failed to load match')+' · '+e.message);}
}
function update(data){
  if(data.type==='error')return leave(t(data.reason));
  if(data.type==='state'){
    if(data.serial===serial&&room?.playing){latest=data.state;match?.receive(latest);}
    return;
  }
  if(data.type!=='room')return;
  if(!connected){
    connected=true;
    $('room').hidden=false;
    $('connect').hidden=true;
    $('share').hidden=$('start').hidden=!host;
    $('rules').disabled=!host;
  }
  room=data;
  // A dropped lobby packet must not leave the guest on an old match.
  if(data.playing&&(starting||match)&&data.serial!==serial)finish();
  if(data.playing&&match){match.sync(data);return;}
  if(!host||!$('rules').contains(document.activeElement)){
    for(const id of settings)$(id).value=data.cfg[id];
    display(data.cfg);
  }
  if(host)$('code').value=data.code;
  $('members').textContent=data.players.map((p,i)=>p?
    (i?'02':'01')+'   '+p.name+'   ·   Jett   /   '+p.weapon+(i?'   ·   '+data.ping+' ms':'   ·   '+t('Host')):'02   '+t('Open slot')).join('\n');
  $('waiting').textContent=!host?t('The host starts the match'):data.players[1]?t('Both players are in the room'):t('Waiting for a second player…');
  $('start').disabled=!data.players[1];
  if(!data.playing){
    if(match||starting)finish();
    return;
  }
  if(!starting)start(data);
}
let info;
try{
  info=await api.info();
  for(const {name,address} of info.addresses)$('address').add(new Option(name+' · '+address,address));
  $('address').add(new Option(t('This PC')+' · 127.0.0.1','127.0.0.1'));
  for(const rank of info.ranks)$('rank').add(new Option(rank[0].toUpperCase()+rank.slice(1),rank));
  for(let i=1;i<=5;i++)$('bots').add(new Option(i,i));
  $('bots').value=3;$('rank').value='gold';
  $('name').value=localStorage.getItem('mp-name')||'';
  $('host').onclick=()=>connect(true);
  $('join').onclick=()=>connect(false);
  $('invite').oninput=()=>{
    const v=$('invite').value.trim();
    if(!/^OA1-[\w-]{27}$/.test(v)){$('destination').textContent=t('Paste the full room code');return;}
    const bytes=atob(v.slice(4).replaceAll('-','+').replaceAll('_','/'));
    $('destination').textContent=t('Host')+' · '+Array.from(bytes.slice(0,4),c=>c.charCodeAt(0)).join('.')+' · UDP 27841';
  };
  $('copy').onclick=async()=>{
    $('code').select();
    try{await navigator.clipboard.writeText($('code').value);$('copy').textContent=t('Copied');}
    catch{$('copy').textContent=t('Press Ctrl+C');}
    setTimeout(()=>$('copy').textContent=t('Copy code'),1800);
  };
  $('leave').onclick=$('quit').onclick=()=>leave();
  $('start').onclick=()=>send('start');
  $('stop').onclick=()=>send('stop');
  $('resume').onclick=()=>match?.resume();
  $('weapon').onchange=()=>send('profile',{player:profile()});
  $('rules').onchange=()=>{const cfg=config();$('limit').value=cfg.limit;display(cfg);send('config',{cfg});};
  api.listen(update);
  window.addEventListener('pagehide',()=>send('leave'));
}catch(e){console.error(e);error(t('Could not open Multiplayer')+' · '+e.message);}
