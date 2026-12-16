# Family Locator relay — local prototype

Standalone Python/aiohttp relay and agent, Caddy reverse proxy, Docker Compose. No modifications to upstream Family Locator. Local HTTP only; do not expose to the internet or use real location data until TLS and production security are implemented.

## Windows setup

Install Docker Desktop (Linux containers), Git and Python 3. Clone this repository, then open PowerShell in the checkout:

```powershell
python setup.py
notepad .env
```

Set HA_URL to your HA VM's actual LAN address, e.g. http://192.168.1.150:8123. The generated ALLOWED_HOOKS value is a random test webhook ID. In Home Assistant, create an automation with a Webhook trigger, paste that ID, allow POST, leave local-only enabled, and add a persistent notification action. Save and enable. If HA rejects the Docker network as nonlocal, investigate network routing rather than exposing HA publicly.

```powershell
docker compose up -d --build
docker compose logs client
Invoke-RestMethod http://localhost:8080/health
$hook = ((Get-Content .env | Where-Object { $_ -like 'ALLOWED_HOOKS=*' }) -split '=',2)[1]
Invoke-WebRequest -Method Post -Uri "http://localhost:8080/local-test/api/webhook/$hook" -ContentType 'application/json' -Body '{"test":true}'
```

Expected: connected=1, HTTP 200, HA notification. Stop with `docker compose down`.

Caddy is bound to loopback on Windows by default. For trusted LAN-only testing, change the port mapping to your Windows LAN IP (e.g. `192.168.1.100:8080:8080`) and restrict the Windows firewall rule to your private subnet. Do not forward router ports. Use synthetic data only. Phones on cellular cannot reach this endpoint. The tunnel client runs beside relay for this prototype; later it can run separately near HA, with a WSS URL and valid TLS.

For manual existing Family Locator webhook testing, add only authorized webhook IDs to ALLOWED_HOOKS (comma separated), recreate client with `docker compose up -d --force-recreate client`. Existing Family Locator invite/config URL behavior is not automatically integrated; enrollment responses, phone behavior and encryption require separate verification. Never publish .env or webhook IDs.

## Tests

`python -m pip install -r requirements.txt` then `python test_relay.py`. Test uses mock HA and relay directly on localhost, not Caddy. The relay has static credentials, in-memory connections, 64 KiB body limit, per-connection pending request limit, exact webhook allowlist on client and reconnect backoff. Not production ready: add HTTPS/WSS, stronger rate limiting, replay protection, robust response streaming/concurrency, credential rotation and auditing without secrets before public deployment. No database or location persistence. Docker and Caddy runtime not tested in the build environment.
