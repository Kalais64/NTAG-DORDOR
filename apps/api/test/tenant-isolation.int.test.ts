// AC2 PLATFORM-001: isolasi tenant A/B atas SETIAP tabel ber-tenant_id dari katalog (bukan daftar tulisan tangan).
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { forSeed } from '../src/platform/tenancy/for-seed.js';
import type { Tx } from '../src/platform/tenancy/with-tenant.js';
import { A, B, FIXTURES, insertRow, sqlState, startHarness } from './support.js';
import type { Harness } from './support.js';

let h: Harness;
let admin: pg.Client;
let tenantTables: string[];

const ident = (fqn: string) => {
  const [schema = '', table = ''] = fqn.split('.');
  return sql`${sql.identifier(schema)}.${sql.identifier(table)}`;
};
const asA = <T>(fn: (tx: Tx) => Promise<T>) => h.tenantDb.withTenant(forSeed(A.tenant), fn);
/** `iam.user` → `iam."user"` untuk SQL mentah lewat client admin. */
const quoted = (fqn: string) => fqn.replace(/\.(.+)$/, '."$1"');

async function bRowCount(fqn: string): Promise<number> {
  const { rows } = await admin.query<{ n: number }>(
    `select count(*)::int as n from ${quoted(fqn)} where tenant_id = $1`,
    [B.tenant],
  );
  return rows[0]?.n ?? -1;
}

async function appHas(fqn: string, priv: 'UPDATE' | 'DELETE'): Promise<boolean> {
  const { rows } = await admin.query<{ ok: boolean }>(
    `select has_table_privilege('app', $1::regclass, $2) as ok`,
    [quoted(fqn), priv],
  );
  return rows[0]?.ok === true;
}

beforeAll(async () => {
  h = await startHarness();
  admin = await h.db.connect('admin');
  const { rows } = await admin.query<{ fqn: string }>(
    `select n.nspname || '.' || c.relname as fqn
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where c.relkind in ('r', 'p')
        and n.nspname not in ('pg_catalog', 'information_schema', 'pg_toast', 'drizzle', 'pgboss')
        and n.nspname !~ '^pg_(temp|toast_temp)_'
        and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'tenant_id'
                      and not a.attisdropped)
      order by 1`,
  );
  tenantTables = rows.map((r) => r.fqn);
});
afterAll(async () => {
  await h.stop();
});

describe('AC2 isolasi tenant (tenant-isolation)', () => {
  it('setiap tabel tenant di katalog punya fixture (tabel baru wajib ditambahkan ke support.ts)', () => {
    expect(tenantTables.length).toBeGreaterThanOrEqual(9);
    expect(tenantTables.filter((t) => !(t in FIXTURES))).toEqual([]);
  });

  it('withTenant(A) hanya membaca baris tenant_id = A', async () => {
    for (const fqn of tenantTables) {
      const res = await asA((tx) =>
        tx.execute<{ tenant_id: string }>(sql`select tenant_id from ${ident(fqn)}`),
      );
      const seen = [...new Set(res.rows.map((r) => r.tenant_id))];
      expect({ fqn, seen, bRows: await bRowCount(fqn) }).toEqual({
        fqn,
        seen: [A.tenant],
        bRows: 1,
      });
    }
    const tenants = await asA((tx) =>
      tx.execute<{ id: string }>(sql`select id from platform.tenant`),
    );
    expect(tenants.rows).toEqual([{ id: A.tenant }]);
  });

  it('insert baris tenant_id = B ditolak WITH CHECK', async () => {
    for (const fqn of tenantTables) {
      const make = FIXTURES[fqn];
      if (!make) throw new Error(`fixture ${fqn}`);
      expect({ fqn, state: await sqlState(asA((tx) => insertRow(tx, fqn, make(B, 2)))) }).toEqual({
        fqn,
        state: '42501',
      });
    }
  });

  it('update/delete baris B memengaruhi 0 baris (atau ditolak bila app tanpa GRANT)', async () => {
    for (const fqn of tenantTables) {
      for (const priv of ['UPDATE', 'DELETE'] as const) {
        const stmt =
          priv === 'UPDATE'
            ? // tenant_id: kolom yang pasti ada di setiap tabel tenant (buku append-only tanpa updated_at, CORE_IAM-002)
              sql`update ${ident(fqn)} set tenant_id = tenant_id where tenant_id = ${B.tenant}`
            : sql`delete from ${ident(fqn)} where tenant_id = ${B.tenant}`;
        const granted = await appHas(fqn, priv);
        const run = asA((tx) => tx.execute(stmt));
        const outcome = granted ? (await run).rowCount : await sqlState(run);
        expect({ fqn, priv, outcome }).toEqual({ fqn, priv, outcome: granted ? 0 : '42501' });
      }
      expect({ fqn, bRows: await bRowCount(fqn) }).toEqual({ fqn, bRows: 1 });
    }
  });
});
