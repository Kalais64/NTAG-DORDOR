// AC3 PLATFORM-001: tanpa konteks = 0 baris / insert ditolak; konteks set_config(…, true) tidak bocor di pool.
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { forSeed } from '../src/platform/tenancy/for-seed.js';
import { TenantDb } from '../src/platform/tenancy/with-tenant.js';
import { A, FIXTURES, insertSql, sqlState, startHarness } from './support.js';
import type { Harness } from './support.js';

let h: Harness;
let single: pg.Pool; // max 1 → query berikutnya pasti memakai koneksi yang sama
let singleDb: TenantDb;

const quoted = (fqn: string) => fqn.replace(/\.(.+)$/, '."$1"');

beforeAll(async () => {
  h = await startHarness();
  single = new pg.Pool({ connectionString: h.db.url('app'), max: 1 });
  singleDb = new TenantDb(drizzle({ client: single }));
});
afterAll(async () => {
  await single.end();
  await h.stop();
});

describe('AC3 withTenant (with-tenant)', () => {
  it('koneksi app tanpa withTenant: SELECT = 0 baris, INSERT ditolak', async () => {
    const plain = drizzle({ client: h.appPool });
    for (const [fqn, make] of Object.entries(FIXTURES)) {
      const { rows } = await h.appPool.query(`select * from ${quoted(fqn)}`);
      expect({ fqn, n: rows.length }).toEqual({ fqn, n: 0 });
      expect({ fqn, state: await sqlState(plain.execute(insertSql(fqn, make(A, 3)))) }).toEqual({
        fqn,
        state: '42501',
      });
    }
    const { rows } = await h.appPool.query('select id from platform.tenant');
    expect(rows).toEqual([]);
  });

  it('setelah transaksi withTenant(A) selesai, koneksi pool yang sama kembali tanpa konteks', async () => {
    const inside = await singleDb.withTenant(forSeed(A.tenant), (tx) =>
      tx.execute<{ n: number }>(sql`select count(*)::int as n from iam.outlet`),
    );
    expect(inside.rows).toEqual([{ n: 1 }]);

    const after = await single.query<{ n: number; setting: string | null }>(
      `select (select count(*)::int from iam.outlet) as n, current_setting('app.tenant_id', true) as setting`,
    );
    expect(after.rows[0]?.n).toBe(0);
    expect(['', null]).toContain(after.rows[0]?.setting);
  });

  it('transaksi yang gagal juga tidak meninggalkan konteks', async () => {
    const boom = singleDb.withTenant(forSeed(A.tenant), async (tx) => {
      await tx.execute(sql`select 1`);
      throw new Error('boom');
    });
    await expect(boom).rejects.toThrow('boom');
    const { rows } = await single.query<{ n: number }>('select count(*)::int as n from iam."user"');
    expect(rows).toEqual([{ n: 0 }]);
  });
});
