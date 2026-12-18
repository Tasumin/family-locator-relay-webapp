# ClanRadar standalone — phase 1 pilot

A separate Node 22+ service for households without Home Assistant. It does **not** change the existing relay, deploy scripts, JSON state, Caddy routes or HA integration. No production rollout; synthetic data only.

## Included

* Individual accounts, password authentication (scrypt), expiring hashed sessions and invitation-only pilot signup.
* Create a household and its default Family circle; one-time member invitation, independent cross-household memberships, opt-in location sharing per circle, and leaving non-owned circles.
* Register/revoke a personal device, one-time HTTP Basic credentials for OwnTracks, ingest timestamped location points once, latest position never regresses with delayed uploads. No GPS in application logs.
* PostgreSQL/TimescaleDB schema, daily raw chunks, 1- and 5-minute continuous aggregate statistics; trip summary table plus operator-only calculation for an explicitly delimited trip.
* Small web management portal showing current positions (coordinates), sharing controls and device credentials.

## Private local setup

Install PostgreSQL 16 with a compatible TimescaleDB extension (the **same** database engine). Create a dedicated database and role; have the database administrator preinstall the Timescale extension if the application role cannot do so. Do not use the relay's production database or a superuser as the runtime role. Set secrets securely (no shell history). Example variables, with placeholders:

```
DATABASE_URL=postgresql://clanradar:PASSWORD@127.0.0.1:5432/clanradar_pilot
PUBLIC_URL=http://localhost:18100/standalone/
PORT=18100
PILOT_SIGNUP_CODE=GENERATE_A_RANDOM_32_BYTE_SECRET
```

From this directory run `npm ci`, `npm run migrate`, `npm test`, `npm start`. Open http://localhost:18100/standalone/. For remote local testing use SSH forwarding. The server binds only to 127.0.0.1. HTTPS behind an independently reviewed Caddy configuration is required for real remote devices; do not expose the pilot publicly. If staging behind Caddy, preserve the configured prefix (do not use handle_path), and disable path/body/access logs for sensitive traffic. Do not enable public signup. Existing HA relay continues to run unchanged.

OwnTracks: create a device through the portal, set mode HTTP, URL, identification username/password exactly as displayed. The pilot accepts **unencrypted OwnTracks location JSON only**, not OwnTracks encrypted envelopes; HTTPS protects transport, the hosted app has access to coordinates. Test only with synthetic coordinates. Friends responses, map UI, geofence notifications, remote tracking controls and native app onboarding are future work. Already-enrolled HA devices are unaffected; do not replace their URLs during the pilot.

## Retention and trip plan

Raw chunks and continuous aggregates are created, but **destructive retention and compression policies are deliberately disabled** until end-to-end tests and trip completeness validation. Apply a pilot disk quota/monitoring and remove the synthetic database after testing. The aggregate refresh windows cover seven days; a late point near the boundary needs explicit refresh before expiration. Do not drop raw chunks before summaries and routes have been verified. Do not refresh aggregates over deleted source data (that can remove historical summaries).

Proposed default 7 days raw, 30 days 1-minute statistics, 90 days 5-minute statistics, user-configured trip summaries thereafter. Keep counts and sums for weighted averages, not averages of averages. Trip segmentation, late arrival reconciliation, completed-trip checkpointing and reviewed automatic retention are still required for the next stage. For a completed *synthetic* trip with explicit timestamps:
```
node summarize-trip.mjs DEVICE_UUID START_ISO END_ISO
```
This saves distance, elapsed/moving time, min/max speed, average trip and moving speed, altitude statistics and a sampled route retaining endpoints and speed extrema. It does not implement automatic stop detection, hard-braking events, road matching or topology-aware route simplification. No historical route UI yet.

## Tests

`npm test` runs unit tests. To exercise the real database, create a **disposable** TimescaleDB instance, run the migration using its DATABASE_URL, then set TEST_DATABASE_URL to that instance and run npm test. Integration test creates synthetic accounts, verifies device ingest, duplicate suppression, out-of-order reports, cross-circle authorization and revocation; drop the disposable database afterwards. Do not point the tests at live data.

## Next production gates

Secure account recovery and verified enrollment, abuse protection at proxy and application, user deletion/export including aggregates and backups, consent auditing, end-to-end encryption design, automatic trip detection/finalization, aggregate refresh and retention ordering, storage benchmarking, backup/restore and secure deployment. The pilot is not approved to receive real family location data and no existing accounts are migrated.
