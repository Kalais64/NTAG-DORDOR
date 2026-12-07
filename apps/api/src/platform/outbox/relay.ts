import { Logger } from '@nestjs/common';
import { EVENT_REGISTRY, eventKey } from '@seduhin/contracts';
import type pg from 'pg';
import type { PgBoss } from 'pg-boss';

import type { OutboxHandlerRegistry } from './handler-registry.js';
import type { RelayWaker } from './relay-waker.js';

/** Event yang terbit, diteruskan setelah commit relay (SSE PLATFORM-008, cache ModuleGuard PLATFORM-009). */
export interface RelayPublished {
  readonly seq: bigint;
  readonly eventId: string;
  readonly tenantId: string;
  readonly outletId: string | null;
  readonly type: string;
  readonly version: number;
  readonly occurredAt: Date;
  /** Payload wire (jsonb); SSE hanya mengambil `ref` lewat proyeksi registry, tidak meneruskannya ke klien. */
  readonly payload: unknown;
}
/** `PgBoss.send`; opsi `db` = koneksi transaksi relay, jadi job ikut commit/rollback (ADR-001 §7). */
export type JobSender = Pick<PgBoss, 'send'>;
type Log = Pick<Logger, 'warn' | 'error'>;
export interface OutboxRelayOptions {
  readonly batchSize?: number;
  readonly logger?: Log;
  readonly onPublished?: (batch: readonly RelayPublished[]) => void;
}

// Kunci advisory per transaksi: satu relay aktif lintas instance, dilepas otomatis saat commit/rollback.
const LOCK_SQL = `select pg_try_advisory_xact_lock(hashtext('platform.outbox_relay')) as ok`;
// PG ≥ 9.6 mengevaluasi fungsi volatile di target list SETELAH order by/limit: `seq` naik sesuai urutan.
const PUBLISH_SQL = `with batch as (
    select id, nextval('platform.outbox_event_seq') as seq from platform.outbox_event
     where seq is null order by occurred_at, id limit $1)
  update platform.outbox_event e set seq = batch.seq, published_at = now()
    from batch where e.id = batch.id and e.seq is null
  returning e.id as "eventId", e.tenant_id as "tenantId", e.outlet_id as "outletId", e.type, e.version,
            e.occurred_at as "occurredAt", e.payload, e.seq::text as seq`;
const STALE_SQL = `select coalesce(min(occurred_at) < now() - interval '30 seconds', false) as stale
  from platform.outbox_event where seq is null`;

/**
 * Relay outbox tunggal (ADR-001 §5, PLATFORM-006), koneksi `sys_relay`. Per siklus SATU transaksi: kunci advisory
 * (gagal → lewati) → ≤`batchSize` event `pending` diberi `seq` + `published_at` → job per (event, handler) →
 * commit. Galat di langkah mana pun = rollback seluruh batch (`seq` terpakai jadi celah), dicoba siklus berikutnya.
 */
export class OutboxRelay {
  private readonly batchSize: number;
  private readonly log: Log;
  private running: Promise<void> | undefined;
  private again = false;
  private stopped = false;
  private timer: NodeJS.Timeout | undefined;
  private unsubscribe: (() => void) | undefined;

  constructor(
    private readonly pool: pg.Pool,
    private readonly sender: JobSender,
    private readonly handlers: OutboxHandlerRegistry,
    private readonly opts: OutboxRelayOptions = {},
  ) {
    this.batchSize = opts.batchSize ?? 100;
    this.log = opts.logger ?? new Logger('OutboxRelay');
  }

  /** Bangun lewat `waker` (pasca-commit) + poll cadangan tiap `pollMs`. */
  start(waker: RelayWaker, pollMs: number): void {
    this.unsubscribe = waker.onWake(this.kick);
    this.timer = setInterval(this.kick, pollMs);
    this.kick();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearInterval(this.timer);
    this.unsubscribe?.();
    await this.running;
  }

  /** Bangun saat siklus berjalan digabung menjadi satu siklus tambahan (bangun di sela akhir loop tidak hilang). */
  readonly kick = (): void => {
    this.again = !this.stopped;
    this.running ??= this.drain().finally(() => {
      this.running = undefined;
      if (this.again) this.kick();
    });
  };

  private async drain(): Promise<void> {
    while (this.again) {
      this.again = false;
      const n = await this.runOnce().catch((err: unknown) => this.fail(err));
      if (n === this.batchSize && !this.stopped) this.again = true;
    }
  }

  private fail(err: unknown): 0 {
    this.log.error(`relay outbox gagal, batch di-rollback: ${String(err)}`);
    return 0;
  }

  /** Satu siklus. `null` = relay lain memegang kunci; selain itu jumlah event terbit (0 juga saat galat). */
  async runOnce(): Promise<number | null> {
    const client = await this.pool.connect();
    let batch: RelayPublished[] | null;
    try {
      batch = await this.publish(client);
      client.release();
    } catch (err) {
      await client.query('rollback').catch(() => undefined);
      client.release(true); // koneksi bisa rusak: buang, jangan kembalikan ke pool
      return this.fail(err);
    }
    try {
      if (batch?.length) this.opts.onPublished?.(batch); // batch sudah commit: galat pelanggan hanya dicatat
    } catch (err) {
      this.log.error(`pelanggan RelayPublished gagal: ${String(err)}`);
    }
    return batch?.length ?? null;
  }

  private async publish(client: pg.PoolClient): Promise<RelayPublished[] | null> {
    await client.query('begin');
    if (!(await client.query<{ ok: boolean }>(LOCK_SQL)).rows[0]?.ok) {
      await client.query('rollback');
      return null;
    }
    const { rows } = await client.query<RelayPublished & { seq: string }>(PUBLISH_SQL, [
      this.batchSize,
    ]);
    const batch = rows
      .map((r) => ({ ...r, seq: BigInt(r.seq) }))
      .sort((a, b) => (a.seq < b.seq ? -1 : 1));
    const db = { executeSql: (text: string, values?: unknown[]) => client.query(text, values) };
    for (const e of batch) {
      const key = eventKey(e.type, e.version);
      if (!EVENT_REGISTRY.has(key)) {
        this.log.error(`event ${key} ${e.eventId} tidak terdaftar: seq diisi, job tidak dikirim`);
        continue;
      }
      for (const queue of this.handlers.queuesFor(key))
        await this.sender.send(queue, { eventId: e.eventId, tenantId: e.tenantId }, { db });
    }
    if ((await client.query<{ stale: boolean }>(STALE_SQL)).rows[0]?.stale)
      this.log.warn('event outbox pending tertua > 30 dtk');
    await client.query('commit');
    return batch;
  }
}
