'use strict';
const {room}=require('./mp-room.cjs');
const port=process.parentPort;
const emit=data=>port.postMessage(data);
let active;
port.on('message',({data})=>{
  try{
    if(data.type==='init'){
      active=room({...data,physics:require(data.physicsFile)},emit);
    }else if(data.type==='leave'){
      active?.close();
      setTimeout(()=>process.exit(0),50);
    }else active?.command(data);
  }catch(error){emit({type:'error',reason:error.message});}
});
