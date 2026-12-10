// CORE_POS-005 AC1–AC3: `GET|PUT /outlets/{outletId}/tax-settings` lewat HTTP (Fastify inject, app lengkap, Postgres
// asli role app + RLS), access token backoffice asli. Seed E1 bagian 1 + 2 (A·KMG default versi 1, A·SNP SC 5%).
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  ApiErrorSchema,
  DEFAULT_OUTLET_TAX_SETTINGS,
  EVENT_REGISTRY,
  PERMISSION,
  TaxSettingsConflictSchema,
  TaxSettingsResponseSchema,
  applyCashRounding,
  computeOrderTotals,
} from '@seduhin/contracts';
import type { OutletTaxSettings } from '@seduhin/contracts';
import { E1_IDS, E1_ORDER } from '@seduhin/contracts/fixtures/e1';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { appModule } from '../src/app.module.js';
import { TaxSettingsRepository } from '../src/modules/core-pos/infra/tax-settings.repository.js';
import { TokenService } from '../src/platform/auth/index.js';
import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { createApp } from '../src/platform/http/create-app.js';
import { loadCatchUp } from '../src/platform/sse/catch-up.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import { seedE1Part2 } from '../src/seed/e1-part2.js';
import { testConfig } from './auth-support.js';
import { seedIam } from './iam-support.js';
import { sqlState, startHarness } from './support.js';
import type { Harness } from './support.js';

const I = E1_IDS;
const KMG = I.outlet.A_KMG;
const SNP = I.outlet.A_SNP;
const Mila = uuidv7(); // Manager SNP saja
const clock = {
  t: new Date('2026-12-02T01:00:30Z'),
  now() {
    return this.t;
  },
};

let h: Harness;
let app: NestFastifyApplication;
let admin: pg.Client;
let tokens: TokenService;
const repo = new TaxSettingsRepository();

interface Who {
  tenant: string;
  user: string;
}
const rina: Who = { tenant: I.tenant.A, user: I.user.Rina };
const mila: Who = { tenant: I.tenant.A, user: Mila };
const backoffice = async (who: Who) =>
  `Bearer ${await tokens.signBackofficeAccess({ sub: who.user, tid: who.tenant, aid: uuidv7() })}`;
const call = async (who: Who | string, method: 'GET' | 'PUT', outletId: string, body?: object) =>
  app
    .getHttpAdapter()
    .getInstance()
    .inject({
      method,
      url: `/api/outlets/${outletId}/tax-settings`,
      headers: { authorization: typeof who === 'string' ? who : await backoffice(who) },
      ...(body ? { payload: body } : {}),
    });
const put = (who: Who, outletId: string, settings: object, version: number) =>
  call(who, 'PUT', outletId, { settings, version });
const codeOf = (res: { statusCode: number; json(): unknown }) =>
  res.statusCode === 200 ? 200 : [res.statusCode, ApiErrorSchema.parse(res.json()).code];

/** Order tunai Joko (Kasir KMG) lewat POS asli: 1 Medium + 1 Large (Rp70.000). */
const JOKO = { tid: I.tenant.A, oid: KMG, did: I.device.A_KMG_K1, sub: I.user.Joko, ver: 1 };
const posCall = async (url: string, payload: object, key?: string) =>
  app
    .getHttpAdapter()
    .getInstance()
    .inject({
      method: 'POST',
      url,
      payload,
      headers: {
        authorization: `Bearer ${(await tokens.signAccess(JOKO)).token}`,
        ...(key ? { 'idempotency-key': key } : {}),
      },
    });
/**
 * Order tunai di KMG. Body `E1_ORDER.requestA_SNP` hanya isi baris (varian katalog tenant A + bayar tunai) tanpa
 * outlet; outlet diambil dari token PIN Joko (`oid: KMG`), jadi order jatuh di KMG walau nama fixture-nya `_SNP`.
 */
async function kmgOrder(): Promise<Record<string, unknown>> {
  const res = await posCall('/api/pos/orders', E1_ORDER.requestA_SNP, uuidv7());
  if (res.statusCode !== 201) throw new Error(`order gagal: ${res.body}`);
  const id = res.json<{ order: { id: string } }>().order.id;
  const { rows } = await admin.query<Record<string, unknown>>(
    `select price_includes_tax, tax_bp, sc_bp, tax_settings_version, service_charge, tax_total, rounding_total,
            grand_total from pos."order" where id = $1`,
    [id],
  );
  return rows[0] ?? {};
}

const counts = async () =>
  (
    await admin.query<Record<string, number>>(`select
      (select count(*) from platform.audit_log where action = 'pos.tax_settings.update')::int as audits,
      (select count(*) from platform.outbox_event where type = 'TaxSettingsChanged')::int as events,
      (select count(*) from pos.tax_settings_history)::int as history`)
  ).rows[0];
const stored = async (outletId: string) =>
  (
    await admin.query<{ version: number; tax_bp: number; sc_bp: number }>(
      `select version, tax_bp, sc_bp from pos.outlet_tax_settings where outlet_id = $1`,
      [outletId],
    )
  ).rows[0];

/** AC1: include, PB1 10%, SC 5% setelah diskon, SC kena PB1, pembulatan ke bawah 500. */
const NEW: OutletTaxSettings = {
  priceIncludesTax: true,
  taxBp: 1000,
  scBp: 500,
  scBase: 'after_discount',
  taxOnServiceCharge: true,
  cashRoundingMode: 'down',
  cashRoundingUnit: 500,
};
const DEFAULT = { ...DEFAULT_OUTLET_TAX_SETTINGS };

beforeAll(async () => {
  h = await startHarness({ seed: false });
  app = await createApp(appModule(testConfig(h.db.url('app')), { clock }), {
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
    [I.tenant.A, Mila, SNP],
  );
  const opened = await posCall('/api/shifts/open', { id: uuidv7() });
  if (opened.statusCode !== 201) throw new Error(`buka shift gagal: ${opened.body}`);
  clock.t = new Date('2026-12-02T01:05:00Z');
});
afterAll(async () => {
  await admin.end();
  await app.close();
  await h.stop();
});

describe('tax-settings.update (AC1)', () => {
  it('Owner PUT KMG versi 1 → 200 versi 2; audit, event SSE, riwayat dalam satu transaksi; order baru pakai versi 2', async () => {
    const before = await kmgOrder();
    expect(before).toMatchObject({ price_includes_tax: false, tax_settings_version: 1 });

    const got = await call(rina, 'GET', KMG);
    expect(TaxSettingsResponseSchema.parse(got.json())).toEqual({
      settings: DEFAULT,
      version: 1,
      canEdit: true,
    });

    const res = await put(rina, KMG, NEW, 1);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ settings: NEW, version: 2 });

    const { rows: audits } = await admin.query<Record<string, unknown>>(
      `select tenant_id, outlet_id, actor_user_id, entity_type, before, after, xmin::text as x
         from platform.audit_log where action = 'pos.tax_settings.update'`,
    );
    expect(audits).toEqual([
      {
        tenant_id: I.tenant.A,
        outlet_id: KMG,
        actor_user_id: I.user.Rina,
        entity_type: 'pos.outlet_tax_settings',
        before: { ...DEFAULT, version: 1 },
        after: { ...NEW, version: 2 },
        x: expect.any(String) as string,
      },
    ]);
    const { rows: events } = await admin.query<Record<string, unknown>>(
      `select id, tenant_id, outlet_id, payload, xmin::text as x from platform.outbox_event
        where type = 'TaxSettingsChanged'`,
    );
    expect(events).toEqual([
      {
        id: expect.any(String) as string,
        tenant_id: I.tenant.A,
        outlet_id: KMG,
        payload: { outletId: KMG, version: 2 },
        x: audits[0]?.x,
      },
    ]);
    const { rows: history } = await admin.query<Record<string, unknown>>(
      `select tenant_id, outlet_id, version, settings, xmin::text as x from pos.tax_settings_history`,
    );
    expect(history).toEqual([
      { tenant_id: I.tenant.A, outlet_id: KMG, version: 1, settings: DEFAULT, x: audits[0]?.x },
    ]);
    const { rows: row } = await admin.query<{ x: string }>(
      `select xmin::text as x from pos.outlet_tax_settings where outlet_id = $1`,
      [KMG],
    );
    expect(row).toEqual([{ x: audits[0]?.x }]);

    // Konsumen = relay SSE saja: tanpa handler/processed_event; terbit → ref {outletId} di stream KMG.
    const eventId = String(events[0]?.id);
    expect(EVENT_REGISTRY.get('TaxSettingsChanged@1')?.listeners).toEqual([]);
    const processed = await admin.query(
      `select 1 from platform.processed_event where event_id = $1`,
      [eventId],
    );
    expect(processed.rowCount).toBe(0);
    await admin.query(
      `update platform.outbox_event set seq = nextval('platform.outbox_event_seq'), published_at = now()
        where id = $1`,
      [eventId],
    );
    const sse = await h.tenantDb.withTenant(forSeed(I.tenant.A, { outletId: KMG }), (tx) =>
      loadCatchUp(tx, KMG, 0),
    );
    expect(sse.reset).toBe(false);
    expect(sse.reset ? [] : sse.messages.map((m) => [m.type, m.ref])).toEqual([
      ['TaxSettingsChanged', { outletId: KMG }],
    ]);

    // taxSettingsAt: versi lama dari riwayat, versi kini, versi tak dikenal → kini.
    const at = (v: number) =>
      h.tenantDb.withTenant(forSeed(I.tenant.A), (tx) => repo.taxSettingsAt(tx, KMG, v));
    expect(await at(1)).toEqual({ ...DEFAULT, version: 1 });
    expect(await at(2)).toEqual({ ...NEW, version: 2 });
    expect(await at(9)).toEqual({ ...NEW, version: 2 });

    // Riwayat append-only untuk app.
    for (const stmt of [
      `update pos.tax_settings_history set version = version`,
      `delete from pos.tax_settings_history`,
    ]) {
      const run = h.tenantDb.withTenant(forSeed(I.tenant.A), (tx) => tx.execute(stmt));
      expect({ stmt, state: await sqlState(run) }).toEqual({ stmt, state: '42501' });
    }

    // Order lama tetap versi 1; order berikutnya memakai setelan baru (total = computeOrderTotals).
    const after = await kmgOrder();
    const priced = computeOrderTotals({
      lines: [
        { lineNo: 1, unitPrice: 32_000n, qty: '1', taxable: true, itemDiscount: 0n },
        { lineNo: 2, unitPrice: 38_000n, qty: '1', taxable: true, itemDiscount: 0n },
      ],
      orderDiscount: 0n,
      settings: NEW,
    });
    const cash = applyCashRounding(priced.total, NEW, 'cash');
    expect(after).toEqual({
      price_includes_tax: true,
      tax_bp: 1000,
      sc_bp: 500,
      tax_settings_version: 2,
      service_charge: String(priced.serviceCharge),
      tax_total: String(priced.taxTotal),
      rounding_total: String(cash.rounding),
      grand_total: String(cash.payable),
    });
    const { rows: old } = await admin.query(
      `select count(*)::int as n from pos."order" where outlet_id = $1 and tax_settings_version = 1`,
      [KMG],
    );
    expect(old).toEqual([{ n: 1 }]);
  });
});

describe('tax-settings.validation (AC2)', () => {
  it('di luar rentang → 400; versi basi → 409 {current}; isi sama → 200 tanpa tulisan', async () => {
    const start = await counts();
    for (const bad of [{ taxBp: 1100 }, { cashRoundingUnit: 200 }, { scBp: 10_001 }]) {
      const res = await put(rina, KMG, { ...NEW, ...bad }, 2);
      expect({ bad, code: codeOf(res) }).toEqual({ bad, code: [400, 'VALIDATION'] });
    }
    expect(
      codeOf(await call(rina, 'PUT', KMG, { settings: NEW, version: 2, outletId: SNP })),
    ).toEqual([400, 'VALIDATION']);

    const stale = await put(rina, KMG, { ...NEW, scBp: 0 }, 1);
    expect(stale.statusCode).toBe(409);
    expect(TaxSettingsConflictSchema.parse(stale.json()).details).toEqual({
      current: { settings: NEW, version: 2 },
    });

    const same = await put(rina, KMG, NEW, 2);
    expect(same.statusCode).toBe(200);
    expect(same.json()).toEqual({ settings: NEW, version: 2 });
    expect(await counts()).toEqual(start);
    expect((await stored(KMG))?.version).toBe(2);
  });
});

describe('tax-settings.concurrency (AC2)', () => {
  it('dua PUT paralel ber-version 2 → satu 200, satu 409; satu riwayat versi 2', async () => {
    const start = await counts();
    const [a, b] = await Promise.all([
      put(rina, KMG, { ...NEW, scBp: 700 }, 2),
      put(rina, KMG, { ...NEW, scBp: 800 }, 2),
    ]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
    const winner = a.statusCode === 200 ? a : b;
    const loser = a.statusCode === 200 ? b : a;
    expect(TaxSettingsConflictSchema.parse(loser.json()).details.current).toEqual(winner.json());
    expect(await counts()).toEqual({
      audits: (start?.audits ?? 0) + 1,
      events: (start?.events ?? 0) + 1,
      history: (start?.history ?? 0) + 1,
    });
    const { rows } = await admin.query(
      `select version, settings from pos.tax_settings_history where outlet_id = $1 and version = 2`,
      [KMG],
    );
    expect(rows).toEqual([{ version: 2, settings: NEW }]);
    expect((await stored(KMG))?.version).toBe(3);
  });
});

describe('tax-settings.authz (AC3)', () => {
  it('Manager SNP: GET 200 canEdit false, PUT 403; KMG 403; izin view dicabut → 403; token PIN → 401', async () => {
    const got = await call(mila, 'GET', SNP);
    expect(got.statusCode).toBe(200);
    expect(TaxSettingsResponseSchema.parse(got.json())).toMatchObject({
      version: 1,
      canEdit: false,
    });
    expect(codeOf(await put(mila, SNP, NEW, 1))).toEqual([403, 'FORBIDDEN']);
    expect(codeOf(await call(mila, 'GET', KMG))).toEqual([403, 'FORBIDDEN']);

    const grant = (on: boolean) =>
      admin.query(
        on
          ? `insert into iam.role_permission (id, tenant_id, role_id, permission)
               select platform.uuid_v7(), tenant_id, id, $2 from iam.role where tenant_id = $1 and code = 'manager'`
          : `delete from iam.role_permission p using iam.role r
              where r.id = p.role_id and r.tenant_id = $1 and p.permission = $2 and r.code = 'manager'`,
        [I.tenant.A, PERMISSION.iamOutletSettingsView],
      );
    await grant(false);
    try {
      expect(codeOf(await call(mila, 'GET', SNP))).toEqual([403, 'FORBIDDEN']);
    } finally {
      await grant(true);
    }
    expect(codeOf(await call(mila, 'GET', SNP))).toBe(200);

    const pin = await tokens.signAccess(JOKO);
    for (const method of ['GET', 'PUT'] as const)
      expect(
        codeOf(await call(`Bearer ${pin.token}`, method, KMG, { settings: NEW, version: 3 })),
      ).toEqual([401, 'UNAUTHENTICATED']);
    expect((await stored(SNP))?.version).toBe(1);
  });
});

describe('tax-settings.tenant-isolation (AC3)', () => {
  it('Rina (A) GET/PUT outlet B → 404, B tidak berubah; jejak ber-tenant A; withTenant(B) tidak melihat riwayat A', async () => {
    const b = I.outlet.B_SNP;
    const before = await stored(b);
    expect(codeOf(await call(rina, 'GET', b))).toEqual([404, 'NOT_FOUND']);
    expect(codeOf(await put(rina, b, NEW, before?.version ?? 1))).toEqual([404, 'NOT_FOUND']);
    expect(await stored(b)).toEqual(before);

    const { rows } = await admin.query<{ t: string }>(
      `select distinct tenant_id::text as t from (
         select tenant_id from platform.audit_log where action = 'pos.tax_settings.update'
         union all select tenant_id from platform.outbox_event where type = 'TaxSettingsChanged'
         union all select tenant_id from pos.tax_settings_history) x`,
    );
    expect(rows).toEqual([{ t: I.tenant.A }]);

    const seenByB = await h.tenantDb.withTenant(forSeed(I.tenant.B), (tx) =>
      tx.execute(`select count(*)::int as n from pos.tax_settings_history`),
    );
    expect(seenByB.rows).toEqual([{ n: 0 }]);
    // taxSettingsAt di konteks B atas outlet A: baris setelan tak terlihat → OUTLET_NOT_READY (gagal tertutup).
    await expect(
      h.tenantDb.withTenant(forSeed(I.tenant.B), (tx) => repo.taxSettingsAt(tx, KMG, 1)),
    ).rejects.toMatchObject({ code: 'OUTLET_NOT_READY' });
  });
});
