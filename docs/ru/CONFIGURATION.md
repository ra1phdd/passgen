<div align="center">

[English](../en/CONFIGURATION.md) | **Русский**

</div>

# Конфигурация

Конфигурация загружается из значений по умолчанию, опциональных файлов `config.yaml`/`.security.yaml`, `.env` и переменных окружения процесса в соответствии с пакетом `github.com/ra1phdd/config`. Переменные окружения являются предпочтительным интерфейсом для развертывания. Production процесс должен предоставлять оба долгосрочных секретных значения и не должен использовать эфемерные секреты.

| Переменная | По умолчанию | Описание |
| --- | --- | --- |
| `PASSGEN_BACKEND_ADDR` | `127.0.0.1:8090` | Адрес слушателя API. Держите приватным за Nginx. |
| `PASSGEN_BACKEND_PROXY_URL` | `http://127.0.0.1:8090` | URL, используемый frontend слушателем для проксирования `/api/`. В Compose используйте `http://passgen:8090`. |
| `PASSGEN_FRONTEND_ADDR` | `127.0.0.1:8080` | Адрес публичного frontend слушателя. |
| `PASSGEN_DATABASE_PATH` | `passgen.db` | Путь к SQLite. Разместите на постоянном хранилище. |
| `PASSGEN_PUBLIC_ORIGIN` | `https://localhost` | Точный origin браузера, используемый для CSRF и Origin проверок, включая схему и порт при наличии. |
| `PASSGEN_BACKEND_TLS_ENABLED` | `false` | Позволить backend слушателю завершать TLS напрямую. Обычно false за Nginx. |
| `PASSGEN_FRONTEND_TLS_ENABLED` | `false` | Позволить frontend слушателю завершать TLS напрямую. Обычно false за Nginx. |
| `PASSGEN_BACKEND_CERT_FILE` | empty | Путь к TLS сертификату backend при включенном TLS. |
| `PASSGEN_BACKEND_KEY_FILE` | empty | Путь к приватному ключу TLS backend при включенном TLS. |
| `PASSGEN_FRONTEND_CERT_FILE` | empty | Путь к TLS сертификату frontend при включенном TLS. |
| `PASSGEN_FRONTEND_KEY_FILE` | empty | Путь к приватному ключу TLS frontend при включенном TLS. |
| `PASSGEN_FRONTEND_BUILD_DIR` | `web/dist` | Директория собранных React ассетов. |
| `PASSGEN_TRUSTED_PROXY_HEADERS` | `false` | Доверять заголовкам forwarded client IP только когда backend доступен исключительно через доверенный прокси. Включенное Compose/Nginx развертывание включает это и перезаписывает forwarded IP заголовки на границе. |
| `PASSGEN_TRUSTED_PROXY_CIDRS` | empty | CIDR-адреса через запятую, которым разрешено предоставлять forwarded client IP заголовки. Требуется когда `PASSGEN_TRUSTED_PROXY_HEADERS=true`. |
| `PASSGEN_ALLOW_EPHEMERAL_SECRETS` | `false` | Разрешает генерируемые OPAQUE/TOTP секреты только для одноразовой разработки. Никогда не включайте в production. |
| `PASSGEN_COOKIE_SECURE` | `true` | Добавляет атрибут Secure к cookie и HSTS. Устанавливайте false только для локальной HTTP разработки. |
| `PASSGEN_OPAQUE_SERVER_MATERIAL` | empty | Hex-кодированный стабильный OPAQUE серверный ключевой материал. Генерируется с помощью `go run ./cmd/opaque-keygen`. Требуется для постоянных развертываний. |
| `PASSGEN_TOTP_ENCRYPTION_KEY` | empty | 32-байтовый AES ключ в hex или base64url. Генерируется с помощью `openssl rand -hex 32`. Требуется для постоянных развертываний. |
| `PASSGEN_SESSION_IDLE` | `15m` | Максимальный интервал неактивности до отзыва. |
| `PASSGEN_SESSION_ABSOLUTE` | `8h` | Максимальное время жизни сессии. Должно быть больше, чем таймаут неактивности. |
| `PASSGEN_SETUP_TTL` | `15m` | Время жизни начального setup токена и ожидающей setup регистрации. |
| `PASSGEN_INVITE_TTL` | `24h` | Время жизни приглашения пользователя и ожидающей invite регистрации. |
| `PASSGEN_LOG_LEVEL` | `info` | Уровень логирования, поддерживаемый настроенным логгером. |
| `PASSGEN_LOG_FILE` | empty | Опциональный путь к файлу логов. Пустое значение пишет в вывод процесса. |

## Генерация секретов

```bash
go run ./cmd/opaque-keygen
openssl rand -hex 32
```

Команда OPAQUE выводит сериализованное значение серверного ключевого материала. Команда OpenSSL выводит 32 случайных байта как 64 шестнадцатеричных символа. Сохраните оба в менеджере секретов или защищенном файле окружения вне репозитория. Ротация любого из значений без плана миграции делает недействительными существующих пользователей или TOTP записи.

## Origin и cookies

`PASSGEN_PUBLIC_ORIGIN` должен соответствовать URL, который пользователи фактически открывают. Примеры:

```dotenv
# локальный HTTP
PASSGEN_PUBLIC_ORIGIN=http://127.0.0.1:8080
PASSGEN_COOKIE_SECURE=false

# production за Nginx
PASSGEN_PUBLIC_ORIGIN=https://passwords.example.com
PASSGEN_COOKIE_SECURE=true
```
