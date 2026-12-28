import {activate,Microphone,Speaker,channel,completedPrefix} from './audio.js';
import {input,mood,tint} from './orb.js';
const $=id=>document.getElementById(id);
const paths={
  mic:'M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0zM5 10v2a7 7 0 0 0 14 0v-2M12 19v3',
  micOff:'M9 5a3 3 0 0 1 6 0v6M9 9v3a3 3 0 0 0 5.3 2M5 10v2a7 7 0 0 0 12 5M19 13v-3M12 19v3M3 3l18 18',
  wave:'M3 10v4M7.5 6v12M12 3v18M16.5 8v8M21 10v4',search:'M17 10a7 7 0 1 1-14 0a7 7 0 1 1 14 0M15 15l6 6',
  star:'M12 2l3 6.5 7 .9-5.1 5 1.3 7L12 18l-6.2 3.4 1.3-7-5.1-5 7-.9z',
  messages:'M5 17l-2 3V6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2zM8 9h8m-8 4h5',
  chevron:'M6 9l6 6 6-6',plus:'M5 12h14M12 5v14',arrow:'M12 20V4M5 11l7-7 7 7',
  laptop:'M4 16V6q0-2 2-2h12q2 0 2 2v10M2 17h20l-1 2H3z',panel:'M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2M15 4v16M7 9h4m-4 4h3',
  press:'M7 4H5Q3 4 3 6v2m14-4h2q2 0 2 2v2M3 16v2q0 2 2 2h2m14-4v2q0 2-2 2h-2M8 12a4 4 0 1 0 8 0 4 4 0 1 0-8 0',
  sliders:'M3 7h4m4 0h10M3 17h10m4 0h4M7 7a2 2 0 1 0 4 0 2 2 0 1 0-4 0m6 10a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
  network:'M12 8v5M5 16v-3h14v3M9 5a3 3 0 1 0 6 0 3 3 0 1 0-6 0M2 19a3 3 0 1 0 6 0 3 3 0 1 0-6 0m14 0a3 3 0 1 0 6 0 3 3 0 1 0-6 0',
  sound:'M3 9h4l5-5v16l-5-5H3zM16 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14',
  silent:'M3 9h4l5-5v16l-5-5H3zM16 9l6 6m0-6-6 6',x:'M5 5l14 14M5 19 19 5',menu:'M3 6h18M3 12h18M3 18h18',
  stop:'M6 5h12q1 0 1 1v12q0 1-1 1H6q-1 0-1-1V6q0-1 1-1',refresh:'M20 10a8 8 0 1 0-1 7M20 4v6h-6',check:'M4 12l5 5L20 6'
};
function el(tag,cls='',value=''){
  const e=document.createElement(tag);e.className=cls;e.textContent=value;return e;
}
function icon(e,name){
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  const p=document.createElementNS(svg.namespaceURI,'path');p.setAttribute('d',paths[name]);
  for(const [k,v] of Object.entries({viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':'1.75','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'}))svg.setAttribute(k,v);
  svg.append(p);e.replaceChildren(svg);e.dataset.icon=name;
  if(e.title)e.setAttribute('aria-label',e.title);
  return e;
}
document.querySelectorAll('[data-icon]').forEach(e=>icon(e,e.dataset.icon));
const btn=(label,action,cls='secondary')=>{
  const b=el('button',cls,label);b.onclick=action;return b;
};
const action=(name,label,fn,cls='icon')=>{
  const b=btn('',fn,cls);b.title=label;return icon(b,name);
};
const nativeAccount=window.webkit?.messageHandlers?.cadenceAccount;
function showError(message,retry=false){
  $('notice').hidden=!message;$('notice').querySelector('span').textContent=message||'';
  $('retry').hidden=!retry;
  $('connect').hidden=!nativeAccount||!(retry||/sign-in|denied access|Connect to Letta/.test(message||''));
}
async function api(op,params={}){
  let r;
  try{
    r=await fetch('/api',{method:'POST',headers:{'Content-Type':'application/json','X-Voice':'1'},
      body:JSON.stringify({op,...params}),signal:AbortSignal.timeout(35000)});
  }catch{throw Error('Unable to reach the host Mac. Check that Cadence for Letta is running.')}
  if(r.status===403)throw Error('This device is not authorized for the private voice link.');
  const data=await r.json();
  if(data.error)throw Error(data.error);return data;
}
const get=(k,d='')=>{try{return localStorage.getItem('v1.'+k)??d}catch{return d}};
const set=(k,v)=>{try{localStorage.setItem('v1.'+k,v)}catch{}};
let list=[],devices=[],prefs={},voices=[],macVoices=[],catalog=[],net={},agent,thread,device,loadId=0;
let barge=get('barge','yes')==='yes';
// Keep the 1.3 defaults independent of settings saved during the Whisper trials.
const profile=()=>get('voiceProfile')==='balanced'?'balanced':'classic';
const balanced=()=>profile()==='balanced';
const pauseLength=()=>get(profile()+'Pause',balanced()?'900':'1300');
let unrestricted=false,defaultHints='',lastEngine='';
function primeBalanced(){
  if(balanced())api('prime',{profile:profile()}).catch(()=>{});
}
let mic,play='idle',heard='',recording=false,decoding=false,callState='',task,queue=[];
let messages=[],older,fetchId=0,opening=false,autoSpeak=get('read','yes')==='yes';
const speaker=new Speaker(s=>{
  play=s;mic?.playback(s==='speaking');paint();
},reason=>showError(reason),profile);
// Speech starts are tentative. Several can overlap while a previous
// utterance is still being decoded. Only a real interruption cancels audio.
const pendingInput=new Map();
function holdForInput(n,barge=false){
  const interrupted=barge||(speaker.busy&&!speaker.held)||[...pendingInput.values()].some(Boolean);
  pendingInput.set(n,!!interrupted);
  speaker.setHeld(true);
}
function syncOutput(){
  speaker.setHeld(!!approval||pendingInput.size>0);
}
function resetInput(){
  pendingInput.clear();heard='';recording=false;decoding=false;
  syncOutput();
}
const favorite=a=>prefs[a.id]?.favorite===true;
function hash(a){let n=0;for(const ch of a.id)n=(31*n+ch.charCodeAt(0))>>>0;return n}
function hue(a){return hash(a)%360}
const voiceFor=a=>prefs[a.id]?.voice||voices[hash(a)%voices.length];
const label=v=>v.replaceAll('_',' ').replace(/ \((Premium|Enhanced)\)$/,' $1');
function accent(locale){
  const known={'en-GB':'British English','en-US':'American English','en-IE':'Irish English','en-AU':'Australian English','en-IN':'Indian English','en-ZA':'South African English'};
  if(known[locale])return known[locale];
  try{return new Intl.DisplayNames(['en'],{type:'language'}).of(locale)}catch{return locale}
}
function voiceCaption(name){
  const entry=catalog.find(v=>v.name===name);
  return entry?label(name)+' · '+accent(entry.locale):label(name);
}
const computerName=d=>d.name;
const scope=()=>({agent:agent.id,conversation:thread.id});
function savePref(a,change){
  prefs[a.id]={...prefs[a.id],...change};
  api('prefs',{agent:a.id,...change}).catch(e=>showError(e.message));
}
function display(a){
  return list.some(b=>b.id!==a.id&&b.name===a.name)?a.name+' · '+a.id.slice(-6):a.name;
}
function renderAgents(){
  const term=$('search').value.trim().toLowerCase();
  const root=$('agents');root.replaceChildren();
  const found=list.filter(a=>display(a).toLowerCase().includes(term));
  if(!found.length)root.append(el('span','loading','No matching agents'));
  for(const pinned of [true,false]){
    const group=found.filter(a=>favorite(a)===pinned);
    if(!group.length)continue;
    group.sort((a,b)=>a.name.localeCompare(b.name));
    const cap=el('div','eyebrow',pinned?'Favorites':'Agents');
    cap.append(el('span','',String(group.length)));root.append(cap);
    for(const a of group){
      const row=el('div','person'+(agent===a?' current':''));
      const face=el('div','face');face.style.filter='hue-rotate('+hue(a)+'deg)';
      const name=btn('',()=>selectAgent(a),'name');name.title=a.name+' · '+a.id.slice(-6);
      name.append(face,el('span','',display(a)));
      const pin=action('star',pinned?'Remove favorite':'Add favorite',()=>{savePref(a,{favorite:!pinned});renderAgents()},'pin'+(pinned?' favorite':''));
      row.append(name,pin);root.append(row);
    }
  }
}
function renderDevices(){
  $('deviceLabel').textContent=device?computerName(device):'Choose computer';
  $('devices').querySelector('.dot').classList.toggle('on',!!device?.online);
  $('netLabel').textContent=net.url?'Tailnet connected':net.share?'Tailnet settings':'This Mac only';
  $('network').querySelector('.dot').classList.toggle('on',!!net.url);
}
function paint(){
  const active=!!mic,auto=mic?.mode==='auto',ready=!!(agent&&thread&&!thread.archived&&!opening);
  const canSend=ready&&device?.online,paused=!!mic?.paused;
  const voice=agent?voiceFor(agent):'Voice';
  $('voiceName').textContent=voiceCaption(voice);
  $('call').classList.toggle('end',auto);
  $('call').querySelector('span').textContent=auto?'End voice':'Start voice';
  icon($('call').querySelector('i'),auto?'stop':'mic');
  $('pause').querySelector('span').textContent=mic?.userMuted?'Unmute':'Mute';
  icon($('pause').querySelector('i'),mic?.userMuted?'mic':'micOff');
  $('pause').hidden=!auto;
  $('hold').hidden=auto;$('hold').classList.toggle('active',mic?.mode==='hold');
  $('hold').querySelector('span').textContent=mic?.mode==='hold'?'Release to finish':'Hold to talk';
  $('hold').disabled=!(canSend&&(!active||mic.mode==='hold'));
  $('call').disabled=!auto&&(!canSend||active);
  $('dictate').classList.toggle('active',mic?.mode==='draft');
  $('dictate').disabled=!ready||(active&&mic.mode!=='draft');
  icon($('dictate'),mic?.mode==='draft'?'stop':'mic');
  $('dictate').title=mic?.mode==='draft'?'Finish dictation':'Dictate into the text box';
  $('stop').hidden=play==='idle';$('tip').hidden=play!=='idle'&&!auto;
  $('tip').textContent=auto?(paused?'Microphone paused':play!=='idle'?(barge?'Speak or press Space to interrupt':'Space to interrupt'):(barge?'Speak to interrupt · Esc to end':'Listening between replies · Esc to end')):mic?.mode==='draft'?'Tap the square when you finish':'Hold Space to talk';
  $('barge').setAttribute('aria-checked',String(barge));
  $('barge').title=barge?'Barge-in is on. Speak during a reply to interrupt.':'Turn on Barge-in to interrupt a reply by speaking.';
  $('sound').classList.toggle('active',autoSpeak);icon($('sound').querySelector('i'),autoSpeak?'sound':'silent');
  $('sound').querySelector('span').textContent=autoSpeak?'Speak replies':'Replies muted';
  $('sound').setAttribute('aria-pressed',autoSpeak);
  $('send').disabled=!canSend||!$('draft').value.trim()||mic?.mode==='draft';
  $('thread').disabled=!agent||opening||!!task;
  $('new').disabled=$('thread').disabled;
  $('voice').disabled=!agent;
  $('devices').disabled=!!task;
  let status=heard||(opening?'Opening conversation…':thread?.archived?'Archived · View transcript':!agent?'Connect to Letta on the host Mac':!device?.online?'Select an online computer':
    paused?'Microphone muted':recording?'Listening…':decoding?'Transcribing…':play==='paused'?'Reply paused…':play==='speaking'?(auto&&barge?'Speaking · Mic live':'Speaking…'):play==='preparing'?'Preparing audio…':
    task?(queue.length?'Replying · '+queue.length+' queued':task.reply?'Replying…':'Thinking…'):
    active?(callState||'Listening…'):'Ready for voice or text');
  $('status').textContent=status;
  $('caption').hidden=!task||task.source==='text'||!!heard||recording||decoding;
  $('caption').textContent=task?.text||'';
  $('status').classList.toggle('partial',!!heard);
  renderPendingSpeech();
  mood(play==='speaking'?'speaking':active?'listening':task?'thinking':'idle');
}
function clearVoice(){
  if(task)task.muted=true;
  for(const q of queue)q.muted=true;
  speaker.stop();mic?.stop();resetInput();
}
function switchable(){
  if(task){showError('Wait for the current reply before switching.');return false}
  if($('draft').value.trim()){showError('Send or clear your draft before switching conversations.');return false}
  return true;
}
async function selectAgent(a){
  document.body.classList.remove('showRail');
  if(a===agent&&thread)return;
  if(agent&&!switchable())return;
  clearVoice();agent=a;
  set('agent',a.id);$('agentName').textContent=display(a);$('draft').placeholder='Message '+a.name+'…';
  tint(hue(a));renderAgents();
  const remembered=prefs[a.id]?.conversation||'default';
  await selectThread({id:remembered,title:remembered==='default'?'Default conversation':'Opening…'},true);
}
async function selectThread(item,restore=false){
  if(!restore&&!switchable())return;
  const seq=++loadId;fetchId++;$('refresh').disabled=$('older').disabled=false;
  clearVoice();showError('');opening=true;messages=[];older=null;thread=null;
  $('threadTitle').textContent=item.title;renderHistory();paint();
  try{
    const info=item.id==='default'?{id:'default',title:'Default conversation'}:
      await api('verify',{agent:agent.id,conversation:item.id});
    if(seq!==loadId)return;
    thread=info;
    $('threadTitle').textContent=info.title;
    $('thread').title=info.title+' · '+info.id;
    if(!restore)savePref(agent,{conversation:info.id});
    if(!$('transcript').hidden)history();
  }catch(e){if(seq===loadId)showError(e.message+' Choose another conversation.')}
  finally{if(seq===loadId){opening=false;paint()}}
}
async function init(){
  showError('');opening=true;paint();
  primeBalanced();
  try{
    const info=await api('index');
    defaultHints=info.defaultHints||'';
    unrestricted=info.permissionMode==='unrestricted';
    ({list,devices,voices,macVoices,net}=info);catalog=info.catalog||macVoices.map(name=>({name,locale:'en-US'}));prefs=info.preferences;
    if(!list.length)throw Error('No existing agents were found on this Letta account.');
    const prior=get('device');
    device=devices.find(d=>d.id===prior)||devices.find(d=>d.online);
    renderDevices();
    const a=list.find(a=>a.id===get('agent'))||list[0];
    await selectAgent(a);
    if(info.deviceError)showError(info.deviceError,true);
    setTimeout(updateNetwork,1800);
  }catch(e){$('agents').replaceChildren(el('div','loading','Letta unavailable'));showError(e.message,true)}
  finally{opening=false;paint()}
}
async function updateNetwork(){
  try{net=await api('network');renderDevices()}catch{}
}
function toggleTranscript(on=true,remember=true){
  if(remember)set('transcript',on?'open':'closed');
  $('transcript').hidden=!on;
  document.body.classList.toggle('openThread',on);$('toggleTranscript').classList.toggle('active',on);
  $('toggleTranscript').setAttribute('aria-expanded',String(on));
  $('toggleTranscript').querySelector('b').hidden=true;
  if(on){
    renderPendingSpeech();
    if(thread&&!task)history();
    else scroll();
  }
}
let pendingKey='';
function renderPendingSpeech(){
  if($('transcript').hidden)return;
  const preview=heard||(recording?'Listening…':decoding?'Transcribing…':'');
  const rows=queue.map(q=>['Queued',q.text]);
  if(preview)rows.push(['Live',preview]);
  const key=JSON.stringify(rows);
  if(pendingKey===key)return;
  pendingKey=key;
  const list=$('timeline'),follow=list.scrollHeight-list.scrollTop-list.clientHeight<90;
  $('pendingSpeech').replaceChildren(...rows.map(([state,text])=>{
    const row=el('div','message user pending');
    row.append(el('div','by','You · '+state),document.createTextNode(text));
    return row;
  }));
  if(follow)scroll();
}
function message(row){
  const box=el('div','message '+row.role);
  const by=el('div','by',row.role==='user'?'You':agent.name);
  if(row.date)by.append(el('time','',new Date(row.date).toLocaleString([],{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})));
  if(row.role==='assistant'&&row.text)by.append(action('sound','Read aloud',()=>{
    activate();if(task)task.muted=true;speaker.say(row.text,voiceFor(agent));
  }));
  box.append(by,document.createTextNode(row.text||'…'));return box;
}
function scroll(){const e=$('timeline');e.scrollTop=e.scrollHeight}
function renderHistory(){
  $('messages').replaceChildren(...messages.map(message));
  if(!messages.length&&!task)$('messages').append(el('p','muted',thread?'No messages yet.':'Opening conversation…'));
  $('older').hidden=!older;
}
async function history(more=false){
  if(!thread||task)return;
  const id=++fetchId;
  $('refresh').disabled=$('older').disabled=true;
  if(!messages.length)$('messages').replaceChildren(el('p','muted','Loading messages…'));
  try{
    const data=await api('history',{...scope(),older:more?older:null});
    if(id!==fetchId||task)return;
    const timeline=$('timeline'),previous=timeline.scrollHeight;
    messages=more?[...data.messages,...messages]:data.messages;older=data.older;
    renderHistory();
    if(more)timeline.scrollTop+=timeline.scrollHeight-previous;else scroll();
  }catch(e){if(id===fetchId){renderHistory();showError(e.message)}}
  finally{if(id===fetchId)$('refresh').disabled=$('older').disabled=false}
}

const modal=$('modal'),body=$('body');
let dialogEpoch=0,approval=null;
function closeDialog(){
  if(approval) decide(false);
  else if(modal.open){dialogEpoch++;modal.close()}
}
function dialog(title){
  if(approval)return false;
  $('title').textContent=title;body.replaceChildren();
  if(!modal.open)modal.showModal();
  return ++dialogEpoch;
}
function trouble(text){
  body.querySelector('.error')?.remove();
  body.append(el('div','error',text));
}
function decide(allow){
  if(!approval)return;
  const {id,ws}=approval;
  if(ws.readyState===1)ws.send(JSON.stringify({type:'approval',id,allow}));
  approval=null;closeDialog();
  if(task?.checks.length)askNext();
  else{mic?.approval(false);syncOutput();paint()}
}
function askNext(){
  if(approval||!task?.checks.length)return;
  const req=task.checks.shift();
  dialog('Allow this action?');approval=req;
  mic?.approval(true);resetInput();paint();
  const resume=mic&&!mic.userMuted?' Listening resumes when this review ends.':'';
  body.append(el('p','',agent.name+' wants to use '+req.tool+' on '+computerName(device)+'.'),
    el('pre','',JSON.stringify(req.input,null,2)),el('p','','This request expires after two minutes.'+resume));
  const line=el('div','line group');
  line.append(btn('Deny',()=>decide(false)),btn('Allow once',()=>decide(true),'primary'));
  body.append(line);line.firstChild.focus();
}
function enqueue(text,source,preparation){
  if(!text.trim()||!thread||thread.archived||!device?.online)return;
  if(queue.length>=4){addDraft(text);showError('Four prompts are queued. The next one is in your draft.');return}
  if(source==='text'&&speaker.busy)interrupt();
  showError('');
  queue.push({...scope(),device:device.id,text:text.trim(),source,muted:!autoSpeak,preparation});
  if((source==='text'||!autoSpeak)&&$('transcript').hidden)toggleTranscript(true,false);
  processQueue();paint();
}
function addDraft(text){
  const draft=$('draft');
  draft.value+=(draft.value.trim()?' ':'')+text;resizeDraft();
}
function processQueue(){
  if(task||!queue.length)return;
  const req=queue.shift();fetchId++;
  $('refresh').disabled=$('older').disabled=false;
  const user={role:'user',text:req.text,date:new Date()};
  const assistant={role:'assistant',text:'',date:new Date()};
  const mine=task={...req,checks:[],reply:'',sent:false,spoken:0};
  function speakAvailable(last){
    // The speaker can hold a completed answer after the Letta turn ends.
    if(mine.muted||!autoSpeak)return;
    const unsaid=assistant.text.slice(mine.spoken);
    const limit=last?unsaid.length:completedPrefix(unsaid,balanced()&&mine.spoken===0);
    if(limit){
      speaker.append(unsaid.slice(0,limit),voiceFor(agent));
      mine.spoken+=limit;
    }
  }
  $('live').replaceChildren(message(user),message(assistant));
  $('messages').querySelector('.muted')?.remove();scroll();paint();
  function end(reason){
    if(task!==mine)return;
    mine.checks=[];if(approval)decide(false);
    task=null;$('live').replaceChildren();
    if(reason){
      clearVoice();showError(reason);
      if(!mine.sent)addDraft(req.text);
      while(queue.length)addDraft(queue.shift().text);
      if(mine.sent)messages.push(user);
    }else{
      messages.push(user);
      if(assistant.text)messages.push(assistant);
      else showError('Letta returned no spoken text. Check the transcript.');
      if($('transcript').hidden)$('toggleTranscript').querySelector('b').hidden=false;
      speakAvailable(true);
    }
    renderHistory();scroll();paint();
    if(queue.length)processQueue();
    else if(!$('transcript').hidden){
      const seq=loadId;
      setTimeout(()=>{if(!task&&seq===loadId&&!$('transcript').hidden&&$('timeline').scrollHeight-$('timeline').scrollTop-$('timeline').clientHeight<100)history()},1200);
    }
  }
  const ws=channel('chat',req,event=>{
    if(task!==mine)return;
    if(event.type==='sent'){mine.sent=true;user.otid=event.otid}
    if(event.type==='approval'){mine.checks.push({...event,ws});askNext()}
    if(event.type==='expired'){
      mine.checks=mine.checks.filter(c=>c.id!==event.id);
      if(approval?.id===event.id)decide(false);
    }
    if(event.type==='message_end'){
      speakAvailable(true);
      mine.breakBefore=!!mine.reply;
    }
    if(event.type==='text'||event.type==='reset'){
      mine.reply=event.type==='reset'?'':mine.reply+(mine.breakBefore?'\n\n':'')+event.content;
      mine.breakBefore=false;
      assistant.text=mine.reply;
      if(event.type==='reset'){mine.spoken=0;speaker.stop()}
      else speakAvailable(false);
      const e=$('timeline'),follow=e.scrollHeight-e.scrollTop-e.clientHeight<90;
      $('live').lastChild.replaceWith(message(assistant));if(follow)scroll();paint();
    }
    if(event.type==='error')end(event.reason);
    if(event.type==='done')end();
  },()=>end('Connection closed. Check the transcript before sending anything again.'));
}
function interrupt(){
  speaker.stop();
  if(task)task.muted=true;
}
function startMic(mode){
  if(mic||!agent||!thread||!device?.online||approval)return;
  showError('');activate();
  if(mode!=='auto')holdForInput(0);
  heard='';callState='Opening microphone…';
  if(autoSpeak&&(balanced()||voices.includes(voiceFor(agent))))api('warm',{voice:voiceFor(agent)}).catch(()=>{});
  let highest=0;
  const current=new Microphone(mode,{
    level:input,
    open:()=>{current.playback(play==='speaking');callState=mode==='draft'?'Dictating…':'Listening…';paint()},
    event:e=>{
      if(mic!==current)return;
      if(e.type==='start'){
        highest=e.n;recording=true;decoding=false;heard='';holdForInput(e.n,e.barge);
      }else if(e.type==='partial'&&e.n>=highest){heard=e.text}
      else if(e.type==='decoding'&&e.n>=highest){decoding=true;recording=false}
      else if(e.type==='final'||e.type==='empty'){
        const interrupted=pendingInput.get(e.n);
        pendingInput.delete(e.n);
        if(e.n>=highest){decoding=false;recording=false;heard=''}
        if(e.type==='empty'){
          if(mode!=='auto')showError('No clear speech detected. Hold until you finish speaking.');
        }else{
          if(e.engine)lastEngine=e.engine;
          const v=e.text.trim();
          const command=v.toLowerCase().replace(/[.!?,]/g,'').trim();
          if(v&&interrupted&&mode!=='draft')interrupt();
          // Only the composer microphone can dictate into the message box.
          // An existing draft never changes the destination of later speech.
          if(mode==='draft'){addDraft(v);$('draft').focus()}
          else if(['stop listening','voice off','end voice mode'].includes(command))clearVoice();
          else if(['stop speaking','stop audio'].includes(command))interrupt();
          else if(v)enqueue(v,mode,e.preparation);
          if(e.engine==='Whisper base.en')showError('Using backup recognition. Restart the app to retry Qwen3-ASR.');
        }
        syncOutput();
      }
      paint();
    },
    close:()=>{if(mic===current){mic=null;resetInput();paint()}},
    error:reason=>showError(reason)
  },Number(pauseLength()),barge,{
    deviceId:get('microphone'),
    profile:profile(),hints:balanced()?get('sttHints',defaultHints):undefined,
    target:balanced()&&mode==='auto'?{...scope(),device:device.id}:undefined,
    words:[agent.name,...list.filter(favorite).slice(0,5).map(a=>a.name)]
  });
  mic=current;paint();current.start();
}
function finishHold(){
  if(mic?.mode==='hold'){decoding=true;mic.finish();paint()}
}
function resizeDraft(){
  const d=$('draft');
  d.style.height='auto';d.style.height=Math.min(141,d.scrollHeight)+'px';paint();
}
function submit(){
  if($('send').disabled)return;
  activate();
  const d=$('draft'),value=d.value;d.value='';resizeDraft();
  enqueue(value,'text');
}
$('call').onclick=()=>{if(mic){mic.stop();paint()}else startMic('auto')};
$('hold').onpointerdown=e=>{
  if(e.button!==0)return;e.preventDefault();$('hold').setPointerCapture(e.pointerId);startMic('hold');
};
$('hold').onpointerup=finishHold;
$('hold').onpointercancel=()=>{if(mic?.mode==='hold')mic.stop()};
$('hold').oncontextmenu=e=>e.preventDefault();
$('hold').onkeydown=e=>{if(!e.repeat&&['Space','Enter'].includes(e.code)){e.preventDefault();startMic('hold')}};
$('hold').onkeyup=e=>{if(['Space','Enter'].includes(e.code))finishHold()};
$('pause').onclick=()=>{
  mic.mute(!mic.userMuted);resetInput();paint();
};
function setBarge(on){
  barge=on;set('barge',on?'yes':'no');mic?.setBarge(on);paint();
}
$('barge').onclick=()=>setBarge(!barge);
$('dictate').onclick=()=>mic?mic.finish():startMic('draft');
$('stop').onclick=interrupt;
$('sound').onclick=()=>{
  autoSpeak=!autoSpeak;set('read',autoSpeak?'yes':'no');
  if(!autoSpeak){interrupt();for(const q of queue)q.muted=true}
  else activate();
  paint();
};
$('toggleTranscript').onclick=()=>toggleTranscript($('transcript').hidden);
$('closeTranscript').onclick=()=>toggleTranscript(false);
$('refresh').onclick=()=>history();
$('older').onclick=()=>history(true);
$('draft').oninput=resizeDraft;
$('draft').onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();submit()}};
$('send').onclick=submit;
$('search').oninput=renderAgents;
$('openRail').onclick=()=>document.body.classList.add('showRail');
$('dismissRail').onclick=$('shade').onclick=()=>document.body.classList.remove('showRail');
$('close').onclick=closeDialog;
modal.oncancel=e=>{e.preventDefault();closeDialog()};
modal.onclick=e=>{if(e.target===modal){const r=modal.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)closeDialog()}};
$('clearNotice').onclick=()=>showError('');
window.voiceAccountCanChange=()=>!task&&!mic&&!opening&&!queue.length&&!$('draft').value.trim()&&!approval;
$('connect').onclick=()=>nativeAccount?.postMessage('connect');
$('retry').onclick=async()=>{
  if(!agent)return init();
  if(!switchable()||mic)return;
  try{await refreshDevices();showError('')}catch(e){showError(e.message,true)}
};
window.addEventListener('keydown',e=>{
  if(modal.open)return;
  if(e.code==='Space'&&speaker.busy&&mic?.mode==='auto'&&!['INPUT','TEXTAREA','SELECT'].includes(e.target.tagName)){
    e.preventDefault();e.stopPropagation();if(!e.repeat)interrupt();return;
  }
  if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'){
    e.preventDefault();if($('rail').offsetWidth===0)document.body.classList.add('showRail');
    $('search').focus();$('search').select();return;
  }
  if(e.code==='Escape'){
    if(mic||speaker.busy){clearVoice();paint()}
    else if(document.body.classList.contains('showRail'))document.body.classList.remove('showRail');
    else toggleTranscript(false);
  }
  if(e.code==='Space'&&!['INPUT','TEXTAREA','BUTTON','SELECT'].includes(e.target.tagName)&&!e.altKey&&!e.metaKey){
    e.preventDefault();if(!e.repeat)startMic('hold');
  }
});
window.addEventListener('keyup',e=>{if(e.code==='Space')finishHold()});
window.addEventListener('blur',()=>{if(mic?.mode==='hold'&&!mic.ending)mic.stop()});
window.addEventListener('pagehide',clearVoice);

function choice(name,detail,selected,click){
  const b=btn('',click,'choice'+(selected?' selected':''));
  const text=el('div','info');text.append(el('span','',name));
  if(detail)text.append(el('small','',detail));
  b.append(text);if(selected)b.append(icon(el('i'),'check'));return b;
}
function field(placeholder){
  const f=el('input','field');f.placeholder=placeholder;f.setAttribute('aria-label',placeholder);f.autocomplete='off';return f;
}
function chooseConversation(){
  if(!switchable())return;
  clearVoice();paint();
  const epoch=dialog(agent.name+' · Conversations');
  const query=field('Search conversation titles');
  const archive=btn('Archived',()=>{archived=!archived;archive.textContent=archived?'Show active':'Archived';load()},'minor');
  const list=el('div');
  let archived=false,seq=0;
  const row=item=>choice(item.title,(item.date?new Date(item.date).toLocaleDateString()+'  ·  ':'')+(item.id==='default'?'Main thread':item.id.slice(-8)),item.id===thread?.id,()=>{
    closeDialog();selectThread(item);
  });
  async function load(after){
    const token=++seq;
    if(!after){
      list.replaceChildren();
      if(!archived&&!query.value.trim())list.append(row({id:'default',title:'Default conversation'}));
    }
    const spinner=el('div','row muted','Loading…');list.append(spinner);
    try{
      const data=await api('conversations',{agent:agent.id,archived,after,search:query.value});
      if(epoch!==dialogEpoch||token!==seq)return;
      for(const item of data.items)list.append(row(item));
      if(data.after&&data.after!==after){
        const more=btn('Load more',()=>{more.remove();load(data.after)},'minor');list.append(more);
      }else if(list.childElementCount===1)list.append(el('p','','No conversations found.'));
    }catch(e){if(epoch===dialogEpoch)trouble(e.message)}
    finally{spinner.remove()}
  }
  let timer;
  query.oninput=()=>{clearTimeout(timer);timer=setTimeout(()=>load(),320)};
  const top=el('div','line');top.append(btn('New conversation',newThread,'minor'),el('div','space'),archive);
  body.append(query,top,list);query.focus();load();
}
function newThread(){
  if(!switchable())return;
  clearVoice();paint();
  const epoch=dialog('New conversation');
  const f=field('Conversation title');f.maxLength=120;
  const create=btn('Create conversation',async()=>{
    if(!f.value.trim())return trouble('Enter a title.');
    create.disabled=true;
    try{
      const item=await api('new',{agent:agent.id,title:f.value});
      if(epoch===dialogEpoch){closeDialog();selectThread(item)}
    }catch(e){if(epoch===dialogEpoch)trouble(e.message)}
    finally{create.disabled=false}
  },'primary');
  f.onkeydown=e=>{if(e.key==='Enter')create.click()};
  body.append(el('p','','Start a separate transcript with '+agent.name+'. Existing conversations stay in Letta.'),f,create);f.focus();
}
$('thread').onclick=chooseConversation;$('new').onclick=newThread;
function selectBox(options,current,fn){
  const s=el('select');
  for(const [value,title] of options){const o=el('option','',title);o.value=value;o.selected=value===current;s.append(o)}
  s.onchange=()=>fn(s.value);return s;
}
function voiceSettings(){
  if(!agent)return;
  clearVoice();paint();
  dialog('Voice settings');
  const who=el('label','',agent.name+'’s voice');
  const select=el('select');
  const filter=field('Find a voice or language');
  const empty=el('p','','No matching voices.');
  const suggested=['Jamie (Premium)','Zoe (Premium)','Evan (Enhanced)','Nathan (Enhanced)','Lee (Premium)','Alex','Daniel (Enhanced)','Daniel','Allison (Premium)','Allison (Enhanced)','Ava (Premium)','Matilda (Premium)','Allison','Joelle (Enhanced)'];
  const novelty=new Set(['Albert','Bad News','Bahh','Bells','Boing','Bubbles','Cellos','Good News','Jester','Junior','Organ','Superstar','Trinoids','Wobble','Whisper','Zarvox']);
  const displayName=locale=>{try{return new Intl.DisplayNames(['en'],{type:'language'}).of(locale)}catch{return locale}};
  const byName=(a,b)=>a.name.localeCompare(b.name);
  let selected=voiceFor(agent);
  const fill=()=>{
    select.replaceChildren();
    const query=filter.value.trim().toLowerCase();
    const byGroup=new Map();
    const add=(title,name,caption)=>{
      const synonyms=caption.includes('British English')?'UK GB United Kingdom'+(name==='Jamie (Premium)'?' Malcolm':''):'';
      if(query&&!(title+' '+caption+' '+name+' '+synonyms).toLowerCase().includes(query))return;
      if(!byGroup.has(title)){
        const opt=el('optgroup');opt.label=title;byGroup.set(title,opt);select.append(opt);
      }
      const o=el('option','',caption);o.value=name;o.selected=name===selected;byGroup.get(title).append(o);
    };
    for(const name of suggested){
      const match=catalog.find(x=>x.name===name);
      if(match)add('Featured Mac voices',name,voiceCaption(name));
    }
    for(const name of ['Ryan','Aiden',...voices.filter(v=>v!=='Ryan'&&v!=='Aiden')]){
      if(voices.includes(name))add('Qwen3',name,label(name));
    }
    const remaining=catalog.filter(x=>!suggested.includes(x.name)&&!novelty.has(x.name));
    const group=x=>x.locale.startsWith('en-')?'English':displayName(x.locale.split('-')[0]);
    remaining.sort((a,b)=>(group(a)==='English'?0:1)-(group(b)==='English'?0:1)||group(a).localeCompare(group(b))||byName(a,b));
    for(const x of remaining)add('Mac · '+group(x),x.name,voiceCaption(x.name));
    for(const x of catalog.filter(x=>novelty.has(x.name)))add('Mac · Novelty',x.name,x.name);
    empty.hidden=!!select.options.length;
    select.hidden=!empty.hidden;
    preview.disabled=done.disabled=!empty.hidden;
  };
  select.onchange=()=>{speaker.stop();selected=select.value};
  filter.oninput=fill;
  who.append(select);
  const preview=btn('Preview voice',()=>{activate();interrupt();speaker.say('Hello. I’m ready when you are. What would you like to talk about?',select.value)});
  const done=btn('Save voice',()=>{if(select.value){savePref(agent,{voice:select.value});paint()}closeDialog();interrupt()},'primary');
  fill();
  api('voices').then(data=>{if(data.catalog&&modal.open&&select.isConnected){catalog=data.catalog;fill()}}).catch(()=>{});
  const line=el('div','line voiceActions');
  line.append(preview,
    btn('Stop audio',interrupt,'minor'));
  const variant=el('label','group','Voice mode');
  const explanation=el('p');
  const vocabulary=el('label','group','Spelling hints');
  const terms=field('Names and terms, separated by commas');
  terms.value=get('sttHints',defaultHints);terms.spellcheck=false;terms.maxLength=180;
  terms.oninput=()=>set('sttHints',terms.value);
  vocabulary.append(terms);
  const silence=el('label','group','Send hands-free speech after a pause of');
  const pauses=selectBox([['650','0.65 seconds'],['900','0.9 seconds'],['1300','1.3 seconds'],['1800','1.8 seconds']],pauseLength(),v=>set(profile()+'Pause',v));
  silence.append(pauses);
  function reflectMode(){
    explanation.textContent=balanced()
      ?'Qwen shows live captions and handles noisy speech. Whisper Turbo transcribes clear speech during the pause. Mac voices start streaming as the reply arrives.'
      :'The original 1.3 speech settings use Qwen for captions and final transcripts. Mac voices read one phrase at a time.';
    pauses.value=pauseLength();vocabulary.hidden=!balanced();
  }
  variant.append(selectBox([['classic','Classic · Version 1.3'],['balanced','Balanced · Qwen + Whisper Turbo']],profile(),value=>{
    set('voiceProfile',value);reflectMode();primeBalanced();
  }));
  reflectMode();
  const inputDevice=el('label','group','Microphone');
  const savedInput=get('microphone');
  const choices=[['','System default']];
  function showInputs(){
    const selected=choices.some(([id])=>id===savedInput)?choices:[...choices,[savedInput,'Saved microphone · unavailable']];
    inputDevice.querySelector('select')?.remove();
    inputDevice.append(selectBox(selected,get('microphone'),v=>set('microphone',v)));
  }
  showInputs();
  navigator.mediaDevices?.enumerateDevices?.().then(devices=>{
    if(!inputDevice.isConnected)return;
    for(const d of devices){
      if(d.kind==='audioinput'&&d.deviceId&&d.deviceId!=='default'&&d.label)choices.push([d.deviceId,d.label]);
    }
    showInputs();
  }).catch(()=>{});
  const option=el('label','group','Barge-in');
  option.append(selectBox([['yes','On · Speak to interrupt'],['no','Off · Space or Stop audio only']],barge?'yes':'no',v=>setBarge(v==='yes')));
  line.append(done);
  body.append(variant,explanation,el('div','eyebrow','Spoken replies'),filter,who,empty,line,
    el('div','eyebrow','Speech input · this device'),inputDevice,vocabulary,
    el('p','','Start voice and Hold to talk send speech automatically. Use the microphone in the message box to dictate a draft.'),
    silence,option,el('p','','During a hands-free call, speak over a reply to stop the audio and ask your next question. You can toggle Barge-in on the main screen at any time.'),
    el('div','eyebrow','Voice controls'),
    el('p','','Start voice listens for a pause. Say “stop listening” between replies to end the call. Hold Space for push-to-talk. Your saved voice follows this agent across your Macs.'),
    el('p','',(lastEngine?'Last transcription used '+lastEngine+'. ':'')+'Speech is transcribed on the host Mac. The selected agent and favorites help with spelling. Letta receives the text you send.'),
    el('div','eyebrow',unrestricted?'Letta tools · Unrestricted':'Letta tools · Standard'),
    el('p','',unrestricted?'Agents can run Bash and change files as the signed-in user on the selected computer without routine approvals.':'Letta uses its standard permission checks. Review tool requests carefully, including commands on the selected computer.'));
  modal.addEventListener('close',()=>speaker.stop(),{once:true});
}
$('settings').onclick=$('voice').onclick=voiceSettings;
async function refreshDevices(){
  const info=await api('devices');devices=info.devices;net=info.net;
  if(device)device=devices.find(d=>d.id===device.id)||{...device,online:false};
  else device=devices.find(d=>d.online&&d.id===get('device'))||devices.find(d=>d.online);
  renderDevices();paint();
}
$('devices').onclick=async()=>{
  clearVoice();paint();
  const epoch=dialog('Letta computer');
  body.append(el('p','','Checking computers…'));
  try{
    await refreshDevices();if(epoch!==dialogEpoch)return;
    body.replaceChildren(el('p','','Choose the computer where Letta runs agent tools. Sound stays on the Mac you are using.'));
    const group=el('div','group');body.append(group);
    for(const d of devices){
      const b=choice(computerName(d),d.name+' · '+(d.online?'Online':'Offline'),d.id===device?.id,()=>{
        clearVoice();device=d;set('device',d.id);closeDialog();renderDevices();paint();showError('');
      });
      b.disabled=!d.online;group.append(b);
    }
    if(!devices.length)body.append(el('p','','Open Letta on an execution computer, connect it to your account and refresh.'));
    body.append(btn('Refresh',()=>$('devices').click(),'minor'));
  }catch(e){if(epoch===dialogEpoch)trouble(e.message)}
};
async function network(){
  clearVoice();paint();
  const epoch=dialog('Your tailnet');
  body.append(el('p','','Checking private access…'));
  await updateNetwork();if(epoch!==dialogEpoch)return;
  body.replaceChildren(el('p','','Keep Cadence for Letta open on the host Mac. With Tailscale connected, open the private link in Safari or Chrome on a selected Mac. Anyone using that Mac can see your conversations, send prompts and approve tools.'));
  if(net.url){
    const f=field('Private HTTPS link');f.readOnly=true;f.value=net.url;f.onclick=()=>f.select();
    const copy=btn('Copy link',async()=>{f.focus();f.select();try{await navigator.clipboard.writeText(f.value);copy.textContent='Copied'}catch{copy.textContent='Press ⌘ C'}},'primary');
    body.append(f,copy);
  }else body.append(el('p','',net.share?(net.note||'Waiting for Tailscale…'):'Sharing is off.'));
  body.append(el('div','eyebrow','Other Macs'));
  let devices=net.peers||[];
  const selected=new Set();
  if(!net.share&&!net.remote){
    try{
      const options=await api('peers');
      if(epoch!==dialogEpoch)return;
      devices=options.choices;
      devices.forEach(d=>{if(options.selected.includes(d.id))selected.add(d.id)});
    }catch{devices=[]}
  }
  for(const d of devices){
    if(!net.share&&!net.remote){
      const row=el('label','row'),check=el('input');
      check.type='checkbox';check.checked=selected.has(d.id);check.style.width='auto';
      check.onchange=()=>{if(check.checked)selected.add(d.id);else selected.delete(d.id)};
      row.append(check,el('span','',d.name),el('span','muted',d.online?'Online':'Offline'));body.append(row);
      continue;
    }
    const row=el('div','row');row.append(el('span','',d.name),el('b','dot'+(d.online?' on':'')),el('span','muted',d.online?'Online':'Offline'));body.append(row);
  }
  if(!devices.length)body.append(el('p','','Connect both Macs to the same Tailscale account, then refresh.'));
  if(net.share&&!net.remote)body.append(el('p','','Turn off sharing to change the selected Macs.'));
  if(!net.remote){
    const row=el('div','line group');
    const toggle=btn(net.share?'Turn off sharing':'Enable sharing',async()=>{
      toggle.disabled=true;
      try{net=await api('share',{on:!net.share,ids:[...selected]});if(epoch===dialogEpoch)network()}
      catch(e){if(epoch===dialogEpoch)trouble(e.message)}
      finally{toggle.disabled=false}
    });
    row.append(toggle,btn('Refresh',network,'minor'));body.append(row);
  }
}
$('network').onclick=network;
window.addEventListener('focus',()=>{
  if(agent&&!task&&!modal.open){
    refreshDevices().catch(()=>{});
    if(!$('transcript').hidden&&!mic&&!opening&&$('timeline').scrollHeight-$('timeline').scrollTop-$('timeline').clientHeight<60)history();
  }
});
toggleTranscript(get('transcript',window.innerWidth>730?'open':'closed')==='open',false);
init();
window.addEventListener('hostclose',()=>{clearVoice();paint()});
