#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
[[ $EUID == 0 ]] || { echo 'Run with sudo or as root'; exit 1; }
DIR="$(cd -- "$(dirname -- "$0")/.." && pwd)"
CFG=/etc/caddy/Caddyfile
ENABLE_RELAY=0
if [[ $# == 1 && "$1" == --enable-relay ]]; then ENABLE_RELAY=1; elif [[ $# != 0 ]]; then echo 'Usage: configure-caddy.sh [--enable-relay]'; exit 1; fi
export ENABLE_RELAY
for cmd in caddy node curl systemctl flock; do command -v "$cmd" >/dev/null || { echo "Missing $cmd"; exit 1; }; done
[[ -f "$CFG" && ! -L "$CFG" ]] || { echo 'Expected regular Caddyfile'; exit 1; }
exec 9>/run/lock/family-relay-caddy.lock
flock -n 9 || { echo 'Another relay Caddy configuration is in progress'; exit 1; }
PORT="$(sed -n 's/^RELAY_PORT=//p' "$DIR/.env.vps")"
[[ "$PORT" =~ ^[0-9]{4,5}$ ]] && ((10#$PORT > 1024 && 10#$PORT < 65536)) || { echo 'Invalid RELAY_PORT'; exit 1; }
curl -fsS --max-time 3 "http://127.0.0.1:$PORT/health" >/dev/null
echo 'Generate an administrator password hash with caddy hash-password in another terminal, then paste only the hash here.'
read -r -s -p 'Caddy bcrypt hash: ' HASH; echo
export HASH PORT
candidate="$(mktemp /etc/caddy/.family-relay-candidate.XXXXXX)"
trap 'rm -f "$candidate"; unset HASH' EXIT
node "$DIR/deploy/merge-caddy.mjs" "$CFG" "$candidate"
unset HASH
chmod --reference="$CFG" "$candidate"
chown --reference="$CFG" "$candidate"
caddy validate --config "$candidate" --adapter caddyfile
install -d -m 700 /etc/family-relay/caddy-backups
backup="$(mktemp /etc/family-relay/caddy-backups/Caddyfile.XXXXXX)"
cp "$CFG" "$backup"
mv -f "$candidate" "$CFG"
if ! systemctl reload caddy; then
  echo 'Caddy reload failed; restoring backup' >&2
  restore="$(mktemp /etc/caddy/.family-relay-restore.XXXXXX)"
  cp "$backup" "$restore"
  chmod 644 "$restore"
  mv -f "$restore" "$CFG"
  systemctl reload caddy || echo 'Restored file; reload needs manual attention' >&2
  exit 1
fi
echo "Caddy configured. Backup: $backup"
echo 'Admin: https://trailvyu.com/relay/admin or https://clanradar.net/admin (username admin)'
echo 'Household portal: https://clanradar.net/account'
if [[ "$ENABLE_RELAY" == 1 ]]; then echo 'Native webhook and tunnel paths enabled for registered installations (pilot).'; else echo 'Public tunnel and webhook paths remain blocked.'; fi
