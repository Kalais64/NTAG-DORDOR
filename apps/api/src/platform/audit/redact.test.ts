// PLATFORM-011 AC2 (bagian murni): redaksi per segmen nama kunci.
import { describe, expect, it } from 'vitest';

import { AUDIT_ACTIONS, auditActionSpec } from './actions.js';
import { REDACTED, isSecretKey, keySegments, redactSecrets } from './redact.js';

describe('redactSecrets', () => {
  it.each([
    ['pin', true],
    ['newPin', true],
    ['pin_hash', true],
    ['refresh_token', true],
    ['refreshTokens', true],
    ['apiKey', true],
    ['api_key', true],
    ['API-Keys', true],
    ['clientSecret', true],
    ['password', true],
    ['db.password', true],
    ['passwordHashes', true],
    ['credentials', true],
    ['note', false],
    ['pinStatus', false],
    ['token_version', false],
    ['shipping', false],
    ['opinion', false],
    ['hashtag', false],
    ['key', false],
    ['credentialId', false],
    ['', false],
  ])('%s → rahasia %s', (key, secret) => {
    expect(isSecretKey(key)).toBe(secret);
  });

  it('memecah segmen camelCase, _, -, . dan akronim', () => {
    expect(keySegments('APIKey_value-x.y')).toEqual(['api', 'key', 'value', 'x', 'y']);
  });

  it('contoh AC2: bertingkat, seluruh nilai disamarkan, input tidak diubah', () => {
    const after = {
      pin: '1',
      newPin: '2',
      pin_hash: 'h',
      refresh_token: 't',
      refreshTokens: ['t'],
      nested: { apiKey: 'x', api_key: 'y', clientSecret: 'z', note: 'ok' },
      pinStatus: 'locked',
      token_version: 3,
      shipping: 'x',
      opinion: 'y',
      hashtag: 'z',
      list: [{ password: 'p', name: 'n' }],
    };
    const copy = structuredClone(after);
    expect(redactSecrets(after)).toEqual({
      pin: REDACTED,
      newPin: REDACTED,
      pin_hash: REDACTED,
      refresh_token: REDACTED,
      refreshTokens: REDACTED,
      nested: { apiKey: REDACTED, api_key: REDACTED, clientSecret: REDACTED, note: 'ok' },
      pinStatus: 'locked',
      token_version: 3,
      shipping: 'x',
      opinion: 'y',
      hashtag: 'z',
      list: [{ password: REDACTED, name: 'n' }],
    });
    expect(after).toEqual(copy);
  });
});

describe('redactSecrets: nilai non-polos dinormalisasi ke JSON dulu (review supervisor)', () => {
  class Staff {
    constructor(
      readonly name: string,
      readonly pinHash: string,
    ) {}
  }

  it('instance kelas, toJSON, Object.create, bigint tidak lolos redaksi', () => {
    const proto = Object.assign(Object.create({ inherited: 'x' }) as object, {
      apiKey: 'k',
      note: 'n',
    });
    expect(
      redactSecrets({
        staff: new Staff('Sari', 'h'),
        viaToJson: { toJSON: () => ({ password: 'p', ok: 1 }) },
        proto,
        amount: 12_345_678_901_234_567_890n,
        at: new Date('2026-12-06T00:00:00.000Z'),
      }),
    ).toEqual({
      staff: { name: 'Sari', pinHash: REDACTED },
      viaToJson: { password: REDACTED, ok: 1 },
      proto: { apiKey: REDACTED, note: 'n' },
      amount: '12345678901234567890',
      at: '2026-12-06T00:00:00.000Z',
    });
    expect(redactSecrets(new Staff('Sari', 'h'))).toEqual({ name: 'Sari', pinHash: REDACTED });
  });

  it('tidak bisa diserialisasi (siklus, undefined) → melempar', () => {
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    expect(() => redactSecrets(loop)).toThrow();
    expect(() => redactSecrets(undefined)).toThrow();
  });
});

describe('katalog action', () => {
  it('isi awal = action yang dipakai di apps/api; lookup tidak tertipu prototipe', () => {
    expect(Object.keys(AUDIT_ACTIONS).sort()).toEqual([
      'account.password_change',
      'account.password_reset', // CORE_IAM-008
      'auth.backoffice_login',
      'auth.password_locked',
      'auth.pin_blocked', // CORE_IAM-002
      'auth.pin_device_throttled', // CORE_IAM-002
      'auth.pin_locked',
      'auth.pin_unlocked', // CORE_IAM-002
      'auth.refresh_reuse',
      'auth.session_revoked',
      'catalog.import', // CORE_CATALOG-002
      'catalog.modifier_group.update', // CORE_CATALOG-003
      'catalog.modifier_option.archive', // CORE_CATALOG-003
      'catalog.modifier_option.update', // CORE_CATALOG-003
      'catalog.product_modifier_group.update', // CORE_CATALOG-003
      'catalog.variant.update', // CORE_CATALOG-002
      'iam.outlet.update', // CORE_IAM-009
      'iam.pin.reset', // CORE_IAM-007
      'iam.role_defaults_synced', // CORE_IAM-002 roles:sync
      'iam.staff.create', // CORE_IAM-007
      'iam.staff.update', // CORE_IAM-007
      'module.disable', // PLATFORM-010 module:disable
      'module.enable', // PLATFORM-010 module:enable
      'outlet.activate', // CORE_IAM-007 / G1-8
      'outlet.create',
      'pos.payment_method.update', // CORE_POS-006
      'pos.tax_settings.update', // CORE_POS-005
      'shift.settings.update', // CORE_SHIFT-002
      'tenant.provision',
      'tenant.resolve',
    ]);
    expect(auditActionSpec('tenant.provision')?.writer).toBe('sys_fn');
    expect(auditActionSpec('tenant.resolve')?.writer).toBe('sys_fn'); // CORE_IAM-004
    expect(auditActionSpec('outlet.create')?.writer).toBe('app');
    // CORE_POS-005: ubah setelan pajak wajib before/after.
    expect(auditActionSpec('pos.tax_settings.update')).toMatchObject({
      writer: 'app',
      requiresBefore: true,
      requiresAfter: true,
    });
    // CORE_POS-006: ubah metode bayar wajib before/after.
    expect(auditActionSpec('pos.payment_method.update')).toMatchObject({
      writer: 'app',
      requiresBefore: true,
      requiresAfter: true,
    });
    // CORE_IAM-002: buka kunci PIN wajib alasan + status sebelum.
    expect(auditActionSpec('auth.pin_unlocked')).toMatchObject({
      writer: 'app',
      requiresReason: true,
      requiresBefore: true,
    });
    // CORE_IAM-002: entity throttle = baris `iam.pin_device_throttle` (pelaku = perangkat).
    expect(auditActionSpec('auth.pin_device_throttled')).toMatchObject({
      writer: 'app',
      entityType: 'iam.pin_device_throttle',
    });
    // CORE_CATALOG-002: impor CSV mencatat ringkasan & audit harga/nama varian before/after.
    expect(auditActionSpec('catalog.import')).toMatchObject({
      writer: 'app',
      entityType: 'tenant',
      requiresAfter: true,
    });
    expect(auditActionSpec('catalog.variant.update')).toMatchObject({
      writer: 'app',
      entityType: 'catalog.variant',
      requiresBefore: true,
      requiresAfter: true,
    });
    expect(auditActionSpec('auth.password_locked')?.writer).toBe('sys_fn'); // CORE_IAM-005
    // CORE_IAM-008: reset oleh operator ditulis fungsi sys_fn, catatan operator wajib.
    expect(auditActionSpec('account.password_reset')).toMatchObject({
      writer: 'sys_fn',
      requiresReason: true,
    });
    expect(auditActionSpec('auth.backoffice_login')?.writer).toBe('app'); // CORE_IAM-005
    // CORE_CATALOG-003: arsip opsi & ganti tautan produk wajib before/after (BR-02-4).
    for (const a of ['catalog.modifier_option.archive', 'catalog.product_modifier_group.update'])
      expect(auditActionSpec(a)).toMatchObject({
        writer: 'app',
        requiresBefore: true,
        requiresAfter: true,
      });
    // CORE_SHIFT-002: ubah setelan kas wajib before/after, ditulis role app.
    expect(auditActionSpec('shift.settings.update')).toMatchObject({
      writer: 'app',
      requiresBefore: true,
      requiresAfter: true,
    });
    // CORE_IAM-009: ubah profil outlet wajib before/after, ditulis role app.
    expect(auditActionSpec('iam.outlet.update')).toMatchObject({
      writer: 'app',
      entityType: 'iam.outlet',
      requiresBefore: true,
      requiresAfter: true,
    });
    expect(auditActionSpec('toString')).toBeUndefined();
    expect(auditActionSpec('__proto__')).toBeUndefined();
  });
});
