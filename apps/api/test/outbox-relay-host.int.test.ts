// PLATFORM-006 (temuan supervisor #2): wiring `PlatformModule` → `OutboxRelayHost`. App nyata dari DI: TenantDb dan
// relay berbagi satu RelayWaker (seq terisi tanpa menunggu poll), pg-boss berjalan sebagai `sys_relay` dengan opsi
// pengirim-saja ADR-001 Amandemen 1, dan `app.close()` melepas semua koneksi `sys_relay` + timer relay.
import { TENANT_PROVISIONED } from '@seduhin/contracts';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type pg from 'pg';
import type * as PgBossModule from 'pg-boss';
import type { ConstructorOptions } from 'pg-boss';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { appModule } from '../src/app.module.js';
import { PGBOSS_SCHEMA } from '../src/platform/db/migrate.js';
import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { createApp } from '../src/platform/http/create-app.js';
import { InProcessRelayWaker, OutboxRelayHost, outbox } from '../src/platform/outbox/index.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import { TenantDb } from '../src/platform/tenancy/with-tenant.js';
import { testConfig } from './auth-support.js';
import { A, startHarness } from './support.js';
import type { Harness } from './support.js';

// Rekam opsi konstruktor PgBoss yang dibuat OutboxRelayHost (perilaku asli tetap berjalan).
const bossOptions = vi.hoisted(() => [] as unknown[]);
vi.mock('pg-boss', async (importOriginal) => {
  const real = await importOriginal<typeof PgBossModule>();
  class RecordingPgBoss extends real.PgBoss {
    constructor(opts: ConstructorOptions) {
      super(opts);
      bossOptions.push(opts);
    }
  }
  return { ...real, PgBoss: RecordingPgBoss };
});

let h: Harness;
let admin: pg.Client;

const relayBackends = async () =>
  (
    await admin.query<{ n: number }>(
      `select count(*)::int as n from pg_stat_activity
        where usename = 'sys_relay' and datname = current_database()`,
    )
  ).rows[0]?.n;
const timers = () => process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length;
async function waitFor<T>(read: () => Promise<T>, ok: (v: T) => boolean, ms: number): Promise<T> {
  const until = Date.now() + ms;
  let v = await read();
  while (!ok(v) && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 20));
    v = await read();
  }
  return v;
}

beforeAll(async () => {
  h = await startHarness();
  admin = await h.db.connect('admin');
  bossOptions.length = 0; // abaikan PgBoss migrasi harness (`migrator`)
});
afterAll(async () => {
  await admin.end();
  await h.stop();
});

describe('OutboxRelayHost lewat PlatformModule.forRoot (wiring DI)', () => {
  it('relay aktif sebagai sys_relay, dibangunkan TenantDb (bukan poll), lalu ditutup bersih', async () => {
    const timersBefore = timers();
    const relayUrl = h.db.url('sys_relay');
    const config = testConfig(h.db.url('app'), {
      OUTBOX_RELAY: 'on',
      SYS_RELAY_DATABASE_URL: relayUrl,
      OUTBOX_WORKER: 'on', // relay hidup wajib bersama worker (queue dibuat sys_boss)
      SYS_BOSS_DATABASE_URL: h.db.url('sys_boss'),
      OUTBOX_POLL_MS: '60000', // poll praktis tidak pernah jalan selama test
    });
    const app: NestFastifyApplication = await createApp(appModule(config), {
      corsOrigins: [],
      logger: false,
    });
    try {
      expect(app.get(OutboxRelayHost)).toBeInstanceOf(OutboxRelayHost);
      const relayOnly = bossOptions.filter(
        (o) => (o as { connectionString?: string }).connectionString === relayUrl,
      );
      expect(relayOnly).toEqual([
        {
          connectionString: relayUrl,
          schema: PGBOSS_SCHEMA,
          max: 1,
          migrate: false,
          supervise: false,
          schedule: false,
          registerInstance: false,
          persistQueueStats: false,
        },
      ]);
      expect(new URL(relayUrl).username).toBe('sys_relay');
      // Kick awal relay (fixture harness) selesai dulu, agar event di bawah hanya bisa terbit lewat waker.
      await waitFor(
        async () =>
          (
            await admin.query<{ n: number }>(
              'select count(*)::int as n from platform.outbox_event where seq is null',
            )
          ).rows[0]?.n,
        (n) => n === 0,
        5000,
      );
      expect(await relayBackends()).toBeGreaterThan(0);

      const wake = vi.spyOn(app.get(InProcessRelayWaker), 'wake');
      const t0 = Date.now();
      const { eventId } = await app.get(TenantDb).withTenant(forSeed(A.tenant), (tx) =>
        outbox.add(tx, {
          ...TENANT_PROVISIONED,
          payload: {
            tenantId: A.tenant,
            code: 'KOTA',
            name: 'Kota',
            ownerUserId: uuidv7(),
            provisionedAt: new Date().toISOString(),
          },
        }),
      );
      expect(wake).toHaveBeenCalledTimes(1); // waker yang sama dipakai TenantDb hasil DI
      const seq = await waitFor(
        async () =>
          (
            await admin.query<{ seq: string | null }>(
              'select seq::text as seq from platform.outbox_event where id = $1',
              [eventId],
            )
          ).rows[0]?.seq ?? null,
        (s) => s !== null,
        1000,
      );
      expect(seq).not.toBeNull();
      expect(Date.now() - t0).toBeLessThanOrEqual(1000);
    } finally {
      await app.close();
    }
    expect(await waitFor(relayBackends, (n) => n === 0, 2000)).toBe(0);
    expect(timers()).toBeLessThanOrEqual(timersBefore); // setInterval poll relay dihentikan
  });
});
