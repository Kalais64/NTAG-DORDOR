import { randomBytes } from 'node:crypto';

import argon2 from 'argon2';

/** Hash kata sandi/PIN (ERD §4: argon2id). Parameter bawaan pustaka: m=64 MiB, t=3, p=4 (≥ rekomendasi OWASP). */
export function hashArgon2id(secret: string): Promise<string> {
  return argon2.hash(secret, { type: argon2.argon2id });
}

export function verifyArgon2id(hash: string, secret: string): Promise<boolean> {
  return argon2.verify(hash, secret);
}

/** Kata sandi sementara: 18 byte `crypto.randomBytes` → 24 karakter base64url (≥16, PLATFORM-004). */
export function generateTempPassword(): string {
  return randomBytes(18).toString('base64url');
}
