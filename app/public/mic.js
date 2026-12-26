// Convert the actual hardware rate into 20 ms, 16 kHz mono PCM. A windowed
// sinc filter removes frequencies that would otherwise fold into speech.
const rate=16000,steps=32;
class VoiceInput extends AudioWorkletProcessor {
  constructor(){
    super();
    const radius=Math.ceil(12*sampleRate/Math.min(sampleRate,rate));
    this.delay=radius;
    this.size=2*radius+1;
    this.buffer=new Float32Array(this.size*2);
    this.playback=new Float32Array(this.size*2);
    this.filters=Array.from({length:steps+1},(_,phase)=>{
      const weights=new Float32Array(this.size);
      const cutoff=.46*Math.min(1,rate/sampleRate);
      let sum=0;
      for(let j=0;j<this.size;j++){
        const t=j-radius-phase/steps;
        const sinc=t===0?2*cutoff:Math.sin(2*Math.PI*cutoff*t)/(Math.PI*t);
        const window=.5-.5*Math.cos(2*Math.PI*j/(this.size-1));
        weights[j]=sinc*window;sum+=weights[j];
      }
      for(let j=0;j<this.size;j++)weights[j]/=sum;
      return weights;
    });
    this.reset();
    this.port.onmessage=({data})=>{
      if(data==='reset')this.reset();
      if(data==='finish'&&!this.done){
        for(let j=0;j<this.delay;j++)this.add(0);
        if(this.index)this.send();
        this.done=true;this.port.postMessage({finished:true});
      }
    };
  }
  reset(){
    this.chunk=new Int16Array(320);this.index=0;this.peak=0;
    this.reference=new Int16Array(320);this.hasOutput=false;this.playback.fill(0);
    this.at=0;this.phase=0;this.buffer.fill(0);this.done=false;
  }
  send(){
    const frame=this.chunk.buffer,reference=this.hasOutput?this.reference.buffer:null;
    this.port.postMessage({frame,peak:this.peak,reference},reference?[frame,reference]:[frame]);
    if(this.hasOutput)this.reference=new Int16Array(320);
    this.hasOutput=false;
    this.chunk=new Int16Array(320);this.index=0;this.peak=0;
  }
  add(v,r=0){
    this.at=this.at?this.at-1:this.size-1;
    this.buffer[this.at]=this.buffer[this.at+this.size]=v;
    this.playback[this.at]=this.playback[this.at+this.size]=r;
    this.phase+=rate;
    while(this.phase>=sampleRate){
      this.phase-=sampleRate;
      const taps=this.filters[Math.round(this.phase*steps/rate)];
      let s=0,ref=0;
      for(let j=0;j<this.size;j++){
        s+=this.buffer[this.at+j]*taps[j];
        ref+=this.playback[this.at+j]*taps[j];
      }
      this.reference[this.index]=Math.round(Math.min(1,Math.max(-1,ref))*32767);
      if(this.reference[this.index])this.hasOutput=true;
      s=Math.min(1,Math.max(-1,s));
      this.chunk[this.index++]=Math.round(s*32767);
      this.peak=Math.max(this.peak,Math.abs(s));
      if(this.index===320)this.send();
    }
  }
  process(inputs){
    if(this.done)return false;
    const x=inputs[0]?.[0],r=inputs[1]?.[0];
    if(x)for(let i=0;i<x.length;i++)this.add(x[i],r?.[i]||0);
    return true;
  }
}
registerProcessor('voice-input',VoiceInput);
