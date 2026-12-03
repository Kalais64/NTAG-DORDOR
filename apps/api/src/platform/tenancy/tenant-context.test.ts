import { describe, expect, it, vi } from 'vitest';

import { forSeed } from './for-seed.js';
import { TenantContextError, assertTenantContext } from './tenant-context.js';
import type { TenantContext } from './tenant-context.js';
import { TenantDb } from './with-tenant.js';
import type { Db } from './with-tenant.js';

const TENANT = '0190a1b2-c3d4-7e5f-8a6b-7c8d9e0f1a2b';

function fakeDb() {
  const transaction = vi.fn();
  return { db: { transaction } as unknown as Db, transaction };
}

describe('TenantContext', () => {
  it('forSeed menghasilkan konteks beku yang lolos assert, tanpa field asing', () => {
    const ctx = forSeed(TENANT, { outletId: TENANT, ...({ isAdmin: true } as object) });
    expect(() => {
      assertTenantContext(ctx);
    }).not.toThrow();
    expect(Object.isFrozen(ctx)).toBe(true);
    expect(ctx).not.toHaveProperty('isAdmin');
  });

  it('menolak tenantId/outletId bukan UUID', () => {
    expect(() => forSeed('kota')).toThrow(TenantContextError);
    expect(() => forSeed(TENANT, { outletId: "x' or 1=1" })).toThrow(TenantContextError);
  });

  it('objek hasil cast (mis. dari body request) ditolak walau bentuknya sama', () => {
    const forged = { tenantId: TENANT } as unknown as TenantContext;
    expect(() => {
      assertTenantContext(forged);
    }).toThrow(TenantContextError);
    expect(() => {
      assertTenantContext({ ...forSeed(TENANT) });
    }).toThrow(TenantContextError);
  });
});

describe('TenantDb.withTenant', () => {
  it.each([
    ['tanpa ctx', undefined],
    ['ctx palsu', { tenantId: TENANT }],
  ])('%s → error sebelum query apa pun', async (_name, ctx) => {
    const { db, transaction } = fakeDb();
    const fn = vi.fn();
    await expect(new TenantDb(db).withTenant(ctx as unknown as TenantContext, fn)).rejects.toThrow(
      TenantContextError,
    );
    expect(transaction).not.toHaveBeenCalled();
    expect(fn).not.toHaveBeenCalled();
  });

  it('memasang set_config(…, true) di awal transaksi lalu menjalankan fn dengan tx', async () => {
    const execute = vi.fn().mockResolvedValue({ rows: [] });
    const tx = { execute };
    const { db, transaction } = fakeDb();
    transaction.mockImplementation((cb: (t: unknown) => Promise<unknown>) => cb(tx));
    const result = await new TenantDb(db).withTenant(forSeed(TENANT), (t) => {
      expect(t).toBe(tx);
      return Promise.resolve('ok');
    });
    expect(result).toBe('ok');
    expect(execute).toHaveBeenCalledTimes(1);
    const query = JSON.stringify(execute.mock.calls[0]?.[0]);
    expect(query).toContain("set_config('app.tenant_id'");
    expect(query).toContain(', true)');
    expect(query).toContain(TENANT);
  });
});
