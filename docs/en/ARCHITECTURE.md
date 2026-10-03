<div align="center">

**English** | [Русский](../ru/ARCHITECTURE.md)

</div>

# Architecture

## Runtime topology

Passgen is one Go process with two HTTP listeners:

```text
Browser
  |
  | HTTPS (Nginx in production)
  v
Frontend listener :8080
  | serves web/dist and proxies /api/
  v
Backend listener :8090
  | auth and vault handlers
  v
SQLite (WAL, one writer connection)
```

The frontend listener is the public application origin. The backend listener is intended to be reachable only from the frontend process or the private container network. In a direct-TLS deployment both listeners may terminate TLS; behind Nginx, TLS terminates at Nginx and the Go listeners use HTTP on the private network.

## Repository layout

```text
cmd/
  main/                 composition root; config, logger, DB, servers
  opaque-keygen/        stable OPAQUE server-material generator
  opaque-wasm/          browser OPAQUE client compiled to WebAssembly
internal/
  core/
    config/             environment and file configuration
    domain/             shared domain primitives when needed
    opaque/              transport-neutral OPAQUE server adapter
    security/            server-side AES-GCM and TOTP
  entities/
    auth/
      service/           authentication and account use cases
      transport/http/    HTTP authentication, TOTP, and admin handlers
    vault/
      service/           domain normalization and password derivation
      repository/sqlite/ opaque SQLite persistence adapter
      transport/http/    owner-scoped encrypted record API
web/
  src/                   React UI and browser cryptography
  public/                OPAQUE WASM, WebAssembly runtime, PWA assets
deploy/                  Docker Compose and Nginx production layout
docs/                    project and operations documentation
```

`cmd/*` only wires concrete adapters. Use cases live in entity services and do not depend on HTTP. HTTP handlers validate transport input, authenticate the request, call a service/repository, and map errors to public responses.

## Authentication flow

1. The browser starts OPAQUE registration or login in `opaque.wasm`.
2. The browser sends only serialized OPAQUE messages to the API.
3. The server stores an OPAQUE registration record, credential identifier, and an encrypted vault envelope. It never stores the master password.
4. A successful OPAQUE exchange returns an export key to the browser. The browser derives an AES-GCM vault key and an HMAC password-generation key with HKDF-SHA-256.
5. The server creates an HttpOnly session cookie and a readable CSRF cookie. After a successful login, including the TOTP challenge, the browser stores the current vault unlock material in IndexedDB with a 15-minute local inactivity timestamp so a normal reload does not require another prompt. The record is removed on logout, session failure, or local idle expiry; it is not stored in localStorage.
6. Administrators must complete TOTP setup before login can create a usable session. Users who enable TOTP complete a second login challenge.

## Vault flow

The browser decrypts every vault record after `GET /api/vault/items`. The API returns only item IDs, nonces, ciphertexts, and format versions. The plaintext record contains the canonical domain, trimmed account identifier, and complete rule set. The browser sorts and searches the decrypted list.

When a user creates or changes a record, the browser encrypts it with AES-256-GCM using a fresh nonce and sends the ciphertext through `PUT`. When the user clicks generate, the browser derives the password with HMAC-SHA-256 and rejection sampling. The generated value is not sent to the backend and is not written to SQLite.

## Data ownership

- `auth` owns users, sessions, invitations, setup tokens, TOTP state, and administrative actions.
- `vault` owns opaque encrypted records and owner isolation.
- The browser owns plaintext vault data and derived keys while the page is open.
- SQLite is an adapter. It does not interpret ciphertext or implement password-generation rules.

## Design constraints

- Domain rules are limited to length (6-128), digits, and special characters. Uppercase and lowercase letters are always enabled. The default length is 18; digits and special characters are enabled by default.
- Domain normalization uses `golang.org/x/net/idna` on the server and equivalent hostname handling in the client.
- Password generation context includes the normalized domain, account identifier, and every rule field. Replacing a rule set therefore permanently changes the derived password.
- SQLite foreign keys cascade user deletion to vault records, sessions, invitations, backup codes, and related metadata.
