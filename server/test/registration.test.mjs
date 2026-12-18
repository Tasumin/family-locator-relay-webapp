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
  await Promise.race([new Promise(resolve=>{let output='';proc.stdout.on('data',chunk=>{output+=chunk.toString();if(output.includes('Relay listening'))resolve()})}),new Promise((_,reject)=>setTimeout(()=>reject(Error('startup timeout')),5000))]);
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


test('household owner can replace pairing without deleting account',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'fl-reset-')),state=join(dir,'state.json'),base='http://127.0.0.1:19094';
 const proc=spawn(process.execPath,['dist/index.js'],{env:{...process.env,PORT:'19094',HOST:'127.0.0.1',INSTALLATIONS:'{}',WEBHOOK_ROUTES:'{}',RELAY_STATE_FILE:state}});
 let ws,replacement;
 try{
  await Promise.race([new Promise(resolve=>{let output='';proc.stdout.on('data',chunk=>{output+=chunk.toString();if(output.includes('Relay listening'))resolve()})}),new Promise((_,reject)=>setTimeout(()=>reject(Error('startup timeout')),5000))]);
  const post=(path,data,headers={})=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(data)});
  const input={name:'Reset household',email:'reset@example.com',password:'a long reset password',uid:'5'.repeat(32),secret:'6'.repeat(64)};
  const register=await post('/relay/v1/households',input);assert.equal(register.status,201);
  const original=await register.json(),other=await post('/relay/v1/households',{...input,email:'other@example.com',uid:'7'.repeat(32),secret:'8'.repeat(64)});assert.equal(other.status,201);const otherInstallation=(await other.json()).installation_id;
  const headers={Origin:'https://trailvyu.com','X-FL-Action':'1'};
  const login=await post('/relay/account/api/login',{email:input.email,password:input.password},headers);
  assert.equal(login.status,200);const household=await login.json();headers.Cookie=login.headers.get('set-cookie').split(';')[0];
  const reset=(data,custom=headers)=>post('/relay/account/api/reset-pairing',data,custom);
  assert.equal((await reset({confirm:true,password:input.password},{Origin:'https://trailvyu.com','X-FL-Action':'1'})).status,401);
  assert.equal((await reset({confirm:true,password:input.password},{...headers,Origin:'https://evil.example'})).status,403);
  assert.equal((await reset({confirm:false,password:input.password})).status,400);
  assert.equal((await reset({confirm:true,password:'wrong long password'})).status,403);
  ws=new WebSocket(base.replace('http','ws')+'/relay/v1/connect/'+original.installation_id,{headers:{Authorization:'Bearer '+original.tunnel_token}});
  await once(ws,'open');const hook='a'.repeat(48);const synced=once(ws,'message');ws.send(JSON.stringify({type:'sync_hooks',hooks:[hook]}));assert.equal(JSON.parse((await synced)[0]).ok,true);
  const closed=once(ws,'close');
  const result=await reset({confirm:true,password:input.password});assert.equal(result.status,201);const code=await result.json();
  assert.equal(code.id,household.id);assert.equal(code.installation,null);assert.match(code.pairing_code,/^[a-f0-9]{24}$/);assert.equal(code.expires_in,600);
  await closed;
  const persisted=JSON.parse(readFileSync(state,'utf8'));
  assert.equal(persisted.households[household.id].email,input.email);assert.equal(persisted.households[household.id].installation,null);
  assert.ok(!persisted.tokens[original.installation_id]);assert.ok(persisted.tokens[otherInstallation]);
  assert.ok(!persisted.identities[input.uid]);assert.ok(!persisted.routes[hook]);assert.ok(!JSON.stringify(persisted).includes(code.pairing_code));
  assert.equal((await post('/relay/v1/pair',{uid:input.uid,secret:input.secret,code:''})).status,400);
  const rejected=new WebSocket(base.replace('http','ws')+'/relay/v1/connect/'+original.installation_id,{headers:{Authorization:'Bearer '+original.tunnel_token}});
  assert.match((await once(rejected,'error'))[0].message,/401/);
  const refreshed=await post('/relay/account/api/pair',{},headers);assert.equal(refreshed.status,201);const fresh=await refreshed.json();
  const identity={uid:'9'.repeat(32),secret:'0'.repeat(64)};
  assert.equal((await post('/relay/v1/pair',{...identity,code:code.pairing_code})).status,400);
  const paired=await post('/relay/v1/pair',{...identity,code:fresh.pairing_code});assert.equal(paired.status,201);const credentials=await paired.json();
  assert.notEqual(credentials.installation_id,original.installation_id);
  assert.equal((await post('/relay/v1/pair',{uid:'a'.repeat(32),secret:'b'.repeat(64),code:fresh.pairing_code})).status,400);
  replacement=new WebSocket(base.replace('http','ws')+'/relay/v1/connect/'+credentials.installation_id,{headers:{Authorization:'Bearer '+credentials.tunnel_token}});
  await once(replacement,'open');
  const ack=once(replacement,'message');replacement.send(JSON.stringify({type:'sync_hooks',hooks:[hook]}));assert.equal(JSON.parse((await ack)[0]).ok,true);
  const me=await (await fetch(base+'/relay/account/api/me',{headers:{Cookie:headers.Cookie}})).json();assert.equal(me.id,household.id);assert.equal(me.installation,credentials.installation_id);assert.equal(me.connected,true);
 }finally{ws?.terminate();replacement?.terminate();proc.kill();await once(proc,'exit');rmSync(dir,{recursive:true,force:true})}
});
