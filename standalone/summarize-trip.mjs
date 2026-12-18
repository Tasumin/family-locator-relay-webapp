// Operator-only pilot utility; no automatic segmentation or raw deletion.
import pg from 'pg';
import {uuid} from './core.mjs';
import {summarizeTrip} from './trips.mjs';
const [device,from,to]=process.argv.slice(2);
if(!process.env.DATABASE_URL||!device||!from||!to)throw Error('Usage: DATABASE_URL=… node summarize-trip.mjs DEVICE_UUID START_ISO END_ISO');
uuid(device);
const start=new Date(from),end=new Date(to);
if(!Number.isFinite(+start)||!Number.isFinite(+end)||start>=end||end>Date.now())throw Error('Invalid completed trip interval');
const pool=new pg.Pool({connectionString:process.env.DATABASE_URL});
try{
 const rows=(await pool.query('SELECT observed_at,lat,lon,speed_kmh,accuracy_m,altitude_m FROM location_raw WHERE device_id=$1 AND observed_at BETWEEN $2 AND $3 ORDER BY observed_at LIMIT 50001',[device,start,end])).rows;
 const s=summarizeTrip(rows);
 const vals=[device,s.started_at,s.ended_at,s.distance_m,s.elapsed_seconds,s.moving_seconds,s.speed_min_kmh,s.speed_max_kmh,s.avg_moving_kmh,s.avg_trip_kmh,s.altitude_min_m,s.altitude_max_m,s.altitude_avg_m,s.sample_count,JSON.stringify(s.route)];
 const result=await pool.query('INSERT INTO trips(device_id,started_at,ended_at,distance_m,elapsed_seconds,moving_seconds,speed_min_kmh,speed_max_kmh,avg_moving_kmh,avg_trip_kmh,altitude_min_m,altitude_max_m,altitude_avg_m,sample_count,route) VALUES('+vals.map((_,i)=>'$'+(i+1)).join(',')+') ON CONFLICT(device_id,started_at) DO UPDATE SET ended_at=EXCLUDED.ended_at,distance_m=EXCLUDED.distance_m,elapsed_seconds=EXCLUDED.elapsed_seconds,moving_seconds=EXCLUDED.moving_seconds,speed_min_kmh=EXCLUDED.speed_min_kmh,speed_max_kmh=EXCLUDED.speed_max_kmh,avg_moving_kmh=EXCLUDED.avg_moving_kmh,avg_trip_kmh=EXCLUDED.avg_trip_kmh,altitude_min_m=EXCLUDED.altitude_min_m,altitude_max_m=EXCLUDED.altitude_max_m,altitude_avg_m=EXCLUDED.altitude_avg_m,sample_count=EXCLUDED.sample_count,route=EXCLUDED.route RETURNING id',vals);
 console.log('Trip summary saved:',result.rows[0].id)
}finally{await pool.end()}
