# Environment Variables

## VITE_DISABLE_SW

Отключает регистрацию Service Worker для дебага фронтенда.

**По умолчанию:** `false` (SW включен)

**Использование:**

```bash
# Отключить SW для разработки
VITE_DISABLE_SW=true npm run dev

# Или в .env.local
echo "VITE_DISABLE_SW=true" >> .env.local
```

При запуске с `VITE_DISABLE_SW=true`:
- Service Worker не регистрируется
- Vite не кеширует index.js и стили
- В консоли: `[Passgen] Service worker disabled (development mode)`

При запуске без флага (продакшн):
- Service Worker регистрируется нормально
- В консоли: `[Passgen] Service worker enabled`

## Commit SHA в консоли

При каждом запуске приложения в консоль выводится сокращенный SHA последнего коммита:

```
[Passgen] Build: 6968f9b
```

Это помогает убедиться, что изменения применились.

Commit SHA автоматически вычисляется при сборке через `git rev-parse --short HEAD`.
