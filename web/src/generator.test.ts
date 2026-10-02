import { describe, expect, it } from 'vitest';
import { generatePassword, normalizeDomain } from './generator';

describe('browser password generator', () => {
  it('normalizes a URL-like domain to its hostname', () => {
    expect(normalizeDomain(' HTTPS://ExAmPle.com:443/path ')).toBe('example.com');
  });

  it('is deterministic and guarantees each enabled class for every rule combination', async () => {
    const key = new Uint8Array(32).fill(11);
    for (const digits of [false, true]) {
      for (const symbols of [false, true]) {
        const rules = { length: 18, digits, symbols };
        const first = await generatePassword(key, 'example.com', 'Alice', rules);
        expect(await generatePassword(key, 'example.com', 'Alice', rules)).toBe(first);
        expect(first).toHaveLength(18);
        if (digits) expect(first).toMatch(/[0-9]/);
        if (symbols) expect(first).toMatch(/[!@#$%^&*_\-+=]/);
      }
    }
  });
});
