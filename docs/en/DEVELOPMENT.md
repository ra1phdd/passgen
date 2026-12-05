<div align="center">

**English** | [Русский](../ru/DEVELOPMENT.md)

</div>

# Development

## Prerequisites

- Go 1.27.1 or newer.
- Node.js 22.22.2+ (Node 22 LTS) or a newer supported LTS, and npm.
- Docker for image and Compose checks.
- A browser with WebCrypto and WebAssembly support.

## Build the browser OPAQUE client

The repository includes the generated `web/public/opaque.wasm` and `web/public/wasm_exec.js` files. Rebuild them after changing `cmd/opaque-wasm`:

```bash
GOOS=js GOARCH=wasm go build -o web/public/opaque.wasm ./cmd/opaque-wasm
cp "$(go env GOROOT)/lib/wasm/wasm_exec.js" web/public/wasm_exec.js
```

Then build the React bundle:

```bash
npm ci --prefix web
npm run build --prefix web
```

## Run locally

Copy `.env.example` to `.env`, provide stable development secrets, set an HTTP public origin and `PASSGEN_COOKIE_SECURE=false`, and run:

```bash
go run ./cmd/main
```

The process starts the backend at `127.0.0.1:8090` and frontend at `127.0.0.1:8080`. The frontend listener serves `web/dist` and proxies API requests. The initial setup token is written by the structured logger.

For a disposable local database, set `PASSGEN_DATABASE_PATH=/tmp/passgen.db` and `PASSGEN_ALLOW_EPHEMERAL_SECRETS=true`. Never reuse that database or its generated secrets in a persistent environment.

## Tests and checks

Run the complete required checks before a commit:

```bash
go test ./...
golangci-lint run --fix
golangci-lint run
node web/node_modules/typescript/bin/tsc --noEmit --project web/tsconfig.json
npm run build --prefix web
docker build --tag passgen:local .
```

Unit tests are fast and isolated. Integration tests, when added, must use the `integration` build tag and must not use production secrets or databases.

## Code organization

Follow vertical slices and ports/adapters:

- Put use cases and business invariants in `internal/entities/<entity>/service`.
- Put HTTP decoding and response mapping in `internal/entities/<entity>/transport/http`.
- Put SQLite or external-system code in `repository` adapters.
- Keep cross-cutting transport/security/configuration code in `internal/core`.
- Keep `cmd/*` as composition roots only.
- Define small interfaces at the consumer side.
- Pass `context.Context` first for I/O and long-running operations.
- Wrap errors with `%w` and never expose internal details through HTTP.

## Browser compatibility

The browser client requires WebCrypto, WebAssembly, `crypto.randomUUID`, service workers, and secure context behavior in production. Clipboard support is optional; the UI still displays the generated value when clipboard access is unavailable.
