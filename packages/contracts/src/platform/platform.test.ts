import { describe, expect, it } from 'vitest';

import {
  ProvisionTenantArgsSchema,
  ProvisionTenantInputSchema,
  ProvisionTenantResultSchema,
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
  });

  it('aturan isi: kode 2–12 A-Z0-9, email valid, catatan wajib', () => {
    const ok = { ...args, code: 'KOPC' };
    expect(ProvisionTenantInputSchema.safeParse(ok).success).toBe(true);
    for (const bad of [
      { code: 'K' },
      { code: 'KOPI-C' },
      { ownerEmail: 'bukan-email' },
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
