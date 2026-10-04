import { describe, it, expect } from 'vitest'
import { masterPasswordScore } from './passwordStrength'

describe('masterPasswordScore', () => {
  it('returns 0 for empty password', () => {
    expect(masterPasswordScore('')).toBe(0)
  })

  it('returns 0 for common passwords', () => {
    expect(masterPasswordScore('password')).toBe(0)
    expect(masterPasswordScore('qwerty')).toBe(0)
    expect(masterPasswordScore('123456')).toBe(0)
    expect(masterPasswordScore('admin')).toBe(0)
  })

  it('returns 0 for repeating characters', () => {
    expect(masterPasswordScore('aaaaaa')).toBe(0)
    expect(masterPasswordScore('1111111')).toBe(0)
  })

  it('returns 1 for password with only length >= 6', () => {
    expect(masterPasswordScore('abcdef')).toBe(1)
  })

  it('returns 2 for password with length and uppercase', () => {
    expect(masterPasswordScore('Abcdef')).toBe(2)
  })

  it('returns 3 for password with length, uppercase, and special char', () => {
    expect(masterPasswordScore('Abcde!')).toBe(3)
  })

  it('returns 4 for strong password (length >= 12, uppercase, special)', () => {
    expect(masterPasswordScore('Abcdefgh123!')).toBe(4)
  })

  it('increments score for length >= 6', () => {
    expect(masterPasswordScore('abcdef')).toBeGreaterThan(0)
  })

  it('increments score for uppercase letters', () => {
    const withLower = masterPasswordScore('abcdef')
    const withUpper = masterPasswordScore('Abcdef')
    expect(withUpper).toBeGreaterThan(withLower)
  })

  it('increments score for special characters', () => {
    const withoutSpecial = masterPasswordScore('Abcdef')
    const withSpecial = masterPasswordScore('Abcde!')
    expect(withSpecial).toBeGreaterThan(withoutSpecial)
  })

  it('increments score for length >= 12', () => {
    const short = masterPasswordScore('Abcde!')
    const long = masterPasswordScore('Abcdefgh123!')
    expect(long).toBeGreaterThan(short)
  })
})
