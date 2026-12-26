// One brush-like broken circle: a single filled shape between an outer circle and an
// off-centre inner circle, so the line swells and thins the way an ink stroke does.
const canvas=document.getElementById('orb'),c=canvas.getContext('2d');
const still=matchMedia('(prefers-reduced-motion: reduce)');
const INK='#17120d',TAU=Math.PI*2,K=650/300;
const END=35*Math.PI/180-Math.PI/2,START=55*Math.PI/180-Math.PI/2; // the gap sits at the upper right
let last=0,sound=0,level=0,mode='idle',spin=0;
export function input(x){level=Math.min(1,x*4)}
export function mood(x){mode=x}
export function tint(){} // the ink stays black for every agent
const at=(x,y,r,a)=>[x+r*Math.cos(a),y+r*Math.sin(a)];
function cap(from,to,dir){
  // Round the stroke's end by bulging it a little way into the gap.
  const mx=(from[0]+to[0])/2,my=(from[1]+to[1])/2,a=(dir>0?END:START)+dir*Math.PI/2;
  const b=.5*Math.hypot(to[0]-from[0],to[1]-from[1]);
  c.quadraticCurveTo(mx+b*Math.cos(a),my+b*Math.sin(a),to[0],to[1]);
}
function frame(now){
  requestAnimationFrame(frame);
  const active=mode!=='idle';
  if(document.hidden||now-last<(still.matches?450:active?42:95))return;
  const dt=Math.min(.2,(now-last)/1000);last=now;
  sound+=(level-sound)*.43;level*=.87;
  const t=still.matches?1.9:now/1750;
  const a=mode==='speaking'?.42+.23*Math.sin(t*15)+.16*Math.cos(t*22):sound;
  // While the agent thinks the circle turns slowly; otherwise it settles upright.
  if(mode==='thinking'&&!still.matches)spin+=dt*.9;
  else spin+=(Math.round(spin/TAU)*TAU-spin)*.12;
  const inner=98-6*a-1.3*Math.sin(t*2);          // louder sound, heavier line
  const drift=.12*Math.sin(t*.5);                // the heavy side wanders a little
  const ix=150+10*Math.cos(drift-Math.PI/2),iy=150+10*Math.sin(drift-Math.PI/2); // heaviest at the foot, so the opening stays centred
  const size=.975+.025*a;
  c.setTransform(K,0,0,K,0,0);c.clearRect(0,0,300,300);
  c.translate(150,150);c.rotate(spin);c.scale(size,size);c.translate(-150,-150);
  const outEnd=at(150,150,122,END),inEnd=at(ix,iy,inner,END),inStart=at(ix,iy,inner,START),outStart=at(150,150,122,START);
  c.beginPath();
  c.arc(150,150,122,START,END+TAU);
  cap(outEnd,inEnd,1);
  c.arc(ix,iy,inner,END+TAU,START,true);
  cap(inStart,outStart,-1);
  c.closePath();c.fillStyle=INK;c.fill();
}
requestAnimationFrame(frame);
