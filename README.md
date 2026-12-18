# ClanRadar Relay Webapp

**Version 0.10.9 · Native Linux deployment · Node.js / TypeScript**

A standalone reverse tunnel relay for ClanRadar and Home Assistant. Caddy provides the planned public HTTPS/WSS entry point at `https://trailvyu.com/relay`. Home Assistant connects outbound, so no inbound ports are needed on the home router.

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
| Public base URL | https://trailvyu.com/relay |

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

Open http://localhost:18080/admin. The read-only dashboard shows connection state, request counters and uptime. Direct local access has no login; the public admin example requires Caddy Basic authentication.

## Caddy: share TrailVyu's existing HTTPS site

No new port, DNS record or site block is required if trailvyu.com already resolves to this VPS. The relay listens on 127.0.0.1:18080. Caddy shares port 443 with the existing TrailVyu app using path routing.

| Endpoint | URL |
|---|---|
| Relay base | https://trailvyu.com/relay |
| Admin | https://trailvyu.com/relay/admin |
| Tunnel (planned) | wss://trailvyu.com/relay/v1/connect/local-test |
| Native ClanRadar webhook | https://trailvyu.com/api/webhook/WEBHOOK_ID |

For the confirmed TrailVyu VPS layout (trailvyu.com, www.trailvyu.com; existing proxy 127.0.0.1:3000), use the opt-in installer instead of editing manually:

```bash
frdeploy
caddy hash-password
cd ~/family-locator-relay-webapp
sudo bash deploy/configure-caddy.sh
```

Paste the generated bcrypt hash when prompted. The installer checks relay health, preserves existing headers, compression and application logging, skips relay access logging, validates the candidate configuration, saves a root-only backup and reloads Caddy. It refuses unexpected routing. Repeat only when changing the password or relay port; ordinary frdeploy updates do not change Caddy. Requires Caddy 2.8+.

Manual alternative:

1. Run frdeploy to update the backend.
2. Generate a strong administrator password hash interactively on the VPS with `caddy hash-password`.
3. Open deploy/Caddyfile.public.example and merge its handle blocks into your EXISTING trailvyu.com site block. Replace both hash placeholders with the generated hash. Keep your existing application fallback unchanged. If it uses a top-level reverse_proxy, put that proxy in a final catch-all handle block. Do not create a duplicate site or overwrite unrelated configuration. Use Caddy 2.8+ for basic_auth.
4. Validate and reload (assuming the standard host-based service and config path):

```bash
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

The public admin and its API are protected by Caddy HTTP Basic authentication. The backend itself remains loopback-only and private SSH access remains available. Public health, webhook and tunnel routes are blocked by default. A separate deploy/Caddyfile.pilot.example shows optional source-IP-restricted testing for synthetic data only. General public relay operation remains disabled by default; the explicit pilot option below enables mapped native webhook routes and authenticated tunnels. Production security work remains outstanding. Disable access logging for relay paths or redact webhook URLs; never log credentials or payloads.

The ordinary deployment script does not edit your live Caddy configuration; the separate opt-in installer does. If your existing Caddy is not host-based, adjust its upstream networking before use.

## Native ClanRadar pilot (no upstream modification)

ClanRadar accepts only an HTTPS origin, so enter **https://trailvyu.com** in its public Home Assistant address field. It appends /api/webhook/WEBHOOK_ID. The relay resolves this exact ID to an installation using a private static map; unknown IDs return 404. The legacy prefixed URLs remain for private development only. Square's plural /api/webhooks/square stays on TrailVyu.

After generating a ClanRadar device's webhook, copy the ID privately from the end of its generated URL. On the VPS:

```bash
cd ~/family-locator-relay-webapp
bash deploy/register-webhook.sh local-test
frdeploy
sudo bash deploy/configure-caddy.sh --enable-relay
```

The registration command accepts a raw ID, full TrailVyu webhook URL (discarding the fragment), or webhook_id JSON line, without echoing the input and stores it in .webhook-routes.json (ignored by Git). Repeat for each device or invite webhook needed; do not register unrelated HA webhooks. Add each ID to the home agent's ALLOWED_HOOKS and restart that agent. Set TUNNEL_URL=wss://trailvyu.com/relay/v1/connect/local-test and use the matching private tunnel token. Do not share tokens or webhook IDs. The agent must actually run on the HA network.

The explicit --enable-relay option opens only native webhook and tunnel paths, retains authenticated admin, skips relay access logs and preserves the existing TrailVyu site. Without the flag, tunnel and webhook paths are blocked. Native location routes default to 1,200 requests per minute per registered webhook (normally one per phone); invitation routes remain at 120 per minute per webhook, with a global WebSocket upgrade limit of 300 per minute. Unknown IDs are rejected before forwarding; registered IDs cannot be reassigned by the registration helper. This is a limited pilot, not a production security certification. Registered fljoin_ invitation pages now allow GET/HEAD and sandboxed HTML with inline scripts but no same-origin privileges; location endpoints allow POST/PUT. Find My credential pages and automatic registration are not supported. Update the home-side client.py too, and add both the fresh invitation ID and the actual phone webhook ID to both allowlists. Do not share invitation URLs or encryption keys. Test with synthetic data first; mobile custom-scheme navigation and live enrollment remain unverified. To disable public relay traffic rerun configure-caddy.sh without the flag.

## Home-side tunnel agent

The standalone Python client belongs on the home network, not the VPS. It is not yet integrated into the ClanRadar custom component.

The client uses TUNNEL_URL, TUNNEL_TOKEN, HA_URL and ALLOWED_HOOKS environment variables. ALLOWED_HOOKS is a comma-separated exact allowlist of authorized Home Assistant webhook IDs. The existing local-test installation credential is generated during setup. Do not share it publicly.

For local testing with synthetic data, create a webhook-triggered automation in Home Assistant, enable POST, keep local-only enabled and add a persistent notification action. Use its webhook ID in the client allowlist. A remote VPS-to-home connection requires a reachable secured tunnel endpoint; the loopback-only VPS service cannot receive remote clients directly.

OwnTracks enrollment and webhook registration are not yet automatic. ClanRadar's public URL can now be the bare HTTPS origin.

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

Outstanding: application-native administrator authentication, persistent registration database, credential lifecycle, rate limits, replay protection, production TLS/WSS deployment, dependency lockfile, automatic enrollment, and end-to-end testing. Location history is not persisted by the relay. The original ClanRadar repository is unchanged.

## Troubleshooting

- Missing Docker: pull the current main branch before running deploy.sh; native deployment does not require Docker.
- Missing Node.js or npm: install system-wide Node.js 22+ and npm. A private nvm installation is not supported by the service.
- Port already in use: identify the existing listener; stop the old relay deployment if migrating or select a different RELAY_PORT. Do not stop unrelated services.
- Failed health check: inspect the systemd journal. The script exits nonzero; no automatic rollback is available.
- frdeploy not found: use ~/.local/bin/frdeploy after successful initial deployment.

## Managed installations and optional ClanRadar overlay

Deploy with frdeploy. The authenticated relay admin panel has **Create relay installation**. Copy the returned JSON once into Home Assistant's configuration directory as family_locator_relay.json (keep private, mode 600). Each household has its own installation ID and token; tokens are hashed in the VPS state file /var/lib/family-relay/managed.json. Back up this state privately. No public anonymous registration; the existing Caddy admin authentication is required. No customer login or self-service account billing yet.

The optional ha-overlay/ directory provides a built-in client and installer for the upstream ClanRadar version inspected at ffba35f0f7dbf8e778670614285ba94902a80e10. It does not create a separate add-on. Copy both files into a private temporary folder on the Home Assistant machine, then run with Python: python install.py /config/custom_components/family_locator (use the actual config path). On HA OS the host may lack Python; run the installer inside the Home Assistant core container with files under /config. Restart Home Assistant. Set the existing ClanRadar public URL to https://trailvyu.com. Do not change the global Home Assistant external URL.

The overlay synchronizes current location and active invitation IDs every two seconds when connected, using the authenticated tunnel; it removes stale managed routes and refuses collisions. It does not register Find My credential endpoints. It uses http://127.0.0.1:8123 by default; set ha_url to the local HA address in the JSON if necessary. Existing static local-test installations remain supported but cannot use automatic registration; create a new managed installation and remove old manual mappings before migrating the same webhook IDs. The overlay must be reapplied after upstream updates; this is not an independent fork or HACS release. No live HA or browser testing has been completed. Keep the pilot controlled.

## Operations dashboard (0.7.0)
The existing protected /relay/admin page now has Installations, Webhooks and Live logs tabs. Webhook fingerprints are the first 12 characters of SHA-256 of the secret ID. Counters include recognized webhook requests that fail before tunnel forwarding; 2xx indicates HTTP delivery, not location acceptance. Payload classification inspects only the OwnTracks envelope type and does not retain bodies. The latest 1,000 events and per-route counters are in memory, reset on restart; tunnel lifecycle events also go to the service journal. No GPS coordinates, raw webhook IDs, request bodies, tokens or IP addresses are logged by this feature. Keep Caddy log_skip enabled for relay paths. Deploy with frdeploy.

## Household accounts (0.8.0 pilot)
Deploy with frdeploy and rerun bash deploy/configure-caddy.sh --enable-relay to expose the new portal and pairing route. Admin creates a one-use household invitation (24 hours) at /relay/admin. Household registers at https://trailvyu.com/relay/account, signs in, and generates a 10-minute one-use pairing code. Enter code in ClanRadar 0.10.0 options. Existing installations are unaffected; migration/claiming existing manually created installations, password reset, verified email, self-service unpairing and standalone backend are not implemented. Account state is in the existing managed state file; passwords use salted scrypt, session cookies expire after 12 hours and sessions are in memory. Invitation and pairing secrets are stored hashed. Invitation-only pilot, not ready for unrestricted public signup. No location data stored. Account page only supported on canonical apex domain. Back up state privately.

## Retry-safe HA setup (0.8.1)
ClanRadar 0.11.0 creates a private random installation identity in HA storage before pairing. The server binds it to the household installation and permits authenticated retries with the same proof, returning the original credentials even if the first response was lost. UID alone is not authentication. Legacy pairing clients and existing installations remain supported. One household can have one HA installation. Keep HA backups private; cloning the HA storage also clones its identity. New accounts remain invitation-only. Existing installations created before identity support are not automatically claimed. No new Caddy routes beyond 0.8.0.

## Direct HA household registration (0.8.2)
Deploy and rerun `bash deploy/configure-caddy.sh --enable-relay` to expose POST /relay/v1/households. ClanRadar 0.11.2 can create a household and bind an HA installation in one request with name, email, password, one-time administrator invite and persistent HA UID/secret. Existing authenticated identity retries return the same installation; duplicate email is rejected. Account password is salted and hashed; no password or invite is logged. Browser sign-in remains available. Existing manual installations are not automatically migrated. Invitation-only pilot.

## Household lifecycle (0.9.0)
Open registration via HA or account portal, no invitation required. Existing global registration rate limits and account caps remain; email verification is not yet implemented. Admin Households & accounts tab shows persistent created and last authenticated connection timestamps, inactivity >15 days and removal candidates at >=30 days. No automatic removal. Legacy households start observation at migration. Connection timestamps update at connection/disconnection and hourly on heartbeat. Removing a household deletes its account, sessions, pairing codes, installation identity, token and routes; active connections need explicit force. Existing local HA location history is untouched. A removed household may register again. Static and unlinked manual installations are not household accounts. No new Caddy route required beyond 0.8.2.

## Phones dashboard (0.9.1)
Admin Phones tab shows one row per registered 48-character location webhook (excludes invitation links). Masked ID, household/installation, inferred platform, last recognized report and successful HA HTTP delivery, reporting status and HA tunnel health. Recent <=15 minutes, idle <=24 hours, stale >24 hours; awaiting report and not delivered are distinct. No names, GPS or decrypted payloads are sent to relay. Last-report metadata is persisted in batches every minute (up to one minute may be lost on abrupt restart), cleaned when routes are removed. Existing routes initially have unknown reporting history. A successful delivery is not proof of GPS acceptance. No HA update or Caddy change required.

## Household web view (0.9.2)
Sign in at /relay/account to view explicitly authorized members (HA 0.11.6+). Default deny; HA admin selects consenting members. Server derives installation solely from authenticated household session, limits requests, rechecks session after tunnel response, and forwards an allowlisted read-only snapshot. Coordinates are processed in memory, not persisted or logged by the application. Hosted service can read snapshots; not end-to-end encrypted. No shared user credentials recommended; separate viewer accounts and permissions are future work. Relative positions diagram and optional external map links, no trip history. No Caddy change required for existing account routes.

## Shared browser dashboard (0.10.0)
The portal uses the same card source as ClanRadar 0.12.0, pinned to commit fcf60d168483c84168646ff0a3d48dd5e32431dc and checked against its Git blob hash during builds. The deployment downloads this public asset from GitHub and installs pinned MapLibre and Material Design Icons packages. The account uses read-only household-scoped APIs, with a separate history opt-in. No generic Home Assistant API forwarding. No additional Caddy configuration for existing account routes. Third-party map providers receive tile requests; the hosted service processes location data in memory. Exact browser route matching and address lookup are disabled. Saved places, alert management, individual logins and remote Apple enrollment remain outside this release.

### 0.10.1 – Larger browser dashboard
Signed-in desktop view fills the available browser width and provides a definite viewport-relative card height. Compact household header, visible sign-out, and stacked mobile layout. No Home Assistant update required.

### 0.10.2 – Dual-domain hosting
After DNS points clanradar.net and www.clanradar.net to the VPS, run frdeploy, then sudo bash deploy/configure-caddy.sh --enable-relay from the checkout. The managed ClanRadar site is separate from TrailVyu; apex redirects to /relay/account, www redirects to apex, and the same protected admin, account, webhook and connection endpoints are available. Existing TrailVyu routes remain unchanged. Account cookies are host-only, so sign in again on the new domain. Browser mutations accept the canonical origin of either domain. Existing phone URLs and HA connections are unchanged. No HA update needed. Caddy validates configuration and backs up before reload. Do not run before DNS is ready.

### 0.10.3 – Clean ClanRadar URLs
ClanRadar uses /account and /admin (including their APIs and assets); the root redirects to /account. Old ClanRadar portal paths redirect to the clean paths. Existing TrailVyu routes and device connection endpoints remain unchanged. Session cookies use the appropriate host-only account path, so sign in again. Run frdeploy and sudo bash deploy/configure-caddy.sh --enable-relay. No HA update needed. The verified shared card is adapted at build time for either portal path.

### 0.10.4 – ClanRadar branding
ClanRadar is the product name for the web portal and Home Assistant integration. Deploy backend before upgrading HA to 0.12.1. Existing repository URLs, service names and persisted identifiers are intentionally retained for compatibility. New HA setup uses clanradar.net; keep TrailVyu endpoints active for existing devices.

### 0.10.5 – Responsive full-page dashboard
Uses the ClanRadar 2.21.2 shared card with explicit full-page layout. Desktop map fills the available viewport; narrow screens stack the member list beneath a taller map. Both legacy and ClanRadar account URLs remain supported. Deploy with frdeploy; no Caddy change needed.

### 0.10.6 – Public ClanRadar landing page
The root of clanradar.net now serves a static coming-soon page with household sign-in and Home Assistant integration links. Native mobile apps and standalone households are described as planned, not available. No tracking data or third-party analytics on the landing page. Deploy with frdeploy, then rerun sudo bash deploy/configure-caddy.sh --enable-relay to replace the old root redirect. Existing endpoints are unchanged.

### 0.10.7 – Offline upload bursts
Native location webhook rate limit defaults to 1,200 requests per minute per registered webhook (normally one per phone), using a fixed 60-second window. This accommodates queued OwnTracks reports after connectivity returns. To override, add `RELAY_PHONE_RATE_LIMIT=1200` to `.env.vps` (allowed 1–12,000) and run `frdeploy`. Direct Node deployments may set the same environment variable. Rate-limit responses include `Retry-After` in seconds. Invitation limits (120/minute), account limits, global WebSocket upgrades (300/minute), and the shared 32 in-flight webhook requests per HA tunnel remain unchanged. No HA or Caddy update is required. The relay still forwards encrypted payloads unchanged; it does not store a location backlog.

### 0.10.8 – ClanRadar 0.12.11 browser compatibility
The shared card is pinned to ClanRadar card 2.21.9 and verified by blob hash. Hosted viewers get speed-coloured recorded trips, stop duration and phone status, and the HA privacy-mode setting. Missing privacy metadata defaults to private mode. The browser remains read-only, with no private server URLs, precise road/address lookups, custom-home or Travel Mode controls; baseline map tiles still use the existing map providers. Existing per-member and history opt-ins are unchanged.

Optional ingress protection: once all hosted phones have been re-enrolled with encrypted OwnTracks setup links, set `RELAY_REQUIRE_PHONE_ENCRYPTION=1` in `.env.vps` and run `frdeploy`. The relay rejects plaintext, malformed or mixed encrypted/plaintext reports on registered 48-character phone webhook routes before forwarding; invitation pages and other legacy routes are unchanged. This validates envelope shape only; HA still authenticates and decrypts the data. Defaults to 0 for migration compatibility. Set it back to 0 and redeploy if a legacy phone needs to be migrated. No Caddy changes are required. Browser snapshots remain readable by the hosted service, not end-to-end encrypted.


### 0.10.9 – Self-service Home Assistant connection reset
Sign in at `https://clanradar.net/account` and choose **Manage connection** on a paired household. If reinstalling ClanRadar left the private HA setup identity intact, first try recovering in HA with the pairing code left blank. Otherwise enter the household password, confirm **Reset connection and generate code**, and paste the resulting one-use 10-minute code into HA's existing-household pairing flow. Generate another code if it expires; previous unused codes are invalidated.

Reset immediately disconnects the old installation, removes its tunnel token, HA identity association and registered webhook mappings, and keeps the household account, password, sessions and local HA history intact. Tracking is unavailable through the relay until the replacement HA connects and synchronizes its webhooks. Re-enroll phones if their webhook IDs or encryption keys changed. If the original HA entry still has connection credentials, use a fresh configuration entry or recover rather than simply entering a new code into an already-linked entry. Reset is not a remedy for a compromised HA identity secret: use a fresh HA setup identity in that case. The reset is password-protected, scoped to the signed-in household, rate-limited and audited without recording passwords or pairing codes. No Home Assistant or Caddy change is required for this flow with Clan Radar 0.8.18's existing-household pairing support.
