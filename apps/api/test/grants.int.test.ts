// AC2 PLATFORM-002: GRANT role runtime pada tabel transaksi, audit, dan tabel allowlist platform.
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { forSeed } from '../src/platform/tenancy/for-seed.js';
import { A, B, sqlState, startHarness } from './support.js';
import type { Harness } from './support.js';

/** Entitas transaksi & ledger (ERD §1): tidak pernah dihapus oleh `app`. */
const NO_DELETE = [
  'pos.order',
  'pos.order_line',
  'pos.payment',
  'shift.shift',
  'shift.business_day',
  'platform.audit_log',
  'platform.outbox_event', // QA-E3-03: outbox = jejak event; app hanya menambah, relay menandai terbit
  'iam.auth_session', // PLATFORM-005: jejak sesi (deteksi pakai ulang); dicabut lewat status, tidak dihapus
  'platform.outlet_module', // PLATFORM-009: dinonaktifkan lewat `enabled`, riwayat di audit
  'pos.tax_settings_history', // CORE_POS-005: riwayat versi setelan pajak, append-only
];
/** Pola ledger yang akan datang (refund*, cash_movement): otomatis ikut begitu tabelnya ada. */
const LEDGER_PATTERN = `^(pos\\.(order|refund)[a-z_]*|pos\\.payment|shift\\.(shift|business_day|cash_movement))$`;
const PRIVS = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'];
const NEW_SCHEMAS = ['catalog', 'pos', 'shift'];

let h: Harness;
let admin: pg.Client;

/** Hak `role` pada tabel (kolom mana pun dihitung untuk SELECT/INSERT/UPDATE/REFERENCES). */
async function privileges(role: string, fqn: string): Promise<string[]> {
  const { rows } = await admin.query<{ priv: string }>(
    `select p.priv from unnest($3::text[]) as p(priv)
      where case when p.priv in ('SELECT','INSERT','UPDATE','REFERENCES')
                 then has_any_column_privilege($1, $2::regclass, p.priv)
                 else has_table_privilege($1, $2::regclass, p.priv) end
      order by 1`,
    [role, fqn.replace(/\.(.+)$/, '."$1"'), PRIVS],
  );
  return rows.map((r) => r.priv);
}

beforeAll(async () => {
  h = await startHarness();
  admin = await h.db.connect('admin');
});
afterAll(async () => {
  await h.stop();
});

describe('AC2 GRANT (grants)', () => {
  it('app tanpa DELETE/TRUNCATE pada tabel transaksi & ledger + semua tabel catalog/pos/shift', async () => {
    const { rows } = await admin.query<{ fqn: string }>(
      `select n.nspname || '.' || c.relname as fqn from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where c.relkind in ('r','p') and (n.nspname || '.' || c.relname ~ $1 or n.nspname = any($2))
        order by 1`,
      [LEDGER_PATTERN, NEW_SCHEMAS],
    );
    const tables = [...new Set([...NO_DELETE, ...rows.map((r) => r.fqn)])];
    expect(rows.length).toBeGreaterThanOrEqual(12); // cegah lulus kosong (12 tabel catalog/pos/shift)
    expect(tables).toEqual(expect.arrayContaining(['catalog.category', 'pos.outlet_tax_settings']));
    for (const fqn of tables) {
      const privs = await privileges('app', fqn);
      expect({ fqn, del: privs.includes('DELETE'), trunc: privs.includes('TRUNCATE') }).toEqual({
        fqn,
        del: false,
        trunc: false,
      });
    }
  });

  it('DELETE oleh app pada baris tenant sendiri ditolak (42501), barisnya tetap ada', async () => {
    for (const fqn of NO_DELETE) {
      const [schema = '', table = ''] = fqn.split('.');
      const del = h.tenantDb.withTenant(forSeed(A.tenant), (tx) =>
        tx.execute(sql`delete from ${sql.identifier(schema)}.${sql.identifier(table)}`),
      );
      expect({ fqn, state: await sqlState(del) }).toEqual({ fqn, state: '42501' });
    }
    const { rows } = await admin.query<{ n: number }>(
      'select count(*)::int as n from pos."order" where tenant_id = $1',
      [A.tenant],
    );
    expect(rows).toEqual([{ n: 1 }]);
  });

  it('platform.audit_log: app hanya SELECT + INSERT (tanpa UPDATE)', async () => {
    expect(await privileges('app', 'platform.audit_log')).toEqual(['INSERT', 'SELECT']);
  });

  it('platform.outbox_event: app hanya SELECT + INSERT (QA-E3-03; UPDATE seq/published_at milik sys_relay)', async () => {
    expect(await privileges('app', 'platform.outbox_event')).toEqual(['INSERT', 'SELECT']);
    const upd = h.tenantDb.withTenant(forSeed(A.tenant), (tx) =>
      tx.execute(sql`update platform.outbox_event set published_at = now()`),
    );
    expect(await sqlState(upd)).toBe('42501');
  });

  it('catalog.price_snapshot: app hanya SELECT + INSERT; tabel modifier tanpa DELETE (CORE_CATALOG-003)', async () => {
    expect(await privileges('app', 'catalog.price_snapshot')).toEqual(['INSERT', 'SELECT']);
    for (const fqn of [
      'catalog.modifier_group',
      'catalog.modifier_option',
      'catalog.product_modifier_group',
    ])
      expect({ fqn, privs: await privileges('app', fqn) }).toEqual({
        fqn,
        privs: ['INSERT', 'SELECT', 'UPDATE'],
      });
    for (const role of ['sys_relay', 'sys_fn', 'sys_boss'])
      expect({ role, privs: await privileges(role, 'catalog.price_snapshot') }).toEqual({
        role,
        privs: [],
      });
  });

  it('platform.platform_setting dan platform.tenant: app hanya SELECT', async () => {
    expect(await privileges('app', 'platform.platform_setting')).toEqual(['SELECT']);
    expect(await privileges('app', 'platform.tenant')).toEqual(['SELECT']);
  });

  it('platform.tenant: app hanya melihat baris tenant konteks', async () => {
    for (const t of [A, B]) {
      const res = await h.tenantDb.withTenant(forSeed(t.tenant), (tx) =>
        tx.execute<{ id: string }>(sql`select id from platform.tenant`),
      );
      expect(res.rows).toEqual([{ id: t.tenant }]);
    }
  });

  it('schema catalog/pos/shift: tanpa hak untuk PUBLIC, sys_relay, sys_fn; app hanya USAGE', async () => {
    const { rows } = await admin.query<{ what: string }>(
      `select r || ' ' || n.nspname || ' ' || p as what
         from unnest($1::text[]) as n(nspname)
         cross join unnest(array['sys_relay', 'sys_fn', 'app']) as r
         cross join unnest(array['USAGE', 'CREATE']) as p
        where has_schema_privilege(r, n.nspname, p) and not (r = 'app' and p = 'USAGE')
       union all
       select 'PUBLIC ' || n.nspname from pg_namespace n, aclexplode(n.nspacl) a
        where n.nspname = any($1) and a.grantee = 0
       order by 1`,
      [NEW_SCHEMAS],
    );
    expect(rows).toEqual([]);

    const { rows: tables } = await admin.query<{ fqn: string }>(
      `select n.nspname || '.' || c.relname as fqn from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where c.relkind in ('r','p') and n.nspname = any($1) order by 1`,
      [NEW_SCHEMAS],
    );
    expect(tables.length).toBeGreaterThanOrEqual(11);
    for (const { fqn } of tables)
      for (const role of ['sys_relay', 'sys_fn'])
        expect({ fqn, role, privs: await privileges(role, fqn) }).toEqual({ fqn, role, privs: [] });
  });
});
