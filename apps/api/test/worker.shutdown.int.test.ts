// PLATFORM-007 (tindak lanjut supervisor #30): shutdown graceful saat job sedang berjalan → stop menunggu handler
// selesai (tidak ada state setengah: efek + processed_event + job `completed` bersama), koneksi pg-boss `app` dan
// `sys_boss` terlepas, pool `app` bersama (TenantDb) tetap sehat. Juga: retensi DLQ queue lama ikut diperbarui.
import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { DLQ_RETENTION_SECONDS, dlqName } from '../src/platform/jobs/index.js';
import type { BoundOutboxHandler } from '../src/platform/jobs/outbox-handler.js';
import { OutboxHandlerRegistry } from '../src/platform/outbox/index.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import { A, insertRow, startHarness } from './support.js';
import type { Harness } from './support.js';
import {
  ECHO,
  addShiftOpened,
  counts,
  startRelay,
  startWorker,
  waitFor,
} from './worker-support.js';

let h: Harness;
let admin: pg.Client;

beforeAll(async () => {
  h = await startHarness();
  admin = await h.db.connect('admin');
});
afterAll(async () => {
  await h.stop();
});

/** Handler uji yang berhenti di tengah transaksi (efek sudah ditulis) sampai `release()` dipanggil. */
function gated() {
  let started!: () => void;
  let release!: () => void;
  const onStart = new Promise<void>((r) => (started = r));
  const gate = new Promise<void>((r) => (release = r));
  const state = { attempts: 0 };
  const handler: BoundOutboxHandler = {
    meta: { event: 'ShiftOpened@1', name: ECHO, module: 'CORE_POS' },
    handle: async (tx, event) => {
      state.attempts++;
      await insertRow(tx, 'platform.audit_log', {
        id: uuidv7(),
        tenant_id: event.tenantId,
        action: 'test.echo',
        entity_type: ECHO,
        entity_id: event.id,
      });
      started();
      await gate;
    },
  };
  return { handler, onStart, release, state };
}

const backends = async (user: string) =>
  (
    await admin.query<{ n: number }>(
      `select count(*)::int as n from pg_stat_activity
        where usename = $1 and application_name = 'pgboss' and datname = current_database()`,
      [user],
    )
  ).rows[0]?.n;

describe('shutdown graceful worker (PLATFORM-007)', () => {
  it('job aktif diselesaikan sebelum stop selesai; koneksi pg-boss terlepas; pool app tetap sehat', async () => {
    const g = gated();
    const { host } = await startWorker(h, [g.handler]);
    const relay = await startRelay(h, new OutboxHandlerRegistry());
    try {
      const eventId = await addShiftOpened(h, A);
      await relay.boss.send(ECHO, { eventId, tenantId: A.tenant });
      await g.onStart; // handler di tengah transaksi: efek tertulis, belum commit
      expect((await counts(admin, eventId)).states).toEqual(['active']);
      expect(await backends('app')).toBeGreaterThan(0);

      let stopped = false;
      const stopping = host.onApplicationShutdown().then(() => (stopped = true));
      await new Promise((r) => setTimeout(r, 500));
      expect(stopped).toBe(false); // menunggu handler, tidak memutus di tengah
      expect(await counts(admin, eventId)).toMatchObject({ effects: 0, processed: 0 });

      g.release();
      await stopping;
      expect(await counts(admin, eventId)).toMatchObject({
        effects: 1,
        processed: 1,
        dlq: 0,
        states: ['completed'],
      });
      expect(g.state.attempts).toBe(1);
      const gone = await waitFor(
        async () => [await backends('app'), await backends('sys_boss')],
        (n) => n[0] === 0 && n[1] === 0,
        5_000,
      );
      expect(gone).toEqual([0, 0]);

      // Pool `app` bersama (TenantDb, bukan milik pg-boss) tidak ikut ditutup dan masih bisa transaksi.
      const n = await h.tenantDb.withTenant(forSeed(A.tenant), async (tx) => {
        const r = await tx.execute<{ n: number }>(
          sql`select count(*)::int as n from platform.audit_log where entity_id = ${eventId}`,
        );
        return r.rows[0]?.n;
      });
      expect(n).toBe(1);
      await host.onApplicationShutdown(); // idempoten
    } finally {
      g.release();
      await relay.stop();
      await host.onApplicationShutdown();
    }
  });

  it('DLQ yang dibuat dengan retensi lama diperbarui ke DLQ_RETENTION_SECONDS saat start', async () => {
    const dlq = dlqName(ECHO);
    await admin.query(`update pgboss.queue set retention_seconds = 1209600 where name = $1`, [dlq]);
    const { host } = await startWorker(h, [gated().handler]);
    try {
      const { rows } = await admin.query<{ retention_seconds: number }>(
        `select retention_seconds from pgboss.queue where name = $1`,
        [dlq],
      );
      expect(rows).toEqual([{ retention_seconds: DLQ_RETENTION_SECONDS }]);
    } finally {
      await host.onApplicationShutdown();
    }
  });
});
