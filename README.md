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

## VPS install and updates (native Linux, no Docker)

Requires systemd, Git, curl, system-wide Node.js 22+ and npm, and root or sudo. Authenticate Git if necessary.

```bash
git clone https://github.com/Tasumin/family-locator-relay-webapp.git
cd family-locator-relay-webapp
bash deploy.sh
```

For an old checkout run git pull --ff-only before bash deploy.sh. Future updates: ~/.local/bin/frdeploy (or frdeploy on PATH). The script builds and runs tests, installs the runtime in /opt/family-relay, preserves .env and .env.vps, and enables family-relay.service with an unprivileged dynamic user. It binds only to 127.0.0.1:18080 by default. No Docker or Python required on the VPS. Docker files remain optional for Windows development. Existing Caddy is not changed. Use sudo systemctl status family-relay and sudo journalctl -u family-relay -f. SSH forward port 18080 for private dashboard access. No automatic rollback. If migrating from an already running Docker deployment, stop only the old family-relay-vps project first to release the port. Do not expose the public Caddy example until production security checks pass.

## Planned public endpoint

Production hostname: `relay.trailvyu.com`. Create a DNS A record named `relay` in the trailvyu.com zone pointing to the VPS public IPv4 address. See `deploy/Caddyfile.public.example` for a host-based Caddy configuration example. For Docker-based edge Caddy use a shared private network and an appropriate service upstream instead of localhost. Keep the public site disabled until rate limiting, credential lifecycle, replay protection and end-to-end integration/security testing are complete. Admin and health remain private via SSH. No DNS or live Caddy changes are performed by frdeploy.
