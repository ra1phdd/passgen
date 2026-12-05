<div align="center">

[English](../en/DEVELOPMENT.md) | **Русский**

</div>

# Разработка

## Требования

- Go 1.27.1 или новее.
- Node.js 22.22.2+ (ветка 22 LTS) или более новая поддерживаемая LTS-ветка и npm.
- Docker для проверок образа и Compose.
- Браузер с поддержкой WebCrypto и WebAssembly.

## Сборка браузерного OPAQUE клиента

Репозиторий включает сгенерированные файлы `web/public/opaque.wasm` и `web/public/wasm_exec.js`. Пересоберите их после изменения `cmd/opaque-wasm`:

```bash
GOOS=js GOARCH=wasm go build -o web/public/opaque.wasm ./cmd/opaque-wasm
cp "$(go env GOROOT)/lib/wasm/wasm_exec.js" web/public/wasm_exec.js
```

Затем соберите React bundle:

```bash
npm ci --prefix web
npm run build --prefix web
```

## Запуск локально

Скопируйте `.env.example` в `.env`, предоставьте стабильные секреты разработки, установите HTTP public origin и `PASSGEN_COOKIE_SECURE=false`, и запустите:

```bash
go run ./cmd/main
```

Процесс запускает backend на `127.0.0.1:8090` и frontend на `127.0.0.1:8080`. Frontend слушатель обслуживает `web/dist` и проксирует API запросы. Начальный setup токен записывается структурированным логгером.

Для одноразовой локальной базы данных установите `PASSGEN_DATABASE_PATH=/tmp/passgen.db` и `PASSGEN_ALLOW_EPHEMERAL_SECRETS=true`. Никогда не используйте повторно эту базу данных или её сгенерированные секреты в постоянном окружении.

## Тесты и проверки

Запустите полные требуемые проверки перед коммитом:

```bash
go test ./...
golangci-lint run --fix
golangci-lint run
node web/node_modules/typescript/bin/tsc --noEmit --project web/tsconfig.json
npm run build --prefix web
docker build --tag passgen:local .
```

Unit тесты быстрые и изолированные. Интеграционные тесты, когда добавлены, должны использовать build tag `integration` и не должны использовать production секреты или базы данных.

## Организация кода

Следуйте vertical slices и ports/adapters:

- Размещайте use cases и бизнес инварианты в `internal/entities/<entity>/service`.
- Размещайте HTTP декодирование и маппинг ответов в `internal/entities/<entity>/transport/http`.
- Размещайте SQLite или код внешних систем в `repository` адаптерах.
- Держите кросс-функциональный transport/security/configuration код в `internal/core`.
- Держите `cmd/*` только как composition roots.
- Определяйте маленькие интерфейсы на стороне потребителя.
- Передавайте `context.Context` первым для I/O и длительных операций.
- Оборачивайте ошибки с `%w` и никогда не раскрывайте внутренние детали через HTTP.

## Совместимость с браузером

Браузерный клиент требует WebCrypto, WebAssembly, `crypto.randomUUID`, service workers и поведение secure context в production. Поддержка clipboard опциональна; UI всё равно отображает сгенерированное значение, когда доступ к clipboard недоступен.
