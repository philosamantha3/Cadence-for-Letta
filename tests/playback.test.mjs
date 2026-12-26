import test from 'node:test';
import assert from 'node:assert/strict';
import {Speaker} from '../app/public/audio.js';

const sockets=[],sources=[];
let audio;
globalThis.location=new URL('http://localhost/');
globalThis.WebSocket=class {
  constructor(){sockets.push(this)}
  send(msg){this.request=JSON.parse(msg)}
  close(){this.onclose?.()}
  deliver(data){this.onmessage({data})}
  pcm(seconds){this.deliver(new Int16Array(seconds*24000).fill(2000).buffer)}
  done(){this.deliver(JSON.stringify({type:'done'}));this.close()}
};
globalThis.AudioContext=class {
  constructor(){audio=this}
  currentTime=0;state='running';
  createGain(){return {connect(){}}}
  createBuffer(c,n,rate){return {duration:n/rate,getChannelData:()=>new Float32Array(n)}}
  createBufferSource(){
    const src={connect(){},start(t,offset=0){this.t=t;this.offset=offset},stop(){this.stopped=true}};
    sources.push(src);return src;
  }
};

function setup(){
  sockets.length=sources.length=0;
  const states=[],errors=[];
  const speaker=new Speaker(s=>states.push(s),msg=>errors.push(msg));
  return {speaker,states,errors};
}
test('A possible interruption pauses only output and resumes at the exact sample position',()=>{
  const {speaker,states,errors}=setup();
  try{
    speaker.append('A long answer.','Ava (Premium)');
    sockets[0].pcm(4);sockets[0].pcm(3);
    const [first,second]=sources;
    const stale=first.onended;
    audio.currentTime=first.t+1.25;
    speaker.setHeld(true);
    assert.equal(audio.state,'running');
    assert(first.stopped&&second.stopped);
    assert.equal(states.at(-1),'paused');
    sockets[0].pcm(2);sockets[0].done();
    speaker.append('A second phrase arrived while paused.','Ava (Premium)');
    assert.equal(sockets.length,1);
    assert.equal(sources.length,2);
    audio.currentTime+=5;
    speaker.setHeld(false);
    stale();
    assert.equal(sources.length,5);
    const [, ,a,b,c]=sources;
    assert.equal(a.buffer,first.buffer);
    assert.equal(a.offset,1.25);
    assert.equal(b.buffer,second.buffer);
    assert.equal(b.offset,0);
    assert(Math.abs(b.t-a.t-2.75)<1e-6);
    assert(Math.abs(c.t-b.t-3)<1e-6);
    assert.equal(sockets.length,2);
    sockets[1].pcm(2);sockets[1].done();
    audio.currentTime=a.t+.5;
    speaker.setHeld(true);speaker.setHeld(false);
    assert.equal(sources[6].offset,1.75);
    for(const src of sources.slice(6))src.onended();
    assert.deepEqual(errors,[]);
    assert.equal(states.at(-1),'idle');
    assert(!speaker.busy);
  }finally{speaker.stop()}
});
test('A whole response can wait for recognition with no request or output until released',()=>{
  const {speaker}=setup();
  try{
    speaker.setHeld(true);
    speaker.append('Here is the answer.','Daniel');
    assert.equal(sockets.length,0);
    speaker.setHeld(false);speaker.setHeld(false);
    assert.equal(sockets.length,1);
    sockets[0].onopen();
    assert.equal(sockets[0].request.text,'Here is the answer.');
    sockets[0].pcm(2);sockets[0].done();
    assert.equal(sources.length,1);
  }finally{speaker.stop()}
});
test('Confirmed speech and Stop audio discard all buffered speech, including late packets',()=>{
  const {speaker}=setup();
  try{
    speaker.append('Stop this answer.','Daniel');
    sockets[0].pcm(3);
    speaker.setHeld(true);
    sockets[0].pcm(1);
    speaker.append('Also discard this.','Daniel');
    speaker.stop();
    sockets[0].pcm(3);sockets[0].done();
    speaker.setHeld(false);
    assert.equal(sources.length,1);
    assert(sources[0].stopped);assert(!speaker.busy);
    speaker.append('Fresh reply.','Daniel');
    sockets[1].pcm(3);sockets[1].done();
    assert.equal(sources.length,2);
    assert.equal(sources[1].offset,0);
    assert.equal(sockets.length,2);
  }finally{speaker.stop()}
});
test('A dropped voice request retries once before playback, never after a word has played',()=>{
  const {speaker,errors}=setup();
  try{
    speaker.append('Speak exactly once.','Zoe (Premium)');
    sockets[0].onopen();sockets[0].close();
    sockets[1].onopen();
    assert.deepEqual(sockets[0].request,sockets[1].request);
    assert.deepEqual(errors,[]);
    sockets[1].pcm(2);sockets[1].close();
    assert.equal(sockets.length,2);
    assert.equal(errors.length,1);
    assert.equal(sources.length,1);
    assert(!sources[0].stopped);
    sources[0].onended();
    assert(!speaker.busy);
    speaker.append('Retry once.','Daniel');
    sockets[2].done();sockets[3].done();
    assert.equal(sockets.length,4);
    assert.equal(errors.length,2);
    assert(!speaker.busy);
  }finally{speaker.stop()}
});
