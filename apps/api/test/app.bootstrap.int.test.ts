// PLATFORM-007 AC5 (app.bootstrap): wiring `PlatformModule` → `OutboxWorkerHost`. Handler `@OutboxHandler` ditemukan
// lewat DI, queue + DLQ dibuat `sys_boss`, dua instance pg-boss dengan opsi ADR-001 Amandemen 1; startup gagal bila
// nama handler ganda, pasangan (event, modul) di luar `listeners` (PLATFORM-009 AC4), atau queue handler tidak ada.
import { Injectable, Module } from '@nestjs/common';
import { EVENT_REGISTRY } from '@seduhin/contracts';
import type pg from 'pg';
import type * as PgBossModule from 'pg-boss';
import type { ConstructorOptions } from 'pg-boss';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { appModule } from '../src/app.module.js';
import { PGBOSS_SCHEMA } from '../src/platform/db/migrate.js';
import { createApp } from '../src/platform/http/create-app.js';
import {
  OutboxHandler,
  OutboxHandlerConfigError,
  OutboxWorkerHost,
} from '../src/platform/jobs/index.js';
import type { EventCatalog, OutboxHandlerMeta } from '../src/platform/jobs/index.js';
import { OutboxHandlerRegistry } from '../src/platform/outbox/index.js';
import { testConfig } from './auth-support.js';
import { startHarness } from './support.js';
import type { Harness } from './support.js';
import { ECHO, FAST, TEST_CATALOG, echo } from './worker-support.js';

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
const config = () =>
  testConfig(h.db.url('app'), {
    OUTBOX_WORKER: 'on',
    SYS_BOSS_DATABASE_URL: h.db.url('sys_boss'),
  });
const moduleWith = (...metas: OutboxHandlerMeta[]) => {
  const providers = metas.map((m) => {
    @Injectable()
    class Handlers {
      @OutboxHandler(m)
      handle(): Promise<void> {
        return Promise.resolve();
      }
    }
    return Handlers;
  });
  @Module({ providers })
  class HandlersModule {}
  return HandlersModule;
};
const boot = (mod: unknown, eventCatalog: EventCatalog = TEST_CATALOG) =>
  createApp(appModule(config(), { extraImports: [mod as never], eventCatalog }), {
    corsOrigins: [],
    logger: false,
  });
const bossBackends = async () =>
  (
    await admin.query<{ n: number }>(
      `select count(*)::int as n from pg_stat_activity where usename = 'sys_boss' and datname = current_database()`,
    )
  ).rows[0]?.n;
const meta = (name: string, module = 'CORE_POS', event = 'ShiftOpened@1'): OutboxHandlerMeta =>
  ({ event, name, module }) as OutboxHandlerMeta;

beforeAll(async () => {
  h = await startHarness({ seed: false });
  admin = await h.db.connect('admin');
});
afterAll(async () => {
  await h.stop();
});

describe('AC5 startup worker (app.bootstrap)', () => {
  it('handler DI → registry relay, queue + DLQ dari sys_boss, opsi instance sesuai Amandemen 1, close bersih', async () => {
    bossOptions.length = 0;
    const app = await boot(moduleWith(meta(ECHO)));
    try {
      expect(app.get(OutboxHandlerRegistry).queuesFor('ShiftOpened@1')).toEqual([ECHO]);
      const { rows } = await admin.query(
        `select name, retry_limit, dead_letter from pgboss.queue where name like 'core-%' order by name`,
      );
      // Handler inti asli (CORE_POS-004, pendengar OutletCreated@1) ikut ditemukan lewat DI.
      const queue = (name: string): unknown[] => [
        { name, retry_limit: 5, dead_letter: `${name}.dlq` },
        expect.objectContaining({ name: `${name}.dlq`, dead_letter: null }) as unknown,
      ];
      expect(rows).toEqual([
        ...queue('core-pos.outlet-defaults'),
        ...queue(ECHO),
        ...queue('core-shift.outlet-defaults'),
      ]);
      const common = {
        schema: PGBOSS_SCHEMA,
        migrate: false,
        registerInstance: false,
        persistQueueStats: false,
      };
      expect(bossOptions).toEqual([
        {
          ...common,
          connectionString: h.db.url('sys_boss'),
          max: 2,
          supervise: true,
          schedule: true,
        },
        { ...common, connectionString: h.db.url('app'), max: 3, supervise: false, schedule: false },
      ]);
      expect(await bossBackends()).toBeGreaterThan(0);
    } finally {
      await app.close();
    }
    expect(await bossBackends()).toBe(0);
  });

  it('nama handler ganda → createApp gagal', async () => {
    await expect(boot(moduleWith(meta(ECHO), meta(ECHO)))).rejects.toThrow(/nama handler ganda/);
  });

  it('handler modul opsional / nama tanpa prefiks modul → createApp gagal', async () => {
    await expect(boot(moduleWith(meta('mod-kds.ticket', 'MOD_KDS')))).rejects.toThrow(
      OutboxHandlerConfigError,
    );
    await expect(boot(moduleWith(meta('core-shift.salah-modul')))).rejects.toThrow(
      /core-pos\.<aksi>/,
    );
  });

  it('PLATFORM-009 AC4: pasangan (event, modul) di luar listeners / modul tak terdaftar → createApp gagal', async () => {
    // Katalog produksi: belum ada pendengar, jadi handler inti pun ditolak sampai `listeners` ditambah bersama handlernya.
    await expect(boot(moduleWith(meta(ECHO)), EVENT_REGISTRY)).rejects.toThrow(
      /CORE_POS bukan pendengar ShiftOpened@1/,
    );
    await expect(
      boot(moduleWith(meta('mod-kds.paid', 'MOD_KDS', 'OrderPaid@1')), EVENT_REGISTRY),
    ).rejects.toThrow(/MOD_KDS bukan pendengar OrderPaid@1/);
    await expect(boot(moduleWith(meta('mod-x.paid', 'MOD_X', 'OrderPaid@1')))).rejects.toThrow(
      /modul MOD_X tidak terdaftar/,
    );
    await expect(boot(moduleWith(meta('mod-crm.paid', 'MOD_CRM', 'OrderPaid@1')))).rejects.toThrow(
      /MOD_CRM belum tersedia/,
    );
  });

  it('PLATFORM-009 AC4: handler modul opsional terdaftar di listeners → app start, queue dibuat', async () => {
    const app = await boot(moduleWith(meta('mod-kds.test', 'MOD_KDS', 'OrderPaid@1')));
    try {
      expect(app.get(OutboxHandlerRegistry).queuesFor('OrderPaid@1')).toEqual(['mod-kds.test']);
    } finally {
      await app.close();
    }
  });

  it('queue handler hilang sebelum worker mulai → startup gagal', async () => {
    const host = new OutboxWorkerHost(
      h.tenantDb,
      new OutboxHandlerRegistry(),
      { app: h.db.url('app'), boss: h.db.url('sys_boss') },
      () => [echo({ attempts: 0, steps: ['ok'] })],
      FAST,
      { catalog: TEST_CATALOG },
    );
    try {
      await host.onModuleInit();
      await admin.query(`select pgboss.delete_queue($1)`, [ECHO]);
      await expect(host.onApplicationBootstrap()).rejects.toThrow(`queue tidak ada: ${ECHO}`);
    } finally {
      await host.onApplicationShutdown();
    }
  });
});
