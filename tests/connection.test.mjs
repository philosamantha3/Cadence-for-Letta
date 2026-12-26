import {strict as assert} from 'node:assert';
import test from 'node:test';
import {accountProblem,checkConnection,discovery} from '../app/connection.mjs';
import {MissingLogin} from '../app/agents.mjs';

function demo({agents=200,computers=200,empty=false}={}){
  const calls=[];
  const read=async(name,status,value)=>{
    calls.push(name);
    if(status!==200)throw Object.assign(Error('private provider detail'),{status});
    return value;
  };
  return {calls,index:()=>read('agents',agents,empty?[]:[{name:'Test'}]),
    devices:()=>read('computers',computers,[{online:true,name:'Mac'}]),
    sdk:{async close(){calls.push('close')}}};
}
test('Computer permissions do not hide the agent list',async()=>{
  const result=await discovery(demo({computers:403}));
  assert.equal(result.list[0].name,'Test');
  assert.deepEqual(result.devices,[]);
  assert.match(result.deviceError,/computers \(403\)/);
  assert.doesNotMatch(result.deviceError,/private provider/);
});
test('Missing login, expired login and project denial are distinct and sanitized',async()=>{
  assert.equal(accountProblem(new MissingLogin('Connect locally'),'agents').code,'missing');
  await assert.rejects(discovery(demo({agents:401})),/agents \(401\)/);
  await assert.rejects(discovery(demo({agents:403})),/agents \(403\)/);
  for(const status of [401,403,429,500,undefined]){
    assert.doesNotMatch(accountProblem({status,message:'private provider detail'},'agents').message,/private provider/);
  }
});
test('Only a successful two-step lookup can replace the active connection',async()=>{
  const success=demo();
  const result=await checkConnection('example','standard',()=>success);
  assert.equal(result.candidate,success);
  assert.deepEqual(success.calls,['agents','computers']);
  for(const [options,code] of [[{agents:401},'rejected'],[{agents:403},'agentsDenied'],[{empty:true},'empty'],
      [{computers:403},'computersDenied'],[{agents:429},'busy'],[{computers:503},'network']]){
    const candidate=demo(options);
    assert.deepEqual(await checkConnection('example','standard',()=>candidate),{code});
    assert.equal(candidate.calls.at(-1),'close');
  }
});
test('Invalid input is rejected before any network access',async()=>{
  for(const value of [undefined,null,[],'','key with spaces','multi\nline','k'.repeat(4097)]){
    assert.deepEqual(await checkConnection(value,'standard',()=>assert.fail('Unexpected call')),{code:'invalid'});
  }
});
