// PLATFORM-010 AC1–AC4: CLI `module:enable|disable|list` (resolver kode tenant → withTenant(forOperator) → kunci
// `platform-cli` → OutletLookupPort core-iam → setOutletModule). Postgres asli, pool `app` (RLS), audit + outbox.
import { ORDER_PAID } from '@seduhin/contracts';
import { MODULES } from '@seduhin/contracts';
import type { ModuleCode } from '@seduhin/contracts';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { OutletLookupAdapter } from '../src/modules/core-iam/index.js';
import { uuidv7 } from '../src/platform/db/uuidv7.js';
import type { BoundOutboxHandler } from '../src/platform/jobs/outbox-handler.js';
import { runOutboxJob } from '../src/platform/jobs/run-job.js';
import { DEFAULT_MATRIX } from '../src/platform/modules/index.js';
import { outletModule } from '../src/platform/modules/schema.js';
import { outbox } from '../src/platform/outbox/index.js';
import { TenantCodeResolver, ToggleOutletModule } from '../src/platform/provisioning/index.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import { TenantDb } from '../src/platform/tenancy/with-tenant.js';
import { cliDeps, makeOutlet, makeTenant, rows } from './outlet-support.js';
import { runCommand } from './provisioning-support.js';
import { startHarness, testPool } from './support.js';
import type { Harness } from './support.js';

let h: Harness;
let admin: pg.Client;
let pool: pg.Pool;

beforeAll(async () => {
  h = await startHarness({ seed: false });
  admin = await h.db.connect('admin');
  pool = testPool(h.db.url('app'), 4);
});
afterAll(async () => {
  await pool.end();
  await admin.end();
  await h.stop();
});

const toggle = (
  on: boolean,
  tenant: string,
  outlet: string,
  module: string,
  note = 'minta owner',
) =>
  runCommand(cliDeps(h), on ? 'module:enable' : 'module:disable', {
    'tenant-code': tenant,
    'outlet-code': outlet,
    module,
    note,
  });
const audits = (tenantId: string) =>
  rows<{
    action: string;
    result: string;
    outlet_id: string | null;
    reason: string;
    before: unknown;
    after: unknown;
  }>(
    admin,
    `select action, result, outlet_id, reason, before, after from platform.audit_log
      where tenant_id = $1 and action like 'module.%' order by id`,
    [tenantId],
  );
const events = (tenantId: string) =>
  rows(
    admin,
    `select type, outlet_id, payload from platform.outbox_event where tenant_id = $1 and type like 'OutletModule%' order by id`,
    [tenantId],
  );
const moduleRows = (tenantId: string) =>
  rows(
    admin,
    `select id, outlet_id, module, enabled, config from platform.outlet_module where tenant_id = $1 order by module`,
    [tenantId],
  );

describe('cli.module.toggle (AC1)', () => {
  it('enable KDS → baris + audit + OutletModuleEnabled@1; ulang → changed=false; disable → data tetap; aktif ulang tidak memproses ulang event', async () => {
    const kopa = await makeTenant(admin, 'KOPA');
    const snp = await makeOutlet(admin, kopa, 'SNP', 'active');

    // Event OrderPaid saat KDS nonaktif → handler modul opsional dilewati (PLATFORM-009 AC4).
    let attempts = 0;
    const kds: BoundOutboxHandler = {
      meta: { event: 'OrderPaid@1', name: 'mod-kds.test', module: 'MOD_KDS' },
      handle: () => {
        attempts++;
        return Promise.resolve();
      },
    };
    const eventId = await h.tenantDb.withTenant(
      forSeed(kopa, { outletId: snp }),
      async (tx) =>
        (
          await outbox.add(tx, {
            ...ORDER_PAID,
            payload: {
              orderId: uuidv7(),
              outletId: snp,
              shiftId: uuidv7(),
              businessDate: '2026-12-09',
              grandTotal: 10_000n,
              taxTotal: 0n,
              serviceCharge: 0n,
              rounding: 0n,
              payments: [{ kind: 'cash', amount: 10_000n }],
            },
          })
        ).eventId,
    );
    const job = { eventId, tenantId: kopa };
    expect(await runOutboxJob(h.tenantDb, kds, job)).toBe('skipped_module_inactive');

    const on = await toggle(true, 'kopa', 'snp', 'MOD_KDS');
    expect(on.exit).toBe(0);
    const id = String(on.result?.outletModuleId);
    expect(on.result).toEqual({ ok: true, changed: true, enabled: true, outletModuleId: id });
    expect(await moduleRows(kopa)).toEqual([
      { id, outlet_id: snp, module: 'MOD_KDS', enabled: true, config: {} },
    ]);
    expect(await audits(kopa)).toEqual([
      {
        action: 'module.enable',
        result: 'ok',
        outlet_id: snp,
        reason: 'minta owner',
        before: { module: 'MOD_KDS', enabled: false },
        after: { module: 'MOD_KDS', outletCode: 'SNP', enabled: true },
      },
    ]);
    expect(await events(kopa)).toEqual([
      {
        type: 'OutletModuleEnabled',
        outlet_id: snp,
        payload: { outletId: snp, module: 'MOD_KDS' },
      },
    ]);
    // Aktif ulang tidak memproses ulang event yang sudah dilewati (BR-01-4).
    expect(await runOutboxJob(h.tenantDb, kds, job)).toBe('duplicate');
    expect(attempts).toBe(0);

    const again = await toggle(true, 'KOPA', 'SNP', 'MOD_KDS');
    expect({ exit: again.exit, result: again.result }).toEqual({
      exit: 0,
      result: { ok: true, changed: false, enabled: true, outletModuleId: id },
    });
    expect(await events(kopa)).toHaveLength(1);
    expect(await audits(kopa)).toHaveLength(2);

    await admin.query(`update platform.outlet_module set config = '{"x":1}' where id = $1`, [id]);
    const off = await toggle(false, 'KOPA', 'SNP', 'MOD_KDS', 'tutup dapur');
    expect(off.result).toEqual({ ok: true, changed: true, enabled: false, outletModuleId: id });
    expect(await moduleRows(kopa)).toEqual([
      { id, outlet_id: snp, module: 'MOD_KDS', enabled: false, config: { x: 1 } },
    ]);
    expect((await events(kopa)).map((e) => e.type)).toEqual([
      'OutletModuleEnabled',
      'OutletModuleDisabled',
    ]);
    expect((await audits(kopa)).at(-1)).toMatchObject({
      action: 'module.disable',
      result: 'ok',
      reason: 'tutup dapur',
      before: { enabled: true },
      after: { enabled: false },
    });

    // Aktif ulang: config tidak di-reset.
    await toggle(true, 'KOPA', 'SNP', 'MOD_KDS');
    expect(await moduleRows(kopa)).toMatchObject([{ id, enabled: true, config: { x: 1 } }]);

    const list = await runCommand(cliDeps(h), 'module:list', { 'tenant-code': 'KOPA' });
    expect(list.result).toEqual({
      ok: true,
      outlets: [
        {
          outletId: snp,
          code: 'SNP',
          modules: [
            { code: 'MOD_TABLE_QR', enabled: false },
            { code: 'MOD_KDS', enabled: true },
          ],
        },
      ],
    });
  });
});

describe('cli.module.rejections (AC2)', () => {
  /** Fixture matrix uji: MOD_TABLE_QR berperan `MOD_X requires MOD_KDS`. */
  const fixture = {
    modules: MODULES,
    edges: [
      ...DEFAULT_MATRIX.edges,
      {
        from: 'MOD_TABLE_QR' as ModuleCode,
        to: 'MOD_KDS' as ModuleCode,
        kind: 'requires' as const,
      },
    ],
  };
  const fixtureToggle = (on: boolean, module: ModuleCode, outletCode = 'SNP') =>
    new ToggleOutletModule(
      h.tenantDb,
      new TenantCodeResolver(drizzle({ client: h.appPool })),
      new OutletLookupAdapter(),
      fixture,
    ).execute({ tenantCode: 'KOPR', outletCode, module, note: 'uji' }, on);

  it('dependensi hilang / masih punya turunan / modul belum tersedia / outlet closed → ditolak teraudit, tanpa perubahan', async () => {
    const t = await makeTenant(admin, 'KOPR', { quota: 5 });
    await makeOutlet(admin, t, 'SNP', 'active');
    await makeOutlet(admin, t, 'OLD', 'closed');

    expect(await fixtureToggle(true, 'MOD_TABLE_QR')).toEqual({
      ok: false,
      code: 'MODULE_DEPENDENCY_MISSING',
    });
    expect(await moduleRows(t)).toEqual([]);
    expect(await events(t)).toEqual([]);

    expect(await fixtureToggle(true, 'MOD_KDS')).toMatchObject({ ok: true, changed: true });
    expect(await fixtureToggle(true, 'MOD_TABLE_QR')).toMatchObject({ ok: true, changed: true });
    expect(await fixtureToggle(false, 'MOD_KDS')).toEqual({
      ok: false,
      code: 'MODULE_HAS_DEPENDENTS',
    });
    expect(await moduleRows(t)).toMatchObject([
      { module: 'MOD_KDS', enabled: true },
      { module: 'MOD_TABLE_QR', enabled: true },
    ]);
    expect(await events(t)).toHaveLength(2);

    const unavailable = await toggle(true, 'KOPR', 'SNP', 'MOD_INVENTORY');
    expect({ exit: unavailable.exit, result: unavailable.result }).toEqual({
      exit: 1,
      result: { ok: false, code: 'MODULE_UNAVAILABLE' },
    });
    const core = await toggle(false, 'KOPR', 'SNP', 'CORE_POS');
    expect(core.result).toEqual({ ok: false, code: 'MODULE_UNAVAILABLE' });
    const closed = await toggle(true, 'KOPR', 'OLD', 'MOD_KDS');
    expect(closed.result).toEqual({ ok: false, code: 'OUTLET_CLOSED' });

    expect(
      (await audits(t))
        .filter((a) => a.result === 'rejected')
        .map((a) => (a.after as { rejectCode: string }).rejectCode),
    ).toEqual([
      'MODULE_DEPENDENCY_MISSING',
      'MODULE_HAS_DEPENDENTS',
      'MODULE_UNAVAILABLE',
      'MODULE_UNAVAILABLE',
      'OUTLET_CLOSED',
    ]);
    expect(await events(t)).toHaveLength(2);
  });

  it('--note kosong / modul tak dikenal / argumen asing → exit 2 tanpa audit', async () => {
    const before = (
      await rows<{ n: number }>(admin, `select count(*)::int as n from platform.audit_log`)
    )[0]?.n;
    for (const r of [
      await toggle(true, 'KOPR', 'SNP', 'MOD_KDS', ''),
      await toggle(true, 'KOPR', 'SNP', 'MOD_X'),
      await toggle(true, 'KOPR', "SNP' OR '1'='1", 'MOD_KDS'),
      await runCommand(cliDeps(h), 'module:enable', { 'tenant-id': uuidv7(), module: 'MOD_KDS' }),
    ])
      expect(r.exit).toBe(2);
    expect(
      (await rows<{ n: number }>(admin, `select count(*)::int as n from platform.audit_log`))[0]?.n,
    ).toBe(before);
  });
});

describe('cli.module.tenant-isolation (AC3)', () => {
  it('A dan B sama-sama punya SNP: hanya baris A berubah; kode outlet milik B saja → OUTLET_NOT_FOUND; RLS memisahkan', async () => {
    const a = await makeTenant(admin, 'TNA', { quota: 5 });
    const b = await makeTenant(admin, 'TNB', { quota: 5 });
    const aSnp = await makeOutlet(admin, a, 'SNP', 'active');
    const bSnp = await makeOutlet(admin, b, 'SNP', 'active');
    await makeOutlet(admin, b, 'BONLY', 'active');

    expect((await toggle(true, 'TNA', 'SNP', 'MOD_KDS')).exit).toBe(0);
    expect(await moduleRows(a)).toMatchObject([{ outlet_id: aSnp, enabled: true }]);
    expect(await moduleRows(b)).toEqual([]);
    expect(
      await rows(admin, `select tenant_id from platform.outbox_event where outlet_id = $1`, [aSnp]),
    ).toEqual([{ tenant_id: a }]);
    expect(
      await rows(admin, `select 1 from platform.outbox_event where outlet_id = $1`, [bSnp]),
    ).toEqual([]);

    const cross = await toggle(true, 'TNA', 'BONLY', 'MOD_KDS');
    expect({ exit: cross.exit, result: cross.result }).toEqual({
      exit: 1,
      result: { ok: false, code: 'OUTLET_NOT_FOUND' },
    });
    expect((await audits(a)).at(-1)).toMatchObject({
      result: 'rejected',
      outlet_id: null,
      after: { outletCode: 'BONLY', rejectCode: 'OUTLET_NOT_FOUND' },
    });
    expect(await audits(b)).toEqual([]);
    const listB = await runCommand(cliDeps(h), 'module:list', {
      'tenant-code': 'TNA',
      'outlet-code': 'BONLY',
    });
    expect(listB.result).toEqual({ ok: false, code: 'OUTLET_NOT_FOUND' });

    const seen = (t: string) =>
      h.tenantDb.withTenant(forSeed(t), (tx) => tx.select().from(outletModule));
    expect(await seen(b)).toEqual([]);
    expect((await seen(a)).map((r) => r.tenantId)).toEqual([a]);
  });
});

describe('cli.module.concurrency (AC4)', () => {
  it('enable + disable paralel pada tenant sama → berurutan lewat kunci per tenant; before/after berantai', async () => {
    const t = await makeTenant(admin, 'KOPK');
    await makeOutlet(admin, t, 'SNP', 'active');
    const deps = {
      tenantDb: new TenantDb(drizzle({ client: pool })),
      db: drizzle({ client: pool }),
    };
    const run = (cmd: string) =>
      runCommand(deps, cmd, {
        'tenant-code': 'KOPK',
        'outlet-code': 'SNP',
        module: 'MOD_KDS',
        note: 'paralel',
      });

    // Tahan kunci `platform-cli` tenant agar kedua perintah benar-benar menunggu bersamaan.
    const holder = await h.db.connect('admin');
    await holder.query('begin');
    await holder.query(`select pg_advisory_xact_lock(hashtextextended($1, 0))`, [
      `platform-cli:${t}`,
    ]);
    const runs = Promise.all([run('module:enable'), run('module:disable')]);
    await expect
      .poll(
        async () =>
          (
            await rows<{ n: number }>(
              admin,
              `select count(*)::int as n from pg_locks where locktype = 'advisory' and not granted`,
            )
          )[0]?.n,
      )
      .toBe(2);
    await holder.query('commit');
    await holder.end();
    expect((await runs).map((r) => r.exit)).toEqual([0, 0]);

    const log = (await audits(t)) as {
      before: { enabled: boolean };
      after: { enabled: boolean };
    }[];
    expect(log).toHaveLength(2);
    // Urutan eksekusi apa pun: entri pertama mulai dari false, entri kedua mulai dari hasil entri pertama.
    const ordered =
      log[0]?.before.enabled === false && log[1]?.before.enabled === log[0].after.enabled
        ? log
        : [log[1], log[0]];
    expect(ordered[0]?.before.enabled).toBe(false);
    expect(ordered[1]?.before.enabled).toBe(ordered[0]?.after.enabled);
    const final = (await moduleRows(t))[0]?.enabled ?? false;
    expect(final).toBe(ordered[1]?.after.enabled);
  });
});
