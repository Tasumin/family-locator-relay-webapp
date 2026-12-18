// Compute summaries from the full-resolution points before dropping any raw chunks.
// Input is one already-delimited completed trip; segmentation/finalization is a separate job.
const rad=x=>x*Math.PI/180;
export function distance(a,b){
 const lat=rad(b.lat-a.lat),lon=rad(b.lon-a.lon);
 const h=Math.sin(lat/2)**2+Math.cos(rad(a.lat))*Math.cos(rad(b.lat))*Math.sin(lon/2)**2;
 return 6371000*2*Math.asin(Math.sqrt(Math.min(1,Math.max(0,h))))
}
const metric=(arr,field)=>{const v=arr.map(p=>p[field]).filter(Number.isFinite);return v.length?{min:Math.min(...v),max:Math.max(...v),avg:v.reduce((a,b)=>a+b,0)/v.length}:{min:null,max:null,avg:null}};
export function summarizeTrip(input){
 if(!Array.isArray(input)||input.length<2||input.length>50000)throw Error('Trip requires 2–50,000 points');
 const points=input.map(p=>({...p,t:new Date(p.observed_at).getTime()})).sort((a,b)=>a.t-b.t);
 if(points.some(p=>!Number.isFinite(p.t)||!Number.isFinite(p.lat)||!Number.isFinite(p.lon)))throw Error('Invalid trip points');
 const elapsed=(points.at(-1).t-points[0].t)/1000;if(elapsed<=0)throw Error('Invalid trip duration');
 let distanceM=0,movingSeconds=0,movingM=0;
 for(let i=1;i<points.length;i++){
   const a=points[i-1],b=points[i],dt=(b.t-a.t)/1000,d=distance(a,b);
   // Gaps larger than 2 minutes and low-quality fixes are left unestimated.
   if(dt<=0||dt>120||(a.accuracy_m??0)>100||(b.accuracy_m??0)>100||d/dt>100)continue;
   distanceM+=d;if((a.speed_kmh??d/dt*3.6)>=5||(b.speed_kmh??d/dt*3.6)>=5){movingSeconds+=dt;movingM+=d}
 }
 const speed=metric(points,'speed_kmh'),alt=metric(points,'altitude_m');
 // Keep start/end, one original point per 30 seconds, and sampled speed extrema.
 // This is a preview route, not map matching; later use topology-aware simplification.
 const retained=new Set([0,points.length-1]);
 if(speed.min!==null)retained.add(points.findIndex(p=>p.speed_kmh===speed.min));
 if(speed.max!==null)retained.add(points.findIndex(p=>p.speed_kmh===speed.max));
 let last=points[0].t;
 for(let i=1;i<points.length-1;i++)if(points[i].t-last>=30000){retained.add(i);last=points[i].t}
 return {started_at:new Date(points[0].t),ended_at:new Date(points.at(-1).t),distance_m:distanceM,elapsed_seconds:elapsed,moving_seconds:movingSeconds,speed_min_kmh:speed.min,speed_max_kmh:speed.max,avg_moving_kmh:movingSeconds?movingM/movingSeconds*3.6:null,avg_trip_kmh:distanceM/elapsed*3.6,altitude_min_m:alt.min,altitude_max_m:alt.max,altitude_avg_m:alt.avg,sample_count:points.length,route:[...retained].sort((a,b)=>a-b).map(i=>[points[i].lon,points[i].lat,new Date(points[i].t).toISOString()])}
}
