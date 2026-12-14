import { describe, expect, it } from 'vitest';

import {
  ProvisionTenantArgsSchema,
  ProvisionTenantInputSchema,
  ProvisionTenantResultSchema,
  ResetPasswordArgsSchema,
  ResetPasswordResultSchema,
  TenantProvisionedV1Schema,
} from './index.js';

const ID = '01a22ee6-b000-7000-8000-000000c00000';
const args = {
  code: ' kopc ',
  name: 'Kopi C',
  ownerEmail: 'Baru@Contoh.id',
  ownerName: 'Citra',
  note: 'pilot',
};

describe('kontrak provisioning (PLATFORM-004)', () => {
  it('argumen CLI: trim + kode huruf besar; kunci asing (mis. tenantId) ditolak', () => {
    expect(ProvisionTenantArgsSchema.parse(args).code).toBe('KOPC');
    expect(ProvisionTenantArgsSchema.safeParse({ ...args, tenantId: ID }).success).toBe(false);
    expect(ProvisionTenantArgsSchema.safeParse({ ...args, ownerName: ' ' }).success).toBe(false);
    for (const ownerName of [
      `Citra${String.fromCharCode(0x00)}X`,
      `${String.fromCharCode(0x1b)}@Citra`,
      'Citra\nOwner',
      'Citra\tOwner',
    ])
      expect([
        ownerName,
        ProvisionTenantArgsSchema.safeParse({ ...args, ownerName }).success,
      ]).toEqual([ownerName, false]);
  });

  it('aturan isi: kode 2–12 A-Z0-9, email valid, catatan wajib', () => {
    const ok = { ...args, code: 'KOPC' };
    expect(ProvisionTenantInputSchema.safeParse(ok).success).toBe(true);
    for (const bad of [
      { code: 'K' },
      { code: 'KOPI-C' },
      { ownerEmail: 'bukan-email' },
      { ownerName: `Citra${String.fromCharCode(0x00)}X` },
      { ownerName: 'Citra\nOwner' },
      { note: '  ' },
      { name: 'x'.repeat(81) },
    ])
      expect(ProvisionTenantInputSchema.safeParse({ ...ok, ...bad }).success).toBe(false);
  });

  it('hasil CLI & payload event v1', () => {
    expect(
      ProvisionTenantResultSchema.safeParse({
        ok: false,
        code: 'RATE_LIMITED',
        tenantId: ID,
        ownerUserId: ID,
        accountCreated: false,
      }).success,
    ).toBe(true);
    expect(
      TenantProvisionedV1Schema.safeParse({
        tenantId: ID,
        code: 'KOPC',
        name: 'Kopi C',
        ownerUserId: ID,
        provisionedAt: '2026-12-03T01:00:00Z',
      }).success,
    ).toBe(true);
  });
});

describe('kontrak reset kata sandi operator (CORE_IAM-008)', () => {
  const reset = { tenantCode: ' kopc ', email: ' Baru@Contoh.id ', note: 'lupa sandi' };

  it('argumen CLI: kode huruf besar, email kecil, ack bawaan false; kunci asing/isi salah ditolak', () => {
    expect(ResetPasswordArgsSchema.parse(reset)).toEqual({
      tenantCode: 'KOPC',
      email: 'baru@contoh.id',
      note: 'lupa sandi',
      multiTenantAck: false,
    });
    for (const bad of [
      { note: '' },
      { note: '   ' },
      { note: 'x'.repeat(201) },
      { note: `lupa${String.fromCharCode(0x00)}sandi` },
      { note: `${String.fromCharCode(0x1b)}@lupa` },
      { note: 'lupa\nsandi' },
      { note: 'lupa\tsandi' },
      { email: 'bukan-email' },
      { email: `${'a'.repeat(250)}@b.id` },
      { tenantCode: 'KOPI-C' },
      { tenantId: ID },
      { multiTenantAck: 'ya' },
    ])
      expect(ResetPasswordArgsSchema.safeParse({ ...reset, ...bad }).success).toBe(false);
  });

  it('hasil: sandi sementara ≥20 hanya saat ok; kode penolakan tertutup', () => {
    expect(
      ResetPasswordResultSchema.safeParse({ ok: true, tempPassword: 'a'.repeat(20) }).success,
    ).toBe(true);
    expect(
      ResetPasswordResultSchema.safeParse({ ok: true, tempPassword: 'a'.repeat(19) }).success,
    ).toBe(false);
    expect(
      ResetPasswordResultSchema.safeParse({
        ok: false,
        code: 'MULTI_TENANT_ACCOUNT',
        otherTenantCount: 1,
      }).success,
    ).toBe(true);
    expect(ResetPasswordResultSchema.safeParse({ ok: false, code: 'STALE' }).success).toBe(false);
  });
});
