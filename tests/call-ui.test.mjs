// A local UI harness. No device access, Letta account, or real WebSockets.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {Microphone,completedPrefix} from '../app/public/audio.js';

class Element{
  children=[];dataset={};style={};value='';textContent='';classList={add(){},remove(){},toggle(){}};
  selections=new Map();
  get lastChild(){return this.children.at(-1)}
  get firstChild(){return this.children[0]}
  get text(){return this.textContent+this.children.map(v=>typeof v==='string'?v:v.text).join(' ')}
  append(...nodes){this.children.push(...nodes)}
  replaceChildren(...nodes){this.children=nodes}
  replaceWith(node){Object.assign(this,node)}
  setAttribute(k,v){this[k]=String(v)}
  querySelector(key){
    if(!this.selections.has(key))this.selections.set(key,new Element());
    return this.selections.get(key);
  }
  focus(){this.focused=true} remove(){}
  addEventListener(){}
  get options(){return this.children}
  showModal(){this.open=true}
  close(){this.open=false}
}
const source=readFileSync(new URL('../app/public/ui.js',import.meta.url),'utf8').replace(/^import .*$/gm,'');
const html=readFileSync(new URL('../app/public/index.html',import.meta.url),'utf8');
async function launch(store=new Map(),customize=()=>{}){
  const nodes=new Map([...html.matchAll(/ id="([^"]+)"/g)].map(m=>[m[1],new Element()]));
  const document={body:new Element(),getElementById:id=>nodes.get(id),createElement:()=>new Element(),
    createElementNS:()=>new Element(),createTextNode:text=>text,querySelectorAll:()=>[]};
  const calls=[],spoken=[];
  let receiver,track,options;
  class FakeMicrophone extends Microphone{
    start(){
      receiver=this.events.event;track={enabled:true};options={...this.options,pause:this.pause};
      this.stream={getAudioTracks:()=>[track],getTracks:()=>[]};this.events.open();
    }
  }
  class FakeSpeaker{
    constructor(change){this.change=change}
    queued=[];
    setHeld(on){
      if(this.held===on)return;
      this.held=on;
      if(!this.busy)return;
      if(!on)spoken.push(...this.queued.splice(0));
      this.change(on?'paused':'speaking');
    }
    append(text){
      (this.held?this.queued:spoken).push(text);
      this.busy=true;this.change(this.held?'paused':'speaking');
    }
    stop(){this.queued=[];if(this.busy){this.busy=false;this.change('idle')}}
  }
  const clock=()=>{};
  const api={
    prime:{},warm:{},voices:{catalog:[]},
    index:{list:[{name:'Test agent',id:'agent-fake'}],devices:[{id:'test',online:true,name:'Mac'}],
      voices:[],macVoices:[],net:{},defaultHints:'Kai, Letta',preferences:{'agent-fake':{voice:'Daniel'}}},
    history:{messages:[{role:'user',text:'Earlier question'}]}
  };
  const env={
    navigator:{},window:{innerWidth:1190,addEventListener(){}},document,localStorage:{getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v)},
    Microphone:FakeMicrophone,Speaker:FakeSpeaker,completedPrefix,AbortSignal,
    activate:clock,input:clock,mood:clock,tint:clock,setTimeout:clock,
    async fetch(path,options){
      const {op}=JSON.parse(options.body);
      assert(path==='/api'&&op in api);
      return {ok:true,json:async()=>api[op]};
    },
    channel(type,req,receive){
      assert.equal(type,'chat');calls.push({req,receive});
      return {readyState:1,send(){}};
    }
  };
  customize(env,api);
  runInNewContext(source,env);
  await new Promise(r=>setImmediate(r));
  return {get:id=>nodes.get(id),calls,spoken,voice:e=>receiver(e),track:()=>track,options:()=>options};
}
test('An expired login offers a native prompt, with no secret input in the page',async()=>{
  const sent=[];
  let idle;
  const {get}=await launch(new Map(),(env,api)=>{
    env.window.webkit={messageHandlers:{lettaVoiceAccount:{postMessage:v=>sent.push(v)}}};
    idle=()=>env.window.voiceAccountCanChange();
    api.index={error:'Letta rejected the sign-in for agents (401).'};
  });
  assert.equal(get('connect').hidden,false);
  assert.equal(get('retry').hidden,false);
  assert.equal(idle(),true);
  get('connect').onclick();
  assert.deepEqual(sent,['connect']);
  assert.doesNotMatch(html,/type="password"/);
  get('draft').value='Pending draft';
  assert.equal(idle(),false);
});
test('A browser has no native key control and computer denial keeps agents visible',async()=>{
  const {get}=await launch(new Map(),(_,api)=>{
    api.index.devices=[];
    api.index.deviceError='Letta denied access to computers (403).';
    api.devices={devices:[{id:'new',online:true,name:'Test Mac'}],net:{}};
  });
  assert.equal(get('agentName').textContent,'Test agent');
  assert.equal(get('connect').hidden,true);
  assert.equal(get('call').disabled,true);
  assert.match(get('notice').querySelector('span').textContent,/403/);
  await get('retry').onclick();
  assert.equal(get('deviceLabel').textContent,'Test Mac');
  assert.equal(get('call').disabled,false);
});
test('Classic starts with 1.3 audio settings even after Whisper and draft review trials',async()=>{
  const store=new Map([['v1.stt','large-v3-turbo'],['v1.pause','900'],['v1.review','always']]);
  const {get,options}=await launch(store);
  get('call').onclick();
  assert.equal(options().profile,'classic');
  assert.equal(options().pause,1300);
  assert.equal(options().target,undefined);
  assert.equal(options().hints,undefined);
  assert.equal(options().words[0],'Test agent');
});
test('Balanced selects captions, hints, a shorter pause and a scoped target only for a real call',async()=>{
  const store=new Map([['v1.voiceProfile','balanced'],['v1.sttHints','Artemis, Rosetta']]);
  const {get,options}=await launch(store);
  get('call').onclick();
  assert.equal(options().profile,'balanced');
  assert.equal(options().pause,900);
  assert.equal(options().target.agent,'agent-fake');
  assert.equal(options().target.device,'test');
  assert.equal(options().hints,'Artemis, Rosetta');
  get('call').onclick();
  get('dictate').onclick();
  assert.equal(options().target,undefined);
});
test('Uncertain speech never opens a review draft or captures the following question',async()=>{
  for(const profile of ['classic','balanced'])for(const setting of ['always','noisy','never']){
    const {get,options,voice,calls,spoken}=await launch(new Map([['v1.review',setting],['v1.voiceProfile',profile]]));
    get('draft').value='Unsent typed notes';get('draft').oninput();
    get('call').onclick();
    voice({type:'start',n:1});voice({type:'partial',n:1,text:'A partial'});
    assert.equal(calls.length,0);
    voice({type:'final',n:1,text:'First question',engine:'Whisper large-v3 Turbo',review:true,preparation:'setup'});
    assert.equal(calls.length,1);
    assert.equal(calls[0].req.text,'First question');
    assert.equal(calls[0].req.preparation,'setup');
    assert.equal(get('notice').hidden,true);
    voice({type:'start',n:2});voice({type:'final',n:2,text:'Second question',engine:'Qwen3-ASR',review:false});
    calls[0].receive({type:'text',content:'Spoken answer.'});calls[0].receive({type:'done'});
    assert.deepEqual(spoken,['Spoken answer.']);
    assert.equal(calls[1].req.text,'Second question');
    assert.equal(get('draft').value,'Unsent typed notes');
    assert(!get('draft').focused);
  }
});
test('Hold to talk sends once even on backup recognition, while intentional dictation stays local',async()=>{
  for(const profile of ['classic','balanced']){
    const {get,calls,voice}=await launch(new Map([['v1.voiceProfile',profile],['v1.review','always']]));
    get('hold').onkeydown({code:'Space',repeat:false,preventDefault(){}});
    voice({type:'final',n:0,text:'A spoken question',engine:'Whisper base.en',review:true,backup:true});
    assert.equal(calls.length,1);
    assert.equal(calls[0].req.text,'A spoken question');
    assert.equal(get('draft').value,'');
    assert.doesNotMatch(get('notice').querySelector('span').textContent,/review|draft/i);
    const draft=await launch(new Map([['v1.voiceProfile',profile]]));
    draft.get('dictate').onclick();
    draft.voice({type:'final',n:0,text:'Keep this private',review:false});
    assert.equal(draft.calls.length,0);
    assert.equal(draft.get('draft').value,'Keep this private');
  }
});
test('Mode selector switches without losing the independent pause settings',async()=>{
  const store=new Map([['v1.classicPause','1800']]);
  const {get,options}=await launch(store);
  get('settings').onclick();
  const box=get('body'),variant=box.children.find(c=>c.textContent==='Voice mode').firstChild;
  const pause=box.children.find(c=>c.textContent.startsWith('Send hands-free speech')).firstChild;
  assert.equal(pause.value,'1800');
  variant.value='balanced';variant.onchange();
  assert.equal(pause.value,'900');
  pause.value='650';pause.onchange();
  variant.value='classic';variant.onchange();
  assert.equal(pause.value,'1800');
  variant.value='balanced';variant.onchange();
  assert.equal(pause.value,'650');
  assert.doesNotMatch(box.text,/review before sending/i);
  get('close').onclick();get('call').onclick();
  assert.equal(options().profile,'balanced');
  assert.equal(options().pause,650);
});
test('Transcript opens on desktop, shows live and queued speech, and remembers a closed panel',async()=>{
  const store=new Map(),{get,calls,voice,spoken}=await launch(store);
  assert.equal(get('transcript').hidden,false);
  assert.match(get('messages').text,/Earlier question/);
  assert.equal(get('barge')['aria-checked'],'true');
  get('call').onclick();
  voice({type:'start',n:1});voice({type:'partial',n:1,text:'Please read it'});
  assert.match(get('pendingSpeech').text,/Live.*Please read it/);
  assert.equal(calls.length,0);
  voice({type:'final',n:1,text:'Please read it again.'});
  calls[0].receive({type:'text',content:'This is the start of a much longer answer. '});
  assert.equal(spoken.length,1);
  voice({type:'start',n:2});voice({type:'final',n:2,text:'Actually, stop there.'});
  assert.match(get('pendingSpeech').text,/Queued.*stop there/);
  calls[0].receive({type:'text',content:'This sentence should not play after the interruption. '});
  calls[0].receive({type:'done'});
  assert.equal(spoken.length,1);assert.equal(calls.length,2);
  assert.equal(get('pendingSpeech').text,'');
  assert.equal(calls[1].req.text,'Actually, stop there.');
  get('closeTranscript').onclick();
  assert((await launch(store)).get('transcript').hidden);
});
test('Decline, timeout and approval restore a live mic while manual mute stays muted',async()=>{
  const {get,voice,calls,track}=await launch();
  get('call').onclick();voice({type:'final',n:1,text:'An example'});
  const {receive}=calls[0];
  for(const id of ['one','two'])receive({type:'approval',id,tool:'Example'});
  assert(!track().enabled);
  get('body').lastChild.lastChild.onclick();
  assert(!track().enabled);
  receive({type:'expired',id:'two'});
  assert(track().enabled);
  assert.equal(get('pause').querySelector('span').textContent,'Mute');
  receive({type:'approval',id:'three',tool:'Example'});
  get('body').lastChild.firstChild.onclick();assert(track().enabled);
  get('pause').onclick();
  receive({type:'approval',id:'four',tool:'Example'});
  receive({type:'expired',id:'four'});
  assert(!track().enabled);assert.equal(get('pause').querySelector('span').textContent,'Unmute');
});
test('A rejected sound while Letta is thinking cannot silently mute the answer',async()=>{
  const {get,voice,calls,spoken}=await launch();
  get('call').onclick();
  voice({type:'final',n:1,text:'Please check that.'});
  voice({type:'start',n:2,barge:false});
  voice({type:'decoding',n:2});
  voice({type:'empty',n:2});
  const answer='The answer should be read out loud.';
  calls[0].receive({type:'text',content:answer});
  calls[0].receive({type:'done'});
  assert.match(get('messages').text,/answer should be read/);
  assert.equal(spoken.join(''),answer);
});
test('A reply that finishes during a false start still plays once',async()=>{
  const {get,voice,calls,spoken}=await launch();
  get('call').onclick();
  voice({type:'final',n:1,text:'What did you find?'});
  voice({type:'start',n:2,barge:false});
  calls[0].receive({type:'text',content:'Here it is.'});
  calls[0].receive({type:'done'});
  assert.equal(spoken.length,0);
  voice({type:'empty',n:2});
  assert.deepEqual(spoken,['Here it is.']);
  assert.equal(calls.length,1);
});
test('Overlapping detections wait for the last decision and preserve all spoken chunks',async()=>{
  const {get,voice,calls,spoken}=await launch();
  get('call').onclick();
  voice({type:'final',n:1,text:'A longer answer please.'});
  const {receive}=calls[0];
  receive({type:'text',content:'This sentence is played before the noise. '});
  voice({type:'start',n:2,barge:true});
  voice({type:'decoding',n:2});
  voice({type:'start',n:3,barge:false});
  receive({type:'text',content:'And this is after the noise.'});
  receive({type:'done'});
  voice({type:'empty',n:2});
  assert.equal(spoken.length,1);
  voice({type:'empty',n:3});
  assert.deepEqual(spoken,['This sentence is played before the noise. ','And this is after the noise.']);
});
test('Stopping audio during a tentative interruption prevents a later restart',async()=>{
  const {get,voice,calls,spoken}=await launch();
  get('call').onclick();
  voice({type:'final',n:1,text:'Tell me about the trip.'});
  const {receive}=calls[0];
  receive({type:'text',content:'Here is where I would suggest going. '});
  voice({type:'start',n:2,barge:true});
  get('stop').onclick();
  voice({type:'empty',n:2});
  receive({type:'text',content:'Unwanted ending.'});
  receive({type:'done'});
  assert.equal(spoken.length,1);
  voice({type:'final',n:3,text:'Next question.'});
  calls[1].receive({type:'text',content:'Next answer.'});
  calls[1].receive({type:'done'});
  assert.equal(spoken.at(-1),'Next answer.');
});
test('Stopping or muting the mic while waiting cannot strand an unspoken reply',async()=>{
  for(const button of ['pause','call']){
    const {get,voice,calls,spoken}=await launch();
    get('call').onclick();
    voice({type:'final',n:1,text:'Give me a short reply.'});
    voice({type:'start',n:2});
    calls[0].receive({type:'text',content:'Yes.'});
    calls[0].receive({type:'done'});
    get(button).onclick();
    assert.deepEqual(spoken,['Yes.']);
  }
});
test('Two questions before the first answer preserve both replies, in order',async()=>{
  const {get,voice,calls,spoken}=await launch();
  get('call').onclick();
  voice({type:'final',n:1,text:'First question.'});
  voice({type:'start',n:2});
  voice({type:'final',n:2,text:'Also check the second one.'});
  calls[0].receive({type:'text',content:'First answer.'});
  calls[0].receive({type:'done'});
  calls[1].receive({type:'text',content:'Second answer.'});
  calls[1].receive({type:'done'});
  assert.deepEqual(spoken,['First answer.','Second answer.']);
});
test('A tool boundary reads short messages even if there is no trailing space',async()=>{
  const {get,voice,calls,spoken}=await launch();
  get('call').onclick();
  voice({type:'final',n:1,text:'Check the time.'});
  const {receive}=calls[0];
  receive({type:'text',content:'Let me check.'});
  receive({type:'message_end'});
  assert.deepEqual(spoken,['Let me check.']);
  receive({type:'text',content:'Noon.'});
  receive({type:'done'});
  assert.equal(spoken.length,2);
  assert.equal(spoken[1].trim(),'Noon.');
});
test('Enabling the microphone during a pending typed reply leaves the reply audible',async()=>{
  const {get,calls,spoken}=await launch();
  get('draft').value='How are you?';
  get('draft').oninput();get('send').onclick();
  get('call').onclick();
  calls[0].receive({type:'text',content:'Quite well.'});
  calls[0].receive({type:'done'});
  assert.deepEqual(spoken,['Quite well.']);
});
