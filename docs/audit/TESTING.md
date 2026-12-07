# Аудит тестов и проверок выпуска

[Сводка и методика](../PRODUCTION_READINESS_AUDIT.md)

## Область и доказательства

Закреплены 23 Go-тестовых файла и 28 web-тестовых файлов. Проверены селекторы, assertions, mock-границы, Go SQLite/Goose, WASM и SW. `httptest` без полного бинарника, jsdom и VM не считаются E2E.

| Проверка | Реальный результат |
|---|---|
| `go test ./...`, `go test -race -short ./...`, `go test -race -tags=integration ./...`, `go vet ./...` | Все прошли в Linux/arm64, Go 1.27.2, с сетевой изоляцией. |
| `golangci-lint run`, `gofmt -l` | 0 замечаний, предупреждение о deprecated `gomodguard`; gofmt не перечислил файлов. Не запускались `--fix` и форматирование с записью. |
| Vitest, `tsc --noEmit`, Vite production build | 28 файлов, 217/217 тестов; типы и сборка прошли на macOS/arm64, Node 26.14.0, с локально установленными зависимостями. Первый прогон не стартовал из-за OS-лимита процессов, после изменения лимита прошёл. Не `npm ci` в проверяемом checkout. |
| Vite `/passgen` | Обе сборки завершились; переменная процесса попала в URL, только `.env` не сработал: [ARC-03](ARCHITECTURE.md#arc-03). |
| Backend и `GOOS=js GOARCH=wasm go build` | Обе сборки прошли. `go version -m` не распознал WASM; сравнение байтов и проверка заголовка не требуют чтения Go build info. Настоящий браузерный OPAQUE не запускался. |
| `docker compose config --quiet` | Успех на синтетических значениях, без вывода секретов. Не smoke контейнера и не `nginx -t`. |

Go-тесты/сборки использовали заранее имеющийся контейнер без сети и привилегий, read-only копию исходников, read-only модульный кэш и временный scratch с ограничениями. Нативные Go lint и web проверки выполнялись на отдельных копиях/кэшах с запретом сети и ограниченной записью; зависимости не скачивались. Production, эксплуатационные данные и учётные данные не использовались.

## Подтверждённые находки

<a id="tst-01"></a>
### TST-01 — `make check` пропускает существующие наборы и production smoke

**Medium · P1** — вероятность гарантированная при опоре только на эту команду; охват: tagged auth integration, frontend, проверка типов и точного образа. [Makefile](../../Makefile#L59-L91) запускает lint/short race, но не `integration`; [frontend test](../../web/package.json#L6-L10) отдельный, [Docker](../../Dockerfile#L8-L12) только собирает. В tracked-дереве не найден обязательный CI/release workflow; внешние gates неизвестны. Один вход для Go race/integration, Vitest, typecheck, артефактных тестов и smoke. Приёмка: каждый набор действительно выбран, его провал блокирует выпуск. Происхождение артефакта отдельно: [OPS-07](DEVOPS.md#ops-07).

<a id="tst-02"></a>
### TST-02 — Go unit/integration targets не разделяют реальные границы

**Low · P2** — наблюдается при каждом запуске; охват: интерпретация результатов и повторная работа. [`-tags=integration`](../../Makefile#L59-L69) добавляет [единственный файл с build tag](../../internal/entities/auth/service/integration_test.go#L1-L3) к обычному набору; `-short` штатные тесты не исключает. Неотмеченные [тесты](../../internal/entities/vault/repository/sqlite/repository_test.go#L72-L168) уже используют файловую SQLite, реальные миграции и независимые подключения. Назвать наборы по фактической границе или осознанно разнести их; приёмка: списки обнаруженных тестов показывают нужные пересечения, ни одна проверка миграции не исчезает.

<a id="tst-03"></a>
### TST-03 — Тест запрета повторной TOTP-настройки не вызывает обработчик

**Medium · P1** — вероятность гарантированная для этого assertion; охват: серверный enrollment. [Тест](../../internal/entities/auth/transport/http/totp_test.go#L68-L91) только читает литерал `TOTPEnabled: true`; [HTTP-ветка](../../internal/entities/auth/transport/http/handler.go#L372-L393) не выполняется. Остальные [тесты](../../internal/entities/auth/transport/http/totp_test.go#L10-L66) проверяют генерацию/шифрование, а не verify. Проверять реальный handler и состояние БД после повторной настройки, confirm и вход с TOTP. Приёмка: регрессия в production-ветке вызывает падение проверки, действующая 2FA и recovery не меняются.

<a id="tst-04"></a>
### TST-04 — Некоторые integration и cross-language assertions слабее названия

**Low · P2** — вероятность высокая для ложной уверенности; охват: перечисленные assertions, не все auth- и crypto-тесты. [InviteRegistration](../../internal/entities/auth/service/integration_test.go#L309-L360) проверяет потребление, не транзакцию регистрации; [отказ bootstrap](../../internal/entities/auth/service/integration_test.go#L139-L165) принимает любую ошибку с невалидным OPAQUE, другой [сценарий](../../internal/entities/auth/service/integration_test.go#L189-L207) сильнее. [Первый Go-вектор](../../internal/entities/vault/service/generator_crosslang_test.go#L11-L46) логирует результат без фиксированного ожидания. Уточнить границы, добавить точные проверяемые состояния и frozen vectors; приёмка: тест ломается именно при заявленной регрессии. Каскад backup-кодов отдельно [проверяется](../../internal/entities/vault/repository/sqlite/deletion_cascade_test.go#L159-L212).

<a id="tst-05"></a>
### TST-05 — Два SW-теста проверяют строки, а сам тест попадает в dist

**Low · P2** — вероятность гарантированная при штатной сборке; охват: верификация PWA/публичная статика. [Два assertions](../../web/public/sw.test.js#L57-L67) проверяют наличие строк вместо фактических `activate` и network-first. Файл лежит в `public`; наличие `dist/sw.test.js` подтвердилось в собранном артефакте. [Релиз](../../Dockerfile#L44-L49) копирует dist целиком. Вынести тест из `public`, проверять реальное поведение с управляемыми кешем/сетевым исходом, разрешать только release-ассеты. Приёмка: список dist не содержит теста, тест обнаруживает отсутствие инвалидирования и неправильный fallback.

<a id="tst-06"></a>
### TST-06 — Часть тестов полагается на планировщик и стеночное время

**Low · P2** — вероятность неизвестна при штатной нагрузке; охват: связанные проверки, не доказанный production race. [Limiter cleanup test](../../internal/core/ratelimit/limiter_test.go#L71-L90) ждёт фиксированное время без подтверждения тика; [session expiry](../../internal/entities/auth/service/integration_test.go#L362-L377) закладывает короткое окно, проверка допуска зависит от того, успел ли тест продолжить. Один зелёный запуск не оценивает flaky rate. Использовать фиктивные часы или подтверждение cleanup; приёмка: точные граничные assertions без wall-clock ожидания и стабильные повторные race-прогоны.

## Риски, контрпроверки и открытые вопросы

Проверены реальный Go OPAQUE round trip, изоляция SQLite, каскады, конкурентные handles/квота, tagged bootstrap, React flows и WebCrypto envelope. React подменяет WASM и транспорт; SW — VM, не установленный worker. Остались сценарии на точном образе и реальном браузере: bootstrap → TOTP → vault → logout на `/` и `/passgen`, параллельные вкладки, refresh/rollback PWA, SQLite connection replacement и backup/restore. Отдельно нужна проверка фикстур старых зашифрованных записей и измерение flaky rate, а не вывод по одному прогону.
