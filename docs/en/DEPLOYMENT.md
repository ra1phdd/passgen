<div align="center">

**English** | [Русский](../ru/DEPLOYMENT.md)

</div>

# Production deployment

## Recommended topology

Use the files in `deploy/`:

```text
Internet :443/:80 → Nginx (TLS, redirect, security headers)
                      ├─ UI/assets → Passgen :8080
                      └─ API       → Passgen :8090 → named volume /var/lib/passgen/passgen.db
```

Only Nginx publishes ports. It sends API requests directly to the private backend without removing the prefix or query string. Passgen trusts forwarding headers only from Nginx's fixed Compose address. Nginx replaces the incoming client-IP headers with its TCP peer address; this topology assumes Nginx is the Internet-facing edge.

## First deployment

1. Point DNS at the host and choose the public hostname.
2. Copy `deploy/.env.example` to `deploy/.env`. Set `PASSGEN_DOMAIN` to the hostname only and `PASSGEN_SECRETS_DIR` to the absolute path of a protected directory outside the checkout. Do not put key values in `.env`.
3. Prepare the two key files as described below. If upgrading an existing deployment, **reuse the exact current values** instead of generating new keys.
4. Put a trusted certificate and private key at `deploy/nginx/certs/fullchain.pem` and `deploy/nginx/certs/privkey.pem`. Keep the private key readable only by the deployment operator.
5. Build and start the stack:

   ```bash
   cd deploy
   docker compose config --quiet
   export PASSGEN_REVISION="$(git rev-parse HEAD)"
   docker compose build
   docker compose up -d
   docker compose ps
   docker compose logs -f passgen
   ```

6. Open `https://$PASSGEN_DOMAIN` (add `PASSGEN_BASE_PATH` if configured), read the one-time setup token from the `passgen` log, create the first administrator, and configure TOTP before creating invitations.

The setup token is a credential. Do not paste it into an issue, chat, or permanent log archive. Successful setup consumes the token.

### Key files

For a **new deployment only**, run from the repository root. This is an example for rootful Docker on Linux; `PASSGEN_SECRETS_DIR` in `deploy/.env` must match `secret_dir`:

```bash
(
  set -eC
  umask 077
  secret_dir=/var/lib/passgen-secrets
  sudo install -d -o "$(id -u)" -g "$(id -g)" -m 0700 "$secret_dir"
  go run ./cmd/opaque-keygen > "$secret_dir/opaque_server_material"
  openssl rand -hex 32 > "$secret_dir/totp_encryption_key"
  sudo chgrp 65532 "$secret_dir/opaque_server_material" "$secret_dir/totp_encryption_key"
  chmod 0440 "$secret_dir/opaque_server_material" "$secret_dir/totp_encryption_key"
)
```

Each regular file holds only its existing hex value (a final newline is fine; the TOTP key can also be base64url). Compose mounts the files read-only only in Passgen. The environment contains `file://` references, not key values. Local Compose bind mounts may not remap file ownership/mode. On other Docker setups, verify that the mapped UID/GID `65532:65532` can read both files while host access remains restricted. Check path metadata and application startup, not the contents; do not make an unprotected host directory or key file world-readable.

**Converting an existing `.env`:** after taking separate backups of SQLite and both keys, use a private editor or your secret manager to transfer the exact current `PASSGEN_OPAQUE_SERVER_MATERIAL` and `PASSGEN_TOTP_ENCRYPTION_KEY` values to the two files. Do not source `.env`, echo keys, or pass them as command arguments. Set the same directory/file permissions, set `PASSGEN_SECRETS_DIR`, remove the old value assignments, and recreate the application container. Keep the existing Compose project and `passgen_data` volume. Do not change the keys as part of this conversion. If keys were exposed previously, treat it as an incident; key rotation can affect existing logins and TOTP and is not part of this upgrade.

### SQLite volume

The image seeds a new named volume at `/var/lib/passgen` for UID/GID `65532:65532`. SQLite remains at `/var/lib/passgen/passgen.db`. Existing non-empty volumes and bind mounts do not inherit image ownership. If an existing volume is not writable by the runtime user, stop the service, take a consistent SQLite backup, restore it into a **new** volume writable by `65532:65532`, and verify it before switching mounts. Keep the original volume for rollback; do not run `down -v` or recursively change ownership on the original. Never copy a live SQLite database without coordinating its WAL.

## TLS and Nginx

`deploy/nginx.conf` redirects HTTP to HTTPS, limits request bodies, and sends HSTS. Replace the example `server_name` with `PASSGEN_DOMAIN`. Leave `PASSGEN_BASE_PATH` empty for the root or set it to a prefix such as `/passgen` (slash-separated segments of ASCII letters, digits, `.`, `_`, `~`, `-`; no `.`/`..` segments or trailing slash). Compose uses it for the web build, backend routes, and Nginx API location. If it changes, rebuild and recreate both services; open the UI at the prefix and check `<prefix>/api/health`. Preserve the browser's `Origin` header and never include the prefix in `PASSGEN_PUBLIC_ORIGIN`.

The Go process runs with `PASSGEN_COOKIE_SECURE=true` and `PASSGEN_PUBLIC_ORIGIN=https://<domain>`. Do not set `PASSGEN_COOKIE_SECURE=false` behind production HTTPS.

## Upgrades

1. Back up the database and both external secret values.
2. Review the source and dependencies. Run `make check` from a clean checkout with web dependencies, Python, Docker Compose and the Go linter available. Set `PASSGEN_REVISION` to its Git revision before building the image.
3. Build the new image and run `docker compose up -d`.
4. Check the service logs, `<prefix>/api/health`, `<prefix>/api/ready`, the public frontend assets and a login/generation flow on the exact image to be released.
5. Keep the previous image available for rollback. Never roll back without considering SQLite schema changes.

The application applies SQLite migrations at startup. Test backups and upgrades on a copy before a production rollout.

### SQLite migration 00006: preflight and recovery

Stop all writers before cutover; do not run the old and new binaries against the same database. Take a consistent SQLite snapshot before starting the new binary, keep it unchanged with matching key and configuration backups, and rehearse on a separate working copy. Run this read-only check on the snapshot (`SNAPSHOT_DB` must name an existing file):

```bash
sqlite3 -readonly -bail "$SNAPSHOT_DB" 'PRAGMA integrity_check; PRAGMA foreign_key_check;'
```

Require a zero exit status and only `ok` on stdout. `foreign_key_check` reports one row per violation (child table, rowid, parent table, FK index); a legacy connection without FK enforcement may have left rows that refer to deleted accounts. Migration `00006` refuses orphaned `vault_items` before rebuilding the table; it does not delete them. Earlier migrations may already have committed, so a failed startup is not proof the database is still at its original version.

If violations are reported, stop the rollout. An authorized operator should investigate the listed tables and rowids privately, without exporting payloads or credentials to logs. Recover an affected account only from a verified matching backup and with explicit approval; do not create a replacement owner or reassign a vault row (encryption binds it to its original owner and item ID). If a row is confirmed to belong to an intentionally deleted account, preserve it in the unchanged, access-restricted snapshot and, only with approval, remove the exact reviewed row on the working copy in a transaction. If ownership or disposition is unclear, leave the rows untouched and do not upgrade. Repeat both checks on the working copy, then test upgrade, login, and vault access before switching volumes.

### Rollback across migration 00006

**Do not just restart the old image on the upgraded volume.** The previous Go `Put` uses `ON CONFLICT(id)` and requires a globally unique item ID; `00006` replaces this with `UNIQUE (user_id, id)`. Prefer restoring the unchanged pre-upgrade snapshot to a new volume with the matching old image and keys when no writes need to be retained. Restoring that snapshot discards all later writes; preserve the current volume, agree on the recovery point, and reconcile later changes before reopening traffic.

If later writes must be retained, stop all writers, take a second consistent backup, and use only a disposable copy (`ROLLBACK_DB`). The following is for the preceding release at schema version **2**; verify the previous image expects that version. Run from the repository root at the exact upgraded revision, not from the previous image. The example uses Goose `v3.28.0` and a plain absolute path without URI metacharacters for `ROLLBACK_DB`:

```bash
(
  set -eu
  test -f "$ROLLBACK_DB"
  checks=$(sqlite3 -readonly -bail "$ROLLBACK_DB" 'PRAGMA integrity_check; PRAGMA foreign_key_check;')
  test "$checks" = ok
  duplicates=$(sqlite3 -readonly -bail "$ROLLBACK_DB" \
    'SELECT count(*) FROM (SELECT id FROM vault_items GROUP BY id HAVING count(*) > 1);')
  if [ "$duplicates" != 0 ]; then
    printf '%s\n' 'Rollback blocked: vault item IDs are not globally unique.' >&2
    exit 1
  fi
  migrations=internal/entities/vault/repository/sqlite/migrations
  GOOSE_DRIVER= GOOSE_DBSTRING= goose -env none -table goose_db_version -dir "$migrations" \
    sqlite3 "$ROLLBACK_DB?_pragma=foreign_keys(1)" down-to 2
  version=$(sqlite3 -readonly -bail "$ROLLBACK_DB" \
    'SELECT version_id FROM goose_db_version ORDER BY id DESC LIMIT 1;')
  test "$version" = 2
  checks=$(sqlite3 -readonly -bail "$ROLLBACK_DB" 'PRAGMA integrity_check; PRAGMA foreign_key_check;')
  test "$checks" = ok
)
```

If duplicate IDs exist, stay on the new schema and fix forward, or restore the pre-upgrade snapshot with explicit acceptance of data loss. Do not delete, merge, or rename conflicting vault items to force the downgrade. Goose runs each migration separately: a failed `down-to` may have reverted newer migrations before reaching `00006`. Discard a failed rehearsal copy, not the original. Even on success, the downgrade drops newer migration state (including vault creation receipts and newer session/TOTP metadata); confirm that loss is acceptable. On the isolated downgraded copy, verify login, vault read **and write**, and revoke restored sessions before reopening traffic. Do not let the new binary start on a downgraded volume: it would automatically reapply the new migrations.

### Release evidence and signature

`make check` runs the same `check-code` and `check-image` targets as the **Checks** workflow. It rejects high or critical npm advisories before building images. With pinned tools (`make ci-tool-versions`) and a clean checkout, it exports and smoke-tests OCI archives for `/` and `/passgen`, including SPDX SBOM and BuildKit provenance. Set `EVIDENCE_DIR` to keep the outputs. A dirty checkout requires an explicitly reviewed plain USTAR `EVIDENCE_CONTEXT` and produces `-dirty` evidence, not release artifacts. On GitHub, verify the `verify` and `image` jobs on the candidate commit and configure both as required checks before relying on them for merges.

An operator can sign an already verified evidence bundle offline. Pass a full expected revision, the index digest obtained via a trusted channel, the platform, and the actual base path (use `--prefix ''` for `/`). Use a dedicated PEM RSA key of at least 2048 bits; the signer reads an unencrypted private key file, so keep it in protected, access-controlled storage, outside the checkout and CI artifacts. The verifier must obtain the public key independently, not trust a key shipped with the bundle.

```bash
python3 -B deploy/tools/sign_image_evidence.py sign "$EVIDENCE_DIR/subpath" \
  --revision "$REVISION" --platform linux/amd64 --prefix /passgen --index-digest "$INDEX_DIGEST" \
  --private-key "$SIGNING_KEY" --signature "$SIGNATURE"
python3 -B deploy/tools/sign_image_evidence.py verify "$EVIDENCE_DIR/subpath" \
  --revision "$REVISION" --platform linux/amd64 --prefix /passgen --index-digest "$INDEX_DIGEST" \
  --public-key "$TRUSTED_PUBLIC_KEY" --signature "$SIGNATURE"
```

If the original build-context tar is available, pass `--context` to bind the verification to those bytes. The detached signature covers the verified OCI archive digest and its receipt. It is not a registry signature or evidence of a trusted hosted builder on its own. Do not deploy when signature or evidence verification fails.

For GitHub-hosted provenance, explicitly enable both repository variables `PASSGEN_UPLOAD_OCI_EVIDENCE` and `PASSGEN_ATTEST_OCI_EVIDENCE` on a repository that supports artifact attestations. On a successful push to `main`, the separate `attest` job downloads and revalidates the two tested archives, then attests their exact bytes with GitHub's workload identity. It neither runs for pull requests nor publishes to an image registry. Verify the archive against the intended repository, workflow, branch and source revision:

```bash
gh attestation verify "$OCI_ARCHIVE" --repo "$GITHUB_REPOSITORY" \
  --signer-workflow "$GITHUB_REPOSITORY/.github/workflows/checks.yml" \
  --source-ref refs/heads/main --source-digest "$REVISION" --deny-self-hosted-runners
```

## Backups

The database uses WAL mode. Stop the application or use SQLite's online backup mechanism so the main database and WAL state are captured consistently. Back up:

- the SQLite database and any `-wal`/`-shm` state while coordinated;
- the OPAQUE server material;
- the TOTP encryption key;
- the exact deployment configuration without exposing secret values.

Store database and key backups separately with access logging. A database backup without both keys cannot restore normal operation; a key backup without the database is not a user vault backup.

### Restore rehearsal

Rehearse on an isolated instance, not on the existing volume. Use a copy of the snapshot and the original matching key material, verify `PRAGMA integrity_check` and `PRAGMA foreign_key_check` on the copy, and verify that the application can open the restored schema. Keep ingress restricted and have an authorized operator revoke sessions restored from the snapshot before reopening it. Check an existing user's OPAQUE login, MFA, and vault decryption, and record the time to restore and the time of the snapshot. Do not copy a live main database file without its consistent WAL state.

The repository's `deploy/tests/restore_drill.cjs` exercises the process with a disposable Docker volume, new synthetic keys, and a real browser. It takes the local image tag and optional base path as arguments. Run from the repository root with `sqlite3`, Go, Docker, and `playwright-core` available; `PASSGEN_PLAYWRIGHT_MODULE` and `PASSGEN_CHROME` can point at an isolated installation and browser binary. It does not accept a path to an existing database or keys.

## Hardening

- Run Docker with automatic security updates for the host and a restricted operator group.
- Restrict access to the Docker socket and Compose directory.
- Do not expose port 8090 or mount the Docker socket into the application container.
- Use a firewall that permits only 80/443 and administrative access.
- Monitor certificate expiry, disk space, SQLite errors, repeated login failures, and container restarts.
