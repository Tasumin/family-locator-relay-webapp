# Family Locator Relay Webapp

**Version 0.3.0 · Native Linux deployment · Node.js / TypeScript**

A standalone reverse tunnel relay for Family Locator and Home Assistant. Caddy provides the planned public HTTPS/WSS entry point at `trailvyu.com`. Home Assistant connects outbound, so no inbound ports are needed on the home router.

> Development prototype. The public relay is not yet production-ready. Keep the dashboard and relay private until authentication, abuse protection and end-to-end security testing are complete.

## Quick start — VPS (no Docker)

Requirements: Linux with systemd, Git, curl, system-wide Node.js 22 or newer, npm, and root or sudo. Existing Caddy is needed only for the future public endpoint. Python and Docker are not required on the VPS.

Check prerequisites:

```bash
node -v
npm -v
git --version
systemctl --version
```

Install:

```bash
cd ~
git clone https://github.com/Tasumin/family-locator-relay-webapp.git
cd family-locator-relay-webapp
bash deploy.sh
```

If the repository is private, authenticate Git first. If you already cloned it:

```bash
cd ~/family-locator-relay-webapp
git pull --ff-only
bash deploy.sh
```

The script generates credentials if absent, installs npm dependencies, compiles TypeScript, runs tests, installs the runtime, enables and restarts the systemd service, and checks health. It preserves existing configuration.

## Updating

After a successful deployment, run from any directory:

```bash
~/.local/bin/frdeploy
```

If ~/.local/bin is on your PATH, simply run:

```bash
frdeploy
```

To add it to Bash PATH permanently:

```bash
echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.bashrc
source ~/.bashrc
```

Updates pull main using fast-forward only, refuse tracked local changes, rebuild and test the application, restart the service and check health. Automatic rollback is not implemented. Active tunnels will reconnect after a restart.

## Deployment configuration

| Item | Value |
|---|---|
| Source | ~/family-locator-relay-webapp |
| Installed runtime | /opt/family-relay |
| Runtime environment | /etc/family-relay/runtime.env |
| Service | family-relay.service |
| Listen address | 127.0.0.1 |
| Default port | 18080 |
| Local configuration | .env and .env.vps |
| Service identity | Unprivileged systemd dynamic user |
| Public hostname (planned) | trailvyu.com |

Edit RELAY_PORT in .env.vps to change the port, then redeploy. Never commit .env, runtime.env or device webhook credentials.

## Administration and diagnostics

```bash
sudo systemctl status family-relay
sudo journalctl -u family-relay -f
sudo systemctl restart family-relay
curl http://127.0.0.1:18080/health
```

The health endpoint should return JSON with status ok and the number of connected tunnels. Zero connected tunnels is normal before starting a home-side agent.

Access the private dashboard from your workstation:

```bash
ssh -N -L 18080:127.0.0.1:18080 USER@VPS_IP
```

Open http://localhost:18080/admin. The read-only dashboard shows connection state, request counters and uptime. It has no login yet; do not expose it publicly.

## Caddy and public connectivity (planned)

Architecture:

```text
OwnTracks -> HTTPS -> Caddy -> Node.js relay
                                 ^
                                 | outbound WSS from home
                            Home-side agent -> Home Assistant
```

Create or update the apex DNS A record (@) in the trailvyu.com zone to point to the VPS public IPv4 address. Review existing apex records and Caddy site configuration before changing them; do not overwrite an existing website unintentionally. The existing host-based Caddy instance can use deploy/Caddyfile.public.example after the public security prerequisites have been met. It forwards only relay routes to 127.0.0.1:18080 and blocks admin and health routes.

Do not enable this example yet for production traffic. The deployment script intentionally does not modify DNS, Caddy or firewall settings. No separate Caddy container is needed for native VPS deployment.

## Home-side tunnel agent

The standalone Python client belongs on the home network, not the VPS. It is not yet integrated into the Family Locator custom component.

The client uses TUNNEL_URL, TUNNEL_TOKEN, HA_URL and ALLOWED_HOOKS environment variables. ALLOWED_HOOKS is a comma-separated exact allowlist of authorized Home Assistant webhook IDs. The existing local-test installation credential is generated during setup. Do not share it publicly.

For local testing with synthetic data, create a webhook-triggered automation in Home Assistant, enable POST, keep local-only enabled and add a persistent notification action. Use its webhook ID in the client allowlist. A remote VPS-to-home connection requires a reachable secured tunnel endpoint; the loopback-only VPS service cannot receive remote clients directly.

OwnTracks enrollment and Family Locator URL integration are not yet automatic.

## Optional Windows development

Docker Compose files remain available for local development only. They are not used by the native VPS installer. With Docker Desktop and Python installed:

```powershell
python setup.py
notepad .env
docker compose up -d --build
Invoke-RestMethod http://localhost:8080/health
```

Set HA_URL to the actual Home Assistant LAN address. Local dashboard: http://localhost:8080/admin. Use synthetic data only.

## Developer tests

```bash
cd server
npm install
npm test
```

Tests use a simulated WebSocket peer and cover authentication, offline handling, routing and request round trips. Live VPS, Caddy and Home Assistant integration testing remain outstanding.

## Project status

Implemented: Node.js/TypeScript relay, static installation credentials, WebSocket routing, reconnecting Python agent, webhook allowlist, read-only dashboard, native systemd deployment and one-command updates.

Outstanding: administrator authentication, persistent registration database, credential lifecycle, rate limits, replay protection, production TLS/WSS deployment, dependency lockfile, automatic enrollment, and end-to-end testing. Location history is not persisted by the relay. The original Family Locator repository is unchanged.

## Troubleshooting

- Missing Docker: pull the current main branch before running deploy.sh; native deployment does not require Docker.
- Missing Node.js or npm: install system-wide Node.js 22+ and npm. A private nvm installation is not supported by the service.
- Port already in use: identify the existing listener; stop the old relay deployment if migrating or select a different RELAY_PORT. Do not stop unrelated services.
- Failed health check: inspect the systemd journal. The script exits nonzero; no automatic rollback is available.
- frdeploy not found: use ~/.local/bin/frdeploy after successful initial deployment.
