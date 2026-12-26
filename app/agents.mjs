import {readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {LettaAgentClient,Letta,WebSocket} from './dependencies.mjs';

export class PublicError extends Error {}
export class MissingLogin extends PublicError {}
export function check(truth, reason = 'Invalid request.') {
  if (!truth) throw new PublicError(reason);
}
export function publicError(e) {
  if(e instanceof PublicError) return e.message;
  if(e?.status===401) return 'Letta rejected this sign-in. Choose Connect to Letta in the host Mac app.';
  if(e?.status===403) return 'Letta denied access. Check the project and account permissions on the host Mac.';
  if(e?.status===429) return 'Letta is busy. Wait a moment and try again.';
  if(e?.status===404) return 'This item is unavailable in Letta. Refresh your conversation list.';
  return 'Could not reach Letta. Check your connection, sign-in and selected computer.';
}
export function asText(content) {
  if(typeof content==='string') return content;
  if(!Array.isArray(content)) return '';
  return content.filter(p=>p?.type==='text' || p?.type==='input_text' || p?.type==='output_text')
    .map(p=>typeof p.text==='string'?p.text:'').join('\n');
}
export function visible(row) {
  if(!['assistant_message','user_message'].includes(row.message_type)) return null;
  const raw=asText(row.content).trim();
  // Letta Desktop prepends environment metadata to the user's message.
  const text=row.message_type==='user_message'?
    raw.replace(/^(?:<system-reminder>\s*(?:This is an automated message|The following secrets are set on your agent|MCP servers with available tools:)[\s\S]*?<\/system-reminder>\s*)+/i,'').trim():raw;
  return text?{role:row.message_type==='user_message'?'user':'assistant',text,
    id:row.id,date:row.date,otid:row.otid}:null;
}
const info = c=>({id:c.id, title:c.summary?.trim() || c.name?.trim() || 'Conversation · '+c.id.slice(-6),
  date:c.last_message_at||c.updated_at||c.created_at,pinned:c.is_pinned, archived:c.archived});
const idOk=(id,type)=>typeof id==='string'&&id.startsWith(type+'-')&&/^[\w-]{8,100}$/.test(id);

export function credentials() {
  const token = process.env.LETTA_API_KEY || (()=>{try{
    return JSON.parse(readFileSync(homedir()+'/.letta/settings.json','utf8')).env?.LETTA_API_KEY;
  }catch{}})();
  if(!token)throw new MissingLogin('Choose Connect to Letta in the host Mac app to use a Personal API key.');
  return token;
}
export class Agents {
  constructor(factory=credentials,mode='standard'){
    this.permissionMode=mode==='unrestricted'?'unrestricted':'standard';
    this.token=factory;this.busy=new Set();this.known=new Set();}
  preparing=new Map();
  // A hands-free call can connect as soon as the local recognizer detects
  // words. No audio, partial text or message is submitted by this operation.
  voiceSetup(target,ws){
    const {agent,conversation,device}=target;
    const lock=agent+'/'+conversation;
    let setup;
    const release=()=>{
      if(!setup)return;
      const entry=setup;setup=null;
      if(this.preparing.delete(entry.id)){
        clearTimeout(entry.timer);
        entry.ready.then(s=>s?.close()).catch(()=>{});
      }
    };
    ws.once('close',release);
    return event=>{
      if(['start','reset','error'].includes(event.type))release();
      if(event.type==='empty'&&setup?.n===event.n)release();
      if(event.type==='partial'&&!setup&&!this.busy.has(lock)&&this.sdk){
        const entry=setup={id:randomUUID(),n:event.n,agent,conversation,device,sdk:this.sdk};
        this.preparing.set(entry.id,entry);
        entry.timer=setTimeout(release,12000);
        entry.timer.unref();
        entry.ready=this.open({agent,conversation,device},(...args)=>entry.ask?
          entry.ask(...args):{behavior:'deny',message:'No active voice prompt.'}).catch(()=>null);
      }
      if(event.type==='final'&&setup&&setup.n===event.n){
        if(event.review)release();
        else event.preparation=setup.id;
      }
    };
  }
  async takeSession(req,ask){
    const entry=this.preparing.get(req.preparation);
    if(entry&&entry.agent===req.agent&&entry.conversation===req.conversation&&entry.device===req.device){
      clearTimeout(entry.timer);
      this.preparing.delete(entry.id);
      const session=await entry.ready;
      if(session){
        try{
          await this.connect();
          if(this.sdk===entry.sdk){
            const ready=await session.ready();
            if(ready.agentId===req.agent&&ready.conversationId===req.conversation){
              entry.ask=ask;return session;
            }
          }
        }catch{}
        session.close();
      }
    }
    return this.open(req,ask);
  }
  async connect() {
    const key=this.token();
    if(key!==this.key){
      this.key=key;
      const previous=this.sdk;
      const cloud='https://api.letta.com';
      this.sdk=new LettaAgentClient({backend:'cloud',apiBaseUrl:cloud,apiKey:key,WebSocket,requestTimeoutMs:180000,webSocketAuth:'header'});
      this.api=new Letta({baseURL:cloud,apiKey:key,maxRetries:0,timeout:20000});
      this.known.clear();
      if(previous&&!this.busy.size)await previous.close();
    }
  }
  async index(){
    await this.connect();
    const entries=new Map();
    let after;
    do {
      const batch=await this.sdk.agents.list({limit:100,orderBy:'lastRunCompletion',order:'desc',include:[],after});
      const prior=entries.size;
      for(const a of batch) if(a.id&&!a.hidden) entries.set(a.id,{id:a.id,name:a.name||a.id});
      if(batch.length<100 || prior===entries.size)break;
      after=batch.at(-1).id;
    }while(after);
    this.known=new Set(entries.keys());
    return [...entries.values()];
  }
  async devices(){
    await this.connect();
    const {computers}=await this.sdk.computers.list({limit:100});
    return computers.filter(c=>c.deviceId).map(c=>({name:c.name,id:c.deviceId,online:c.status==='online'}));
  }
  async verifyAgent(agent){
    check(idOk(agent,'agent'));
    await this.connect();
    if(!this.known.size)await this.index();
    check(this.known.has(agent),'This agent is unavailable. Refresh the agent list.');
  }
  async verify(agent,conversation){
    await this.verifyAgent(agent);
    if(conversation==='default')return {id:'default',title:'Default conversation'};
    check(idOk(conversation,'conv'),'Choose a conversation first.');
    const c=await this.sdk.conversations.retrieve(conversation);
    check(c.id===conversation&&c.agent_id===agent,'This conversation belongs to a different agent. Choose again.');
    return info(c);
  }
  async conversations({agent,after,search,archived}){
    await this.verifyAgent(agent);
    if(after)check(idOk(after,'conv'));
    const batch=await this.sdk.conversations.list({agentId:agent,archiveStatus:archived?'archived':'unarchived',
      limit:50,order:'desc',orderBy:'lastMessageAt',after:after||undefined,summarySearch:search?.trim().slice(0,140)||undefined});
    return {items:batch.filter(c=>c.id!=='default'&&c.agent_id===agent&&!c.is_subagent).map(info),
      after:batch.length===50?batch.at(-1).id:null};
  }
  async create({agent,title}){
    await this.verifyAgent(agent);
    check(typeof title==='string'&&title.trim()&&title.length<=120,'Enter a short conversation name.');
    const c=await this.sdk.conversations.create({agentId:agent,summary:title.trim()});
    check(c.agent_id===agent&&idOk(c.id,'conv'),'Check the conversation list before creating another chat.');
    return info(c);
  }
  async history({agent,conversation,older}){
    const current=await this.verify(agent,conversation);
    if(older)check(idOk(older,'message'));
    // The messages endpoint uses chronological cursors, even in descending order.
    const messages=[];
    let cursor=older, page=0;
    do {
      const p=await this.api.conversations.messages.list(conversation,{
        agent_id:agent, order:'desc', limit:80, before:cursor||undefined});
      const items=p.items??p;
      messages.push(...items.map(visible).filter(Boolean));
      cursor=items.length===80?items.at(-1).id:null;
      page++;
    }while(cursor&&messages.length<6&&page<3);
    return {current,messages:messages.reverse(),older:cursor};
  }
  async open({agent,conversation,device},ask){
    const [c,devices]=await Promise.all([this.verify(agent,conversation),this.devices()]);
    check(!c.archived,'This is an archived conversation. Unarchive it in Letta to send messages.');
    check(devices.some(d=>d.id===device&&d.online),'This Letta computer is offline. Choose an online computer.');
    const s=this.sdk.resumeSession(conversation==='default'?agent:conversation,{
      // Use the SDK's normal-account mode. Interactive tools can still ask for input.
      computer:{deviceId:device},permissionMode:this.permissionMode,canUseTool:ask,
      toolset:{include:['Bash']}
    });
    try{
      const ready=await s.ready();
      check(ready.agentId===agent&&ready.conversationId===conversation,
        'Letta opened a different conversation. Your message was not sent.');
      return s;
    }catch(e){s.close();throw e;}
  }
  async send(req,emit,ask,connected=()=>true) {
    const {agent,conversation,text}=req;
    check(typeof text==='string'&&text.trim()&&text.length<=24000,'Enter a message up to 24,000 characters.');
    const lock=agent+'/'+conversation;
    check(!this.busy.has(lock),'Another device is using this conversation. Wait for the current reply.');
    this.busy.add(lock);
    let session,attempted=false;
    try{
      session=await this.takeSession(req,ask);
      if(!connected())return;
      const otid='voice-'+randomUUID();
      attempted=true;
      await session.send(text.trim(),{otid});
      emit({type:'sent',otid});
      let result,reply='',assistantOpen=false;
      for await(const e of session.stream()){
        if(e.type==='assistant'&&e.content){
          reply+=e.content;
          assistantOpen=true;
          emit({type:'text',content:e.content});
        }
        if(e.type==='tool_call'&&assistantOpen){
          // A message immediately before a tool can be complete with no
          // trailing space. Don't wait for a long-running tool to read it.
          emit({type:'message_end'});
          assistantOpen=false;
        }
        if(e.type==='result'){
          if(e.origin&&e.origin!=='user'){reply='';assistantOpen=false;emit({type:'reset'});continue;}
          result=e;
        }
      }
      check(result?.success,'Letta did not complete this turn. Check the transcript before trying again.');
      if(typeof result.result==='string'&&result.result.startsWith(reply)&&result.result.length>reply.length){
        emit({type:'text',content:result.result.slice(reply.length)});
      }
      emit({type:'done'});
    }catch(e){
      if(e instanceof PublicError)throw e;
      if(attempted)throw new PublicError('Connection interrupted. Check the transcript before sending again.');
      throw new PublicError(publicError(e)+' Your message was not sent.');
    }finally{
      this.busy.delete(lock);
      try{session?.close();}catch{}
    }
  }
}
