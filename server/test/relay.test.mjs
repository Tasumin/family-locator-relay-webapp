import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import WebSocket from 'ws';
test('relay auth, isolation and round trip',async()=>{
 const port=19092,token='a'.repeat(64),hook='b'.repeat(48),base='http://127.0.0.1:'+port,invite='fljoin_'+'d'.repeat(24);
 const proc=spawn(process.execPath,['dist/index.js'],{env:{...process.env,PORT:String(port),INSTALLATIONS:JSON.stringify({one:token,two:'c'.repeat(64)}),WEBHOOK_ROUTES:JSON.stringify({[hook]:'one',[invite]:'one'})}});
 let ws;
 try{
 await Promise.race([once(proc.stdout,'data'),new Promise((_,reject)=>setTimeout(()=>reject(Error('startup timeout')),5000))]);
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
 const ws2=new WebSocket(base.replace('http','ws')+'/relay/v1/connect/two',{headers:{Authorization:'Bearer '+'c'.repeat(64)}});await once(ws2,'open');ws2.terminate();
 }finally{ws?.terminate();proc.kill();await once(proc,'exit')}
});
