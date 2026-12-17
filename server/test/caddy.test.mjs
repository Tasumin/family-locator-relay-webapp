import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
test('Caddy dual domain merge is idempotent and preserves TrailVyu routing',()=>{
 const dir=mkdtempSync(join(tmpdir(),'caddy-merge-'));
 try{
 const a=join(dir,'a'),b=join(dir,'b');
 writeFileSync(a,'trailvyu.com, www.trailvyu.com {\n    reverse_proxy 127.0.0.1:3000\n}\n');
 const env={...process.env,HASH:'$2a$12$'+'a'.repeat(53),PORT:'18080',ENABLE_RELAY:'1'};
 const run=(src,dst)=>execFileSync(process.execPath,['../deploy/merge-caddy.mjs',src,dst],{env});
 run(a,b);const out=readFileSync(b,'utf8');run(b,a);assert.equal(readFileSync(a,'utf8'),out);
 assert.ok(out.includes('clanradar.net {'));assert.ok(out.includes('redir /account 302'));assert.equal(out.match(/reverse_proxy 127\.0\.0\.1:3000/g).length,1);
 assert.ok(out.includes('handle / {\n        reverse_proxy 127.0.0.1:18080\n    }'));assert.ok(out.includes('handle /admin/* {'));assert.ok(out.includes('handle /account/* {'));assert.equal(out.match(/basic_auth \{/g).length,4);
 }finally{rmSync(dir,{recursive:true,force:true})}
});
