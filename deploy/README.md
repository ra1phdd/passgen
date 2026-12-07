<div align="center">

**English** | [Русский](../docs/ru/DEPLOYMENT.md)

</div>

# Passgen deployment

Follow the [production deployment guide](../docs/en/DEPLOYMENT.md) to create the two key files or convert an existing `.env` without changing the keys. Key files belong outside the checkout; `.env` contains only nonsecret deployment settings.

## Start from this directory

1. Copy `.env.example` to `.env`. Set `PASSGEN_DOMAIN` (hostname only) and the absolute `PASSGEN_SECRETS_DIR`. Leave `PASSGEN_BASE_PATH` empty or set the desired prefix, e.g. `/passgen`.
2. Match `server_name` in `nginx.conf` to `PASSGEN_DOMAIN`. Place `fullchain.pem` and `privkey.pem` in `nginx/certs/`; never commit the private key.
3. Validate and start:

   ```bash
   docker compose config --quiet
   export PASSGEN_REVISION="$(git rev-parse HEAD)"
   docker compose build
   docker compose up -d
   docker compose ps
   ```

4. Check `https://<domain><prefix>/api/health` and `https://<domain><prefix>/api/ready`. On a new database, use the one-time setup token from `docker compose logs passgen` to create the first administrator and configure TOTP. Treat the token as a credential; do not copy it into permanent log archives.

Only Nginx publishes ports (80/443). It sends API requests directly to port 8090 and UI requests to port 8080, both private. Passgen trusts only the fixed Nginx address; Nginx replaces the incoming client-IP headers. SQLite remains at `/var/lib/passgen/passgen.db` in `passgen_data`. The image seeds new volumes for UID/GID `65532:65532`; see the deployment guide for existing storage.

Replace renewed TLS files atomically and reload with `docker compose exec nginx nginx -s reload`.

## Local checks

From the repository root, run `python3 -B deploy/tests/test_deployment.py -v` with Docker Compose installed. The tests render with synthetic variables and never use `deploy/.env`.
