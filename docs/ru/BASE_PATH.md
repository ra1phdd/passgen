<div align="center">

[English](../en/BASE_PATH.md) | **Русский**

</div>

# Конфигурация Base Path

Passgen поддерживает развёртывание в поддиректории (например, `https://example.com/passgen`).

## Конфигурация Backend

Установите переменную окружения:

```bash
export PASSGEN_BASE_PATH=/passgen
```

Или в `.env`:

```dotenv
PASSGEN_BASE_PATH=/passgen
```

Backend автоматически добавит этот префикс ко всем маршрутам:
- `/passgen/api/auth/login/start`
- `/passgen/api/vault/items`
- и т.д.

## Конфигурация Frontend

Установите переменную окружения перед сборкой:

```bash
export VITE_BASE_PATH=/passgen
npm run build
```

Или создайте `web/.env`:

```dotenv
VITE_BASE_PATH=/passgen
```

Запускайте сборку из `web/`. Экспортированная переменная `VITE_BASE_PATH` имеет приоритет над значением из `web/.env`.
Сборка использует этот префикс для JavaScript, стилей, манифеста и service worker PWA, а также для базового пути API-клиента.
Укажите тот же префикс в `PASSGEN_BASE_PATH`, чтобы сервер принимал запросы по этим путям: настройка только backend не меняет пути собранных файлов.

Развёртывайте `dist` целиком как один релиз, включая оба файла из `assets/opaque-<hash>/`. HTML использует оба файла из одного каталога. Для отката восстановите весь предыдущий `dist`, а не только `index.html` или отдельный WASM-файл. Если ранее открытые страницы должны продолжать загружаться во время постепенного обновления, оставьте на этот период доступными версионированные файлы предыдущего релиза.

## Пример: Развёртывание на /passgen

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

### 3. Сборка и запуск

```bash
# Соберите frontend
cd web
npm run build

# Запустите backend
cd ..
go run cmd/main/main.go
```

### 4. Конфигурация Nginx

```nginx
location /passgen/ {
    proxy_pass http://127.0.0.1:8080/passgen/;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

## Развёртывание в корне (по умолчанию)

Для развёртывания в корне домена просто оставьте `PASSGEN_BASE_PATH` пустым или не устанавливайте его:

```dotenv
# Backend - BASE_PATH не нужен
PASSGEN_PUBLIC_ORIGIN=https://example.com

# Frontend - VITE_BASE_PATH не нужен
# (по умолчанию /)
```

## Локальное тестирование

```bash
# Терминал 1: Backend с base path
export PASSGEN_BASE_PATH=/passgen
go run cmd/main/main.go

# Терминал 2: Frontend с base path
cd web
export VITE_BASE_PATH=/passgen
npm run dev -- --port 5173

# Откройте: http://localhost:8080/passgen
```

## Важные замечания

- ⚠️ `BASE_PATH` должен начинаться с `/` и НЕ заканчиваться `/`
- ✅ Правильно: `/passgen`, `/app/vault`
- ❌ Неправильно: `passgen`, `/passgen/`, `passgen/`
- Backend и Frontend должны использовать одинаковый `BASE_PATH`
- После изменения `VITE_BASE_PATH` необходимо пересобрать frontend
