// CORE_IAM-009 AC1–AC3. AC1: use case dengan argumen `now` (tanpa jam palsu); AC2–AC3 lewat HTTP (Fastify inject, app
// lengkap, Postgres asli role app + RLS), access token backoffice asli. Seed: E1 bagian 1 (CORE_IAM-001).
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { ApiErrorSchema, PERMISSION } from '@seduhin/contracts';
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { appModule } from '../src/app.module.js';
import { CoreIam } from '../src/modules/core-iam/index.js';
import { OutletProfileService } from '../src/modules/core-iam/application/outlet-profile.js';
import { TokenService } from '../src/platform/auth/index.js';
import type { BackofficePrincipal, ResolvedOutlet } from '../src/platform/auth/index.js';
import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { ApiException } from '../src/platform/http/api-exception.js';
import { createApp } from '../src/platform/http/create-app.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import { testConfig } from './auth-support.js';
import { seedIam } from './iam-support.js';
import { startHarness } from './support.js';
import type { Harness } from './support.js';

const I = E1_IDS;
const Mila = uuidv7(); // Manager SNP saja
/** Instan dari jam lokal WIB (`2026-12-07 10:00`). */
const wib = (s: string) => new Date(`${s.replace(' ', 'T')}:00+07:00`);

let h: Harness;
let app: NestFastifyApplication;
let admin: pg.Client;
let tokens: TokenService;
let service: OutletProfileService;

interface Who {
  tenant: string;
  user: string;
}
const rina: Who = { tenant: I.tenant.A, user: I.user.Rina };
const mila: Who = { tenant: I.tenant.A, user: Mila };
const backoffice = async (w: Who) =>
  `Bearer ${await tokens.signBackofficeAccess({ sub: w.user, tid: w.tenant, aid: uuidv7() })}`;
const call = async (who: Who | string, method: 'GET' | 'PATCH', outletId: string, body?: object) =>
  app
    .getHttpAdapter()
    .getInstance()
    .inject({
      method,
      url: `/api/outlets/${outletId}/profile`,
      headers: { authorization: typeof who === 'string' ? who : await backoffice(who) },
      ...(body ? { payload: body } : {}),
    });
const code = (res: { json(): unknown }) => ApiErrorSchema.parse(res.json()).code;

const outletRow = async (outletId: string) =>
  (
    await admin.query<Record<string, unknown>>(
      `select tenant_id, name, npwpd, receipt_header, receipt_footer, timezone, status,
              day_cutoff::text, day_cutoff_next::text, day_cutoff_next_from::text, updated_at
         from iam.outlet where id = $1`,
      [outletId],
    )
  ).rows[0];
const audits = async () =>
  (
    await admin.query<Record<string, unknown>>(
      `select tenant_id, outlet_id, actor_user_id, entity_type, entity_id, before, after, result
         from platform.audit_log where action = 'iam.outlet.update' order by id`,
    )
  ).rows;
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

/** Panggil use case langsung dengan `now` (AC1); principal sama bentuknya dengan yang dibuat AuthGuard. */
const asRina = (): BackofficePrincipal => ({
  ctx: forSeed(I.tenant.A, { userId: I.user.Rina }),
  tenantId: I.tenant.A,
  accountId: uuidv7(),
  userId: I.user.Rina,
});
const snp = { id: I.outlet.A_SNP } as unknown as ResolvedOutlet;
const clockA = (at: Date) =>
  h.tenantDb.withTenant(forSeed(I.tenant.A), (tx) => CoreIam.outletClock(tx, I.outlet.A_SNP, at));

beforeAll(async () => {
  h = await startHarness({ seed: false });
  app = await createApp(appModule(testConfig(h.db.url('app'))), {
    corsOrigins: [],
    logger: false,
  });
  tokens = app.get(TokenService);
  service = app.get(OutletProfileService);
  await seedIam(h, h.tenantDb);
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
});
afterAll(async () => {
  await admin.end();
  await app.close();
  await h.stop();
});

describe('outlet-profile.day-cutoff (AC1)', () => {
  it('jam tutup berlaku besok, tertunda ditimpa, 409 dalam jendela 3 hari, konsolidasi saat PATCH berikutnya', async () => {
    const header = 'KOTA Coffee Senopati\nJl. Senopati 1';
    const res = await service.update(
      asRina(),
      snp,
      { dayCutoff: '03:00', receiptHeader: header, receiptFooter: 'Terima kasih' },
      wib('2026-12-07 10:00'),
    );
    expect(res).toMatchObject({
      profile: { dayCutoff: '05:00', receiptHeader: header, receiptFooter: 'Terima kasih' },
      dayCutoffNext: { value: '03:00', from: '2026-12-08' },
      canEdit: true,
    });
    expect(await outletRow(I.outlet.A_SNP)).toMatchObject({
      day_cutoff: '05:00:00',
      day_cutoff_next: '03:00:00',
      day_cutoff_next_from: '2026-12-08',
    });
    const [first] = await audits();
    expect(await audits()).toHaveLength(1);
    expect(first).toMatchObject({
      tenant_id: I.tenant.A,
      outlet_id: I.outlet.A_SNP,
      actor_user_id: I.user.Rina,
      entity_type: 'iam.outlet',
      entity_id: I.outlet.A_SNP,
      before: { receiptHeader: '', dayCutoff: '05:00', dayCutoffNext: null },
      after: {
        receiptHeader: header,
        receiptFooter: 'Terima kasih',
        dayCutoff: '05:00',
        dayCutoffNext: { value: '03:00', from: '2026-12-08' },
      },
      result: 'ok',
    });

    // outletClock murni: hasil benar sebelum & sesudah peralihan, baris tidak berubah (termasuk updated_at).
    const row = await outletRow(I.outlet.A_SNP);
    expect(await clockA(wib('2026-12-07 12:00'))).toEqual({
      timezone: 'Asia/Jakarta',
      businessDate: '2026-12-07',
      cutoff: '05:00',
    });
    expect(await clockA(wib('2026-12-11 12:00'))).toMatchObject({
      businessDate: '2026-12-11',
      cutoff: '03:00',
    });
    expect(await outletRow(I.outlet.A_SNP)).toEqual(row);

    // PATCH kedua sebelum 8 Des menimpa nilai tertunda (tanggal sama).
    const second = await service.update(
      asRina(),
      snp,
      { dayCutoff: '04:00' },
      wib('2026-12-07 20:00'),
    );
    expect(second.dayCutoffNext).toEqual({ value: '04:00', from: '2026-12-08' });
    expect(await audits()).toHaveLength(2);

    // 9 Des (peralihan 8 Des): ubah lagi → 409 availableFrom 11 Des; data & audit tetap.
    const before409 = await outletRow(I.outlet.A_SNP);
    const err = await service
      .update(asRina(), snp, { dayCutoff: '05:30', name: 'X' }, wib('2026-12-09 10:00'))
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiException);
    expect(err).toMatchObject({
      code: 'DAY_CUTOFF_RECENTLY_CHANGED',
      status: 409,
      details: { availableFrom: '2026-12-11' },
    });
    expect(await outletRow(I.outlet.A_SNP)).toEqual(before409);
    // Peralihan sudah berlaku → GET menampilkan jam berlaku, tanpa dayCutoffNext.
    const get9 = await service.get(asRina(), snp, wib('2026-12-09 10:00'));
    expect([get9.profile.dayCutoff, get9.dayCutoffNext]).toEqual(['04:00', undefined]);

    // 11 Des: PATCH name → konsolidasi (pasangan dipindah), outletClock 11 Des tidak berubah.
    const clock11 = await clockA(wib('2026-12-11 12:00'));
    expect(clock11).toMatchObject({ businessDate: '2026-12-11', cutoff: '04:00' });
    await service.update(asRina(), snp, { name: 'KOTA Senopati' }, wib('2026-12-11 10:00'));
    expect(await outletRow(I.outlet.A_SNP)).toMatchObject({
      name: 'KOTA Senopati',
      day_cutoff: '04:00:00',
      day_cutoff_next: null,
      day_cutoff_next_from: null,
    });
    expect(await clockA(wib('2026-12-11 12:00'))).toEqual(clock11);
    const all = await audits();
    expect(all).toHaveLength(3);
    expect(all[2]).toMatchObject({
      before: {
        name: 'Senopati',
        dayCutoff: '05:00',
        dayCutoffNext: { value: '04:00', from: '2026-12-08' },
      },
      after: { name: 'KOTA Senopati', dayCutoff: '04:00', dayCutoffNext: null },
    });
    // Sesudah jendela: perubahan baru diterima lagi (berlaku besok).
    const again = await service.update(
      asRina(),
      snp,
      { dayCutoff: '05:00' },
      wib('2026-12-11 10:00'),
    );
    expect(again.dayCutoffNext).toEqual({ value: '05:00', from: '2026-12-12' });

    await admin.query(
      `update iam.outlet set name = 'Senopati', day_cutoff = '05:00', day_cutoff_next = null,
              day_cutoff_next_from = null, receipt_header = '', receipt_footer = '' where id = $1`,
      [I.outlet.A_SNP],
    );
  });

  it('dini hari sebelum jam tutup lama: memajukan ke 00:00 menunda ke today+2 agar businessDate tak bergeser (QA-SET-03)', async () => {
    const early = wib('2026-12-11 04:30');
    expect(await clockA(early)).toEqual({
      timezone: 'Asia/Jakarta',
      businessDate: '2026-12-10',
      cutoff: '05:00',
    });
    try {
      const res = await service.update(asRina(), snp, { dayCutoff: '00:00' }, early);
      expect(res).toMatchObject({
        profile: { dayCutoff: '05:00' },
        dayCutoffNext: { value: '00:00', from: '2026-12-12' },
      });
      expect(await clockA(early)).toEqual({
        timezone: 'Asia/Jakarta',
        businessDate: '2026-12-10',
        cutoff: '05:00',
      });
      expect(await clockA(wib('2026-12-12 00:00'))).toEqual({
        timezone: 'Asia/Jakarta',
        businessDate: '2026-12-12',
        cutoff: '00:00',
      });
    } finally {
      await admin.query(
        `update iam.outlet set day_cutoff = '05:00', day_cutoff_next = null, day_cutoff_next_from = null where id = $1`,
        [I.outlet.A_SNP],
      );
    }
  });
});

describe('outlet-profile.validation (AC2)', () => {
  it('zona waktu hanya saat setup; batas teks/jam → 400; npwpd null 200; isi sama tanpa audit', async () => {
    const tz = await call(rina, 'PATCH', I.outlet.A_SNP, { timezone: 'Asia/Makassar' });
    expect([tz.statusCode, code(tz)]).toEqual([409, 'OUTLET_NOT_IN_SETUP']);
    // Zona yang sama pada outlet aktif bukan perubahan → 200.
    expect(
      (await call(rina, 'PATCH', I.outlet.A_SNP, { timezone: 'Asia/Jakarta' })).statusCode,
    ).toBe(200);

    await admin.query(`update iam.outlet set status = 'setup' where id = $1`, [I.outlet.A_KMG]);
    try {
      const ok = await call(rina, 'PATCH', I.outlet.A_KMG, { timezone: 'Asia/Makassar' });
      expect([
        ok.statusCode,
        ok.json<{ profile: { timezone: string } }>().profile.timezone,
      ]).toEqual([200, 'Asia/Makassar']);
    } finally {
      await admin.query(
        `update iam.outlet set status = 'active', timezone = 'Asia/Jakarta' where id = $1`,
        [I.outlet.A_KMG],
      );
    }

    const before = await outletRow(I.outlet.A_SNP);
    const n = (await audits()).length;
    for (const body of [
      { receiptFooter: Array(7).fill('x').join('\n') },
      { receiptFooter: 'x'.repeat(301) },
      { dayCutoff: '13:00' },
      {},
      { name: 'A', tenantId: I.tenant.B },
    ]) {
      const res = await call(rina, 'PATCH', I.outlet.A_SNP, body);
      expect([body, res.statusCode, code(res)]).toEqual([body, 400, 'VALIDATION']);
    }
    expect(await outletRow(I.outlet.A_SNP)).toEqual(before);
    expect(await audits()).toHaveLength(n);

    expect((await call(rina, 'PATCH', I.outlet.A_SNP, { npwpd: '12.345.678' })).statusCode).toBe(
      200,
    );
    const cleared = await call(rina, 'PATCH', I.outlet.A_SNP, { npwpd: null });
    expect([
      cleared.statusCode,
      cleared.json<{ profile: { npwpd: null } }>().profile.npwpd,
    ]).toEqual([200, null]);
    expect(await audits()).toHaveLength(n + 2);

    const same = await call(rina, 'PATCH', I.outlet.A_SNP, {
      name: 'Senopati',
      npwpd: null,
      timezone: 'Asia/Jakarta',
    });
    expect(same.statusCode).toBe(200);
    expect(await audits()).toHaveLength(n + 2);
  });

  it('karakter kontrol (NUL/ESC-POS/C0/C1), newline name/npwpd, & pemisah baris Unicode >6 baris → 400 VALIDATION (QA-SET-01/02)', async () => {
    const before = await outletRow(I.outlet.A_SNP);
    const n = (await audits()).length;
    const NUL = String.fromCharCode(0x00);
    const ESC = String.fromCharCode(0x1b);
    const GS = String.fromCharCode(0x1d);
    const DEL = String.fromCharCode(0x7f);
    for (const body of [
      { receiptHeader: `Kopi${NUL}Nul` },
      { receiptFooter: `Terima${NUL}Kasih` },
      { name: `KOTA${NUL}Nul` },
      { npwpd: `123${NUL}456` },
      { receiptHeader: `KOTA${ESC}p\x01\x19\xfa` },
      { receiptFooter: `Thx${GS}V\x01` },
      { receiptHeader: `A\x07\x08${DEL}B` },
      { receiptFooter: 'A\u009b31mB' },
      { name: 'KOTA\nBaris2' },
      { npwpd: '123\r456' },
      { receiptHeader: Array(7).fill('x').join('\u2028') },
      { receiptHeader: Array(7).fill('x').join('\u2029') },
      { receiptHeader: Array(7).fill('x').join('\u0085') },
    ]) {
      const res = await call(rina, 'PATCH', I.outlet.A_SNP, body);
      expect([body, res.statusCode, code(res)]).toEqual([body, 400, 'VALIDATION']);
    }
    expect(await outletRow(I.outlet.A_SNP)).toEqual(before);
    expect(await audits()).toHaveLength(n);
  });
});

describe('outlet-profile.authz (AC3)', () => {
  it('Mila (Manager SNP): GET SNP 200 canEdit false, PATCH 403; GET KMG 403; view dicabut → 403', async () => {
    const get = await call(mila, 'GET', I.outlet.A_SNP);
    expect(get.statusCode).toBe(200);
    expect(get.json()).toMatchObject({
      profile: { name: 'Senopati', timezone: 'Asia/Jakarta', dayCutoff: '05:00', status: 'active' },
      canEdit: false,
    });
    const patch = await call(mila, 'PATCH', I.outlet.A_SNP, { name: 'Mila' });
    expect([patch.statusCode, code(patch)]).toEqual([403, 'FORBIDDEN']);
    const kmg = await call(mila, 'GET', I.outlet.A_KMG);
    expect([kmg.statusCode, code(kmg)]).toEqual([403, 'FORBIDDEN']);

    await setGrant('manager', PERMISSION.iamOutletSettingsView, false);
    try {
      const revoked = await call(mila, 'GET', I.outlet.A_SNP);
      expect([revoked.statusCode, code(revoked)]).toEqual([403, 'FORBIDDEN']);
    } finally {
      await setGrant('manager', PERMISSION.iamOutletSettingsView, true);
    }
    expect((await call(rina, 'GET', I.outlet.A_SNP)).json<{ canEdit: boolean }>().canEdit).toBe(
      true,
    );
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
      [pin, 'PATCH'],
      ['', 'GET'],
    ] as const) {
      const res = await call(
        auth,
        method,
        I.outlet.A_SNP,
        method === 'PATCH' ? { name: 'X' } : undefined,
      );
      expect([res.statusCode, code(res)]).toEqual([401, 'UNAUTHENTICATED']);
    }
  });
});

describe('outlet-profile.tenant-isolation (AC3)', () => {
  it('Rina (A) GET/PATCH outlet B·SNP → 404, B tidak berubah; audit hanya ber-tenant_id A', async () => {
    const before = await outletRow(I.outlet.B_SNP);
    for (const method of ['GET', 'PATCH'] as const) {
      const res = await call(
        rina,
        method,
        I.outlet.B_SNP,
        method === 'PATCH' ? { name: 'Disusupi' } : undefined,
      );
      expect([res.statusCode, code(res)]).toEqual([404, 'NOT_FOUND']);
    }
    expect(await outletRow(I.outlet.B_SNP)).toEqual(before);
    expect(before).toMatchObject({ tenant_id: I.tenant.B, timezone: 'Asia/Makassar' });
    const all = await audits();
    expect(all.length).toBeGreaterThan(0);
    expect(all.every((a) => a.tenant_id === I.tenant.A)).toBe(true);

    // Owner tenant B (Andi) mengubah outletnya sendiri: audit ber-tenant_id B, outlet A tak terlihat.
    const andi = { tenant: I.tenant.B, user: I.userB.Andi };
    expect(
      (await call(andi, 'PATCH', I.outlet.B_SNP, { receiptFooter: 'Sampai jumpa' })).statusCode,
    ).toBe(200);
    expect((await call(andi, 'GET', I.outlet.A_SNP)).statusCode).toBe(404);
    const b = (await audits()).filter((a) => a.tenant_id === I.tenant.B);
    expect(b.map((a) => [a.outlet_id, a.entity_id])).toEqual([[I.outlet.B_SNP, I.outlet.B_SNP]]);
  });

  it('RLS (role app): withTenant(B) tidak melihat/mengubah outlet A; outletClock outlet A → OUTLET_NOT_FOUND', async () => {
    const before = await outletRow(I.outlet.A_KMG);
    const res = await h.tenantDb.withTenant(forSeed(I.tenant.B), async (tx) => ({
      read: await tx.execute(sql`select id from iam.outlet where id = ${I.outlet.A_KMG}`),
      written: await tx.execute(
        sql`update iam.outlet set day_cutoff_next = '03:00', day_cutoff_next_from = '2026-12-08'
             where id = ${I.outlet.A_KMG} returning id`,
      ),
    }));
    expect([res.read.rows, res.written.rows]).toEqual([[], []]);
    expect(await outletRow(I.outlet.A_KMG)).toEqual(before);
    await expect(
      h.tenantDb.withTenant(forSeed(I.tenant.B), (tx) =>
        CoreIam.outletClock(tx, I.outlet.A_KMG, wib('2026-12-08 12:00')),
      ),
    ).rejects.toMatchObject({ code: 'OUTLET_NOT_FOUND' });
  });
});
