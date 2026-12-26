// Loop back this app's synthesized audio only. No microphone, chat or speaker.
import assert from 'node:assert/strict';
import {WebSocket} from '../app/dependencies.mjs';
import {once} from 'node:events';
import {spawnSync} from 'node:child_process';
import {setTimeout as wait} from 'node:timers/promises';
const origin=process.env.VOICE_URL||'http://127.0.0.1:18541';
const profile=process.env.VOICE_PROFILE||'classic';
async function connect(path,config){
  const ws=new WebSocket(origin.replace(/^http/,'ws')+'/'+path,{origin});
  await once(ws,'open');
  ws.send(JSON.stringify({profile,...config}));return ws;
}
async function say(voice,text){
  const ws=await connect('speak',{voice,text}),parts=[];
  ws.on('message',(data,binary)=>{if(binary)parts.push(data)});
  await once(ws,'close');
  assert(parts.length);
  const out=spawnSync('/opt/homebrew/bin/ffmpeg',['-loglevel','error','-f','s16le','-ar','24000','-ac','1','-i','pipe:0','-ar','16000','-f','s16le','pipe:1'],{input:Buffer.concat(parts)});
  assert.equal(out.status,0);
  const samples=new Int16Array(out.stdout.buffer,out.stdout.byteOffset,out.stdout.length/2);
  const peak=samples.reduce((p,x)=>Math.max(p,Math.abs(x)),1);
  return Float32Array.from(samples,x=>x/peak);
}
const timeout=setTimeout(()=>{throw Error('Barge-in test timed out')},120000);
const voice=process.env.VOICE_REPLY||'Daniel';
// Load the installed Apple voices just as the client does at startup.
const catalog=await fetch(origin+'/api',{method:'POST',headers:{origin,'X-Voice':'1','Content-Type':'application/json'},body:JSON.stringify({op:'voices'})});
assert.equal(catalog.status,200);
const reply=await say(voice,'The ferry leaves the pier every afternoon. You can see the lighthouse and the fishing boats in the harbor.');
const question=await say('Samantha','Wait a minute. Read the last paragraph again.');
const followup=await say('Daniel','What time is the meeting tomorrow?');
const ws=await connect('listen',{mode:'auto',pause:900});
const turns=[],starts=[];
let now=0,playing=false,cut=Infinity;
ws.on('message',d=>{
  const e=JSON.parse(d);
  if(e.type==='error')throw Error(e.reason);
  if(e.type==='start'){
    starts.push(e);
    if(playing){
      cut=now;playing=false;ws.send('S');
    }
  }
  if(e.type==='final')turns.push(e);
});
await once(ws,'message');
async function simulate({input,at,echo=.25,delay=95,room=.32}){
  const overlap=at<reply.length/16;
  const startCount=starts.length,turnCount=turns.length;
  playing=true;cut=Infinity;ws.send('P');
  const duration=Math.max(reply.length/16,at+(input?.length||0)/16)+1800;
  const ref=new Float32Array(Math.ceil(duration*16)+320);
  for(now=0;now<duration;now+=20){
    if(playing&&now*16>=reply.length){playing=false;ws.send('S')}
    const packet=Buffer.alloc(playing?1280:640);
    for(let j=0;j<320;j++){
      const i=now*16+j,k=i-delay*16;
      ref[i]=playing?(reply[i]||0)*.65:0;
      const roomSound=(ref[k]||0)+room*(ref[k-456]||0)+room*.6*(ref[k-1211]||0);
      const mic=echo*roomSound+.22*(input?.[i-at*16]||0);
      packet.writeInt16LE(Math.round(mic*32767),j*2);
      if(playing)packet.writeInt16LE(Math.round(ref[i]*32767),640+j*2);
    }
    ws.send(packet);
    // Keep a playback clock for measuring the interrupt, then drain silence.
    if(playing&&input&&overlap)await wait(20);
    else if(now%80===0)await wait(2);
  }
  const end=Date.now()+12000;
  if(input)while(turns.length===turnCount&&Date.now()<end)await wait(30);
  await wait(180);
  assert.equal(starts.length,startCount+Number(!!input),'Unexpected speech start');
  assert.equal(turns.length,turnCount+Number(!!input),'Wrong number of transcripts');
  if(!input)return;
  assert.equal(starts.at(-1).barge,overlap);
  if(overlap){
    assert(cut>=at&&cut-at<1100,'Expected prompt interruption');
    console.log('Playback stopped after',cut-at,'ms of overlapping input');
  }
  const {text,engine}=turns.at(-1);
  if(profile==='balanced')assert(['Whisper large-v3 Turbo','Qwen3-ASR'].includes(engine));
  else assert.equal(engine,'Qwen3-ASR');
  assert(!('review' in turns.at(-1)));
  console.log(text);
  assert.doesNotMatch(text,/ferry|harbor|fishing|lighthouse/i);
  return text;
}
for(const delay of [30,135,320])await simulate({at:0,delay});
console.log('Three reflected playback tests passed without self-interruption.');
for(const echo of [0,.28]){
  const text=await simulate({input:question,at:1200,echo});
  assert.match(text,/wait/i);
  assert.match(text,/paragraph/i);
}
const next=await simulate({input:followup,at:Math.ceil(reply.length/320)*20+40});
assert.match(next,/meeting tomorrow/i);
console.log('Follow-up speech detected on the same microphone.');
ws.close();clearTimeout(timeout);
