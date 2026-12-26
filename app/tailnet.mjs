import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {existsSync} from 'node:fs';

const native='/Applications/Tailscale.app/Contents/MacOS/Tailscale';
const cli=[native,'/opt/homebrew/bin/tailscale','/usr/local/bin/tailscale'].find(p=>existsSync(p)) || native;
const run=async(...args)=>JSON.parse((await promisify(execFile)(cli,args,{timeout:4500,maxBuffer:5000000})).stdout);
export function availableMacs(status){
  const host=status.Self;
  return Object.values(status.Peer||{}).filter(p=>p.UserID===host.UserID&&p.OS==='macOS'&&
    typeof p.ID==='string'&&p.ID&&p.ID!==host.ID&&Array.isArray(p.TailscaleIPs));
}
const publicMac=p=>({id:p.ID,name:p.HostName||p.DNSName?.split('.')[0]||'Mac',online:!!p.Online});
export function router(status,allowedIds=[]){
  const host=status.Self;
  const dns=host.DNSName.replace(/\.$/,'').toLowerCase();
  const login=status.User[host.UserID]?.LoginName;
  if(!login||status.BackendState!=='Running'||!status.CertDomains?.includes(dns))throw Error('unavailable');
  const peers=availableMacs(status).filter(p=>allowedIds.includes(p.ID));
  const allowed=new Set(peers.flatMap(p=>p.TailscaleIPs));
  return {dns,login,allowed,peers:peers.map(publicMac)};
}
export function allowedRequest(req,remote,localURL,route,upgrade=false){
  const h=req.headers;
  if(remote&&!route)return false;
  const expected=remote?'https://'+route.dns+':8443':localURL;
  if((remote?(h['x-forwarded-host']||h.host):h.host)!==new URL(expected).host)return false;
  if(remote){
    const last=String(h['x-forwarded-for']||'').split(',').at(-1).trim().replace(/^::ffff:/,'');
    if(h['tailscale-user-login']!==route.login||!route.allowed.has(last))return false;
  }
  if(h.origin!==undefined&&h.origin!==expected)return false;
  if(upgrade&&h.origin!==expected)return false;
  if(h['sec-fetch-site']==='cross-site')return false;
  if(req.method==='POST'&&(h.origin!==expected||h['x-voice']!=='1'||!h['content-type']?.startsWith('application/json')))return false;
  return true;
}
export class Tailnet {
  async choices(){
    try {
      const state=await run('status','--json');
      if(state.BackendState!=='Running')throw Error();
      return availableMacs(state).map(publicMac);
    }catch{return []}
  }
  summary(){return {url:this.enabled?'https://'+this.route.dns+':8443':null,peers:this.route?.peers||[],note:this.note}}
  stop(){this.enabled=false;this.child?.kill('SIGINT');this.child=null;clearInterval(this.timer);this.route=null;this.generation++}
  generation=0;
  async start(port,ids){
    if(this.child||this.starting)return;
    if(!ids?.length)return;
    const generation=this.generation;
    this.starting=true;
    try{
      const route=router(await run('status','--json'),ids);
      const config=await run('serve','status','--json');
      if(generation!==this.generation)return;
      this.route=route;
      if(!route.allowed.size){this.note='No selected Mac is visible on this tailnet.';return}
      if([config,...Object.values(config?.Foreground||{})].some(r=>r?.TCP?.['8443']||Object.keys(r?.Web||{}).some(k=>k.endsWith(':8443')))){
        this.note='Tailscale port 8443 is already in use.';return;
      }
      const child=spawn(cli,['serve','--https=8443','http://127.0.0.1:'+port],
        {stdio:['ignore','pipe','pipe']});
      this.child=child;
      const failed=()=>{
        if(this.child!==child)return;
        this.stop();this.note='Tailscale Serve stopped. Try reconnecting.';
      };
      child.on('error',failed);child.on('close',failed);
      child.stderr.resume();child.stdout.resume();
      const verify=async()=>{
        try{
          const next=router(await run('status','--json'),ids);
          const state=await run('serve','status','--json');
          if(this.child!==child)return;
          const records=[state,...Object.values(state?.Foreground||{})];
          const key=next.dns+':8443';
          this.enabled=records.some(r=>r?.Web?.[key]?.Handlers?.['/']?.Proxy?.replace(/\/$/,'')==='http://127.0.0.1:'+port)
            &&!records.some(r=>r?.AllowFunnel?.[key]);
          this.route=next;
          this.note=this.enabled?'':'Waiting for private HTTPS.';
        }catch{this.enabled=false;this.note='Tailscale is unavailable.'}
      };
      await new Promise(resolve=>setTimeout(resolve,850));
      if(this.child===child){await verify();if(this.child===child){this.timer=setInterval(verify,30000);this.timer.unref()}}
    }catch{this.note='Connect Tailscale on the host Mac to use private HTTPS.'}
    finally{this.starting=false}
  }
}
