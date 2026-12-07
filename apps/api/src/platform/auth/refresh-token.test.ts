import { createHash } from 'node:crypto';

import { RefreshTokenSchema } from '@seduhin/contracts';
import { describe, expect, it } from 'vitest';

import { hashRefreshToken, newRefreshToken } from './refresh-token.js';

describe('refresh token opaque (PLATFORM-005)', () => {
  it('32 byte acak base64url (= kontrak), hash = SHA-256 hex token, tiap token berbeda', () => {
    const tokens = Array.from({ length: 50 }, () => newRefreshToken());
    for (const { token, hash } of tokens) {
      expect(RefreshTokenSchema.parse(token)).toBe(token);
      expect(Buffer.from(token, 'base64url')).toHaveLength(32);
      expect(hash).toBe(createHash('sha256').update(token).digest('hex'));
      expect(hashRefreshToken(token)).toBe(hash);
      expect(hash).not.toContain(token);
    }
    expect(new Set(tokens.map((t) => t.token)).size).toBe(tokens.length);
  });
});
