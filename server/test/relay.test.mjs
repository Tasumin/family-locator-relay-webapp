import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import WebSocket from 'ws';
function waitForRelay(proc){
 return new Promise((resolve,reject)=>{
  let output='';
  const cleanup=()=>{clearTimeout(timer);proc.stdout.off('data',onData);proc.off('exit',onExit)};
  const onData=chunk=>{output+=chunk.toString();if(output.includes('Relay listening')){cleanup();resolve()}};
  const onExit=()=>{cleanup();reject(Error('relay exited before listening'))};
  const timer=setTimeout(()=>{cleanup();reject(Error('startup timeout'))},5000);
  proc.stdout.on('data',onData);proc.once('exit',onExit);
 });
}
test('relay auth, isolation and round trip',async()=>{
 const port=19092,token='a'.repeat(64),hook='b'.repeat(48),base='http://127.0.0.1:'+port,invite='fljoin_'+'d'.repeat(24);
 const proc=spawn(process.execPath,['dist/index.js'],{env:{...process.env,PORT:String(port),RELAY_PHONE_RATE_LIMIT:'1200',RELAY_REQUIRE_PHONE_ENCRYPTION:'0',INSTALLATIONS:JSON.stringify({one:token,two:'c'.repeat(64)}),WEBHOOK_ROUTES:JSON.stringify({[hook]:'one',[invite]:'one'})}});
 let ws;
 try{
 await waitForRelay(proc);
 assert.equal((await fetch(base+'/one/api/webhook/'+hook)).status,503);
 assert.equal((await fetch(base+'/api/webhook/'+hook,{method:'POST'})).status,503);
 const bad=new WebSocket(base.replace('http','ws')+'/v1/connect/one',{headers:{Authorization:'Bearer wrong'}});
 const [err]=await once(bad,'error');assert.match(err.message,/401/);
 ws=new WebSocket(base.replace('http','ws')+'/v1/connect/one',{headers:{Authorization:'Bearer '+token}});
 await once(ws,'open');
 ws.on('message',buf=>{const msg=JSON.parse(buf);if(msg.hook===invite){assert.equal(msg.user_agent,'pilot-phone');ws.send(JSON.stringify({id:msg.id,status:200,body:Buffer.from('<html>Join</html>').toString('base64'),content_type:'text/html; charset=utf-8'}));return;}ws.send(JSON.stringify({id:msg.id,status:200,body:msg.body,content_type:'application/json'}))});
 const response=await fetch(base+'/one/api/webhook/'+hook,{method:'POST',body:'{"test":true}'});
 assert.equal(response.status,200);
 const page=await fetch(base+'/api/webhook/'+invite,{headers:{'User-Agent':'pilot-phone'}});
 assert.equal(page.status,200);assert.match(page.headers.get('content-type'),/text\/html/);assert.match(page.headers.get('content-security-policy'),/sandbox allow-scripts/);assert.doesNotMatch(page.headers.get('content-security-policy'),/allow-same-origin/);assert.equal(await page.text(),'<html>Join</html>');
 assert.equal((await fetch(base+'/api/webhook/'+invite,{method:'POST'})).status,405);
 const native=await fetch(base+'/api/webhook/'+hook,{method:'POST',body:'{"native":true}'});
 assert.equal(native.status,200);assert.deepEqual(await native.json(),{native:true});
 assert.equal((await fetch(base+'/api/webhook/'+'z'.repeat(48))).status,404);
 assert.equal((await fetch(base+'/api/webhooks/square')).status,404);assert.deepEqual(await response.json(),{test:true});
 assert.equal((await fetch(base+'/two/api/webhook/'+hook)).status,404);
 assert.equal((await (await fetch(base+'/health')).json()).connected,1);
 assert.equal((await fetch(base+'/relay/admin')).status,200);
 assert.equal((await (await fetch(base+'/relay/admin/api/status')).json()).installations.length,2);
 const prefixed=await fetch(base+'/relay/one/api/webhook/'+hook,{method:'POST',body:'{"test":true}'});assert.equal(prefixed.status,200);
 const logs=await (await fetch(base+'/relay/admin/api/logs')).json();
 assert.ok(logs.events.some(e=>e.event==='webhook'&&e.status===200&&e.payload==='other JSON'));
 assert.ok(logs.events.some(e=>e.status===503&&e.detail==='Tunnel offline'));
 assert.ok(logs.events.some(e=>e.event==='authentication_rejected'));
 assert.ok(!JSON.stringify(logs).includes(hook));assert.ok(!JSON.stringify(logs).includes(token));
 const report=await fetch(base+'/api/webhook/'+hook,{method:'POST',headers:{'User-Agent':'OwnTracks Android'},body:JSON.stringify({_type:'encrypted',data:'test'})});
 assert.equal(report.status,200);
 // A reconnect burst must exceed the previous 120/minute limit without throttling.
 for(let i=0;i<150;i++){
  const queued=await fetch(base+'/api/webhook/'+hook,{method:'POST',body:JSON.stringify({_type:'encrypted',data:'queued-'+i})});
  assert.equal(queued.status,200);assert.deepEqual(await queued.json(),{_type:'encrypted',data:'queued-'+i});
 }
 const phones=await (await fetch(base+'/relay/admin/api/phones')).json();
 assert.equal(phones.phones.length,1);assert.equal(phones.phones[0].platform,'Android');assert.equal(phones.phones[0].status,'recent');assert.ok(phones.phones[0].last_delivery);assert.ok(!JSON.stringify(phones).includes(hook));
 const hooks=await (await fetch(base+'/relay/admin/api/webhooks')).json();
 assert.equal(hooks.webhooks.length,2);assert.ok(hooks.webhooks.every(h=>h.hook.length===12));
 const status=await (await fetch(base+'/relay/admin/api/status')).json();assert.ok(status.totals.received>=9);assert.ok(status.totals.delivered>=4);
 const ws2=new WebSocket(base.replace('http','ws')+'/relay/v1/connect/two',{headers:{Authorization:'Bearer '+'c'.repeat(64)}});await once(ws2,'open');ws2.terminate();
 }finally{ws?.terminate();proc.kill();await once(proc,'exit')}
});

test('phone rate limit is configurable, independent per webhook, and does not raise the invitation limit',async()=>{
 const port=19147,token='a'.repeat(64),first='b'.repeat(48),second='c'.repeat(48),invite='fljoin_'+'d'.repeat(24),base='http://127.0.0.1:'+port;
 const proc=spawn(process.execPath,['dist/index.js'],{env:{...process.env,PORT:String(port),RELAY_PHONE_RATE_LIMIT:'3',RELAY_REQUIRE_PHONE_ENCRYPTION:'0',INSTALLATIONS:JSON.stringify({one:token}),WEBHOOK_ROUTES:JSON.stringify({[first]:'one',[second]:'one',[invite]:'one'})}});
 let ws;
 try{
  await waitForRelay(proc);
  ws=new WebSocket(base.replace('http','ws')+'/v1/connect/one',{headers:{Authorization:'Bearer '+token}});
  await once(ws,'open');
  ws.on('message',buf=>{const msg=JSON.parse(buf);ws.send(JSON.stringify({id:msg.id,status:200,body:Buffer.from('[]').toString('base64'),content_type:'application/json'}))});
  const post=hook=>fetch(base+'/api/webhook/'+hook,{method:'POST',body:'{"_type":"encrypted","data":"test"}'});
  for(let i=0;i<3;i++){const res=await post(first);assert.equal(res.status,200);await res.text()}
  const limited=await post(first);assert.equal(limited.status,429);assert.ok(Number(limited.headers.get('retry-after'))>=1&&Number(limited.headers.get('retry-after'))<=60);await limited.text();
  const independent=await post(second);assert.equal(independent.status,200);await independent.text();
  for(let i=0;i<120;i++){const res=await fetch(base+'/api/webhook/'+invite);assert.equal(res.status,200);await res.text()}
  const invitationLimited=await fetch(base+'/api/webhook/'+invite);assert.equal(invitationLimited.status,429);await invitationLimited.text();
 }finally{ws?.terminate();proc.kill();await once(proc,'exit')}
});


test('opt-in relay ingress encryption rejects plaintext and mixed batches, preserves invitation and legacy non-phone routes',async()=>{
 const port=19148,token='a'.repeat(64),hook='b'.repeat(48),invite='fljoin_'+'d'.repeat(24),legacy='legacy_webhook_123456',base='http://127.0.0.1:'+port;
 const proc=spawn(process.execPath,['dist/index.js'],{env:{...process.env,PORT:String(port),RELAY_REQUIRE_PHONE_ENCRYPTION:'1',RELAY_PHONE_RATE_LIMIT:'1200',INSTALLATIONS:JSON.stringify({one:token}),WEBHOOK_ROUTES:JSON.stringify({[hook]:'one',[invite]:'one',[legacy]:'one'})}});
 let ws,forwarded=0;
 try{
  await waitForRelay(proc);
  ws=new WebSocket(base.replace('http','ws')+'/v1/connect/one',{headers:{Authorization:'Bearer '+token}});
  await once(ws,'open');
  ws.on('message',buf=>{forwarded++;const msg=JSON.parse(buf);ws.send(JSON.stringify({id:msg.id,status:200,body:msg.body,content_type:'application/json'}))});
  const post=(path,body)=>fetch(base+path,{method:'POST',body:typeof body==='string'?body:JSON.stringify(body)});
  const path='/api/webhook/'+hook,encrypted={_type:'encrypted',data:'ciphertext'};
  for(const value of [{_type:'location',lat:10},[encrypted,{_type:'location'}],[],{_type:'encrypted',data:''},{_type:'encrypted',data:1},'not json']){
   const res=await post(path,value);assert.equal(res.status,400);assert.match((await res.json()).error,/Encrypted phone report required/);
  }
  assert.equal((await post('/relay/one/api/webhook/'+hook,{_type:'location'})).status,400);
  assert.equal(forwarded,0);
  for(const value of [encrypted,[encrypted,encrypted]]){
   const res=await post(path,value);assert.equal(res.status,200);assert.deepEqual(await res.json(),value);
  }
  assert.equal((await fetch(base+'/api/webhook/'+invite)).status,200);
  assert.equal((await post('/api/webhook/'+legacy,{test:true})).status,200);
  assert.equal(forwarded,4);
 }finally{ws?.terminate();proc.kill();await once(proc,'exit')}
});
