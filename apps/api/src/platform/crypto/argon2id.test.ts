import { describe, expect, it } from 'vitest';

import { generateTempPassword, hashArgon2id, verifyArgon2id } from './argon2id.js';

describe('argon2id & kata sandi sementara (PLATFORM-004)', () => {
  it('kata sandi sementara ≥16 karakter base64url dan tidak berulang', () => {
    const all = Array.from({ length: 50 }, generateTempPassword);
    for (const p of all) expect(p).toMatch(/^[A-Za-z0-9_-]{16,}$/);
    expect(new Set(all).size).toBe(all.length);
  });

  it('hash berformat argon2id dan terverifikasi', async () => {
    const hash = await hashArgon2id('111111');
    expect(hash.startsWith('$argon2id$')).toBe(true);
    expect(await verifyArgon2id(hash, '111111')).toBe(true);
    expect(await verifyArgon2id(hash, '111112')).toBe(false);
  });
});
