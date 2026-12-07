// CORE_IAM-004 AC5: rate-limit resolver kode tenant + audit `tenant.resolve` ter-commit sebelum transaksi bisnis.
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { OutletCreatorAdapter } from '../src/modules/core-iam/index.js';
import { CreateOutlet, TenantCodeResolver } from '../src/platform/provisioning/index.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import { asSysFn, count } from './provisioning-support.js';
import { makeTenant, outletArgs, outletCli } from './outlet-support.js';
import { sqlState, startHarness } from './support.js';
import type { Harness } from './support.js';

let h: Harness;
let admin: pg.Client;
let tenantId: string;

const setMax = (n: number) =>
  admin.query(
    `update platform.platform_setting set value = $1::jsonb where key = 'cli.resolve_max_per_hour'`,
    [String(n)],
  );
const resolves = () => count(admin, `platform.audit_log where action = 'tenant.resolve'`);

beforeAll(async () => {
  h = await startHarness({ seed: false });
  admin = await h.db.connect('admin');
  tenantId = await makeTenant(admin, 'KOPR', { quota: 50 });
});
afterAll(async () => {
  await h.stop();
});

describe('resolve-tenant.rate-limit (AC5)', () => {
  it('default migrasi 60/jam; batas 10 → perintah ke-11 RATE_LIMITED, diaudit', async () => {
    expect(
      (
        await admin.query(
          `select value from platform.platform_setting where key = 'cli.resolve_max_per_hour'`,
        )
      ).rows,
    ).toEqual([{ value: 60 }]);
    await setMax(10);
    const exits: number[] = [];
    for (let i = 0; i < 10; i++) {
      // campuran ok / tidak ditemukan: semuanya dihitung
      const code = i % 3 === 0 ? 'TIDAKADA' : 'KOPR';
      exits.push((await outletCli(h, outletArgs(code, `R${'ABCDEFGHIJ'[i] ?? 'Z'}`))).exit);
    }
    expect(exits.filter((e) => e === 0)).toHaveLength(6);
    expect(await resolves()).toBe(10);

    const eleventh = await outletCli(h, outletArgs('KOPR', 'RK'));
    expect({ exit: eleventh.exit, result: eleventh.result }).toEqual({
      exit: 1,
      result: { ok: false, code: 'RATE_LIMITED' },
    });
    expect(await resolves()).toBe(11);
    expect(
      await count(
        admin,
        `platform.audit_log where action = 'tenant.resolve' and after->>'rejectCode' = 'RATE_LIMITED'`,
      ),
    ).toBe(1);
    expect(await count(admin, `iam.outlet where code = 'RK'`)).toBe(0);
  });

  it('3 sesi paralel tepat di batas → tepat 1 lolos (advisory lock per action)', async () => {
    await setMax((await resolves()) + 1);
    const pool = new pg.Pool({ connectionString: h.db.url('app'), max: 3 });
    try {
      const resolver = new TenantCodeResolver(drizzle({ client: pool }));
      const out = await Promise.all([1, 2, 3].map(() => resolver.resolve('KOPR')));
      expect(out.filter((r) => r.ok)).toEqual([{ ok: true, tenantId }]);
      expect(out.filter((r) => !r.ok)).toEqual([
        { ok: false, code: 'RATE_LIMITED' },
        { ok: false, code: 'RATE_LIMITED' },
      ]);
    } finally {
      await pool.end();
    }
  });

  it('nilai setelan di luar rentang dijepit ke 10–600', async () => {
    await setMax(1); // dijepit ke 10; jumlah sekarang > 10 → tetap ditolak
    const r = await new TenantCodeResolver(drizzle({ client: h.appPool })).resolve('KOPR');
    expect(r).toEqual({ ok: false, code: 'RATE_LIMITED' });
  });
});

describe('resolve-tenant.commit-first (AC5)', () => {
  it('resolve ok lalu transaksi bisnis gagal → audit tenant.resolve tetap ada, outlet/audit bisnis batal', async () => {
    await setMax(600);
    const before = await resolves();
    const failing = new CreateOutlet(
      h.tenantDb,
      new TenantCodeResolver(drizzle({ client: h.appPool })),
      {
        async create(tx, input) {
          await new OutletCreatorAdapter().create(tx, input);
          throw new Error('galat dipaksa');
        },
      },
    );
    await expect(
      failing.execute({ tenantCode: 'KOPR', code: 'GAGAL', name: 'X', note: 'uji' }),
    ).rejects.toThrow('galat dipaksa');
    expect(await resolves()).toBe(before + 1);
    expect(await count(admin, `iam.outlet where code = 'GAGAL'`)).toBe(0);
    expect(
      await count(
        admin,
        `platform.audit_log where action = 'outlet.create' and after->>'code' = 'GAGAL'`,
      ),
    ).toBe(0);
  });

  it('sys_fn: audit tenant.resolve hanya untuk tenant yang ada atau UUID nol; action lain ber-UUID nol ditolak', async () => {
    const ins = (tenant: string, action = 'tenant.resolve') =>
      asSysFn(
        admin,
        `insert into platform.audit_log (id, tenant_id, actor_label, action, entity_type, entity_id)
         values (platform.uuid_v7(), '${tenant}', 'platform-cli', '${action}', 'tenant', 'x')`,
      );
    expect(await ins(tenantId)).toEqual({ rows: [] });
    expect(await ins('00000000-0000-0000-0000-000000000000')).toEqual({ rows: [] });
    expect((await ins('0190a1b2-c3d4-7e5f-8a6b-7c8d9e0f1a2b')).state).toBe('42501');
    expect((await ins('00000000-0000-0000-0000-000000000000', 'outlet.create')).state).toBe(
      '42501',
    );
  });

  it('resolver di dalam withTenant (salah pakai) → galat 42501, bukan audit ikut rollback diam-diam', async () => {
    const state = await sqlState(
      h.tenantDb.withTenant(forSeed(tenantId), (tx) =>
        tx.execute(sql`select platform.resolve_tenant_code('KOPR')`),
      ),
    );
    expect(state).toBe('42501');
  });
});
