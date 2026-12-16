#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
cd "$(dirname "$0")/.."
[[ $# == 1 ]] || { echo 'Usage: bash deploy/register-webhook.sh INSTALLATION_ID'; exit 1; }
read -r -s -p 'Paste the Family Locator webhook ID, URL, or JSON line: ' HOOK
echo
printf '%s' "$HOOK" | node --input-type=module -e '
import {readFileSync,writeFileSync,existsSync,renameSync} from "node:fs";
const id=process.argv[1];let hook=readFileSync(0,"utf8").trim();
const match=hook.match(/https:\/\/(?:trailvyu\.com|www\.trailvyu\.com)\/api\/webhook\/([A-Za-z0-9_-]{16,128})(?=[?#\s)\]"<>]|$)/);
if(match)hook=match[1];
else {const json=hook.match(/^"webhook_id"\s*:\s*"([A-Za-z0-9_-]+)"\s*,?$/);if(json)hook=json[1];else hook=hook.replace(/^"|"[,]?$|,$/g,"");}
if(!/^[A-Za-z0-9_-]{16,128}$/.test(hook)||!/^[A-Za-z0-9_-]{1,80}$/.test(id))throw Error("Invalid webhook format: use the raw ID, a TrailVyu webhook URL, or a webhook_id JSON line");
const line=readFileSync(".env","utf8").split(/\r?\n/).find(l=>l.startsWith("INSTALLATIONS="));
let val=line.slice(14);if(val.startsWith("\x27")&&val.endsWith("\x27"))val=val.slice(1,-1);
if(!Object.hasOwn(JSON.parse(val),id))throw Error("Unknown installation");
const path=".webhook-routes.json",routes=existsSync(path)?JSON.parse(readFileSync(path,"utf8")):{};
if(Object.hasOwn(routes,hook)&&routes[hook]!==id)throw Error("Webhook already belongs to another installation");
routes[hook]=id;writeFileSync(path+".tmp",JSON.stringify(routes,null,2)+"\n",{mode:0o600,flag:"wx"});renameSync(path+".tmp",path);
console.log("Webhook mapped. Add the same ID to the home agent ALLOWED_HOOKS and run frdeploy.");
' "$1"
unset HOOK
