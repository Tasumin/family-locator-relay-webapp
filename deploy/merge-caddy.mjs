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
let output=original.slice(0,from)+updated+original.slice(closing.index);
const clanBegin='# BEGIN CLANRADAR MANAGED SITE',clanEnd='# END CLANRADAR MANAGED SITE';
const clanSite=[
 clanBegin,
 'www.clanradar.net {',
 '    redir https://clanradar.net{uri} 308',
 '}',
 'clanradar.net {',
 '    @privatePaths path /admin /admin/* /account /account/* /relay /relay/* /api/webhook /api/webhook/*',
 '    log_skip @privatePaths',
 '    handle /admin {',
 '        basic_auth {',
 '            admin '+hash,
 '        }',
 '        reverse_proxy 127.0.0.1:'+port,
 '    }',
 '    handle /admin/* {',
 '        basic_auth {',
 '            admin '+hash,
 '        }',
 '        reverse_proxy 127.0.0.1:'+port,
 '    }',
 '    handle /account {',
 enabled?'        reverse_proxy 127.0.0.1:'+port:'        respond 403',
 '    }',
 '    handle /account/* {',
 enabled?'        reverse_proxy 127.0.0.1:'+port:'        respond 403',
 '    }',
 '    handle /relay/admin {',
 '        redir /admin 308',
 '    }',
 '    handle /relay/admin/* {',
 '        uri strip_prefix /relay',
 '        redir {uri} 308',
 '    }',
 '    handle /relay/account {',
 '        redir /account 308',
 '    }',
 '    handle /relay/account/* {',
 '        uri strip_prefix /relay',
 '        redir {uri} 308',
 '    }',
 '    handle /api/webhook/* {',
 enabled?'        reverse_proxy 127.0.0.1:'+port:'        respond 403',
 '    }',
 '    handle /relay/v1/connect/* {',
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
 '        redir /account 302',
 '    }',
 '    handle / {',
 '        reverse_proxy 127.0.0.1:'+port,
 '    }',
 '    handle {',
 '        respond 404',
 '    }',
 '}',
 clanEnd
].filter(Boolean).join('\n');
const ci=output.indexOf(clanBegin),cj=output.indexOf(clanEnd);
if(ci>=0||cj>=0){
 if(ci<0||cj<ci||output.indexOf(clanBegin,ci+1)>=0||output.indexOf(clanEnd,cj+1)>=0)throw Error('Invalid ClanRadar managed markers');
 const outside=output.slice(0,ci)+output.slice(cj+clanEnd.length);
 if(/^\s*(?:[^\n#]*\s)?(?:www\.)?clanradar\.net(?:[\s,:{]|$)/m.test(outside))throw Error('Existing unmanaged ClanRadar configuration; refusing automatic edit');
 output=output.slice(0,ci)+clanSite+output.slice(cj+clanEnd.length);
}else{
 if(/^[^\n#]*\bclanradar\.net\b[^\n]*\{/m.test(output))throw Error('Existing unmanaged ClanRadar site; refusing automatic edit');
 output=output.trimEnd()+'\n\n'+clanSite+'\n';
}
writeFileSync(dest,output);
