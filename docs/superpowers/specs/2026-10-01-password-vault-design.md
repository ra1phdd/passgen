# Password Vault Generator Design

## Goal

Build a public HTTPS web application that lets independent users derive service passwords from a master password, canonicalized domain, account identifier, and per-domain generation rules without storing service passwords.

## Scope and threat model

The application is deployed publicly under a domain. It protects against SQLite theft and administrators who can inspect normal application data. A fully compromised backend that can replace the JavaScript client is outside the model: that server can capture a user's master password. A separate trusted client or browser extension would be required to prevent that attack.

There is no master-password recovery. Losing it makes the existing vault irrecoverable. There is no offline generation; the installed PWA requires an active server session.

## Architecture

The backend and frontend are separate Go servers. The frontend serves a built React application and PWA shell. The backend serves the API and owns SQLite. Each server supports either direct TLS or operation behind a reverse proxy, selected through environment variables. In proxy mode, trusted proxy configuration is explicit.

The browser performs all vault decryption, client-side sorting, and password generation. The backend sees a username, session metadata, record counts/sizes, and encrypted payloads, but never plaintext domains, account identifiers, rules, vault keys, master passwords, or service passwords.

## Authentication and cryptography

- Authentication uses a standards-compliant OPAQUE/PAKE flow. The server stores only an OPAQUE registration record; its OPAQUE secret is outside SQLite.
- The browser derives the vault decryption key from the successful OPAQUE export key. The vault envelope contains a random vault key and versioned KDF metadata.
- Vault records use AES-256-GCM in the browser with a unique random nonce and authenticated context containing format version, user identity, and record type.
- TOTP secrets are encrypted only on the backend with a separate AES-256-GCM key from environment/secret management. This key cannot decrypt vault data.
- Service passwords use versioned HKDF/HMAC-SHA-256 derivation and rejection sampling. The password is created only in browser memory.
- Generation context includes canonical domain, trimmed account identifier, and the complete current domain rule set. Changing rules replaces the old rule set and changes the derived password permanently.

The default fixed symbol alphabet is `!@#$%^&*_-+=`. Sites that reject one or more of these symbols must disable symbols for that domain; per-symbol custom alphabets are out of MVP scope.

## Canonicalization and password rules

- Domain input is trimmed, lowercased, converted from Unicode to ASCII/Punycode, and normalized to a hostname by removing scheme, path, port, and a final dot. Invalid or empty hostnames are rejected.
- Account identifiers are trimmed at the edges, preserve internal case and characters, and must not be empty.
- Usernames are lowercase ASCII values using `a-z`, `0-9`, `_`, and `-`, length 3–32.
- Domain rules contain only length (6–128, default 18), digits enabled, and symbols enabled. Uppercase and lowercase ASCII letters are always enabled. Digits and symbols are enabled by default.
- If a class is enabled, generation guarantees at least one character from that class. Impossible rule combinations are rejected before saving.
- A new domain uses the defaults until its rules are changed in the advanced generation block or domain-rules view.

## Data model and authorization

SQLite stores only technical metadata and ciphertexts:

- `users`: random ID, username, role, status, OPAQUE record, encrypted TOTP secret, timestamps.
- `vault_items`: user ID, random item ID, nonce, format version, ciphertext, timestamps. Plaintext domain/account/rules are inside the ciphertext.
- `invitations`: hash of a one-time token, expiry, creator, used timestamp.
- `sessions`: hash of a random session token, user ID, idle/absolute expiry, revocation timestamp.
- `backup_codes`: hashes only; clear codes are shown once.
- `audit_events`: technical action, actor, result, and timestamp without secrets or vault payloads.

Registration is invite-only. The first administrator is created through a setup web flow using a one-time token generated and logged at startup; only its hash is stored, it expires, and it is deleted after successful setup. The setup form never logs the administrator's master password.

Administrators can create/revoke invitations, block/unblock users, revoke sessions, and delete users. They cannot read or generate another user's vault. User deletion cascades vault, TOTP, backup codes, sessions, and invitations; the username becomes reusable.

TOTP is mandatory for administrators and optional for regular users. Setup provides an `otpauth://` URI and QR code. The code field uses `autocomplete="one-time-code"` and `inputmode="numeric"`. Users store one-time backup codes themselves; the server stores only their hashes.

## Sessions and HTTP security

Sessions use HttpOnly, Secure, SameSite=Strict cookies. Idle and absolute lifetimes are environment-configurable, defaulting to 15 minutes and 8 hours, with no remember-me option. State-changing requests require a same-origin CSRF token in a request header. Login, setup, registration, TOTP, and administrative operations have rate limits.

The application sends a strict CSP, HSTS when TLS is enabled, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy`, and `frame-ancestors 'none'`. The service worker caches only static shell assets and never caches authenticated HTML, API responses, or vault payloads.

## User experience

The React application provides setup, login, invite registration, vault list, generation, domain rules, TOTP, and administration screens. The vault list is decrypted and sorted by domain in the browser. Generating a password requires domain and account ID; the expandable “Дополнительно” block edits length/digits/symbols. A missing pair is created automatically as an encrypted record. Pairs cannot be edited and can be deleted.

The generated password is shown only after an explicit click, with copy and close actions. It remains visible until manually closed; no timer hides it and the clipboard is not cleared. Logout, reload, and session teardown clear decrypted data and keys from application memory.

## Operations and verification

Environment configuration covers server addresses/ports, TLS certificates and mode, trusted proxy, SQLite path, OPAQUE/TOTP secrets, session/setup/invite lifetimes, rate limits, cookie settings, and logging. SQLite uses migrations, WAL, busy timeout, and parameterized queries. Database backups and OPAQUE/TOTP secrets are managed separately.

Tests cover cryptographic vectors, deterministic generation, normalization, all rule combinations, OPAQUE authentication, TOTP, session expiry, invite/setup one-shot behavior, authorization isolation, deletion cascades, PWA shell caching, client sorting, and memory cleanup. Completion requires `go test ./...` and a clean `golangci-lint run --fix` followed by a verification run.

Out of scope for MVP: master-password recovery, offline generation, vault import/export, rule history, server-side search, and custom per-symbol alphabets.
