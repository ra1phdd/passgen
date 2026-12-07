<div align="center">

**English** | [Русский](../ru/BASE_PATH.md)

</div>

# Base Path Configuration

Passgen supports deployment on a subdirectory (e.g., `https://example.com/passgen`).

## Backend Configuration

Set the environment variable:

```bash
export PASSGEN_BASE_PATH=/passgen
```

Or in `.env`:

```dotenv
PASSGEN_BASE_PATH=/passgen
```

The backend automatically adds this prefix to all routes:
- `/passgen/api/auth/login/start`
- `/passgen/api/vault/items`
- etc.

## Frontend Configuration

Set the environment variable before building:

```bash
export VITE_BASE_PATH=/passgen
npm run build
```

Or create `web/.env`:

```dotenv
VITE_BASE_PATH=/passgen
```

Run the build from `web/`. An exported `VITE_BASE_PATH` takes precedence over the value in `web/.env`.
The build uses this prefix for the JavaScript and CSS, PWA manifest and service worker, and the base path used by the API client.
Set `PASSGEN_BASE_PATH` to the same value so the server handles requests at those paths; changing the backend setting alone does not move built assets.

Deploy `dist` as a single release, including the two files in `assets/opaque-<hash>/`. The HTML selects both files from that same directory. To roll back, restore the complete previous `dist`, not just `index.html` or an individual WASM file. Keep the previous release's versioned assets available during a rolling cutover if old pages must still be able to load them.

## Example: Deploy to /passgen

### 1. Backend (`.env`)

```dotenv
PASSGEN_BASE_PATH=/passgen
PASSGEN_PUBLIC_ORIGIN=https://example.com
PASSGEN_BACKEND_ADDR=127.0.0.1:8090
PASSGEN_FRONTEND_ADDR=127.0.0.1:8080
PASSGEN_BACKEND_PROXY_URL=http://127.0.0.1:8090
```

### 2. Frontend (`web/.env`)

```dotenv
VITE_BASE_PATH=/passgen
```

### 3. Build & Run

```bash
# Build frontend
cd web
npm run build

# Run backend
cd ..
go run cmd/main/main.go
```

### 4. Nginx Configuration

```nginx
location /passgen/ {
    proxy_pass http://127.0.0.1:8080/passgen/;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

## Root Deployment (Default)

For root domain deployment, simply leave `PASSGEN_BASE_PATH` empty or don't set it:

```dotenv
# Backend - no BASE_PATH needed
PASSGEN_PUBLIC_ORIGIN=https://example.com

# Frontend - no VITE_BASE_PATH needed
# (defaults to /)
```

## Testing Locally

```bash
# Terminal 1: Backend with base path
export PASSGEN_BASE_PATH=/passgen
go run cmd/main/main.go

# Terminal 2: Frontend with base path
cd web
export VITE_BASE_PATH=/passgen
npm run dev -- --port 5173

# Open: http://localhost:8080/passgen
```

## Important Notes

- ⚠️ `BASE_PATH` must start with `/` and NOT end with `/`
- ✅ Correct: `/passgen`, `/app/vault`
- ❌ Incorrect: `passgen`, `/passgen/`, `passgen/`
- Backend and Frontend must use the same `BASE_PATH`
- After changing `VITE_BASE_PATH`, you must rebuild the frontend
