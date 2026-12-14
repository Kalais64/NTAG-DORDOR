// CORE_IAM-002 lanjutan: hierarki peran buka kunci PIN lewat HTTP di Postgres asli (role app, RLS), aturan anti-eskalasi
// CORE_IAM-007: Owner hanya dibuka Owner; peran sistem target wajib berpangkat < pembuka (setara ditolak); peran kustom
// → izin target (semua penugasan) ⊆ izin peran efektif pembuka. Penolakan → 403 ROLE_HIERARCHY + audit
// `auth.pin_unlocked` rejected; tenant lain tetap 404 tanpa audit (tidak bocor hierarki).
import { Logger } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { ApiErrorSchema, PinLoginResponseSchema } from '@seduhin/contracts';
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { appModule } from '../src/app.module.js';
import { TokenService } from '../src/platform/auth/index.js';
import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { createApp } from '../src/platform/http/create-app.js';
import { deviceTokenLines } from '../src/seed/device-tokens.js';
import { e1SeedDevices } from '../src/seed/e1.js';
import { testConfig } from './auth-support.js';
import { seedIam } from './iam-support.js';
import { startHarness } from './support.js';
import type { Harness } from './support.js';

const I = E1_IDS;
const PIN = { Rina: '900001', Sari: '111111' };
// Staf tambahan tenant A (PIN = PIN Sari, hash disalin dari baris Sari).
const X = {
  Maya: uuidv7(), // Manager SNP
  Mira: uuidv7(), // Manager SNP (setara Maya)
  Oki: uuidv7(), // Owner semua outlet (setara Rina)
  Sup: uuidv7(), // peran kustom `supervisor` {iam.pin.unlock, pos.order.create} di SNP
  Keu: uuidv7(), // peran kustom `keuangan` {report.sales.view} di SNP (izin di luar Manager)
  Tari: uuidv7(), // Kasir di SNP, tetapi Owner semua outlet
  Kiki: uuidv7(), // Kasir SNP (setara Sari)
};

let h: Harness;
let app: NestFastifyApplication;
let admin: pg.Client;
let k1 = '';
let kasirRole = '';

const call = (url: string, auth: string, payload: unknown) =>
  app
    .getHttpAdapter()
    .getInstance()
    .inject({ method: 'POST', url, payload: payload as object, headers: { authorization: auth } });
const access = async (userId: string, pin = PIN.Sari) => {
  const res = await call('/api/auth/pin', `Device ${k1}`, { userId, pin });
  expect(res.statusCode).toBe(200);
  return PinLoginResponseSchema.parse(res.json()).accessToken;
};
const unlock = (token: string, userId: string) =>
  call(`/api/iam/users/${userId}/pin-unlock`, `Bearer ${token}`, { reason: 'lupa PIN' });
const outcome = (res: { statusCode: number; json(): unknown }) =>
  res.statusCode === 200
    ? '200'
    : `${String(res.statusCode)} ${ApiErrorSchema.parse(res.json()).code}`;
const block = (id: string) =>
  admin.query(
    `update iam."user" set pin_blocked_at = now(), pin_consecutive_failures = 10 where id = $1`,
    [id],
  );
const isBlocked = async (id: string) =>
  (
    await admin.query<{ b: boolean }>(
      `select pin_blocked_at is not null as b from iam."user" where id = $1`,
      [id],
    )
  ).rows[0]?.b;
async function unlockAudits(entityId: string) {
  const { rows } = await admin.query<{
    result: string;
    actor_user_id: string | null;
    reason: string | null;
    before: Record<string, unknown> | null;
    after: Record<string, unknown> | null;
  }>(
    `select result, actor_user_id, reason, before, after from platform.audit_log
      where action = 'auth.pin_unlocked' and entity_id = $1 order by occurred_at, id`,
    [entityId],
  );
  return rows;
}

async function addRole(code: string, permissions: string[]): Promise<string> {
  const id = uuidv7();
  await admin.query(
    `insert into iam.role (id, tenant_id, code, name, is_system) values ($1, $2, $3, $3, false)`,
    [id, I.tenant.A, code],
  );
  for (const p of permissions) {
    await admin.query(
      `insert into iam.role_permission (id, tenant_id, role_id, permission) values ($1, $2, $3, $4)`,
      [uuidv7(), I.tenant.A, id, p],
    );
  }
  return id;
}
async function addStaff(id: string, name: string, assignments: [string, string | null][]) {
  await admin.query(
    `insert into iam."user" (id, tenant_id, display_name, pin_hash, status)
     select $1, $2, $3, pin_hash, 'active' from iam."user" where id = $4`,
    [id, I.tenant.A, name, I.user.Sari],
  );
  for (const [roleId, outletId] of assignments) {
    await admin.query(
      `insert into iam.user_outlet_role (id, tenant_id, user_id, role_id, outlet_id) values ($1, $2, $3, $4, $5)`,
      [uuidv7(), I.tenant.A, id, roleId, outletId],
    );
  }
}

beforeAll(async () => {
  h = await startHarness({ seed: false });
  app = await createApp(appModule(testConfig(h.db.url('app'))), { corsOrigins: [], logger: false });
  await seedIam(h, h.tenantDb);
  admin = await h.db.connect('admin');
  const devices = e1SeedDevices();
  const lines = await deviceTokenLines(app.get(TokenService), devices);
  k1 = lines[devices.findIndex((d) => d.deviceId === I.device.A_SNP_K1)]?.split('\t')[1] ?? '';

  const { rows } = await admin.query<{ id: string; code: string }>(
    `select id, code from iam.role where tenant_id = $1 and is_system`,
    [I.tenant.A],
  );
  const sys = (code: string) => rows.find((r) => r.code === code)?.id ?? '';
  kasirRole = sys('kasir');
  const supervisor = await addRole('supervisor', ['iam.pin.unlock', 'pos.order.create']);
  const keuangan = await addRole('keuangan', ['report.sales.view']);
  await addStaff(X.Maya, 'Maya', [[sys('manager'), I.outlet.A_SNP]]);
  await addStaff(X.Mira, 'Mira', [[sys('manager'), I.outlet.A_SNP]]);
  await addStaff(X.Oki, 'Oki', [[sys('owner'), null]]);
  await addStaff(X.Sup, 'Sup', [[supervisor, I.outlet.A_SNP]]);
  await addStaff(X.Keu, 'Keu', [[keuangan, I.outlet.A_SNP]]);
  await addStaff(X.Tari, 'Tari', [
    [sys('kasir'), I.outlet.A_SNP],
    [sys('owner'), null],
  ]);
  await addStaff(X.Kiki, 'Kiki', [[sys('kasir'), I.outlet.A_SNP]]);
});
afterAll(async () => {
  await admin.end();
  await app.close();
  await h.stop();
});
beforeEach(async () => {
  await admin.query(
    `update iam."user" set pin_failed_count = 0, pin_locked_until = null, pin_consecutive_failures = 0,
       pin_blocked_at = null`,
  );
  await admin.query('delete from iam.pin_device_throttle');
});

describe('pin-unlock.hierarchy', () => {
  it('Manager → Owner: 403 ROLE_HIERARCHY, Owner tetap diblokir, audit rejected (aktor Maya, alasan, kode)', async () => {
    await block(I.user.Rina);
    const maya = await access(X.Maya);
    expect(outcome(await unlock(maya, I.user.Rina))).toBe('403 ROLE_HIERARCHY');
    expect(await isBlocked(I.user.Rina)).toBe(true);
    const rows = await unlockAudits(I.user.Rina);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      result: 'rejected',
      actor_user_id: X.Maya,
      reason: 'lupa PIN',
      before: { pinStatus: 'blocked' },
      after: {
        pinStatus: 'blocked',
        rejectCode: 'ROLE_HIERARCHY',
        ownerOnly: true,
        targetRoles: ['owner'],
      },
    });
  });

  it('Owner tidak terkunci tetap 403 (penolakan tidak membocorkan status PIN); Kasir-di-sini-Owner-di-semua → 403', async () => {
    const maya = await access(X.Maya);
    expect(outcome(await unlock(maya, I.user.Rina))).toBe('403 ROLE_HIERARCHY');
    await block(X.Tari);
    expect(outcome(await unlock(maya, X.Tari))).toBe('403 ROLE_HIERARCHY');
    expect(await isBlocked(X.Tari)).toBe(true);
    expect((await unlockAudits(X.Tari))[0]?.after).toMatchObject({
      ownerOnly: true,
      targetRoles: ['kasir', 'owner'],
    });
  });

  it('Manager → Kasir, Manager → kustom ⊆ → 200 dan dibuka', async () => {
    const maya = await access(X.Maya);
    for (const target of [I.user.Sari, X.Sup]) {
      await block(target);
      expect(outcome(await unlock(maya, target))).toBe('200');
      expect(await isBlocked(target)).toBe(false);
      expect((await unlockAudits(target)).at(-1)).toMatchObject({
        result: 'ok',
        actor_user_id: X.Maya,
      });
    }
  });

  it('Manager → Manager (setara) → 403 ROLE_HIERARCHY, tetap diblokir, audit `outranked`', async () => {
    await block(X.Mira);
    const maya = await access(X.Maya);
    expect(outcome(await unlock(maya, X.Mira))).toBe('403 ROLE_HIERARCHY');
    expect(await isBlocked(X.Mira)).toBe(true);
    expect((await unlockAudits(X.Mira)).at(-1)).toMatchObject({
      result: 'rejected',
      actor_user_id: X.Maya,
      after: {
        rejectCode: 'ROLE_HIERARCHY',
        ownerOnly: false,
        outranked: ['manager'],
        targetRoles: ['manager'],
        missingPermissions: [],
      },
    });
  });

  it('Kasir → Kasir/Barista: tanpa izin 403 FORBIDDEN; walau diberi `iam.pin.unlock` tetap 403 ROLE_HIERARCHY', async () => {
    await block(X.Kiki);
    await block(I.user.Bima);
    const sari = await access(I.user.Sari);
    expect(outcome(await unlock(sari, X.Kiki))).toBe('403 FORBIDDEN');
    const grant = uuidv7();
    await admin.query(
      `insert into iam.role_permission (id, tenant_id, role_id, permission) values ($1, $2, $3, 'iam.pin.unlock')`,
      [grant, I.tenant.A, kasirRole],
    );
    try {
      for (const target of [X.Kiki, I.user.Bima]) {
        expect(outcome(await unlock(sari, target))).toBe('403 ROLE_HIERARCHY');
        expect(await isBlocked(target)).toBe(true);
      }
      expect((await unlockAudits(I.user.Bima)).at(-1)?.after).toMatchObject({
        outranked: ['barista'],
        targetRoles: ['barista'],
      });
    } finally {
      await admin.query('delete from iam.role_permission where id = $1', [grant]);
    }
  });

  it('Owner → Manager dan Owner → Owner (setara) → 200', async () => {
    const rina = await access(I.user.Rina, PIN.Rina);
    for (const target of [X.Maya, X.Oki, X.Keu]) {
      await block(target);
      expect(outcome(await unlock(rina, target))).toBe('200');
      expect(await isBlocked(target)).toBe(false);
    }
  });

  it('peran kustom: izin target di luar izin pembuka → 403 dengan izin yang kurang di audit', async () => {
    const maya = await access(X.Maya);
    await block(X.Keu);
    expect(outcome(await unlock(maya, X.Keu))).toBe('403 ROLE_HIERARCHY');
    expect((await unlockAudits(X.Keu)).at(-1)?.after).toMatchObject({
      ownerOnly: false,
      targetRoles: ['keuangan'],
      missingPermissions: ['report.sales.view'],
    });
    const sup = await access(X.Sup);
    for (const target of [I.user.Sari, X.Maya]) {
      await block(target);
      expect(outcome(await unlock(sup, target))).toBe('403 ROLE_HIERARCHY');
      expect(await isBlocked(target)).toBe(true);
    }
    expect((await unlockAudits(I.user.Sari)).at(-1)?.after).toMatchObject({
      missingPermissions: ['pos.payment.cash', 'shift.open'],
    });
  });

  it('isolasi tenant: Manager A → Owner/Kasir B → 404 NOT_FOUND, tanpa audit, B tetap diblokir', async () => {
    await admin.query(`update iam."user" set pin_blocked_at = now() where id = any($1)`, [
      [I.userB.Andi, I.userB.Dewi],
    ]);
    const maya = await access(X.Maya);
    for (const target of [I.userB.Andi, I.userB.Dewi]) {
      expect(outcome(await unlock(maya, target))).toBe('404 NOT_FOUND');
      expect(await isBlocked(target)).toBe(true);
      const { rows } = await admin.query(
        `select 1 from platform.audit_log where entity_id = $1 or (tenant_id = $2 and action = 'auth.pin_unlocked')`,
        [target, I.tenant.B],
      );
      expect(rows).toHaveLength(0);
    }
  });

  it('karakter kontrol (NUL/ESC-POS/C0/DEL/C1) & baris baru di reason buka kunci PIN → 400 VALIDATION tanpa log galat (QA-POS006-01)', async () => {
    await block(I.user.Sari);
    const auditsBefore = (await unlockAudits(I.user.Sari)).length;
    const maya = await access(X.Maya);
    const errSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const NUL = String.fromCharCode(0x00);
    const BEL = String.fromCharCode(0x07);
    const BS = String.fromCharCode(0x08);
    const ESC = String.fromCharCode(0x1b);
    const GS = String.fromCharCode(0x1d);
    const DEL = String.fromCharCode(0x7f);

    try {
      for (const reason of [
        `lupa${NUL}PIN`,
        `${NUL}${NUL}${NUL}`,
        `lupa${ESC}p\x01\x19\xfa`,
        `lupa${GS}V\x01`,
        `${ESC}@lupa PIN`,
        `lupa${BEL}${BS}${DEL}PIN`,
        'lupa\u009b31mPIN',
        'lupa\tPIN',
        'lupa\nPIN',
        'lupa\rPIN',
        'lupa\u2028PIN',
        'lupa\u2029PIN',
        'lupa\u0085PIN',
      ]) {
        const res = await call(`/api/iam/users/${I.user.Sari}/pin-unlock`, `Bearer ${maya}`, {
          reason,
        });
        expect([reason, outcome(res)]).toEqual([reason, '400 VALIDATION']);
        expect(res.body).not.toContain(NUL);
      }
      expect(errSpy).not.toHaveBeenCalled();
    } finally {
      errSpy.mockRestore();
    }
    expect(await isBlocked(I.user.Sari)).toBe(true);
    expect(await unlockAudits(I.user.Sari)).toHaveLength(auditsBefore);
  });
});
