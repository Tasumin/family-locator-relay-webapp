import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import pg from 'pg';
const url=process.env.TEST_DATABASE_URL;
test('Timescale pilot: account isolation, invitations, consent, device auth, deduplication and late arrival',{skip:!url,timeout:60000},async()=>{
 const base='http://localhost:18100',code=randomBytes(32).toString('hex'),env={...process.env,DATABASE_URL:url,PILOT_SIGNUP_CODE:code,PUBLIC_URL:base+'/standalone/',PORT:'18100'};
 const child=spawn(process.execPath,['server.mjs'],{env,stdio:'inherit'});
 const db=new pg.Pool({connectionString:url});const suffix=randomBytes(8).toString('hex');
 const users=[];
 try{
   let ready=false;for(let i=0;i<100;i++){try{if((await fetch(base+'/health')).ok){ready=true;break}}catch{}await new Promise(r=>setTimeout(r,100))}assert.ok(ready,'service starts with migrated Timescale database');
   async function call(path,body,cookie){const r=await fetch(base+'/standalone/api/'+path,{method:body===undefined?'GET':'POST',headers:{Origin:base,'X-CR-Action':'1','Content-Type':'application/json',Cookie:cookie||''},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,data:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]}}
   async function register(n){let r=await call('register',{email:n+suffix+'@example.invalid',name:n,password:'a long test password',code,consent:true});assert.equal(r.status,201);const u=await call('me',undefined,r.cookie);assert.equal(u.status,200);users.push(u.data.id);return r.cookie}
   const a=await register('A'),b=await register('B'),c=await register('C');
   const home=await call('households',{name:'Synthetic home'},a);assert.equal(home.status,201);const circle=home.data.id;
   const invite=await call('invite',{circle},a);assert.equal(invite.status,201);assert.equal((await call('join',{code:invite.data.code},b)).status,200);assert.equal((await call('join',{code:invite.data.code},c)).status,404);
   const device=await call('devices',{name:'Synthetic phone'},b);assert.equal(device.status,201);const d=device.data;
   async function update(p,secret=d.password){return fetch(d.url,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Basic '+Buffer.from(d.username+':'+secret).toString('base64')},body:JSON.stringify(p)})}
   const tst=Math.floor(Date.now()/1000)-50,p={_type:'location',lat:39,lon:-79,tst,vel:40,batt:60};
   assert.equal((await update(p,'0'.repeat(64))).status,401);
   assert.equal((await update(p)).status,200);assert.equal((await update(p)).status,200);
   assert.equal((await update({...p,tst:tst-10,lat:38})).status,200);
   assert.equal(Number((await db.query('SELECT count(*) AS n FROM location_raw WHERE device_id=$1',[d.id])).rows[0].n),2);
   assert.equal((await call('locations?circle='+circle,undefined,a)).data.locations.length,0);
   assert.equal((await call('sharing',{circle,enabled:true},b)).status,200);
   assert.equal((await call('locations?circle='+circle,undefined,a)).data.locations[0].lat,39);
   assert.equal((await call('locations?circle='+circle,undefined,c)).data.locations.length,0);
   assert.equal((await call('sharing',{circle,enabled:false},b)).status,200);
   assert.equal((await call('locations?circle='+circle,undefined,a)).data.locations.length,0);
   assert.equal((await call('revoke',{device:d.id},a)).status,404);
   assert.equal((await call('revoke',{device:d.id},b)).status,200);assert.equal((await update({...p,tst:tst+1})).status,401);
 }finally{child.kill('SIGTERM');await db.end()}
});
