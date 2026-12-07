<div align="center">

**English** | [Русский](../ru/OPERATIONS.md)

</div>

# Operations

## Logs

The logger writes structured records to stdout by default or to `PASSGEN_LOG_FILE`. Logs may contain usernames, operation outcomes, and the one-time setup token. Treat setup logs as sensitive until the first administrator is created. The application must never log master passwords, OPAQUE messages, vault ciphertexts, TOTP secrets, backup codes, or generated passwords.

Use a log collector with access control and a retention period appropriate for authentication events. Redact setup tokens before forwarding logs to third-party systems.

## Health and monitoring

`GET /api/health` reports liveness only. `GET /api/ready` returns `200` when the required SQLite tables are readable and the process is not draining, or `503` otherwise. Use the same base path as the application. Check the public HTML and its assets separately: API readiness does not establish that the frontend or TLS works. Alert on non-200 readiness, container restarts, disk-full conditions, certificate expiry, and repeated database errors.

Useful operational signals include:

- login and registration failures;
- blocked or deleted users;
- TOTP setup and verification failures;
- invitation creation and expiry;
- SQLite migration/open failures;
- unexpected changes to the OPAQUE or TOTP secret source.

The current process-local limits are five authentication requests per minute with a burst of five and ten administrator requests per minute with a burst of ten, keyed by client IP. They are not a replacement for an edge/WAF policy and do not coordinate between multiple application replicas.

Do not turn these signals into logs containing request bodies or secrets.

## Export and restore vault records

In an unlocked vault, open **Import and export**. To export password values, choose TXT, CSV, or JSON in **Export**. Choose **Protect with a password (AES ZIP)** and use a strong, separate passphrase to avoid writing an unencrypted file first. The ZIP requires a compatible extractor. An unencrypted export, including any extracted copy, gives anyone who opens it access to the passwords. Do not open the CSV in spreadsheet software; import it into a password manager.

In **Export**, the default `.passgen` format produces a portable, encrypted file and shows a separate recovery key. Store them separately: anyone with both can open the exported passwords without signing in or passing 2FA. The archive does not contain the source vault key or server secrets. Enter the recovery key only in a trusted Passgen client; a server that can replace the web client could capture it.

In **Import**, open a `.passgen` file. The browser uses its recovery key once and confirms the destination account's current master password. In the original account with the same vault key, generated entries keep their rules and remain generated. In another account, the exact passwords become saved, read-only entries encrypted under the destination vault key. You can show, copy, and delete them without the recovery key, but cannot regenerate them or change their rules. Existing entries are not overwritten. Older `.passgen` archives remain readable only with the original vault key. Keep a database and deployment-secrets backup separately to restore the full server, accounts or TOTP. TXT, CSV and JSON are not Passgen import formats.

All entries are selected by default for export and after opening an archive for import. Clear individual boxes or toggle the entire list before confirming. The browser skips a generated entry when the site, login, and generated password all match. Saved entries are skipped if already imported from the same file; a separate export can add another saved copy. The result reports the number of skipped duplicates. An occupied record ID with different data is reported separately as a conflict; nothing is overwritten. If another tab changes the vault during duplicate checking, retry the import to check the new version.

## Secret rotation

### TOTP encryption key

Changing `PASSGEN_TOTP_ENCRYPTION_KEY` makes existing encrypted TOTP secrets unreadable. Plan a migration that decrypts every secret with the old key and re-encrypts it with the new key while the application is offline or in a controlled maintenance window. If the old key is lost, users must re-enroll TOTP after an authenticated recovery procedure designed by the operator.

### OPAQUE server material

The OPAQUE material is part of every authentication record's protocol context. Replacing it without a user migration invalidates existing login records. Treat compromise as an incident: stop access, preserve evidence, plan user re-registration, and rotate generated service passwords if the client bundle or master passwords may have been exposed.

### Sessions

Session tokens are stored in SQLite. An ordinary process or container restart does **not** revoke them. For a targeted incident, use the administrator's session list and revoke each affected session. Verify that a revoked session can no longer use a protected endpoint; do not copy session cookies into incident notes.

If the scope is uncertain or the administrative channel is compromised, keep public access closed. Have the authorized database operator perform a backed-up, documented revocation of all active sessions before reopening access. An application restart alone is not that operation. If restoring an older database, repeat revocation before exposing the restored service: the snapshot may contain sessions revoked after it was taken.

## User deletion

The administrator delete endpoint cascades the user's vault records, sessions, invitations, and backup codes. Deletion is irreversible. Take an authorized audit record before deletion if organizational policy requires it, but never export the user's decrypted vault.

## Offline retention

The service does not automatically delete expired sessions or historical audit events. Set the retention cutoff with the appropriate owner, stop the service, and verify a WAL-consistent backup before cleaning a migrated database. On the host, run the following in a checkout matching the deployment, substituting the approved UTC date and absolute path. Start without `--apply`; it previews one bounded batch and changes no records.

```bash
python3 internal/entities/vault/repository/sqlite/admin_retention.py /absolute/path/to/passgen.db sessions --before YYYY-MM-DD --limit 100
```

Use `audit` instead of `sessions` for the audit log only if its separate retention policy permits it. Add `--apply` only after reviewing the preview; repeat in bounded batches if necessary. Only dates strictly before the UTC cutoff qualify. Live sessions, records at the cutoff, and unrecognized timestamps are retained. Verify integrity before bringing the service back online.

## Incident response

1. Restrict public access while preserving logs and a forensic database copy.
2. Identify whether the incident concerns SQLite, a server secret, a session, the image, Nginx/TLS, or a user device.
3. Revoke sessions and rotate the affected secret when possible.
4. Notify affected users without sending or asking for master passwords.
5. Require service-password rotation for any vault whose browser plaintext or master password may have been exposed.
6. Restore only from a verified backup and record the exact source revision and secret versions.
