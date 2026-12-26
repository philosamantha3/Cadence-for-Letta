// No agent, microphone, or audio output. Use the actual host synthesis socket,
// a virtual playback sink, and the same queue as the Mac web view.
import {WebSocket as Socket} from '../app/dependencies.mjs';
import {Speaker} from '../app/public/audio.js';
import {strict as assert} from 'node:assert';
const host=process.env.VOICE_URL||'http://127.0.0.1:18541';
const {catalog}=await (await fetch(host+'/api',{method:'POST',headers:{origin:host,'X-Voice':'1','Content-Type':'application/json'},body:'{"op":"voices"}'})).json();
const names=['Jamie (Premium)','Zoe (Premium)','Nathan (Enhanced)','Evan (Enhanced)','Lee (Premium)','Alex','Daniel','Allison','Allison (Enhanced)','Ava (Premium)','Moira','Joelle (Enhanced)','Matilda (Premium)','Samantha'].filter(v=>catalog.some(c=>c.name===v));
assert(names.length>0,'At least one English voice is required');
const first=names[0],second=names.includes('Ava (Premium)')?'Ava (Premium)':first;
console.log('macOS catalog:',catalog.length);
for(const voice of names){
  assert(catalog.find(row=>row.name===voice),voice+' unavailable');
  const seconds=await new Promise((resolve,reject)=>{
    let total=0,audible=0;
    const ws=new Socket(host.replace(/^http/,'ws')+'/speak',{origin:host});
    ws.on('open',()=>ws.send(JSON.stringify({voice,text:'This is the first sentence. Here comes the second sentence. Now we have reached the end of the test.'})));
    ws.on('message',(buf,binary)=>{
      if(binary){
        total+=buf.length;
        for(let i=0;i+1<buf.length;i+=2)if(Math.abs(buf.readInt16LE(i))>200)audible++;
      }
      else if(JSON.parse(buf).type==='error')reject(Error(voice+' returned no audio'));
      else if(audible<12000)reject(Error(voice+' generated silence'));
      else resolve(total/48000);
    });
    ws.on('error',reject);
  });
  assert(seconds>3,voice+' cut off early');
  console.log(voice,seconds.toFixed(2),'seconds');
}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const buffers=[];
globalThis.location=new URL(host);
globalThis.WebSocket=class extends Socket{
  constructor(url){super(url,{origin:host})}
};
globalThis.AudioContext=class{
  state='running';currentTime=0;
  createGain(){return {connect(){}}}
  createBuffer(c,n,rate){return {duration:n/rate,getChannelData:()=>new Float32Array(n)}}
  createBufferSource(){
    const src={connect(){},start(t,offset=0){this.t=t;this.offset=offset;buffers.push(this)},stop(){this.stopped=true}};
    return src;
  }
};
const capped=Date.now()+30000;
async function waitFor(f){
  while(!f()){assert(Date.now()<capped,'timed out while waiting for the next phrase');await sleep(20)}
}
const faults=[];
const player=new Speaker(()=>{},e=>faults.push(e));
for(const sentence of ['The first part of the answer has several words.','Here is the second part, delivered after a pause in the stream.','Finally, I can finish the last thought and speak until the end.']){
  player.append(sentence,first);
  await waitFor(()=>!player.ws);
  await sleep(60);
}
assert.equal(faults.length,0);assert(buffers.length>=3);assert(player.busy);
for(const [index,source] of buffers.entries()){
  assert.equal(source.stopped,undefined);
  if(index>0)assert(Math.abs(source.t-buffers[index-1].t-buffers[index-1].buffer.duration)<.005);
  source.onended();
  assert.equal(player.busy,index!==buffers.length-1);
}
console.log('Continuous delayed reply',buffers.length,'buffers,',buffers.reduce((n,s)=>n+s.buffer.duration,0).toFixed(2),'seconds');
const before=buffers.length;
player.setHeld(true);
player.append('I can still read the answer when the room goes quiet.',second);
assert(!player.ws);assert.equal(buffers.length,before);
player.setHeld(false);
await waitFor(()=>!player.ws);
assert(buffers.length>before);
const original=buffers[before],count=buffers.length;
const {activate}=await import('../app/public/audio.js');
const context=activate();
context.currentTime=original.t+.15;
player.setHeld(true);
assert(original.stopped);
player.append('Here is the rest of the reply after another pause.',second);
context.currentTime+=2;
player.setHeld(false);
await waitFor(()=>!player.ws);
const [restart,tail]=buffers.slice(count);
assert.equal(restart.buffer,original.buffer);
assert(Math.abs(restart.offset-.15)<.0001);
assert(Math.abs(tail.t-restart.t-restart.buffer.duration+restart.offset)<.0001);
for(const b of buffers.slice(count))b.onended();
assert(!player.busy);assert.deepEqual(faults,[]);
console.log(second, 'delivered the held answer, resumed mid-phrase and played the ending.');
