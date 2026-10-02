# Passgen deployment

This directory contains the recommended production layout:

- `docker-compose.yml` builds and runs the unprivileged Passgen container and Nginx.
- `nginx.conf` terminates TLS, redirects HTTP, and proxies the public origin to the frontend listener.
- The private Compose network gives Passgen a fixed address; only that address is trusted to supply the overwritten client-IP headers used by rate limiting.
- `.env.example` contains deployment-only variables. Copy it to `.env`; `.env` is ignored by Git.

## First boot

```bash
cp .env.example .env
go run ../cmd/opaque-keygen
openssl rand -hex 32
mkdir -p nginx/certs
# copy the certificate and private key into nginx/certs/
docker compose config
docker compose build
docker compose up -d
docker compose logs -f passgen
```

Before starting, replace `passwords.example.com` in `nginx.conf` with the value of `PASSGEN_DOMAIN`. The same domain is used to construct `PASSGEN_PUBLIC_ORIGIN=https://...` inside the application container.

The setup token appears once in the Passgen container log when the database is empty. Use it to create the first administrator, then configure TOTP. Treat that log line as a credential and remove it from any long-term log archive after setup.

## Storage

SQLite is stored in the named `passgen_data` volume at `/var/lib/passgen/passgen.db`. The application runs as UID/GID 65534. Back up the database together with the external OPAQUE and TOTP secrets, but keep the key backups separate from the database backup.

## Certificates

The supplied Nginx configuration expects:

```text
nginx/certs/fullchain.pem
nginx/certs/privkey.pem
```

Renew the files atomically and reload Nginx with `docker compose exec nginx nginx -s reload`. Do not put private keys in Git.

## Validation

Run `docker compose config` before deployment. After startup, check:

```bash
curl -fsS https://passwords.example.com/api/health
docker compose ps
docker compose logs --tail=100 passgen nginx
```

For backup, upgrade, incident response, and hardening guidance, read [../docs/deployment.md](../docs/deployment.md) and [../docs/operations.md](../docs/operations.md).
