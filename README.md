# Family Locator Relay Webapp

Local-only prototype: Node.js / TypeScript relay, WebSocket transport (ws), Caddy, standalone Python Home Assistant agent and a read-only HTML administration dashboard. Original Family Locator repository is unchanged.

## Run locally on Windows

Install Git, Docker Desktop (Linux containers) and Python 3. Clone the repository, then:

```powershell
python setup.py
notepad .env
docker compose up -d --build
docker compose logs client
Invoke-RestMethod http://localhost:8080/health
```

Set HA_URL in .env to your VM's actual LAN IP and port 8123 before starting. If upgrading an existing checkout, retain .env and run git pull then docker compose up -d --build --force-recreate.

Dashboard: http://localhost:8080/admin. Health: http://localhost:8080/health. Caddy binds to Windows loopback only. Dashboard has no authentication and MUST NOT be publicly exposed. It displays installation IDs, connectivity, pending requests and process counters, never GPS or webhook secrets.

## Test with Home Assistant

Create a webhook-triggered automation using the ALLOWED_HOOKS value from .env; allow POST, keep local-only enabled, add a persistent notification action and save. Then:

```powershell
$hook = ((Get-Content .env | Where-Object { $_ -like 'ALLOWED_HOOKS=*' }) -split '=',2)[1]
Invoke-WebRequest -Method Post -Uri "http://localhost:8080/local-test/api/webhook/$hook" -ContentType 'application/json' -Body '{"test":true}'
```

Expected HTTP 200 and HA notification. The agent allowlist is mandatory; only explicitly configured webhooks can be forwarded. No public phone enrollment yet. Use synthetic data only.

## Development tests

With Node 22 installed, cd server, npm install, npm test. Tests use a simulated tunnel peer. Docker and real HA/OwnTracks are separate integration tests. No runtime validation claimed for this commit.

## Limitations

Static installation credentials in environment, in-memory status, no SQLite or registration UI yet. Dashboard uses native HTML/JS rather than React to minimize local dependencies. HTTP/WS only; no production deployment. Add TLS, authenticated administration, registration and rotation, abuse/rate limits, replay protection, dependency lockfile and security testing before exposing any route publicly. No location persistence or payload logging by design. Existing Python setup helper and agent remain. The original Python relay is available in Git history.

## VPS install and updates (private mode)

Authenticate Git on the VPS for this private repo, then run:

```bash
git clone https://github.com/Tasumin/family-locator-relay-webapp.git
cd family-locator-relay-webapp
bash deploy.sh
```

Subsequent updates: `~/.local/bin/frdeploy` (or `frdeploy` when ~/.local/bin is on PATH). It pulls main fast-forward only, runs the updated deployment script, rebuilds the relay, starts Compose and checks health. Existing `.env` and `.env.vps` are retained. Change RELAY_PORT in `.env.vps` if needed. Default 18080. Existing system Caddy is untouched; dedicated Caddy binds to loopback. No agent on VPS. No automatic rollback; failed health check exits nonzero. Access dashboard through `ssh -N -L 18080:127.0.0.1:18080 USER@VPS_IP`. Do not expose the unauthenticated dashboard publicly.

## Planned public endpoint

Production hostname: `relay.trailvyu.com`. Create a DNS A record named `relay` in the trailvyu.com zone pointing to the VPS public IPv4 address. See `deploy/Caddyfile.public.example` for a host-based Caddy configuration example. For Docker-based edge Caddy use a shared private network and an appropriate service upstream instead of localhost. Keep the public site disabled until rate limiting, credential lifecycle, replay protection and end-to-end integration/security testing are complete. Admin and health remain private via SSH. No DNS or live Caddy changes are performed by frdeploy.
