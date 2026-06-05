# nginx-subdomain-api

An Express API that provisions new nginx subdomains end-to-end: it writes the
HTTP + HTTPS server blocks and obtains a Let's Encrypt certificate in the
background, then reloads nginx. Generated configs mirror the hand-written blocks
in this repo's `default.conf` (each subdomain proxies to `core_fe_backend`).

## How it works

Provisioning happens in a background job to solve the certificate
chicken-and-egg problem (nginx won't load an HTTPS block whose cert doesn't
exist yet):

1. Write an **HTTP-only** config for `<subdomain>.<baseDomain>` that serves the
   ACME challenge from `/var/www/certbot` and redirects to HTTPS → `nginx -t` →
   `nginx -s reload`.
2. Run **certbot** (`certbot/certbot` container, webroot plugin) to issue the
   certificate.
3. Write the **full** config (adds the `listen 443 ssl` block) → reload.

If certbot fails, the partial config is rolled back so the state stays clean for
a retry. `POST` returns `202` immediately with a job id you poll for status.

certbot and the nginx reload are executed by shelling out to `docker` — the
container runs certbot (`docker run --rm certbot/certbot ...`) and reloads nginx
(`docker exec <nginx> nginx -s reload`). The API therefore needs the docker
socket mounted.

## API

| Method | Path                      | Description                                  |
| ------ | ------------------------- | -------------------------------------------- |
| GET    | `/health`                 | Liveness + config summary (no auth)          |
| GET    | `/subdomains`             | List provisioned subdomains                  |
| POST   | `/subdomains`             | Provision `{ "subdomain": "foo" }` → 202+job |
| DELETE | `/subdomains/:subdomain`  | Remove a subdomain's config → 202+job        |
| POST   | `/subdomains/:subdomain/dns` | Upsert the Route 53 A record → server IP  |
| DELETE | `/subdomains/:subdomain/dns` | Delete the subdomain's Route 53 A record  |
| GET    | `/jobs`                   | List all jobs                                |
| GET    | `/jobs/:id`               | Poll a single job's status                   |

Example:

```bash
curl -X POST http://localhost:8080/subdomains \
  -H 'Content-Type: application/json' \
  -d '{"subdomain":"adinda-staging"}'
# -> 202 { "job": { "id": "...", "status": "pending", ... } }

curl http://localhost:8080/jobs/<id>
# status progresses: writing_http_config -> reloading_nginx -> issuing_certificate
#                    -> writing_full_config -> reloading_nginx -> completed
```

The subdomain must be a single DNS label (no dots); the API appends
`BASE_DOMAIN`. So `adinda-staging` becomes `adinda-staging.playmersiv.live`.

### DNS (AWS Route 53)

The `/dns` routes manage the subdomain's `A` record in Route 53 so it resolves
to this nginx host. This is **independent** of provisioning — call it before (or
without) `POST /subdomains`. It runs synchronously (no job): Route 53 accepts the
change immediately and propagates it within the record TTL.

```bash
# Point adinda-staging.playmersiv.live -> SERVER_PUBLIC_IP (an UPSERT, idempotent)
curl -X POST http://localhost:8080/subdomains/adinda-staging/dns
# -> { "record": { "name": "...", "type": "A", "value": "203.0.113.10" }, "change": {...} }

# Override the target IP:
curl -X POST http://localhost:8080/subdomains/adinda-staging/dns \
  -H 'Content-Type: application/json' -d '{"ip":"203.0.113.20"}'

# Remove the record:
curl -X DELETE http://localhost:8080/subdomains/adinda-staging/dns
```

Set `ROUTE53_HOSTED_ZONE_ID` (the zone for `BASE_DOMAIN`) and `SERVER_PUBLIC_IP`.
AWS credentials are resolved by the SDK's default chain — `AWS_ACCESS_KEY_ID` /
`AWS_SECRET_ACCESS_KEY` env vars for local dev, or an attached IAM role in prod.
The role/keys need `route53:ChangeResourceRecordSets` and
`route53:ListResourceRecordSets` on the hosted zone.

### Auth

Set `API_KEY` to require `Authorization: Bearer <API_KEY>` on every request
except `/health`. Leave it unset to disable auth (e.g. when bound to localhost
behind the firewall).

## Configuration

All settings are environment variables — see [`.env.example`](./.env.example).
The most important ones:

- `BASE_DOMAIN` — domain subdomains are appended to (default `playmersiv.live`)
- `NGINX_CONTAINER` — name of the nginx container to reload (empty = host nginx)
- `NGINX_CONF_DIR` — where `.conf` files are written (shared with nginx)
- `CERTBOT_WEBROOT_VOLUME` / `CERTBOT_LETSENCRYPT_VOLUME` — docker volumes shared
  with nginx for the ACME webroot and certs
- `CERTBOT_EMAIL` — **required** for issuance
- `CERTBOT_STAGING` — set `true` while testing to dodge rate limits

## Running

### Locally (host nginx + system docker)

```bash
cd api
npm install
cp .env.example .env   # edit it
npm start              # loads .env automatically if present
```

`npm start` loads `.env` via [dotenv](https://www.npmjs.com/package/dotenv)
(imported at the top of `src/index.js`), so variables in `.env` populate
`process.env` at startup. A missing `.env` is a no-op, so the same image runs
unchanged in Docker/prod where config comes from compose instead. `.env` is
gitignored.

### Docker Compose

See [`docker-compose.example.yml`](./docker-compose.example.yml). Merge it into
your stack. The API, nginx, and certbot must all agree on the shared volumes.
Keep this repo's `default.conf` in the `nginx_conf` volume alongside the
generated per-subdomain files.

## Notes & safeguards

- Subdomains are validated against RFC-1123 and a small reserved list; values
  are passed to `docker`/`nginx` as argv (never a shell string), so they can't
  be used for command injection.
- Config files are written atomically (`*.tmp` + rename) so nginx never reads a
  half-written file.
- `default.conf` is never modified; each subdomain lives in its own
  `<fqdn>.conf` and is excluded from the `/subdomains` listing.
- Removing a subdomain deletes its config but leaves the cert on disk so it can
  be reused if you re-provision.
