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
