// CORE_SHIFT-001 AC1–AC4 lewat HTTP (Fastify inject) di Postgres asli (role app, RLS), jam server palsu.
// Seed: CORE_IAM-001 (tenant, outlet, staf, perangkat) + E1 bagian 2 (outlet_shift_settings A·SNP Rp200.000).
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { ShiftSchema } from '@seduhin/contracts';
import { ApiErrorSchema, ShiftOpenedV1Schema } from '@seduhin/contracts';
import { E1_IDS, E1_SHIFT } from '@seduhin/contracts/fixtures/e1';
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { z } from 'zod';

import { appModule } from '../src/app.module.js';
import { CoreIam } from '../src/modules/core-iam/index.js';
import { CoreShift } from '../src/modules/core-shift/index.js';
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
const clock = {
  t: new Date('2026-12-02T01:00:30Z'),
  now() {
    return this.t;
  },
};
const setClock = (iso: string) => {
  clock.t = new Date(iso);
};

let h: Harness;
let app: NestFastifyApplication;
let admin: pg.Client;
let tokens: TokenService;

interface Who {
  tid: string;
  oid: string;
  did: string;
  sub: string;
}
const A_SNP = { tid: I.tenant.A, oid: I.outlet.A_SNP };
const SARI_K1: Who = { ...A_SNP, did: I.device.A_SNP_K1, sub: I.user.Sari };
const SARI_K2: Who = { ...A_SNP, did: I.device.A_SNP_K2, sub: I.user.Sari };
const BIMA_K1: Who = { ...A_SNP, did: I.device.A_SNP_K1, sub: I.user.Bima };
const JOKO: Who = {
  tid: I.tenant.A,
  oid: I.outlet.A_KMG,
  did: I.device.A_KMG_K1,
  sub: I.user.Joko,
};
const DEWI: Who = {
  tid: I.tenant.B,
  oid: I.outlet.B_SNP,
  did: I.deviceB.B_SNP_K1,
  sub: I.userB.Dewi,
};

type ShiftWire = z.input<typeof ShiftSchema>;
const bearer = async (w: Who) => `Bearer ${(await tokens.signAccess({ ...w, ver: 1 })).token}`;
const inject = async (w: Who, method: 'GET' | 'POST', url: string, payload?: object) =>
  app
    .getHttpAdapter()
    .getInstance()
    .inject({ method, url, payload, headers: { authorization: await bearer(w) } });
const current = (w: Who) => inject(w, 'GET', '/api/shifts/current');
const open = (w: Who, body: object) => inject(w, 'POST', '/api/shifts/open', body);
const err = (res: { json(): unknown }) => ApiErrorSchema.parse(res.json());

/** Tutup semua shift (admin; tutup shift di luar scope) agar perangkat bisa membuka shift baru. */
const closeAll = () =>
  admin.query(`update shift.shift set status = 'closed' where status = 'open'`);
const shiftRows = (id: string) =>
  admin.query<{ opening_float: string; xmin: string; updated_at: Date }>(
    `select opening_float, xmin::text, updated_at from shift.shift where id = $1`,
    [id],
  );
const events = (shiftId: string) =>
  admin.query<{ payload: unknown; outlet_id: string; version: number; xmin: string }>(
    `select payload, outlet_id, version, xmin::text from platform.outbox_event
      where type = 'ShiftOpened' and payload->>'shiftId' = $1`,
    [shiftId],
  );

beforeAll(async () => {
  h = await startHarness({ seed: false });
  app = await createApp(appModule(testConfig(h.db.url('app')), { clock }), {
    corsOrigins: [],
    logger: false,
  });
  await seedIam(h, h.tenantDb);
  await seedE1Part2(h.tenantDb);
  admin = await h.db.connect('admin');
  tokens = app.get(TokenService);
});
afterAll(async () => {
  await admin.end();
  await app.close();
  await h.stop();
});

describe('AC1 open-shift.opening-float', () => {
  it('Sari K1: current null + default Rp200.000 → buka 201 kas awal default; event ShiftOpened di transaksi sama', async () => {
    setClock('2026-12-02T01:00:30Z');
    const before = await current(SARI_K1);
    expect(before.statusCode).toBe(200);
    expect(before.json()).toEqual(E1_SHIFT.currentNone);

    const res = await open(SARI_K1, E1_SHIFT.openRequest);
    expect(res.statusCode).toBe(201);
    const expected = { ...E1_SHIFT.currentOpen.shift, openedAt: '2026-12-02T01:00:30.000Z' };
    expect(res.json()).toEqual(expected);

    const after = await current(SARI_K1);
    expect(after.json()).toEqual({ ...E1_SHIFT.currentOpen, shift: expected });

    const { rows } = await events(I.shift.A_SNP_K1);
    expect(rows).toHaveLength(1);
    const [ev] = rows;
    expect(ev?.version).toBe(1);
    expect(ev?.outlet_id).toBe(I.outlet.A_SNP);
    const payload = ShiftOpenedV1Schema.parse(ev?.payload);
    expect(payload).toMatchObject({
      shiftId: I.shift.A_SNP_K1,
      deviceId: I.device.A_SNP_K1,
      businessDate: '2026-12-02',
      openingFloat: 200_000n,
      openedBy: I.user.Sari,
    });
    // Baris shift dan event ditulis transaksi yang sama (xid pembuat sama).
    const [row] = (await shiftRows(I.shift.A_SNP_K1)).rows;
    expect(ev?.xmin).toBe(row?.xmin);
  });

  it('openingFloat diisi kasir (K2, Rp150.000) → tersimpan 150.000', async () => {
    const id = uuidv7();
    const res = await open(SARI_K2, { id, openingFloat: 150_000 });
    expect(res.statusCode).toBe(201);
    expect(res.json<ShiftWire>().openingFloat).toBe(150_000);
    expect((await shiftRows(id)).rows[0]?.opening_float).toBe('150000');
  });

  it('Joko di A·KMG (setelan default) → default 0, shift dibuka dengan kas awal 0', async () => {
    expect((await current(JOKO)).json()).toEqual({ shift: null, defaultOpeningFloat: 0 });
    const res = await open(JOKO, { id: uuidv7() });
    expect(res.statusCode).toBe(201);
    expect(res.json<ShiftWire>()).toMatchObject({ openingFloat: 0, outletId: I.outlet.A_KMG });
  });

  it('body strict: outletId/businessDate asing atau id bukan UUIDv7 → 400 VALIDATION', async () => {
    for (const body of [
      { id: uuidv7(), outletId: I.outlet.A_SNP },
      { id: uuidv7(), businessDate: '2026-12-01' },
      { id: '0193a2b0-0000-4000-8000-000000000001' },
      { id: uuidv7(), openingFloat: -1 },
    ]) {
      const res = await open(JOKO, body);
      expect(res.statusCode).toBe(400);
      expect(err(res).code).toBe('VALIDATION');
    }
  });
});

describe('AC2 open-shift.business-day', () => {
  beforeEach(closeAll);

  it.each([
    [SARI_K1, '2026-12-02T21:30:00Z', '2026-12-02'], // A·SNP WIB cutoff 05:00, 04:30 lokal
    [SARI_K1, '2026-12-02T22:00:00Z', '2026-12-03'], // 05:00 lokal
    [DEWI, '2026-12-02T20:30:00Z', '2026-12-03'], // B·SNP WITA cutoff 04:00, 04:30 lokal
  ])('%# jam server %s → businessDate %s', async (who, at, date) => {
    setClock(at);
    const res = await open(who, { id: uuidv7() });
    expect(res.statusCode).toBe(201);
    expect(res.json<ShiftWire>()).toMatchObject({
      businessDate: date,
      openedAt: at.replace('Z', '.000Z'),
    });
  });

  it('K1 dan K2 A·SNP membuka bersamaan → satu baris business_day, keduanya 201', async () => {
    setClock('2026-12-05T03:00:00Z');
    const [r1, r2] = await Promise.all([
      open(SARI_K1, { id: uuidv7() }),
      open(SARI_K2, { id: uuidv7() }),
    ]);
    expect([r1.statusCode, r2.statusCode]).toEqual([201, 201]);
    const { rows } = await admin.query<{ id: string }>(
      `select id from shift.business_day where outlet_id = $1 and business_date = '2026-12-05'`,
      [I.outlet.A_SNP],
    );
    expect(rows).toHaveLength(1);
    const days = await admin.query<{ n: number }>(
      `select count(distinct business_day_id)::int as n from shift.shift where id = any($1)`,
      [[r1.json<ShiftWire>().id, r2.json<ShiftWire>().id]],
    );
    expect(days.rows[0]?.n).toBe(1);
  });
});

describe('AC3 open-shift.one-per-device', () => {
  const X = uuidv7();
  beforeAll(async () => {
    await closeAll();
    setClock('2026-12-06T03:00:00Z');
  });

  it('K1 buka X → kirim ulang X dengan openingFloat 50.000 → 200 data asli, tanpa baris/event baru', async () => {
    const first = await open(SARI_K1, { id: X });
    expect(first.statusCode).toBe(201);
    expect(first.json<ShiftWire>().openingFloat).toBe(200_000);
    setClock('2026-12-06T03:05:00Z');
    const again = await open(SARI_K1, { id: X, openingFloat: 50_000 });
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual(first.json());
    expect((await shiftRows(X)).rows).toHaveLength(1);
    expect((await events(X)).rows).toHaveLength(1);
  });

  it('K1 kirim ID lain → 409 SHIFT_ALREADY_OPEN {shiftId: X}', async () => {
    const res = await open(SARI_K1, { id: uuidv7() });
    expect(res.statusCode).toBe(409);
    expect(err(res)).toMatchObject({ code: 'SHIFT_ALREADY_OPEN', details: { shiftId: X } });
  });

  it('K2 kirim ID X → 409 ID_UNAVAILABLE tanpa data; K2 dengan ID baru tetap bisa membuka', async () => {
    const res = await open(SARI_K2, { id: X });
    expect(res.statusCode).toBe(409);
    expect(Object.keys(res.json<object>()).sort()).toEqual(['code', 'message']);
    expect(err(res).code).toBe('ID_UNAVAILABLE');
    const own = await open(SARI_K2, { id: uuidv7() });
    expect(own.statusCode).toBe(201);
  });

  it('hari usaha closed → 409 BUSINESS_DAY_CLOSED, tanpa shift', async () => {
    await closeAll();
    await admin.query(
      `update shift.business_day set status = 'closed' where outlet_id = $1 and business_date = '2026-12-06'`,
      [I.outlet.A_SNP],
    );
    const id = uuidv7();
    const res = await open(SARI_K1, { id });
    expect(res.statusCode).toBe(409);
    expect(err(res).code).toBe('BUSINESS_DAY_CLOSED');
    expect((await shiftRows(id)).rows).toHaveLength(0);
  });

  it('UUIDv7 bertimestamp kemarin → openedAt tetap jam server', async () => {
    setClock('2026-12-07T03:00:00Z');
    const id = uuidv7(clock.t.getTime() - 86_400_000);
    const res = await open(SARI_K1, { id });
    expect(res.statusCode).toBe(201);
    expect(res.json<ShiftWire>()).toMatchObject({
      openedAt: '2026-12-07T03:00:00.000Z',
      businessDate: '2026-12-07',
    });
  });
});

describe('AC4 open-shift.tenant-isolation', () => {
  it('Bima (barista, tanpa shift.open) → 403 FORBIDDEN, tanpa shift', async () => {
    await closeAll();
    const id = uuidv7();
    const res = await open(BIMA_K1, { id });
    expect(res.statusCode).toBe(403);
    expect(err(res).code).toBe('FORBIDDEN');
    expect((await shiftRows(id)).rows).toHaveLength(0);
  });

  // CORE_IAM-003: staf nonaktif kini ditolak AuthGuard (401) sebelum cek izin; cek status di facade izin tetap
  // diuji langsung (lapis kedua bila facade dipanggil di luar jalur HTTP).
  it('Joko dinonaktifkan → 401 UNAUTHENTICATED walau access token masih berlaku; hasPermission → false', async () => {
    await closeAll();
    await admin.query(`update iam."user" set status = 'disabled' where id = $1`, [I.user.Joko]);
    try {
      const res = await open(JOKO, { id: uuidv7() });
      expect([res.statusCode, err(res).code]).toEqual([401, 'UNAUTHENTICATED']);
      const { rows } = await admin.query<{ n: number }>(
        `select count(*)::int as n from shift.shift where status = 'open'`,
      );
      expect(rows[0]?.n).toBe(0);
      const can = await h.tenantDb.withTenant(forSeed(I.tenant.A), (tx) =>
        CoreIam.hasPermission(tx, I.user.Joko, I.outlet.A_KMG, 'shift.open'),
      );
      expect(can).toBe(false);
    } finally {
      await admin.query(`update iam."user" set status = 'active' where id = $1`, [I.user.Joko]);
    }
  });

  it('perangkat B tidak melihat shift X milik A; POST {id: X} → 409 ID_UNAVAILABLE tanpa data A, X tidak berubah', async () => {
    await closeAll();
    setClock('2026-12-08T03:00:00Z');
    const X = uuidv7();
    expect((await open(SARI_K1, { id: X })).statusCode).toBe(201);
    const before = (await shiftRows(X)).rows[0];

    const cur = await current(DEWI);
    expect(cur.statusCode).toBe(200);
    expect(cur.json<{ shift: unknown }>().shift).toBeNull();
    expect(cur.body).not.toContain(X);

    const res = await open(DEWI, { id: X, openingFloat: 1 });
    expect(res.statusCode).toBe(409);
    expect(err(res).code).toBe('ID_UNAVAILABLE');
    // QA-E1-02: lintas tenant byte-identik dengan konflik ID di tenant sendiri (perangkat lain) — sebab tidak terbaca.
    const sameTenant = await open(SARI_K2, { id: X });
    expect([sameTenant.statusCode, sameTenant.body]).toEqual([res.statusCode, res.body]);
    for (const leak of [X, I.tenant.A, I.outlet.A_SNP, I.device.A_SNP_K1, I.user.Sari])
      expect(res.body).not.toContain(leak);
    expect((await shiftRows(X)).rows[0]).toEqual(before);
    // Tidak ada event/hari usaha B yang tertinggal dari permintaan yang ditolak.
    expect((await events(X)).rows).toHaveLength(1);
    const days = await admin.query<{ n: number }>(
      `select count(*)::int as n from shift.business_day where tenant_id = $1 and business_date = '2026-12-08'`,
      [I.tenant.B],
    );
    expect(days.rows[0]?.n).toBe(0);

    // Facade di konteks tenant B tidak melihat shift perangkat A (RLS).
    const viaB = await h.tenantDb.withTenant(forSeed(I.tenant.B), (tx) =>
      CoreShift.currentShift(tx, I.device.A_SNP_K1),
    );
    expect(viaB).toBeNull();
    const viaA = await h.tenantDb.withTenant(forSeed(I.tenant.A), (tx) =>
      CoreShift.currentShift(tx, I.device.A_SNP_K1),
    );
    expect(viaA).toMatchObject({ id: X, openingFloat: 200_000n, businessDate: '2026-12-08' });
  });
});

describe('balapan & kunci (review CORE_SHIFT-001)', () => {
  beforeEach(closeAll);

  it('ID sama dari perangkat sama serentak → satu baris + satu event (201 + 200)', async () => {
    setClock('2026-12-09T03:00:00Z');
    const id = uuidv7();
    const [r1, r2] = await Promise.all([open(SARI_K1, { id }), open(SARI_K1, { id })]);
    expect([r1.statusCode, r2.statusCode].sort()).toEqual([200, 201]);
    expect(r1.json()).toEqual(r2.json());
    expect((await shiftRows(id)).rows).toHaveLength(1);
    expect((await events(id)).rows).toHaveLength(1);
  });

  it('2 ID berbeda dari perangkat sama serentak → 201 + 409 SHIFT_ALREADY_OPEN, satu shift open', async () => {
    setClock('2026-12-09T04:00:00Z');
    const ids = [uuidv7(), uuidv7()];
    const res = await Promise.all(ids.map((id) => open(SARI_K1, { id })));
    expect(res.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    const won = res.find((r) => r.statusCode === 201)?.json<ShiftWire>().id;
    const lost = res.find((r) => r.statusCode === 409);
    expect(lost && err(lost)).toMatchObject({
      code: 'SHIFT_ALREADY_OPEN',
      details: { shiftId: won },
    });
    const { rows } = await admin.query<{ id: string }>(
      `select id from shift.shift where device_id = $1 and status = 'open'`,
      [I.device.A_SNP_K1],
    );
    expect(rows.map((r) => r.id)).toEqual([won]);
    const loser = ids.find((id) => id !== won) ?? '';
    expect((await shiftRows(loser)).rows).toHaveLength(0);
    expect((await events(loser)).rows).toHaveLength(0);
  });

  it('GET /shifts/current tanpa kunci: tidak menunggu UPDATE shift yang belum commit; facade tulis menunggu', async () => {
    setClock('2026-12-09T05:00:00Z');
    const id = uuidv7();
    expect((await open(SARI_K1, { id })).statusCode).toBe(201);
    // Batas longgar: menunggu kunci = gagal di 10 dtk (lock/statement_timeout DB + tenggat polling), bukan balapan
    // ratusan milidetik yang rapuh di mesin lambat.
    const LIMIT_MS = 10_000;
    const LIMIT_SQL = sql.raw(`'${String(LIMIT_MS)}ms'`);
    const TIMEOUT = Symbol('timeout');
    const within = <T>(p: Promise<T>, ms: number) =>
      Promise.race([
        p,
        new Promise<typeof TIMEOUT>((r) => {
          setTimeout(() => {
            r(TIMEOUT);
          }, ms);
        }),
      ]);
    const holder = await h.db.connect('admin');
    let locked: Promise<unknown> | undefined;
    try {
      await holder.query('begin');
      await holder.query(`set local lock_timeout = '${String(LIMIT_MS)}ms'`);
      await holder.query(`set local statement_timeout = '${String(LIMIT_MS)}ms'`);
      // Pagar: holder yang tertinggal (test terputus, mis. host suspend) diputus server dan tidak menahan test berikut.
      await holder.query(
        `set local idle_in_transaction_session_timeout = '${String(3 * LIMIT_MS)}ms'`,
      );
      const holderPid = (await holder.query<{ pid: number }>('select pg_backend_pid() as pid'))
        .rows[0]?.pid;
      await holder.query('update shift.shift set updated_at = now() where id = $1', [id]);

      const read = await within(current(SARI_K1), LIMIT_MS);
      expect(read).not.toBe(TIMEOUT);
      expect(read !== TIMEOUT && read.json<{ shift: { id: string } }>().shift.id).toBe(id);

      // Facade tulis (FOR SHARE): bukti "menunggu" = backend-nya berstatus wait_event_type 'Lock' dengan holder
      // sebagai pemblokir (pg_stat_activity + pg_blocking_pids), dan transaksinya belum selesai.
      let reportPid: (pid: number) => void = () => undefined;
      const facadePid = new Promise<number>((r) => {
        reportPid = r;
      });
      const facade = { settled: false };
      locked = h.tenantDb
        .withTenant(forSeed(I.tenant.A), async (tx) => {
          await tx.execute(sql`set local lock_timeout = ${LIMIT_SQL}`);
          await tx.execute(sql`set local statement_timeout = ${LIMIT_SQL}`);
          const { rows } = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
          reportPid(rows[0]?.pid ?? -1);
          return CoreShift.currentShift(tx, I.device.A_SNP_K1);
        })
        .finally(() => {
          facade.settled = true;
        });
      const pid = await within(facadePid, LIMIT_MS);
      expect(pid).not.toBe(TIMEOUT);

      const deadline = Date.now() + LIMIT_MS;
      let wait: { wait_event_type: string | null; blockers: number[] } | undefined;
      while (Date.now() < deadline && !facade.settled) {
        const { rows } = await admin.query<{ wait_event_type: string | null; blockers: number[] }>(
          `select wait_event_type, pg_blocking_pids(pid) as blockers from pg_stat_activity where pid = $1`,
          [pid],
        );
        wait = rows[0];
        if (wait?.wait_event_type === 'Lock') break;
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(wait).toMatchObject({ wait_event_type: 'Lock', blockers: [holderPid] });
      expect(facade.settled).toBe(false);

      await holder.query('rollback');
      expect(await locked).toMatchObject({ id });
    } finally {
      await holder.query('rollback').catch(() => undefined);
      await holder.end();
      await locked?.catch(() => undefined);
    }
  });
});
