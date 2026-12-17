import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('direct HA registration is retry safe and does not duplicate accounts',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'fl-register-')),state=join(dir,'state.json'),base='http://127.0.0.1:19093';
 const proc=spawn(process.execPath,['dist/index.js'],{env:{...process.env,PORT:'19093',HOST:'127.0.0.1',INSTALLATIONS:'{}',WEBHOOK_ROUTES:'{}',RELAY_STATE_FILE:state}});
 try{
  await Promise.race([once(proc.stdout,'data'),new Promise((_,reject)=>setTimeout(()=>reject(Error('startup timeout')),5000))]);
  const invite=await fetch(base+'/relay/admin/api/account-invites',{method:'POST',headers:{Origin:'https://trailvyu.com','X-Relay-Admin':'create-account-invite'}});
  assert.equal(invite.status,201);
  const input={name:'Test household',email:'test@example.com',password:'a long test password',invite:(await invite.json()).invite_code,uid:'1'.repeat(32),secret:'2'.repeat(64)};
  const create=x=>fetch(base+'/relay/v1/households',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(x)});
  const first=await create(input);assert.equal(first.status,201);const result=await first.json();
  const retry=await create(input);assert.equal(retry.status,200);assert.deepEqual(await retry.json(),result);
  assert.equal((await create({...input,secret:'3'.repeat(64)})).status,409);
  assert.equal((await create({...input,uid:'4'.repeat(32)})).status,400);
  const stored=readFileSync(state,'utf8'),data=JSON.parse(stored);
  assert.equal(Object.keys(data.households).length,1);assert.equal(Object.keys(data.tokens).length,1);
  assert.ok(!stored.includes(input.password));assert.ok(!stored.includes(input.secret));assert.ok(!stored.includes(input.invite));
 }finally{proc.kill();await once(proc,'exit');rmSync(dir,{recursive:true,force:true})}
});
