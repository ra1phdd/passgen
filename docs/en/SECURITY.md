<div align="center">

**English** | [Русский](../ru/SECURITY.md)

</div>

# Security model

## What the database contains

SQLite contains:

- usernames, random user IDs, roles, active/blocked status, and timestamps;
- OPAQUE registration records and credential identifiers;
- encrypted vault envelopes and encrypted vault-item ciphertexts;
- hashes of session tokens, CSRF tokens, invitations, and backup codes;
- TOTP secrets encrypted with the server-only TOTP encryption key;
- technical audit events.

SQLite does not contain plaintext master passwords, vault keys, domains, account identifiers, generation rules, or generated service passwords.

## Key separation

- OPAQUE server material authenticates users and must be stored outside SQLite. Losing it makes existing OPAQUE records unusable.
- The browser derives vault and password-generation keys from the OPAQUE export key. The server does not receive those keys.
- TOTP secrets use a separate AES-256-GCM key from `PASSGEN_TOTP_ENCRYPTION_KEY`; this key cannot decrypt vault data.
- Session, CSRF, invitation, setup, and backup values are stored only as hashes where persistence is required.

Keep both long-lived server secrets in a secret manager or a root-readable file outside the database. Back them up separately and test restoration. Never put them in Git, a Docker image, a browser bundle, or a support ticket.

## Authentication and sessions

OPAQUE provides password-authenticated key exchange without sending the master password to the server. Sessions use random opaque tokens in HttpOnly, Secure, SameSite=Strict cookies. The server stores only token hashes and applies idle and absolute expiration. Every state-changing request must contain the CSRF token and the exact configured `Origin`.

The composition root applies in-memory IP rate limits to authentication and administrator routes. They are intentionally process-local; a multi-instance deployment needs a shared limiter or an upstream gateway policy.

The first administrator is created with a one-time setup token generated in process memory at startup and emitted once to the configured operator log. It is not stored in SQLite; it expires and is cleared from memory after the administrator session is created. A restart before setup generates a fresh token. Further users require one-time invitations created by an administrator.

TOTP is required for administrators and optional for regular users. A TOTP time step is consumed atomically with login session issuance; the same or an older step cannot open another session. Wait for the next code if signing in again immediately. Backup codes are displayed once and stored only as hashes. There is intentionally no other recovery channel.

## Browser and PWA boundary

The service worker caches only the allowlisted public shell and static assets for its release, not API or `no-store` responses. Raw unlock keys stay in tab memory. An encrypted reload handoff requires a wrapping key derived by the server from the current session cookie and the tab nonce, after checks for session validity, CSRF, and MFA where enabled. A failed check leaves the vault locked. This is not a boundary against arbitrary same-origin code; already loaded data and locally generated passwords also depend on the browser enforcing its own lock.

The browser clears the in-memory unlock at the earliest of its local inactivity deadline and the last confirmed server idle or absolute deadline. An open visible vault checks the current session about once a minute and when returning to the tab, without extending server idle time. Without a successful server response, the browser cannot know about a remote revocation or newer server activity: it may lock early but does not extend its last confirmed deadline. A suspended page cannot run cleanup until it resumes; on return and before delivering a click or key event, it checks the deadline again. Locking does not undo information already copied or captured outside the app.

The application cannot defend against a fully compromised server that serves a modified JavaScript bundle. Such a server can capture a master password before OPAQUE processing. Protect the deployment host, image supply chain, TLS keys, OPAQUE material, and TOTP key. A separately audited browser extension or offline client would be needed for a stronger server-compromise boundary.

## Production checklist

- Set `PASSGEN_ALLOW_EPHEMERAL_SECRETS=false`.
- Use a stable, high-entropy OPAQUE material value and a separate 32-byte TOTP encryption key.
- Set `PASSGEN_PUBLIC_ORIGIN` to the exact HTTPS origin users open.
- Keep `PASSGEN_COOKIE_SECURE=true`.
- Terminate HTTPS with a current certificate and send HSTS.
- Do not publish the backend listener to the Internet.
- Restrict database and secret-file permissions.
- Back up SQLite together with both external secrets, but store them in separate protected locations.
- Review logs for accidental secret exposure; setup tokens are sensitive and should be handled as credentials.
- Keep the built-in auth/admin rate limits enabled; add shared or edge rate limiting before horizontal scaling.
- Rebuild from a pinned, reviewed source revision and scan dependencies before release.
