import test from 'node:test';
import assert from 'node:assert/strict';
import {Agents,publicError,visible} from '../app/agents.mjs';
import {router,allowedRequest,availableMacs} from '../app/tailnet.mjs';
import {phrases} from '../app/public/audio.js';
import {EventEmitter} from 'node:events';

const agent='agent-existing', conversation='conv-existing', device='thisMac';
const req={agent,conversation,device,text:'A test with no network.'};
function stub(ready={agentId:agent,conversationId:conversation},mode){
  const calls=[];
  const a=new Agents(()=>{throw Error('Live access is forbidden in tests')},mode);
  a.connect=async()=>{};
  a.known=new Set([agent]);
  a.sdk={
    computers:{list:async()=>({computers:[{deviceId:device,name:'Mac',status:'online'}]})},
    conversations:{retrieve:async id=>({id,agent_id:agent,summary:'Test'})},
    resumeSession(id,options){
      calls.push({id,options});
      return {
        ready:async()=>ready,
        send:async(text,options)=>{calls.push({text,options})},
        async *stream(){
          yield {type:'reasoning',content:'hidden'};
          yield {type:'tool_result',content:'hidden'};
          yield {type:'assistant',content:'First part. '};
          yield {type:'assistant',content:'Second part.'};
          yield {type:'result',success:true,result:'Second part.'};
        },
        close:()=>calls.push('close')
      };
    }
  };
  return {a,calls};
}
test('Resumes the chosen thread and computer, never creates an agent or duplicates a reply',async()=>{
  const {a,calls}=stub(),events=[];
  const ask=()=>({behavior:'deny',message:'Denied'});
  await a.send(req,m=>events.push(m),ask);
  assert.equal(calls[0].id,conversation);
  assert.equal(calls[0].options.permissionMode,'standard');
  assert.deepEqual(calls[0].options.toolset,{include:['Bash']});
  assert.equal(calls[0].options.allowedTools,undefined);
  assert.equal(calls[0].options.canUseTool,ask);
  assert.deepEqual(calls[0].options.computer,{deviceId:device});
  assert.equal(calls[1].text,req.text);
  assert.match(calls[1].options.otid,/^voice-/);
  assert.equal(calls[2],'close');
  assert.deepEqual(events.map(e=>e.type),['sent','text','text','done']);
  assert.equal(events.map(x=>x.content).join(''),'First part. Second part.');
});
test('Host controls tool permissions and a request cannot escalate them',async()=>{
  for(const [setting,expected] of [[undefined,'standard'],['other','standard'],['unrestricted','unrestricted']]){
    const {a,calls}=stub(undefined,setting);
    await a.send({...req,permissionMode:'unrestricted'},()=>{});
    assert.equal(calls[0].options.permissionMode,expected);
    assert.deepEqual(calls[0].options.toolset.include,['Bash']);
  }
});
test('Default chat resumes by agent ID, including for typed prompts',async()=>{
  const {a,calls}=stub({agentId:agent,conversationId:'default'});
  await a.send({...req,conversation:'default'},()=>{});
  assert.equal(calls[0].id,agent);
  assert.equal(calls[0].options.permissionMode,'standard');
  assert.deepEqual(calls[0].options.toolset.include,['Bash']);
});
test('Early Letta setup prepares one matching session, never sending partial words',async()=>{
  const {a,calls}=stub(),mic=new EventEmitter(),events=[];
  const ready=a.voiceSetup({agent,conversation,device},mic);
  ready({type:'start',n:1});
  assert.equal(calls.length,0);
  ready({type:'partial',n:1,text:'Never send this'});
  ready({type:'partial',n:1,text:'Never send this either'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls.length,1);
  assert.equal(calls[0].id,conversation);
  const final={type:'final',n:1};ready(final);
  assert.ok(final.preparation);
  await a.send({...req,preparation:final.preparation},e=>events.push(e),()=>{});
  assert.equal(calls[1].text,req.text);
  assert.deepEqual(calls.slice(2),['close']);
  assert.equal(a.preparing.size,0);
  mic.emit('close');
  assert.equal(calls.length,3);
});
test('An empty, muted, reviewed or disconnected voice turn discards its connection',async()=>{
  for(const kind of ['empty','reset','final','close']){
    const {a,calls}=stub(),mic=new EventEmitter();
    const prepare=a.voiceSetup({agent,conversation,device},mic);
    prepare({type:'partial',n:1,text:'Noise'});
    const event={type:kind,n:1,review:true};
    if(kind==='close')mic.emit('close');else prepare(event);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(event.preparation,undefined);
    assert.equal(a.preparing.size,0);
    assert.equal(calls.length,2);
    assert.equal(calls.at(-1),'close');
    assert(!calls.some(call=>call.text));
  }
});
test('A prepared session cannot be used for another computer or conversation',async()=>{
  const {a,calls}=stub(),mic=new EventEmitter();
  const prepare=a.voiceSetup({agent,conversation,device},mic);
  prepare({type:'partial',n:1});
  const event={type:'final',n:1};prepare(event);
  await assert.rejects(a.send({...req,device:'offline',preparation:event.preparation},()=>{}),/offline/);
  mic.emit('close');
  await new Promise(resolve=>setImmediate(resolve));
  assert(!calls.some(call=>call.text));
  assert.equal(a.preparing.size,0);
});
test('Tool waits flush the assistant only, and the final result can fill a missing suffix once',async()=>{
  const {a}=stub(),events=[];
  a.open=async()=>({
    send:async()=>{},close(){},
    async *stream(){
      yield {type:'assistant',content:'I will check.'};
      yield {type:'tool_call',toolInput:{name:'hidden'}};
      yield {type:'tool_call',toolInput:{name:'hidden'}};
      yield {type:'tool_result',content:'hidden'};
      yield {type:'assistant',content:'The answer is '};
      yield {type:'result',success:true,result:'I will check.The answer is forty.'};
    }
  });
  await a.send(req,m=>events.push(m),null);
  assert.deepEqual(events.map(m=>m.type),['sent','text','message_end','text','text','done']);
  assert.equal(events.map(m=>m.content).join(''),'I will check.The answer is forty.');
});
test('Rejects mismatched sessions before publishing',async()=>{
  for(const ready of [{agentId:'agent-wrong',conversationId:conversation},{agentId:agent,conversationId:'default'}]){
    const {a,calls}=stub(ready);
    await assert.rejects(a.send(req,()=>{}),/different conversation/);
    assert.equal(calls.length,2);assert.equal(calls.at(-1),'close');
  }
});
test('Wrong agent, archived thread and offline targets are rejected',async()=>{
  const {a,calls}=stub();
  await assert.rejects(a.send({...req,device:'offline'},()=>{}),/offline/);
  a.sdk.conversations.retrieve=async id=>({id,agent_id:'agent-other'});
  await assert.rejects(a.send(req,()=>{}),/different agent/);
  a.sdk.conversations.retrieve=async id=>({id,agent_id:agent,archived:true});
  await assert.rejects(a.send(req,()=>{}),/archived/);
  assert.equal(calls.length,0);
});
test('Concurrent sends to the same conversation are rejected, and playback disconnect never cancels a sent turn',async()=>{
  const {a,calls}=stub();let connected=true,finished=false;
  const first=a.send(req,m=>{if(m.type==='sent')connected=false;if(m.type==='done')finished=true},null,()=>connected);
  await assert.rejects(a.send(req,()=>{}),/Another device/);await first;
  assert.equal(finished,true);assert.equal(calls.at(-1),'close');
  assert.equal(a.busy.size,0);
});
test('History filters out non-chat events and credentials stay out of errors',()=>{
  const item=visible({message_type:'user_message',content:[{type:'text',text:'Hi'},{type:'image',data:'hidden'}]});
  assert.equal(item.text,'Hi');assert.equal(item.role,'user');
  assert.equal(visible({message_type:'reasoning_message',content:'hidden'}),null);
  assert.doesNotMatch(publicError(Error('sensitive test data')),/sensitive/);
});
test('Local endpoints reject untrusted origins, missing headers and untrusted hosts',()=>{
  const local='http://127.0.0.1:18541';
  const headers={host:'127.0.0.1:18541',origin:local,'x-voice':'1','content-type':'application/json'};
  const ok=h=>allowedRequest({method:'POST',headers:{...headers,...h}},false,local);
  assert(ok({}));
  assert(!ok({origin:'https://other.example'}));assert(!ok({host:'other.example'}));
  assert(!ok({'x-voice':undefined}));
  assert(!allowedRequest({headers:{host:headers.host}},false,local,null,true));
});
test('Tailnet requires both the owner login and one of the named Macs',()=>{
  const self={ID:'self',DNSName:'host.example.invalid.',UserID:9,OS:'macOS',TailscaleIPs:['192.0.2.1']};
  const state={Self:self,BackendState:'Running',CertDomains:['host.example.invalid'],User:{9:{LoginName:'owner'}},
    Peer:{mini:{...self,ID:'office',DNSName:'office.example.invalid.',TailscaleIPs:['192.0.2.2']},
      air:{...self,ID:'laptop',DNSName:'laptop.example.invalid.',TailscaleIPs:['192.0.2.3']},
      unknown:{...self,ID:'unselected',DNSName:'other.example.invalid.',TailscaleIPs:['192.0.2.4']},
      other:{...self,ID:'stranger',UserID:7,TailscaleIPs:['192.0.2.5']},
      phone:{...self,ID:'phone',OS:'iOS',TailscaleIPs:['192.0.2.6']}}};
  assert.deepEqual(availableMacs(state).map(p=>p.ID),['office','laptop','unselected']);
  assert.equal(router(state).allowed.size,0);
  const route=router(state,['office','laptop','stranger','phone']);
  assert.equal(route.allowed.size,2);
  const req=(ip,who='owner')=>({headers:{
    host:'host.example.invalid:8443',origin:'https://host.example.invalid:8443',
    'tailscale-user-login':who,'x-forwarded-for':ip}});
  const ok=(ip,who)=>allowedRequest(req(ip,who),true,'',route,true);
  assert(ok('192.0.2.2'));assert(ok('192.0.2.3'));assert(!ok('192.0.2.4'));assert(!ok('192.0.2.2','other'));
  assert(!ok('192.0.2.2, 192.0.2.4'));assert(!ok(undefined));
});
test('Speech segmentation preserves words and suppresses code blocks',()=>{
  const origin='Hello world. '.repeat(144);
  const chunks=phrases(origin);
  assert(chunks.every(c=>c.length<=326));
  assert.equal(chunks.join(' '),origin.trim());
  assert.doesNotMatch(phrases('Hello ```secret code```').join(' '),/secret/);
});

import {completedPrefix,Speaker} from '../app/public/audio.js';
test('A sentence can play before a reply ends, without splitting code',()=>{
  const sentence='We can hear the first full sentence. ';
  assert.equal(completedPrefix(sentence+'Then the next part'),sentence.length);
  assert.equal(completedPrefix('Incomplete sentence'),0);
  assert.equal(completedPrefix('```\nA code block with a sentence. It is still open.'),0);
  assert.equal(completedPrefix('Yes. I can see that.',true),5);
  assert.equal(completedPrefix('Dr. Roberts',true),0);
  assert.equal(completedPrefix('1. Here is the first item',true),0);
  assert.equal(completedPrefix('An answer that contains `code. Still code',true),0);
  const clause='When I looked at both of the computers again, ';
  assert.equal(completedPrefix(clause+'the status changed',true),clause.length);
  assert.equal(completedPrefix(clause+'the status changed',false),0);
});
test('Interrupt clears queued speech, stops scheduled buffers and ignores late audio',()=>{
  const sockets=[],sources=[],states=[];
  globalThis.location={protocol:'http:',host:'localhost'};
  globalThis.WebSocket=class{
    constructor(){sockets.push(this)}
    close(){this.closed=true;this.onclose?.()}
    send(){}
  };
  globalThis.AudioContext=class{
    state='running';currentTime=0;
    createGain(){return {connect(){}}}
    createBuffer(c,n,rate){return {duration:n/rate,getChannelData:()=>new Float32Array(n)}}
    createBufferSource(){const src={connect(){},start(){},stop(){this.stopped=true}};sources.push(src);return src}
  };
  const s=new Speaker(x=>states.push(x),reason=>assert.fail(reason));
  s.say('Starting now.','Serena');
  sockets[0].onmessage({data:new Int16Array(2000).buffer});
  s.append('Second sentence.','Serena');
  assert.equal(s.queue.length,1);assert.equal(sources.length,1);
  s.stop();
  assert.equal(sources[0].stopped,true);assert.equal(sockets[0].closed,true);
  assert.equal(s.queue.length,0);
  sockets[0].onmessage({data:new Int16Array(2000).buffer});
  assert.equal(sources.length,1);assert.deepEqual(states,['preparing','speaking','idle']);
});
test('Late sentence after synthesis finishes but before playback ends is requested and played',()=>{
  const sockets=[],states=[];
  globalThis.WebSocket=class{
    constructor(){sockets.push(this)}
    close(){this.onclose?.()}
    send(){}
  };
  const s=new Speaker(x=>states.push(x),reason=>assert.fail(reason));
  s.append('The first sentence is currently playing.','Moira');
  sockets[0].onmessage({data:new Int16Array(12000).buffer});
  sockets[0].onmessage({data:JSON.stringify({type:'done'})});
  sockets[0].onclose();
  const prev=[...s.sources][0];
  assert(s.busy);
  s.append('This second sentence arrives after synthesis finished.','Moira');
  try{
    assert.equal(sockets.length,2,'Second sentence must start even though the first is still playing.');
    prev.onended();assert(s.busy);
    sockets[1].onmessage({data:new Int16Array(12000).buffer});
    sockets[1].onmessage({data:JSON.stringify({type:'done'})});
    [...s.sources][0].onended();
    assert.equal(states.at(-1),'idle');assert(!s.busy);
  }finally{s.stop()}
});

import {Microphone} from '../app/public/audio.js';
import {parseMacVoices} from '../app/audio.mjs';
test('Speaker output never reaches hands-free recognition in protected mode',()=>{
  const signals=[];
  const mic=new Microphone('auto',{level:()=>{}},900);
  mic.ws={readyState:1,send:c=>signals.push(c)};
  assert(!mic.guarded());
  mic.playback(true);
  assert(mic.guarded());assert(mic.guarded(performance.now()+30000));
  mic.playback(false);
  assert(mic.guarded());assert(!mic.guarded(performance.now()+600));
  assert.deepEqual(signals,['X','P','X','S']);
  const full=new Microphone('auto',{level:()=>{}},900,true);
  full.playback(true);assert(!full.guarded());
});
test('Voice catalog preserves Apple quality names and regions',()=>{
  assert.deepEqual(parseMacVoices('Jamie (Premium)  en_GB # sample\nNathan (Enhanced) en_US # sample\nMajed  ar_001 # sample\n'),
    [{name:'Jamie (Premium)',locale:'en-GB'},{name:'Nathan (Enhanced)',locale:'en-US'},{name:'Majed',locale:'ar-001'}]);
});
test('Leading Letta environment metadata is hidden without changing the real text',()=>{
  const text='<system-reminder>\nThis is an automated message.\n</system-reminder>\nHello there.';
  assert.equal(visible({message_type:'user_message',content:text}).text,'Hello there.');
});
test('Transcript hides stacked Letta environment headers while retaining user speech',()=>{
  const content='<system-reminder>The following secrets are set on your agent. Metadata</system-reminder>\n<system-reminder>MCP servers with available tools: None</system-reminder>\nHi there.';
  assert.equal(visible({message_type:'user_message',content}).text,'Hi there.');
  assert.equal(visible({message_type:'user_message',content:'Show <system-reminder>literal</system-reminder>'}).text,'Show <system-reminder>literal</system-reminder>');
});
