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

    expect(password).toBe('*0$eApiPNM%5Xq6ASP')
    expect(hashHex).toBe('6d7f4dffab2771678fb9217caed8a34f7254769d601ab62f86ea4b022376616e')

    console.log('✅ Cross-language verification passed')
    console.log('Password:', password)
    console.log('SHA-256:', hashHex)
  })

  it('matches Go implementation for multiple vectors', async () => {
    const vectors = [
      {
        key: '0000000000000000000000000000000000000000000000000000000000000000',
        domain: 'example.com',
        account: 'user@example.com',
        rules: { length: 16, digits: true, symbols: true },
        expectedPassword: 'hsSbQ3Xio00%Jb#!',
        expectedHash: '4ce4ece6eaa7ae95e23d70f14777993c3b7fdf29d8aadde8dbf4a2d94e756eaa',
      },
      {
        key: '0101010101010101010101010101010101010101010101010101010101010101',
        domain: 'github.com',
        account: 'testuser',
        rules: { length: 20, digits: true, symbols: false },
        expectedPassword: 'l7K5zVaWXSAS56Ct801l',
        expectedHash: '3ff728c8b5b13aa792f87ea306775b89421d5c325aa47f3b5acb1903d0780c65',
      },
      {
        key: 'abcdefghijklmnopqrstuvwxyz123456',
        domain: 'github.com',
        account: 'developer',
        rules: { length: 20, digits: true, symbols: false },
        expectedPassword: '6aWDRVa9DErm9MwkpgK1',
        expectedHash: 'd7d5881e69194992dc528bba569f74135dca8023958ce600acc56d4db08809b4',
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
