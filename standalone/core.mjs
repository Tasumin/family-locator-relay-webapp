import {randomBytes,createHash,scrypt,timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';
const derive=promisify(scrypt);
export const digest=s=>createHash('sha256').update(s).digest('hex');
export const token=()=>randomBytes(32).toString('hex');
export const eq=(a,b)=>{const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y)};
export async function passwordHash(password,salt=randomBytes(16).toString('hex')){
  return salt+':'+(await derive(password,salt,64,{N:32768,r:8,p:1,maxmem:64*1024*1024})).toString('hex')
}
export async function checkPassword(password,stored){
  const expected=stored||'0'.repeat(32)+':'+ '0'.repeat(128);
  return eq(await passwordHash(password,expected.split(':')[0]),expected)
}
export class ApiError extends Error{constructor(status,message){super(message);this.status=status}}
export function name(v){if(typeof v!=='string'||!v.trim()||v.trim().length>80)throw new ApiError(400,'Name must contain 1–80 characters');return v.trim()}
export function email(v){if(typeof v!=='string'||v.length>254||!/^\S+@\S+\.\S+$/.test(v.trim()))throw new ApiError(400,'Invalid email');return v.trim().toLowerCase()}
export function password(v){if(typeof v!=='string'||v.length<12||v.length>128)throw new ApiError(400,'Password must contain 12–128 characters');return v}
export function uuid(v){if(typeof v!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v))throw new ApiError(400,'Invalid identifier');return v}
export function coordinate(v,min,max,label,optional=false){
 if(v==null&&optional)return null;
 if(typeof v!=='number'||!Number.isFinite(v)||v<min||v>max)throw new ApiError(400,'Invalid '+label);
 return v
}
export function point(p,now=Date.now()){
 if(!p||typeof p!=='object'||p._type!=='location')throw new ApiError(400,'Location payload required');
 if(!Number.isSafeInteger(p.tst)||p.tst*1000>now+300000||p.tst*1000<now-7*86400000)throw new ApiError(422,'Timestamp outside the accepted seven-day window');
 return {time:new Date(p.tst*1000),lat:coordinate(p.lat,-90,90,'latitude'),lon:coordinate(p.lon,-180,180,'longitude'),
 speed:coordinate(p.vel,0,1000,'speed',true),accuracy:coordinate(p.acc,0,100000,'accuracy',true),
 altitude:coordinate(p.alt,-12000,100000,'altitude',true),battery:p.batt==null?null:Number.isInteger(p.batt)?coordinate(p.batt,0,100,'battery'):null,
 heading:coordinate(p.cog,0,360,'heading',true)}
}
export function basic(header){
 const m=/^Basic ([A-Za-z0-9+/=]+)$/i.exec(header||'');
 if(!m)throw new ApiError(401,'Device authentication required');
 const s=Buffer.from(m[1],'base64').toString('utf8'),i=s.indexOf(':');
 if(i<0||! /^[a-f0-9]{64}$/.test(s.slice(i+1)))throw new ApiError(401,'Device authentication required');
 try{return {id:uuid(s.slice(0,i)),secret:s.slice(i+1)}}catch{throw new ApiError(401,'Device authentication required')}
}
