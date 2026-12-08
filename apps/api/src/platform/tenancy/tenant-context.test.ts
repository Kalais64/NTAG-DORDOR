import { describe, expect, it, vi } from 'vitest';

import { forSeed } from './for-seed.js';
import {
  NIL_UUID,
  TenantContextError,
  actorLabelOf,
  assertTenantContext,
  mintTenantContext,
} from './tenant-context.js';
import type { TenantContext } from './tenant-context.js';
import { TenantDb, tenantContextOf } from './with-tenant.js';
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

  it('tenant-context.nil (CORE_IAM-004 AC6): UUID nol (sentinel audit) ditolak sebagai tenantId', () => {
    expect(() => mintTenantContext({ tenantId: NIL_UUID }, 'platform-cli')).toThrow(/UUID nol/);
    expect(() => forSeed(NIL_UUID)).toThrow(TenantContextError);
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

describe('actorLabel (PLATFORM-011)', () => {
  it('hanya sumber yang memberi label; field masukan tidak bisa menyelipkan label', () => {
    expect(actorLabelOf(mintTenantContext({ tenantId: TENANT }, 'platform-cli'))).toBe(
      'platform-cli',
    );
    expect(actorLabelOf(mintTenantContext({ tenantId: TENANT }, 'job:close-day'))).toBe(
      'job:close-day',
    );
    expect(actorLabelOf(forSeed(TENANT, { ...({ actorLabel: 'platform-cli' } as object) }))).toBe(
      undefined,
    );
    for (const bad of ['', 'Sari', 'job:', 'platform-cli ', 'job:A B'])
      expect(() => mintTenantContext({ tenantId: TENANT }, bad)).toThrow(TenantContextError);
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
    const ctx = forSeed(TENANT);
    const result = await new TenantDb(db).withTenant(ctx, (t) => {
      expect(t).toBe(tx);
      expect(tenantContextOf(t)).toBe(ctx);
      return Promise.resolve('ok');
    });
    expect(result).toBe('ok');
    expect(execute).toHaveBeenCalledTimes(1);
    const query = JSON.stringify(execute.mock.calls[0]?.[0]);
    expect(query).toContain("set_config('app.tenant_id'");
    expect(query).toContain(', true)');
    expect(query).toContain(TENANT);
  });

  it('tenantContextOf menolak tx yang bukan dari withTenant', () => {
    expect(() => tenantContextOf({} as never)).toThrow(TenantContextError);
  });
});
