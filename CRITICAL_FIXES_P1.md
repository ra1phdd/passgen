# Сводка по приоритетным задачам (P1)

## Высокий приоритет — исправить в течение недели

### P1-1: Rate limiting для setup token

**Файл:** `cmd/main/main.go`

**Проблема:**
Setup endpoint использует общий `authLimiter` (5 req/min), но setup token живет только 15 минут и является критически важным.

**Решение:**
```go
// cmd/main/main.go
setupLimiter := ratelimit.New(rate.Limit(1.0/60.0), 2) // 1 req/min, burst 2

// Apply to setup endpoints
api.Handle(cfg.BasePath+"/api/setup/", stripBasePath(setupLimiter.Middleware(getIP)(authHandler.Middleware(authHandler))))
```

---

### P1-2: XSS через base path injection

**Файл:** `cmd/main/main.go:203`

**Проблема:**
```go
html = strings.Replace(html, `<meta name="base-path" content="" />`,
    `<meta name="base-path" content="`+basePath+`" />`, 1)
```

Если `basePath` содержит `">`, можно внедрить атрибуты.

**Решение:**
```go
import "html"

html = strings.Replace(html, `<meta name="base-path" content="" />`,
    `<meta name="base-path" content="`+html.EscapeString(basePath)+`" />`, 1)
```

---

### P1-3: Ограничение размера ciphertext

**Файл:** `internal/entities/vault/transport/http/handler.go`

**Решение:**
```go
const (
    maxCiphertextSize = 4 << 10  // 4KB per item
    maxVaultItems     = 10000    // max items per user
)

func (h *Handler) put(w http.ResponseWriter, r *http.Request, user sqlite.User) {
    var item itemDTO
    decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10))
    decoder.DisallowUnknownFields()
    if err := decoder.Decode(&item); err != nil {
        writeError(w, http.StatusBadRequest, "invalid encrypted record")
        return
    }

    ciphertext := decode(item.Ciphertext)
    if len(ciphertext) > maxCiphertextSize {
        writeError(w, http.StatusBadRequest, "ciphertext too large")
        return
    }

    // Check vault size
    items, err := h.repo.List(r.Context(), user.ID)
    if err != nil {
        writeError(w, http.StatusInternalServerError, "cannot check vault size")
        return
    }
    if len(items) >= maxVaultItems {
        writeError(w, http.StatusForbidden, "vault is full")
        return
    }

    // ... rest of existing logic
}
```

---

### P1-4: Документировать поведение session timeouts

**Файл:** `internal/entities/auth/service/service.go`

**Решение:**
Добавить комментарий:
```go
// ValidateSession authenticates a raw cookie and enforces idle/absolute timeouts.
// The idle timeout is reset on each request (via TouchSession), but the absolute
// timeout is NOT extended. A session always expires after SessionAbsolute duration,
// regardless of activity. This prevents indefinite session lifetime.
func (s *Service) ValidateSession(ctx context.Context, rawToken string) (sqlite.User, sqlite.Session, error) {
    // ... existing implementation
}
```

---

### P1-5: Защита от повторного TOTP setup

**Файл:** `internal/entities/auth/transport/http/handler.go`

**Решение:**
```go
func (h *Handler) totpSetup(w http.ResponseWriter, r *http.Request) {
    user, ok := h.requireUser(w, r)
    if !ok {
        return
    }

    // NEW: Prevent re-setup if TOTP already enabled
    if user.TOTPEnabled {
        writeError(w, http.StatusBadRequest, "two-factor authentication is already enabled")
        return
    }

    secret, uri, err := h.totp.Generate(user.Username)
    // ... rest of existing logic
}
```

---

### P1-6: Оптимистичная блокировка для vault items

**Файл:** `internal/entities/vault/repository/sqlite/repository.go`

**Миграция:**
```sql
-- 00002_add_version_to_vault_items.sql
ALTER TABLE vault_items ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
```

**Репозиторий:**
```go
func (r *Repository) Put(ctx context.Context, userID string, item Item) error {
    if item.Version == 0 {
        item.Version = 1
    }

    result, err := r.db.ExecContext(ctx, `
INSERT INTO vault_items (id, user_id, nonce, ciphertext, format_version, version, created_at, updated_at)
VALUES (?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
ON CONFLICT(id) DO UPDATE SET
    nonce=excluded.nonce,
    ciphertext=excluded.ciphertext,
    format_version=excluded.format_version,
    version=version+1,
    updated_at=datetime('now')
WHERE vault_items.user_id = excluded.user_id AND vault_items.version = ?`,
        item.ID, userID, item.Nonce, item.Ciphertext, item.Version, item.Version, item.Version-1)

    if err != nil {
        return fmt.Errorf("put vault item: %w", err)
    }

    rows, err := result.RowsAffected()
    if err != nil {
        return fmt.Errorf("check put result: %w", err)
    }

    if rows == 0 {
        return errors.New("concurrent modification detected")
    }

    return nil
}
```

---

### P1-7: Warning при ephemeral secrets

**Файл:** `cmd/main/main.go`

**Решение:**
```go
opaqueServer, err := appopaque.New(cfg.OpaqueServerMaterial.String())
if err != nil {
    return err
}

if cfg.OpaqueServerMaterial.String() == "" {
    log.Error("CRITICAL: Using ephemeral OPAQUE server material - all users will lose access on restart!")
}

totpKey, err := loadSecretKey(cfg.TOTPEncryptionKey.String())
if err != nil {
    return fmt.Errorf("load TOTP encryption key: %w", err)
}

if cfg.TOTPEncryptionKey.String() == "" {
    log.Error("CRITICAL: Using ephemeral TOTP encryption key - all TOTP secrets will be lost on restart!")
}
```

---

### P1-8: Pagination для vault items

**Файл:** `internal/entities/vault/transport/http/handler.go`

**Для MVP:** Оставить без pagination, но добавить ограничение:
```go
func (h *Handler) list(w http.ResponseWriter, r *http.Request, user sqlite.User) {
    items, err := h.repo.List(r.Context(), user.ID)
    if err != nil {
        writeError(w, http.StatusInternalServerError, "cannot load vault")
        return
    }

    // Sanity check - should never happen if P1-3 is implemented
    if len(items) > 10000 {
        log.Warn("vault size exceeds limit", logger.String("user_id", user.ID), logger.Int("count", len(items)))
    }

    response := make([]itemDTO, 0, len(items))
    for _, item := range items {
        response = append(response, itemDTO{ID: item.ID, Nonce: encode(item.Nonce), Ciphertext: encode(item.Ciphertext), Version: item.Version})
    }
    writeJSON(w, http.StatusOK, map[string]any{"items": response, "envelope": encode(user.VaultEnvelope)})
}
```

**Post-MVP:** Добавить полноценную pagination.

---

### P1-9: Валидация envelope перед расшифровкой

**Файл:** `web/src/crypto.ts`

**Решение:**
```typescript
export async function openVaultEnvelope(
  exportKey: Uint8Array,
  envelopeBase64: string
): Promise<{ vaultKey: Uint8Array; passwordKey: Uint8Array }> {
  // Validate base64
  if (!envelopeBase64 || envelopeBase64.length > 10000) {
    throw new Error('Invalid envelope: empty or too large');
  }

  let envelopeJson: string;
  try {
    envelopeJson = new TextDecoder().decode(decodeBase64(envelopeBase64));
  } catch (e) {
    throw new Error('Invalid envelope: not valid base64');
  }

  let envelope: VaultEnvelope;
  try {
    envelope = JSON.parse(envelopeJson);
  } catch (e) {
    throw new Error('Invalid envelope: not valid JSON');
  }

  // Validate structure
  if (envelope.version !== 1 && envelope.version !== 2) {
    throw new Error('Unsupported vault envelope version');
  }

  if (!envelope.salt || !envelope.nonce || !envelope.ciphertext) {
    throw new Error('Invalid envelope: missing required fields');
  }

  // Validate field lengths
  if (envelope.salt.length > 1000 || envelope.nonce.length > 1000 || envelope.ciphertext.length > 1000) {
    throw new Error('Invalid envelope: field too large');
  }

  const kdf = envelopeKDF(envelope);
  const salt = decodeBase64(envelope.salt);
  const derivedKey = await deriveVaultKey(exportKey, salt, kdf.iterations);

  const vaultKey = await decrypt(derivedKey, envelope.nonce, envelope.ciphertext, 'passgen-vault-envelope-v1');

  // ... rest of existing logic
}
```

---

### P1-10: Ограничение concurrent sessions

**Файл:** `internal/entities/auth/service/service.go`

**Решение:**
```go
const maxSessionsPerUser = 10

func (s *Service) createSession(ctx context.Context, user sqlite.User) (SessionResult, error) {
    // Check existing session count
    sessions, err := s.store.ListSessions(ctx)
    if err != nil {
        return SessionResult{}, err
    }

    userSessions := 0
    var oldestSessionID string
    oldestCreatedAt := time.Now()

    for _, sess := range sessions {
        if sess.UserID == user.ID {
            userSessions++
            if sess.CreatedAt.Before(oldestCreatedAt) {
                oldestCreatedAt = sess.CreatedAt
                oldestSessionID = sess.ID
            }
        }
    }

    // If at limit, revoke oldest session
    if userSessions >= maxSessionsPerUser && oldestSessionID != "" {
        _ = s.store.RevokeSession(ctx, oldestSessionID)
    }

    // Create new session
    token, err := NewToken()
    // ... rest of existing logic
}
```

---

## Чеклист P1

- [ ] P1-1: Setup rate limiting (15 мин)
- [ ] P1-2: Base path escaping (5 мин)
- [ ] P1-3: Ciphertext size limits (30 мин)
- [ ] P1-4: Session timeout docs (5 мин)
- [ ] P1-5: TOTP re-setup protection (10 мин)
- [ ] P1-6: Optimistic locking (1 час)
- [ ] P1-7: Ephemeral secrets warning (10 мин)
- [ ] P1-8: Vault size limit (15 мин)
- [ ] P1-9: Envelope validation (30 мин)
- [ ] P1-10: Session limit (30 мин)

**Общее время:** ~4 часа

---

**Статус:** 🟠 ВЫСОКИЙ ПРИОРИТЕТ
**Срок:** В течение недели после P0
