<div align="center">

**English** | [Русский](../ru/ARCHITECTURE.md)

</div>

# Architecture

## Runtime topology

Passgen is one Go process with two HTTP listeners:

```text
Browser → HTTPS → Nginx (production)
  ├─ UI and assets → Go frontend :8080
  └─ API → Go backend :8090 → SQLite (WAL, one pooled connection)
```

Nginx is the public origin in the production Compose stack. It sends API requests directly to the private backend and replaces client IP forwarding headers. In standalone mode, the Go frontend serves assets and proxies API requests to the backend listener. Neither topology needs a published backend port.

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
5. The server creates an HttpOnly session cookie and a readable CSRF cookie. Raw unlock keys stay in tab memory. On reload, the same tab can restore them from an encrypted `sessionStorage` handoff after the server revalidates the session. No raw vault keys or master password are stored in browser storage.
6. Administrative endpoints require a session that has itself passed MFA. The initial administrator can enroll TOTP with a restricted session; successful enrollment rotates that session. Users with TOTP complete a second login challenge.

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
