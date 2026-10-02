<div align="center">

**English** | [Русский](../ru/DEPLOYMENT.md)

</div>

# Production deployment

## Recommended topology

Use the files in `deploy/`:

```text
Internet :443/:80
        |
        v
Nginx (TLS, redirect, security headers)
        |
        v
passgen container :8080 (frontend + /api proxy)
        |
        v
passgen container :8090 (private backend listener)
        |
        v
named volume /var/lib/passgen/passgen.db
```

Nginx is the only public service. The Compose stack does not publish the backend listener. The application container runs as UID/GID `65532` and the image prepares `/var/lib/passgen` for the named SQLite volume.

## First deployment

1. Point DNS at the host and choose the public hostname.
2. Copy `deploy/.env.example` to `deploy/.env` and set `PASSGEN_DOMAIN`, `PASSGEN_OPAQUE_SERVER_MATERIAL`, and `PASSGEN_TOTP_ENCRYPTION_KEY`.
3. Generate the OPAQUE material from the repository root with `go run ./cmd/opaque-keygen`; generate the TOTP key with `openssl rand -hex 32`.
4. Put a trusted certificate and private key at `deploy/nginx/certs/fullchain.pem` and `deploy/nginx/certs/privkey.pem`. Keep the private key readable only by the deployment operator.
5. Build and start the stack:

   ```bash
   cd deploy
   docker compose build
   docker compose up -d
   docker compose ps
   docker compose logs -f passgen
   ```

6. Open `https://$PASSGEN_DOMAIN`, read the one-time setup token from the `passgen` log, create the first administrator, and configure TOTP before creating invitations.

The setup token is a credential. Do not paste it into an issue, chat, or permanent log archive. Once setup succeeds, the token is deleted from SQLite.

## TLS and Nginx

`deploy/nginx.conf` redirects HTTP to HTTPS, proxies the frontend origin, sets forwarding headers, limits request bodies, and sends HSTS. Replace the example `server_name` with the same value as `PASSGEN_DOMAIN`. Nginx must preserve the browser's `Origin` header; do not rewrite it to an internal hostname.

The Go process runs with `PASSGEN_COOKIE_SECURE=true` and `PASSGEN_PUBLIC_ORIGIN=https://<domain>`. Do not set `PASSGEN_COOKIE_SECURE=false` behind production HTTPS.

## Upgrades

1. Back up the database and both external secret values.
2. Review the source revision and dependency changes.
3. Build the new image and run `docker compose up -d`.
4. Check `docker compose logs`, `/api/health`, and a login/generation flow.
5. Keep the previous image available for rollback. Never roll back without considering SQLite schema changes.

SQLite migrations are currently additive `CREATE TABLE IF NOT EXISTS` statements. Test backups and upgrades on a copy before a production rollout.

## Backups

The database uses WAL mode. Stop the application or use SQLite's online backup mechanism so the main database and WAL state are captured consistently. Back up:

- the SQLite database and any `-wal`/`-shm` state while coordinated;
- the OPAQUE server material;
- the TOTP encryption key;
- the exact deployment configuration without exposing secret values.

Store database and key backups separately with access logging. A database backup without both keys cannot restore normal operation; a key backup without the database is not a user vault backup.

## Hardening

- Run Docker with automatic security updates for the host and a restricted operator group.
- Restrict access to the Docker socket and Compose directory.
- Do not expose port 8090 or mount the Docker socket into the application container.
- Use a firewall that permits only 80/443 and administrative access.
- Monitor certificate expiry, disk space, SQLite errors, repeated login failures, and container restarts.
