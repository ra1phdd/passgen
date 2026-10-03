export function masterPasswordScore(value: string): number {
  let score = 0
  if (value.length >= 6) score++
  if (/[A-Z]/.test(value)) score++
  if (/[^A-Za-z0-9]/.test(value)) score++
  if (value.length >= 12) score++
  if (
    /^(?:qwerty|password|1234|123456|admin|letmein)$/i.test(value) ||
    /^(.)\1+$/.test(value)
  ) {
    return 0
  }
  return score
}

export function getBasePath(): string {
  const meta = document.querySelector('meta[name="base-path"]')
  return meta?.getAttribute('content') || ''
}

export const bytesToB64 = (value: ArrayBuffer | Uint8Array): string =>
  btoa(String.fromCharCode(...new Uint8Array(value)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '')

export const b64ToBytes = (value: string): Uint8Array =>
  Uint8Array.from(
    atob(value.replaceAll('-', '+').replaceAll('_', '/') + '==='.slice((value.length + 3) % 4)),
    (c) => c.charCodeAt(0)
  )
