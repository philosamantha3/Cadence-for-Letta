// Local synthetic tests only. No browser microphone and no agent connection.
import assert from 'node:assert/strict';
import {WebSocket} from '../app/dependencies.mjs';
import {spawnSync} from 'node:child_process';
import {once} from 'node:events';
const host=process.env.VOICE_URL||'http://127.0.0.1:18541';
const timer=setTimeout(()=>{throw Error('Recognition test timed out')},90000);

async function open(route,config){
  const ws=new WebSocket(host.replace(/^http/,'ws')+'/'+route,{origin:host});
  await once(ws,'open');ws.send(JSON.stringify(config));return ws;
}
async function sample(voice,text){
  const ws=await open('speak',{voice,text});
  const parts=[];
  ws.on('message',(data,binary)=>{if(binary)parts.push(data)});
  await once(ws,'close');
  assert(parts.length);
  const out=spawnSync('/opt/homebrew/bin/ffmpeg',['-loglevel','error','-f','s16le','-ar','24000','-ac','1','-i','pipe:0','-ar','16000','-f','s16le','pipe:1'],{input:Buffer.concat(parts)});
  assert.equal(out.status,0);
  return Buffer.concat([Buffer.alloc(9600),out.stdout,Buffer.alloc(64000)]);
}
function send(ws,pcm){
  for(let i=0;i<=pcm.length-640;i+=640)ws.send(pcm.subarray(i,i+640));
}
async function transcribe(audio,mode='draft',discard,options={}){
  const ws=await open('listen',{mode,pause:1300,words:['Atlas','River','Nova'],...options});
  const events=[];
  return new Promise((resolve,reject)=>{
    ws.on('message',data=>{
      const e=JSON.parse(data);
      events.push(e);
      if(e.type==='ready'){
        if(discard){send(ws,discard);ws.send('X')}
        send(ws,audio);
        if(mode!=='auto')ws.send('F');
      }
      if(e.type==='error'){ws.close();reject(Error(e.reason))}
      if(['final','empty'].includes(e.type)){
        ws.close();resolve({events,...e});
      }
    });
  });
}
function background(fn){
  const data=Buffer.alloc(96000);
  for(let i=0;i<data.length/2;i++)data.writeInt16LE(Math.round(32767*fn(i/16000)),2*i);
  return data;
}
let seed=15723;
const rand=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/2147483648-1};
for(const fn of [
  ()=>0,()=>rand()*.012,t=>.02*Math.sin(240*Math.PI*t)+rand()*.001,
  t=>Math.exp(-120*(t%.17))*rand()*.3,t=>.1*Math.sin(880*Math.PI*t)*(t>.3&&t<.8),
  t=>Math.sin(600*Math.PI*t)*Math.exp(-35*(t%.7))*.5,
  t=>.14*Math.sin(444*Math.PI*t)*Math.exp(-18*(t%.24))*(t>.35&&t<.95),
  t=>rand()*.03*(t>.4&&t<1.4)
]){
  const result=await transcribe(background(fn));
  assert.equal(result.type,'empty');
  assert(!result.events.some(e=>e.text));
}
console.log('Silence and seven non-speech sounds produced no captions or prompts.');
const okay=await sample('Samantha','Okay.');
const sentence=await sample('Daniel','Please read the last paragraph again.');
const quiet=Buffer.from(sentence);
for(let i=0;i<quiet.length-1;i+=2)quiet.writeInt16LE(Math.round(quiet.readInt16LE(i)/40),i);
const [a,b]=await Promise.all([transcribe(okay,'hold'),transcribe(quiet,'auto')]);
assert.equal(a.engine,'Qwen3-ASR');assert.equal(b.engine,'Qwen3-ASR');
assert(!('review' in a));assert(!('review' in b));
assert.match(a.text,/^ok(ay)?[.!?]?$/i);
assert.match(b.text,/last paragraph/i);
assert(!/okay/i.test(b.text));
const reset=await transcribe(okay,'auto',sentence);
assert.match(reset.text,/^ok(ay)?[.!?]?$/i);
assert(!reset.events.some(e=>e.text&&/paragraph/i.test(e.text)));
console.log('Genuine “okay”, quiet speech, concurrent sessions and reset passed.');
// A client reloading after a Whisper trial can have obsolete choices in storage.
const legacy=await transcribe(sentence,'auto',null,{engine:'large-v3-turbo',hints:'Not a real vocabulary'});
assert.equal(legacy.engine,'Qwen3-ASR');
assert.equal(legacy.type,'final');
assert.match(legacy.text,/paragraph/i);
assert(!('review' in legacy));
console.log('Stale model choices cannot change the restored Qwen pipeline.');
const prime=await fetch(host+'/api',{method:'POST',headers:{origin:host,'X-Voice':'1','Content-Type':'application/json'},
  body:JSON.stringify({op:'prime',profile:'balanced'})});
assert.equal(prime.status,200);
const [classic,balanced]=await Promise.all([
  transcribe(sentence,'auto',null,{profile:'classic'}),
  transcribe(sentence,'auto',null,{profile:'balanced'})]);
assert.equal(classic.engine,'Qwen3-ASR');
assert.equal(balanced.engine,'Whisper large-v3 Turbo');
for(const result of [classic,balanced]){
  assert.match(result.text,/paragraph/i);
  assert(!('review' in result));
}
console.log('Concurrent Classic and Balanced sessions stayed separate.');
clearTimeout(timer);
