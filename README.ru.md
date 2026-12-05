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

Нужны Go 1.27.1+, Node.js 22.22.2+ (ветка 22 LTS) или более новая поддерживаемая LTS-ветка, npm и браузер с WebCrypto/WebAssembly.

```bash
cp .env.example .env
go run ./cmd/opaque-keygen
openssl rand -hex 32
```

Первое значение запишите в `PASSGEN_OPAQUE_SERVER_MATERIAL`, второе — в `PASSGEN_TOTP_ENCRYPTION_KEY`. Для локального HTTP установите:

```dotenv
PASSGEN_PUBLIC_ORIGIN=http://127.0.0.1:8080
PASSGEN_COOKIE_SECURE=false
PASSGEN_ALLOW_EPHEMERAL_SECRETS=false
```

Соберите frontend и запустите оба Go-сервера:

```bash
npm ci --prefix web
npm run build --prefix web
go run ./cmd/main
```

Откройте <http://127.0.0.1:8080>. При пустой базе одноразовый setup-токен генерируется один раз и записывается настроенным логгером. Введите его в форме setup, создайте администратора и сразу настройте TOTP.

Для одноразовой разработки можно использовать `PASSGEN_ALLOW_EPHEMERAL_SECRETS=true`; для постоянного окружения это запрещено.

## Установка

### Предсобранные бинарники

Предсобранные бинарники пока недоступны. Используйте инструкции по сборке из исходников ниже.

### Docker образы

Доступны два Docker образа:

**Стандартный образ (корневой путь `/`):**
```bash
docker pull ghcr.io/ra1phdd/passgen:latest
docker run -d -p 8080:8080 \
  -e PASSGEN_PUBLIC_ORIGIN=https://your-domain.com \
  -e PASSGEN_OPAQUE_SERVER_MATERIAL=your-opaque-key \
  -e PASSGEN_TOTP_ENCRYPTION_KEY=your-totp-key \
  -v ./data:/app/data \
  ghcr.io/ra1phdd/passgen:latest
```

**Subpath образ (настроен для `/passgen`):**
```bash
docker pull ghcr.io/ra1phdd/passgen-subpath:latest
docker run -d -p 8080:8080 \
  -e PASSGEN_PUBLIC_ORIGIN=https://your-domain.com/passgen \
  -e PASSGEN_BASE_PATH=/passgen \
  -e PASSGEN_OPAQUE_SERVER_MATERIAL=your-opaque-key \
  -e PASSGEN_TOTP_ENCRYPTION_KEY=your-totp-key \
  -v ./data:/app/data \
  ghcr.io/ra1phdd/passgen-subpath:latest
```

Или используйте production Docker Compose стек из директории `deploy/`.

### Сборка из исходников

Требования: Go 1.27.1+, Node.js 22.22.2+ (ветка 22 LTS) или более новая поддерживаемая LTS-ветка, npm

```bash
# Клонируйте репозиторий
git clone https://github.com/ra1phdd/passgen.git
cd passgen

# Соберите frontend
npm ci --prefix web
npm run build --prefix web

# Соберите backend
go build -o passgen ./cmd/main

# Запустите
./passgen
```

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
