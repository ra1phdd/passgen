<div align="center">

**English** | [Русский](../ru/OPERATIONS.md)

</div>

# Operations

## Logs

The logger writes structured records to stdout by default or to `PASSGEN_LOG_FILE`. Logs may contain usernames, operation outcomes, and the one-time setup token. Treat setup logs as sensitive until the first administrator is created. The application must never log master passwords, OPAQUE messages, vault ciphertexts, TOTP secrets, backup codes, or generated passwords.

Use a log collector with access control and a retention period appropriate for authentication events. Redact setup tokens before forwarding logs to third-party systems.

## Health and monitoring

`GET /api/health` returns `{"ok":true}` when the API process and SQLite initialization are available. Monitor it through the public frontend origin and alert on non-200 responses, container restarts, filesystem-full conditions, certificate expiry, and repeated database busy/errors.

Useful operational signals include:

- login and registration failures;
- blocked or deleted users;
- TOTP setup and verification failures;
- invitation creation and expiry;
- SQLite migration/open failures;
- unexpected changes to the OPAQUE or TOTP secret source.

The current process-local limits are five authentication requests per minute with a burst of five and ten administrator requests per minute with a burst of ten, keyed by client IP. They are not a replacement for an edge/WAF policy and do not coordinate between multiple application replicas.

Do not turn these signals into logs containing request bodies or secrets.

## Secret rotation

### TOTP encryption key

Changing `PASSGEN_TOTP_ENCRYPTION_KEY` makes existing encrypted TOTP secrets unreadable. Plan a migration that decrypts every secret with the old key and re-encrypts it with the new key while the application is offline or in a controlled maintenance window. If the old key is lost, users must re-enroll TOTP after an authenticated recovery procedure designed by the operator.

### OPAQUE server material

The OPAQUE material is part of every authentication record's protocol context. Replacing it without a user migration invalidates existing login records. Treat compromise as an incident: stop access, preserve evidence, plan user re-registration, and rotate generated service passwords if the client bundle or master passwords may have been exposed.

### Sessions

Session tokens are revocable. For an incident, revoke sessions through the database or restart with a controlled maintenance action, then require all users to sign in again. Do not delete rows manually without a backup and a documented incident record.

## User deletion

The administrator delete endpoint cascades the user's vault records, sessions, invitations, and backup codes. Deletion is irreversible. Take an authorized audit record before deletion if organizational policy requires it, but never export the user's decrypted vault.

## Incident response

1. Restrict public access while preserving logs and a forensic database copy.
2. Identify whether the incident concerns SQLite, a server secret, a session, the image, Nginx/TLS, or a user device.
3. Revoke sessions and rotate the affected secret when possible.
4. Notify affected users without sending or asking for master passwords.
5. Require service-password rotation for any vault whose browser plaintext or master password may have been exposed.
6. Restore only from a verified backup and record the exact source revision and secret versions.
