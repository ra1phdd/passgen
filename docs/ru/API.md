<div align="center">

[English](../en/API.md) | **Русский**

</div>

# HTTP API

Публичное API обслуживается backend слушателем и обычно достигается через frontend origin. JSON тела запросов отклоняют неизвестные поля. Каждый JSON-ответ с ошибкой содержит безопасное поле `error` с описанием и стабильный `code`, например `{"error":"CSRF token is missing or invalid; reload the page and sign in again","code":"csrf_invalid"}`. Ошибки Origin/CSRF используют коды `origin_mismatch` и `csrf_invalid`; лимит запросов — `rate_limit_exceeded`; неизвестный маршрут — `route_not_found`; остальные коды строятся из статического публичного сообщения. Текст внутренних исключений и секреты не возвращаются. Аутентификация использует cookies, установленные при входе или регистрации.

## Публичные эндпоинты

| Метод | Путь | Назначение |
| --- | --- | --- |
| `GET` | `/api/health` | Ответ liveness: `{"ok":true}`. |
| `GET` | `/api/setup/status` | Возвращает `{"setup_required":true|false}`. |
| `POST` | `/api/auth/register/start` | Начать setup или invite регистрацию. |
| `POST` | `/api/auth/register/finish` | Сохранить OPAQUE record и зашифрованный vault envelope; создаёт сессию. |
| `POST` | `/api/auth/login/start` | Начать OPAQUE вход. |
| `POST` | `/api/auth/login/finish` | Завершить OPAQUE вход или вернуть TOTP challenge. |
| `POST` | `/api/auth/totp/verify` | Завершить TOTP или backup-code challenge. |

Registration start принимает `token`, `username`, `message` и `setup`. Registration finish принимает `token`, `transaction`, `record`, `envelope` и `setup`. OPAQUE сообщения, records и envelopes являются сырыми URL-safe base64 значениями, произведёнными встроенным WASM клиентом.

Login start принимает `username` и `message`; login finish принимает `transaction` и `message`. Успешный вход возвращает `user`, `csrf_token` и зашифрованный vault `envelope`. Когда TOTP включён, сначала возвращается `requires_totp: true`, короткоживущий `challenge` и pre-auth `csrf_token`; браузер отправляет этот токен в заголовке `X-CSRF-Token` при отправке challenge и кода в `/api/auth/totp/verify`. TOTP верификация возвращает аутентифицированного пользователя, session CSRF токен и зашифрованный vault envelope.

Веб-клиент держит данные разблокировки хранилища в памяти. После перезагрузки активная серверная сессия позволяет определить учётную запись, но для открытия хранилища нужно снова ввести мастер-пароль и, если включена 2FA, код TOTP или резервный код.

## Эндпоинты аутентифицированного пользователя

Все изменяющие запросы требуют, чтобы заголовок `X-CSRF-Token` соответствовал cookie `csrf` и настроенному публичному `Origin`.

| Метод | Путь | Назначение |
| --- | --- | --- |
| `GET` | `/api/me` | Вернуть публичные метаданные пользователя. |
| `POST` | `/api/auth/logout` | Отозвать текущую сессию и очистить cookies. |
| `POST` | `/api/auth/totp/setup` | Создать TOTP секрет, QR data URI и одноразовые backup коды. |
| `POST` | `/api/auth/totp/confirm` | Подтвердить шестизначный TOTP код и включить TOTP. |
| `GET` | `/api/vault/items` | Вернуть owner-scoped непрозрачные метаданные элементов и ciphertexts. |
| `PUT` | `/api/vault/items/{id}` | Создать или заменить owner-scoped зашифрованную запись. |
| `DELETE` | `/api/vault/items/{id}` | Удалить owner-scoped зашифрованную запись. |

Vault `PUT` принимает `id`, `nonce`, `ciphertext` и `version`, все произведены в браузере. Vault `GET` возвращает `{ "items": [...], "envelope": "..." }`; backend никогда не интерпретирует ciphertext. Администраторы не могут использовать эти эндпоинты, пока TOTP не включён.

## Эндпоинты администратора

Эндпоинты администратора требуют активную сессию администратора с включённым TOTP. Они возвращают только метаданные и никогда не возвращают vault записи другого пользователя.

| Метод | Путь | Назначение |
| --- | --- | --- |
| `GET` | `/api/admin/users` | Список ID пользователей, usernames, ролей, статусов и TOTP состояния. |
| `POST` | `/api/admin/invitations` | Создать один случайный, истекающий invitation токен. Чистый токен возвращается один раз. |
| `GET` | `/api/admin/invitations` | Список метаданных приглашений, включая `used`, без хешей токенов. |
| `DELETE` | `/api/admin/invitations/{id}` | Отозвать неиспользованное приглашение. |
| `GET` | `/api/admin/sessions` | Список активных сессий с `username` и признаком `current`, без хешей токенов или CSRF. |
| `DELETE` | `/api/admin/sessions/{id}` | Отозвать одну активную сессию. |
| `POST` | `/api/admin/users/{id}/block?value=true` | Заблокировать или разблокировать другого пользователя. Администратор не может заблокировать свой аккаунт. |
| `DELETE` | `/api/admin/users/{id}` | Каскадно удалить пользователя и принадлежащие записи. Активный администратор не может удалить себя. |

## Контракт браузера

Встроенный React клиент является поддерживаемым клиентом. Он выполняет OPAQUE, HKDF, AES-GCM, сортировку, нормализацию и генерацию паролей в браузере. Сторонний клиент должен сохранять ту же OPAQUE идентичность, vault associated data, версию формата и контекст генерации, чтобы оставаться совместимым.
