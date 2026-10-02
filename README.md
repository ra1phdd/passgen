# Passgen

Passgen is a self-hosted password generator for people who do not want service passwords stored anywhere. A password is derived in the browser from a master password, a canonical domain, an account identifier, and the selected domain rules. The generated value is kept only in browser memory until the user closes it.

[Русская версия](README.ru.md)

## Features

- Multiple independent users with invite-only registration.
- OPAQUE password-authenticated key exchange. The server does not receive or store the master password.
- Browser-side AES-GCM vault encryption and deterministic HMAC-SHA-256 password generation.
- SQLite stores encrypted vault records and authentication metadata, never plaintext domains, account identifiers, rules, or generated service passwords.
- Optional TOTP for users and mandatory TOTP for administrators, with one-time backup codes.
- Per-domain rules for length, digits, and special characters.
- Client-side sorting and search by domain/account.
- User blocking, deletion, one-time invitations, and administrator isolation from user vaults.
- PWA shell caching without caching API responses or vault data.
- Two Go HTTP servers: an API server and a frontend server that proxies `/api/` to the API.
- Direct TLS or operation behind a trusted reverse proxy such as the included Nginx configuration.

## Security boundary

The design protects vault contents if the SQLite database is copied and prevents normal administrators from reading or generating another user's passwords. It does not protect against a fully compromised application server that replaces the JavaScript bundle or observes a user's browser: that server could capture a master password. Use HTTPS, protect the OPAQUE and TOTP keys outside SQLite, keep the image and host patched, and review deployments accordingly.

There is no master-password recovery. Losing a master password makes that user's vault unrecoverable. Reloading the page also clears the browser-held vault key, so the user must authenticate again.

## Quick start

Requirements: Go 1.27.1 or newer, Node.js 22 or newer, npm, and a browser with WebCrypto and WebAssembly support.

```bash
cp .env.example .env
go run ./cmd/opaque-keygen
openssl rand -hex 32
```

Put the first command's output into `PASSGEN_OPAQUE_SERVER_MATERIAL` and the second command's output into `PASSGEN_TOTP_ENCRYPTION_KEY`. For a local HTTP-only run, set:

```dotenv
PASSGEN_PUBLIC_ORIGIN=http://127.0.0.1:8080
PASSGEN_COOKIE_SECURE=false
PASSGEN_ALLOW_EPHEMERAL_SECRETS=false
```

Build the web client and start both Go servers:

```bash
npm ci --prefix web
npm run build --prefix web
go run ./cmd/main
```

Open <http://127.0.0.1:8080>. On an empty database the setup token is generated once and written to the configured logger. Enter it in the setup form to create the first administrator, then immediately configure TOTP.

For a disposable development instance only, `PASSGEN_ALLOW_EPHEMERAL_SECRETS=true` allows generated server secrets. Never use that mode for a persistent deployment.

## Production deployment

The recommended layout is the included Docker Compose stack:

```bash
cd deploy
cp .env.example .env
# edit the domain, image/build settings, and secret values
mkdir -p nginx/certs
# place fullchain.pem and privkey.pem in nginx/certs/
docker compose build
docker compose up -d
docker compose logs -f passgen
```

The stack exposes Nginx on ports 80 and 443 and keeps the Go listeners on the Compose network. Read [docs/deployment.md](docs/deployment.md) before exposing it publicly.

## Documentation

The documentation index is in [docs/README.md](docs/README.md). It covers the architecture, configuration, API, threat model, development workflow, operations, backups, and production deployment.

## Development checks

```bash
go test ./...
golangci-lint run --fix
golangci-lint run
npm run build --prefix web
docker build --tag passgen:local .
```

The repository follows vertical slices with ports and adapters. `cmd/` is the composition root; business logic belongs under `internal/entities/<entity>/service`.

## License

No license has been selected yet. Add a license file before distributing a public release.
