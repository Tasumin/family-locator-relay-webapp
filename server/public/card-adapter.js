/* Standalone adapter for the actual ClanRadar card. No generic Home Assistant API access. */
(() => {
 const host=()=>document.getElementById('dashboard');
 let card=null,snapshot=null,identity=null,signature='',generation=0;
 const iso=n=>Number.isFinite(n)?new Date(n*1000).toISOString():new Date(0).toISOString();
 function clear(){generation++;snapshot=null;identity=null;signature='';if(card){card.remove();card=null}host()?.replaceChildren()}
 function states(data){
  const out={};
  for(const m of data.members){
   if(typeof m.id!=='string'||!/^[a-zA-Z0-9_-]{1,80}$/.test(m.id))continue;
   const id='device_tracker.family_locator_'+m.id,located=m.lat!==null&&m.lon!==null;
   out[id]={entity_id:id,state:located?'not_home':'unknown',last_changed:iso(m.timestamp),last_updated:iso(m.timestamp),attributes:{
    friendly_name:m.name||m.id,member_id:m.id,source_type:'gps',latitude:m.lat,longitude:m.lon,gps_accuracy:m.accuracy,
    battery_level:m.battery,charging:m.charging,speed_mph:m.speed_kmh===null?null:m.speed_kmh*.621371,speed:m.speed_kmh===null?null:m.speed_kmh/3.6,
    heading:m.heading,status:m.status,motion:m.motion,since:m.since??null,quiet:m.quiet??null,mode:m.mode,connected:m.connected,platform:m.platform,last_seen:iso(m.timestamp),last_checked:m.checked?iso(m.checked):null,
    icon:m.kid?'mdi:human-child':'mdi:account'}};
  }
  return out;
 }
 function memberList(data){return data.members.map(m=>({id:m.id,name:m.name,tid:m.tid,kid:m.kid,connected:m.connected,mode:m.mode,platform:m.platform,source:m.source,source_kind:m.source_kind,status:m.status,motion:m.motion,since:m.since??null,quiet:m.quiet??null,checked:m.checked??null,last:{lat:m.lat,lon:m.lon,tst:m.timestamp,vel:m.speed_kmh,batt:m.battery,acc:m.accuracy}}))}
 async function callWS(msg){
  if(!snapshot)throw Error('Sign in required');
  if(msg.type==='frontend/get_user_data')return {value:{}};
  if(msg.type==='frontend/set_user_data')return {};
  if(msg.type==='family_locator/members')return {members:memberList(snapshot),now:Math.floor(Date.now()/1000),admin:false,me:{see:'all',history:snapshot.history?'all':'none',live:false},hidden:[],things:[],places:{},settings:{speeding_mph:snapshot.speeding_mph||70},my_phones:[],own_geocoder:false,own_roads:false,private_mode:snapshot.private_mode!==false};
  if(!snapshot.history||!snapshot.members.some(m=>m.id===msg.member))throw Error('This member is not shared for history');
  const kind=msg.type==='family_locator/track'?'track':msg.type==='family_locator/driving_report'?'driving':null;
  if(!kind)throw Error('This action is available in Home Assistant');
  const version=generation,query=new URLSearchParams({member:msg.member});
  for(const k of kind==='track'?['start','end']:['weeks'])if(msg[k]!=null)query.set(k,String(msg[k]));
  const r=await fetch((location.pathname.startsWith('/relay/')?'/relay/account/api/':'/account/api/')+kind+'?'+query,{cache:'no-store',headers:{'X-FL-Action':'1'}});
  const data=await r.json();
  if(version!==generation||!snapshot?.history||!snapshot.members.some(m=>m.id===msg.member))throw Error('Access changed');
  if(!r.ok)throw Error(data.error||'Request failed');
  return data;
 }
 function render(data,account){
  const sig=JSON.stringify([account,data.history,data.members.map(m=>m.id).sort()]);
  if(sig!==signature){clear();signature=sig;identity=account}
  snapshot=data;
  if(!card){if(!customElements.get('people-map-card'))throw Error('ClanRadar card could not load');card=document.createElement('people-map-card');card.setConfig({title:'ClanRadar',full_page:true,map_mode:'map',auto_zoom:true,on_person_tap:'trail',hours:24});host().append(card)}
  card.hass={states:states(data),user:{id:'household-viewer',is_admin:false,name:'Household viewer'},config:{components:['family_locator'],unit_system:{length:'mi'}},language:'en',locale:{language:'en'},entities:{},devices:{},services:{},callWS,callApi:async()=>{throw Error('This action is available in Home Assistant')},callService:async()=>{throw Error('This action is available in Home Assistant')}};
 }
 window.familyLocatorPortal={render,clear};
})();
