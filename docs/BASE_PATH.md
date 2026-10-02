# Base URL Configuration

Passgen поддерживает деплой на поддиректорию (например `https://example.com/passgen`).

## Backend Configuration

Установите переменную окружения:

```bash
export PASSGEN_BASE_PATH=/passgen
```

Или в `.env`:

```
PASSGEN_BASE_PATH=/passgen
```

Backend автоматически добавит этот префикс ко всем маршрутам:
- `/passgen/api/auth/login/start`
- `/passgen/api/vault/items`
- и т.д.

## Frontend Configuration

Установите переменную окружения перед сборкой:

```bash
export VITE_BASE_PATH=/passgen
npm run build
```

Или создайте `web/.env`:

```
VITE_BASE_PATH=/passgen
```

Vite автоматически настроит:
- Правильные пути для статических ресурсов
- Корректный `base` для роутинга
- API запросы на правильные endpoints

## Example: Deploy to /passgen

### 1. Backend (`.env`)

```bash
PASSGEN_BASE_PATH=/passgen
PASSGEN_PUBLIC_ORIGIN=https://example.com
PASSGEN_BACKEND_ADDR=127.0.0.1:8090
PASSGEN_FRONTEND_ADDR=127.0.0.1:8080
PASSGEN_BACKEND_PROXY_URL=http://127.0.0.1:8090
```

### 2. Frontend (`web/.env`)

```bash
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

Для деплоя на корень домена просто оставьте `PASSGEN_BASE_PATH` пустым или не устанавливайте его:

```bash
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

- ⚠️ `BASE_PATH` должен начинаться с `/` и НЕ заканчиваться `/`
- ✅ Правильно: `/passgen`, `/app/vault`
- ❌ Неправильно: `passgen`, `/passgen/`, `passgen/`
- Backend и Frontend должны использовать одинаковый `BASE_PATH`
- После изменения `VITE_BASE_PATH` необходимо пересобрать frontend
