/**
 * Calculate master password strength score
 * Returns 0-4 where 4 is strongest
 */
export function masterPasswordScore(value: string): number {
  let score = 0

  if (value.length >= 6) score++
  if (/[A-Z]/.test(value)) score++
  if (/[^A-Za-z0-9]/.test(value)) score++
  if (value.length >= 12) score++

  // Penalize common passwords and repeating characters
  if (
    /^(?:qwerty|password|1234|123456|admin|letmein)$/i.test(value) ||
    /^(.)\1+$/.test(value)
  ) {
    return 0
  }

  return score
}

export const usernameHint = 'От 3 до 32 символов: латинские буквы, цифры, дефис или подчёркивание.'
export const masterPasswordHint = 'Минимум 6 символов, заглавная латинская буква A–Z и спецсимвол.'

export function newMasterPasswordError(value: string): string | undefined {
  if (!value) return 'Введите мастер-пароль.'
  const missing = []
  if (value.length < 6) missing.push('минимум 6 символов')
  if (!/[A-Z]/.test(value)) missing.push('заглавная латинская буква A–Z')
  if (!/[^A-Za-z0-9]/.test(value)) missing.push('спецсимвол')
  if (missing.length) return `Не хватает: ${missing.join(', ')}.`
  if (masterPasswordScore(value) === 0) return 'Выберите менее предсказуемый мастер-пароль.'
}
