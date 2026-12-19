import test from 'node:test';
import assert from 'node:assert/strict';
import {summarizeTrip} from '../trips.mjs';
test('trip statistics retain maximum and minimum from raw points',()=>{
 const points=Array.from({length:13},(_,i)=>({observed_at:new Date(i*5000),lat:39,lon:-79+i*0.0001,accuracy_m:5,speed_kmh:i===4?95:i===6?0:40,altitude_m:100+i}));
 const s=summarizeTrip(points);assert.equal(s.sample_count,13);assert.equal(s.speed_min_kmh,0);assert.equal(s.speed_max_kmh,95);assert.equal(s.elapsed_seconds,60);assert.equal(s.altitude_min_m,100);assert.equal(s.altitude_max_m,112);assert.ok(s.distance_m>0);assert.ok(s.route.length<13);assert.ok(s.route.some(p=>p[2]===points[4].observed_at.toISOString()));
});
test('large gaps do not invent distance',()=>{assert.equal(summarizeTrip([{observed_at:new Date(0),lat:39,lon:-79},{observed_at:new Date(600000),lat:40,lon:-79}]).distance_m,0)});
