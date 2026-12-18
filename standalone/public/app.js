const $=id=>document.getElementById(id);
let selected=null;
function status(s){$('status').textContent=s}
async function api(path,data){const r=await fetch('api/'+path,{method:data===undefined?'GET':'POST',credentials:'same-origin',headers:data===undefined?{}:{'Content-Type':'application/json','X-CR-Action':'1'},body:data===undefined?undefined:JSON.stringify(data)});const j=await r.json();if(!r.ok)throw Error(j.error||'Request failed');return j}
function wrap(fn){return async()=>{try{status('');await fn()}catch(e){status(e.message)}}}
function form(id,fn){$(id).addEventListener('submit',async e=>{e.preventDefault();const data=Object.fromEntries(new FormData(e.currentTarget));await wrap(()=>fn(data))()})}
function action(label,fn){const b=document.createElement('button');b.type='button';b.textContent=label;b.addEventListener('click',wrap(fn));return b}
function item(parent,title,details){const d=document.createElement('div');d.className='item';const b=document.createElement('strong');b.textContent=title;d.append(b);if(details){const p=document.createElement('p');p.textContent=details;d.append(p)}parent.append(d);return d}
function showSecret(title,value){const target=$('credentials');target.replaceChildren();target.hidden=false;item(target,title,'Copy now; this secret cannot be retrieved again. Never share it publicly.');const p=document.createElement('pre');p.textContent=value;target.append(p)}
async function circles(){const {circles}=await api('circles');$('circles').replaceChildren();for(const c of circles){
 const d=item($('circles'),c.household+' · '+c.name,c.sharing?'Sharing enabled':'Not sharing your locations');d.append(action('View',async()=>{selected=c.id;$('selected').textContent=c.household+' · '+c.name;$('refresh').hidden=false;await locations()}));
 d.append(action(c.sharing?'Stop sharing':'Share my locations',async()=>{await api('sharing',{circle:c.id,enabled:!c.sharing});await circles();await locations()}));
 if(c.owner)d.append(action('Invite member',async()=>{const v=await api('invite',{circle:c.id});showSecret('24-hour circle invitation',v.code)}));
 else d.append(action('Leave circle',async()=>{await api('leave',{circle:c.id});if(selected===c.id){selected=null;$('locations').replaceChildren();$('selected').textContent='Select a circle';$('refresh').hidden=true}await circles()}));
}}
async function locations(){if(!selected)return;const {locations}=await api('locations?circle='+encodeURIComponent(selected));$('locations').replaceChildren();if(!locations.length)item($('locations'),'No shared devices','Members need to register a phone and enable sharing.');for(const l of locations)item($('locations'),l.display_name+' · '+l.device_name,l.observed_at?new Date(l.observed_at).toLocaleString()+' • '+Number(l.lat).toFixed(5)+', '+Number(l.lon).toFixed(5)+(l.battery==null?'':' • battery '+l.battery+'%'):'Awaiting first location')}
async function devices(){const {devices}=await api('devices');$('devices').replaceChildren();for(const d of devices){const e=item($('devices'),d.name,d.enabled?'Enabled':'Revoked');if(d.enabled)e.append(action('Revoke',async()=>{await api('revoke',{device:d.id});await devices();await locations()}))}}
async function dashboard(){const u=await api('me');$('auth').hidden=true;$('dashboard').hidden=false;$('logout').hidden=false;$('welcome').textContent='Welcome, '+u.display_name;await Promise.all([circles(),devices()])}
form('login',async d=>{await api('login',d);$('login').reset();await dashboard()});
form('register',async d=>{await api('register',{...d,consent:d.consent==='on'});$('register').reset();await dashboard()});
form('create',async d=>{await api('households',d);$('create').reset();await circles()});
form('join',async d=>{await api('join',d);$('join').reset();await circles()});
form('device',async d=>{const x=await api('devices',d);$('device').reset();showSecret('OwnTracks HTTP settings','Mode: HTTP\nURL: '+x.url+'\nUsername: '+x.username+'\nPassword: '+x.password+'\nDisable OwnTracks payload encryption for synthetic pilot data only.');await devices()});
$('refresh').onclick=wrap(locations);$('logout').onclick=wrap(async()=>{await api('logout',{});location.reload()});
dashboard().catch(()=>{});
