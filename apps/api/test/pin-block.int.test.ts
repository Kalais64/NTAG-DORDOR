// CORE_IAM-002 AC1–AC4 lewat HTTP (Fastify inject) di Postgres asli (role app, RLS), jam palsu: blokir gagal beruntun,
// buka kunci oleh pemegang `iam.pin.unlock`, throttle per perangkat, isolasi tenant.
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  ApiErrorSchema,
  PinLoginResponseSchema,
  PinUnlockResponseSchema,
  StaffListResponseSchema,
} from '@seduhin/contracts';
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { appModule } from '../src/app.module.js';
import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { TokenService } from '../src/platform/auth/index.js';
import { createApp } from '../src/platform/http/create-app.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import { deviceTokenLines } from '../src/seed/device-tokens.js';
import { e1SeedDevices } from '../src/seed/e1.js';
import { testConfig } from './auth-support.js';
import { seedIam } from './iam-support.js';
import { startHarness } from './support.js';
import type { Harness } from './support.js';

const I = E1_IDS;
const MIN = 60_000;
const PIN = { Rina: '900001', Sari: '111111', Bima: '222222', Andi: '900002' };
const WRONG = '000000';
const clock = {
  t: new Date('2026-12-04T02:00:00.000Z'),
  now() {
    return this.t;
  },
};
const advance = (ms: number) => {
  clock.t = new Date(clock.t.getTime() + ms);
};

let h: Harness;
let app: NestFastifyApplication;
let admin: pg.Client;
const dev: Record<string, string> = {};

const call = (method: 'GET' | 'POST', url: string, auth: string, payload?: unknown) =>
  app
    .getHttpAdapter()
    .getInstance()
    .inject({
      method,
      url,
      payload: payload as object | undefined,
      headers: { authorization: auth },
    });
const login = (device: string, userId: string, pin: string) =>
  call('POST', '/api/auth/pin', `Device ${dev[device] ?? ''}`, { userId, pin });
const access = async (device: string, userId: string, pin: string) => {
  const res = await login(device, userId, pin);
  expect(res.statusCode).toBe(200);
  return PinLoginResponseSchema.parse(res.json()).accessToken;
};
const unlock = (token: string, userId: string, payload: unknown = { reason: 'lupa PIN' }) =>
  call('POST', `/api/iam/users/${userId}/pin-unlock`, `Bearer ${token}`, payload);
const err = (res: { json(): unknown }) => ApiErrorSchema.parse(res.json());
const attemptsLeft = (res: { json(): unknown }) => {
  const e = err(res);
  return e.code === 'INVALID_CREDENTIALS' ? e.details.attemptsLeft : e.code;
};

interface PinRow {
  failed: number;
  consecutive: number;
  locked: Date | null;
  blocked: Date | null;
}
async function pinRow(id: string): Promise<PinRow | undefined> {
  const { rows } = await admin.query<PinRow>(
    `select pin_failed_count as failed, pin_consecutive_failures as consecutive, pin_locked_until as locked,
            pin_blocked_at as blocked from iam."user" where id = $1`,
    [id],
  );
  return rows[0];
}
async function audits(action: string, entityId: string) {
  const { rows } = await admin.query<{
    actor_user_id: string | null;
    actor_device_id: string | null;
    outlet_id: string | null;
    reason: string | null;
    before: Record<string, unknown> | null;
    after: Record<string, unknown> | null;
  }>(
    `select actor_user_id, actor_device_id, outlet_id, reason, before, after from platform.audit_log
      where action = $1 and entity_id = $2 order by occurred_at, id`,
    [action, entityId],
  );
  return rows;
}
/** `auth.pin_device_throttled`: pelaku = perangkat (`actor_device_id`), entity = baris `iam.pin_device_throttle`. */
async function throttleAudits(deviceId: string) {
  const { rows } = await admin.query<{
    entity_type: string;
    entity_id: string;
    actor_device_id: string | null;
    after: Record<string, unknown> | null;
  }>(
    `select entity_type, entity_id, actor_device_id, after from platform.audit_log
      where action = 'auth.pin_device_throttled' and actor_device_id = $1 order by occurred_at, id`,
    [deviceId],
  );
  return rows;
}
async function throttleRowId(deviceId: string) {
  const { rows } = await admin.query<{ id: string }>(
    'select id from iam.pin_device_throttle where device_id = $1',
    [deviceId],
  );
  return rows[0]?.id;
}
async function setSetting(key: string, value: number | null) {
  await admin.query('delete from platform.platform_setting where key = $1', [key]);
  if (value !== null) {
    await admin.query('insert into platform.platform_setting (key, value) values ($1, $2)', [
      key,
      JSON.stringify(value),
    ]);
  }
  advance(2 * MIN); // cache setelan ≤60 dtk
}
/** Status bersih per test: kolom PIN nol, throttle kosong, jam maju melewati jendela lama. */
async function reset() {
  advance(MIN * 60 * 24);
  await admin.query(
    `update iam."user" set pin_failed_count = 0, pin_locked_until = null, pin_consecutive_failures = 0,
       pin_blocked_at = null`,
  );
  await admin.query('delete from iam.pin_device_throttle');
}

beforeAll(async () => {
  h = await startHarness({ seed: false });
  app = await createApp(appModule(testConfig(h.db.url('app')), { clock }), {
    corsOrigins: [],
    logger: false,
  });
  await seedIam(h, h.tenantDb);
  admin = await h.db.connect('admin');
  const devices = e1SeedDevices();
  const lines = await deviceTokenLines(app.get(TokenService), devices);
  const byId = new Map(devices.map((d, i) => [d.deviceId, lines[i]?.split('\t')[1] ?? '']));
  dev.K1 = byId.get(I.device.A_SNP_K1) ?? '';
  dev.K2 = byId.get(I.device.A_SNP_K2) ?? '';
  dev.B1 = byId.get(I.deviceB.B_SNP_K1) ?? '';
});
afterAll(async () => {
  await admin.end();
  await app.close();
  await h.stop();
});
beforeEach(reset);

describe('AC1 pin-block.consecutive (jam palsu)', () => {
  it('5 salah → 423 PIN_LOCKED; t+15m 4 salah → sisa 4,3,2,1; ke-10 → 423 PIN_BLOCKED + 1 audit; PIN benar sehari kemudian → 423', async () => {
    const first: (number | string)[] = [];
    for (let i = 0; i < 4; i++) first.push(attemptsLeft(await login('K1', I.user.Sari, WRONG)));
    expect(first).toEqual([4, 3, 2, 1]);
    const fifth = await login('K1', I.user.Sari, WRONG);
    expect([fifth.statusCode, err(fifth).code]).toEqual([423, 'PIN_LOCKED']);
    expect((await pinRow(I.user.Sari))?.consecutive).toBe(5); // kunci sementara tidak mereset hitungan beruntun

    advance(15 * MIN);
    const second: (number | string)[] = [];
    for (let i = 0; i < 4; i++) second.push(attemptsLeft(await login('K1', I.user.Sari, WRONG)));
    expect(second).toEqual([4, 3, 2, 1]);
    const tenth = await login('K1', I.user.Sari, WRONG);
    expect([tenth.statusCode, err(tenth).code]).toEqual([423, 'PIN_BLOCKED']);
    expect(err(tenth)).not.toHaveProperty('details');
    const row = await pinRow(I.user.Sari);
    expect(row?.blocked?.getTime()).toBe(clock.t.getTime());
    expect(row?.locked && row.locked > clock.t).toBeFalsy(); // blokir menang atas kunci
    const blockedAudits = await audits('auth.pin_blocked', I.user.Sari);
    expect(blockedAudits).toHaveLength(1);
    expect(blockedAudits[0]).toMatchObject({
      actor_device_id: I.device.A_SNP_K1,
      outlet_id: I.outlet.A_SNP,
      after: { maxConsecutiveFailures: 10 },
    });

    advance(24 * 60 * MIN);
    const right = await login('K1', I.user.Sari, PIN.Sari);
    expect([right.statusCode, err(right).code]).toEqual([423, 'PIN_BLOCKED']);
    expect((await pinRow(I.user.Sari))?.consecutive).toBe(10); // tanpa verifikasi, tanpa menghitung
    const list = StaffListResponseSchema.parse(
      (await call('GET', '/api/pos/staff', `Device ${dev.K1 ?? ''}`)).json(),
    );
    expect(list.staff.find((s) => s.id === I.user.Sari)).toEqual({
      id: I.user.Sari,
      displayName: 'Sari',
      pinStatus: 'blocked',
    });
  });

  it('login sukses setelah 7 gagal → hitungan beruntun 0; login sukses staf lain tidak mereset', async () => {
    for (let i = 0; i < 5; i++) await login('K1', I.user.Sari, WRONG);
    const lockedUntil = (await pinRow(I.user.Sari))?.locked;
    const list = StaffListResponseSchema.parse(
      (await call('GET', '/api/pos/staff', `Device ${dev.K1 ?? ''}`)).json(),
    );
    expect(list.staff.find((s) => s.id === I.user.Sari)).toMatchObject({
      pinStatus: 'locked',
      lockedUntil: lockedUntil?.toISOString(),
    });
    advance(15 * MIN);
    for (let i = 0; i < 2; i++) await login('K1', I.user.Sari, WRONG);
    await access('K1', I.user.Bima, PIN.Bima);
    expect((await pinRow(I.user.Sari))?.consecutive).toBe(7);
    await access('K1', I.user.Sari, PIN.Sari);
    expect(await pinRow(I.user.Sari)).toMatchObject({ failed: 0, consecutive: 0, blocked: null });
  });

  it('10 percobaan salah paralel saat hitungan 8 → blokir tepat sekali, satu audit', async () => {
    const before = (await audits('auth.pin_blocked', I.user.Sari)).length;
    await admin.query(`update iam."user" set pin_consecutive_failures = 8 where id = $1`, [
      I.user.Sari,
    ]);
    const res = await Promise.all(
      Array.from({ length: 10 }, () => login('K1', I.user.Sari, WRONG)),
    );
    const outcomes = res.map((r) => `${String(r.statusCode)} ${err(r).code}`).sort();
    expect(outcomes).toEqual([
      '401 INVALID_CREDENTIALS',
      ...Array.from({ length: 9 }, () => '423 PIN_BLOCKED'),
    ]);
    expect(await audits('auth.pin_blocked', I.user.Sari)).toHaveLength(before + 1);
    expect((await pinRow(I.user.Sari))?.consecutive).toBe(10);
  });
});

describe('AC2 pin-unlock.manager', () => {
  const block = (id: string) =>
    admin.query(
      `update iam."user" set pin_blocked_at = $2, pin_consecutive_failures = 10, pin_failed_count = 2
        where id = $1`,
      [id, clock.t],
    );

  it('Rina (Owner) membuka Sari yang diblokir → 200, empat kolom kosong, audit; Sari login → 200', async () => {
    await block(I.user.Sari);
    const rina = await access('K1', I.user.Rina, PIN.Rina);
    const res = await unlock(rina, I.user.Sari, { reason: '  Sari lupa PIN  ' });
    expect(res.statusCode).toBe(200);
    expect(PinUnlockResponseSchema.parse(res.json())).toEqual({
      userId: I.user.Sari,
      pinStatus: 'normal',
    });
    expect(await pinRow(I.user.Sari)).toEqual({
      failed: 0,
      consecutive: 0,
      locked: null,
      blocked: null,
    });
    const rows = await audits('auth.pin_unlocked', I.user.Sari);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actor_user_id: I.user.Rina,
      actor_device_id: I.device.A_SNP_K1,
      outlet_id: I.outlet.A_SNP,
      reason: 'Sari lupa PIN',
      before: { pinStatus: 'blocked', consecutiveFailures: 10, failedCount: 2 },
      after: { pinStatus: 'normal' },
    });
    await access('K1', I.user.Sari, PIN.Sari);
  });

  it('kunci sementara juga dibuka (before: locked)', async () => {
    for (let i = 0; i < 5; i++) await login('K1', I.user.Bima, WRONG);
    const rina = await access('K1', I.user.Rina, PIN.Rina);
    expect((await unlock(rina, I.user.Bima)).statusCode).toBe(200);
    expect((await pinRow(I.user.Bima))?.locked).toBeNull();
    const rows = await audits('auth.pin_unlocked', I.user.Bima);
    expect(rows.at(-1)?.before).toMatchObject({ pinStatus: 'locked', consecutiveFailures: 5 });
  });

  it('tanpa izin / diri sendiri → 403 FORBIDDEN; staf outlet lain → 403 USER_NOT_IN_OUTLET; tanpa reason → 400', async () => {
    await block(I.user.Bima);
    await block(I.user.Joko);
    const sari = await access('K1', I.user.Sari, PIN.Sari);
    const rina = await access('K1', I.user.Rina, PIN.Rina);
    const cases: [Awaited<ReturnType<typeof unlock>>, number, string][] = [
      [await unlock(sari, I.user.Bima), 403, 'FORBIDDEN'],
      [await unlock(rina, I.user.Rina), 403, 'FORBIDDEN'],
      [await unlock(rina, I.user.Joko), 403, 'USER_NOT_IN_OUTLET'],
      [await unlock(rina, I.user.Bima, {}), 400, 'VALIDATION'],
      [await unlock(rina, I.user.Bima, { reason: 'ok' }), 400, 'VALIDATION'],
      [
        await unlock(rina, I.user.Bima, { reason: 'lupa', tenantId: I.tenant.B }),
        400,
        'VALIDATION',
      ],
      [await unlock(rina, 'bukan-uuid'), 404, 'NOT_FOUND'],
      [await unlock(rina, uuidv7()), 404, 'NOT_FOUND'],
    ];
    for (const [res, status, code] of cases)
      expect([res.statusCode, err(res).code]).toEqual([status, code]);
    // Token perangkat (tanpa user) tidak pernah boleh membuka.
    const viaDevice = await call(
      'POST',
      `/api/iam/users/${I.user.Bima}/pin-unlock`,
      `Device ${dev.K1 ?? ''}`,
      { reason: 'lupa PIN' },
    );
    expect(viaDevice.statusCode).toBe(401);
    expect((await pinRow(I.user.Bima))?.blocked).not.toBeNull();
    expect((await pinRow(I.user.Joko))?.blocked).not.toBeNull();
    expect(await audits('auth.pin_unlocked', I.user.Joko)).toHaveLength(0);
  });

  it('target tidak terkunci → 200 tanpa perubahan & tanpa audit', async () => {
    await login('K1', I.user.Bima, WRONG);
    const before = await audits('auth.pin_unlocked', I.user.Bima);
    const rina = await access('K1', I.user.Rina, PIN.Rina);
    const res = await unlock(rina, I.user.Bima);
    expect([res.statusCode, PinUnlockResponseSchema.parse(res.json()).pinStatus]).toEqual([
      200,
      'normal',
    ]);
    expect(await pinRow(I.user.Bima)).toMatchObject({ failed: 1, consecutive: 1 });
    expect(await audits('auth.pin_unlocked', I.user.Bima)).toEqual(before);
  });
});

describe('AC3 pin-throttle.device (jam palsu)', () => {
  it('batas 10: 10 gagal di K1 (Sari 4, Bima 4, acak 2) → ke-11 (PIN benar Rina) 429 + Retry-After; K2 normal; pulih pada retryAt', async () => {
    await setSetting('auth.pin_device_max_failures', 10);
    try {
      const seq = [
        ...Array.from({ length: 4 }, () => I.user.Sari),
        ...Array.from({ length: 4 }, () => I.user.Bima),
        uuidv7(),
        uuidv7(),
      ];
      const statuses: number[] = [];
      for (const id of seq) statuses.push((await login('K1', id, WRONG)).statusCode);
      expect(statuses).toEqual(Array.from({ length: 10 }, () => 401)); // ke-10 tetap mendapat hasilnya sendiri
      const retryAt = new Date(clock.t.getTime() + 15 * MIN);

      advance(60_000);
      const sariBefore = await pinRow(I.user.Sari);
      for (const [id, pin] of [
        [I.user.Rina, PIN.Rina],
        [I.user.Sari, WRONG],
      ] as const) {
        const res = await login('K1', id, pin);
        expect(res.statusCode).toBe(429);
        const e = err(res);
        expect(e.code === 'RATE_LIMITED' && e.details.retryAt).toBe(retryAt.toISOString());
        expect(res.headers['retry-after']).toBe(String(14 * 60));
      }
      expect(await pinRow(I.user.Sari)).toEqual(sariBefore);
      const throttled = await throttleAudits(I.device.A_SNP_K1);
      expect(throttled).toHaveLength(1);
      expect(throttled[0]).toMatchObject({
        entity_type: 'iam.pin_device_throttle',
        entity_id: await throttleRowId(I.device.A_SNP_K1),
        actor_device_id: I.device.A_SNP_K1,
        after: { failedCount: 10, blockedUntil: retryAt.toISOString() },
      });
      expect(throttled[0]?.entity_id).toEqual(expect.any(String));

      await access('K2', I.user.Rina, PIN.Rina);
      advance(retryAt.getTime() - clock.t.getTime());
      await access('K1', I.user.Rina, PIN.Rina);
      expect(await throttleAudits(I.device.A_SNP_K1)).toHaveLength(1);
    } finally {
      await setSetting('auth.pin_device_max_failures', null);
    }
  });

  it('15 gagal paralel (batas 10) → tunda tepat sekali, satu audit; percobaan berikutnya 429', async () => {
    await setSetting('auth.pin_device_max_failures', 10);
    try {
      const before = (await throttleAudits(I.device.A_SNP_K1)).length;
      const res = await Promise.all(Array.from({ length: 15 }, () => login('K1', uuidv7(), WRONG)));
      const codes = res.map((r) => err(r).code);
      expect(codes.filter((c) => c === 'INVALID_CREDENTIALS').length).toBeGreaterThanOrEqual(10);
      expect(codes.every((c) => c === 'INVALID_CREDENTIALS' || c === 'RATE_LIMITED')).toBe(true);
      expect(await throttleAudits(I.device.A_SNP_K1)).toHaveLength(before + 1);
      expect((await login('K1', I.user.Rina, PIN.Rina)).statusCode).toBe(429);
    } finally {
      await setSetting('auth.pin_device_max_failures', null);
    }
  });

  it('jendela tetap: gagal di luar jendela auth.pin_lock_minutes tidak dijumlah', async () => {
    await setSetting('auth.pin_device_max_failures', 10);
    try {
      for (let i = 0; i < 9; i++) await login('K1', uuidv7(), WRONG);
      advance(15 * MIN);
      for (let i = 0; i < 9; i++) expect((await login('K1', uuidv7(), WRONG)).statusCode).toBe(401);
      await access('K1', I.user.Rina, PIN.Rina);
    } finally {
      await setSetting('auth.pin_device_max_failures', null);
    }
  });
});

describe('AC4 pin-block.tenant-isolation', () => {
  it('Rina (A) membuka Dewi (B) → 404, Dewi tetap diblokir; userId Dewi di perangkat A → 401, throttle hanya milik A', async () => {
    await admin.query(
      `update iam."user" set pin_blocked_at = $2, pin_consecutive_failures = 10 where id = $1`,
      [I.userB.Dewi, clock.t],
    );
    const rina = await access('K1', I.user.Rina, PIN.Rina);
    const res = await unlock(rina, I.userB.Dewi);
    expect([res.statusCode, err(res).code]).toEqual([404, 'NOT_FOUND']);
    expect((await pinRow(I.userB.Dewi))?.blocked).not.toBeNull();

    const login401 = await login('K1', I.userB.Dewi, PIN.Sari);
    expect([login401.statusCode, err(login401).code]).toEqual([401, 'INVALID_CREDENTIALS']);
    expect(await pinRow(I.userB.Dewi)).toMatchObject({ consecutive: 10, blocked: clock.t });
    await login('B1', I.userB.Andi, WRONG); // throttle B
    const { rows } = await admin.query<{
      device_id: string;
      tenant_id: string;
      failed_count: number;
    }>(
      'select device_id, tenant_id, failed_count from iam.pin_device_throttle order by tenant_id = $1 desc',
      [I.tenant.A],
    );
    expect(rows).toEqual([
      { device_id: I.device.A_SNP_K1, tenant_id: I.tenant.A, failed_count: 1 },
      { device_id: I.deviceB.B_SNP_K1, tenant_id: I.tenant.B, failed_count: 1 },
    ]);
    const seenByA = await h.tenantDb.withTenant(forSeed(I.tenant.A), (tx) =>
      tx.execute<{ tenant_id: string }>(sql`select tenant_id from iam.pin_device_throttle`),
    );
    expect(seenByA.rows).toEqual([{ tenant_id: I.tenant.A }]);
  });

  it('iam.pin_device_throttle: RLS + FORCE, app hanya SELECT/INSERT/UPDATE', async () => {
    const { rows } = await admin.query<{ rls: boolean; force: boolean }>(
      `select relrowsecurity as rls, relforcerowsecurity as force from pg_class
        where oid = 'iam.pin_device_throttle'::regclass`,
    );
    expect(rows).toEqual([{ rls: true, force: true }]);
    const privs = await admin.query<{ p: string }>(
      `select p from unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
        where has_table_privilege('app', 'iam.pin_device_throttle', p) order by 1`,
    );
    expect(privs.rows.map((r) => r.p)).toEqual(['INSERT', 'SELECT', 'UPDATE']);
  });
});

describe('regresi QA CORE_IAM-002 (docs/qa/SEC-IAM002-PIN.md)', () => {
  it('[QA-I002-01] UUID path huruf besar: buka PIN sendiri → 403 tanpa perubahan/audit; staf lain → userId & audit lowercase', async () => {
    const rina = await access('K1', I.user.Rina, PIN.Rina);
    await admin.query(
      `update iam."user" set pin_blocked_at = $2, pin_consecutive_failures = 10 where id in ($1, $3)`,
      [I.user.Rina, clock.t, I.user.Sari],
    );
    for (const id of [I.user.Rina.toUpperCase(), I.user.Rina]) {
      const res = await unlock(rina, id);
      expect(res.statusCode).toBe(403);
      expect(err(res).code).toBe('FORBIDDEN');
    }
    expect((await pinRow(I.user.Rina))?.blocked).toEqual(clock.t);
    const { rows: selfAudit } = await admin.query(
      `select 1 from platform.audit_log where action = 'auth.pin_unlocked' and lower(entity_id) = $1`,
      [I.user.Rina],
    );
    expect(selfAudit).toHaveLength(0);

    const sariBefore = (await audits('auth.pin_unlocked', I.user.Sari)).length;
    const res = await unlock(rina, I.user.Sari.toUpperCase());
    expect(res.statusCode).toBe(200);
    expect(PinUnlockResponseSchema.parse(res.json()).userId).toBe(I.user.Sari);
    expect(await audits('auth.pin_unlocked', I.user.Sari)).toHaveLength(sariBefore + 1);
  });

  it('[QA-I002-02] staf aktif tanpa pin_hash = staf tak dikenal: 401 byte-identik, hitungan PIN tetap 0, throttle naik', async () => {
    const { rows } = await admin.query<{ id: string; h: string }>(
      'select id, pin_hash as h from iam."user" where id in ($1, $2)',
      [I.user.Bima, I.user.Joko],
    );
    await admin.query(`update iam."user" set pin_hash = null where id in ($1, $2)`, [
      I.user.Bima,
      I.user.Joko,
    ]);
    try {
      const unknown = await login('K1', uuidv7(), WRONG);
      expect([unknown.statusCode, err(unknown).code]).toEqual([401, 'INVALID_CREDENTIALS']);
      // Bima (ditugaskan di A·SNP) dan Joko (outlet lain, tanpa PIN) tidak boleh dibedakan dari UUID acak.
      for (let i = 0; i < 6; i++) {
        for (const id of [I.user.Bima, I.user.Joko]) {
          const res = await login('K1', id, WRONG);
          expect([res.statusCode, res.body]).toEqual([401, unknown.body]);
        }
      }
      for (const id of [I.user.Bima, I.user.Joko])
        expect(await pinRow(id)).toEqual({
          failed: 0,
          consecutive: 0,
          locked: null,
          blocked: null,
        });
      const { rows: t } = await admin.query<{ n: number }>(
        'select failed_count as n from iam.pin_device_throttle where device_id = $1',
        [I.device.A_SNP_K1],
      );
      expect(t).toEqual([{ n: 13 }]);
    } finally {
      for (const r of rows)
        await admin.query(`update iam."user" set pin_hash = $2 where id = $1`, [r.id, r.h]);
    }
  });

  it('[QA-I002-03] batas perangkat diturunkan di tengah jendela (failed_count > batas, blocked_until null) → gagal berikutnya menunda, 1 audit', async () => {
    await setSetting('auth.pin_device_max_failures', 10);
    try {
      await admin.query(
        `insert into iam.pin_device_throttle (id, tenant_id, outlet_id, device_id, window_started_at, failed_count)
         values ($1, $2, $3, $4, $5, 12)`,
        [
          uuidv7(),
          I.tenant.A,
          I.outlet.A_SNP,
          I.device.A_SNP_K1,
          new Date(clock.t.getTime() - MIN),
        ],
      );
      const before = (await throttleAudits(I.device.A_SNP_K1)).length;
      const res = await Promise.all(Array.from({ length: 4 }, () => login('K1', uuidv7(), WRONG)));
      expect(
        res.every((r) => err(r).code === 'INVALID_CREDENTIALS' || err(r).code === 'RATE_LIMITED'),
      ).toBe(true);
      const after = await throttleAudits(I.device.A_SNP_K1);
      expect(after).toHaveLength(before + 1);
      expect(after.at(-1)).toMatchObject({
        entity_type: 'iam.pin_device_throttle',
        entity_id: await throttleRowId(I.device.A_SNP_K1),
        actor_device_id: I.device.A_SNP_K1,
      });
      expect(after.at(-1)?.after).toMatchObject({
        blockedUntil: new Date(clock.t.getTime() + 15 * MIN).toISOString(),
      });
      const next = await login('K1', I.user.Rina, PIN.Rina);
      expect([next.statusCode, err(next).code]).toEqual([429, 'RATE_LIMITED']);
      await access('K2', I.user.Rina, PIN.Rina);
    } finally {
      await setSetting('auth.pin_device_max_failures', null);
    }
  });
});
