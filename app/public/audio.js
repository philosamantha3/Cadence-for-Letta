export function channel(kind,config,receive,closed){
  const ws=new WebSocket((location.protocol==='https:'?'wss://':'ws://')+location.host+'/'+kind);
  ws.binaryType='arraybuffer';
  ws.onopen=()=>ws.send(JSON.stringify(config));
  ws.onmessage=e=>receive(typeof e.data==='string'?JSON.parse(e.data):e.data);
  ws.onclose=()=>closed?.();
  return ws;
}
let ctx,worklet,output;
export function activate(){
  if(!ctx||ctx.state==='closed'){
    ctx=new AudioContext({latencyHint:'interactive'});
    output=ctx.createGain();
    output.connect(ctx.destination);
    worklet=null;
  }
  if(ctx.state!=='running')ctx.resume().catch(()=>{});
  return ctx;
}
export class Microphone{
  constructor(mode,events,pause,barge=false,options={}){
    this.barge=barge;this.resumeAt=0;
    this.userMuted=false;this.approvalPending=false;
    this.options=options;
    this.mode=mode;this.events=events;this.pending=[];this.pause=pause;
  }
  async start(){
    try{
      if(!navigator.mediaDevices?.getUserMedia)throw Error('Use the Mac app or the private HTTPS link for microphone access.');
      const audio=activate();
      const {deviceId,words,profile,hints,target}=this.options;
      const stream=await navigator.mediaDevices.getUserMedia({
        audio:{channelCount:1,echoCancellation:true,noiseSuppression:true,autoGainControl:true,
          ...(deviceId?{deviceId:{exact:deviceId}}:{})},video:false
      });
      if(this.closed||this.ending){stream.getTracks().forEach(t=>t.stop());return this.stop()}
      this.stream=stream;
      for(const t of stream.getAudioTracks())t.enabled=!this.paused;
      stream.getAudioTracks()[0].onended=()=>this.fail('Microphone disconnected.');
      worklet??=audio.audioWorklet.addModule('/mic.js');
      try{await worklet}catch(e){worklet=null;throw e}
      if(this.closed||this.ending)return this.stop();
      this.source=audio.createMediaStreamSource(stream);
      this.unit=new AudioWorkletNode(audio,'voice-input',{
        numberOfInputs:2,numberOfOutputs:1,outputChannelCount:[1],
        channelCount:1,channelCountMode:'explicit'
      });
      this.unit.port.onmessage=({data})=>{
        if(this.closed)return;
        if(data.finished)return this.endCapture();
        if((this.ending&&!this.flushing)||this.paused||this.guarded())return;
        if(!this.ending)this.events.level(data.peak);
        // Second channel is a synchronized copy of this app's playback only.
        let frame=data.frame;
        if(this.mode==='auto'&&this.barge&&data.reference){
          const pair=new Uint8Array(1280);
          pair.set(new Uint8Array(frame));
          pair.set(new Uint8Array(data.reference),640);
          frame=pair.buffer;
        }
        if(!this.ready){
          this.pending.push(frame);
          if(this.pending.length>750)this.fail('Voice input took too long to start.');
        }else if(this.ws.readyState===1){
          if(this.ws.bufferedAmount>320000)this.fail('Slow connection. Restart voice.');
          else this.ws.send(frame);
        }
      };
      this.source.connect(this.unit);
      if(this.mode==='auto'){
        this.reference=output;
        output.connect(this.unit,0,1);
      }
      this.silence=audio.createGain();this.silence.gain.value=0;
      this.unit.connect(this.silence).connect(audio.destination);
      this.ws=channel('listen',{mode:this.mode,pause:this.pause,words,profile,hints,target},e=>{
        if(this.closed)return;
        if(e.type==='ready'){
          this.ready=true;this.control(this.playing?'P':'S');
          for(const frame of this.pending)this.ws.send(frame);
          this.pending=[];
          if(this.ending&&!this.flushing)this.control('F');
        }
        if(e.type==='error')return this.fail(e.reason);
        if(this.paused||this.guarded())return;
        this.events.event(e);
        if(this.mode!=='auto'&&['final','empty'].includes(e.type))this.stop();
      },()=>{if(!this.closed)this.fail('The microphone connection ended. Start voice to reconnect.')});
      this.events.open();
    }catch(e){
      if(this.closed)return;
      if(e.name==='NotAllowedError')this.fail('Allow microphone access in Privacy & Security or your browser, then try again.');
      else if(e.name==='OverconstrainedError')this.fail('The selected microphone is unavailable. Choose System default in Voice settings.');
      else if(e.name==='NotFoundError')this.fail('Connect a microphone, then try again.');
      else this.fail(e.message||'Unable to start the microphone.');
    }
  }
  control(c){if(this.ws?.readyState===1)this.ws.send(c)}
  guarded(now=performance.now()){
    return this.mode==='auto'&&!this.barge&&(!!this.playing||now<this.resumeAt);
  }
  setBarge(on){
    if(this.mode!=='auto'||this.barge===on)return;
    this.barge=on;this.resumeAt=0;
    if(!this.playing)return;
    this.pending=[];
    this.unit?.port.postMessage('reset');
    this.control('X');this.control('P');
    this.events.level(0);
  }
  playback(on){
    if(!!this.playing===on)return;
    this.playing=on;
    if(this.mode==='auto'&&!this.barge){
      this.pending=[];
      this.unit?.port.postMessage('reset');
      this.events.level(0);
      this.control('X');
      // Discard the speaker tail as well as frames buffered by the audio device.
      this.resumeAt=on?0:performance.now()+450;
    }
    this.control(on?'P':'S');
  }
  get paused(){return this.userMuted||this.approvalPending}
  mute(on){
    this.userMuted=on;
    this.syncPause();
  }
  approval(on){
    if(this.approvalPending===on)return;
    this.approvalPending=on;
    this.syncPause();
  }
  syncPause(){
    if(this.closed)return;
    for(const t of this.stream?.getAudioTracks()||[])t.enabled=!this.paused;
    this.unit?.port.postMessage('reset');
    this.pending=[];this.control('X');this.events.level(0);
    if(!this.paused)this.control(this.playing?'P':'S');
  }
  detach(){
    if(this.reference){
      try{this.reference.disconnect(this.unit)}catch{}
      this.reference=null;
    }
    this.stream?.getTracks().forEach(t=>t.stop());
    this.source?.disconnect();this.unit?.disconnect();this.silence?.disconnect();
    this.events.level(0);
  }
  finish(){
    if(this.ending||this.closed)return;
    this.ending=true;
    if(!this.ws||!this.unit)return this.stop();
    // Stop accepting new sound immediately. Let the worklet deliver the last
    // partial PCM frame before telling the host to transcribe the recording.
    this.flushing=true;
    this.stream.getTracks().forEach(t=>t.stop());
    this.source.disconnect();
    this.unit.port.postMessage('finish');
    this.flushTimer=setTimeout(()=>this.endCapture(),180);
  }
  endCapture(){
    if(this.closed||!this.flushing)return;
    clearTimeout(this.flushTimer);this.flushing=false;this.detach();
    if(this.ready)this.control('F');
  }
  fail(reason){if(!this.closed){this.stop();this.events.error(reason)}}
  stop(){
    if(this.closed)return;
    this.closed=true;clearTimeout(this.flushTimer);this.detach();this.pending=[];
    this.ws?.close();this.events.close();
  }
}
export function phrases(input){
  const clean=input.replace(/```[\s\S]*?(?:```|$)/g,' Code is in the transcript. ')
    .replace(/!{0,1}\[([^\]]+)\]\([^)]*\)/g,'$1').replace(/https?:\/\/\S+/g,'link')
    .replace(/[*_#~`>|]/g,'').replace(/\s+/g,' ').trim();
  const parts=[];
  let x=clean;
  while(x){
    const max=parts.length?325:155;
    if(x.length<=max){parts.push(x);break}
    let i=0;
    for(const m of x.slice(0,max).matchAll(/[.!?…;:]\s/g))if(m.index>30)i=m.index+1;
    if(!i)i=x.lastIndexOf(' ',max);
    if(i<1)i=max;
    parts.push(x.slice(0,i));x=x.slice(i).trim();
  }
  return parts.filter(x=>/[\p{L}\p{N}]/u.test(x));
}
// Start the first sentence as soon as it is complete. A long opening
// clause can also be read while the rest of the sentence is arriving.
export function completedPrefix(text,first=false){
  let i=0;
  for(const m of text.matchAll(/[.!?…][”"’)]*\s+|[,;:]\s+|\s[—–]\s+/g)){
    const end=m.index+m[0].length;
    const prefix=text.slice(0,end);
    const sentence=/^[.!?…]/.test(m[0]);
    if(!sentence&&(!first||end<42))continue;
    if(end<(first?3:24)||prefix.split('```').length%2===0)continue;
    if(/(?:\b(?:Mr|Ms|Mrs|Dr|Prof|e\.g|i\.e)|\b[A-Z])\.\s+$/i.test(prefix)||/^\s*\d+\.\s*$/.test(prefix))continue;
    if(/\[[^\]]*$|\]\([^)]*$/.test(prefix)||prefix.split('`').length%2===0)continue;
    if(first)return end;
    i=end;
  }
  return i;
}
export class Speaker{
  constructor(change,error,profile=()=>'classic'){
    this.profile=profile;
    this.change=change;this.error=error;this.sources=new Set();this.sequence=0;
    this.timing=new WeakMap();this.held=false;this.pending=[];
  }
  clearSources(keep){
    const now=ctx?.currentTime||0;
    for(const src of this.sources){
      if(keep){
        const {when,offset}=this.timing.get(src);
        const position=offset+Math.max(0,now-when);
        if(position<src.buffer.duration)this.pending.push({buf:src.buffer,offset:position});
      }
      src.onended=null;
      try{src.stop();src.disconnect?.()}catch{}
    }
    this.sources.clear();this.until=0;
  }
  // The microphone and speaker share an AudioContext. Pause only the output
  // buffers, keeping their exact offsets while speech detection is uncertain.
  setHeld(on){
    if(this.held===on)return;
    this.held=on;
    if(!this.busy)return;
    if(on){
      this.clearSources(true);
      this.change('paused');
      return;
    }
    const id=this.sequence;
    const remaining=this.pending.splice(0);
    if(!remaining.length)this.change('preparing');
    for(const {buf,offset} of remaining)this.schedule(buf,id,offset);
    if(!this.ws)this.next(id);
  }
  schedule(buf,id,offset=0){
    if(id!==this.sequence)return;
    if(this.held){this.pending.push({buf,offset});return}
    const audio=activate(),src=audio.createBufferSource();
    src.buffer=buf;src.connect(output);
    const when=Math.max(this.until||0,audio.currentTime+(this.profile()==='balanced' ? .035 : .085));
    const first=!this.sources.size;
    this.timing.set(src,{when,offset});
    this.sources.add(src);
    src.onended=()=>{
      if(id!==this.sequence||!this.sources.delete(src))return;
      if(!this.sources.size&&!this.ws&&!this.queue.length&&!this.pending.length)this.stop();
    };
    src.start(when,offset);this.until=when+buf.duration-offset;
    if(first)this.change('speaking');
  }
  stop(){
    this.sequence++;this.ws?.close();this.ws=null;
    this.clearSources(false);this.pending=[];this.queue=[];this.retrying=false;clearTimeout(this.timeout);
    if(this.busy){this.busy=false;this.change('idle')}
  }
  say(text,voice){
    this.stop();this.queue=phrases(text);if(!this.queue.length)return;
    this.voice=voice;this.busy=true;this.change(this.held?'paused':'preparing');this.next(this.sequence);
  }
  append(text,voice){
    const chunks=phrases(text);
    if(!chunks.length)return;
    if(this.busy&&this.voice===voice){
      this.queue.push(...chunks);
      // A previous socket may already have finished while its buffers still play.
      if(!this.ws)this.next(this.sequence);
    }else this.say(text,voice);
  }
  next(id){
    if(id!==this.sequence||this.held||this.ws)return;
    if(!this.queue.length){if(!this.sources.size)this.stop();return}
    const audio=activate(),text=this.queue.shift(),retried=this.retrying;
    this.retrying=false;
    let complete=false,started=false;
    const fail=reason=>{
      if(id!==this.sequence||complete)return;
      complete=true;clearTimeout(this.timeout);
      this.ws?.close();this.ws=null;
      // Retry only before any samples were accepted. A mid-sentence failure
      // must never replay words the listener has already heard.
      if(!started&&!retried){
        this.queue.unshift(text);this.retrying=true;
        this.next(id);return;
      }
      // A failed later request must not discard already scheduled speech.
      this.error(reason);
      this.next(id);
    };
    this.timeout=setTimeout(()=>fail('Speech timed out. Try a Mac voice.'),90000);
    this.ws=channel('speak',{voice:this.voice,text,profile:this.profile()},part=>{
      if(id!==this.sequence||complete)return;
      if(part.type==='error')return fail(part.reason);
      if(part.type==='done'){
        if(!started)return fail('No sound returned. Try another voice.');
        complete=true;this.ws=null;clearTimeout(this.timeout);
        this.next(id);return;
      }
      if(!(part instanceof ArrayBuffer)||!part.byteLength)return;
      const pcm=new Int16Array(part),buf=audio.createBuffer(1,pcm.length,24000),data=buf.getChannelData(0);
      for(let i=0;i<pcm.length;i++)data[i]=pcm[i]/32768;
      this.schedule(buf,id);started=true;
    },()=>{if(!complete)fail('Playback disconnected. Try again.')});
  }
}
