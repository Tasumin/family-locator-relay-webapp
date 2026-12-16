import {readFileSync,existsSync} from 'node:fs';
const line=readFileSync('.env','utf8').split(/\r?\n/).find(l=>l.startsWith('INSTALLATIONS='));
if(!line)throw Error('Missing INSTALLATIONS');
let val=line.slice(14);if(val.startsWith("'")&&val.endsWith("'"))val=val.slice(1,-1);
const ids=JSON.parse(val);
const routes=existsSync('.webhook-routes.json')?JSON.parse(readFileSync('.webhook-routes.json','utf8')):{};
if(!routes||typeof routes!=='object'||Array.isArray(routes))throw Error('Invalid webhook routes');
for(const [hook,id] of Object.entries(routes))if(!/^[A-Za-z0-9_-]{16,128}$/.test(hook)||typeof id!=='string'||!Object.hasOwn(ids,id))throw Error('Invalid webhook mapping');
console.log("WEBHOOK_ROUTES='"+JSON.stringify(routes)+"'");
