<div align="center">
<h1>Passgen</h1>
<p>Self-hosted генератор паролей, который генерирует пароли в браузере без их сохранения где-либо</p>

<p>
    <img src="https://img.shields.io/badge/Go-1.27+-00ADD8?style=flat&logo=go&logoColor=white" alt="Go">
    <img src="https://img.shields.io/badge/Node.js-22+-339933?style=flat&logo=node.js&logoColor=white" alt="Node.js">
    <img src="https://img.shields.io/badge/license-MIT-green" alt="License">
</p>

[English](README.md) | **Русский**
</div>

## Возможности

- Несколько независимых пользователей и регистрация только по одноразовым приглашениям.
- Аутентификация OPAQUE/PAKE: мастер-пароль не передаётся и не хранится на сервере.
- Шифрование хранилища AES-GCM в браузере и детерминированная генерация через HMAC-SHA-256.
- SQLite хранит только зашифрованные записи и технические данные, но не открытые домены, аккаунты, правила или пароли сервисов.
- TOTP по желанию для пользователей и обязательно для администраторов; резервные коды выдаются один раз.
- Отдельные правила домена: длина, цифры и спецсимволы.
- Поиск и сортировка связок на клиенте.
- Блокировка и удаление пользователей, одноразовые приглашения, изоляция администраторов от чужих vault.
- PWA с service worker, кэшированием и offline поддержкой.
- Современный React frontend с TypeScript, Vite и SCSS.
- Два Go-сервера: API и frontend-сервер, проксирующий `/api/` в API.
- Прямой TLS или работа за доверенным reverse proxy; готовая конфигурация Nginx находится в `deploy/`.

## Граница безопасности

Архитектура защищает содержимое vault при краже SQLite и не позволяет обычным администраторам читать или генерировать пароли других пользователей. Полностью скомпрометированный сервер приложения, который может заменить JavaScript, способен перехватить мастер-пароль в браузере. Используйте HTTPS, храните OPAQUE- и TOTP-ключи вне SQLite, обновляйте хост и образы.

Восстановления мастер-пароля нет. Потеря мастер-пароля делает vault пользователя невосстановимым. После перезагрузки страницы ключ vault очищается из памяти, поэтому требуется повторная аутентификация.

## Быстрый запуск

Нужны Go 1.27.1+, Node.js 22.22.2+ (ветка 22 LTS) или более новая поддерживаемая LTS-ветка, npm, Make и браузер с WebCrypto/WebAssembly.

```bash
(
  set -eC
  umask 077
  mkdir -p "$HOME/.config/passgen-dev-keys"
  go run ./cmd/opaque-keygen > "$HOME/.config/passgen-dev-keys/opaque_server_material"
  openssl rand -hex 32 > "$HOME/.config/passgen-dev-keys/totp_encryption_key"
)
```

Выполните блок один раз для новой локальной базы. При следующих запусках используйте те же файлы. Настройте локальный HTTP:

```bash
export PASSGEN_OPAQUE_SERVER_MATERIAL="file://$HOME/.config/passgen-dev-keys/opaque_server_material"
export PASSGEN_TOTP_ENCRYPTION_KEY="file://$HOME/.config/passgen-dev-keys/totp_encryption_key"
export PASSGEN_PUBLIC_ORIGIN=http://127.0.0.1:8080
export PASSGEN_COOKIE_SECURE=false
```

Соберите frontend и запустите оба Go-сервера:

```bash
make build-frontend
go run ./cmd/main
```

Откройте <http://127.0.0.1:8080>. При пустой базе одноразовый setup-токен генерируется один раз и записывается настроенным логгером. Введите его в форме setup, создайте администратора и сразу настройте TOTP.

Для одноразовой разработки можно использовать `PASSGEN_ALLOW_EPHEMERAL_SECRETS=true`; для постоянного окружения это запрещено.

## Production-развёртывание

Используйте [руководство по развёртыванию](docs/ru/DEPLOYMENT.md) для настройки и запуска Docker Compose. Только Nginx публикует порты 80 и 443; оба Go-сервера доступны внутри сети Compose.

## Установка

### Предсобранные бинарники

Предсобранные бинарники пока недоступны. Используйте инструкции по сборке из исходников ниже.

### Docker образы

Для локального HTTP соберите образ из текущих исходников: новый том SQLite будет доступен для записи UID/GID `65532:65532`. Сначала подготовьте [файлы ключей](docs/ru/DEPLOYMENT.md#файлы-ключей). Для публичного доступа рекомендуется Compose с TLS.

```bash
base_path=               # оставьте пустым для / или укажите /passgen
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

Откройте `http://127.0.0.1:8080` (или `http://127.0.0.1:8080/passgen/`). Значение `Origin` одинаково в обоих режимах. При пересоздании контейнера сохраните именованный том и оба файла ключей. Не подключайте старый каталог без проверки пути к БД и прав доступа.

### Сборка из исходников

Требования: Go 1.27.1+, Node.js 22.22.2+ (ветка 22 LTS) или более новая поддерживаемая LTS-ветка, npm и Make.

```bash
# Клонируйте репозиторий
git clone https://github.com/ra1phdd/passgen.git
cd passgen

# Соберите frontend и backend
make build

# Запустите в оболочке, настроенной в разделе «Быстрый запуск»
./build/passgen
```

При сборке из исходников модуль OPAQUE WASM компилируется заново и упаковывается вместе с JavaScript-обвязкой из того же Go toolchain. Версионируемые файлы в `web/public` остаются без изменений.

## Документация

Полная документация:
- [Конфигурация](docs/ru/CONFIGURATION.md) — Переменные окружения и конфигурация
- [Развёртывание](docs/ru/DEPLOYMENT.md) — Production развёртывание с Docker и Nginx
- [Архитектура](docs/ru/ARCHITECTURE.md) — Дизайн системы и обзор компонентов
- [Справочник API](docs/ru/API.md) — HTTP API эндпоинты и форматы запросов/ответов
- [Безопасность и модель угроз](docs/ru/SECURITY.md) — Криптографические примитивы и границы безопасности
- [Руководство разработчика](docs/ru/DEVELOPMENT.md) — Локальная разработка и тестирование
- [Эксплуатация](docs/ru/OPERATIONS.md) — Резервное копирование, восстановление и обслуживание
- [Конфигурация Base Path](docs/ru/BASE_PATH.md) — Развёртывание по субпути типа `/passgen`

## Технологический стек

**Backend:**
- Go 1.27.1+ со стандартными HTTP серверами
- SQLite с modernc.org/sqlite (чистый Go драйвер)
- Протокол OPAQUE через bytemare/opaque
- TOTP через pquerna/otp

**Frontend:**
- React 19 с TypeScript
- Vite для сборки
- SCSS для стилей с CSS custom properties
- Lucide React для иконок
- Vitest для тестирования

**Безопасность:**
- WebCrypto API для AES-GCM шифрования и HMAC-SHA-256
- Service Worker для PWA и offline поддержки
- CSP заголовки и безопасная конфигурация cookie

## Участие в разработке

Мы приветствуем ваш вклад! Пожалуйста, прочитайте наше [Руководство по участию](docs/ru/CONTRIBUTING.md) для получения информации о:
- Процессе разработки и требованиях к тестированию
- Стиле кода и архитектурных принципах
- Процессе создания pull request

## Лицензия

Этот проект лицензирован под лицензией MIT - см. файл [LICENSE](LICENSE) для подробностей.
