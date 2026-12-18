import test from 'node:test';
import assert from 'node:assert/strict';
import {basic,checkPassword,passwordHash,point,digest,token} from '../core.mjs';
const now=1700000000000, base={_type:'location',lat:39,lon:-79,tst:now/1000,vel:55,batt:70};
test('valid timestamps and optional fields',()=>{const p=point(base,now);assert.equal(p.time.getTime(),now);assert.equal(p.speed,55);assert.equal(p.altitude,null)});
test('invalid, stale and future location reports',()=>{for(const b of [{lat:91},{lon:-181},{vel:-1},{tst:now/1000-8*86400},{tst:now/1000+301},{lat:'39'}])assert.throws(()=>point({...base,...b},now))});
test('Basic device credential validation',()=>{const id='550e8400-e29b-41d4-a716-446655440000',secret=token();assert.deepEqual(basic('Basic '+Buffer.from(id+':'+secret).toString('base64')),{id,secret});assert.throws(()=>basic('Basic '+Buffer.from(id+':wrong').toString('base64')));assert.notEqual(digest(secret),secret)});
test('password verification',async()=>{const hash=await passwordHash('a long password');assert.equal(await checkPassword('a long password',hash),true);assert.equal(await checkPassword('another password',hash),false)});
