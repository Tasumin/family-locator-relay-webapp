import http,{IncomingMessage,ServerResponse} from 'node:http';
import {randomBytes,timingSafeEqual,createHash,scrypt} from 'node:crypto';
import {readFileSync,writeFileSync,renameSync,existsSync} from 'node:fs';
import {WebSocketServer,WebSocket} from 'ws';
const MAX=65536;
// Opt-in during migration: only known phone webhook routes require encrypted envelopes.
const requireEncryptionText=process.env.RELAY_REQUIRE_PHONE_ENCRYPTION??'0';
if(!['0','1'].includes(requireEncryptionText))throw Error('Invalid RELAY_REQUIRE_PHONE_ENCRYPTION (expected 0 or 1)');
const requirePhoneEncryption=requireEncryptionText==='1';
function encryptedPhoneBody(body:Buffer){
 try{
  const parsed=JSON.parse(body.toString('utf8')),messages=Array.isArray(parsed)?parsed:[parsed];
  return messages.length>0&&messages.every(m=>m&&typeof m==='object'&&!Array.isArray(m)&&m._type==='encrypted'&&typeof m.data==='string'&&m.data.length>0);
 }catch{return false}
}
// Location uploads can arrive in bursts after mobile connectivity returns.
const phoneLimitText=process.env.RELAY_PHONE_RATE_LIMIT??'1200';
const phoneRateLimit=Number(phoneLimitText);
if(!/^[0-9]+$/.test(phoneLimitText)||!Number.isSafeInteger(phoneRateLimit)||phoneRateLimit<1||phoneRateLimit>12000)throw Error('Invalid RELAY_PHONE_RATE_LIMIT (expected 1-12000)');
const raw=JSON.parse(process.env.INSTALLATIONS||'{}') as Record<string,string>;
const credentials=new Map(Object.entries(raw));
for(const [id,token] of credentials) if(!/^[a-zA-Z0-9_-]{1,80}$/.test(id)||typeof token!=='string'||token.length<32) throw Error('Invalid installation configuration');
const rawRoutes: unknown=JSON.parse(process.env.WEBHOOK_ROUTES||'{}');
if(!rawRoutes||typeof rawRoutes!=='object'||Array.isArray(rawRoutes))throw Error('Invalid webhook routes');
const routes=new Map<string,string>();
for(const [hook,owner] of Object.entries(rawRoutes)){
 if(!/^[a-zA-Z0-9_-]{16,128}$/.test(hook)||typeof owner!=='string'||!credentials.has(owner))throw Error('Invalid webhook route');
 routes.set(hook,owner);
}
const statePath=process.env.RELAY_STATE_FILE;
type Household={id:string;name:string;email:string;salt:string;password:string;installation:string|null;created?:number;lastConnection?:number};
type SetupIdentity={installation:string;proof:string};
type PhoneActivity={lastReport:number|null;lastDelivery:number|null;platform:string|null};
type Managed={phones?:Record<string,PhoneActivity>;identities?:Record<string,SetupIdentity>;tokens:Record<string,string>;routes:Record<string,string>;households?:Record<string,Household>;invites?:Record<string,number>;pairings?:Record<string,{household:string;expires:number}>};
let managed:Managed={tokens:{},routes:{}};
const digest=(token:string)=>createHash('sha256').update(token).digest('hex');
if(statePath&&existsSync(statePath)){
 managed=JSON.parse(readFileSync(statePath,'utf8'));
 for(const [id,hash] of Object.entries(managed.tokens)){
  if(!/^ha-[a-f0-9]{24}$/.test(id)||! /^[a-f0-9]{64}$/.test(hash)||credentials.has(id))throw Error('Invalid managed installation');
  credentials.set(id,hash);
 }
 for(const [hook,id] of Object.entries(managed.routes)){
  if(!/^(?:[a-f0-9]{48}|fljoin_[A-Za-z0-9_-]{24})$/.test(hook)||!Object.hasOwn(managed.tokens,id)||routes.has(hook))throw Error('Invalid managed routes');
  routes.set(hook,id);
 }
}
function persist(next:Managed){
 next={...managed,...next};
 if(!statePath)throw Error('Managed enrollment disabled');
 writeFileSync(statePath+'.tmp',JSON.stringify(next),{mode:0o600});
 renameSync(statePath+'.tmp',statePath);managed=next;
}
// Legacy households have no reliable historical connection timestamps. Start their observation window at migration.
if(statePath&&Object.values(managed.households||{}).some(h=>!h.created)){
 const households=Object.fromEntries(Object.entries(managed.households||{}).map(([id,h])=>[id,{...h,created:h.created||Date.now()}]));
 persist({...managed,households});
}
const sessions=new Map<string,{household:string;expires:number}>();
const portalOrigin='https://trailvyu.com';
const portalOrigins=new Set([portalOrigin,'https://clanradar.net']);
function allowedPortalOrigin(req:IncomingMessage){const origin=req.headers.origin;const host=req.headers.host;return typeof origin==='string'&&portalOrigins.has(origin)&&origin==='https://'+host;}
// Direct loopback tests and legacy local administration use the original origin.
function portalOriginOK(req:IncomingMessage){return allowedPortalOrigin(req)||((req.headers.host||'').match(/^(?:127\.0\.0\.1|localhost):\d+$/)&&req.headers.origin===portalOrigin);}
const landingPage=readFileSync(new URL('../public/landing.html',import.meta.url));
const accountPage=readFileSync(new URL('../public/account.html',import.meta.url));
const cardAssets:Record<string,{path:string;type:string}>={
 'family-locator.js':{path:'../public/card/family-locator.js',type:'application/javascript'},
 'maplibre-gl.js':{path:'../node_modules/maplibre-gl/dist/maplibre-gl.js',type:'application/javascript'},
 'maplibre-gl.css':{path:'../node_modules/maplibre-gl/dist/maplibre-gl.css',type:'text/css'},
 'icons.js':{path:'../public/card/icons.js',type:'application/javascript'},
 'adapter.js':{path:'../public/card-adapter.js',type:'application/javascript'}
};
const randomSecret=()=>randomBytes(32).toString('hex');
const hashPassword=(password:string,salt:string)=>new Promise<string>((resolve,reject)=>scrypt(password,salt,64,{N:32768,r:8,p:1,maxmem:64*1024*1024},(err,key)=>err?reject(err):resolve(key.toString('hex'))));
function householdSession(req:IncomingMessage){
 const cookie=(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('__Secure-fl_session='));
 const key=cookie?.slice('__Secure-fl_session='.length)||'';
 const session=sessions.get(digest(key));
 if(!session||session.expires<Date.now())return null;
 const household=managed.households?.[session.household];return household?{household,key:digest(key)}:null;
}
function accountPath(req:IncomingMessage){return req.headers.host==='clanradar.net'?'/account':'/relay/account';}
function sessionCookie(req:IncomingMessage,res:ServerResponse,household:string){
 const token=randomSecret();sessions.set(digest(token),{household,expires:Date.now()+12*3600000});
 res.setHeader('Set-Cookie','__Secure-fl_session='+token+'; Path='+accountPath(req)+'; Secure; HttpOnly; SameSite=Strict; Max-Age=43200');
}
const cleanup=setInterval(()=>{for(const [k,v] of sessions)if(v.expires<Date.now())sessions.delete(k)},60000);cleanup.unref();
const windows=new Map<string,{start:number,count:number}>();
const windowCleanup=setInterval(()=>{for(const [k,v] of windows)if(Date.now()-v.start>=60000)windows.delete(k)},60000);windowCleanup.unref();
function permit(key:string,limit:number){
 const now=Date.now(),prev=windows.get(key);
 if(!prev||now-prev.start>=60000){windows.set(key,{start:now,count:1});return true}
 return ++prev.count<=limit;
}
type Reply={status:number;body:string;content_type:string};
type Pending={resolve:(v:Reply)=>void;reject:(e:Error)=>void;timer:ReturnType<typeof setTimeout>};
type Peer={ws:WebSocket;pending:Map<string,Pending>;since:number;alive:boolean};
const peers=new Map<string,Peer>();
let requests=0,errors=0,rejected=0;
const started=Date.now();
type EventLog={time:number;level:'info'|'warn'|'error';event:string;installation?:string;hook?:string;method?:string;status?:number;bytes?:number;payload?:string;duration_ms?:number;detail?:string};
const activity:EventLog[]=[];
const stats=new Map<string,{received:number;delivered:number;failed:number;last:number;last_success:number|null}>();
const hookStats=new Map<string,{received:number;delivered:number;failed:number;last:number;last_success:number|null}>();
const totals={received:0,delivered:0,failed:0};
const phoneActivity=new Map<string,PhoneActivity>(Object.entries(managed.phones||{}).filter(([key])=>[...routes.keys()].some(h=>digest(h)===key&&/^[a-f0-9]{48}$/.test(h))));
let phonesDirty=false;
function flushPhones(){
 if(!statePath||!phonesDirty)return;
 try{persist({...managed,phones:Object.fromEntries(phoneActivity)});phonesDirty=false}
 catch{log({event:'phone_activity_persist_failed',level:'error'})}
}
const phoneFlush=setInterval(flushPhones,60000);phoneFlush.unref();
function recordPhone(hook:string,status:number,agent:string,delivered:boolean){
 if(!/^[a-f0-9]{48}$/.test(hook)||!routes.has(hook))return;
 const key=digest(hook),previous=phoneActivity.get(key)||{lastReport:null,lastDelivery:null,platform:null};
 const platform=/iPhone|iPad|iOS|OwnTracks\/[^ ]+ CFNetwork/i.test(agent)?'iOS':/Android/i.test(agent)?'Android':null;
 phoneActivity.set(key,{lastReport:Date.now(),lastDelivery:delivered&&status>=200&&status<300?Date.now():previous.lastDelivery,platform:platform||previous.platform});phonesDirty=true;
}
function phoneSummary(hook:string,installation:string){
 const activity=phoneActivity.get(digest(hook));
 const age=activity?.lastDelivery?Date.now()-activity.lastDelivery:null;
 const status=age===null?(activity?.lastReport?'not_delivered':'awaiting_report'):age<=15*60000?'recent':age<=86400000?'idle':'stale';
 return {id:mask(hook),installation,household:Object.values(managed.households||{}).find(h=>h.installation===installation)?.name||null,platform:activity?.platform||null,last_report:activity?.lastReport||null,last_delivery:activity?.lastDelivery||null,status,tunnel_connected:peers.has(installation),traffic:hookStats.get(hook)||null};
}
const mask=(hook:string)=>digest(hook).slice(0,12);
function log(event:Omit<EventLog,'time'>){
 const item={time:Date.now(),...event};activity.push(item);if(activity.length>1000)activity.shift();
 if(event.event!=='webhook')console.log(JSON.stringify(item));
}
function count(map:typeof stats,key:string,status:number){
 const v=map.get(key)||{received:0,delivered:0,failed:0,last:0,last_success:null};
 v.received++;v.last=Date.now();if(status>=200&&status<300){v.delivered++;v.last_success=v.last}else v.failed++;map.set(key,v);
}
function payloadKind(body:Buffer){
 if(!body.length)return 'empty';
 try{
 const obj=JSON.parse(body.toString('utf8'));const list=Array.isArray(obj)?obj:[obj];
 const kinds=new Set(list.map(v=>v?._type==='encrypted'?'encrypted':v?._type==='location'?'location':v?._type==='transition'?'transition':v?._type==='status'?'status':'other JSON'));
 return kinds.size===1?String([...kinds][0]):'mixed JSON';
 }catch{return 'non-JSON'}
}
function webhookLog(res:ServerResponse,hook:string,installation:string|undefined,method:string,agent:string){
 const begin=Date.now();let bytes:number|undefined,payload:string|undefined;
 let detail:string|undefined;
 const finish=(status:number)=>{
  totals.received++;if(status>=200&&status<300)totals.delivered++;else totals.failed++;
  if(installation&&credentials.has(installation))count(stats,installation,status);
  if(routes.has(hook)&&routes.get(hook)===installation){
   count(hookStats,hook,status);
   if(['POST','PUT'].includes(method)&&['encrypted','location','transition','status'].includes(payload||''))recordPhone(hook,status,agent,detail==='Home Assistant HTTP response');
  }
  log({event:'webhook',level:status>=500?'error':status>=400?'warn':'info',installation:installation&&credentials.has(installation)?installation:undefined,hook:mask(hook),method,status,bytes,payload,duration_ms:Date.now()-begin,detail});
 };
 let done=false;res.once('finish',()=>{if(!done){done=true;finish(res.statusCode)}});res.once('close',()=>{if(!done){done=true;detail='Client disconnected';finish(499)}});
 return {body:(b:Buffer)=>{bytes=b.length;payload=payloadKind(b)},reason:(r:string)=>{detail=r}};
}
log({event:'startup',level:'info',detail:'Relay service started'});
function equal(a:string,b:string){const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y)}
function send(res:ServerResponse,status:number,data:unknown){res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(data))}
async function read(req:IncomingMessage){const chunks:Buffer[]=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>MAX)throw Error('body limit');chunks.push(Buffer.from(chunk))}return Buffer.concat(chunks)}
const page=readFileSync(new URL('../public/index.html',import.meta.url));
async function accountJSON(req:IncomingMessage){
 const b=await read(req);if(b.length>4096)throw Error('Account body limit');
 const x=JSON.parse(b.toString('utf8'));if(!x||typeof x!=='object'||Array.isArray(x))throw Error('Invalid body');return x;
}
function portalMutation(req:IncomingMessage){return portalOriginOK(req)&&req.headers['x-fl-action']==='1'&&String(req.headers['content-type']||'').startsWith('application/json')}
function accountPublic(h:Household){return {id:h.id,name:h.name,email:h.email,installation:h.installation,connected:!!h.installation&&peers.has(h.installation)}}
const DAY=86400000;
function householdAdmin(h:Household){
 const connected=!!h.installation&&peers.has(h.installation);
 const inactiveDays=connected?0:Math.max(0,(Date.now()-(h.lastConnection||h.created||Date.now()))/DAY);
 return {...accountPublic(h),created:h.created||null,last_connection:h.lastConnection||null,inactive_days:Math.floor(inactiveDays),status:connected?'connected':inactiveDays>=30?'removal_candidate':inactiveDays>15?'inactive':'offline'};
}
function recordConnection(id:string,force=false){
 const h=Object.values(managed.households||{}).find(h=>h.installation===id);
 if(!h||!statePath||(!force&&Date.now()-(h.lastConnection||0)<3600000))return;
 try{persist({...managed,households:{...managed.households,[h.id]:{...h,lastConnection:Date.now()}}})}
 catch{log({event:'connection_persist_failed',level:'error',installation:id})}
}
const server=http.createServer(async(req,res)=>{
 try{
 const u=new URL(req.url||'/','http://localhost');
 if(u.pathname.startsWith('/relay/')) u.pathname=u.pathname.slice(6);
 if(u.pathname==='/health'&&req.method==='GET')return send(res,200,{status:'ok',connected:peers.size});
 if(u.pathname==='/'&&req.headers.host==='clanradar.net'&&(req.method==='GET'||req.method==='HEAD')){
  res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-cache','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"});
  return res.end(req.method==='HEAD'?undefined:landingPage);
 }
 if(u.pathname.startsWith('/account/assets/')&&req.method==='GET'){
  const name=u.pathname.slice('/account/assets/'.length);
  const asset=Object.hasOwn(cardAssets,name)?cardAssets[name]:null;
  if(!asset)return send(res,404,{error:'Not found'});
  try{const data=readFileSync(new URL(asset.path,import.meta.url));res.writeHead(200,{'Content-Type':asset.type,'Cache-Control':'no-cache','X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin'});return res.end(data)}catch{return send(res,503,{error:'Dashboard assets unavailable'})}
 }
 if(u.pathname==='/account'&&req.method==='GET'){
  res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self' https://server.arcgisonline.com https://tiles.openfreemap.org; img-src 'self' data: blob: https://server.arcgisonline.com https://tiles.openfreemap.org; worker-src blob:; child-src blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"});return res.end(req.headers.host==='clanradar.net'?accountPage.toString('utf8').replaceAll('/relay/account','/account'):accountPage);
 }
 if(u.pathname==='/admin/api/account-invites'&&req.method==='POST'){
  if(!statePath)return send(res,503,{error:'Enrollment disabled'});
  if(!portalOriginOK(req)||req.headers['x-relay-admin']!=='create-account-invite')return send(res,403,{error:'Invalid origin'});
  const invites=Object.fromEntries(Object.entries(managed.invites||{}).filter(([,v])=>v>Date.now()));
  if(Object.keys(invites).length>=100)return send(res,409,{error:'Invite limit'});
  const code=randomSecret();invites[digest(code)]=Date.now()+86400000;persist({...managed,invites});
  return send(res,201,{invite_code:code,registration_url:req.headers.host==='clanradar.net'?'https://clanradar.net/account':portalOrigin+'/relay/account',expires_in:86400});
 }
 if(u.pathname.startsWith('/account/api/')){
  if(!statePath)return send(res,503,{error:'Enrollment disabled'});
  const action=u.pathname.slice('/account/api/'.length);
  if(action==='me'&&req.method==='GET'){
   const auth=householdSession(req);return auth?send(res,200,accountPublic(auth.household)):send(res,401,{error:'Sign in required'});
  }
  if(['card','track','driving'].includes(action)&&req.method==='GET'){
   const auth=householdSession(req);
   if(!auth)return send(res,401,{error:'Sign in required'});
   if(req.headers['x-fl-action']!=='1')return send(res,403,{error:'Invalid request'});
   if(!permit('card:'+action+':'+auth.household.id,action==='track'?160:action==='card'?12:12))return send(res,429,{error:'Try again shortly'});
   const installation=auth.household.installation,peer=installation&&peers.get(installation);
   if(!peer||peer.ws.readyState!==WebSocket.OPEN)return send(res,503,{error:'Home Assistant is offline'});
   if(peer.pending.size>=16)return send(res,429,{error:'Connection busy'});
   const id=randomBytes(16).toString('hex'),member=u.searchParams.get('member')||'';
   const request:Record<string,unknown>={id,type:action==='card'?'web_card':action==='track'?'web_track':'web_driving'};
   if(action!=='card'){
    if(!/^[a-zA-Z0-9_-]{1,80}$/.test(member))return send(res,400,{error:'Invalid member'});
    request.member=member;
    if(action==='track'){
     const start=u.searchParams.get('start')||'',end=u.searchParams.get('end');
     if(!/^\d{1,10}$/.test(start)||(end!==null&&!/^\d{1,10}$/.test(end)))return send(res,400,{error:'Invalid date range'});
     request.start=Number(start);if(end!==null)request.end=Number(end);
    }else{const weeks=u.searchParams.get('weeks')||'4';if(!/^[1-4]$/.test(weeks))return send(res,400,{error:'Invalid weeks'});request.weeks=Number(weeks)}
   }
   try{
    const reply=await new Promise<Reply>((resolve,reject)=>{
     const timer=setTimeout(()=>{peer.pending.delete(id);reject(Error('Timeout'))},12000);
     peer.pending.set(id,{resolve,reject,timer});
     peer.ws.send(JSON.stringify(request),err=>{if(err){clearTimeout(timer);peer.pending.delete(id);reject(err)}});
    });
    const current=householdSession(req);
    if(!current||current.household.id!==auth.household.id||current.household.installation!==installation)return send(res,401,{error:'Sign in required'});
    const body=Buffer.from(reply.body,'base64');if(body.length>MAX)throw Error('Response limit');
    const data=JSON.parse(body.toString('utf8'));
    if(reply.status!==200)return send(res,[400,403,413,503].includes(reply.status)?reply.status:503,{error:typeof data.error==='string'?data.error.slice(0,160):'Request unavailable'});
    if(action==='card'){
     if(typeof data.enabled!=='boolean'||!Array.isArray(data.members))throw Error('Invalid response');
     const num=(v:unknown,min:number,max:number)=>typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max?v:null;
     const str=(v:unknown)=>typeof v==='string'?v.slice(0,80):null;
     const members=data.members.slice(0,500).map((m:any)=>({id:str(m.id),name:str(m.name),tid:str(m.tid),kid:m.kid===true,status:str(m.status),motion:str(m.motion),since:Number.isInteger(m.since)?num(m.since,0,4102444800):null,quiet:['no_signal','phone_dead'].includes(m.quiet)?m.quiet:null,mode:str(m.mode),connected:m.connected===true,platform:str(m.platform),source:str(m.source),source_kind:str(m.source_kind),lat:num(m.lat,-90,90),lon:num(m.lon,-180,180),timestamp:num(m.timestamp,0,4102444800),accuracy:num(m.accuracy,0,100000),battery:num(m.battery,0,100),charging:m.charging===true,speed_kmh:num(m.speed_kmh,0,500),heading:num(m.heading,0,360),checked:num(m.checked,0,4102444800)}));
     return send(res,200,{enabled:data.enabled,history:data.history===true,private_mode:data.private_mode!==false,speeding_mph:num(data.speeding_mph,0,200),members:data.enabled?members:[]});
    }
    if(action==='track'&&(!Array.isArray(data.fields)||!Array.isArray(data.points)||data.points.length>400))throw Error('Invalid history');
    if(action==='driving'&&!Array.isArray(data.weeks))throw Error('Invalid report');
    return send(res,200,data);
   }catch{return send(res,503,{error:'ClanRadar is temporarily unavailable or needs an update'})}
  }
  if(action==='locations'&&req.method==='GET'){
   const auth=householdSession(req);
   if(!auth)return send(res,401,{error:'Sign in required'});
   if(req.headers['x-fl-action']!=='1')return send(res,403,{error:'Invalid request'});
   if(!permit('web-view:'+auth.household.id,12))return send(res,429,{error:'Try again shortly'});
   const installation=auth.household.installation,peer=installation&&peers.get(installation);
   if(!peer||peer.ws.readyState!==WebSocket.OPEN)return send(res,503,{error:'Home Assistant is offline'});
   if(peer.pending.size>=32)return send(res,429,{error:'Connection busy'});
   const id=randomBytes(16).toString('hex');
   try{
    const reply=await new Promise<Reply>((resolve,reject)=>{
     const timer=setTimeout(()=>{peer.pending.delete(id);reject(Error('Timeout'))},8000);
     peer.pending.set(id,{resolve,reject,timer});
     peer.ws.send(JSON.stringify({type:'web_snapshot',id}),err=>{if(err){clearTimeout(timer);peer.pending.delete(id);reject(err)}});
    });
    const current=householdSession(req);
    if(!current||current.household.id!==auth.household.id||current.household.installation!==installation)return send(res,401,{error:'Sign in required'});
    if(reply.status!==200)return send(res,503,{error:'Update ClanRadar to enable web access'});
    const body=Buffer.from(reply.body,'base64');if(body.length>MAX)throw Error('Response limit');
    const data=JSON.parse(body.toString('utf8'));if(typeof data.enabled!=='boolean'||!Array.isArray(data.members))throw Error('Invalid response');
    const num=(v:unknown,min:number,max:number)=>typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max?v:null;
    const members=data.members.slice(0,500).map((m:any)=>({id:String(m.id||'').slice(0,80),name:String(m.name||'').slice(0,80),lat:num(m.lat,-90,90),lon:num(m.lon,-180,180),timestamp:num(m.timestamp,0,4102444800),battery:num(m.battery,0,100),speed_kmh:num(m.speed_kmh,0,500)}));
    return send(res,200,{enabled:data.enabled,members:data.enabled?members:[]});
   }catch{return send(res,503,{error:'ClanRadar is temporarily unavailable or needs an update'})}
  }
  if(req.method!=='POST')return send(res,405,{error:'Method not allowed'});
  if(!portalMutation(req))return send(res,403,{error:'Invalid origin'});
  if(!permit('account:'+action,action==='login'||action==='register'?15:60))return send(res,429,{error:'Try again later'});
  if(action==='register'||action==='login'){
   const x=await accountJSON(req),email=typeof x.email==='string'?x.email.trim().toLowerCase():'',password=typeof x.password==='string'?x.password:'';
   if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||email.length>254||password.length<12||password.length>128)return send(res,400,{error:'Enter a valid email and password of 12–128 characters'});
   if(action==='register'){
    const name=typeof x.name==='string'?x.name.trim():'',invite=typeof x.invite==='string'?x.invite.trim():'';
    if(!name||name.length>80)return send(res,400,{error:'Invalid household name'});
    if(Object.keys(managed.households||{}).length>=1000)return send(res,409,{error:'Account limit'});
    const salt=randomBytes(16).toString('hex'),hash=await hashPassword(password,salt);
    if(Object.keys(managed.households||{}).length>=1000||Object.values(managed.households||{}).some(h=>h.email===email))return send(res,409,{error:'Registration unavailable'});
    const id='home-'+randomBytes(12).toString('hex'),household:Household={id,name,email,salt,password:hash,installation:null,created:Date.now()};
    const invites={...managed.invites};delete invites[digest(invite)];
    persist({...managed,invites,households:{...managed.households,[id]:household}});sessionCookie(req,res,id);
    log({event:'household_created',level:'info'});return send(res,201,accountPublic(household));
   }
   const household=Object.values(managed.households||{}).find(h=>h.email===email);
   const hash=await hashPassword(password,household?.salt||'0'.repeat(32));
   if(!household||!equal(hash,household.password))return send(res,401,{error:'Invalid email or password'});
   const old=householdSession(req);if(old)sessions.delete(old.key);
   sessionCookie(req,res,household.id);return send(res,200,accountPublic(household));
  }
  const auth=householdSession(req);if(!auth)return send(res,401,{error:'Sign in required'});
  if(action==='logout'){sessions.delete(auth.key);res.setHeader('Set-Cookie','__Secure-fl_session=; Path='+accountPath(req)+'; Secure; HttpOnly; SameSite=Strict; Max-Age=0');return send(res,200,{ok:true})}
  if(action==='reset-pairing'){
   // Require fresh account authentication for a connection-destructive action.
   if(!permit('reset-pairing:'+auth.household.id,5))return send(res,429,{error:'Try again later'});
   const x=await accountJSON(req);
   if(x.confirm!==true||typeof x.password!=='string'||x.password.length<12||x.password.length>128)return send(res,400,{error:'Password and confirmation required'});
   const proof=await hashPassword(x.password,auth.household.salt);
   const current=householdSession(req);
   if(!current||current.household.id!==auth.household.id)return send(res,401,{error:'Sign in required'});
   if(!equal(proof,current.household.password))return send(res,403,{error:'Incorrect household password'});
   // A concurrent reset or pair must not revoke a newly created installation.
   if(current.household.installation!==auth.household.installation)return send(res,409,{error:'Connection changed; refresh and try again'});
   const h=current.household,installation=h.installation;
   if(!installation)return send(res,409,{error:'No existing connection; generate a pairing code instead'});
   if(!Object.hasOwn(managed.tokens,installation))return send(res,409,{error:'Unmanaged installation; contact administrator'});
   const tokens={...managed.tokens};delete tokens[installation];
   const removed=[...routes].filter(([,id])=>id===installation).map(([hook])=>hook);
   const nextRoutes=Object.fromEntries(Object.entries(managed.routes).filter(([,id])=>id!==installation));
   const identities=Object.fromEntries(Object.entries(managed.identities||{}).filter(([,v])=>v.installation!==installation));
   const pairings=Object.fromEntries(Object.entries(managed.pairings||{}).filter(([,v])=>v.expires>Date.now()&&v.household!==h.id));
   const code=randomBytes(12).toString('hex');pairings[digest(code)]={household:h.id,expires:Date.now()+600000};
   const phones=new Map(phoneActivity);for(const hook of removed)phones.delete(digest(hook));
   const updated={...h,installation:null};
   // Persist the entire reset before changing in-memory credentials or disconnecting.
   persist({...managed,households:{...managed.households,[h.id]:updated},tokens,routes:nextRoutes,identities,pairings,phones:Object.fromEntries(phones)});
   credentials.delete(installation);stats.delete(installation);
   for(const hook of removed){routes.delete(hook);hookStats.delete(hook);phoneActivity.delete(digest(hook));windows.delete('hook:'+hook)}
   phonesDirty=false;
   const peer=peers.get(installation);if(peer){peers.delete(installation);peer.ws.terminate()}
   log({event:'household_connection_reset',level:'warn',installation});
   return send(res,201,{...accountPublic(updated),pairing_code:code,expires_in:600});
  }
  if(action==='pair'){
   if(auth.household.installation)return send(res,409,{error:'Home Assistant is already paired; use Reset connection'});
   const pairings=Object.fromEntries(Object.entries(managed.pairings||{}).filter(([,v])=>v.expires>Date.now()&&v.household!==auth.household.id));
   const code=randomBytes(12).toString('hex');pairings[digest(code)]={household:auth.household.id,expires:Date.now()+600000};persist({...managed,pairings});
   return send(res,201,{pairing_code:code,expires_in:600});
  }
  return send(res,404,{error:'Not found'});
 }
 if(u.pathname==='/v1/households'&&req.method==='POST'){
  if(!statePath)return send(res,503,{error:'Enrollment disabled'});
  if(!permit('ha-register',15))return send(res,429,{error:'Try again later'});
  if(!String(req.headers['content-type']||'').startsWith('application/json'))return send(res,415,{error:'JSON required'});
  const x=await accountJSON(req);
  const uid=typeof x.uid==='string'?x.uid:'',secret=typeof x.secret==='string'?x.secret:'';
  const name=typeof x.name==='string'?x.name.trim():'',email=typeof x.email==='string'?x.email.trim().toLowerCase():'',password=typeof x.password==='string'?x.password:'',invite=typeof x.invite==='string'?x.invite.trim().toLowerCase():'';
  if(!/^[a-f0-9]{32}$/.test(uid)||!/^[a-f0-9]{64}$/.test(secret))return send(res,400,{error:'Invalid setup identity'});
  if(!name||name.length>80||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||email.length>254||password.length<12||password.length>128)return send(res,400,{error:'Invalid household details'});
  const proof=digest(secret);
  function existing(){
   const identity=managed.identities?.[uid];if(!identity)return false;
   const household=Object.values(managed.households||{}).find(h=>h.installation===identity.installation);
   if(!equal(identity.proof,proof)||!equal(managed.tokens[identity.installation]||'',proof)||household?.email!==email){send(res,409,{error:'Installation already linked'});return true}
   send(res,200,{installation_id:identity.installation,tunnel_token:secret});return true;
  }
  if(existing())return;
  if(Object.keys(managed.households||{}).length>=1000||Object.keys(managed.tokens).length>=1000)return send(res,409,{error:'Account limit'});
  const salt=randomBytes(16).toString('hex'),passwordHash=await hashPassword(password,salt);
  // Recheck after asynchronous hashing so simultaneous retries cannot create duplicates.
  if(existing())return;
  if(Object.values(managed.households||{}).some(h=>h.email===email)||Object.keys(managed.households||{}).length>=1000||Object.keys(managed.tokens).length>=1000)return send(res,409,{error:'Registration unavailable'});
  const id='home-'+randomBytes(12).toString('hex'),installation='ha-'+randomBytes(12).toString('hex');
  const household:Household={id,name,email,salt,password:passwordHash,installation,created:Date.now()};
  const invites={...managed.invites};delete invites[digest(invite)];
  persist({...managed,invites,households:{...managed.households,[id]:household},tokens:{...managed.tokens,[installation]:proof},identities:{...managed.identities,[uid]:{installation,proof}}});
  credentials.set(installation,proof);log({event:'household_created',level:'info',installation});log({event:'household_paired',level:'info',installation});
  return send(res,201,{installation_id:installation,tunnel_token:secret});
 }
 if(u.pathname==='/v1/pair'&&req.method==='POST'){
  if(!statePath)return send(res,503,{error:'Enrollment disabled'});
  if(!permit('pair-exchange',60))return send(res,429,{error:'Try again later'});
  const x=await accountJSON(req),code=typeof x.code==='string'?x.code.trim().toLowerCase():'';
  const uid=typeof x.uid==='string'?x.uid:'',secret=typeof x.secret==='string'?x.secret:'';
  const hasIdentity=!!(uid||secret);
  if(hasIdentity&&(!/^[a-f0-9]{32}$/.test(uid)||!/^[a-f0-9]{64}$/.test(secret)))return send(res,400,{error:'Invalid setup identity'});
  const identity=hasIdentity?managed.identities?.[uid]:undefined;
  // The random proof, not the public UID, authenticates a retry. Never issue a token to a UID alone.
  if(identity){
   if(!equal(identity.proof,digest(secret)))return send(res,403,{error:'Installation identity mismatch'});
   if(code){
    const pending=managed.pairings?.[digest(code)];
    if(pending&&managed.households?.[pending.household]?.installation!==identity.installation)return send(res,409,{error:'This HA is already linked to another installation'});
   }
   if(!equal(managed.tokens[identity.installation]||'',digest(secret)))return send(res,409,{error:'Installation credentials changed'});
   return send(res,200,{installation_id:identity.installation,tunnel_token:secret});
  }
  if(!/^[a-f0-9]{24}$/.test(code))return send(res,400,{error:'Invalid pairing code'});
  const key=digest(code),pair=managed.pairings?.[key],household=pair&&managed.households?.[pair.household];
  if(!pair||pair.expires<=Date.now()||!household||household.installation)return send(res,400,{error:'Invalid or expired pairing code'});
  if(Object.keys(managed.tokens).length>=1000)return send(res,409,{error:'Installation limit'});
  const id='ha-'+randomBytes(12).toString('hex'),token=hasIdentity?secret:randomSecret(),hash=digest(token);
  const pairings={...managed.pairings};delete pairings[key];
  const identities=hasIdentity?{...managed.identities,[uid]:{installation:id,proof:hash}}:managed.identities;
  persist({...managed,identities,pairings,tokens:{...managed.tokens,[id]:hash},households:{...managed.households,[household.id]:{...household,installation:id}}});
  credentials.set(id,hash);log({event:'household_paired',level:'info',installation:id});
  return send(res,201,{installation_id:id,tunnel_token:token});
 }
 if(u.pathname==='/admin'&&req.method==='GET'){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'"});return res.end(page)}
 if(u.pathname==='/admin/api/households'&&req.method==='GET')return send(res,200,{households:Object.values(managed.households||{}).map(householdAdmin)});
 const removeHousehold=/^\/admin\/api\/households\/(home-[a-f0-9]{24})$/.exec(u.pathname);
 if(removeHousehold&&req.method==='DELETE'){
  if(!statePath)return send(res,503,{error:'Managed enrollment disabled'});
  if(!portalOriginOK(req)||req.headers['x-relay-admin']!=='delete-household')return send(res,403,{error:'Invalid origin'});
  const id=removeHousehold[1],h=managed.households?.[id];
  if(!h)return send(res,404,{error:'Household not found'});
  const x=await accountJSON(req);
  if(x.confirm!==id)return send(res,400,{error:'Confirmation required'});
  // Re-read after awaiting request body, including current connectivity.
  if(managed.households?.[id]!==h)return send(res,409,{error:'Household changed; refresh and retry'});
  const installation=h.installation;
  if(installation&&!Object.hasOwn(managed.tokens,installation))return send(res,409,{error:'Unmanaged installation; manual review required'});
  if(installation&&peers.has(installation)&&x.force!==true)return send(res,409,{error:'Household is connected; explicit force required'});
  const households={...managed.households};delete households[id];
  const tokens={...managed.tokens};if(installation)delete tokens[installation];
  const nextRoutes=Object.fromEntries(Object.entries(managed.routes).filter(([,owner])=>owner!==installation));
  const identities=Object.fromEntries(Object.entries(managed.identities||{}).filter(([,v])=>v.installation!==installation));
  const pairings=Object.fromEntries(Object.entries(managed.pairings||{}).filter(([,v])=>v.household!==id));
  persist({...managed,households,tokens,routes:nextRoutes,identities,pairings});
  for(const [key,v] of sessions)if(v.household===id)sessions.delete(key);
  if(installation){
   credentials.delete(installation);stats.delete(installation);
   for(const [hook,owner] of routes)if(owner===installation){routes.delete(hook);hookStats.delete(hook);phoneActivity.delete(digest(hook));phonesDirty=true;windows.delete('hook:'+hook)}
   const peer=peers.get(installation);if(peer){peers.delete(installation);peer.ws.terminate()}
  }
  flushPhones();
  log({event:'household_deleted',level:'warn',installation:installation||undefined,detail:'Administrator removed household and account'});
  return send(res,200,{removed:id});
 }
 if(u.pathname==='/admin/api/status'&&req.method==='GET')return send(res,200,{uptime:Math.floor((Date.now()-started)/1000),requests,errors,rejected,totals,installations:[...credentials.keys()].map(id=>({id,connected:peers.has(id),since:peers.get(id)?.since??null,pending:peers.get(id)?.pending.size??0,hooks:[...routes.values()].filter(v=>v===id).length,traffic:stats.get(id)??null}))});
 if(u.pathname==='/admin/api/phones'&&req.method==='GET')return send(res,200,{phones:[...routes].filter(([hook])=>/^[a-f0-9]{48}$/.test(hook)).map(([hook,installation])=>phoneSummary(hook,installation))});
 if(u.pathname==='/admin/api/logs'&&req.method==='GET')return send(res,200,{capacity:1000,events:activity.slice().reverse()});
 if(u.pathname==='/admin/api/webhooks'&&req.method==='GET')return send(res,200,{webhooks:[...routes].map(([hook,installation])=>({hook:mask(hook),installation,type:hook.startsWith('fljoin_')?'Invitation':'Location',connected:peers.has(installation),traffic:hookStats.get(hook)??null}))});
 if(u.pathname==='/admin/api/installations'&&req.method==='POST'){
  if(!statePath)return send(res,503,{error:'Enrollment disabled'});
  if(req.headers['x-relay-admin']!=='create-installation'||!['https://trailvyu.com','https://www.trailvyu.com','https://clanradar.net','http://localhost:18080','http://127.0.0.1:18080'].includes(req.headers.origin||''))return send(res,403,{error:'Invalid origin'});
  if(Object.keys(managed.tokens).length>=1000)return send(res,409,{error:'Installation limit'});
  const id='ha-'+randomBytes(12).toString('hex'),token=randomBytes(32).toString('hex'),hash=digest(token);
  persist({tokens:{...managed.tokens,[id]:hash},routes:managed.routes});credentials.set(id,hash);log({event:'installation_created',level:'info',installation:id});
  return send(res,201,{installation_id:id,tunnel_token:token,public_url:'https://trailvyu.com',tunnel_url:'wss://trailvyu.com/relay/v1/connect/'+id});
 }
 const native=/^\/api\/webhook\/([a-zA-Z0-9_-]{16,128})$/.exec(u.pathname);
 const legacy=/^\/([a-zA-Z0-9_-]{1,80})\/api\/webhook\/([a-zA-Z0-9_-]{16,128})$/.exec(u.pathname);
 const hook=native?.[1]||legacy?.[2]||'';
 const owner=routes.get(hook);
 const installation=native?owner:legacy?.[1];
 const trace=(native||legacy)?webhookLog(res,hook,installation, ['GET','HEAD','POST','PUT','PATCH','DELETE','OPTIONS'].includes(req.method||'')?req.method!:'OTHER',req.headers['user-agent']||''):undefined;
 if(!installation||!credentials.has(installation)||(native&&!owner)||(legacy&&owner&&owner!==installation)){trace?.reason('Unknown or mismatched webhook');return send(res,404,{error:'Not found'})}
 const invite=native&&/^fljoin_[A-Za-z0-9_-]{24}$/.test(hook);
 const rateKey='hook:'+hook;
 if(native&&!permit(rateKey,invite?120:phoneRateLimit)){
  const reset=windows.get(rateKey)!.start+60000;
  res.setHeader('Retry-After',String(Math.max(1,Math.ceil((reset-Date.now())/1000))));
  trace?.reason('Rate limited');return send(res,429,{error:'Rate limit'})
 }
 if(!(invite?['GET','HEAD']:native?['POST','PUT']:['GET','POST','PUT']).includes(req.method||'')){trace?.reason('Method not allowed');return send(res,405,{error:'Method not allowed'})}
 const peer=peers.get(installation); if(!peer||peer.ws.readyState!==WebSocket.OPEN){trace?.reason('Tunnel offline');return send(res,503,{error:'Tunnel offline'})}
 if(peer.pending.size>=32){trace?.reason('Tunnel busy');return send(res,429,{error:'Busy'})}
 if(Number(req.headers['content-length']||0)>MAX){trace?.reason('Body too large');return send(res,413,{error:'Body too large'})}
 let body:Buffer;try{body=await read(req)}catch{return send(res,413,{error:'Body too large'})}
 if(peer.pending.size>=32){trace?.reason('Tunnel busy');return send(res,429,{error:'Busy'})}
 trace?.body(body);
 if(requirePhoneEncryption&&owner===installation&&/^[a-f0-9]{48}$/.test(hook)&&['POST','PUT'].includes(req.method||'')&&!encryptedPhoneBody(body)){
  trace?.reason('Encrypted phone report required');return send(res,400,{error:'Encrypted phone report required'})
 }
 requests++;
 const id=randomBytes(16).toString('hex');
 try{
 const reply=await new Promise<Reply>((resolve,reject)=>{
 const timer=setTimeout(()=>{peer.pending.delete(id);reject(Error('Timeout'))},15000);
 peer.pending.set(id,{resolve,reject,timer});
 peer.ws.send(JSON.stringify({id,hook,method:req.method,body:body.toString('base64'),content_type:req.headers['content-type']||'application/octet-stream',query:u.search.slice(1),user_agent:(req.headers['user-agent']||'').slice(0,512),accept_language:(req.headers['accept-language']||'').slice(0,256)}),err=>{if(err){clearTimeout(timer);peer.pending.delete(id);reject(err)}});
 });
 const data=Buffer.from(reply.body,'base64');
 if(!Number.isInteger(reply.status)||reply.status<200||reply.status>599||data.length>MAX)throw Error('Invalid response');
 const supplied=reply.content_type||'application/octet-stream';
 const html=!!invite&&/^text\/html(?:\s*;\s*charset=utf-8)?$/i.test(supplied);
 const ct=html?'text/html; charset=utf-8':/^(application\/(json|octet-stream)|text\/plain)(\s*;[^\r\n]*)?$/i.test(supplied)?supplied:'application/octet-stream';
 const csp=html?"sandbox allow-scripts allow-top-navigation-by-user-activation allow-top-navigation-to-custom-protocols; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'":"sandbox; default-src 'none'";
 trace?.reason('Home Assistant HTTP response');
 res.writeHead(reply.status,{'Content-Type':ct,'Content-Security-Policy':csp,'Referrer-Policy':'no-referrer','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(data);
 }catch(e){trace?.reason(e instanceof Error&&e.message==='Timeout'?'Tunnel timeout':e instanceof Error&&e.message==='Disconnected'?'Tunnel disconnected':'Tunnel request failed');errors++;if(!res.headersSent)send(res,502,{error:'Tunnel request failed'});else res.destroy()}
 }catch{if(!res.headersSent)send(res,400,{error:'Invalid request'});else res.destroy()}
});
const wss=new WebSocketServer({noServer:true,maxPayload:MAX*4});
server.on('upgrade',(req,socket,head)=>{
 if(!permit('upgrade',300)){socket.end('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');return}
 const m=/^(?:\/relay)?\/v1\/connect\/([a-zA-Z0-9_-]{1,80})$/.exec(req.url||'');
 const id=m?.[1]||'',token=credentials.get(id);
 const authorization=req.headers.authorization||'';
 const suppliedToken=authorization.startsWith('Bearer ')?authorization.slice(7):'';
 if(!token||!equal(Object.hasOwn(managed.tokens,id)?digest(suppliedToken):suppliedToken,token)||!authorization.startsWith('Bearer ')){rejected++;log({event:'authentication_rejected',level:'warn',installation:credentials.has(id)?id:undefined,detail:'Invalid tunnel credentials'});socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');return}
 if(peers.has(id)){socket.end('HTTP/1.1 409 Conflict\r\nConnection: close\r\n\r\n');return}
 wss.handleUpgrade(req,socket,head,ws=>{
 if(credentials.get(id)!==token||peers.has(id)){ws.terminate();return}
 const peer:Peer={ws,pending:new Map(),since:Date.now(),alive:true};peers.set(id,peer);recordConnection(id,true);log({event:'tunnel_connected',level:'info',installation:id});
 ws.on('pong',()=>{peer.alive=true;recordConnection(id)});
 ws.on('error',()=>{log({event:'tunnel_error',level:'error',installation:id});ws.terminate()});
 ws.on('message',data=>{try{const obj=JSON.parse(data.toString());
 if(obj.type==='sync_hooks'){
  if(!Object.hasOwn(managed.tokens,id)){ws.send(JSON.stringify({type:'sync_ack',ok:false,error:'Managed installation required'}));return}
  if(!Array.isArray(obj.hooks)||obj.hooks.length>500||!obj.hooks.every((h:unknown)=>typeof h==='string'&&/^(?:[a-f0-9]{48}|fljoin_[A-Za-z0-9_-]{24})$/.test(h))){ws.send(JSON.stringify({type:'sync_ack',ok:false,error:'Invalid hook list'}));return}
  const hooks=[...new Set<string>(obj.hooks)];
  if(hooks.some(h=>routes.has(h)&&routes.get(h)!==id)){ws.send(JSON.stringify({type:'sync_ack',ok:false,error:'Webhook ownership conflict'}));return}
  const old=Object.keys(managed.routes).filter(h=>managed.routes[h]===id);
  if(old.length!==hooks.length||hooks.some(h=>managed.routes[h]!==id)){
   const next={...managed.routes};for(const h of old)delete next[h];for(const h of hooks)next[h]=id;
   persist({tokens:managed.tokens,routes:next});for(const h of old){routes.delete(h);windows.delete('hook:'+h);if(!hooks.includes(h)){hookStats.delete(h);phoneActivity.delete(digest(h));phonesDirty=true}}for(const h of hooks)routes.set(h,id);flushPhones();
  }
  log({event:'webhooks_synchronized',level:'info',installation:id,detail:String(hooks.length)+' registered webhooks'});ws.send(JSON.stringify({type:'sync_ack',ok:true,count:hooks.length}));return;
 }
 const p=peer.pending.get(obj.id);if(!p)return;clearTimeout(p.timer);peer.pending.delete(obj.id);p.resolve(obj)}catch{}});
 ws.on('close',()=>{recordConnection(id,true);log({event:'tunnel_disconnected',level:'warn',installation:id});if(peers.get(id)===peer)peers.delete(id);for(const p of peer.pending.values()){clearTimeout(p.timer);p.reject(Error('Disconnected'))}peer.pending.clear()});
 });
});
const heartbeat=setInterval(()=>{for(const p of peers.values()){if(!p.alive){p.ws.terminate();continue}p.alive=false;p.ws.ping()}},20000);heartbeat.unref();
server.listen(Number(process.env.PORT||9000),process.env.HOST||'0.0.0.0',()=>console.log('Relay listening'));
