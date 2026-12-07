<div align="center">

**English** | [Русский](../ru/API.md)

</div>

# HTTP API

The public API is served by the backend listener and is normally reached through the frontend origin. JSON request bodies reject unknown fields. Every JSON error response includes a safe `error` message and a stable `code`, for example `{"error":"CSRF token is missing or invalid; reload the page and sign in again","code":"csrf_invalid"}`. Origin/CSRF failures use `origin_mismatch` or `csrf_invalid`; rate limiting uses `rate_limit_exceeded`; unknown routes use `route_not_found`; other codes are derived from the static public error message. Internal exception text and secrets are never returned. Authentication uses cookies set by login or registration.

## Public endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Liveness response: `{"ok":true}`. |
| `GET` | `/api/setup/status` | Returns `{"setup_required":true|false}`. |
| `POST` | `/api/auth/register/start` | Start setup or invite registration. |
| `POST` | `/api/auth/register/finish` | Store the OPAQUE record and encrypted vault envelope; creates a session. |
| `POST` | `/api/auth/login/start` | Start OPAQUE login. |
| `POST` | `/api/auth/login/finish` | Finish OPAQUE login or return a TOTP challenge. |
| `POST` | `/api/auth/totp/verify` | Finish a TOTP or backup-code challenge. |

Registration start accepts `token`, `username`, `message`, and `setup`. Registration finish accepts `token`, `transaction`, `record`, `envelope`, and `setup`. OPAQUE messages, records, and envelopes are raw URL-safe base64 values produced by the bundled WASM client.

Login start accepts `username` and `message`; login finish accepts `transaction` and `message`. A successful login returns `user`, `csrf_token`, `mfa_verified` and the encrypted vault `envelope`. When TOTP is enabled, login finish first returns `requires_totp: true`, a five-minute `challenge` and a pre-auth `csrf_token`. For `/api/auth/totp/verify`, send `{"challenge":"…","code":"…"}`, the configured `Origin`, the `totp_csrf` cookie and the matching `X-CSRF-Token` header. The proof is bound to the challenge; a new challenge in the same browser replaces the pre-auth cookie without changing the existing session or its `csrf` cookie. Successful verification issues normal session cookies and returns `mfa_verified: true`.

Reloading an unlocked vault in the same tab can resume it without a new sign-in. The browser presents an encrypted handoff and checks the existing server session, including MFA where enabled. Without a valid handoff the vault stays locked. Input in the visible vault renews the idle timeout (15 minutes by default); reload and passive status checks do not renew it or extend the absolute session lifetime.

## Authenticated user endpoints

Authenticated mutations require the configured public `Origin` and an `X-CSRF-Token` header matching both the `csrf` cookie and the stored session proof.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/me` | Return public user metadata and the current session’s `mfa_verified` flag. |
| `GET` | `/api/auth/session` | Check the current session and read its deadlines without recording activity or setting cookies. |
| `POST` | `/api/auth/logout` | Revoke the current session and clear cookies. |
| `POST` | `/api/auth/totp/setup` | Create a pending attempt; return `enrollment_id`, `secret`, `uri`, `qr_data` and `backup_codes`. |
| `POST` | `/api/auth/totp/confirm` | Confirm `{"enrollment_id":"…","code":"123456"}` using the same session. |
| `GET` | `/api/vault/items?limit=64` | Return a page of the caller's encrypted records. Pass `next_cursor` as `cursor` until absent. |
| `POST` | `/api/vault/items` | Create the record by client-generated `id`; retry the same ID with exactly the same encrypted payload. |
| `POST` | `/api/auth/vault-import/start` | Start a fresh OPAQUE master-password proof for the current session. |
| `POST` | `/api/auth/vault-import/finish` | Finish the proof and issue a single-use import grant without replacing the session. |
| `POST` | `/api/vault/import` | Atomically add missing encrypted records to the current account. Requires the grant in `X-Vault-Import-Proof`. |
| `PATCH` | `/api/vault/items/{id}` | Replace only the caller's existing record if the supplied `revision` still matches. |
| `PUT` | `/api/vault/items/{id}` | Legacy upsert; body `id` must match the path. Do not use for conflict-safe edits. |
| `DELETE` | `/api/vault/items/{id}` | Delete an owner-scoped encrypted record. |

Each setup supersedes the previous pending attempt and expires after ten minutes. The secret and backup codes only become active together when confirmation succeeds. An expired or superseded attempt, an attempt from another session, or setup after TOTP has been enabled returns `409` (`totp_enrollment_changed`). Confirmation atomically revokes the account’s unverified sessions and issues new `session` and `csrf` cookies. The response is `{"enabled":true,"mfa_verified":true,"csrf_token":"…"}`; use the new token for later writes. Save the backup codes from the confirmed setup; the server does not return them again.

Session issuance responses (registration, completed login including TOTP, and TOTP enrollment confirmation) also include `session`; a pre-auth TOTP challenge does not. `GET /api/auth/session` returns the same object directly: `id` is a non-credential session identifier, `server_time_ms`, `expires_at_ms` and `idle_expires_at_ms` are Unix milliseconds, and `idle_timeout_ms` is the configured inactivity interval in milliseconds. Use the earlier of the two expiries. The read is `no-store` and returns `401` if the account or session is no longer active, and `503` if session validation is unavailable. Unlike `/api/me`, it does not extend idle time.

Vault records use base64url `nonce` (12 bytes decoded) and `ciphertext` (16–4096 bytes decoded), format `version` 1 (the default), and an ID up to 128 bytes. `revision` is an opaque edit token, not a format version. POST returns a revision with `201`, or `200` for an exact retry; PATCH returns the new revision. `409` means the record or creation attempt has changed: reload rather than overwrite blindly. SQLite enforces up to 10,000 records and a 16 MiB encrypted payload budget per owner without discarding existing records.

A paged GET returns `items`, with `envelope` on the first page, optional `next_cursor`, and optional `unreadable` count for records not safe to return. The legacy GET without paging arguments returns one complete response only if it fits the legacy limits; otherwise it returns `413` with `vault_pagination_required`, never a silent partial list. The backend does not decrypt the vault.

An import sends `{"items":[{"id":"…","version":1,"nonce":"…","ciphertext":"…"}]}` and returns `added`, `skipped`, and `conflicts`. It never overwrites an existing record. A missing ID still protected by a create-retry receipt counts as a conflict until that receipt expires. The grant is bound to the current session, is valid for up to 30 seconds, and is consumed when the server authorizes the request headers, before reading the body. After a lost response, check the vault before retrying and obtain a new proof. The browser verifies the backup locally. The server receives only encrypted records, not the backup file or its keys. The backend allows up to 60 seconds to receive the authorized body and the web app waits up to 95 seconds for the result. If you use your own reverse proxy, allow a 32 MiB request body **only** on the exact import route, including the base path if configured, and forward the headers and body as they arrive, without request buffering.

For duplicate checking, the browser may send `X-Vault-Import-Snapshot`: the unpadded base64url SHA-256 digest of the destination's live `(id, revision)` pairs, sorted by UTF-8 ID bytes. Each field is UTF-8 with a big-endian uint32 byte-length prefix. The server verifies the digest in the same write transaction as the import, even for an empty batch. If the vault changed, `409 vault_import_snapshot_changed` means no records were inserted; reread the vault and obtain a fresh import grant. The digest contains no password data.

An imported saved record can use up to 5120 decoded ciphertext bytes to accommodate its saved password. This exception is limited to archived saved-record IDs; ordinary writes retain the 4096-byte limit and the same per-owner quotas apply.

## Administrator endpoints

Administrator endpoints require an active administrator account with TOTP enabled **and** MFA verified in the current session. A session without proof, including any session issued before this upgrade, cannot access these endpoints (`403`, `mfa_reauthentication_required` when TOTP is already enabled). Administrators with TOTP already configured must sign in once again using TOTP or a backup code; those without TOTP can complete enrollment before accessing administration. These endpoints return metadata only, never another user’s vault records.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/admin/users` | List user IDs, usernames, roles, status, and TOTP state. |
| `POST` | `/api/admin/invitations` | Create one random, expiring invitation token. The clear token is returned once. |
| `GET` | `/api/admin/invitations` | List invitation metadata, including `used`, without token hashes. |
| `DELETE` | `/api/admin/invitations/{id}` | Revoke an unused invitation. |
| `GET` | `/api/admin/sessions` | List active sessions with `username` and a `current` flag, without token or CSRF hashes. |
| `DELETE` | `/api/admin/sessions/{id}` | Revoke one active session. |
| `POST` | `/api/admin/users/{id}/block?value=true` | Block or unblock another user. An administrator cannot block their own account. |
| `DELETE` | `/api/admin/users/{id}` | Cascade-delete a user and owned records. The active administrator cannot delete itself. |

The three administrator list endpoints take `limit` (default 50, maximum 100) and `cursor`. The response retains `users`, `invitations`, or `sessions`, with `next_cursor` only when there is another page. Pass it unchanged to the same endpoint until it is absent. Older clients that ignore the cursor see only the first page. Block/unblock returns `404` for a missing user; revoking a missing or already used invitation is a `204` no-op.

## Browser contract

The bundled React client is the supported client. It performs OPAQUE, HKDF, AES-GCM, sorting, normalization, and password generation in the browser. A third-party client must preserve the same OPAQUE identity, vault associated data, format version, and generation context to remain compatible.
