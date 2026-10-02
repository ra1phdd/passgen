<div align="center">

**English** | [Русский](../ru/CONFIGURATION.md)

</div>

# Configuration

Configuration is loaded from defaults, optional `config.yaml`/`.security.yaml`, `.env`, and process environment according to the `github.com/ra1phdd/config` package. Environment variables are the preferred deployment interface. A production process must provide both long-lived secret values and must not use ephemeral secrets.

| Variable | Default | Description |
| --- | --- | --- |
| `PASSGEN_BACKEND_ADDR` | `127.0.0.1:8090` | API listener address. Keep private behind Nginx. |
| `PASSGEN_BACKEND_PROXY_URL` | `http://127.0.0.1:8090` | URL used by the frontend listener to proxy `/api/`. In Compose use `http://passgen:8090`. |
| `PASSGEN_FRONTEND_ADDR` | `127.0.0.1:8080` | Public frontend listener address. |
| `PASSGEN_DATABASE_PATH` | `passgen.db` | SQLite path. Put it on persistent storage. |
| `PASSGEN_PUBLIC_ORIGIN` | `https://localhost` | Exact browser origin used for CSRF and Origin checks, including scheme and port when present. |
| `PASSGEN_BACKEND_TLS_ENABLED` | `false` | Let the backend listener terminate TLS directly. Usually false behind Nginx. |
| `PASSGEN_FRONTEND_TLS_ENABLED` | `false` | Let the frontend listener terminate TLS directly. Usually false behind Nginx. |
| `PASSGEN_BACKEND_CERT_FILE` | empty | Backend TLS certificate path when enabled. |
| `PASSGEN_BACKEND_KEY_FILE` | empty | Backend TLS private-key path when enabled. |
| `PASSGEN_FRONTEND_CERT_FILE` | empty | Frontend TLS certificate path when enabled. |
| `PASSGEN_FRONTEND_KEY_FILE` | empty | Frontend TLS private-key path when enabled. |
| `PASSGEN_FRONTEND_BUILD_DIR` | `web/dist` | Built React asset directory. |
| `PASSGEN_TRUSTED_PROXY_HEADERS` | `false` | Trust forwarded client IP headers only when the backend can be reached exclusively through a trusted proxy. The included Compose/Nginx deployment enables this and overwrites forwarded IP headers at the edge. |
| `PASSGEN_TRUSTED_PROXY_CIDRS` | empty | Comma-separated CIDRs allowed to supply forwarded client IP headers. Required when `PASSGEN_TRUSTED_PROXY_HEADERS=true`. |
| `PASSGEN_ALLOW_EPHEMERAL_SECRETS` | `false` | Allows generated OPAQUE/TOTP secrets for disposable development only. Never enable in production. |
| `PASSGEN_COOKIE_SECURE` | `true` | Adds the Secure cookie attribute and HSTS. Set false only for local HTTP development. |
| `PASSGEN_OPAQUE_SERVER_MATERIAL` | empty | Hex-encoded stable OPAQUE server key material. Generate with `go run ./cmd/opaque-keygen`. Required for persistent deployments. |
| `PASSGEN_TOTP_ENCRYPTION_KEY` | empty | 32-byte AES key as hex or base64url. Generate with `openssl rand -hex 32`. Required for persistent deployments. |
| `PASSGEN_SESSION_IDLE` | `15m` | Maximum inactivity interval before revocation. |
| `PASSGEN_SESSION_ABSOLUTE` | `8h` | Maximum lifetime of a session. Must be longer than idle timeout. |
| `PASSGEN_SETUP_TTL` | `15m` | Lifetime of the initial setup token and pending setup registration. |
| `PASSGEN_INVITE_TTL` | `24h` | Lifetime of a user invitation and pending invite registration. |
| `PASSGEN_LOG_LEVEL` | `info` | Logger level supported by the configured logger. |
| `PASSGEN_LOG_FILE` | empty | Optional log file path. Empty writes to the process output. |

## Secret generation

```bash
go run ./cmd/opaque-keygen
openssl rand -hex 32
```

The OPAQUE command prints a serialized server key material value. The OpenSSL command prints 32 random bytes as 64 hexadecimal characters. Store both in a secret manager or a protected environment file outside the repository. Rotating either value without a migration plan invalidates existing users or TOTP records.

## Origin and cookies

`PASSGEN_PUBLIC_ORIGIN` must match the URL users actually open. Examples:

```dotenv
# local HTTP
PASSGEN_PUBLIC_ORIGIN=http://127.0.0.1:8080
PASSGEN_COOKIE_SECURE=false

# production behind Nginx
PASSGEN_PUBLIC_ORIGIN=https://passwords.example.com
PASSGEN_COOKIE_SECURE=true
```
