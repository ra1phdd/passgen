<div align="center">
<h1>Passgen</h1>
<p>Self-hosted password generator that derives passwords in-browser without storing them anywhere</p>

<p>
    <img src="https://img.shields.io/badge/Go-1.27+-00ADD8?style=flat&logo=go&logoColor=white" alt="Go">
    <img src="https://img.shields.io/badge/Node.js-22+-339933?style=flat&logo=node.js&logoColor=white" alt="Node.js">
    <img src="https://img.shields.io/badge/license-MIT-green" alt="License">
</p>

**English** | [Русский](README.ru.md)
</div>

## Features

- Multiple independent users with invite-only registration.
- OPAQUE password-authenticated key exchange. The server does not receive or store the master password.
- Browser-side AES-GCM vault encryption and deterministic HMAC-SHA-256 password generation.
- SQLite stores encrypted vault records and authentication metadata, never plaintext domains, account identifiers, rules, or generated service passwords.
- Optional TOTP for users and mandatory TOTP for administrators, with one-time backup codes.
- Per-domain rules for length, digits, and special characters.
- Client-side sorting and search by domain/account.
- User blocking, deletion, one-time invitations, and administrator isolation from user vaults.
- PWA with service worker caching and offline support.
- Modern React frontend with TypeScript, Vite, and SCSS.
- Two Go HTTP servers: an API server and a frontend server that proxies `/api/` to the API.
- Direct TLS or operation behind a trusted reverse proxy such as the included Nginx configuration.

## Security boundary

The design protects vault contents if the SQLite database is copied and prevents normal administrators from reading or generating another user's passwords. It does not protect against a fully compromised application server that replaces the JavaScript bundle or observes a user's browser: that server could capture a master password. Use HTTPS, protect the OPAQUE and TOTP keys outside SQLite, keep the image and host patched, and review deployments accordingly.

There is no master-password recovery. Losing a master password makes that user's vault unrecoverable. Reloading the page also clears the browser-held vault key, so the user must authenticate again.

## Quick start

Requirements: Go 1.27.1 or newer, Node.js 22.22.2+ (Node 22 LTS) or a newer supported LTS, npm, Make, and a browser with WebCrypto and WebAssembly support.

```bash
(
  set -eC
  umask 077
  mkdir -p "$HOME/.config/passgen-dev-keys"
  go run ./cmd/opaque-keygen > "$HOME/.config/passgen-dev-keys/opaque_server_material"
  openssl rand -hex 32 > "$HOME/.config/passgen-dev-keys/totp_encryption_key"
)
```

Run the block once for a new local database. Reuse these files on subsequent starts. Configure local HTTP:

```bash
export PASSGEN_OPAQUE_SERVER_MATERIAL="file://$HOME/.config/passgen-dev-keys/opaque_server_material"
export PASSGEN_TOTP_ENCRYPTION_KEY="file://$HOME/.config/passgen-dev-keys/totp_encryption_key"
export PASSGEN_PUBLIC_ORIGIN=http://127.0.0.1:8080
export PASSGEN_COOKIE_SECURE=false
```

Build the web client and start both Go servers:

```bash
make build-frontend
go run ./cmd/main
```

Open <http://127.0.0.1:8080>. On an empty database the setup token is generated once and written to the configured logger. Enter it in the setup form to create the first administrator, then immediately configure TOTP.

For a disposable development instance only, `PASSGEN_ALLOW_EPHEMERAL_SECRETS=true` allows generated server secrets. Never use that mode for a persistent deployment.

## Production deployment

Use [the deployment guide](docs/en/DEPLOYMENT.md) to configure and start the included Docker Compose stack. Only Nginx publishes ports 80 and 443; both Go listeners stay on the Compose network.

## Installation

### Precompiled binaries

Precompiled binaries are not yet available. Follow the building from source instructions below.

### Docker images

For local HTTP only, build from the current source to get a new SQLite volume writable by UID/GID `65532:65532`. Prepare the [key files](docs/en/DEPLOYMENT.md#key-files) first. Compose with TLS is recommended for public use.

```bash
base_path=               # leave empty for /, or set /passgen
secret_dir=/var/lib/passgen-secrets
docker build --build-arg PASSGEN_BASE_PATH="$base_path" -t passgen:standalone .
docker run -d --name passgen-standalone \
  --publish 127.0.0.1:8080:8080 \
  --env PASSGEN_FRONTEND_ADDR=0.0.0.0:8080 \
  --env PASSGEN_BACKEND_ADDR=127.0.0.1:8090 \
  --env PASSGEN_BACKEND_PROXY_URL=http://127.0.0.1:8090 \
  --env PASSGEN_DATABASE_PATH=/var/lib/passgen/passgen.db \
  --env PASSGEN_PUBLIC_ORIGIN=http://127.0.0.1:8080 \
  --env PASSGEN_COOKIE_SECURE=false \
  --env PASSGEN_BASE_PATH="$base_path" \
  --env PASSGEN_OPAQUE_SERVER_MATERIAL=file:///run/secrets/opaque_server_material \
  --env PASSGEN_TOTP_ENCRYPTION_KEY=file:///run/secrets/totp_encryption_key \
  --mount "type=bind,source=$secret_dir/opaque_server_material,target=/run/secrets/opaque_server_material,readonly" \
  --mount "type=bind,source=$secret_dir/totp_encryption_key,target=/run/secrets/totp_encryption_key,readonly" \
  --mount type=volume,source=passgen_standalone_data,target=/var/lib/passgen \
  passgen:standalone
```

Open `http://127.0.0.1:8080` (or `http://127.0.0.1:8080/passgen/`). The `Origin` is identical in both modes. Keep the named volume and both key files when recreating the container. Do not mount an old data directory without verifying its database path and permissions.

### Building from source

Requirements: Go 1.27.1+, Node.js 22.22.2+ (Node 22 LTS) or a newer supported LTS, npm, and Make.

```bash
# Clone the repository
git clone https://github.com/ra1phdd/passgen.git
cd passgen

# Build frontend and backend
make build

# Run in the shell configured in Quick start
./build/passgen
```

Source builds compile the OPAQUE WASM module and package it with the JavaScript shim from the same Go toolchain. They do not modify the tracked files in `web/public`.

## Documentation

Full documentation:
- [Configuration](docs/en/CONFIGURATION.md) — Environment variables and runtime configuration
- [Deployment](docs/en/DEPLOYMENT.md) — Production deployment with Docker and Nginx
- [Architecture](docs/en/ARCHITECTURE.md) — System design and component overview
- [API Reference](docs/en/API.md) — HTTP API endpoints and request/response formats
- [Security & Threat Model](docs/en/SECURITY.md) — Cryptographic primitives and security boundaries
- [Development Guide](docs/en/DEVELOPMENT.md) — Local development setup and testing
- [Operations](docs/en/OPERATIONS.md) — Backup, restore, and maintenance procedures
- [Base Path Configuration](docs/en/BASE_PATH.md) — Deploying under a subpath like `/passgen`

## Technology Stack

**Backend:**
- Go 1.27.1+ with standard library HTTP servers
- SQLite with modernc.org/sqlite (pure Go driver)
- OPAQUE protocol via bytemare/opaque
- TOTP via pquerna/otp

**Frontend:**
- React 19 with TypeScript
- Vite for build tooling
- SCSS for styling with CSS custom properties
- Lucide React for icons
- Vitest for testing

**Security:**
- WebCrypto API for AES-GCM encryption and HMAC-SHA-256
- Service Worker for PWA and offline support
- CSP headers and secure cookie configuration

## Contributing

Contributions are welcome! Please read our [Contributing Guide](docs/en/CONTRIBUTING.md) for details on:
- Development workflow and testing requirements
- Code style and architectural principles
- Pull request process

## License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.
