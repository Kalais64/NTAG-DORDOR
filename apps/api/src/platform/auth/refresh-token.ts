import { createHash, randomBytes } from 'node:crypto';

/** 32 byte → base64url tanpa padding 43 karakter (= `RefreshTokenSchema` kontrak). */
const TOKEN_BYTES = 32;

/**
 * Refresh token opaque (PLATFORM-005): 32 byte `crypto.randomBytes`, base64url. Server hanya menyimpan SHA-256 (hex):
 * token berentropi 256 bit tidak perlu salt/KDF, dan hash deterministik memungkinkan lookup unik berindeks.
 */
export function newRefreshToken(): { token: string; hash: string } {
  const token = randomBytes(TOKEN_BYTES).toString('base64url');
  return { token, hash: hashRefreshToken(token) };
}

export function hashRefreshToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}
