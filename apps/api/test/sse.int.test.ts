// PLATFORM-008 — SSE per outlet lewat HTTP nyata (app.listen, relay `sys_relay` aktif, Postgres asli, role app).
// AC1 routing + isolasi tenant/outlet, AC2 catch-up/reset/headSeq, AC3 authz + pencabutan, AC4 header, AC4b batas.
// Jam/heartbeat palsu + back-pressure: unit `src/platform/sse/sse-stream.test.ts`.
import type { AddressInfo } from 'node:net';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { ORDER_PAID, SseMessageSchema, streamPath } from '@seduhin/contracts';
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { appModule } from '../src/app.module.js';
import { TokenService } from '../src/platform/auth/index.js';
import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { createApp } from '../src/platform/http/create-app.js';
import { SECURITY_HEADERS } from '../src/platform/http/security-headers.js';
import { outbox } from '../src/platform/outbox/index.js';
import { SSE_HEADERS } from '../src/platform/sse/index.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import { TenantDb } from '../src/platform/tenancy/with-tenant.js';
import { testConfig } from './auth-support.js';
import { seedIam } from './iam-support.js';
import { isEvent, openStream } from './sse-support.js';
import type { SseClient } from './sse-support.js';
import { adminInsert, startHarness } from './support.js';
import type { Harness } from './support.js';

const I = E1_IDS;
const ORIGIN = 'http://localhost:5173';
const HB_MS = 300; // heartbeat dipercepat lewat opsi test (produksi: SSE_HEARTBEAT_MS)

let h: Harness;
let admin: pg.Client;
let tokens: TokenService;
const apps: NestFastifyApplication[] = [];
const open: SseClient[] = [];

async function startApp(): Promise<{ app: NestFastifyApplication; base: string }> {
  const config = testConfig(h.db.url('app'), {
    OUTBOX_RELAY: 'on',
    SYS_RELAY_DATABASE_URL: h.db.url('sys_relay'),
    OUTBOX_WORKER: 'on', // relay hidup wajib bersama worker (PLATFORM-007)
    SYS_BOSS_DATABASE_URL: h.db.url('sys_boss'),
    OUTBOX_POLL_MS: '200',
  });
  const app = await createApp(appModule(config, { sse: { heartbeatMs: HB_MS } }), {
    corsOrigins: [ORIGIN],
    logger: false,
  });
  await app.listen(0, '127.0.0.1');
  apps.push(app);
  const { port } = app.getHttpServer().address() as AddressInfo;
  return { app, base: `http://127.0.0.1:${String(port)}/api` };
}

let main: { app: NestFastifyApplication; base: string };
const device = (tid: string, oid: string, did: string) =>
  tokens.signDevice({ typ: 'device', tid, oid, did, ver: 1 }).then((t) => `Device ${t}`);
const K1 = () => device(I.tenant.A, I.outlet.A_SNP, I.device.A_SNP_K1);
async function stream(outletId: string, auth: string, query = '', base = main.base) {
  const c = await openStream(`${base}${streamPath(outletId)}${query}`, {
    authorization: auth,
    origin: ORIGIN,
  });
  open.push(c);
  return c;
}

/** OrderPaid lewat `outbox.add` (TenantDb hasil DI: relay dibangunkan setelah commit). */
async function paid(tenantId: string, outletId: string): Promise<string> {
  const orderId = uuidv7();
  await main.app.get(TenantDb).withTenant(forSeed(tenantId, { outletId }), (tx) =>
    outbox.add(tx, {
      ...ORDER_PAID,
      payload: {
        orderId,
        outletId,
        shiftId: uuidv7(),
        businessDate: '2026-12-02',
        grandTotal: 35200n,
        taxTotal: 3200n,
        serviceCharge: 0n,
        rounding: 0n,
        payments: [{ kind: 'cash', amount: 35200n }],
      },
    }),
  );
  return orderId;
}

/** Event terbit langsung (superuser) dengan `seq` tertentu: celah `seq` dan >1.000 baris tanpa relay. */
async function insertPublished(n: number, seqFrom: number, step: number): Promise<void> {
  await admin.query(
    `insert into platform.outbox_event (id, tenant_id, outlet_id, type, version, payload, seq, published_at)
     select gen_random_uuid(), $1, $2, 'OrderPaid', 1, jsonb_build_object('orderId', gen_random_uuid()),
            $3::bigint + (g - 1) * $4, now()
       from generate_series(1, $5) g`,
    [I.tenant.A, I.outlet.A_SNP, seqFrom, step, n],
  );
  await admin.query(
    `select setval('platform.outbox_event_seq', (select max(seq) from platform.outbox_event))`,
  );
}

const seqOf = (f: { id?: string }) => Number(f.id);
const orderOf = (f: { data?: unknown }) =>
  (f.data as { ref?: { orderId?: string } } | undefined)?.ref?.orderId;

beforeAll(async () => {
  h = await startHarness({ seed: false });
  await seedIam(h, h.tenantDb);
  admin = await h.db.connect('admin');
  main = await startApp();
  tokens = main.app.get(TokenService);
});
afterAll(async () => {
  for (const c of open) c.close();
  for (const app of apps) await app.close();
  await admin.end();
  await h.stop();
});

describe('AC4 header + validasi query', () => {
  it('SECURITY_HEADERS + CORS + text/event-stream (dibandingkan dengan konstanta); hello pertama', async () => {
    const c = await stream(I.outlet.A_SNP, await K1());
    expect(c.status).toBe(200);
    for (const [k, v] of Object.entries({ ...SECURITY_HEADERS, ...SSE_HEADERS }))
      expect(c.headers.get(k)).toBe(v);
    expect(c.headers.get('access-control-allow-origin')).toBe(ORIGIN);
    const hello = await c.next((f) => f.comment === undefined);
    expect(hello.event).toBe('hello');
    expect(await c.next((f) => f.comment === 'hb', HB_MS * 4)).toEqual({ comment: 'hb' });
    c.close();
  });

  it('token di query / since rusak → 400 VALIDATION, bukan stream', async () => {
    for (const q of [
      '?token=abc',
      '?access_token=abc',
      '?since=abc',
      '?since=-1',
      '?since=1&since=2',
    ]) {
      const res = await fetch(`${main.base}${streamPath(I.outlet.A_SNP)}${q}`, {
        headers: { authorization: await K1() },
      });
      expect({ q, status: res.status }).toEqual({ q, status: 400 });
      expect(((await res.json()) as { code: string }).code).toBe('VALIDATION');
    }
  });
});

describe('AC1 routing + isolasi tenant/outlet', () => {
  it('stream A·SNP hanya menerima event A·SNP, tipis (ref.orderId, tanpa payload), id = seq', async () => {
    const c = await stream(I.outlet.A_SNP, await K1());
    await c.next((f) => f.event === 'hello');
    const mine = await paid(I.tenant.A, I.outlet.A_SNP);
    await paid(I.tenant.A, I.outlet.A_KMG);
    await paid(I.tenant.B, I.outlet.B_SNP);
    const marker = await paid(I.tenant.A, I.outlet.A_SNP);
    const last = await c.next((f) => orderOf(f) === marker);
    const events = c.frames.filter(isEvent);
    expect(events.map((f) => orderOf(f))).toEqual([mine, marker]);
    const first = SseMessageSchema.parse(events[0]?.data); // strict: payload penuh ditolak
    expect(first).toMatchObject({
      type: 'OrderPaid',
      v: 1,
      outletId: I.outlet.A_SNP,
      ref: { orderId: mine },
    });
    expect(events[0]?.event).toBe('OrderPaid');
    expect(seqOf(events[0] ?? {})).toBe(first.seq);
    expect(seqOf(last)).toBeGreaterThan(first.seq);
    c.close();
  });
});

describe('AC2 catch-up, reset, headSeq', () => {
  it('sambung ulang `since` → event terlewat tepat sekali, berurutan, hanya outlet sendiri; lalu live', async () => {
    const c = await stream(I.outlet.A_SNP, await K1());
    await c.next((f) => f.event === 'hello');
    const a = await paid(I.tenant.A, I.outlet.A_SNP);
    const since = seqOf(await c.next((f) => orderOf(f) === a));
    c.close();
    const missed: string[] = [];
    for (let i = 0; i < 3; i++) {
      missed.push(await paid(I.tenant.A, I.outlet.A_SNP));
      await paid(I.tenant.A, I.outlet.A_KMG);
      await paid(I.tenant.B, I.outlet.B_SNP);
    }
    // tunggu relay menerbitkan semuanya
    await expect
      .poll(
        async () =>
          (await admin.query('select 1 from platform.outbox_event where seq is null')).rowCount,
      )
      .toBe(0);
    const r = await stream(I.outlet.A_SNP, await K1(), `?since=${String(since)}`);
    const hello = await r.next((f) => f.event === 'hello');
    const live = await paid(I.tenant.A, I.outlet.A_SNP);
    await r.next((f) => orderOf(f) === live);
    const got = r.frames.filter(isEvent);
    expect(got.map((f) => orderOf(f))).toEqual([...missed, live]);
    const seqs = got.map(seqOf);
    expect([...seqs].sort((x, y) => x - y)).toEqual(seqs);
    expect(seqs.every((s) => s > since)).toBe(true);
    // headSeq = seq terbesar outlet A·SNP, walau tenant B / A·KMG terbit sesudahnya (seq global lebih besar)
    const maxB = await admin.query<{ s: string }>(
      `select max(seq)::text as s from platform.outbox_event where tenant_id = $1`,
      [I.tenant.B],
    );
    expect(Number(maxB.rows[0]?.s)).toBeGreaterThan((hello.data as { headSeq: number }).headSeq);
    expect((hello.data as { headSeq: number }).headSeq).toBe(seqs.at(-2));
    r.close();
  });

  it('seq bolong + 600 baris → catch-up biasa; >1.000 baris atau since > head → reset lalu ditutup', async () => {
    const before = Number(
      (await admin.query<{ s: string }>(`select max(seq)::text as s from platform.outbox_event`))
        .rows[0]?.s,
    );
    await insertPublished(600, before + 10, 3); // seq bolong (celah 2 tiap langkah)
    const ok = await stream(I.outlet.A_SNP, await K1(), `?since=${String(before)}`);
    await ok.next((f) => f.event === 'hello');
    const last = await ok.next((f) => seqOf(f) === before + 10 + 599 * 3, 10_000);
    expect(last.event).toBe('OrderPaid');
    const seqs = ok.frames.filter(isEvent).map(seqOf);
    expect(seqs).toEqual(Array.from({ length: 600 }, (_, i) => before + 10 + i * 3)); // urutan numerik
    expect(ok.frames.some((f) => f.event === 'reset')).toBe(false);
    ok.close();

    await insertPublished(401, before + 5000, 1); // total 1.001 baris sesudah `before`
    for (const q of [`?since=${String(before)}`, '?since=999999999']) {
      const c = await stream(I.outlet.A_SNP, await K1(), q);
      const hello = await c.next((f) => f.comment === undefined);
      expect(hello.event).toBe('hello');
      const reset = await c.next((f) => f.comment === undefined);
      expect(reset).toEqual({ event: 'reset', data: hello.data });
      await c.ended; // server menutup
      expect(c.frames.filter(isEvent)).toHaveLength(0);
    }
  });
});

describe('AC3 authz + pencabutan', () => {
  it(':outletId bukan outlet token (outlet lain / tenant lain / bukan UUID) → 404', async () => {
    for (const oid of [I.outlet.A_KMG, I.outlet.B_SNP, 'x']) {
      const res = await fetch(`${main.base}${streamPath(oid)}`, {
        headers: { authorization: await K1() },
      });
      expect({ oid, status: res.status }).toEqual({ oid, status: 404 });
      expect(((await res.json()) as { code: string }).code).toBe('NOT_FOUND');
    }
    const none = await fetch(`${main.base}${streamPath(I.outlet.A_SNP)}`);
    expect(none.status).toBe(401);
  });

  it('perangkat dicabut / staf dinonaktifkan saat stream terbuka → ditutup ≤ 1 heartbeat', async () => {
    const k2 = await device(I.tenant.A, I.outlet.A_SNP, I.device.A_SNP_K2);
    const dev = await stream(I.outlet.A_SNP, k2);
    const { token } = await tokens.signAccess({
      sub: I.user.Sari,
      tid: I.tenant.A,
      oid: I.outlet.A_SNP,
      did: I.device.A_SNP_K1,
      ver: 1,
    });
    const staff = await stream(I.outlet.A_SNP, `Bearer ${token}`);
    await dev.next((f) => f.event === 'hello');
    await staff.next((f) => f.event === 'hello');
    try {
      await admin.query(`update device.device set status = 'revoked' where id = $1`, [
        I.device.A_SNP_K2,
      ]);
      await admin.query(`update iam.user set status = 'disabled' where id = $1`, [I.user.Sari]);
      const t0 = Date.now();
      await Promise.all([dev.ended, staff.ended]);
      expect(Date.now() - t0).toBeLessThanOrEqual(HB_MS * 2 + 500);
    } finally {
      await admin.query(`update device.device set status = 'active' where id = $1`, [
        I.device.A_SNP_K2,
      ]);
      await admin.query(`update iam.user set status = 'active' where id = $1`, [I.user.Sari]);
    }
  });
});

describe('AC4b batas stream (setelan non-default)', () => {
  it('sse.max_streams_per_outlet=5: stream ke-6 → 503 STREAM_LIMIT + Retry-After 30, 5 stream lama tetap', async () => {
    // Baris default dari migrasi 0014 (20): diubah ke nilai non-default, dikembalikan di `finally`.
    expect(
      (
        await admin.query(
          `update platform.platform_setting set value = '5' where key = 'sse.max_streams_per_outlet'`,
        )
      ).rowCount,
    ).toBe(1);
    try {
      const extra = [uuidv7(), uuidv7()];
      for (const [i, id] of extra.entries())
        await adminInsert(admin, 'device.device', {
          id,
          tenant_id: I.tenant.A,
          outlet_id: I.outlet.A_SNP,
          code: `KX${String(i)}`,
          kind: 'pos',
          platform: 'android',
          status: 'active',
        });
      // Satu instance API per proses (ARCH §9): app pertama ditutup agar relay app kedua yang menerbitkan.
      await main.app.close();
      apps.splice(apps.indexOf(main.app), 1);
      const second = await startApp(); // PlatformSettings baru (cache 60 dtk per app)
      main = second;
      const auths = [await K1(), await K1()];
      auths.push(await device(I.tenant.A, I.outlet.A_SNP, I.device.A_SNP_K2));
      auths.push(auths[2] ?? '');
      auths.push(await device(I.tenant.A, I.outlet.A_SNP, extra[0] ?? ''));
      const five = [];
      for (const a of auths) {
        const c = await stream(I.outlet.A_SNP, a, '', second.base);
        expect(c.status).toBe(200);
        await c.next((f) => f.event === 'hello');
        five.push(c);
      }
      const res = await fetch(`${second.base}${streamPath(I.outlet.A_SNP)}`, {
        headers: { authorization: await device(I.tenant.A, I.outlet.A_SNP, extra[1] ?? '') },
      });
      expect(res.status).toBe(503);
      expect(res.headers.get('retry-after')).toBe('30');
      expect(((await res.json()) as { code: string }).code).toBe('STREAM_LIMIT');
      // 5 stream lama tetap hidup: semuanya menerima event berikutnya
      const id = await paid(I.tenant.A, I.outlet.A_SNP);
      for (const c of five) await c.next((f) => orderOf(f) === id);
      // stream ke-3 perangkat K1 menutup yang tertua (bukan 503)
      const third = await stream(I.outlet.A_SNP, await K1(), '', second.base);
      expect(third.status).toBe(200);
      await five[0]?.ended;
    } finally {
      await admin.query(
        `update platform.platform_setting set value = '20' where key = 'sse.max_streams_per_outlet'`,
      );
    }
  });
});
