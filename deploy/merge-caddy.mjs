import {readFileSync,writeFileSync} from 'node:fs';
const [source,dest]=process.argv.slice(2);
const hash=process.env.HASH||'',port=process.env.PORT||'',enabled=process.env.ENABLE_RELAY==='1';
if(!/^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(hash))throw Error('Expected a Caddy bcrypt hash');
if(!/^\d{4,5}$/.test(port)||+port<=1024||+port>=65536)throw Error('Invalid port');
const original=readFileSync(source,'utf8');
const start=/^trailvyu\.com,\s*www\.trailvyu\.com\s*\{\s*$/gm;
const matches=[...original.matchAll(start)];
if(matches.length!==1)throw Error('Expected exactly one trailvyu.com, www.trailvyu.com site block');
const from=matches[0].index+matches[0][0].length;
const end=/^\}/gm;end.lastIndex=from;
const closing=end.exec(original);
if(!closing)throw Error('Expected unindented site closing brace');
const body=original.slice(from,closing.index);
const begin='    # BEGIN FAMILY RELAY MANAGED',finish='    # END FAMILY RELAY MANAGED';
const block=[
begin,
'    @familyRelayPaths path /relay /relay/* /api/webhook /api/webhook/*',
'    log_skip @familyRelayPaths',
'    handle /relay/admin {',
'        basic_auth {',
'            admin '+hash,
'        }',
'        reverse_proxy 127.0.0.1:'+port,
'    }',
'    handle /relay/admin/* {',
'        basic_auth {',
'            admin '+hash,
'        }',
'        reverse_proxy 127.0.0.1:'+port,
'    }',
'    handle /api/webhook/* {',
enabled?'        reverse_proxy 127.0.0.1:'+port:'        respond 403',
'    }',
'    handle /relay/v1/connect/* {',
enabled?'        reverse_proxy 127.0.0.1:'+port:'        respond 403',
'    }',
'    handle /relay/account {',
enabled?'        reverse_proxy 127.0.0.1:'+port:'        respond 403',
'    }',
'    handle /relay/account/* {',
enabled?'        reverse_proxy 127.0.0.1:'+port:'        respond 403',
'    }',
'    handle /relay/v1/households {',
enabled?'        reverse_proxy 127.0.0.1:'+port:'        respond 403',
'    }',
'    handle /relay/v1/pair {',
enabled?'        reverse_proxy 127.0.0.1:'+port:'        respond 403',
'    }',
'    handle /relay/* {',
'        respond 403',
'    }',
'    handle /relay {',
'        redir /relay/admin 302',
'    }',
'    handle {',
'        reverse_proxy 127.0.0.1:3000',
'    }',
finish
].join('\n');
let updated;
if(body.includes(begin)||body.includes(finish)){
 const i=body.indexOf(begin),j=body.indexOf(finish);
 if(i<0||j<i||body.indexOf(begin,i+1)>=0||body.indexOf(finish,j+1)>=0)throw Error('Invalid managed markers');
 updated=body.slice(0,i)+block+body.slice(j+finish.length);
}else{
 const proxy=/^[ \t]+reverse_proxy 127\.0\.0\.1:3000[ \t]*$/gm;
 if([...body.matchAll(proxy)].length!==1||/\/relay\b|^\s*(handle|route|import)\b/m.test(body))throw Error('Unexpected existing routing; refusing automatic edit');
 updated=body.replace(proxy,()=>block);
}
writeFileSync(dest,original.slice(0,from)+updated+original.slice(closing.index));
