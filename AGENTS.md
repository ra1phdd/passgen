# Инструкции для агентов

## Общие правила

- Всегда отвечайте на русском языке, если пользователь не попросил иначе.
- Соблюдайте архитектуру vertical slices + ports/adapters.
- `cmd/*` оставляйте composition root; бизнес-логику размещайте в `internal/entities/*/service`.

## Качество кода

### Линтер

**Обязательно** запускайте `golangci-lint` перед завершением работы:

```bash
golangci-lint run --fix
```

Параметр `--fix` автоматически исправляет часть замечаний. Всё, что линтер не смог исправить автоматически, **исправьте вручную**. Коммитить код с незакрытыми замечаниями линтера запрещено.

### Тесты и TDD

**Все фичи пишутся по правилу Test-Driven Development:**

1. Сначала напишите тест, который проверяет требуемое поведение (тест падает).
2. Реализуйте минимальный код, который заставит тест пройти.
3. Отрефакторьте код, сохраняя зелёные тесты.

**Перед завершением работы обязательно прогоните все тесты:**

```bash
go test ./...
```![](image.png)

Для integration-тестов используйте build tag `integration` и запускайте отдельно при необходимости. Unit-тесты должны быть быстрыми и изолированными.

### Принципы проектирования

#### DRY (Don't Repeat Yourself)

**Не повторяйте себя — но в меру.** Устраняйте дублирование смысловой логики, но не ради самого устранения:

- ✅ Выделяйте общую логику, когда она повторяется в 3+ местах.
- ✅ Создавайте переиспользуемые функции для сложных алгоритмов и бизнес-правил.
- ❌ Не выделяйте код в функцию, если это **сильно повышает связанность** между модулями.
- ❌ Не создавайте абстракции «на будущее».

**Запрещены бесполезные функции-обёртки из одной строки:**

```go
// ❌ Плохо — дублирование без профита
func (s *Service) URL(path string) (string, error) {
    return s.url(path, false)
}

func (s *Service) PreviewURL(path string) (string, error) {
    return s.url(path, true)
}
```

Такие обёртки раздувают кодовую базу и не дают реального переиспользования. Предпочитайте явность скрытым уровням косвенности.

#### KISS (Keep It Simple, Stupid)

**Простота превыше всего:**

- Пишите код, который легко читать и понимать с первого взгляда.
- Избегайте преждевременной оптимизации и избыточной абстракции.
- Решайте текущую задачу напрямую, без излишних обобщений.
- Если решение выглядит слишком сложным — вероятно, есть более простой способ.

#### Бритва Оккама

**«Не следует множить сущее без необходимости»:**

- Не добавляйте новые типы, интерфейсы, слои или зависимости без **крайней необходимости**.
- Каждая новая сущность должна решать реальную проблему, а не потенциальную.
- Простое решение из двух функций лучше архитектуры из пяти интерфейсов.
- Спросите себя: «Могу ли я решить это проще, используя меньше компонентов?»

#### SOLID (адаптация для Go)

**Single Responsibility Principle (SRP)**

Каждый тип/функция должна иметь одну причину для изменения:

```go
// ❌ Плохо — смешаны бизнес-логика и транспорт
type UserService struct {
    db *sql.DB
}

func (s *UserService) HandleHTTP(w http.ResponseWriter, r *http.Request) {
    // валидация HTTP + логика + запись в БД
}

// ✅ Хорошо — разделение ответственности
type UserService struct {
    repo UserRepository
}

func (s *UserService) CreateUser(ctx context.Context, data UserData) error {
    // только бизнес-логика
}

type UserHandler struct {
    service *UserService
}

func (h *UserHandler) HandleCreate(w http.ResponseWriter, r *http.Request) {
    // только HTTP-слой
}
```

**Open/Closed Principle (OCP)**

Код открыт для расширения, но закрыт для модификации. В Go это достигается через интерфейсы:

```go
type Storage interface {
    Save(ctx context.Context, data []byte) error
}

// Новая реализация не требует изменения существующего кода
type S3Storage struct{}
func (s *S3Storage) Save(ctx context.Context, data []byte) error { /* ... */ }

type LocalStorage struct{}
func (s *LocalStorage) Save(ctx context.Context, data []byte) error { /* ... */ }
```

**Liskov Substitution Principle (LSP)**

Реализации интерфейса должны быть взаимозаменяемы:

- Не нарушайте контракт интерфейса в реализациях.
- Не возвращайте неожиданные ошибки, не описанные в документации.
- Соблюдайте предусловия и постусловия.

**Interface Segregation Principle (ISP)**

Интерфейсы должны быть маленькими и специфичными:

```go
// ❌ Плохо — огромный интерфейс
type Repository interface {
    Create(ctx context.Context, data Data) error
    Update(ctx context.Context, data Data) error
    Delete(ctx context.Context, id string) error
    FindByID(ctx context.Context, id string) (Data, error)
    FindAll(ctx context.Context) ([]Data, error)
    Archive(ctx context.Context, id string) error
}

// ✅ Хорошо — маленькие интерфейсы по ответственности
type Creator interface {
    Create(ctx context.Context, data Data) error
}

type Finder interface {
    FindByID(ctx context.Context, id string) (Data, error)
}
```

В Go принято определять интерфейсы на стороне потребителя, а не провайдера. Требуйте только то, что действительно нужно.

**Dependency Inversion Principle (DIP)**

Зависимости должны идти от конкретного к абстрактному:

- Бизнес-логика не должна зависеть от деталей реализации (БД, HTTP, файлы).
- Используйте интерфейсы для инверсии зависимостей.
- `cmd/*` (composition root) связывает конкретные реализации с интерфейсами.

```go
// ✅ Service зависит от интерфейса, а не от конкретной БД
type Service struct {
    repo Repository // интерфейс
}

// cmd/main.go выполняет wiring
repo := postgres.NewRepository(db)
service := NewService(repo)
```

#### Читаемость сигнатур функций

**Если у функции больше 3 аргументов — создайте структуру.**

```go
// ❌ Плохо — нечитаемая длинная сигнатура
func (s *Service) render(ctx context.Context, request model.Request, spans []model.Span,
    baseKey, operationID string, started time.Time, report func(model.JobStatus) error,
    metrics string) (model.Result, cache.Key, error) {
    // ...
}

// ✅ Хорошо — контекст первым, затем структура параметров
type RenderParams struct {
    Request     model.Request
    Spans       []model.Span
    BaseKey     string
    OperationID string
    Started     time.Time
    Report      func(model.JobStatus) error
    Metrics     string
}

func (s *Service) render(ctx context.Context, params RenderParams) (model.Result, cache.Key, error) {
    // ...
}
```

**Правило:**
- `context.Context` всегда передаётся первым аргументом, **не в структуре**.
- Остальные параметры группируются в именованную структуру.
- Это улучшает читаемость и упрощает добавление новых параметров.

## Backend / Go

### Error Handling

- Всегда явно обрабатывайте ошибки. Не игнорируйте возвращаемые `error`.
- Используйте `fmt.Errorf` с `%w` для wrapping ошибок с контекстом.
- На границах системы (HTTP handlers, gRPC) логируйте ошибки и возвращайте понятные сообщения клиенту.
- Не возвращайте внутренние детали реализации в ошибках наружу.

### Документация

- Комментарий начинается с имени сущности: `// Service handles media operations.`
- Сложные алгоритмы и неочевидные решения комментируйте inline.

### Конкурентность

- Всегда передавайте `context.Context` в функции, выполняющие I/O или длительные операции.
- Следите за правильной отменой goroutines через context cancellation.
- Избегайте data races — используйте `sync.Mutex`, `sync.RWMutex` или каналы для синхронизации.
- Не забывайте вызывать `WaitGroup.Done()` и закрывать каналы.

### Resource Management

- Используйте `defer` для гарантированного освобождения ресурсов (файлы, соединения, locks).
- Всегда закрывайте `http.Response.Body`, даже при ошибках.
- Не забывайте про `context.WithTimeout` / `context.WithCancel` для предотвращения утечек goroutines.

### Граничная валидация

- Валидируйте входные данные на границах системы (HTTP handlers, CLI args).
- Используйте типы для выражения инвариантов (например, положительные числа через custom types с валидацией).
- Не полагайтесь на валидацию данных где-то глубоко внутри — проверяйте сразу на входе.

### Table-Driven Tests

Используйте table-driven tests для проверки множества сценариев:

```go
tests := []struct {
    name    string
    input   string
    want    Result
    wantErr bool
}{
    {"valid case", "input", expectedResult, false},
    {"error case", "bad", Result{}, true},
}

for _, tt := range tests {
    t.Run(tt.name, func(t *testing.T) {
        got, err := Process(tt.input)
        if (err != nil) != tt.wantErr {
            t.Errorf("error = %v, wantErr %v", err, tt.wantErr)
        }
        if !reflect.DeepEqual(got, tt.want) {
            t.Errorf("got %v, want %v", got, tt.want)
        }
    })
}
```

### Dependency Injection

- Не используйте глобальные переменные для зависимостей.
- Передавайте зависимости через конструкторы или параметры функций.
- `cmd/*` остаётся composition root, где происходит wiring всех зависимостей.

### Измеримость

- Используйте структурированное логирование.
- Логируйте важные события с контекстом (trace_id, user_id, operation).
- Не логируйте чувствительные данные (пароли, токены).

### Производительность

- Не оптимизируйте без измерений. Используйте профилирование (`pprof`) и бенчмарки перед оптимизацией.
- Избегайте преждевременной оптимизации — сначала сделайте код правильным и читаемым.
- Пишите бенчмарки для критичных по производительности участков.

## Документация

### Структура документации

**Все документы двуязычные** — английская и русская версии в отдельных директориях:

```
/
├── README.md              # Английский с красивой шапкой
├── README.ru.md           # Русский с красивой шапкой
├── LICENSE                # MIT License
└── docs/
    ├── en/                # Английская документация
    │   ├── API.md
    │   ├── ARCHITECTURE.md
    │   ├── CONFIGURATION.md
    │   ├── CONTRIBUTING.md
    │   ├── DEPLOYMENT.md
    │   ├── DEVELOPMENT.md
    │   ├── OPERATIONS.md
    │   └── SECURITY.md
    └── ru/                # Русская документация
        ├── API.md
        ├── ARCHITECTURE.md
        ├── CONFIGURATION.md
        ├── CONTRIBUTING.md
        ├── DEPLOYMENT.md
        ├── DEVELOPMENT.md
        ├── OPERATIONS.md
        └── SECURITY.md
```

### Правила именования

- ✅ **Все файлы документации в UPPERCASE**: `API.md`, `CONFIGURATION.md`, `DEPLOYMENT.md`
- ✅ **Только английский по умолчанию**: базовые файлы без суффикса — английские
- ✅ **Два языка**: `docs/en/` для английского, `docs/ru/` для русского
- ✅ **README только в корне**: нет `docs/README.md`
- ❌ **Не используйте маленькие буквы**: `configuration.md` → `CONFIGURATION.md`

### Шапки документов

**Каждый файл документации должен иметь языковую шапку по центру:**

```markdown
<div align="center">

**English** | [Русский](../ru/FILENAME.md)

</div>
```

Или для русской версии:

```markdown
<div align="center">

[English](../en/FILENAME.md) | **Русский**

</div>
```

### Шапка README

README файлы должны иметь красивую шапку с бейджами:

```markdown
<div align="center">
<h1>Project Name</h1>
<p>Short description of the project</p>

<p>
    <img src="https://img.shields.io/badge/Go-1.27+-00ADD8?style=flat&logo=go&logoColor=white" alt="Go">
    <img src="https://img.shields.io/badge/Node.js-22+-339933?style=flat&logo=node.js&logoColor=white" alt="Node.js">
    <img src="https://img.shields.io/badge/license-MIT-green" alt="License">
</p>

**English** | [Русский](README.ru.md)
</div>
```

### Перекрёстные ссылки

**Важно:** Русские документы ссылаются только на русские, английские — только на английские.

❌ **Неправильно:**
```markdown
<!-- В русском документе -->
См. [Configuration](../en/CONFIGURATION.md)
```

✅ **Правильно:**
```markdown
<!-- В русском документе -->
См. [Конфигурация](CONFIGURATION.md)
```

**Переключение языков только в шапках документов.**

### Секции README

Обязательные секции для корневых README файлов:

1. **Шапка** с названием, описанием, бейджами и переключением языков
2. **Features** — ключевые возможности проекта
3. **Quick Start** — быстрый старт для разработки
4. **Installation** — варианты установки:
   - Precompiled binaries
   - Docker images
   - Building from source
5. **Documentation** — ссылки на документы в `docs/en/` или `docs/ru/`
6. **Contributing** — ссылка на `docs/en/CONTRIBUTING.md` или `docs/ru/CONTRIBUTING.md`
7. **License** — ссылка на LICENSE файл

### Добавление нового документа

При создании нового документа:

1. Создайте английскую версию: `docs/en/NEWDOC.md`
2. Создайте русскую версию: `docs/ru/NEWDOC.md`
3. Добавьте языковую шапку в оба файла
4. Обновите ссылки в README файлах (если нужно)
5. Убедитесь, что внутренние ссылки указывают на документы того же языка
