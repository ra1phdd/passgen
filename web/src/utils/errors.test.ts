import { describe, expect, it } from 'vitest'
import { humanizeError } from './errors'

describe('humanizeError', () => {
  it('hides technical OPAQUE errors behind the login message', () => {
    expect(humanizeError(new Error('authentication failed decrypted server public key is invalid element Decode: ristretto255: invalid element encoding'))).toBe('Неверный логин или пароль')
  })

  it('translates an invalid TOTP code', () => {
    expect(humanizeError(new Error('code is incorrect'))).toBe('Неверный код. Проверьте код в приложении.')
  })
})
