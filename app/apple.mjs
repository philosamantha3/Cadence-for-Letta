import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';

const binary=fileURLToPath(new URL('../../MacOS/VoiceRenderer',import.meta.url));
const helper=existsSync(binary)?binary:process.env.VOICE_LOCAL_ONLY==='1'?process.env.VOICE_RENDERER:null;
const waiting=[];
let worker,current,loaded,expiry,watchdog;

function finish(ok){
  clearTimeout(watchdog);
  const job=current;
  current=null;
  if(!job)return;
  const {ws,started,request,fallback}=job;
  if(ok)loaded=request.voice;
  if(ws?.readyState!==1)return;
  if(!started)return fallback();
  // Never replay a partially delivered phrase using the file fallback.
  ws.send(JSON.stringify(ok?{type:'done'}:{type:'error',reason:'Voice playback stopped. Use Read aloud to try again.'}));
  ws.close();
}

function start(){
  const proc=worker=spawn(helper,[],{stdio:['pipe','pipe','ignore']});
  proc.on('error',()=>{});
  proc.stdin.on('error',()=>{});
  createInterface({input:proc.stdout}).on('line',line=>{
    if(proc!==worker||!current)return;
    let data;
    try{data=JSON.parse(line)}catch{return}
    if(data.id!==current.request.id)return;
    if(data.status){
      finish(data.status==='done');pump();return;
    }
    const ws=current.ws;
    if(!data.pcm||ws?.readyState!==1)return;
    current.started=true;
    ws.send(Buffer.from(data.pcm,'base64'));
  });
  proc.once('close',()=>{
    if(proc!==worker)return;
    worker=null;loaded=null;
    finish(false);
    for(const job of waiting.splice(0))if(job.ws?.readyState===1)job.fallback();
  });
}

function pump(){
  if(current)return;
  clearTimeout(expiry);
  while(waiting.length){
    const job=waiting.shift();
    if(job.ws&&job.ws.readyState!==1)continue;
    if(job.request.warm&&job.request.voice===loaded)continue;
    current=job;
    if(!worker)start();
    watchdog=setTimeout(()=>worker?.kill(),12000);
    worker.stdin.write(JSON.stringify(job.request)+'\n');
    return;
  }
  expiry=setTimeout(stopApple,600000);
  expiry.unref();
}

export function stopApple(){
  clearTimeout(expiry);clearTimeout(watchdog);
  worker?.kill();worker=null;loaded=null;current=null;waiting.length=0;
}

export function appleSpeech(entry,ws,text,fallback){
  if(!helper||!entry||waiting.length>=8)return fallback?.();
  const warm=!ws,voice=entry.name;
  if(warm&&(current||waiting.length||loaded===voice))return;
  waiting.push({ws,fallback,started:false,request:{
    id:randomUUID(),voice,locale:entry.locale,text:warm?'Ready.':text,warm
  }});
  pump();
}
