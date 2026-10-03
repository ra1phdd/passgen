<div align="center">

**English** | [Русский](../ru/API.md)

</div>

# HTTP API

The public API is served by the backend listener and is normally reached through the frontend origin. JSON request bodies reject unknown fields. API errors have the form `{"error":"public message"}`. Authentication uses cookies set by login or registration.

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

Login start accepts `username` and `message`; login finish accepts `transaction` and `message`. A successful login returns `user`, `csrf_token`, and the encrypted vault `envelope`. When TOTP is enabled it first returns `requires_totp: true`, a short-lived `challenge`, and a pre-auth `csrf_token`; the browser sends that token in the `X-CSRF-Token` header when posting the challenge and code to `/api/auth/totp/verify`. TOTP verification returns the authenticated user, session CSRF token, and encrypted vault envelope.

After login, the web client stores the local vault unlock material in IndexedDB with a 15-minute inactivity limit. A page reload can therefore reuse the active server session without asking for the master password or TOTP again. Logout, session failure, and idle expiry clear the local record; it does not replace server authentication.

## Authenticated user endpoints

All mutating requests require the `X-CSRF-Token` header to match the `csrf` cookie and the configured public `Origin`.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/me` | Return public user metadata. |
| `POST` | `/api/auth/logout` | Revoke the current session and clear cookies. |
| `POST` | `/api/auth/totp/setup` | Create a TOTP secret, QR data URI, and one-time backup codes. |
| `POST` | `/api/auth/totp/confirm` | Confirm a six-digit TOTP code and enable TOTP. |
| `GET` | `/api/vault/items` | Return owner-scoped opaque item metadata and ciphertexts. |
| `PUT` | `/api/vault/items/{id}` | Create or replace an owner-scoped encrypted record. |
| `DELETE` | `/api/vault/items/{id}` | Delete an owner-scoped encrypted record. |

Vault `PUT` accepts `id`, `nonce`, `ciphertext`, and `version`, all produced in the browser. Vault `GET` returns `{ "items": [...], "envelope": "..." }`; the backend never interprets the ciphertext. Administrators cannot use these endpoints until TOTP is enabled.

## Administrator endpoints

Administrator endpoints require an active administrator session with TOTP enabled. They return metadata only and never return another user's vault records.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/admin/users` | List user IDs, usernames, roles, status, and TOTP state. |
| `POST` | `/api/admin/invitations` | Create one random, expiring invitation token. The clear token is returned once. |
| `GET` | `/api/admin/invitations` | List invitation metadata without token hashes. |
| `DELETE` | `/api/admin/invitations/{id}` | Revoke an unused invitation. |
| `GET` | `/api/admin/sessions` | List active session metadata without token or CSRF hashes. |
| `DELETE` | `/api/admin/sessions/{id}` | Revoke one active session. |
| `POST` | `/api/admin/users/{id}/block?value=true` | Block or unblock a user. |
| `DELETE` | `/api/admin/users/{id}` | Cascade-delete a user and owned records. The active administrator cannot delete itself. |

## Browser contract

The bundled React client is the supported client. It performs OPAQUE, HKDF, AES-GCM, sorting, normalization, and password generation in the browser. A third-party client must preserve the same OPAQUE identity, vault associated data, format version, and generation context to remain compatible.
