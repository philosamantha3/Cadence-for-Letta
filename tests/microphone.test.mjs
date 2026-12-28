import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {Microphone} from '../app/public/audio.js';
import {recognitionWords} from '../app/audio.mjs';

function capture(sampleRate,frequency=900,duration=1){
  let Worklet;
  const output=[];
  const context={
    AudioWorkletProcessor:class {
      constructor(){this.port={postMessage:msg=>output.push(msg)}}
    },
    registerProcessor:(name,ctor)=>{assert.equal(name,'voice-input');Worklet=ctor},
    sampleRate
  };
  runInNewContext(readFileSync(new URL('../app/public/mic.js',import.meta.url),'utf8'),context);
  const unit=new Worklet();
  for(let i=0;i<Math.floor(sampleRate*duration);i+=128){
    const n=Math.min(128,Math.floor(sampleRate*duration)-i);
    const samples=Float32Array.from({length:n},(_,k)=>.6*Math.sin(2*Math.PI*frequency*(i+k)/sampleRate));
    unit.process([[samples]]);
  }
  return {unit,output};
}

test('Microphone framing keeps 16 kHz timing across input devices and flushes the tail',()=>{
  for(const rate of [8000,16000,44100,48000,96000]){
    const {unit,output}=capture(rate);
    assert.equal(output.length,50);
    assert(output.every(x=>x.frame.byteLength===640&&x.peak>.54&&x.peak<.64));
    unit.port.onmessage({data:'finish'});
    assert(output.at(-1).finished);
    assert.equal(output.at(-2).frame.byteLength,640);
    assert.equal(unit.process([]),false);
  }
});
test('The capture filter attenuates frequencies above the speech band',()=>{
  for(const rate of [44100,48000]){
    const high=capture(rate,12000,.16).output;
    const speech=capture(rate,3200,.16).output;
    assert(high.slice(1).every(x=>x.peak<.01));
    assert(speech.every(x=>x.peak>.5));
  }
});
test('Muted audio cannot survive in the filter or a half-filled frame',()=>{
  const {unit,output}=capture(48000,800,.012);
  unit.port.onmessage({data:'reset'});
  unit.process([[new Float32Array(960)]]);
  assert.equal(output.length,1);assert.equal(output[0].peak,0);
});
test('Hold release delivers pending audio before the finish signal',()=>{
  const sent=[];
  const mic=new Microphone('hold',{level:()=>{}},1300);
  const {unit}=capture(48000,600,.012);
  mic.stream={getTracks:()=>[]};mic.source={disconnect(){}};
  mic.ws={readyState:1,send:x=>sent.push(x)};
  mic.ready=true;mic.unit={port:{postMessage:data=>unit.port.onmessage({data})},disconnect(){}};
  unit.port.postMessage=msg=>{if(msg.finished)mic.endCapture();else sent.push(msg.frame)};
  mic.finish();
  assert.equal(sent.length,2);assert.equal(sent[0].byteLength,640);assert.equal(sent[1],'F');
  mic.endCapture();assert.equal(sent.length,2);
});
test('Only bounded spelling hints pass from agent names into local recognition',()=>{
  const words=recognitionWords(['Letta','Atlas','Nova',null,'a'.repeat(64),'<script>','  atlas ','River']);
  assert.deepEqual(words,['Letta','Tailscale','tailnet','Cadence for Letta','Atlas','Nova','River']);
});
test('Each microphone can override or clear the suggested spellings',()=>{
  assert.deepEqual(recognitionWords(['Emilie','Jules'], 'Émilie, Jules, jules, @invalid, St. Ives'),
    ['Émilie','Jules','St. Ives','Cadence for Letta','tailnet','Emilie','Letta','Tailscale']);
  assert.deepEqual(recognitionWords(['Yan'],''),['Cadence for Letta','tailnet','Yan','Letta','Tailscale']);
  assert.equal(recognitionWords([],Array.from({length:18},(_,i)=>'a'+i).join(',')).length,16);
  assert(!recognitionWords([]).includes('Émilie'));
});
test('Classic retains the original small vocabulary and ignores trial hints',()=>{
  assert.deepEqual(recognitionWords(['Atlas','Nova','Letta','Nova','Kai'],'Other spellings','classic'),
    ['Letta','Tailscale','tailnet','Atlas','Nova','Kai']);
});
test('Manual mute and transient approvals stay independent across replies',()=>{
  const track={enabled:true};
  const mic=new Microphone('auto',{level:()=>{}},1800,true);
  mic.stream={getAudioTracks:()=>[track]};
  for(let i=0;i<5;i++){
    mic.playback(true);
    assert.equal(mic.guarded(),false);assert(track.enabled);
    mic.approval(true);assert(mic.paused);assert(!track.enabled);
    mic.playback(false);mic.approval(false);
    assert(!mic.paused);assert(track.enabled);assert(!mic.userMuted);
  }
  mic.mute(true);mic.approval(true);mic.playback(true);mic.approval(false);mic.playback(false);
  assert(!track.enabled);assert(mic.userMuted);
  mic.mute(false);assert(track.enabled);
});
test('Switching Barge-in during playback reopens the audio path without ending the call',()=>{
  const mic=new Microphone('auto',{level:()=>{}},1300,false);
  const signals=[];mic.ws={readyState:1,send:c=>signals.push(c)};
  mic.playback(true);assert(mic.guarded());
  mic.setBarge(true);assert(!mic.guarded());
  mic.playback(false);assert(!mic.guarded());
  mic.playback(true);mic.setBarge(false);assert(mic.guarded());
  mic.playback(false);assert(mic.guarded());
  mic.setBarge(true);assert(!mic.guarded());
  assert.deepEqual(signals,['X','P','X','P','S','P','X','P','X','S']);
});
test('Playback reference stays separate and is sample-aligned with input',()=>{
  const {unit,output}=capture(48000,600,0);
  const x=Float32Array.from({length:960},(_,i)=>.4*Math.sin(2*Math.PI*1000*i/48000));
  const quiet=new Float32Array(960);
  unit.process([[x],[x]]);
  assert.deepEqual(new Int16Array(output[0].frame),new Int16Array(output[0].reference));
  unit.port.onmessage({data:'reset'});
  unit.process([[quiet],[x]]);
  assert.equal(output[1].peak,0);
  assert(new Int16Array(output[1].reference).some(v=>v!==0));
  unit.port.onmessage({data:'reset'});
  unit.process([[x],[quiet]]);
  assert.equal(output[2].reference,null);
});
