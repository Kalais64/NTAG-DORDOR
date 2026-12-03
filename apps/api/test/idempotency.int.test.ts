// PLATFORM-003: interceptor idempotensi di Postgres asli (role `app`, RLS aktif).
import { ApiErrorSchema, ERROR_STATUS } from '@seduhin/contracts';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { IdempotencyInterceptor } from '../src/platform/idempotency/index.js';
import type { HandlerResult, IdempotentResponse } from '../src/platform/idempotency/index.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import { TenantDb } from '../src/platform/tenancy/with-tenant.js';
import type { Tx } from '../src/platform/tenancy/with-tenant.js';
import { A, B, insertRow, startHarness } from './support.js';
import type { Harness, TenantIds } from './support.js';

const SCOPE = 'test.create';
const DAY_S = 86_400;
let h: Harness;
let admin: pg.Client;
let pool: pg.Pool;
let interceptor: IdempotencyInterceptor;

const ctxOf = (t: TenantIds) => forSeed(t.tenant);
const headers = (key: string | undefined) => (key === undefined ? {} : { 'idempotency-key': key });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Handler uji `@Idempotent('test.create')`: 1 baris audit_log + 1 outbox event, entity_id = marker. */
function testHandler(
  t: TenantIds,
  marker: string,
  opts: { status?: number; delayMs?: number } = {},
) {
  const calls = { n: 0 };
  const run = async (tx: Tx): Promise<HandlerResult> => {
    calls.n += 1;
    const id = uuidv7();
    await insertRow(tx, 'platform.audit_log', {
      id,
      tenant_id: t.tenant,
      action: SCOPE,
      entity_type: 'test',
      entity_id: marker,
    });
    await insertRow(tx, 'platform.outbox_event', {
      id: uuidv7(),
      tenant_id: t.tenant,
      type: 'TestCreated',
      version: 1,
      payload: { marker },
    });
    if (opts.delayMs) await sleep(opts.delayMs);
    const status = opts.status ?? 201;
    return status < 300
      ? { status, body: { id, marker, total: 80_500, nested: { b: 2, a: [1, 2] } } }
      : { status, body: { code: 'VALIDATION', message: 'x', details: { issues: [] } } };
  };
  return { calls, run };
}

function send(
  t: TenantIds,
  key: string | undefined,
  body: unknown,
  handler: (tx: Tx) => Promise<HandlerResult>,
  via: IdempotencyInterceptor = interceptor,
): Promise<IdempotentResponse> {
  return via.handle(ctxOf(t), SCOPE, { headers: headers(key), body }, handler);
}

async function count(t: TenantIds, table: string, column: string, value: string) {
  const { rows } = await admin.query<{ n: number }>(
    `select count(*)::int as n from ${table} where tenant_id = $1 and ${column} = $2`,
    [t.tenant, value],
  );
  return rows[0]?.n ?? -1;
}
const records = (t: TenantIds, key: string) => count(t, 'platform.idempotency_record', 'key', key);

beforeAll(async () => {
  h = await startHarness();
  admin = await h.db.connect('admin');
  pool = new pg.Pool({ connectionString: h.db.url('app'), max: 6 });
  interceptor = new IdempotencyInterceptor(new TenantDb(drizzle({ client: pool })));
});
afterAll(async () => {
  await pool.end();
  await h.stop();
});

describe('AC1 idempotency.replay', () => {
  it('kunci sama 2× → respons identik + Idempotent-Replayed, tetap 1 baris + 1 event', async () => {
    const key = uuidv7();
    const marker = `replay-${key}`;
    const handler = testHandler(A, marker);
    const body = { lines: [{ qty: 1 }], note: 'a' };
    const first = await send(A, key, body, handler.run);
    const second = await send(A, key, { note: 'a', lines: [{ qty: 1 }] }, handler.run);

    expect(first.status).toBe(201);
    expect(first.headers).toEqual({});
    expect(second.status).toBe(first.status);
    expect(JSON.stringify(second.body)).toBe(JSON.stringify(first.body));
    expect(second.headers).toEqual({ 'Idempotent-Replayed': 'true' });
    expect(handler.calls.n).toBe(1);
    expect(await count(A, 'platform.audit_log', 'entity_id', marker)).toBe(1);
    expect(await count(A, 'platform.outbox_event', "payload->>'marker'", marker)).toBe(1);
  });
});

describe('AC2 idempotency.key-rules', () => {
  it('kunci selesai + body berbeda (atau scope lain) → 422 IDEMPOTENCY_KEY_REUSED', async () => {
    const key = uuidv7();
    const handler = testHandler(A, `reuse-${key}`);
    await send(A, key, { qty: 1 }, handler.run);
    const res = await send(A, key, { qty: 2 }, handler.run);
    expect(res.status).toBe(ERROR_STATUS.IDEMPOTENCY_KEY_REUSED);
    expect(ApiErrorSchema.parse(res.body).code).toBe('IDEMPOTENCY_KEY_REUSED');
    const otherScope = await interceptor.handle(
      ctxOf(A),
      'test.other',
      { headers: headers(key), body: { qty: 1 } },
      handler.run,
    );
    expect(otherScope.status).toBe(422);
    expect(handler.calls.n).toBe(1);
  });

  it.each([
    ['tanpa header', undefined],
    ['kosong', ''],
    ['bukan UUID', 'abc'],
    ['UUIDv4', '0193a2b0-0000-4000-8000-000000000001'],
  ])('%s → 400 IDEMPOTENCY_KEY_INVALID, handler tidak jalan', async (_n, key) => {
    const handler = testHandler(A, `invalid-${String(key)}`);
    const res = await send(A, key, { qty: 1 }, handler.run);
    expect(res.status).toBe(ERROR_STATUS.IDEMPOTENCY_KEY_INVALID);
    expect(ApiErrorSchema.parse(res.body).code).toBe('IDEMPOTENCY_KEY_INVALID');
    expect(handler.calls.n).toBe(0);
  });

  it('header ganda (array) → 400', async () => {
    const handler = testHandler(A, 'invalid-array');
    const res = await interceptor.handle(
      ctxOf(A),
      SCOPE,
      { headers: { 'idempotency-key': [uuidv7(), uuidv7()] }, body: {} },
      handler.run,
    );
    expect(res.status).toBe(400);
    expect(handler.calls.n).toBe(0);
  });
});

describe('AC3 idempotency.concurrency', () => {
  it('5 permintaan paralel kunci sama → handler tepat 1×, sisanya replay', async () => {
    const key = uuidv7();
    const marker = `race-${key}`;
    const handler = testHandler(A, marker, { delayMs: 200 });
    const results = await Promise.all(
      Array.from({ length: 5 }, () => send(A, key, { qty: 1 }, handler.run)),
    );
    expect(handler.calls.n).toBe(1);
    expect(results.map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);
    expect(results.filter((r) => r.headers['Idempotent-Replayed'] === 'true')).toHaveLength(4);
    expect(new Set(results.map((r) => JSON.stringify(r.body))).size).toBe(1);
    expect(await count(A, 'platform.audit_log', 'entity_id', marker)).toBe(1);
    expect(await records(A, key)).toBe(1);
  });

  it('permintaan pertama lebih lama dari lock timeout → yang lain 409 IDEMPOTENCY_IN_PROGRESS', async () => {
    const impatient = new IdempotencyInterceptor(new TenantDb(drizzle({ client: pool })), {
      lockTimeoutMs: 100,
    });
    const key = uuidv7();
    const handler = testHandler(A, `slow-${key}`, { delayMs: 600 });
    const first = send(A, key, { qty: 1 }, handler.run);
    await sleep(150);
    const second = await send(A, key, { qty: 1 }, handler.run, impatient);
    expect(second.status).toBe(ERROR_STATUS.IDEMPOTENCY_IN_PROGRESS);
    expect(ApiErrorSchema.parse(second.body).code).toBe('IDEMPOTENCY_IN_PROGRESS');
    expect((await first).status).toBe(201);
    expect(handler.calls.n).toBe(1);
  });
});

describe('AC4 idempotency.errors-not-stored', () => {
  it('4xx tidak tersimpan dan efeknya batal; kunci yang sama lalu diproses normal', async () => {
    const key = uuidv7();
    const marker = `4xx-${key}`;
    const bad = testHandler(A, marker, { status: 422 });
    const res = await send(A, key, { qty: 0 }, bad.run);
    expect(res.status).toBe(422);
    expect(res.headers).toEqual({});
    expect(await records(A, key)).toBe(0);
    expect(await count(A, 'platform.audit_log', 'entity_id', marker)).toBe(0);

    const good = testHandler(A, marker);
    const fixed = await send(A, key, { qty: 1 }, good.run);
    expect(fixed.status).toBe(201);
    expect(fixed.headers).toEqual({});
    expect(await records(A, key)).toBe(1);
    expect(await count(A, 'platform.audit_log', 'entity_id', marker)).toBe(1);
  });

  it('handler melempar (5xx) → galat diteruskan, tanpa rekaman, kunci bisa dipakai ulang', async () => {
    const key = uuidv7();
    const marker = `5xx-${key}`;
    await expect(
      send(A, key, { qty: 1 }, async (tx) => {
        await testHandler(A, marker).run(tx);
        throw new Error('db down');
      }),
    ).rejects.toThrow('db down');
    expect(await records(A, key)).toBe(0);
    expect(await count(A, 'platform.audit_log', 'entity_id', marker)).toBe(0);
    const retry = await send(A, key, { qty: 1 }, testHandler(A, marker).run);
    expect(retry.status).toBe(201);
    expect(retry.headers).toEqual({});
  });
});

describe('AC5 idempotency.tenant-isolation', () => {
  it('kunci K di tenant B diproses baru, tidak pernah menerima respons A; withTenant(B) tidak melihat rekaman A', async () => {
    const key = uuidv7();
    const resA = await send(A, key, { qty: 1 }, testHandler(A, `iso-a-${key}`).run);
    const seenByB = await h.tenantDb.withTenant(ctxOf(B), async (tx) => {
      const { rows } = await tx.execute(
        sql`select tenant_id from platform.idempotency_record where key = ${key}`,
      );
      return rows;
    });
    expect(seenByB).toEqual([]);

    const handlerB = testHandler(B, `iso-b-${key}`);
    const resB = await send(B, key, { qty: 1 }, handlerB.run);
    expect(handlerB.calls.n).toBe(1);
    expect(resB.headers).toEqual({});
    expect(resB.body).not.toEqual(resA.body);
    expect(await records(A, key)).toBe(1);
    expect(await records(B, key)).toBe(1);
  });
});

describe('idempotency.expiry (30 hari)', () => {
  it('rekaman disimpan 30 hari; setelah kedaluwarsa kunci diproses sebagai permintaan baru', async () => {
    const key = uuidv7();
    await send(A, key, { qty: 1 }, testHandler(A, `exp-${key}`).run);
    const ttl = await admin.query<{ s: number }>(
      `select extract(epoch from expires_at - created_at)::int as s
         from platform.idempotency_record where tenant_id = $1 and key = $2`,
      [A.tenant, key],
    );
    expect(ttl.rows[0]?.s).toBe(30 * DAY_S);

    await admin.query(
      `update platform.idempotency_record set expires_at = now() - interval '1 second'
        where tenant_id = $1 and key = $2`,
      [A.tenant, key],
    );
    const handler = testHandler(A, `exp2-${key}`);
    const res = await send(A, key, { qty: 9 }, handler.run);
    expect(res.status).toBe(201);
    expect(res.headers).toEqual({});
    expect(handler.calls.n).toBe(1);
    const after = await admin.query<{ future: boolean; status: string }>(
      `select expires_at > now() + interval '29 days' as future, status::text
         from platform.idempotency_record where tenant_id = $1 and key = $2`,
      [A.tenant, key],
    );
    expect(after.rows).toEqual([{ future: true, status: 'completed' }]);
  });
});
