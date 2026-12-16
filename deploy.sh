#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
DIR="$(cd -- "$(dirname -- "$0")" && pwd)"
cd "$DIR"
for cmd in git docker python3 curl; do
  command -v "$cmd" >/dev/null || { echo "Missing dependency: $cmd"; exit 1; }
done
docker compose version >/dev/null
docker info >/dev/null
if [[ "$#" == 0 ]]; then
  [[ "$(git branch --show-current)" == main ]] || { echo 'Switch to main first'; exit 1; }
  [[ -z "$(git status --porcelain --untracked-files=no)" ]] || { echo 'Tracked local changes detected; commit or stash first'; exit 1; }
  git pull --ff-only origin main
  exec bash "$DIR/deploy.sh" --apply
fi
[[ "$#" == 1 && "$1" == --apply ]] || { echo 'Usage: bash deploy.sh'; exit 1; }
if [[ ! -f .env ]]; then python3 setup.py; fi
chmod 600 .env
if [[ ! -f .env.vps ]]; then
  printf 'RELAY_PORT=%s\n' "${RELAY_PORT:-18080}" > .env.vps
fi
chmod 600 .env.vps
PORT="$(sed -n 's/^RELAY_PORT=//p' .env.vps)"
[[ "$PORT" =~ ^[0-9]{4,5}$ ]] && (( 10#$PORT > 1024 && 10#$PORT < 65536 )) || { echo 'Invalid RELAY_PORT in .env.vps'; exit 1; }
export RELAY_PORT="$PORT"
DC=(docker compose -p family-relay-vps -f compose.vps.yaml)
"${DC[@]}" config --quiet
"${DC[@]}" build relay
"${DC[@]}" up -d --no-build
for ((i=0;i<30;i++)); do
  if curl -fsS --max-time 2 "http://127.0.0.1:$PORT/health"; then
    printf '\nDeployment healthy. Commit: %s\n' "$(git rev-parse --short HEAD)"
    mkdir -p "$HOME/.local/bin"
    printf '#!/usr/bin/env bash\nexec bash %q\n' "$DIR/deploy.sh" > "$HOME/.local/bin/frdeploy"
    chmod 700 "$HOME/.local/bin/frdeploy"
    printf 'Update: %s/.local/bin/frdeploy\n' "$HOME"
    printf 'Dashboard via SSH: ssh -N -L %s:127.0.0.1:%s USER@VPS_IP\n' "$PORT" "$PORT"
    echo 'Public access disabled; no home agent deployed here.'
    exit 0
  fi
  sleep 2
done
echo 'Health check failed. Inspect logs; automatic rollback is not implemented.' >&2
"${DC[@]}" logs --tail=50 relay caddy
exit 1
