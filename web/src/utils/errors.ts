export function humanizeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error ?? '')
  const normalized = message.toLowerCase()

  if (normalized.includes('code is incorrect')) return 'Код введён неверно'
  if (normalized.includes('username or password is incorrect') || normalized.includes('authentication failed') || normalized.includes('invalid element encoding')) {
    return 'Неверный логин или пароль'
  }
  if (normalized.includes('криптографический модуль ещё загружается')) return message
  if (normalized.includes('request rejected')) return 'Запрос отклонён. Обновите страницу и попробуйте снова.'
  if (normalized.includes('rate limit') || normalized.includes('too many requests')) return 'Слишком много попыток. Подождите немного и попробуйте снова.'
  if (normalized.includes('failed to fetch') || normalized.includes('networkerror')) return 'Не удалось связаться с сервером. Проверьте подключение.'
  if (/[А-Яа-яЁё]/.test(message)) return message
  return 'Не удалось выполнить запрос. Попробуйте снова.'
}
