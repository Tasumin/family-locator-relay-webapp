import http from 'node:http';
import pg from 'pg';
import {readFile} from 'node:fs/promises';
import {ApiError,basic,checkPassword,digest,email,eq,name,password,passwordHash,point,token,uuid} from './core.mjs';
const base=new URL(process.env.PUBLIC_URL||'http://localhost:18100/standalone/');
if(!base.pathname.endsWith('/')||base.search||base.hash||base.username||base.password||!(base.protocol==='https:'||base.protocol==='http:'&&['localhost','127.0.0.1'].includes(base.hostname)))throw Error('PUBLIC_URL must be an HTTPS URL ending in / (localhost HTTP allowed)');
if(!process.env.DATABASE_URL||!process.env.PILOT_SIGNUP_CODE||process.env.PILOT_SIGNUP_CODE.length<24)throw Error('DATABASE_URL and PILOT_SIGNUP_CODE (24+ characters) required');
const pool=new pg.Pool({connectionString:process.env.DATABASE_URL,max:10,statement_timeout:10000});
pool.on('error',()=>console.error('Database connection error'));
const page=await readFile(new URL('./public/index.html',import.meta.url)), script=await readFile(new URL('./public/app.js',import.meta.url));
const style=await readFile(new URL('./public/style.css',import.meta.url));
const q=(sql,args=[])=>pool.query(sql,args);
async function tx(fn){const c=await pool.connect();try{await c.query('BEGIN');const v=await fn((s,a=[])=>c.query(s,a));await c.query('COMMIT');return v}catch(e){await c.query('ROLLBACK');throw e}finally{c.release()}}
const first=r=>r.rows[0];
const fail=(s,m)=>{throw new ApiError(s,m)};
function send(res,status,data){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(data))}
function staticFile(res,type,body){res.writeHead(200,{'Content-Type':type,'Cache-Control':'no-store'});res.end(body)}
async function json(req,max=8192){
 if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))fail(415,'JSON required');
 const chunks=[];let size=0;
 for await(const chunk of req){size+=chunk.length;if(size>max)fail(413,'Payload too large');chunks.push(chunk)}
 try{return JSON.parse(Buffer.concat(chunks).toString('utf8'))}catch{fail(400,'Invalid JSON')}
}
function object(x){if(!x||typeof x!=='object'||Array.isArray(x))fail(400,'Object required');return x}
function cookie(req){return (req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('cr_standalone='))?.slice(14)||''}
function setCookie(res,value,age){res.setHeader('Set-Cookie','cr_standalone='+value+'; Path='+base.pathname+'; HttpOnly; SameSite=Strict; Max-Age='+age+(base.protocol==='https:'?'; Secure':''))}
async function user(req){const t=cookie(req);if(!/^[0-9a-f]{64}$/.test(t))fail(401,'Sign in required');const row=first(await q('SELECT u.id,u.display_name,u.email FROM users u JOIN sessions s ON s.user_id=u.id WHERE s.digest=$1 AND s.expires_at>now()',[digest(t)]));if(!row)fail(401,'Sign in required');return row}
async function login(res,id,old){const t=token();await tx(async db=>{if(old)await db('DELETE FROM sessions WHERE digest=$1',[digest(old)]);await db("INSERT INTO sessions(digest,user_id,expires_at) VALUES($1,$2,now()+interval '12 hours')",[digest(t),id])});setCookie(res,t,43200)}
const limits=new Map();
function permit(k,max){const now=Date.now();let v=limits.get(k);if(!v||now-v.begin>=60000){if(limits.size>=20000&&!limits.has(k))fail(429,'Try again');v={begin:now,count:0};limits.set(k,v)}if(++v.count>max)fail(429,'Try again')}
const timer=setInterval(()=>{for(const [k,v] of limits)if(Date.now()-v.begin>=60000)limits.delete(k);q('DELETE FROM sessions WHERE expires_at<=now()').catch(()=>{});q('DELETE FROM invites WHERE expires_at<=now()').catch(()=>{})},60000);timer.unref();
async function ingest(req,res){
 const {id,secret}=basic(req.headers.authorization);
 permit('device:'+id,1200);
 // Verify before parsing a potentially large body.
 const auth=first(await q('SELECT id FROM devices WHERE id=$1 AND secret_digest=$2 AND enabled',[id,digest(secret)]));
 if(!auth)fail(401,'Invalid device credentials');
 const x=await json(req,65536), list=Array.isArray(x)?x:[x];if(list.length>100)fail(413,'Batch too large');
 const points=[];
 for(const p of list){
   if(p?._type==='location')points.push(point(p));
   else if(!['status','transition','waypoint','configuration'].includes(p?._type))fail(422,'Unsupported OwnTracks payload');
 }
 await tx(async db=>{
   // Serializes ingestion versus revocation on the same device.
   if(!(await db('SELECT id FROM devices WHERE id=$1 AND secret_digest=$2 AND enabled FOR UPDATE',[id,digest(secret)])).rowCount)fail(401,'Invalid device credentials');
   for(const p of points){
     const args=[id,p.time,p.lat,p.lon,p.speed,p.accuracy,p.altitude,p.battery,p.heading];
     const inserted=await db('INSERT INTO location_raw(device_id,observed_at,lat,lon,speed_kmh,accuracy_m,altitude_m,battery,heading) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING RETURNING device_id',args);
     if(inserted.rowCount)await db('INSERT INTO latest_locations(device_id,observed_at,lat,lon,speed_kmh,accuracy_m,altitude_m,battery) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(device_id) DO UPDATE SET observed_at=EXCLUDED.observed_at,lat=EXCLUDED.lat,lon=EXCLUDED.lon,speed_kmh=EXCLUDED.speed_kmh,accuracy_m=EXCLUDED.accuracy_m,altitude_m=EXCLUDED.altitude_m,battery=EXCLUDED.battery WHERE latest_locations.observed_at<EXCLUDED.observed_at',args.slice(0,8))
   }
 });
 send(res,200,[])
}
const server=http.createServer(async(req,res)=>{
 res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');
 res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
 try{
   const url=new URL(req.url,'http://localhost'), path=url.pathname, method=req.method;
   if(method==='GET'&&path===base.pathname)return staticFile(res,'text/html; charset=utf-8',page);
   if(method==='GET'&&path===base.pathname+'app.js')return staticFile(res,'text/javascript; charset=utf-8',script);
   if(method==='GET'&&path===base.pathname+'style.css')return staticFile(res,'text/css; charset=utf-8',style);
   if(method==='GET'&&path==='/health'){await q('SELECT 1');return send(res,200,{status:'ok'})}
   if(!path.startsWith(base.pathname+'api/'))fail(404,'Not found');
   const action=path.slice((base.pathname+'api/').length);
   if(action==='owntracks'&&method==='POST')return await ingest(req,res);
   if(method==='POST'&&(req.headers.origin!==base.origin||req.headers['x-cr-action']!=='1'))fail(403,'Invalid origin');
   if(method==='POST'&&['register','login'].includes(action)){
     permit('auth:'+action,15);const x=object(await json(req));const e=email(x.email),p=password(x.password);
     if(action==='register'){
       if(typeof x.code!=='string'||!eq(x.code,process.env.PILOT_SIGNUP_CODE)||x.consent!==true)fail(403,'Pilot code and hosted storage consent required');
       const hash=await passwordHash(p);const u=first(await q('INSERT INTO users(email,display_name,password_hash) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING id',[e,name(x.name),hash]));
       if(!u)fail(409,'Registration unavailable');
       await login(res,u.id,cookie(req));return send(res,201,{ok:true})
     }
     const u=first(await q('SELECT id,password_hash FROM users WHERE email=$1',[e]));
     if(!await checkPassword(p,u?.password_hash)||!u)fail(401,'Incorrect credentials');
     await login(res,u.id,cookie(req));return send(res,200,{ok:true})
   }
   const u=await user(req);permit('user:'+u.id,120);
   if(method==='GET'&&action==='me')return send(res,200,u);
   if(method==='POST'&&action==='logout'){await q('DELETE FROM sessions WHERE digest=$1',[digest(cookie(req))]);setCookie(res,'',0);return send(res,200,{ok:true})}
   if(method==='GET'&&action==='circles'){
     const rows=(await q('SELECT c.id,c.name,h.name AS household,m.sharing,h.owner_id=$1 AS owner FROM circle_members m JOIN circles c ON c.id=m.circle_id JOIN households h ON h.id=c.household_id WHERE m.user_id=$1 ORDER BY h.name,c.name',[u.id])).rows;
     return send(res,200,{circles:rows})
   }
   if(method==='POST'&&action==='households'){
     const x=object(await json(req));
     const c=await tx(async db=>{
       const h=first(await db('INSERT INTO households(name,owner_id) VALUES($1,$2) RETURNING id',[name(x.name),u.id]));
       const c=first(await db('INSERT INTO circles(household_id,name) VALUES($1,$2) RETURNING id',[h.id,'Family']));
       await db('INSERT INTO circle_members(circle_id,user_id) VALUES($1,$2)',[c.id,u.id]);return c
     });return send(res,201,c)
   }
   if(method==='POST'&&action==='invite'){
     const x=object(await json(req)),id=uuid(x.circle);
     const t=token();const row=first(await q("INSERT INTO invites(digest,circle_id,expires_at) SELECT $1,c.id,now()+interval '24 hours' FROM circles c JOIN households h ON h.id=c.household_id WHERE c.id=$2 AND h.owner_id=$3 RETURNING circle_id",[digest(t),id,u.id]));
     if(!row)fail(403,'Owner required');return send(res,201,{code:t,expires_in:86400})
   }
   if(method==='POST'&&action==='join'){
     const x=object(await json(req));if(typeof x.code!=='string'||! /^[a-f0-9]{64}$/.test(x.code))fail(400,'Invalid invite');
     await tx(async db=>{const r=first(await db('DELETE FROM invites WHERE digest=$1 AND expires_at>now() RETURNING circle_id',[digest(x.code)]));if(!r)fail(404,'Invite unavailable');await db('INSERT INTO circle_members(circle_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[r.circle_id,u.id])});
     return send(res,200,{ok:true})
   }
   if(method==='POST'&&action==='sharing'){
     const x=object(await json(req));if(typeof x.enabled!=='boolean')fail(400,'Sharing preference required');
     const r=await q('UPDATE circle_members SET sharing=$1 WHERE circle_id=$2 AND user_id=$3 RETURNING circle_id',[x.enabled,uuid(x.circle),u.id]);if(!r.rowCount)fail(404,'Circle not found');return send(res,200,{ok:true})
   }
   if(method==='POST'&&action==='leave'){
     const x=object(await json(req));
     const r=await q('DELETE FROM circle_members m USING circles c,households h WHERE m.circle_id=c.id AND c.household_id=h.id AND m.circle_id=$1 AND m.user_id=$2 AND h.owner_id<>$2 RETURNING m.circle_id',[uuid(x.circle),u.id]);
     if(!r.rowCount)fail(409,'Cannot leave an owned household');return send(res,200,{ok:true})
   }
   if(method==='GET'&&action==='locations'){
     const circle=uuid(url.searchParams.get('circle'));
     // Membership and sharing are enforced in the same query as the data read.
     const rows=(await q('SELECT m.user_id,u.display_name,d.id AS device_id,d.name AS device_name,l.observed_at,l.lat,l.lon,l.speed_kmh,l.battery FROM circle_members viewer JOIN circle_members m ON m.circle_id=viewer.circle_id AND (m.sharing OR m.user_id=viewer.user_id) JOIN users u ON u.id=m.user_id JOIN devices d ON d.user_id=m.user_id AND d.enabled LEFT JOIN latest_locations l ON l.device_id=d.id WHERE viewer.user_id=$1 AND viewer.circle_id=$2 ORDER BY u.display_name,d.name',[u.id,circle])).rows;
     return send(res,200,{locations:rows})
   }
   if(method==='GET'&&action==='devices')return send(res,200,{devices:(await q('SELECT id,name,enabled,created_at FROM devices WHERE user_id=$1 ORDER BY created_at',[u.id])).rows});
   if(method==='POST'&&action==='devices'){
     const x=object(await json(req));const t=token();
     const d=first(await q('INSERT INTO devices(user_id,name,secret_digest) VALUES($1,$2,$3) RETURNING id,name',[u.id,name(x.name),digest(t)]));
     return send(res,201,{...d,username:d.id,password:t,url:new URL('api/owntracks',base).href})
   }
   if(method==='POST'&&action==='revoke'){
     const x=object(await json(req));const r=await q('UPDATE devices SET enabled=false WHERE id=$1 AND user_id=$2 RETURNING id',[uuid(x.device),u.id]);if(!r.rowCount)fail(404,'Device not found');return send(res,200,{ok:true})
   }
   fail(404,'Not found')
 }catch(e){if(e instanceof ApiError){if(!res.headersSent)send(res,e.status,{error:e.message});else res.end()}else{console.error('Request failed',e.code||e.name);if(!res.headersSent)send(res,500,{error:'Request failed'});else res.end()}}
});
await q('SELECT version FROM standalone_migrations WHERE version=1').then(r=>{if(!r.rowCount)throw Error('Run migration first')});
server.requestTimeout=20000;server.headersTimeout=10000;
server.listen(Number(process.env.PORT||18100),'127.0.0.1',()=>console.log('Standalone pilot listening on loopback'));
function stop(){server.close(()=>pool.end());server.closeIdleConnections()}
process.on('SIGTERM',stop);process.on('SIGINT',stop)
