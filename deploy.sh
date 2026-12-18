#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
DIR="$(cd -- "$(dirname -- "$0")" && pwd)"
cd "$DIR"
if [[ $# == 0 ]]; then
  [[ "$(git branch --show-current)" == main ]] || { echo 'Switch to main first'; exit 1; }
  [[ -z "$(git status --porcelain --untracked-files=no)" ]] || { echo 'Tracked changes detected'; exit 1; }
  git pull --ff-only origin main
  exec bash "$DIR/deploy.sh" --apply
fi
[[ $# == 1 && "$1" == --apply ]] || exit 1
for cmd in git node npm curl systemctl install; do
  command -v "$cmd" >/dev/null || { echo "Missing dependency: $cmd (install Node.js 22 LTS and npm if missing)"; exit 1; }
done
node -e 'if (+process.versions.node.split(".")[0] < 22) process.exit(1)' || { echo 'Node.js 22 or newer required'; exit 1; }
SUDO=()
if [[ $EUID != 0 ]]; then SUDO=(sudo); sudo -v; fi
if [[ ! -f .env ]]; then
  node --input-type=module -e 'import {randomBytes} from "node:crypto"; import {writeFileSync} from "node:fs"; const t=randomBytes(32).toString("hex"),h=randomBytes(24).toString("hex"); writeFileSync(".env","INSTALLATIONS=\x27"+JSON.stringify({"local-test":t})+"\x27\nTUNNEL_TOKEN="+t+"\nHA_URL=http://192.168.1.150:8123\nALLOWED_HOOKS="+h+"\n",{flag:"wx",mode:0o600});'
fi
chmod 600 .env
if [[ ! -f .env.vps ]]; then printf 'RELAY_PORT=18080\n' > .env.vps; fi
chmod 600 .env.vps
PORT="$(sed -n 's/^RELAY_PORT=//p' .env.vps)"
[[ "$PORT" =~ ^[0-9]{4,5}$ ]] && (( 10#$PORT > 1024 && 10#$PORT < 65536 )) || { echo 'Invalid RELAY_PORT'; exit 1; }
# Optional per-phone webhook upload limit; old installations default automatically.
PHONE_RATE_LIMIT="$(sed -n 's/^RELAY_PHONE_RATE_LIMIT=//p' .env.vps)"
PHONE_RATE_LIMIT="${PHONE_RATE_LIMIT:-1200}"
[[ "$PHONE_RATE_LIMIT" =~ ^[0-9]{1,5}$ ]] && (( 10#$PHONE_RATE_LIMIT >= 1 && 10#$PHONE_RATE_LIMIT <= 12000 )) || { echo 'Invalid RELAY_PHONE_RATE_LIMIT (expected 1-12000)'; exit 1; }
# Opt-in encryption enforcement for registered phone webhooks.
REQUIRE_PHONE_ENCRYPTION="$(sed -n 's/^RELAY_REQUIRE_PHONE_ENCRYPTION=//p' .env.vps)"
REQUIRE_PHONE_ENCRYPTION="${REQUIRE_PHONE_ENCRYPTION:-0}"
[[ "$REQUIRE_PHONE_ENCRYPTION" =~ ^[01]$ ]] || { echo 'Invalid RELAY_REQUIRE_PHONE_ENCRYPTION (expected 0 or 1)'; exit 1; }
# Build and test as the invoking account, not as the service user.
(cd server; if [[ -f package-lock.json ]]; then npm ci --include=dev; else npm install --include=dev --no-package-lock; fi; npm test; npm prune --omit=dev --no-package-lock)
# Install runtime separately from the checkout. systemd runs with a dynamic unprivileged user.
"${SUDO[@]}" install -d -m 755 /opt/family-relay
"${SUDO[@]}" cp -a server/dist server/public server/node_modules server/package.json /opt/family-relay/
"${SUDO[@]}" chmod -R a+rX /opt/family-relay
"${SUDO[@]}" install -d -m 700 /etc/family-relay
# Parse only the installation JSON, without sourcing shell commands from .env.
node --input-type=module -e 'import {readFileSync} from "node:fs"; const line=readFileSync(".env","utf8").split(/\r?\n/).find(l=>l.startsWith("INSTALLATIONS=")); if(!line)throw Error("Missing INSTALLATIONS"); let v=line.slice(14); if(v.startsWith("\x27")&&v.endsWith("\x27"))v=v.slice(1,-1); const o=JSON.parse(v); for(const [k,t] of Object.entries(o))if(!/^[A-Za-z0-9_-]{1,80}$/.test(k)||typeof t!=="string"||!/^[A-Za-z0-9_-]{32,}$/.test(t))throw Error("Invalid installation credential"); console.log("INSTALLATIONS=\x27"+JSON.stringify(o)+"\x27");' > .relay-runtime.tmp
trap 'rm -f .relay-runtime.tmp' EXIT
node deploy/webhook-env.mjs >> .relay-runtime.tmp
printf 'PORT=%s\nHOST=127.0.0.1\nRELAY_PHONE_RATE_LIMIT=%s\nRELAY_REQUIRE_PHONE_ENCRYPTION=%s\n' "$PORT" "$PHONE_RATE_LIMIT" "$REQUIRE_PHONE_ENCRYPTION" >> .relay-runtime.tmp
"${SUDO[@]}" install -m 600 .relay-runtime.tmp /etc/family-relay/runtime.env
NODE="$(command -v node)"
# Require system-wide executable: dynamic service user cannot access private nvm directories.
case "$NODE" in /usr/bin/*|/usr/local/bin/*|/opt/*) ;; *) echo 'Use a system-wide Node.js installation, not a private nvm directory'; exit 1;; esac
sed "s|@NODE@|$NODE|g" deploy/family-relay.service | "${SUDO[@]}" tee /etc/systemd/system/family-relay.service >/dev/null
"${SUDO[@]}" systemctl daemon-reload
"${SUDO[@]}" systemctl enable family-relay.service
"${SUDO[@]}" systemctl restart family-relay.service
for ((i=0;i<25;i++)); do
  if curl -fsS --max-time 2 "http://127.0.0.1:$PORT/health"; then
    printf '\nDeployment healthy. Commit: %s\n' "$(git rev-parse --short HEAD)"
    mkdir -p "$HOME/.local/bin"
    printf '#!/usr/bin/env bash\nexec bash %q\n' "$DIR/deploy.sh" > "$HOME/.local/bin/frdeploy"
    chmod 700 "$HOME/.local/bin/frdeploy"
    echo "Update: $HOME/.local/bin/frdeploy"
    echo "Private dashboard: SSH forward port $PORT. Existing Caddy unchanged."
    exit 0
  fi
  sleep 2
done
echo 'Health check failed; automatic rollback not implemented' >&2
"${SUDO[@]}" journalctl -u family-relay -n 30 --no-pager
exit 1
