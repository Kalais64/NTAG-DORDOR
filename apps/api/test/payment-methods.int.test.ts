// CORE_POS-006 AC1–AC3: `GET /outlets/{outletId}/payment-methods`, `PATCH …/{methodId}` lewat HTTP (Fastify inject, app
// lengkap, Postgres asli role app + RLS), access token backoffice asli. Seed E1 bagian 1 + 2 (Tunai saja), lalu metode
// bawaan G1-4 (handler `OutletCreated`) untuk A·SNP, A·KMG, B·SNP + satu baris `qris_dynamic` di A·SNP.
import { Logger } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { ApiErrorSchema, PERMISSION, PaymentMethodsResponseSchema } from '@seduhin/contracts';
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { appModule } from '../src/app.module.js';
import { insertOutletPosDefaults } from '../src/modules/core-pos/infra/outlet-defaults.repository.js';
import { PaymentMethodRepository } from '../src/modules/core-pos/infra/payment-method.repository.js';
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
const SNP = I.outlet.A_SNP;
const KMG = I.outlet.A_KMG;
const B_SNP = I.outlet.B_SNP;
const Mila = uuidv7(); // Manager SNP saja
/** Token PIN Sari (Kasir A·SNP·K1): bukan Bearer backoffice → 401. */
const SARI = { tid: I.tenant.A, oid: SNP, did: I.device.A_SNP_K1, sub: I.user.Sari, ver: 1 };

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
const backoffice = async (who: Who) =>
  `Bearer ${await tokens.signBackofficeAccess({ sub: who.user, tid: who.tenant, aid: uuidv7() })}`;
const inject = async (who: Who | string, method: 'GET' | 'PATCH', url: string, body?: object) =>
  app
    .getHttpAdapter()
    .getInstance()
    .inject({
      method,
      url: `/api/outlets/${url}`,
      headers: { authorization: typeof who === 'string' ? who : await backoffice(who) },
      ...(body ? { payload: body } : {}),
    });
const list = (who: Who | string, outletId: string) =>
  inject(who, 'GET', `${outletId}/payment-methods`);
const patch = (who: Who | string, outletId: string, methodId: string, body: object) =>
  inject(who, 'PATCH', `${outletId}/payment-methods/${methodId}`, body);
const codeOf = (res: { statusCode: number; json(): unknown }) =>
  res.statusCode === 200 ? 200 : [res.statusCode, ApiErrorSchema.parse(res.json()).code];

/** id metode `code` di outlet (admin, lintas RLS). */
const idOf = async (outletId: string, code: string) => {
  const { rows } = await admin.query<{ id: string }>(
    `select id from pos.outlet_payment_method where outlet_id = $1 and code = $2`,
    [outletId, code],
  );
  if (!rows[0]) throw new Error(`metode ${code} tidak ada di ${outletId}`);
  return rows[0].id;
};
/** Isi metode outlet (admin); `withTs` = sertakan `updated_at` (bukti tanpa tulisan). */
const rowsOf = async (outletId: string, withTs = true) =>
  (
    await admin.query<Record<string, unknown>>(
      `select code, is_active, requires_reference, label${withTs ? ', updated_at' : ''}
         from pos.outlet_payment_method where outlet_id = $1 order by code`,
      [outletId],
    )
  ).rows;
const audits = async () =>
  (
    await admin.query<{ n: number }>(
      `select count(*)::int as n from platform.audit_log where action = 'pos.payment_method.update'`,
    )
  ).rows[0]?.n;
const outboxCount = async () =>
  (await admin.query<{ n: number }>(`select count(*)::int as n from platform.outbox_event`)).rows[0]
    ?.n;
const methodsOf = async (who: Who, outletId: string) => {
  const res = await list(who, outletId);
  expect(res.statusCode).toBe(200);
  return PaymentMethodsResponseSchema.parse(res.json());
};

beforeAll(async () => {
  h = await startHarness({ seed: false });
  app = await createApp(appModule(testConfig(h.db.url('app'))), { corsOrigins: [], logger: false });
  tokens = app.get(TokenService);
  await seedIam(h, h.tenantDb);
  await seedE1Part2(h.tenantDb);
  for (const [tenant, outlet] of [
    [I.tenant.A, SNP],
    [I.tenant.A, KMG],
    [I.tenant.B, B_SNP],
  ] as const)
    await h.tenantDb.withTenant(forSeed(tenant), (tx) =>
      insertOutletPosDefaults(tx, tenant, outlet),
    );
  admin = await h.db.connect('admin');
  await admin.query(
    `insert into pos.outlet_payment_method (id, tenant_id, outlet_id, code, kind, label, provider)
       values ($1, $2, $3, 'qris_midtrans', 'qris_dynamic', 'QRIS Dinamis', 'midtrans')`,
    [uuidv7(), I.tenant.A, SNP],
  );
  await admin.query(`insert into iam.user (id, tenant_id, display_name) values ($1, $2, 'Mila')`, [
    Mila,
    I.tenant.A,
  ]);
  await admin.query(
    `insert into iam.user_outlet_role (id, tenant_id, user_id, role_id, outlet_id)
       select platform.uuid_v7(), tenant_id, $2, id, $3 from iam.role where tenant_id = $1 and code = 'manager'`,
    [I.tenant.A, Mila, SNP],
  );
});
afterAll(async () => {
  await admin.end();
  await app.close();
  await h.stop();
});

describe('payment-methods.update (AC1)', () => {
  it('Owner menonaktifkan QRIS, EDC tanpa referensi berlabel baru → 200 + 2 audit before/after; isi sama → tanpa audit', async () => {
    const start = await methodsOf(rina, SNP);
    expect(start.canEdit).toBe(true);
    expect(start.methods.map((m) => [m.code, m.isActive, m.requiresReference])).toEqual([
      ['cash', true, false],
      ['qris_static', true, true],
      ['edc', true, true],
      ['gofood', false, true],
      ['grabfood', false, true],
      ['shopeefood', false, true],
    ]); // `qris_dynamic` tidak dikirim
    const outbox0 = await outboxCount();
    const qris = await idOf(SNP, 'qris_static');
    const edc = await idOf(SNP, 'edc');

    const r1 = await patch(rina, SNP, qris, { isActive: false });
    expect(r1.statusCode).toBe(200);
    expect(r1.json()).toEqual({
      id: qris,
      code: 'qris_static',
      kind: 'qris_static',
      label: 'QRIS',
      isActive: false,
      requiresReference: true,
    });
    const r2 = await patch(rina, SNP, edc.toUpperCase(), {
      requiresReference: false,
      label: '  Kartu Debit ',
    });
    expect(r2.statusCode).toBe(200);
    expect(r2.json()).toMatchObject({ id: edc, label: 'Kartu Debit', requiresReference: false });

    const { rows } = await admin.query<Record<string, unknown>>(
      `select a.tenant_id, a.outlet_id, a.actor_user_id, a.entity_type, a.entity_id, a.before, a.after,
              a.xmin::text = m.xmin::text as same_tx
         from platform.audit_log a join pos.outlet_payment_method m on m.id::text = a.entity_id
        where a.action = 'pos.payment_method.update' order by a.created_at, a.id`,
    );
    const base = {
      tenant_id: I.tenant.A,
      outlet_id: SNP,
      actor_user_id: I.user.Rina,
      entity_type: 'pos.outlet_payment_method',
      same_tx: true,
    };
    expect(rows).toEqual([
      {
        ...base,
        entity_id: qris,
        before: { code: 'qris_static', isActive: true, requiresReference: true, label: 'QRIS' },
        after: { code: 'qris_static', isActive: false, requiresReference: true, label: 'QRIS' },
      },
      {
        ...base,
        entity_id: edc,
        before: { code: 'edc', isActive: true, requiresReference: true, label: 'EDC' },
        after: { code: 'edc', isActive: true, requiresReference: false, label: 'Kartu Debit' },
      },
    ]);

    // Daftar metode yang dibaca POS: QRIS nonaktif, EDC berlabel baru tanpa wajib referensi; tanpa event outbox.
    const now = await methodsOf(rina, SNP);
    expect(
      now.methods.filter((m) => m.isActive).map((m) => [m.code, m.label, m.requiresReference]),
    ).toEqual([
      ['cash', 'Tunai', false],
      ['edc', 'Kartu Debit', false],
    ]);
    expect(await outboxCount()).toBe(outbox0);

    // Isi sama → 200 tanpa audit dan tanpa tulisan.
    const before = await rowsOf(SNP);
    const same = await patch(rina, SNP, edc, { label: 'Kartu Debit', requiresReference: false });
    expect(same.statusCode).toBe(200);
    expect(same.json()).toEqual(r2.json());
    expect(await audits()).toBe(2);
    expect(await rowsOf(SNP)).toEqual(before);
  });
});

describe('payment-methods.validation (AC2)', () => {
  it('tunai selalu aktif & tanpa referensi (422); label 31 → 400; agregator boleh diaktifkan manual', async () => {
    const cash = await idOf(SNP, 'cash');
    const before = await rowsOf(SNP, false);
    const audit0 = await audits();
    expect(codeOf(await patch(rina, SNP, cash, { isActive: false }))).toEqual([
      422,
      'CASH_ALWAYS_ACTIVE',
    ]);
    for (const requiresReference of [true, false])
      expect(codeOf(await patch(rina, SNP, cash, { requiresReference }))).toEqual([
        422,
        'NOT_APPLICABLE',
      ]);
    expect(codeOf(await patch(rina, SNP, cash, { isActive: true, label: 'Cash' }))).toBe(200);
    expect(codeOf(await patch(rina, SNP, cash, { label: 'Tunai' }))).toBe(200);
    for (const bad of [
      { label: 'a'.repeat(31) },
      { label: '  ' },
      {},
      { isActive: true, kind: 'edc' },
    ])
      expect({ bad, code: codeOf(await patch(rina, SNP, cash, bad)) }).toEqual({
        bad,
        code: [400, 'VALIDATION'],
      });
    const qrisDynamic = await idOf(SNP, 'qris_midtrans');
    for (const id of [qrisDynamic, uuidv7(), 'bukan-uuid'])
      expect(codeOf(await patch(rina, SNP, id, { isActive: false }))).toEqual([404, 'NOT_FOUND']);
    expect(await audits()).toBe((audit0 ?? 0) + 2); // label Cash lalu kembali Tunai
    expect(await rowsOf(SNP, false)).toEqual(before);

    // MOD_DELIVERY tidak aktif: core-pos tidak membaca status modul; GoFood jadi jenis bayar manual wajib no. referensi.
    const gofood = await idOf(SNP, 'gofood');
    const on = await patch(rina, SNP, gofood, { isActive: true });
    expect(on.statusCode).toBe(200);
    expect(on.json()).toMatchObject({
      kind: 'aggregator',
      isActive: true,
      requiresReference: true,
    });
    expect((await methodsOf(rina, SNP)).methods.find((m) => m.code === 'gofood')).toMatchObject({
      isActive: true,
      requiresReference: true,
    });
    const off = await patch(rina, SNP, gofood, { requiresReference: false });
    expect(off.statusCode).toBe(200);
    expect(off.json()).toMatchObject({ isActive: true, requiresReference: false });
  });

  it('karakter kontrol (NUL/ESC-POS/C0/DEL/C1) & pemisah baris di label → 400 VALIDATION tanpa log galat (QA-POS006-01)', async () => {
    const edc = await idOf(SNP, 'edc');
    const before = await rowsOf(SNP);
    const audit0 = await audits();
    const errSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    const NUL = String.fromCharCode(0x00);
    const BEL = String.fromCharCode(0x07);
    const BS = String.fromCharCode(0x08);
    const ESC = String.fromCharCode(0x1b);
    const GS = String.fromCharCode(0x1d);
    const DEL = String.fromCharCode(0x7f);

    try {
      for (const label of [
        `EDC${NUL}Nul`,
        NUL,
        `EDC${ESC}p\x01\x19\xfa`,
        `QR${GS}V\x01`,
        `${ESC}@Tunai`,
        `A${BEL}${BS}${DEL}B`,
        'A\u009b31mB',
        'Tab\tLabel',
        'QRIS\nPalsu',
        'EDC\rFake',
        'QRIS\u2028X',
        'QRIS\u2029X',
        'QRIS\u0085X',
      ]) {
        const res = await patch(rina, SNP, edc, { label });
        expect([label, codeOf(res)]).toEqual([label, [400, 'VALIDATION']]);
        expect(res.body).not.toContain(NUL);
      }
      expect(errSpy).not.toHaveBeenCalled();
    } finally {
      errSpy.mockRestore();
    }
    expect(await rowsOf(SNP)).toEqual(before);
    expect(await audits()).toBe(audit0);
  });
});

describe('payment-methods.authz (AC3)', () => {
  it('Manager SNP: GET 200 canEdit false, PATCH 403; KMG 403; izin view dicabut → 403; token PIN → 401', async () => {
    const edc = await idOf(SNP, 'edc');
    const before = await rowsOf(SNP);
    const got = await methodsOf(mila, SNP);
    expect(got.canEdit).toBe(false);
    expect(got.methods).toHaveLength(6);
    expect(codeOf(await patch(mila, SNP, edc, { isActive: false }))).toEqual([403, 'FORBIDDEN']);
    expect(codeOf(await list(mila, KMG))).toEqual([403, 'FORBIDDEN']);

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
      expect(codeOf(await list(mila, SNP))).toEqual([403, 'FORBIDDEN']);
    } finally {
      await grant(true);
    }
    expect(codeOf(await list(mila, SNP))).toBe(200);

    const pin = `Bearer ${(await tokens.signAccess(SARI)).token}`;
    expect(codeOf(await list(pin, SNP))).toEqual([401, 'UNAUTHENTICATED']);
    expect(codeOf(await patch(pin, SNP, edc, { isActive: false }))).toEqual([
      401,
      'UNAUTHENTICATED',
    ]);
    expect(await rowsOf(SNP)).toEqual(before);
  });
});

describe('payment-methods.tenant-isolation (AC3)', () => {
  it('Rina (A) memakai outletId/methodId B·SNP → 404, B tidak berubah; methodId KMG lewat path SNP → 404', async () => {
    const bRows = await rowsOf(B_SNP);
    const kmgRows = await rowsOf(KMG);
    const audit0 = await audits();
    const bEdc = await idOf(B_SNP, 'edc');
    const kmgEdc = await idOf(KMG, 'edc');

    expect(codeOf(await list(rina, B_SNP))).toEqual([404, 'NOT_FOUND']);
    expect(codeOf(await patch(rina, B_SNP, bEdc, { isActive: false }))).toEqual([404, 'NOT_FOUND']);
    expect(codeOf(await patch(rina, SNP, bEdc, { isActive: false }))).toEqual([404, 'NOT_FOUND']);
    expect(codeOf(await patch(rina, SNP, kmgEdc, { label: 'Lintas' }))).toEqual([404, 'NOT_FOUND']);
    expect(await rowsOf(B_SNP)).toEqual(bRows);
    expect(await rowsOf(KMG)).toEqual(kmgRows);
    expect(await audits()).toBe(audit0);

    const { rows } = await admin.query(
      `select distinct tenant_id::text as t from platform.audit_log where action = 'pos.payment_method.update'`,
    );
    expect(rows).toEqual([{ t: I.tenant.A }]);
    // RLS: konteks B tidak melihat metode A, juga lewat repository yang sama.
    const repo = new PaymentMethodRepository();
    const seenByB = await h.tenantDb.withTenant(forSeed(I.tenant.B), async (tx) => [
      await repo.list(tx, SNP),
      await repo.lockOne(tx, SNP, await idOf(SNP, 'edc')),
    ]);
    expect(seenByB).toEqual([[], undefined]);
  });
});
