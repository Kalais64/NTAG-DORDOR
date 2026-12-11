// CORE_IAM-006 AC1b/AC3 (`password-policy.unit`): satu fungsi kebijakan untuk FE & BE. Sandi uji dibangun di sini,
// bukan rahasia (gitleaks): semuanya contoh lemah atau frasa contoh.
import { describe, expect, it } from 'vitest';

import { ApiErrorSchema } from '../common/http.js';
import { COMMON_PASSWORDS } from './common-passwords.js';
import {
  PASSWORD_MAX_LENGTH,
  PasswordChangeRequestSchema,
  checkPassword,
  loadCommonPasswords,
  passwordLength,
} from './password.js';

const common = new Set(COMMON_PASSWORDS);
const base = { minLength: 15, identity: ['owner.kopc', 'Kop Central'], common };
const check = (pw: string, extra: Partial<typeof base & { current: string }> = {}) =>
  checkPassword(pw, { ...base, ...extra }).reasons;

describe('password-policy.unit', () => {
  it('file daftar: jumlah entri di kepala file = isi; entri ≥15, huruf kecil NFC, unik; memuat contoh AC', async () => {
    const { readFileSync } = await import('node:fs');
    const head = readFileSync(new URL('./common-passwords.ts', import.meta.url), 'utf8');
    expect(head).toContain(`// ${String(COMMON_PASSWORDS.length)} entri`);
    expect(new Set(COMMON_PASSWORDS).size).toBe(COMMON_PASSWORDS.length);
    for (const e of COMMON_PASSWORDS) {
      expect(passwordLength(e)).toBeGreaterThanOrEqual(15);
      expect(e).toBe(e.normalize('NFC').toLowerCase());
    }
    for (const e of [
      'passwordpassword',
      '123456789012345',
      'iloveyouiloveyou',
      'neversaymypassword',
    ])
      expect(COMMON_PASSWORDS).toContain(e);
    expect(await loadCommonPasswords()).toEqual(common);
  });

  it('panjang per code point setelah NFC; batas min (setelan) dan 128', () => {
    expect(check('kopisusu')).toEqual(['too_short']);
    expect(check('pagi ini kopc ramai')).toEqual([]);
    const twenty = 'kopi tubruk pagi ini';
    expect(check(twenty.slice(0, 19), { minLength: 20 })).toEqual(['too_short']);
    expect(checkPassword(twenty, { ...base, minLength: 20 }).ok).toBe(true);
    // é tersusun (U+00E9) = e + U+0301 terurai: 1 karakter, setara setelah NFC.
    const composed = 'café di sudut kota';
    const decomposed = 'café di sudut kota';
    expect(passwordLength(composed)).toBe(passwordLength(decomposed));
    expect(passwordLength('é')).toBe(1);
    expect(passwordLength('é')).toBe(1);
    expect(check(decomposed, { current: composed })).toEqual(['same_as_current']);
    // Huruf lebar penuh TIDAK dilipat (NFC, bukan NFKC).
    expect('ｋｏｐｉ'.normalize('NFC')).not.toBe('kopi');
    expect(check('ｐａｓｓｗｏｒｄpassword')).toEqual([]);
    expect(check('a'.repeat(PASSWORD_MAX_LENGTH + 1))).toContain('too_long');
  });

  it('daftar umum dibandingkan utuh (tanpa beda huruf) + pola struktural', () => {
    for (const pw of [
      'passwordpassword',
      'PasswordPassword',
      '123456789012345',
      'iloveyouiloveyou',
    ])
      expect(check(pw)).toEqual(['common']);
    for (const pw of [
      'qwertyuiopasdfgh',
      '1q2w3e4r5t6y7u8i',
      'zzzzzzzzzzzzzzzzzz',
      'abcabcabcabcabcabc',
      '543210987654321',
    ])
      expect(check(pw)).toEqual(['common']);
    expect(check('ada password di kalimat ini')).toEqual([]); // bukan perbandingan potongan
  });

  it('kata konteks utuh / + angka / tanda baca / diulang → contains_identity; di tengah kalimat → lolos', () => {
    expect(check('owner.kopc12345')).toEqual(['contains_identity']);
    expect(check('kopcentral123456')).toEqual(['contains_identity']);
    expect(check('KopCentral!2026#')).toEqual(['contains_identity']);
    expect(check('seduhinseduhin1')).toEqual(['contains_identity']);
    expect(check('pagi ini kop central ramai')).toEqual([]);
  });

  it('same_as_current: utuh, tanpa beda huruf; reasons terurut tetap', () => {
    const tmp = 'Sementara-Dari-Operator-42';
    expect(check(tmp, { current: tmp })).toEqual(['same_as_current']);
    expect(check(tmp.toLowerCase(), { current: tmp })).toEqual(['same_as_current']);
    expect(check('owner.kopc', { current: 'owner.kopc' })).toEqual([
      'too_short',
      'contains_identity',
      'same_as_current',
    ]);
  });

  it('request strict; 129 code point → gagal validasi; 422 PASSWORD_POLICY ber-details', () => {
    const ok = 'kopi tubruk pagi ini';
    expect(
      PasswordChangeRequestSchema.safeParse({ currentPassword: ok, newPassword: ok }).success,
    ).toBe(true);
    expect(
      PasswordChangeRequestSchema.safeParse({ currentPassword: ok, newPassword: 'é'.repeat(128) })
        .success,
    ).toBe(true);
    expect(
      PasswordChangeRequestSchema.safeParse({ currentPassword: ok, newPassword: 'a'.repeat(129) })
        .success,
    ).toBe(false);
    expect(
      PasswordChangeRequestSchema.safeParse({ currentPassword: ok, newPassword: ok, tenantId: 'x' })
        .success,
    ).toBe(false);
    const e = ApiErrorSchema.parse({
      code: 'PASSWORD_POLICY',
      message: 'x',
      details: { reasons: ['too_short'] },
    });
    expect(e.code).toBe('PASSWORD_POLICY');
    expect(
      ApiErrorSchema.safeParse({ code: 'PASSWORD_POLICY', message: 'x', details: { reasons: [] } })
        .success,
    ).toBe(false);
  });

  it('panjang dihitung dari NFC sebelum lowercase (QA-I006-01: ekspansi/kontraksi Unicode & astral)', () => {
    // U+0130 ('İ') mengembang 1→2 code point ('i'+U+0307) saat `.toLowerCase()`.
    const short8 = `${'\u0130'.repeat(7)}x`;
    expect(passwordLength(short8)).toBe(8);
    expect(check(short8)).toEqual(['too_short']);
    // Bentuk terurai 'I'+U+0307 dinormalisasi NFC jadi U+0130 (tetap 8 code point → too_short).
    expect(check(`${'I\u0307'.repeat(7)}x`)).toEqual(['too_short']);
    // 15 code point sah memuat U+0130 → lolos; pengulangan murni tetap `common`.
    expect(check(`${'\u0130'.repeat(14)}x`)).toEqual([]);
    expect(check('\u0130'.repeat(15))).toEqual(['common']);
    // Batas atas 128 code point NFC memuat U+0130 → tidak ditolak `too_long`; 129 → `too_long`.
    const valid128 = `${'\u0130'.repeat(5)}${'a'.repeat(122)}z`;
    expect(passwordLength(valid128)).toBe(PASSWORD_MAX_LENGTH);
    expect(check(valid128)).toEqual([]);
    expect(
      PasswordChangeRequestSchema.safeParse({ currentPassword: valid128, newPassword: valid128 })
        .success,
    ).toBe(true);
    expect(check(`${valid128}x`)).toEqual(['too_long']);

    // Kombinasi yang menyusut bila NFC dijalankan sesudah `.toLowerCase()` ('H'+U+0331 → NFC tetap 2 cp,
    // sedangkan 'h'+U+0331 → NFC menjadi U+1E96 'ẖ' = 1 cp; sama untuk 'J'+U+030C vs 'j'+U+030C → 'ǰ').
    const upperNoCompose = `${'H\u0331'.repeat(7)}x`;
    const lowerComposes = `${'h\u0331'.repeat(7)}x`;
    expect(passwordLength(upperNoCompose)).toBe(15);
    expect(passwordLength(lowerComposes)).toBe(8);
    expect(check(upperNoCompose)).toEqual([]);
    expect(check(lowerComposes)).toEqual(['too_short']);
    expect(check(`${'J\u030c'.repeat(7)}x`)).toEqual([]);
    expect(check(`${'j\u030c'.repeat(7)}x`)).toEqual(['too_short']);
    // 128 code point NFC dari pasangan 'H'+U+0331 (64 pasang) lolos; 129 → too_long.
    const upper128 = `${'H\u0331'.repeat(63)}xy`;
    expect(passwordLength(upper128)).toBe(PASSWORD_MAX_LENGTH);
    expect(check(upper128)).toEqual([]);
    expect(check(`${upper128}z`)).toEqual(['too_long']);

    // Pasangan surrogate astral (U+10400): 2 unit UTF-16 = 1 code point.
    expect(check(`${'\u{10400}'.repeat(13)}x`)).toEqual(['too_short']);
    expect(check(`${'\u{10400}'.repeat(14)}x`)).toEqual([]);
  });
});
