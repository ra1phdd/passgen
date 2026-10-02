# Password Vault Compliance Fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Устранить все расхождения между `docs/superpowers/specs/2026-10-01-password-vault-design.md` и рабочей реализацией.

**Architecture:** Сохранить vertical slices и существующий active frontend entrypoint `web/src/main.tsx`. Исправления API и auth остаются в auth transport/service, SQLite migration initialization защищается на уровне repository, а клиентские криптографические и state helpers тестируются отдельно.

**Tech Stack:** Go, SQLite, Goose, `net/http`, React/TypeScript, WebCrypto, Vitest.

**Spec:** `docs/superpowers/specs/2026-10-01-password-vault-design.md`

## Global Constraints

- Состояние vault и генерация паролей остаются в браузере.
- Административные ответы не содержат токены и хэши.
- State-changing HTTP requests требуют same-origin CSRF header.
- Envelope хранит versioned KDF metadata.
- Pending auth state удаляется после TTL.
- Logout/session teardown очищает все plaintext vault и form state.
- `go test ./...` и чистый `golangci-lint run --fix` обязательны.

### Task 1: Lock down backend contracts with failing tests

**Files:**
- Create: `internal/entities/auth/transport/http/handler_test.go`
- Modify: `internal/entities/auth/service/service_test.go`
- Modify: `internal/entities/vault/repository/sqlite/repository_test.go`

- [x] Добавить тесты DTO admin responses, pre-auth TOTP CSRF, pending-state cleanup и concurrent SQLite opens.
- [x] Запустить targeted tests и убедиться, что они падают на текущей реализации.

### Task 2: Fix admin API and CSRF boundary

**Files:**
- Modify: `internal/entities/auth/transport/http/handler.go`
- Modify: `web/src/main.tsx`

- [x] Ввести явные snake_case DTO без token/csrf hashes.
- [x] Выдать pre-auth CSRF token вместе с TOTP challenge и требовать его в `/api/auth/totp/verify`.
- [x] Передавать challenge CSRF header из frontend.

### Task 3: Expire pending auth state and serialize Goose initialization

**Files:**
- Modify: `internal/entities/auth/service/service.go`
- Modify: `internal/entities/vault/repository/sqlite/repository.go`

- [x] Добавить автоматическое удаление expired pending registrations/logins.
- [x] Инициализировать глобальный Goose dialect/filesystem один раз.
- [x] Добавить `integration` build tag к integration tests.

### Task 4: Make proxy deployment preserve per-client limiting

**Files:**
- Modify: `internal/core/config/config.go`
- Modify: `internal/core/middleware/ip.go`
- Modify: `cmd/main/main.go`
- Modify: `deploy/docker-compose.yml`
- Modify: `deploy/nginx.conf`
- Modify: `docs/configuration.md`

- [x] Заменить небезопасный bool-only trust proxy режим явной trusted proxy configuration.
- [x] Настроить included Nginx deployment так, чтобы backend видел исходный client IP для rate limiting.
- [x] Покрыть parsing/selection тестами.

### Task 5: Version envelope KDF metadata and clear client state

**Files:**
- Modify: `web/src/main.tsx`
- Modify: `web/src/crypto.ts`
- Create: `web/src/session-state.ts`
- Create: `web/src/session-state.test.ts`
- Create: `web/src/crypto.test.ts`

- [x] Добавить envelope version 2 с алгоритмом, hash, iterations и key length.
- [x] Сохранить чтение legacy version 1 с явным legacy path.
- [x] Вынести очистку чувствительного client state в тестируемый helper и использовать его при logout/401.

### Task 6: Complete frontend behavior and tests

**Files:**
- Modify: `web/package.json`
- Modify: `web/package-lock.json`
- Modify: `web/src/main.tsx`
- Modify: `web/public/sw.js`
- Create: `web/src/generator.test.ts`
- Create: `web/public/sw.test.js`

- [x] Отобразить и дать скопировать TOTP URI.
- [x] Добавить Vitest scripts и тесты генерации, sorting/cleanup, envelope metadata и service-worker cache policy.
- [x] Проверить, что active entrypoint покрыт тестами.

### Task 7: Verify all quality gates

- [x] Запустить `npm test`, `npm run build --prefix web`, `go test ./...`, `go test -race ./...`.
- [x] Запустить `golangci-lint run --fix`, затем `golangci-lint run`.
- [x] Проверить `git diff --check` и отсутствие незапланированных изменений.
