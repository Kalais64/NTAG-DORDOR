import { Logger } from '@nestjs/common';
import type { OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import pg from 'pg';
import { PgBoss } from 'pg-boss';

import { PGBOSS_SCHEMA } from '../db/migrate.js';
import { withPoolErrorLog } from '../db/pool-errors.js';
import type { OutboxHandlerRegistry } from './handler-registry.js';
import { OutboxRelay } from './relay.js';
import type { RelayPublished } from './relay.js';
import type { RelayWaker } from './relay-waker.js';

/**
 * Relay di proses API (pool `sys_relay` sendiri, 2 koneksi). pg-boss di sini hanya pengirim: tanpa migrasi,
 * pemeliharaan, penjadwal, registrasi instance, maupun statistik (ADR-001 Amandemen 1 butir 2).
 */
export class OutboxRelayHost implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly listeners: ((batch: readonly RelayPublished[]) => void)[] = [];
  private running: { relay: OutboxRelay; pool: pg.Pool; boss: PgBoss } | undefined;

  constructor(
    private readonly relayUrl: string | undefined,
    private readonly pollMs: number,
    private readonly waker: RelayWaker,
    private readonly handlers: OutboxHandlerRegistry,
  ) {}

  /** Pelanggan `RelayPublished` (SSE, cache ModuleGuard); dipanggil setelah commit relay. */
  onPublished(cb: (batch: readonly RelayPublished[]) => void): void {
    this.listeners.push(cb);
  }

  async onApplicationBootstrap(): Promise<void> {
    if (this.relayUrl === undefined) {
      new Logger('OutboxRelay').warn('OUTBOX_RELAY=off: relay outbox tidak berjalan');
      return;
    }
    const pool = withPoolErrorLog(
      new pg.Pool({ connectionString: this.relayUrl, max: 2 }),
      'relay',
    );
    const boss = new PgBoss({
      connectionString: this.relayUrl,
      schema: PGBOSS_SCHEMA,
      max: 1,
      migrate: false,
      supervise: false,
      schedule: false,
      registerInstance: false,
      persistQueueStats: false,
    });
    await boss.start();
    const relay = new OutboxRelay(pool, boss, this.handlers, {
      onPublished: (batch) => {
        for (const cb of this.listeners) {
          try {
            cb(batch); // satu pelanggan gagal tidak menghalangi pelanggan lain
          } catch (err) {
            new Logger('OutboxRelay').error(`pelanggan RelayPublished gagal: ${String(err)}`);
          }
        }
      },
    });
    relay.start(this.waker, this.pollMs);
    this.running = { relay, pool, boss };
  }

  async onApplicationShutdown(): Promise<void> {
    if (!this.running) return;
    const { relay, pool, boss } = this.running;
    this.running = undefined;
    await relay.stop();
    await boss.stop({ graceful: false });
    await pool.end();
  }
}
