// PLATFORM-006 AC1–AC6: `outbox.add` (satu pintu tulis) + relay tunggal `sys_relay` (seq + boss.send dalam satu
// transaksi, advisory lock), RelayWaker pasca-commit + poll cadangan, isolasi tenant & outlet.
import { TENANT_PROVISIONED } from '@seduhin/contracts';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { PgBoss } from 'pg-boss';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { PGBOSS_SCHEMA } from '../src/platform/db/migrate.js';
import { uuidv7 } from '../src/platform/db/uuidv7.js';
import {
  InProcessRelayWaker,
  OutboxEventError,
  OutboxHandlerRegistry,
  outbox,
} from '../src/platform/outbox/index.js';
import type { OutboxEventInput, RelayPublished } from '../src/platform/outbox/index.js';
import { OutboxRelay } from '../src/platform/outbox/relay.js';
import type { JobSender } from '../src/platform/outbox/relay.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import { TenantDb } from '../src/platform/tenancy/with-tenant.js';
import type { CommitSignal } from '../src/platform/tenancy/with-tenant.js';
import { A, B, startHarness } from './support.js';
import type { Harness } from './support.js';

const QA = 'test.relay-a';
const QB = 'test.relay-b';
const KEY = 'TenantProvisioned@1';

let h: Harness;
let admin: pg.Client;
let boss: PgBoss;
const pools: pg.Pool[] = [];
const handlers = new OutboxHandlerRegistry();
handlers.register(KEY, QA);
handlers.register(KEY, QB);
const quiet = () => ({ warn: vi.fn(), error: vi.fn() });

const event = (tenantId: string): OutboxEventInput => ({
  ...TENANT_PROVISIONED,
  payload: {
    tenantId,
    code: 'KOTA',
    name: 'Kota',
    ownerUserId: uuidv7(),
    provisionedAt: new Date().toISOString(),
  },
});
const relayPool = () => {
  const p = new pg.Pool({ connectionString: h.db.url('sys_relay'), max: 2 });
  pools.push(p);
  return p;
};
const newRelay = (
  opts: ConstructorParameters<typeof OutboxRelay>[3] = {},
  sender: JobSender = boss,
) => new OutboxRelay(relayPool(), sender, handlers, { logger: quiet(), ...opts });

async function add(tenant: string, n = 1, db = h.tenantDb): Promise<string[]> {
  return db.withTenant(forSeed(tenant), async (tx) => {
    const ids: string[] = [];
    for (let i = 0; i < n; i++) ids.push((await outbox.add(tx, event(tenant))).eventId);
    return ids;
  });
}
async function rows(ids: string[]) {
  const r = await admin.query<{
    id: string;
    seq: string | null;
    published: boolean;
    tenant_id: string;
    outlet_id: string | null;
  }>(
    `select id, seq::text as seq, published_at is not null as published, tenant_id, outlet_id
       from platform.outbox_event where id = any($1)`,
    [ids],
  );
  return new Map(r.rows.map((x) => [x.id, x]));
}
async function jobs(ids: string[]) {
  const r = await admin.query<{ name: string; data: Record<string, unknown> }>(
    `select name, data from ${PGBOSS_SCHEMA}.job where data->>'eventId' = any($1)`,
    [ids],
  );
  return r.rows;
}
const pendingCount = async () =>
  (
    await admin.query<{ n: number }>(
      'select count(*)::int as n from platform.outbox_event where seq is null',
    )
  ).rows[0]?.n;
async function drain(relay: OutboxRelay) {
  while ((await pendingCount()) !== 0) await relay.runOnce();
}

beforeAll(async () => {
  h = await startHarness();
  admin = await h.db.connect('admin');
  const owner = new PgBoss({
    connectionString: h.db.url('sys_boss'),
    schema: PGBOSS_SCHEMA,
    supervise: false,
    schedule: false,
    registerInstance: false,
  });
  await owner.start();
  for (const q of [QA, QB]) await owner.createQueue(q);
  await owner.stop({ graceful: false });
  boss = new PgBoss({
    connectionString: h.db.url('sys_relay'),
    schema: PGBOSS_SCHEMA,
    migrate: false,
    supervise: false,
    schedule: false,
    registerInstance: false,
    persistQueueStats: false,
  });
  await boss.start();
  await drain(newRelay()); // fixture harness (type `Test`, tak terdaftar) ikut terbit tanpa job
});
afterAll(async () => {
  await boss.stop({ graceful: false });
  await Promise.all(pools.map((p) => p.end()));
  await h.stop();
});

describe('relay.commit-order (AC1)', () => {
  it('event yang commit belakangan mendapat seq lebih besar walau ditulis lebih dulu', async () => {
    const relay = newRelay();
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let e1 = '';
    const t1 = h.tenantDb.withTenant(forSeed(A.tenant), async (tx) => {
      e1 = (await outbox.add(tx, event(A.tenant))).eventId;
      await gate;
    });
    await vi.waitFor(() => {
      expect(e1).not.toBe('');
    });
    const [e2 = ''] = await add(B.tenant);
    expect(await relay.runOnce()).toBe(1);
    release();
    await t1;
    expect(await relay.runOnce()).toBe(1);
    const r = await rows([e1, e2]);
    expect(BigInt(r.get(e2)?.seq ?? 'x') < BigInt(r.get(e1)?.seq ?? 'x')).toBe(true);
    expect([r.get(e1)?.published, r.get(e2)?.published]).toEqual([true, true]);
  });
});

describe('relay.single-publisher + relay.atomic-batch (AC2)', () => {
  it('dua relay atas 250 event: tepat satu seq per event, tepat satu job per handler', async () => {
    const ids = [...(await add(A.tenant, 125)), ...(await add(B.tenant, 125))];
    const [r1, r2] = [newRelay(), newRelay()];
    await Promise.all([drain(r1), drain(r2)]);
    const r = await rows(ids);
    const seqs = ids.map((id) => r.get(id)?.seq);
    expect(seqs.every((s) => s !== null && s !== undefined)).toBe(true);
    expect(new Set(seqs).size).toBe(250);
    const js = await jobs(ids);
    expect(js).toHaveLength(500);
    expect(new Set(js.map((j) => `${String(j.data.eventId)}|${j.name}`)).size).toBe(500);
  });

  it('kunci advisory dipegang sesi lain → siklus dilewati', async () => {
    const [id = ''] = await add(A.tenant);
    const other = await h.db.connect('sys_relay');
    await other.query('begin');
    await other.query(`select pg_advisory_xact_lock(hashtext('platform.outbox_relay'))`);
    const relay = newRelay();
    expect(await relay.runOnce()).toBeNull();
    expect((await rows([id])).get(id)?.seq).toBeNull();
    await other.query('rollback');
    await other.end();
    expect(await relay.runOnce()).toBe(1);
  });

  it('boss.send gagal di event ke-3 → seluruh batch rollback (seq kosong, 0 job); seq boleh bolong', async () => {
    const before = (
      await admin.query<{ m: string }>('select max(seq)::text as m from platform.outbox_event')
    ).rows[0]?.m;
    const ids = await add(A.tenant, 5);
    let calls = 0;
    const failing: JobSender = {
      send: ((...args: Parameters<PgBoss['send']>) => {
        calls += 1;
        if (calls === 3) return Promise.reject(new Error('send gagal'));
        return (boss.send as (...a: unknown[]) => Promise<string | null>)(...args);
      }) as PgBoss['send'],
    };
    const single = new OutboxHandlerRegistry();
    single.register(KEY, QA);
    const log = quiet();
    const broken = new OutboxRelay(relayPool(), failing, single, { logger: log });
    expect(await broken.runOnce()).toBe(0);
    expect(log.error).toHaveBeenCalledOnce();
    expect([...(await rows(ids)).values()].map((x) => x.seq)).toEqual([
      null,
      null,
      null,
      null,
      null,
    ]);
    expect(await jobs(ids)).toEqual([]);
    await drain(newRelay());
    const seqs = [...(await rows(ids)).values()].map((x) => BigInt(x.seq ?? 0));
    expect(seqs.every((s) => s > BigInt(before ?? 0) + 5n)).toBe(true); // 5 nilai terpakai batch gagal = celah
  });
});

describe('outbox.add.wake (AC3)', () => {
  it('rollback: tidak membangunkan dan tidak ada baris; commit: terbit ≤ 1 dtk (p95) tanpa poll', async () => {
    const waker = new InProcessRelayWaker();
    const wake = vi.spyOn(waker, 'wake');
    const db = new TenantDb(drizzle({ client: h.appPool }), waker);
    const seen = new Map<string, () => void>();
    const relay = newRelay({
      onPublished: (b: readonly RelayPublished[]) => {
        for (const e of b) seen.get(e.eventId)?.();
      },
    });
    relay.start(waker, 600_000);
    let rolled = '';
    await expect(
      db.withTenant(forSeed(A.tenant), async (tx) => {
        rolled = (await outbox.add(tx, event(A.tenant))).eventId;
        throw new Error('batal');
      }),
    ).rejects.toThrow('batal');
    expect(wake).not.toHaveBeenCalled();
    expect((await rows([rolled])).size).toBe(0);

    const ms: number[] = [];
    for (let i = 0; i < 20; i++) {
      const t0 = performance.now();
      let done!: () => void;
      const published = new Promise<void>((r) => {
        done = r;
      });
      const id = await db.withTenant(forSeed(A.tenant), async (tx) => {
        const { eventId } = await outbox.add(tx, event(A.tenant));
        seen.set(eventId, done);
        return eventId;
      });
      await published;
      ms.push(performance.now() - t0);
      expect((await rows([id])).get(id)?.published).toBe(true);
    }
    await relay.stop();
    ms.sort((a, b) => a - b);
    expect(ms[Math.ceil(ms.length * 0.95) - 1]).toBeLessThanOrEqual(1000);
    expect(wake).toHaveBeenCalledTimes(20);
  });

  it('pelanggan RelayPublished melempar galat → batch tetap terbit, galat hanya dicatat', async () => {
    const log = quiet();
    const relay = newRelay({
      logger: log,
      onPublished: () => {
        throw new Error('pelanggan rusak');
      },
    });
    await drain(relay);
    const [id = ''] = await add(A.tenant);
    expect(await relay.runOnce()).toBe(1);
    expect((await rows([id])).get(id)?.published).toBe(true);
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('pelanggan rusak'));
  });

  it('penulis di proses lain (tanpa waker, mis. CLI) terbit lewat poll ≤ OUTBOX_POLL_MS + 1 dtk', async () => {
    const pollMs = 300;
    const relay = newRelay();
    await drain(relay);
    relay.start(new InProcessRelayWaker(), pollMs);
    const t0 = performance.now();
    const [id = ''] = await add(B.tenant); // h.tenantDb tanpa CommitSignal
    await vi.waitFor(
      async () => {
        expect((await rows([id])).get(id)?.published).toBe(true);
      },
      {
        timeout: pollMs + 1000,
        interval: 20,
      },
    );
    expect(performance.now() - t0).toBeLessThanOrEqual(pollMs + 1000);
    await relay.stop();
  });
});

describe('outbox.add.validation (AC4)', () => {
  const bad: [string, OutboxEventInput][] = [
    ['type tak terdaftar', { type: 'Nope', version: 1, payload: {} }],
    ['version salah', { ...TENANT_PROVISIONED, version: 2, payload: event(A.tenant).payload }],
    ['payload melanggar skema', { ...TENANT_PROVISIONED, payload: { tenantId: 'x' } }],
  ];
  it.each(bad)('%s → galat, transaksi bisnis gagal tanpa event setengah jadi', async (_, e) => {
    let ok = '';
    await expect(
      h.tenantDb.withTenant(forSeed(A.tenant), async (tx) => {
        ok = (await outbox.add(tx, event(A.tenant))).eventId;
        await outbox.add(tx, e);
      }),
    ).rejects.toBeInstanceOf(OutboxEventError);
    expect((await rows([ok])).size).toBe(0);
  });

  it('versi tak dikenal di tabel (deploy bertahap) → relay tetap mengisi seq, mencatat galat, tanpa job', async () => {
    const id = uuidv7();
    await admin.query(
      `insert into platform.outbox_event (id, tenant_id, type, version, payload) values ($1, $2, 'TenantProvisioned', 9, '{}')`,
      [id, A.tenant],
    );
    const log = quiet();
    await drain(newRelay({ logger: log }));
    expect((await rows([id])).get(id)?.published).toBe(true);
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('TenantProvisioned@9'));
    expect(await jobs([id])).toEqual([]);
  });
});

describe('outbox.add.tenant (AC5)', () => {
  it('tenant_id dari konteks walau payload menyebut tenant lain; job hanya {eventId, tenantId}; B tidak melihat', async () => {
    const id = await h.tenantDb.withTenant(
      forSeed(A.tenant),
      async (tx) => (await outbox.add(tx, event(B.tenant))).eventId,
    );
    expect((await rows([id])).get(id)?.tenant_id).toBe(A.tenant);
    await drain(newRelay());
    const js = await jobs([id]);
    expect(js.map((j) => j.data)).toEqual([
      { eventId: id, tenantId: A.tenant },
      { eventId: id, tenantId: A.tenant },
    ]);
    const seenByB = await h.appPool.connect().then(async (c) => {
      try {
        await c.query('begin');
        await c.query(`select set_config('app.tenant_id', $1, true)`, [B.tenant]);
        return (await c.query('select id from platform.outbox_event where id = $1', [id])).rowCount;
      } finally {
        await c.query('rollback');
        c.release();
      }
    });
    expect(seenByB).toBe(0);
  });
});

describe('outbox.add.outlet + relay.waker (AC6)', () => {
  const KMG = uuidv7();
  it('konteks tanpa outlet: outletId eksplisit dipakai; tanpa → level tenant', async () => {
    const [withOutlet, tenantLevel] = await h.tenantDb.withTenant(forSeed(A.tenant), async (tx) => [
      (await outbox.add(tx, event(A.tenant), { outletId: A.outlet })).eventId,
      (await outbox.add(tx, event(A.tenant))).eventId,
    ]);
    const r = await rows([withOutlet, tenantLevel]);
    expect([r.get(withOutlet)?.outlet_id, r.get(tenantLevel)?.outlet_id]).toEqual([A.outlet, null]);
  });

  it('konteks ber-outlet: outlet berbeda → galat; sama → diterima', async () => {
    const ctx = forSeed(A.tenant, { outletId: A.outlet });
    await expect(
      h.tenantDb.withTenant(ctx, (tx) => outbox.add(tx, event(A.tenant), { outletId: KMG })),
    ).rejects.toBeInstanceOf(OutboxEventError);
    const { eventId } = await h.tenantDb.withTenant(ctx, (tx) =>
      outbox.add(tx, event(A.tenant), { outletId: A.outlet }),
    );
    expect((await rows([eventId])).get(eventId)?.outlet_id).toBe(A.outlet);
  });

  it('RelayWaker palsu: wake() tepat sekali per commit, tidak pada rollback / transaksi tanpa event', async () => {
    const wake = vi.fn();
    const fake: CommitSignal = { wake };
    const db = new TenantDb(drizzle({ client: h.appPool }), fake);
    await db.withTenant(forSeed(A.tenant), async (tx) => {
      await outbox.add(tx, event(A.tenant));
      await outbox.add(tx, event(A.tenant));
    });
    expect(wake).toHaveBeenCalledOnce();
    await db.withTenant(forSeed(A.tenant), () => Promise.resolve());
    await expect(
      db.withTenant(forSeed(A.tenant), async (tx) => {
        await outbox.add(tx, event(A.tenant));
        throw new Error('batal');
      }),
    ).rejects.toThrow();
    expect(wake).toHaveBeenCalledOnce();
  });
});
