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

The stack exposes Nginx on ports 80 and 443 and keeps the Go listeners on the Compose network. Read [the deployment guide](docs/en/DEPLOYMENT.md) before exposing it publicly.

## Installation

### Precompiled binaries

Precompiled binaries are not yet available. Follow the building from source instructions below.

### Docker images

Pull the latest image:

```bash
docker pull ghcr.io/ra1phdd/passgen:latest
```

Or use the production Docker Compose stack in `deploy/`.

### Building from source

Requirements: Go 1.27.1+, Node.js 22+, npm

```bash
# Clone the repository
git clone https://github.com/ra1phdd/passgen.git
cd passgen

# Build frontend
npm ci --prefix web
npm run build --prefix web

# Build backend
go build -o passgen ./cmd/main

# Run
./passgen
```

## Documentation

Full documentation:
- [Configuration](docs/en/CONFIGURATION.md)
- [Deployment](docs/en/DEPLOYMENT.md)
- [Architecture](docs/en/ARCHITECTURE.md)
- [API Reference](docs/en/API.md)
- [Security & Threat Model](docs/en/SECURITY.md)
- [Development Guide](docs/en/DEVELOPMENT.md)
- [Operations](docs/en/OPERATIONS.md)
- [Base Path Configuration](docs/en/BASE_PATH.md)

## Contributing

Contributions are welcome! Please read our [Contributing Guide](docs/en/CONTRIBUTING.md) for details on:
- Development workflow and testing requirements
- Code style and architectural principles
- Pull request process

## License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.
