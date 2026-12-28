import {mkdtempSync,readFileSync,unlinkSync,rmdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {spawn,execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {support} from './dependencies.mjs';
import {check} from './agents.mjs';
import {appleSpeech,stopApple} from './apple.mjs';

export const voices=['Serena','Vivian','Ryan','Aiden','Sohee','Ono_Anna','Dylan','Eric','Uncle_Fu'];
export const macVoices=['Samantha','Moira','Karen','Daniel','Tessa','Rishi'];
let catalog=macVoices.map(name=>({name,locale:'en-US'})),refreshed=0;
export function parseMacVoices(output){
  const result=new Map();
  for(const line of output.split(/\r?\n/)){
    const m=line.match(/^(.+?)\s+([a-zA-Z]{2,3}(?:[_-][a-zA-Z0-9]{2,4})+)\s+#/u);
    if(!m)continue;
    const name=m[1].trim();
    if(!name||name.startsWith('-'))continue;
    result.set(name,{name,locale:m[2].replaceAll('_','-')});
  }
  return [...result.values()];
}
export async function refreshVoices(force=false){
  if(!force&&Date.now()-refreshed<30000)return catalog;
  const rows=await new Promise(resolve=>execFile('/usr/bin/say',['-v','?'],{timeout:5500},
    (error,output)=>resolve(error?[]:parseMacVoices(output))));
  if(rows.length){
    catalog=rows;
    macVoices.splice(0,macVoices.length,...rows.map(x=>x.name));
    refreshed=Date.now();
  }
  return catalog;
}
const python=process.env.VOICE_PYTHON||support+'/runtime/bin/python';
const workers=new Set();
const json=(ws,obj)=>{if(ws.readyState===1)ws.send(JSON.stringify(obj))};
const end=(ws,reason)=>{if(reason)json(ws,{type:'error',reason}); ws.close()};
export function stopWorkers(){stopApple();for(const p of workers)p.kill()}
function worker(file,args,receive,closed){
  const p=spawn(python,['-u','-B',fileURLToPath(new URL(file,import.meta.url)),...args],{
    stdio:['pipe','pipe','ignore'],env:{HOME:process.env.HOME,PATH:process.env.PATH,
      TMPDIR:process.env.TMPDIR||'/tmp',HF_HUB_OFFLINE:'1',HF_HUB_DISABLE_TELEMETRY:'1',
      TOKENIZERS_PARALLELISM:'false',OMP_NUM_THREADS:'4',PYTHONNOUSERSITE:'1'}});
  workers.add(p);
  p.stdin.on('error',()=>{});
  p.on('error',()=>{});
  createInterface({input:p.stdout}).on('line',line=>{
    try{receive(JSON.parse(line))}catch{}
  });
  p.once('close',()=>{workers.delete(p);closed()});
  return p;
}

// The host shares weights only. Route every microphone and transcript by a
// server-assigned ID and ignore work invalidated by mute, playback or close.
const streams=new Map();
let recognizer,recognizerTimer;
export const defaultHints='Letta, Tailscale, tailnet';
export function recognitionWords(extra,hints=defaultHints,profile='balanced'){
  const names=Array.isArray(extra)?extra.slice(0,10):[];
  const classic=profile!=='balanced';
  const words=classic?['Letta','Tailscale','tailnet']:[];
  const vocabulary=typeof hints==='string'?hints.slice(0,180).split(',').slice(0,12):[];
  for(const item of classic?names:[...vocabulary,'Cadence for Letta','tailnet',...names,'Letta','Tailscale']){
    if(typeof item!=='string')continue;
    const name=item.trim().replace(/\s+/g,' ');
    if((classic||[...words,name].join(', ').length<=270)&&/^[\p{L}\p{N}][\p{L}\p{N} .’'&-]{0,39}$/u.test(name)&&
       !words.some(w=>w.toLowerCase()===name.toLowerCase()))words.push(name);
  }
  return words;
}
function startRecognizer(profile){
  clearTimeout(recognizerTimer);
  if(recognizer)return recognizer;
  const p=worker('listen.py',[profile],msg=>{
    const {id,epoch,...event}=msg;
    const channel=streams.get(id);
    if(!channel||channel.p!==p||channel.ws.readyState!==1)return;
    const {ws,mode}=channel;
    if(event.type!=='ready'&&channel.epoch!==epoch)return;
    channel.onEvent?.(event);
    json(ws,event);
    if(event.type==='error'||(mode!=='auto'&&['final','empty'].includes(event.type)))ws.close();
  },()=>{
    if(recognizer===p)recognizer=null;
    for(const {ws,p:owner} of streams.values()){
      if(owner===p&&ws.readyState===1)end(ws,'Speech recognition stopped. Start voice to reconnect.');
    }
  });
  recognizer=p;
  return p;
}
function expireRecognizer(){
  clearTimeout(recognizerTimer);
  recognizerTimer=setTimeout(()=>{
    if(!streams.size){recognizer?.kill();recognizer=null}
  },300000);
  recognizerTimer.unref();
}
export function primeRecognizer(profile){
  if(profile!=='balanced'||streams.size)return;
  // A recently closed Classic call may have left Qwen ready. Keep it and
  // load the second model before the first Balanced question.
  if(!recognizer)startRecognizer(profile);
  else if(recognizer.stdin.writable)recognizer.stdin.write('{"prime":"balanced"}\n');
  expireRecognizer();
}
export function listen(ws,mode,pause,words,profile='classic',hints,onEvent){
  check(['auto','hold','draft'].includes(mode));
  check(['classic','balanced'].includes(profile),'Choose a voice mode.');
  check(streams.size<4,'Too many open microphones. Close another voice window.');
  const id=randomUUID(),p=startRecognizer(profile);
  const channel={ws,mode,p,epoch:0,onEvent};
  streams.set(id,channel);
  const write=record=>p.stdin.write(JSON.stringify({id,...record})+'\n');
  write({mode,profile,pause:Math.min(2000,Math.max(500,Number(pause)||(profile==='balanced'?900:1300))),words:recognitionWords(words,hints,profile)});
  let ended=false;
  const limit=setTimeout(()=>end(ws,'Microphone paused after one hour. Start voice to resume.'),3600000);
  ws.on('close',()=>{
    ended=true;
    clearTimeout(limit);
    streams.delete(id);
    if(p.stdin.writable)write({control:'C'});
    if(!streams.size&&recognizer)expireRecognizer();
  });
  ws.on('message',(data,binary)=>{
    if(ended||ws.readyState!==1)return;
    if(p.stdin.writableLength>512000)return end(ws,'The voice engine is behind. Restart voice.');
    if(binary){
      if(data.length!==640&&!(mode==='auto'&&data.length===1280))return end(ws,'Invalid microphone format.');
      write({frame:data.toString('base64')});
    }else{
      const control=String(data);
      if(!['P','S','X','F'].includes(control))return;
      if(control==='X'){channel.epoch++;channel.onEvent?.({type:'reset'})}
      write({control});
      if(control==='F'&&mode!=='auto')ended=true;
    }
  });
}
const jobs=new Map();
let synth,expiry;
function postpone(){
  clearTimeout(expiry);
  expiry=setTimeout(()=>{if(!jobs.size){synth?.kill();synth=null}else postpone()},900000);
  expiry.unref();
}
export function warm(voice){
  if(voice&&!voices.includes(voice)){
    appleSpeech(catalog.find(item=>item.name===voice));
    return;
  }
  postpone();
  if(synth)return;
  const p=worker('speak.py',[],msg=>{
    if(msg.ready)return;
    const ws=jobs.get(msg.id);
    if(!ws)return;
    if(msg.error){jobs.delete(msg.id);return end(ws,'Qwen3 could not speak. Choose a Mac voice or try again.')}
    if(msg.done){jobs.delete(msg.id);json(ws,{type:'done'});return ws.close()}
    if(msg.pcm&&ws.readyState===1){
      if(ws.bufferedAmount>4000000)return end(ws,'Playback fell behind.');
      ws.send(Buffer.from(msg.pcm,'base64'));
    }
  },()=>{
    if(synth!==p)return;
    synth=null;
    for(const ws of jobs.values())end(ws,'Qwen3 is unavailable. Choose a Mac voice.');
    jobs.clear();
  });
  synth=p;
}
export function speak(ws,{text,voice,profile}){
  check(typeof text==='string'&&text.trim()&&text.length<=550,'Split long passages before reading aloud.');
  check([...voices,...macVoices].includes(voice),'Choose a listed voice.');
  const id=randomUUID();
  if(macVoices.includes(voice)){
    const plain=text.replace(/\[\[.*?\]\]/gs,'');
    if(profile!=='balanced')return macFile(ws,plain,voice);
    return appleSpeech(catalog.find(item=>item.name===voice),ws,plain,()=>macFile(ws,plain,voice));
  }
  check(jobs.size<8,'The voice engine is busy.');
  warm();
  jobs.set(id,ws);
  synth.stdin.write(JSON.stringify({id,text,voice})+'\n');
  ws.on('close',()=>{
    if(jobs.delete(id))synth?.stdin.write(JSON.stringify({id,cancel:true})+'\n');
    postpone();
  });
}
function macFile(ws,text,voice){
    // say requires a seekable file for CAF. Remove the private temporary file on close.
    const dir=mkdtempSync(tmpdir()+'/cadence-for-letta-'),file=dir+'/voice.caf';
    const p=spawn('/usr/bin/say',['-v',voice,'-o',file,'--file-format=caff','--data-format=LEI16@24000'],
      {stdio:['pipe','pipe','ignore']});
    p.stdin.on('error',()=>{});p.on('error',()=>end(ws,'This Mac voice is unavailable.'));
    p.stdin.end(text);
    p.on('close',code=>{
      let caf;
      try{caf=readFileSync(file)}catch{}
      try{unlinkSync(file)}catch{}
      try{rmdirSync(dir)}catch{}
      if(ws.readyState!==1)return;
      const i=caf?.indexOf('data')??-1;
      if(code||i<0||caf.length<i+18)return end(ws,'This Mac voice is unavailable.');
      const n=Number(caf.readBigInt64BE(i+4));
      ws.send(caf.subarray(i+16,n>0?i+12+n:undefined));
      json(ws,{type:'done'});ws.close();
    });
    ws.on('close',()=>p.kill());
    return;
}
