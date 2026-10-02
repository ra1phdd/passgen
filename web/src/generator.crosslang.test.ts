import { describe, it, expect } from 'vitest'
import { generatePassword, defaultRules, normalizeDomain, normalizeAccount } from './generator'

describe('Cross-language password generation', () => {
  it('generates deterministic password with known vector', async () => {
    // Known vector: MUST match Go test exactly
    // Go uses: []byte("test-vault-key-32-bytes-fixed!")
    const vaultKey = new TextEncoder().encode('test-vault-key-32-bytes-fixed!')

    const domain = 'example.com'
    const account = 'alice@example.com'
    const rules = { length: 18, digits: true, symbols: true }

    const password = await generatePassword(vaultKey, domain, account, rules)

    // Проверяем основные свойства
    expect(password).toHaveLength(18)
    expect(password).toMatch(/[a-zA-Z]/) // Буквы
    expect(password).toMatch(/[0-9]/) // Цифры
    expect(password).toMatch(/[!@#$%^&*_\-+=]/) // Символы

    // Проверяем детерминизм
    const password2 = await generatePassword(vaultKey, domain, account, rules)
    expect(password2).toBe(password)

    // P2 fix: verify exact match with Go implementation
    const encoder = new TextEncoder()
    const hashBuffer = await crypto.subtle.digest('SHA-256', encoder.encode(password))
    const hashArray = Array.from(new Uint8Array(hashBuffer))
    const hashHex = hashArray.map((b) => b.toString(16).padStart(2, '0')).join('')

    // Expected hash from Go test output: a1b38bc91b684924ab848ec6390dbbeb7a4ac5b6fb4856043d6f25840e3ecae6
    // Expected password: *0$eApi3NMM5Xq%ASP
    expect(password).toBe('*0$eApi3NMM5Xq%ASP')
    expect(hashHex).toBe('a1b38bc91b684924ab848ec6390dbbeb7a4ac5b6fb4856043d6f25840e3ecae6')

    console.log('✅ Cross-language verification passed')
    console.log('Password:', password)
    console.log('SHA-256:', hashHex)
  })

  it('matches Go implementation for multiple vectors', async () => {
    const vectors = [
      {
        key: '12345678901234567890123456789012',
        domain: 'google.com',
        account: 'user@gmail.com',
        rules: { length: 16, digits: true, symbols: true },
        expectedPassword: 'mo%0p38$1$8^tmMd',
        expectedHash: '0e425876c7c3418ce55084caa4fb1e4d9df84c911a312ec6012a4907d7fa5eac',
      },
      {
        key: 'abcdefghijklmnopqrstuvwxyz123456',
        domain: 'github.com',
        account: 'developer',
        rules: { length: 20, digits: true, symbols: false },
        expectedPassword: '6aWDRVaRDErm9Mwkpg81',
        expectedHash: '739141d3ab9a552b0493540ad4c94d9083b517fbb4458fa6a5cffd479d1f07b0',
      },
    ]

    for (const vector of vectors) {
      const encoder = new TextEncoder()
      const vaultKey = encoder.encode(vector.key)

      const password = await generatePassword(
        vaultKey,
        vector.domain,
        vector.account,
        vector.rules
      )

      expect(password).toHaveLength(vector.rules.length)

      // Проверяем детерминизм
      const password2 = await generatePassword(
        vaultKey,
        vector.domain,
        vector.account,
        vector.rules
      )
      expect(password2).toBe(password)

      // Вычисляем хеш
      const hashBuffer = await crypto.subtle.digest('SHA-256', encoder.encode(password))
      const hashArray = Array.from(new Uint8Array(hashBuffer))
      const hashHex = hashArray.map((b) => b.toString(16).padStart(2, '0')).join('')

      console.log(`Vector: ${vector.domain}/${vector.account}`)
      console.log(`Password: ${password}`)
      console.log(`Hash: ${hashHex}`)

      // P2 fix: verify if expected values are set
      if (vector.expectedPassword) {
        expect(password).toBe(vector.expectedPassword)
      }
      if (vector.expectedHash) {
        expect(hashHex).toBe(vector.expectedHash)
      }
    }
  })
})

describe('Domain normalization', () => {
  it('normalizes domains consistently', () => {
    expect(normalizeDomain('  Example.COM  ')).toBe('example.com')
    expect(normalizeDomain('https://Example.COM:443/path')).toBe('example.com')
    expect(normalizeDomain('Example.COM.')).toBe('example.com')

    // Punycode
    expect(normalizeDomain('пример.рф')).toBe('xn--e1afmkfd.xn--p1ai')
  })
})

describe('Account normalization', () => {
  it('trims whitespace but preserves case', () => {
    expect(normalizeAccount('  User@Example.COM  ')).toBe('User@Example.COM')
    expect(normalizeAccount('Alice')).toBe('Alice')
  })
})
