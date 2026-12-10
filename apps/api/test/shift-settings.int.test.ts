// CORE_SHIFT-002 AC1–AC3 lewat HTTP (Fastify inject, app lengkap, Postgres asli role app + RLS), access token
// backoffice asli. Seed: E1 bagian 1 (CORE_IAM-001) + bagian 2 (outlet_shift_settings semua outlet).
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { ApiErrorSchema, PERMISSION } from '@seduhin/contracts';
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { appModule } from '../src/app.module.js';
import { TokenService } from '../src/platform/auth/index.js';
import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { createApp } from '../src/platform/http/create-app.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import { seedE1Part2 } from '../src/seed/e1-part2.js';
import { testConfig } from './auth-support.js';
import { seedIam } from './iam-support.js';
import { startHarness } from './support.js';
import type { Harness } from './support.js';

const I = E1_IDS;
const Mila = uuidv7(); // Manager SNP saja
const AC1 = {
  defaultOpeningFloat: 200_000,
  cashVarianceTolerance: 5_000,
  cashOutApprovalLimit: 50_000,
  blindClose: false,
  dayAutoCloseDelayMinutes: 30,
};
const DEFAULT_WIRE = {
  defaultOpeningFloat: 0,
  cashVarianceTolerance: 10_000,
  cashOutApprovalLimit: 100_000,
  blindClose: true,
  dayAutoCloseDelayMinutes: 60,
};

let h: Harness;
let app: NestFastifyApplication;
let admin: pg.Client;
let tokens: TokenService;

interface Who {
  tenant: string;
  user: string;
}
const rina: Who = { tenant: I.tenant.A, user: I.user.Rina };
const mila: Who = { tenant: I.tenant.A, user: Mila };
const backoffice = async (w: Who) =>
  `Bearer ${await tokens.signBackofficeAccess({ sub: w.user, tid: w.tenant, aid: uuidv7() })}`;
const call = async (who: Who | string, method: 'GET' | 'PUT', outletId: string, body?: object) =>
  app
    .getHttpAdapter()
    .getInstance()
    .inject({
      method,
      url: `/api/outlets/${outletId}/shift-settings`,
      headers: { authorization: typeof who === 'string' ? who : await backoffice(who) },
      ...(body ? { payload: body } : {}),
    });
const code = (res: { json(): unknown }) => ApiErrorSchema.parse(res.json()).code;

const settingsRow = async (outletId: string) =>
  (
    await admin.query<Record<string, unknown>>(
      `select tenant_id, default_opening_float::int as "defaultOpeningFloat",
              cash_variance_tolerance::int as "cashVarianceTolerance",
              cash_out_approval_limit::int as "cashOutApprovalLimit", blind_close as "blindClose",
              day_auto_close_delay_minutes as "dayAutoCloseDelayMinutes"
         from shift.outlet_shift_settings where outlet_id = $1`,
      [outletId],
    )
  ).rows[0];
const audits = async () =>
  (
    await admin.query<Record<string, unknown>>(
      `select tenant_id, outlet_id, actor_user_id, entity_type, entity_id, before, after, result
         from platform.audit_log where action = 'shift.settings.update' order by id`,
    )
  ).rows;
const resetSettings = (outletId: string) =>
  admin.query(
    `update shift.outlet_shift_settings set default_opening_float = $2, cash_variance_tolerance = $3,
            cash_out_approval_limit = $4, blind_close = $5, day_auto_close_delay_minutes = $6
      where outlet_id = $1`,
    [outletId, ...Object.values(DEFAULT_WIRE)],
  );
const setGrant = (role: string, permission: string, on: boolean) =>
  admin.query(
    on
      ? `insert into iam.role_permission (id, tenant_id, role_id, permission)
           select platform.uuid_v7(), tenant_id, id, $2 from iam.role where tenant_id = $1 and code = $3
         on conflict do nothing`
      : `delete from iam.role_permission p using iam.role r
          where r.id = p.role_id and r.tenant_id = $1 and p.permission = $2 and r.code = $3`,
    [I.tenant.A, permission, role],
  );

beforeAll(async () => {
  h = await startHarness({ seed: false });
  app = await createApp(appModule(testConfig(h.db.url('app'))), {
    corsOrigins: [],
    logger: false,
  });
  tokens = app.get(TokenService);
  await seedIam(h, h.tenantDb);
  await seedE1Part2(h.tenantDb);
  admin = await h.db.connect('admin');
  await admin.query(`insert into iam.user (id, tenant_id, display_name) values ($1, $2, 'Mila')`, [
    Mila,
    I.tenant.A,
  ]);
  await admin.query(
    `insert into iam.user_outlet_role (id, tenant_id, user_id, role_id, outlet_id)
       select platform.uuid_v7(), tenant_id, $2, id, $3 from iam.role where tenant_id = $1 and code = 'manager'`,
    [I.tenant.A, Mila, I.outlet.A_SNP],
  );
  // "Given setelan bawaan": seed E1 bagian 2 mengisi kas awal SNP Rp200.000; dikembalikan ke default ERD §5.
  for (const o of [I.outlet.A_SNP, I.outlet.A_KMG, I.outlet.B_SNP]) await resetSettings(o);
});
afterAll(async () => {
  await admin.end();
  await app.close();
  await h.stop();
});

describe('shift-settings.update (AC1)', () => {
  it('Rina PUT → 200 + 1 audit before/after; shift berikutnya kas awal Rp200.000; shift open tetap; isi sama → tanpa audit', async () => {
    const pin = async (did: string) => {
      const claims = { sub: I.user.Sari, tid: I.tenant.A, oid: I.outlet.A_SNP, did, ver: 1 };
      return `Bearer ${(await tokens.signAccess(claims)).token}`;
    };
    const open = async (did: string) =>
      app
        .getHttpAdapter()
        .getInstance()
        .inject({
          method: 'POST',
          url: '/api/shifts/open',
          headers: { authorization: await pin(did) },
          payload: { id: uuidv7() },
        });
    // Shift yang sudah `open` sebelum perubahan memakai kas awal default lama (Rp0) dan tidak berubah.
    const before = await open(I.device.A_SNP_K2);
    expect([before.statusCode, before.json<{ openingFloat: number }>().openingFloat]).toEqual([
      201, 0,
    ]);

    const get0 = await call(rina, 'GET', I.outlet.A_SNP);
    expect([get0.statusCode, get0.json()]).toEqual([
      200,
      { settings: DEFAULT_WIRE, canEdit: true },
    ]);

    const res = await call(rina, 'PUT', I.outlet.A_SNP, AC1);
    expect([res.statusCode, res.json()]).toEqual([200, { settings: AC1 }]);
    expect(await settingsRow(I.outlet.A_SNP)).toEqual({ tenant_id: I.tenant.A, ...AC1 });
    const [row] = (
      await admin.query<{ id: string }>(
        `select id from shift.outlet_shift_settings where outlet_id = $1`,
        [I.outlet.A_SNP],
      )
    ).rows;
    expect(await audits()).toEqual([
      {
        tenant_id: I.tenant.A,
        outlet_id: I.outlet.A_SNP,
        actor_user_id: I.user.Rina,
        entity_type: 'shift.outlet_shift_settings',
        entity_id: row?.id,
        before: DEFAULT_WIRE,
        after: AC1,
        result: 'ok',
      },
    ]);
    expect((await call(rina, 'GET', I.outlet.A_SNP)).json()).toEqual({
      settings: AC1,
      canEdit: true,
    });

    const next = await open(I.device.A_SNP_K1);
    expect([next.statusCode, next.json<{ openingFloat: number }>().openingFloat]).toEqual([
      201, 200_000,
    ]);
    const prior = await admin.query<{ f: string }>(
      `select opening_float::text as f from shift.shift where id = $1`,
      [before.json<{ id: string }>().id],
    );
    expect(prior.rows[0]?.f).toBe('0');

    const again = await call(rina, 'PUT', I.outlet.A_SNP, AC1);
    expect([again.statusCode, again.json()]).toEqual([200, { settings: AC1 }]);
    expect(await audits()).toHaveLength(1);
    await admin.query(`update shift.shift set status = 'closed' where status = 'open'`);
  });
});

describe('shift-settings.validation (AC2)', () => {
  it('di luar rentang / field kurang / kunci asing → 400 VALIDATION, data & audit tidak berubah', async () => {
    const before = await settingsRow(I.outlet.A_KMG);
    const n = (await audits()).length;
    const missing: Record<string, unknown> = { ...AC1 };
    delete missing.dayAutoCloseDelayMinutes;
    for (const body of [
      { ...AC1, cashVarianceTolerance: -1 },
      { ...AC1, cashOutApprovalLimit: 100_000_001 },
      { ...AC1, dayAutoCloseDelayMinutes: 400 },
      { ...AC1, defaultOpeningFloat: 1.5 },
      missing,
      { ...AC1, tenantId: I.tenant.B },
    ]) {
      const res = await call(rina, 'PUT', I.outlet.A_KMG, body);
      expect([body, res.statusCode, code(res)]).toEqual([body, 400, 'VALIDATION']);
    }
    expect(await settingsRow(I.outlet.A_KMG)).toEqual(before);
    expect(await audits()).toHaveLength(n);
  });
});

describe('shift-settings.authz (AC3)', () => {
  it('Mila (Manager SNP): GET SNP 200 canEdit false, PUT 403; GET KMG 403; view dicabut → GET 403', async () => {
    const get = await call(mila, 'GET', I.outlet.A_SNP);
    expect(get.statusCode).toBe(200);
    expect(get.json<{ canEdit: boolean }>().canEdit).toBe(false);
    const put = await call(mila, 'PUT', I.outlet.A_SNP, DEFAULT_WIRE);
    expect([put.statusCode, code(put)]).toEqual([403, 'FORBIDDEN']);
    const kmg = await call(mila, 'GET', I.outlet.A_KMG);
    expect([kmg.statusCode, code(kmg)]).toEqual([403, 'FORBIDDEN']);

    await setGrant('manager', PERMISSION.iamOutletSettingsView, false);
    try {
      const revoked = await call(mila, 'GET', I.outlet.A_SNP);
      expect([revoked.statusCode, code(revoked)]).toEqual([403, 'FORBIDDEN']);
    } finally {
      await setGrant('manager', PERMISSION.iamOutletSettingsView, true);
    }
    expect((await call(mila, 'GET', I.outlet.A_SNP)).statusCode).toBe(200);
    // Operator menambah shift.settings.manage ke Manager (G1-11) → canEdit true & PUT diizinkan.
    await setGrant('manager', PERMISSION.shiftSettingsManage, true);
    try {
      expect((await call(mila, 'GET', I.outlet.A_SNP)).json<{ canEdit: boolean }>().canEdit).toBe(
        true,
      );
    } finally {
      await setGrant('manager', PERMISSION.shiftSettingsManage, false);
    }
  });

  it('token PIN / tanpa token → 401', async () => {
    const claims = {
      sub: I.user.Rina,
      tid: I.tenant.A,
      oid: I.outlet.A_SNP,
      did: I.device.A_SNP_K1,
      ver: 1,
    };
    const pin = `Bearer ${(await tokens.signAccess(claims)).token}`;
    for (const [auth, method] of [
      [pin, 'GET'],
      [pin, 'PUT'],
      ['', 'GET'],
    ] as const) {
      const res = await call(auth, method, I.outlet.A_SNP, method === 'PUT' ? AC1 : undefined);
      expect([res.statusCode, code(res)]).toEqual([401, 'UNAUTHENTICATED']);
    }
  });
});

describe('shift-settings.tenant-isolation (AC3)', () => {
  it('Rina (A) GET/PUT outlet B·SNP → 404, B tidak berubah; audit hanya ber-tenant_id A', async () => {
    const before = await settingsRow(I.outlet.B_SNP);
    for (const method of ['GET', 'PUT'] as const) {
      const res = await call(rina, method, I.outlet.B_SNP, method === 'PUT' ? AC1 : undefined);
      expect([res.statusCode, code(res)]).toEqual([404, 'NOT_FOUND']);
    }
    expect(await settingsRow(I.outlet.B_SNP)).toEqual(before);
    expect(before).toEqual({ tenant_id: I.tenant.B, ...DEFAULT_WIRE });
    const all = await audits();
    expect(all.length).toBeGreaterThan(0);
    expect(all.every((a) => a.tenant_id === I.tenant.A && a.outlet_id === I.outlet.A_SNP)).toBe(
      true,
    );
    // Owner tenant B (Andi) mengubah outletnya sendiri: tidak menyentuh A, audit ber-tenant_id B.
    const andi = { tenant: I.tenant.B, user: I.userB.Andi };
    expect((await call(andi, 'PUT', I.outlet.B_SNP, AC1)).statusCode).toBe(200);
    expect((await call(andi, 'GET', I.outlet.A_SNP)).statusCode).toBe(404);
    const b = (await audits()).filter((a) => a.tenant_id === I.tenant.B);
    expect(b.map((a) => a.outlet_id)).toEqual([I.outlet.B_SNP]);
    expect(await settingsRow(I.outlet.A_KMG)).toEqual({ tenant_id: I.tenant.A, ...DEFAULT_WIRE });
  });

  it('RLS (role app): withTenant(B) tidak melihat/mengubah setelan outlet A', async () => {
    const res = await h.tenantDb.withTenant(forSeed(I.tenant.B), async (tx) => ({
      read: await tx.execute(
        sql`select id from shift.outlet_shift_settings where outlet_id = ${I.outlet.A_KMG}`,
      ),
      written: await tx.execute(
        sql`update shift.outlet_shift_settings set blind_close = false
             where outlet_id = ${I.outlet.A_KMG} returning id`,
      ),
    }));
    expect([res.read.rows, res.written.rows]).toEqual([[], []]);
    expect(await settingsRow(I.outlet.A_KMG)).toEqual({ tenant_id: I.tenant.A, ...DEFAULT_WIRE });
  });
});
