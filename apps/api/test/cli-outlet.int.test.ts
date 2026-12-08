// CORE_IAM-004 AC1–AC3: `outlet:create` lewat CLI operator (resolver kode tenant → withTenant(forOperator) → facade).
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { NIL_UUID } from '../src/platform/tenancy/tenant-context.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import { count } from './provisioning-support.js';
import { makeOutlet, makeTenant, outletArgs, outletCli, rows } from './outlet-support.js';
import { sqlState, startHarness } from './support.js';
import type { Harness } from './support.js';

let h: Harness;
let admin: pg.Client;

beforeAll(async () => {
  h = await startHarness({ seed: false });
  admin = await h.db.connect('admin');
});
afterAll(async () => {
  await h.stop();
});

const audits = (tenantId: string, action: string) =>
  rows<{ result: string; outlet_id: string | null; actor_label: string; reason: string | null }>(
    admin,
    `select result, outlet_id, actor_label, reason from platform.audit_log
      where tenant_id = $1 and action = $2 order by occurred_at, id`,
    [tenantId, action],
  );

describe('cli.outlet.create (AC1)', () => {
  it('tenant KOPC kuota 1 → outlet setup Asia/Jakarta/04:00 + audit resolve/create + OutletCreated@1', async () => {
    const kopc = await makeTenant(admin, 'KOPC');
    const run = await outletCli(h, {
      ...outletArgs('kopc', 'SNP'),
      name: 'Kopi C Senopati',
    });
    expect(run.exit).toBe(0);
    const outletId = String(run.result?.outletId);
    expect(run.result).toEqual({ ok: true, outletId, code: 'SNP', status: 'setup' });

    expect(
      await rows(
        admin,
        `select tenant_id, code, name, status, timezone, day_cutoff::text as cutoff, receipt_header, npwpd
           from iam.outlet where id = $1`,
        [outletId],
      ),
    ).toEqual([
      {
        tenant_id: kopc,
        code: 'SNP',
        name: 'Kopi C Senopati',
        status: 'setup',
        timezone: 'Asia/Jakarta',
        cutoff: '04:00:00',
        receipt_header: '',
        npwpd: null,
      },
    ]);
    expect(await audits(kopc, 'tenant.resolve')).toEqual([
      { result: 'ok', outlet_id: null, actor_label: 'platform-cli', reason: null },
    ]);
    expect(await audits(kopc, 'outlet.create')).toEqual([
      { result: 'ok', outlet_id: outletId, actor_label: 'platform-cli', reason: 'onboarding' },
    ]);
    expect(
      await rows(
        admin,
        `select tenant_id, outlet_id, type, version, payload from platform.outbox_event where type = 'OutletCreated'`,
      ),
    ).toEqual([
      {
        tenant_id: kopc,
        outlet_id: outletId,
        type: 'OutletCreated',
        version: 1,
        payload: {
          outletId,
          code: 'SNP',
          name: 'Kopi C Senopati',
          timezone: 'Asia/Jakarta',
          dayCutoff: '04:00',
        },
      },
    ]);
  });
});

describe('cli.outlet.rejections (AC2)', () => {
  it('kuota 1 + SNP setup → KMG ditolak; kuota 2 → berhasil; SNP lagi → OUTLET_CODE_TAKEN', async () => {
    const kopd = await makeTenant(admin, 'KOPD');
    await makeOutlet(admin, kopd, 'SNP', 'setup');

    const quota = await outletCli(h, outletArgs('KOPD', 'KMG'));
    expect({ exit: quota.exit, result: quota.result }).toEqual({
      exit: 1,
      result: { ok: false, code: 'OUTLET_QUOTA_EXCEEDED' },
    });
    expect(await audits(kopd, 'outlet.create')).toEqual([
      { result: 'rejected', outlet_id: null, actor_label: 'platform-cli', reason: 'onboarding' },
    ]);
    expect(await count(admin, `iam.outlet where tenant_id = $1`, [kopd])).toBe(1);
    expect(await count(admin, `platform.outbox_event where tenant_id = $1`, [kopd])).toBe(0);

    await admin.query(`update platform.subscription set outlet_quota = 2 where tenant_id = $1`, [
      kopd,
    ]);
    expect((await outletCli(h, outletArgs('KOPD', 'KMG'))).exit).toBe(0);
    await admin.query(`update platform.subscription set outlet_quota = 5 where tenant_id = $1`, [
      kopd,
    ]);
    const taken = await outletCli(h, outletArgs('KOPD', 'SNP'));
    expect({ exit: taken.exit, result: taken.result }).toEqual({
      exit: 1,
      result: { ok: false, code: 'OUTLET_CODE_TAKEN' },
    });
    expect(await count(admin, `iam.outlet where tenant_id = $1`, [kopd])).toBe(2);
    expect(await count(admin, `platform.outbox_event where tenant_id = $1`, [kopd])).toBe(1);
  });

  it('outlet closed tidak memakai kuota; tenant suspended / langganan cancelled → TENANT_INACTIVE', async () => {
    const kope = await makeTenant(admin, 'KOPE');
    await makeOutlet(admin, kope, 'OLD', 'closed');
    expect((await outletCli(h, outletArgs('KOPE', 'NEW'))).exit).toBe(0);

    const susp = await makeTenant(admin, 'KOPF', { status: 'suspended' });
    const canc = await makeTenant(admin, 'KOPG', { subscription: 'cancelled' });
    for (const [code, id] of [
      ['KOPF', susp],
      ['KOPG', canc],
    ] as const) {
      const r = await outletCli(h, outletArgs(code, 'SNP'));
      expect({ code, exit: r.exit, result: r.result }).toEqual({
        code,
        exit: 1,
        result: { ok: false, code: 'TENANT_INACTIVE' },
      });
      expect(await audits(id, 'outlet.create')).toMatchObject([{ result: 'rejected' }]);
      expect(await count(admin, `iam.outlet where tenant_id = $1`, [id])).toBe(0);
    }
  });

  it('--code snp1 / --timezone Asia/Tokyo / --note kosong → exit 2 tanpa audit', async () => {
    const before = await count(admin, 'platform.audit_log');
    const bad: Record<string, string>[] = [
      { code: 'snp1' },
      { timezone: 'Asia/Tokyo' },
      { note: ' ' },
    ];
    for (const extra of bad) {
      const r = await outletCli(h, { ...outletArgs('KOPE', 'ZZ'), ...extra });
      expect({ extra, exit: r.exit }).toEqual({ extra, exit: 2 });
    }
    expect(await count(admin, 'platform.audit_log')).toBe(before);
  });
});

describe('cli.outlet.tenant-isolation (AC3)', () => {
  it('B punya SNP + 3 outlet → A (kuota 1) tetap bisa membuat SNP; event/audit ber-tenant A; B tak melihat', async () => {
    const b = await makeTenant(admin, 'TNB', { quota: 5 });
    for (const c of ['SNP', 'KMG', 'BLK']) await makeOutlet(admin, b, c);
    const a = await makeTenant(admin, 'TNA');

    const r = await outletCli(h, outletArgs('TNA', 'SNP'));
    expect(r.exit).toBe(0);
    const outletId = String(r.result?.outletId);
    expect(
      await rows(admin, `select tenant_id from platform.outbox_event where outlet_id = $1`, [
        outletId,
      ]),
    ).toEqual([{ tenant_id: a }]);
    expect(
      await rows(admin, `select tenant_id from platform.audit_log where outlet_id = $1`, [
        outletId,
      ]),
    ).toEqual([{ tenant_id: a }]);

    const visible = (t: string) =>
      h.tenantDb.withTenant(forSeed(t), async (tx) => {
        const { rows: rs } = await tx.execute<{ id: string }>(sql`select id from iam.outlet`);
        return rs.map((x) => x.id);
      });
    expect(await visible(b)).not.toContain(outletId);
    expect(await visible(a)).toEqual([outletId]);
  });

  it('--tenant-code TIDAKADA → exit 1 NOT_FOUND; audit ber-UUID nol tak terlihat withTenant(A)/(B)', async () => {
    const r = await outletCli(h, outletArgs('TIDAKADA', 'SNP'));
    expect({ exit: r.exit, result: r.result }).toEqual({
      exit: 1,
      result: { ok: false, code: 'NOT_FOUND' },
    });
    expect(
      await rows(
        admin,
        `select result, entity_id, after->>'code' as code, after->>'rejectCode' as reject
           from platform.audit_log where tenant_id = $1`,
        [NIL_UUID],
      ),
    ).toEqual([{ result: 'rejected', entity_id: NIL_UUID, code: 'TIDAKADA', reject: 'NOT_FOUND' }]);

    const [a, b] = (
      await rows<{ id: string }>(
        admin,
        `select id from platform.tenant where code in ('TNA', 'TNB') order by code`,
      )
    ).map((x) => x.id);
    for (const t of [a, b]) {
      const nil = await h.tenantDb.withTenant(forSeed(String(t)), async (tx) => {
        const { rows: rs } = await tx.execute<{ n: number }>(
          sql`select count(*)::int as n from platform.audit_log where tenant_id = ${NIL_UUID}::uuid`,
        );
        return rs[0]?.n;
      });
      expect(nil).toBe(0);
    }
  });

  it('sentinel UUID nol: app dengan GUC nol → SELECT 0 baris + INSERT ditolak; migrator membaca baris sentinel saja', async () => {
    const app = await h.db.connect('app');
    try {
      // Semua ejaan UUID nol yang diterima Postgres (perbandingan uuid, bukan teks).
      for (const spelling of [NIL_UUID, NIL_UUID.replaceAll('-', ''), `{${NIL_UUID}}`]) {
        await app.query('begin');
        await app.query(`select set_config('app.tenant_id', $1, true)`, [spelling]);
        const seen = await app.query(`select count(*)::int as n from platform.audit_log`);
        expect({ spelling, rows: seen.rows }).toEqual({ spelling, rows: [{ n: 0 }] });
        await app.query('rollback');
      }
      await app.query('begin');
      await app.query(`select set_config('app.tenant_id', $1, true)`, [NIL_UUID]);
      const state = await sqlState(
        app.query(
          `insert into platform.audit_log (id, tenant_id, action, entity_type, entity_id)
           values (gen_random_uuid(), $1, 'tenant.resolve', 'tenant', 'x')`,
          [NIL_UUID],
        ),
      );
      expect(state).toBe('42501');
    } finally {
      await app.query('rollback');
      await app.end();
    }

    const migrator = await h.db.connect('migrator');
    try {
      const { rows: rs } = await migrator.query<{ tenant_id: string }>(
        `select distinct tenant_id from platform.audit_log`,
      );
      expect(rs).toEqual([{ tenant_id: NIL_UUID }]); // baris tenant nyata tetap tidak terlihat
    } finally {
      await migrator.end();
    }
  });

  it('kode tenant tidak ditemukan walau dekat (huruf kecil dinormalkan, injeksi ditolak tanpa galat)', async () => {
    const inj = await outletCli(h, outletArgs("TNA' OR '1'='1", 'SNP'));
    expect(inj.exit).toBe(2); // bentuk kode salah → ditolak sebelum DB
    const lower = await outletCli(h, outletArgs('tna', 'XYZ'));
    expect(lower.result).toMatchObject({ ok: false, code: 'OUTLET_QUOTA_EXCEEDED' });
  });
});
