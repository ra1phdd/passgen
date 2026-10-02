# Threat model

## Assets

- User master passwords and OPAQUE authentication records.
- Vault domains, account identifiers, generation rules, and derived service passwords.
- OPAQUE server material and TOTP encryption key.
- Session cookies, CSRF tokens, invitations, setup tokens, and backup codes.
- Database integrity and user isolation.

## Adversaries and coverage

| Adversary | Covered by design | Notes |
| --- | --- | --- |
| SQLite copy or read-only database leak | Yes, for vault plaintext | Ciphertexts, token hashes, and OPAQUE records are not enough to derive the master password or service passwords. |
| Curious application administrator | Yes for other users' vaults | Admin APIs expose user metadata only; vault requests are owner-scoped and admin access requires TOTP. |
| Stolen session cookie | Partially | Secure/HttpOnly/SameSite cookies, CSRF, idle timeout, absolute timeout, and session revocation reduce exposure. TLS and host security remain required. |
| Forged invitation or setup token from SQLite | Yes | Only hashes are stored; values are random, one-time, and expiring. |
| Database modification | Partially | SQLite integrity and authenticated ciphertexts detect many record tampering cases; operational file permissions and backups are still required. |
| Malicious or fully compromised backend | No | The backend can ship JavaScript that captures a master password and can deny service or alter responses. |
| Compromised user device/browser | No | Malware, extensions, or browser debugging tools can read plaintext while the page is open. |
| Weak user master password | Partially | Registration enforces minimum length, uppercase, special character, and common-password rejection. Users still choose the entropy. |

## Important attack paths

### Database theft and offline guessing

OPAQUE prevents the database record from becoming a conventional password hash, and the vault ciphertext is keyed from the OPAQUE export key. The attacker still learns metadata such as row counts, ciphertext sizes, and usernames. A stolen OPAQUE server key plus database is a more serious incident and requires credential rotation and user notification.

### Administrator access

The admin list, invitation, block, and delete endpoints never return vault ciphertexts for another user. The vault handler validates the session owner before list, put, or delete. Administrator login and vault access require TOTP setup, preventing an accidentally unprotected initial admin session.

### Cross-site request forgery

Mutating authenticated requests require a readable CSRF cookie, matching `X-CSRF-Token`, and an exact configured `Origin`. Cookies use SameSite=Strict. Reverse proxies must preserve the public origin and must not rewrite or inject browser `Origin` values.

### Client-side generation

Generation is deterministic for a given export-derived key and context, but the service password is never serialized into an API request. Rules are authenticated as part of each encrypted record. An old ciphertext cannot be silently changed without AES-GCM authentication failure.

## Residual risk and response

No recovery path exists by design. If the OPAQUE material, TOTP key, database, or host is compromised, stop public access, preserve logs and a forensic copy, rotate the affected secret, revoke sessions, and require users to rotate service passwords generated from the affected vaults. Do not attempt to recover a master password from SQLite.
