import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

test('browser adapter preserves permitted member status and privacy, but not private HA resources',async()=>{
 let card;
 const host={replaceChildren(){},append(){}};
 const context={window:{},location:{pathname:'/account'},document:{getElementById:()=>host,createElement(){return card={setConfig(){},remove(){}}}},customElements:{get:()=>true}};
 runInNewContext(readFileSync(new URL('../public/card-adapter.js',import.meta.url),'utf8'),context);
 const member={id:'a',name:'Test',lat:10,lon:20,timestamp:1700000000,since:1699999999,quiet:'phone_dead',checked:1700000001,speed_kmh:60};
 const snapshot={members:[member],history:false,private_mode:false,own_geocoder:true,own_roads:true,person_homes:{a:'secret'},speeding_mph:65};
 context.window.familyLocatorPortal.render(snapshot,'household');
 const hass=card.hass,attrs=hass.states['device_tracker.family_locator_a'].attributes;
 assert.equal(attrs.since,member.since);assert.equal(attrs.quiet,member.quiet);
 const r=await hass.callWS({type:'family_locator/members'});
 assert.equal(r.private_mode,false);assert.equal(r.own_geocoder,false);assert.equal(r.own_roads,false);
 assert.equal(r.members[0].quiet,member.quiet);assert.equal(r.members[0].since,member.since);assert.equal(r.members[0].checked,member.checked);
 assert.equal(r.members[0].last.vel,60);assert.equal(r.settings.speeding_mph,65);
 assert.equal(r.admin,false);assert.equal(r.person_homes,undefined);
 await assert.rejects(hass.callWS({type:'family_locator/track',member:'a'}));
 await assert.rejects(hass.callService());
 context.window.familyLocatorPortal.render({members:[member],history:false},'household');
 const legacy=await card.hass.callWS({type:'family_locator/members'});
 assert.equal(legacy.private_mode,true);
});
