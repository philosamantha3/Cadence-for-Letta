// Exercise the real speech services without sending a Letta message or opening a microphone.
import {WebSocket} from '../app/dependencies.mjs';
import {strict as assert} from 'node:assert';
import {spawnSync} from 'node:child_process';
const host=process.env.VOICE_URL||'http://127.0.0.1:18541';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function open(name,config,receive){
  const ws=new WebSocket(host.replace(/^http/,'ws')+'/'+name,{origin:host});
  ws.on('open',()=>ws.send(JSON.stringify(config)));
  ws.on('message',(m,b)=>receive(b?m:JSON.parse(m),ws));
  return ws;
}
const timer=setTimeout(()=>{console.error('Speech timeout');process.exit(1)},100000);
for(const voice of ['Samantha','Serena']){
  const speech=await new Promise((resolve,reject)=>{
    const chunks=[];
    open('speak',{voice,text:'The garden is open for visitors every morning.'},m=>{
      if(Buffer.isBuffer(m))chunks.push(m);
      else if(m.type==='done')resolve(Buffer.concat(chunks));
      else reject(Error(m.reason));
    });
  });
  assert(speech.length>30000);
  const pcm=spawnSync('/opt/homebrew/bin/ffmpeg',['-loglevel','error','-f','s16le','-ar','24000','-ac','1','-i','pipe:0','-ar','16000','-f','s16le','pipe:1'],{input:speech}).stdout;
  console.log('Voice',voice,'seconds',speech.length/48000);
  const sample=Buffer.concat([Buffer.alloc(9600),pcm,Buffer.alloc(48000)]);
  await new Promise((resolve,reject)=>{
    const mode=voice==='Serena'?'auto':'hold';
    let started=false;
    open('listen',{mode,pause:900},async(m,ws)=>{
      if(m.type==='ready'){
        for(let i=0;i<=sample.length-640&&ws.readyState===1;i+=640){
          ws.send(sample.subarray(i,i+640));await sleep(19);
        }
        if(mode==='hold')ws.send('F');
      }else if(m.type==='start')started=true;
      else if(m.type==='error')reject(Error(m.reason));
      else if(m.type==='empty')reject(Error('Empty transcript'));
      else if(m.type==='final'){
        console.log('Transcript',m.engine,m.text);
        assert.equal(m.engine,'Qwen3-ASR');
        assert.match(m.text,/garden/i);
        if(mode==='auto')assert(started);
        ws.close();resolve();
      }
    });
  });
}
clearTimeout(timer);
