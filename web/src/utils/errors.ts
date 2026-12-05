export function humanizeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error ?? '')
  const normalized = message.toLowerCase()

  // Аутентификация
  if (normalized.includes('code is incorrect')) return 'Неверный код. Проверьте код в приложении.'
  if (normalized.includes('username or password is incorrect') || normalized.includes('authentication failed') || normalized.includes('invalid element encoding')) {
    return 'Неверный логин или пароль'
  }
  if (normalized.includes('session expired') || normalized.includes('unauthorized')) {
    return 'Сессия истекла. Войдите заново.'
  }
  if (normalized.includes('account is blocked') || normalized.includes('user is blocked')) {
    return 'Аккаунт заблокирован. Обратитесь к администратору.'
  }

  // TOTP
  if (normalized.includes('totp already enabled')) return 'Двухфакторная защита уже включена'
  if (normalized.includes('totp not enabled')) return 'Двухфакторная защита не настроена'
  if (normalized.includes('backup code') && normalized.includes('invalid')) {
    return 'Неверный резервный код'
  }

  // Приглашения
  if (normalized.includes('invitation') && normalized.includes('expired')) {
    return 'Срок действия приглашения истёк'
  }
  if (normalized.includes('invitation') && normalized.includes('invalid')) {
    return 'Неверный токен приглашения'
  }
  if (normalized.includes('invitation') && normalized.includes('already used')) {
    return 'Приглашение уже использовано'
  }

  // Хранилище
  if (normalized.includes('vault is empty')) return 'Хранилище пусто'
  if (normalized.includes('item not found')) return 'Запись не найдена'
  if (normalized.includes('duplicate')) return 'Такая запись уже существует'
  if (normalized.includes('decryption failed') || normalized.includes('encryption failed')) {
    return 'Ошибка шифрования. Попробуйте разблокировать хранилище заново.'
  }

  // Валидация
  if (normalized.includes('password too weak')) {
    return 'Пароль слишком слабый. Используйте минимум 6 символов, заглавную букву и спецсимвол.'
  }
  if (normalized.includes('username already exists')) return 'Имя пользователя уже занято'
  if (normalized.includes('invalid username')) return 'Некорректное имя пользователя'
  if (normalized.includes('invalid domain')) return 'Некорректный домен'
  if (normalized.includes('invalid rules')) return 'Некорректные правила генерации пароля'

  // Сеть и сервер
  if (normalized.includes('криптографический модуль ещё загружается')) return message
  if (normalized.includes('origin header') && normalized.includes('configured public origin')) {
    return 'Origin не совпадает с PASSGEN_PUBLIC_ORIGIN. Проверьте домен, схему и настройки reverse proxy.'
  }
  if (normalized.includes('csrf token is missing or invalid')) {
    return 'CSRF-токен отсутствует или устарел. Обновите страницу и войдите снова.'
  }
  if (normalized.includes('request rejected')) return 'Запрос отклонён. Обновите страницу и попробуйте снова.'
  if (normalized.includes('rate limit') || normalized.includes('too many requests')) {
    return 'Слишком много попыток. Подождите немного и попробуйте снова.'
  }
  if (normalized.includes('failed to fetch') || normalized.includes('networkerror')) {
    return 'Не удалось связаться с сервером. Проверьте подключение к интернету.'
  }
  if (normalized.includes('timeout')) return 'Время ожидания истекло. Попробуйте снова.'
  if (normalized.includes('internal server error') || normalized.includes('500')) {
    return 'Ошибка сервера. Попробуйте через несколько минут.'
  }
  if (normalized.includes('service unavailable') || normalized.includes('503')) {
    return 'Сервис временно недоступен. Попробуйте через минуту.'
  }

  // Права доступа
  if (normalized.includes('forbidden') || normalized.includes('403')) {
    return 'Недостаточно прав для выполнения действия'
  }
  if (normalized.includes('not found') || normalized.includes('404')) {
    return 'Ресурс не найден'
  }

  // Если сообщение уже на русском, возвращаем как есть
  if (/[А-Яа-яЁё]/.test(message)) return message

  // Дефолтное сообщение
  return 'Не удалось выполнить запрос. Попробуйте снова.'
}
