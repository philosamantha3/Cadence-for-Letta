import http from 'node:http';
import {createInterface} from 'node:readline';
import {readFileSync,writeFileSync,renameSync,mkdirSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {WebSocketServer,support} from './dependencies.mjs';
import {Agents,PublicError,check,publicError} from './agents.mjs';
import {checkConnection,discovery} from './connection.mjs';
import {Tailnet,allowedRequest} from './tailnet.mjs';
import {listen,speak,stopWorkers,voices,macVoices,refreshVoices,warm,defaultHints,primeRecognizer} from './audio.mjs';

process.umask(0o077);
const port=Number(process.env.VOICE_PORT||18541), remotePort=port+1;
const localURL='http://127.0.0.1:'+port;
const base=process.env.VOICE_STATE||support;
mkdirSync(base,{recursive:true});
// Only a local file on the host can opt into a different permission mode.
let host={};
try{host=JSON.parse(readFileSync(base+'/host.json','utf8'))}catch{}
const native=process.env.VOICE_NATIVE_ACCOUNT==='1';
const commands=native?createInterface({input:process.stdin,terminal:false})[Symbol.asyncIterator]():null;
let agents;
if(commands){
  const first=await commands.next();
  if(first.done)process.exit(1);
  const saved=JSON.parse(first.value).initial;
  if(typeof saved!=='string')process.exit(1);
  agents=new Agents(saved?()=>saved:undefined,host?.permissionMode);
}else agents=new Agents(undefined,host?.permissionMode);
const tailnet=new Tailnet();
const file=base+'/preferences.json';
let prefs={agents:{},share:false,allowedMacs:[]};
try{
  const saved=JSON.parse(readFileSync(file,'utf8'));
  prefs.agents=saved.agents||{};
  if(Array.isArray(saved.allowedMacs))prefs.allowedMacs=saved.allowedMacs.filter(id=>typeof id==='string'&&id);
  prefs.share=saved.share===true&&prefs.allowedMacs.length>0;
}catch{}
function save(){
  writeFileSync(file+'.new',JSON.stringify(prefs),{mode:0o600});
  renameSync(file+'.new',file);
}
const sharing=process.env.VOICE_LOCAL_ONLY!=='1';
let proxyReady=false;
const status=remote=>({...tailnet.summary(),remote,share:sharing&&prefs.share});
async function api(q,remote){
  switch(q.op){
    case 'index':{
      const [account,catalog]=await Promise.all([discovery(agents),refreshVoices()]);
      return {...account,voices,macVoices,catalog,defaultHints,permissionMode:agents.permissionMode,preferences:prefs.agents,net:status(remote)};
    }
    case 'voices':return {catalog:await refreshVoices(true)};
    case 'devices':return {devices:await agents.devices(),net:status(remote)};
    case 'network':return status(remote);
    case 'peers':
      check(!remote&&sharing);
      return {choices:await tailnet.choices(),selected:prefs.allowedMacs};
    case 'share':
      check(!remote&&sharing&&typeof q.on==='boolean');
      check(!q.on||proxyReady,'Cannot share. The local proxy port is busy.');
      if(q.on){
        check(!prefs.share,'Turn off sharing before changing the selected Macs.');
        check(Array.isArray(q.ids)&&q.ids.length>0,'Select at least one Mac.');
        const known=await tailnet.choices();
        check(!prefs.share&&q.ids.every(id=>known.some(p=>p.id===id)),'Refresh and select your Macs again.');
        prefs.allowedMacs=[...new Set(q.ids)];
      }
      prefs.share=q.on;save();
      if(q.on)await tailnet.start(remotePort,prefs.allowedMacs);
      else{
        tailnet.stop();
        for(const ws of wss.clients)if(ws.remote)ws.close();
      }
      return status(remote);
    case 'prefs':{
      await agents.verifyAgent(q.agent);
      const existing=prefs.agents[q.agent]??{};
      if(q.voice!==undefined){check([...voices,...macVoices].includes(q.voice));existing.voice=q.voice}
      if(q.favorite!==undefined){check(typeof q.favorite==='boolean');existing.favorite=q.favorite}
      if(q.conversation!==undefined){
        const item=await agents.verify(q.agent,q.conversation);
        existing.conversation=item.id;
      }
      prefs.agents[q.agent]=existing;save();return existing;
    }
    case 'history':return agents.history(q);
    case 'verify':return agents.verify(q.agent,q.conversation);
    case 'conversations':return agents.conversations(q);
    case 'new':return agents.create(q);
    case 'prime':primeRecognizer(q.profile);return {};
    case 'warm':warm(q.voice);return {};
    default:throw new PublicError('Unknown request.');
  }
}
const mime={html:'text/html',css:'text/css',js:'text/javascript',svg:'image/svg+xml'};
const assets=new Set(['index.html','style.css','ui.js','orb.js','mic.js','audio.js','mark.svg','wordmark.svg']);
const wss=new WebSocketServer({noServer:true,maxPayload:128*1024,perMessageDeflate:false});
function switchingBlock(){
  if(prefs.share||tailnet.enabled)return 'sharing';
  if(wss.clients.size||agents.busy.size||agents.preparing.size)return 'active';
}
async function switchAccount(key){
  const block=switchingBlock();
  if(block)return block;
  const {code,candidate}=await checkConnection(key,agents.permissionMode);
  if(!candidate)return code;
  const after=switchingBlock();
  if(after){candidate.sdk?.close().catch(()=>{});return after}
  const previous=agents;
  agents=candidate;
  previous.sdk?.close().catch(()=>{});
  return 'ok';
}
async function receiveCommands(){
  for await(const line of commands){
    let result='invalid';
    try{result=await switchAccount(JSON.parse(line).connect)}catch{}
    console.log('Cadence for Letta account '+result);
  }
  quit();
}
if(commands)receiveCommands().catch(()=>quit());
const send=(ws,msg)=>{if(ws.readyState===1)ws.send(JSON.stringify(msg))};
function chat(ws,req){
  const pending=new Map();
  const ask=(tool,input)=>new Promise(resolve=>{
    const id=randomUUID();
    const finish=allow=>{
      clearTimeout(timer);pending.delete(id);
      resolve(allow?{behavior:'allow'}:{behavior:'deny',message:'Approval was not granted.'});
    };
    const timer=setTimeout(()=>{finish(false);send(ws,{type:'expired',id})},120000);
    if(ws.readyState!==1||JSON.stringify(input??{}).length>48000)return finish(false);
    pending.set(id,finish);
    send(ws,{type:'approval',id,tool,input});
  });
  ws.on('close',()=>{for(const finish of pending.values())finish(false)});
  ws.on('message',data=>{
    try{
      const d=JSON.parse(data);
      if(d.type==='approval')pending.get(d.id)?.(d.allow===true);
    }catch{}
  });
  // Loss of playback or a browser disconnect never sends an agent cancellation.
  agents.send(req,e=>send(ws,e),ask,()=>ws.readyState===1)
    .catch(e=>send(ws,{type:'error',reason:publicError(e)})).finally(()=>ws.close());
}
function connection(ws,req,remote){
  ws.remote=remote;ws.alive=true;
  ws.on('error',()=>ws.terminate());ws.on('pong',()=>ws.alive=true);
  const first=setTimeout(()=>ws.close(),12000);
  ws.once('close',()=>clearTimeout(first));
  ws.once('message',(data,binary)=>{
    clearTimeout(first);
    try{
      check(!binary);
      const q=JSON.parse(data);
      if(req.url==='/listen'){
        const setup=q.profile==='balanced'&&q.mode==='auto'&&q.target?agents.voiceSetup(q.target,ws):undefined;
        listen(ws,q.mode,q.pause,q.words,q.profile,q.hints,setup);
      }
      else if(req.url==='/speak')speak(ws,q);
      else if(req.url==='/chat')chat(ws,q);
      else ws.close();
    }catch(e){send(ws,{type:'error',reason:publicError(e)});ws.close()}
  });
}
setInterval(()=>{for(const ws of wss.clients){
  if(!ws.alive||(ws.remote&&!tailnet.enabled)){ws.terminate();continue}
  ws.alive=false;ws.ping();
}},20000).unref();

function serve(remote){
  const valid=(req,upgrade=false)=>allowedRequest(req,remote,localURL,tailnet.enabled&&tailnet.route,upgrade);
  const server=http.createServer(async(req,res)=>{
    const origin=remote?'wss://'+tailnet.route?.dns+':8443':'ws://127.0.0.1:'+port;
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('X-Frame-Options','DENY');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Permissions-Policy','microphone=(self), camera=(), geolocation=()');
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' "+origin+"; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'");
    if(!valid(req)){res.writeHead(403);return res.end('This device is not authorized for Cadence for Letta.')}
    if(req.url==='/health'&&req.method==='GET'){return res.end('Cadence for Letta ready')}
    if(req.url==='/api'&&req.method==='POST'){
      res.setHeader('Content-Type','application/json');
      try{
        const data=[];let bytes=0;
        for await(const part of req){bytes+=part.length;check(bytes<=64000);data.push(part)}
        const q=JSON.parse(Buffer.concat(data));
        res.end(JSON.stringify(await api(q,remote)));
      }catch(e){res.statusCode=400;res.end(JSON.stringify({error:publicError(e)}))}
      return;
    }
    const name=req.url==='/'?'index.html':req.url.slice(1);
    if(req.method==='GET'&&assets.has(name)){
      try{
        const output=readFileSync(new URL('public/'+name,import.meta.url));
        res.writeHead(200,{'Content-Type':mime[name.split('.').pop()]+'; charset=utf-8'});
        return res.end(output);
      }catch{}
    }
    res.writeHead(404);res.end();
  });
  server.on('upgrade',(req,socket,head)=>{
    if(!valid(req,true)||!['/chat','/listen','/speak'].includes(req.url))return socket.destroy();
    wss.handleUpgrade(req,socket,head,ws=>connection(ws,req,remote));
  });
  server.on('error',()=>{if(!remote)process.exit(17);proxyReady=false;tailnet.stop();tailnet.note='The local proxy port is busy.'});
  server.listen(remote?remotePort:port,'127.0.0.1',()=>{
    if(!remote){console.log('Cadence for Letta ready');if(sharing)serve(true)}
    else {proxyReady=true;if(prefs.share)tailnet.start(remotePort,prefs.allowedMacs)}
  });
}
serve(false);
if(sharing)setInterval(()=>{
  if(proxyReady&&prefs.share&&!tailnet.child&&!tailnet.starting)tailnet.start(remotePort,prefs.allowedMacs);
},45000).unref();
function quit(){tailnet.stop();stopWorkers();process.exit(0)}
process.on('SIGINT',quit);process.on('SIGTERM',quit);
if(process.env.VOICE_PARENT){
  setInterval(()=>{if(process.ppid!==Number(process.env.VOICE_PARENT))quit()},2000).unref();
}
