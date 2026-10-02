# Критические исправления (P0) — Требуют немедленного внимания

## 1. Валидация символьного алфавита и документирование ограничений

**Файлы:**
- `internal/entities/vault/service/generator.go`
- `web/src/generator.ts`
- Новый: `internal/entities/vault/service/generator_alphabet_test.go`

**Проблема:**
Фиксированный алфавит `!@#$%^&*_-+=` не документирован, нет кросс-проверки между Go и TypeScript.

**Исправление:**
```go
// internal/entities/vault/service/generator.go
const (
    // SymbolAlphabet defines the fixed set of special characters for password generation.
    // Sites that reject any of these symbols MUST disable the symbols class entirely.
    // Per-symbol customization is out of MVP scope per specification section "Canonicalization and password rules".
    SymbolAlphabet = "!@#$%^&*_-+="
)

// ValidateSymbolAlphabet ensures frontend and backend use identical symbol sets.
func ValidateSymbolAlphabet(clientAlphabet string) bool {
    return clientAlphabet == SymbolAlphabet
}
```

**Тесты:**
- Кросс-проверка константы между Go и TypeScript
- UI тест: показать пользователю информацию о фиксированном алфавите

---

## 2. Систематическая очистка OPAQUE состояния

**Файлы:**
- `web/src/main.tsx`
- `web/src/crypto.ts`

**Проблема:**
Не все пути ошибок очищают OPAQUE состояние, что может привести к утечке мастер-пароля.

**Исправление:**
```typescript
// web/src/main.tsx
// Обернуть все async операции с OPAQUE
const withOpaqueCleanup = async <T,>(fn: () => Promise<T>): Promise<T> => {
  try {
    return await fn()
  } catch (e) {
    if (opaque) {
      opaque.clear()
    }
    throw e
  }
}

// Применить ко всем submitLogin, submitTotp, etc.
const submitLogin = async (event: React.FormEvent) => {
  event.preventDefault()
  setError('')
  // ... validation ...
  setLoading(true)
  try {
    await withOpaqueCleanup(async () => {
      // ... existing logic ...
    })
  } catch (e) {
    setError((e as Error).message)
  } finally {
    setLoading(false)
  }
}
```

**Также:**
```typescript
// web/src/crypto.ts
export function clearSensitiveData(data: Uint8Array | ArrayBuffer): void {
  const view = data instanceof ArrayBuffer ? new Uint8Array(data) : data;
  // Multiple overwrites to defeat optimizer
  crypto.getRandomValues(view as Uint8Array<ArrayBuffer>);
  view.fill(0);
  crypto.getRandomValues(view as Uint8Array<ArrayBuffer>);
}
```

---

## 3. Безопасная обработка BASE64 с явными ошибками

**Файлы:**
- `internal/entities/vault/transport/http/handler.go`
- `internal/entities/auth/transport/http/handler.go`

**Проблема:**
`decode()` возвращает `nil` при ошибке, что неотличимо от пустого массива.

**Исправление:**
```go
// internal/core/encoding/base64.go (новый файл)
package encoding

import (
    "encoding/base64"
    "errors"
)

var ErrInvalidBase64 = errors.New("invalid base64 encoding")

// DecodeRawURL decodes base64url without padding.
func DecodeRawURL(value string) ([]byte, error) {
    if value == "" {
        return nil, errors.New("empty base64 string")
    }
    decoded, err := base64.RawURLEncoding.DecodeString(value)
    if err != nil {
        return nil, ErrInvalidBase64
    }
    return decoded, nil
}

// EncodeRawURL encodes to base64url without padding.
func EncodeRawURL(value []byte) string {
    return base64.RawURLEncoding.EncodeToString(value)
}
```

Заменить все `decode()`/`encode()` на эту реализацию с явной обработкой ошибок.

---

## 4. Проверка дубликатов domain+account перед созданием

**Файлы:**
- `web/src/main.tsx`

**ВАЖНО:** Пароль генерируется детерминированно из domain+account+rules. Дубликат с теми же domain+account создаст **ту же запись с теми же правилами**, что бессмысленно. Дубликат с другими правилами создаст **другой пароль** для того же сайта, что может запутать пользователя.

**Исправление на фронтенде:**
```typescript
const create = async (event: React.FormEvent) => {
  event.preventDefault()
  if (!vaultKey || !passwordKey || !user) return

  let normalized: string
  let trimmedAccount: string
  try {
    normalized = normalizeDomain(newDomain)
    trimmedAccount = normalizeAccount(newAccount)
  } catch (e) {
    setError((e as Error).message)
    return
  }

  // NEW: Check for duplicate
  const duplicate = items.find(
    item => item.domain === normalized && item.account === trimmedAccount
  )

  if (duplicate) {
    const rulesMatch =
      duplicate.rules.length === createRules.length &&
      duplicate.rules.digits === createRules.digits &&
      duplicate.rules.symbols === createRules.symbols

    if (rulesMatch) {
      setError(
        `Запись для ${normalized} (${trimmedAccount}) с такими же правилами уже существует.\n\n` +
        `Пароль детерминированный — дубликат создаст идентичный пароль.`
      )
      return
    }

    if (!window.confirm(
      `Запись для ${normalized} (${trimmedAccount}) уже существует с другими правилами.\n\n` +
      `Пароль генерируется детерминированно из domain+account+rules.\n` +
      `Создание дубликата с другими правилами сгенерирует ДРУГОЙ пароль для того же сайта.\n\n` +
      `Это может запутать. Вместо этого рекомендуется изменить правила в существующей записи.\n\n` +
      `Всё равно создать дубликат?`
    )) {
      return
    }
  }

  // ... rest of creation logic
}
```

**Примечание:** Уникальный индекс в БД невозможен, т.к. domain и account зашифрованы. Проверка выполняется только на клиенте после расшифровки.

---

## 5. Валидация правил перед сохранением (не при генерации)

**Файлы:**
- `internal/entities/vault/service/generator.go`
- `internal/entities/vault/transport/http/handler.go`
- `web/src/generator.ts`

**Проблема:**
Валидация правил выполняется при генерации, а не при сохранении.

**Исправление:**

```go
// internal/entities/vault/service/generator.go
func (r Rules) Validate() error {
    if r.Length < 6 || r.Length > 128 {
        return fmt.Errorf("%w: length must be between 6 and 128", errInvalidRules)
    }

    // Count required character classes
    requiredClasses := 1 // letters always included
    if r.Digits {
        requiredClasses++
    }
    if r.Symbols {
        requiredClasses++
    }

    if r.Length < requiredClasses {
        return fmt.Errorf("%w: length %d is too short for %d required character classes",
            errInvalidRules, r.Length, requiredClasses)
    }

    return nil
}
```

```go
// internal/entities/vault/transport/http/handler.go
func (h *Handler) put(w http.ResponseWriter, r *http.Request, user sqlite.User) {
    var item itemDTO
    // ... existing decoding ...

    // NEW: Validate decrypted rules before saving
    // NOTE: Rules are encrypted, so we need to decrypt first to validate
    // This is a design tradeoff: either accept invalid rules or decrypt on server
    // Current spec says "rejected before saving" but doesn't specify where

    // For MVP: rely on frontend validation
    // For production: consider adding unencrypted rule metadata for validation

    if err := h.repo.Put(r.Context(), user.ID, sqlite.Item{...}); err != nil {
        writeError(w, http.StatusInternalServerError, "cannot save vault record")
        return
    }
    w.WriteHeader(http.StatusNoContent)
}
```

**Синхронизация frontend валидации:**
```typescript
// web/src/generator.ts
export function validateRules(rules: PasswordRules): string | null {
  if (rules.length < 6 || rules.length > 128) {
    return 'Password length must be between 6 and 128';
  }

  // Count required classes
  let requiredClasses = 1; // letters always included
  if (rules.digits) requiredClasses++;
  if (rules.symbols) requiredClasses++;

  if (rules.length < requiredClasses) {
    return `Password length ${rules.length} is too short for ${requiredClasses} required character classes`;
  }

  return null;
}
```

Применить перед созданием/обновлением:
```typescript
const create = async (event: React.FormEvent) => {
  // ...
  const validationError = validateRules(createRules);
  if (validationError) {
    setError(validationError);
    return;
  }
  // ...
}
```

---

## Чеклист для проверки после исправления

- [ ] Все 5 исправлений реализованы
- [ ] Добавлены unit-тесты для каждого исправления
- [ ] Frontend и backend константы синхронизированы
- [ ] Все error paths очищают чувствительные данные
- [ ] Base64 декодирование всегда возвращает явную ошибку
- [ ] Предупреждение о дубликатах показывается пользователю
- [ ] Валидация правил выполняется перед сохранением и генерацией
- [ ] `golangci-lint run --fix` проходит без ошибок
- [ ] `go test ./...` проходит без ошибок
- [ ] Фронтенд build успешен (`npm run build`)
- [ ] Ручное тестирование всех 5 сценариев

---

## Порядок исправления

1. **#3 (BASE64)** — фундаментальное, влияет на остальные
2. **#5 (Валидация правил)** — предотвращает сохранение невалидных данных
3. **#4 (Дубликаты)** — улучшает UX, предотвращает путаницу
4. **#2 (Очистка OPAQUE)** — безопасность
5. **#1 (Алфавит)** — документирование и тесты

Общее время на исправление: **4-6 часов**

---

## Тестирование после исправления

### Сценарий 1: Символьный алфавит
1. Создать запись с symbols=true
2. Сгенерировать пароль
3. Проверить, что используются только `!@#$%^&*_-+=`
4. Убедиться, что UI показывает информацию о фиксированном алфавите

### Сценарий 2: Очистка OPAQUE
1. Ввести неправильный мастер-пароль
2. Проверить, что `opaque.clear()` вызван
3. Проверить в DevTools, что состояние очищено
4. Попробовать войти снова с правильным паролем

### Сценарий 3: BASE64
1. Отправить PUT запрос с невалидным base64 в `nonce`
2. Ожидать 400 Bad Request с сообщением "invalid nonce: must be valid base64"
3. Проверить, что запись не сохранена

### Сценарий 4: Дубликаты
1. Создать запись для example.com + user@mail.com
2. Попробовать создать еще одну с теми же domain+account
3. Увидеть предупреждение
4. Подтвердить создание дубликата
5. Убедиться, что две записи существуют

### Сценарий 5: Валидация правил
1. Попробовать создать запись с length=5, digits=true, symbols=true
2. Ожидать ошибку "Password length 5 is too short for 3 required character classes"
3. Убедиться, что запись не создана
4. Установить length=6 и создать успешно

---

**Дата создания:** 2024-10-02
**Статус:** 🔴 ТРЕБУЕТ НЕМЕДЛЕННОГО ИСПРАВЛЕНИЯ
