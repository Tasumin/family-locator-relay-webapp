import {test} from 'node:test';
import {request} from 'node:http';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import WebSocket from 'ws';

// Use node:http for virtual-host tests: fetch may normalize Host to the loopback URL.
function virtualFetch(url,{method='GET',headers={},body}={}){
 return new Promise((resolve,reject)=>{
  const req=request(url,{method,headers},res=>{
   const chunks=[];res.on('data',chunk=>chunks.push(chunk));res.on('error',reject);
   res.on('end',()=>{const payload=Buffer.concat(chunks).toString('utf8');resolve({
    status:res.statusCode,headers:{get:name=>{const value=res.headers[name.toLowerCase()];return Array.isArray(value)?value[0]:value}},
    text:async()=>payload,json:async()=>JSON.parse(payload)
   })});
  });
  req.on('error',reject);req.setTimeout(5000,()=>req.destroy(Error('Virtual host request timeout')));req.end(body);
 });
}

test('direct HA registration is retry safe and does not duplicate accounts',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'fl-register-')),state=join(dir,'state.json'),base='http://127.0.0.1:19093';
 const proc=spawn(process.execPath,['dist/index.js'],{env:{...process.env,PORT:'19093',HOST:'127.0.0.1',INSTALLATIONS:'{}',WEBHOOK_ROUTES:'{}',RELAY_STATE_FILE:state}});
 try{
  await Promise.race([once(proc.stdout,'data'),new Promise((_,reject)=>setTimeout(()=>reject(Error('startup timeout')),5000))]);
  const input={name:'Test household',email:'test@example.com',password:'a long test password',uid:'1'.repeat(32),secret:'2'.repeat(64)};
  const create=x=>fetch(base+'/relay/v1/households',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(x)});
  const first=await create(input);assert.equal(first.status,201);const result=await first.json();
  const retry=await create(input);assert.equal(retry.status,200);assert.deepEqual(await retry.json(),result);
  assert.equal((await create({...input,secret:'3'.repeat(64)})).status,409);
  assert.equal((await create({...input,uid:'4'.repeat(32)})).status,409);
  const stored=readFileSync(state,'utf8'),data=JSON.parse(stored);
  assert.equal(Object.keys(data.households).length,1);assert.equal(Object.keys(data.tokens).length,1);
  const h=Object.values(data.households)[0];
  const list=await (await fetch(base+'/relay/admin/api/households')).json();
  assert.equal(list.households[0].status,'offline');assert.ok(!JSON.stringify(list).includes(h.password));
  const ws=new WebSocket(base.replace('http','ws')+'/relay/v1/connect/'+result.installation_id,{headers:{Authorization:'Bearer '+result.tunnel_token}});
  await once(ws,'open');
  assert.equal((await fetch(base+'/relay/account/api/locations',{headers:{'X-FL-Action':'1'}})).status,401);
  const login=await fetch(base+'/relay/account/api/login',{method:'POST',headers:{Origin:'https://trailvyu.com','X-FL-Action':'1','Content-Type':'application/json'},body:JSON.stringify({email:input.email,password:input.password})});
  assert.equal(login.status,200);
  const cookie=login.headers.get('set-cookie').split(';')[0];
  ws.on('message',buf=>{const msg=JSON.parse(buf);if(msg.type==='web_snapshot')ws.send(JSON.stringify({id:msg.id,status:200,content_type:'application/json',body:Buffer.from(JSON.stringify({enabled:true,members:[{id:'a',name:'Test',lat:10,lon:20,secret:'hidden'}]})).toString('base64')}))});
  const view=await fetch(base+'/relay/account/api/locations',{headers:{Cookie:cookie,'X-FL-Action':'1'}});
  assert.equal(view.status,200);const snapshot=await view.json();assert.equal(snapshot.members[0].lat,10);assert.ok(!JSON.stringify(snapshot).includes('hidden'));
  assert.equal((await fetch(base+'/relay/account/api/card',{headers:{'X-FL-Action':'1'}})).status,401);
  assert.equal((await fetch(base+'/relay/account/api/track?member=a&start=0',{headers:{Cookie:cookie}})).status,403);
  let cardPayload={enabled:true,history:false,private_mode:false,members:[{id:'a',name:'Test',lat:10,lon:20,since:1700000000,quiet:'no_signal',checked:1700000001,speed_kmh:65,secret:'hidden',home_zone:'secret-zone'},{id:'b',since:-1,quiet:'unsupported'}]};
  ws.on('message',buf=>{const msg=JSON.parse(buf);if(msg.type==='web_card')ws.send(JSON.stringify({id:msg.id,status:200,content_type:'application/json',body:Buffer.from(JSON.stringify(cardPayload)).toString('base64')}));if(msg.type==='web_track')ws.send(JSON.stringify({id:msg.id,status:403,content_type:'application/json',body:Buffer.from(JSON.stringify({error:'History disabled'})).toString('base64')}))});
  const cardResponse=await fetch(base+'/relay/account/api/card',{headers:{Cookie:cookie,'X-FL-Action':'1'}});
  assert.equal(cardResponse.status,200);const card=await cardResponse.json();assert.equal(card.history,false);assert.ok(!JSON.stringify(card).includes('hidden'));
  assert.equal(card.private_mode,false);assert.equal(card.members[0].since,1700000000);assert.equal(card.members[0].quiet,'no_signal');assert.equal(card.members[0].speed_kmh,65);assert.equal(card.members[0].checked,1700000001);assert.equal(card.members[1].since,null);assert.equal(card.members[1].quiet,null);
  assert.ok(!JSON.stringify(card).includes('secret-zone'));
  delete cardPayload.private_mode;delete cardPayload.members[0].quiet;delete cardPayload.members[0].since;
  const legacy=await (await fetch(base+'/relay/account/api/card',{headers:{Cookie:cookie,'X-FL-Action':'1'}})).json();
  assert.equal(legacy.private_mode,true);assert.equal(legacy.members[0].since,null);assert.equal(legacy.members[0].quiet,null);
  assert.equal((await fetch(base+'/relay/account/api/track?member=a&start=0',{headers:{Cookie:cookie,'X-FL-Action':'1'}})).status,403);
  const clanHeaders={Host:'clanradar.net',Origin:'https://clanradar.net','X-FL-Action':'1','Content-Type':'application/json'};
  const clanLogin=await virtualFetch(base+'/account/api/login',{method:'POST',headers:clanHeaders,body:JSON.stringify({email:input.email,password:input.password})});
  assert.equal(clanLogin.status,200);assert.match(clanLogin.headers.get('set-cookie'),/Path=\/account;/);
  const clanCookie=clanLogin.headers.get('set-cookie').split(';')[0];
  const clanMe=await virtualFetch(base+'/account/api/me',{headers:{Host:'clanradar.net',Cookie:clanCookie}});assert.equal(clanMe.status,200);
  const clanPage=await (await virtualFetch(base+'/account',{headers:{Host:'clanradar.net'}})).text();assert.ok(clanPage.includes('/account/assets/'));assert.ok(!clanPage.includes('/relay/account'));
  const cross=await virtualFetch(base+'/account/api/logout',{method:'POST',headers:{...clanHeaders,Origin:'https://trailvyu.com',Cookie:clanCookie},body:'{}'});assert.equal(cross.status,403);
  const clanLogout=await virtualFetch(base+'/account/api/logout',{method:'POST',headers:{...clanHeaders,Cookie:clanCookie},body:'{}'});assert.equal(clanLogout.status,200);assert.match(clanLogout.headers.get('set-cookie'),/Path=\/account;/);
  const close=once(ws,'close');
  try{
   const del=force=>fetch(base+'/relay/admin/api/households/'+h.id,{method:'DELETE',headers:{Origin:'https://trailvyu.com','X-Relay-Admin':'delete-household','Content-Type':'application/json'},body:JSON.stringify({confirm:h.id,force})});
   assert.equal((await del(false)).status,409);
   assert.equal((await del(true)).status,200);
   await close;
   const after=JSON.parse(readFileSync(state,'utf8'));
   assert.equal(Object.keys(after.households).length,0);assert.equal(Object.keys(after.tokens).length,0);assert.equal(Object.keys(after.identities).length,0);
  }finally{ws.terminate()}
  assert.ok(!stored.includes(input.password));assert.ok(!stored.includes(input.secret));
 }finally{proc.kill();await once(proc,'exit');rmSync(dir,{recursive:true,force:true})}
});
