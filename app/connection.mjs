import {Agents,MissingLogin,PublicError,publicError} from './agents.mjs';

// Report only short, known diagnostics. Never forward a provider response,
// request, key, account identifier or stack trace to the window.
export function accountProblem(error,resource){
  if(error instanceof MissingLogin)return {code:'missing',message:error.message};
  const status=Number(error?.status??error?.statusCode);
  if(status===401)return {code:'rejected',message:'Letta rejected the sign-in for '+resource+' (401). Connect with a Personal key for this project.'};
  if(status===403)return {code:resource==='agents'?'agentsDenied':'computersDenied',
    message:'Letta denied access to '+resource+' (403). Check your project and use a Personal key with '+resource+' access.'};
  if(status===429)return {code:'busy',message:publicError({status:429})};
  return {code:'network',message:'Could not load Letta '+resource+'. Check the internet connection and retry.'};
}

export async function discovery(client){
  const [a,c]=await Promise.allSettled([client.index(),client.devices()]);
  if(a.status==='rejected')throw new PublicError(accountProblem(a.reason,'agents').message);
  if(c.status==='rejected'){
    return {list:a.value,devices:[],deviceError:accountProblem(c.reason,'computers').message};
  }
  return {list:a.value,devices:c.value};
}

// Only the Mac parent process can submit a key, over its private stdin pipe.
// Never replace an active connection until BOTH read-only checks succeed.
export async function checkConnection(key,permissionMode,makeClient=token=>new Agents(()=>token,permissionMode)){
  if(typeof key!=='string'||!/^[!-~]{1,4096}$/.test(key))return {code:'invalid'};
  const candidate=makeClient(key);
  const check=async()=>{
    let resource='agents';
    try{
      const list=await candidate.index();
      if(!list.length)return {code:'empty'};
      resource='computers';
      await candidate.devices();
      return {code:'ok',candidate};
    }catch(error){return {code:accountProblem(error,resource).code}}
  };
  let timer;
  const timeout=new Promise(resolve=>{timer=setTimeout(()=>resolve({code:'network'}),25000)});
  const result=await Promise.race([check(),timeout]);
  clearTimeout(timer);
  if(!result.candidate)candidate.sdk?.close().catch(()=>{});
  return result;
}
