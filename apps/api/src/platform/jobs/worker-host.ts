import { Logger } from '@nestjs/common';
import type { OnApplicationBootstrap, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import type { DiscoveryService, MetadataScanner } from '@nestjs/core';
import { PgBoss } from 'pg-boss';
import type { ConstructorOptions, Job, JobResult } from 'pg-boss';

import { PGBOSS_SCHEMA } from '../db/migrate.js';
import type { OutboxHandlerRegistry } from '../outbox/index.js';
import type { Db, TenantDb } from '../tenancy/with-tenant.js';
import { MAINTENANCE_JOBS } from './maintenance/index.js';
import type { MaintenanceJob } from './maintenance/index.js';
import { OutboxHandlerConfigError, PermanentError } from './outbox-handler.js';
import { assertHandlers, outboxHandlerMetaOf } from './outbox-handler.js';
import type { BoundOutboxHandler, EventCatalog, OutboxHandlerFn } from './outbox-handler.js';
import { runOutboxJob } from './run-job.js';
import type { ModuleGate } from './run-job.js';

/** Aturan sistem (bukan setelan kafe): 5 retry dengan backoff, lalu `<handler>.dlq`. */
export const RETRY_LIMIT = 5;
/** Aturan sistem job pemeliharaan (PLATFORM-012): 3 retry dengan backoff, lalu `<queue>.dlq`. */
export const MAINTENANCE_RETRY_LIMIT = 3;
export const dlqName = (handler: string): string => `${handler}.dlq`;

/**
 * Retensi job di `<handler>.dlq` (aturan sistem): 365 hari. Di pg-boss 12 job dead letter tidak dikerjakan
 * worker (state `created`), jadi umurnya ditentukan `retentionSeconds` queue DLQ: `keep_until = now() +
 * retention` saat dipindah (plans.insertDeadLetterJob), lalu disapu pemeliharaan (plans.deletion: `state <
 * active AND keep_until < now()`). Bawaan 14 hari berarti bukti kegagalan + pointer redrive (`eventId`,
 * `tenantId`) hilang diam-diam sebelum operator tunggal sempat memeriksa (UI/CLI DLQ belum ada). Volume DLQ
 * kecil (hanya kegagalan), jadi setahun murah; event aslinya tetap di `outbox_event`. `deleteAfterSeconds`
 * (dihitung dari `completed_on`) tidak berlaku untuk job DLQ yang belum dikerjakan, jadi tetap bawaan.
 */
export const DLQ_RETENTION_SECONDS = 365 * 24 * 60 * 60;

/** `app` = login worker (fetch/complete/fail); `boss` = login `sys_boss` (pemeliharaan, penjadwal, queue). */
export interface WorkerUrls {
  readonly app: string;
  readonly boss: string;
}

/** Interval kecil hanya untuk test; produksi = bawaan pg-boss (kedaluwarsa job aktif dicek tiap klaim monitor). */
export interface WorkerTuning {
  readonly pollingIntervalSeconds?: number;
  readonly superviseIntervalSeconds?: number;
  readonly monitorIntervalSeconds?: number;
  readonly expireInSeconds?: number;
}

// ADR-001 Amandemen 1: semua instance tanpa migrasi (runMigrations), registrasi instance, statistik queue.
const QUIET = {
  schema: PGBOSS_SCHEMA,
  migrate: false,
  registerInstance: false,
  persistQueueStats: false,
} as const satisfies ConstructorOptions;

/** pg-boss menolak kunci ber-nilai `undefined` (`'x' in opts`), jadi kunci kosong dibuang. */
const defined = <T extends object>(o: T): T =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Data job tidak dipercaya: hanya UUID yang masuk log (cegah injeksi baris log lewat job palsu). */
const eventIdOf = (data: unknown) => {
  const id = (data as { eventId?: unknown } | null)?.eventId;
  return typeof id === 'string' && UUID.test(id) ? id : '?';
};

/** Kumpulkan method `@OutboxHandler` dari semua provider Nest. */
export function discoverOutboxHandlers(
  discovery: DiscoveryService,
  scanner: MetadataScanner,
): BoundOutboxHandler[] {
  const found: BoundOutboxHandler[] = [];
  for (const { instance } of discovery.getProviders()) {
    const proto = instance ? (Object.getPrototypeOf(instance) as object | null) : null;
    if (!proto) continue;
    for (const name of scanner.getAllMethodNames(proto)) {
      const meta = outboxHandlerMetaOf(proto, name);
      const fn = (instance as Record<string, unknown>)[name];
      if (meta && typeof fn === 'function')
        found.push({ meta, handle: (fn as OutboxHandlerFn).bind(instance) });
    }
  }
  return found;
}

/** PLATFORM-009: status modul per outlet (bawaan `ModuleStatus`) + katalog startup (bawaan `EVENT_REGISTRY`). */
export interface WorkerMatrix {
  readonly modules?: ModuleGate;
  readonly catalog?: EventCatalog;
}

/** Job pemeliharaan tanpa tenant (PLATFORM-012): memakai `Db` autocommit pool `app`, tanpa TenantContext. */
export interface MaintenanceHostOptions {
  readonly db: Db;
  readonly jobs?: readonly MaintenanceJob[];
}

/**
 * Worker event (PLATFORM-007). Saat init: handler didaftarkan ke registry relay, lalu instance pemeliharaan
 * `sys_boss` (supervise + schedule, tanpa work) membuat queue + DLQ. Saat bootstrap: instance worker `app`
 * memproses tiap queue; queue yang tidak ada = startup gagal.
 */
export class OutboxWorkerHost
  implements OnModuleInit, OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly log = new Logger('OutboxWorker');
  private handlers: BoundOutboxHandler[] = [];
  private maintenance: PgBoss | undefined;
  private worker: PgBoss | undefined;

  constructor(
    private readonly db: TenantDb,
    private readonly registry: OutboxHandlerRegistry,
    private readonly urls: WorkerUrls | undefined,
    private readonly discover: () => BoundOutboxHandler[],
    private readonly tuning: WorkerTuning = {},
    private readonly matrix: WorkerMatrix = {},
    private readonly maintenanceHost?: MaintenanceHostOptions,
  ) {}

  private get maintenanceJobs(): readonly MaintenanceJob[] {
    return this.maintenanceHost ? (this.maintenanceHost.jobs ?? MAINTENANCE_JOBS) : [];
  }

  async onModuleInit(): Promise<void> {
    this.handlers = this.discover();
    assertHandlers(this.handlers, this.matrix.catalog);
    for (const { meta } of this.handlers) this.registry.register(meta.event, meta.name);
    if (!this.urls) {
      this.log.warn('OUTBOX_WORKER=off: worker event tidak berjalan');
      return;
    }
    const boss = (this.maintenance = this.boss({
      connectionString: this.urls.boss,
      max: 2,
      supervise: true,
      schedule: true,
      ...defined({
        superviseIntervalSeconds: this.tuning.superviseIntervalSeconds,
        monitorIntervalSeconds: this.tuning.monitorIntervalSeconds,
      }),
    }));
    await boss.start();
    for (const { meta } of this.handlers) {
      const dlq = { retentionSeconds: DLQ_RETENTION_SECONDS };
      await boss.createQueue(dlqName(meta.name), dlq);
      await boss.updateQueue(dlqName(meta.name), dlq); // DLQ lama ikut retensi terbaru
      const policy = {
        retryLimit: RETRY_LIMIT,
        retryBackoff: true,
        deadLetter: dlqName(meta.name),
        expireInSeconds: this.tuning.expireInSeconds ?? 900,
      };
      await boss.createQueue(meta.name, policy); // tanpa `partition: true` (GRANT hanya job/job_common)
      await boss.updateQueue(meta.name, policy); // queue lama ikut aturan terbaru
    }
    for (const job of this.maintenanceJobs) {
      const dlq = { retentionSeconds: DLQ_RETENTION_SECONDS };
      await boss.createQueue(dlqName(job.queue), dlq);
      await boss.updateQueue(dlqName(job.queue), dlq);
      const policy = {
        retryLimit: MAINTENANCE_RETRY_LIMIT,
        retryBackoff: true,
        deadLetter: dlqName(job.queue),
        expireInSeconds: this.tuning.expireInSeconds ?? 900,
      };
      await boss.createQueue(job.queue, policy);
      await boss.updateQueue(job.queue, policy);
      await boss.schedule(job.queue, job.cron, {}, { tz: job.tz });
    }
  }

  async onApplicationBootstrap(): Promise<void> {
    if (!this.urls || (this.handlers.length === 0 && this.maintenanceJobs.length === 0)) return;
    const boss = (this.worker = this.boss({
      connectionString: this.urls.app,
      max: 3,
      supervise: false,
      schedule: false,
    }));
    await boss.start();
    const names = [
      ...this.handlers.flatMap(({ meta }) => [meta.name, dlqName(meta.name)]),
      ...this.maintenanceJobs.flatMap((j) => [j.queue, dlqName(j.queue)]),
    ];
    const present = new Set((await boss.getQueues(names)).map((q) => q.name));
    const missing = names.filter((n) => !present.has(n));
    if (missing.length)
      throw new OutboxHandlerConfigError(`queue tidak ada: ${missing.join(', ')}`);
    for (const h of this.handlers) {
      await boss.work(
        h.meta.name,
        {
          batchSize: 1,
          perJobResults: true,
          ...defined({ pollingIntervalSeconds: this.tuning.pollingIntervalSeconds }),
        },
        (jobs) => Promise.all(jobs.map((job) => this.process(h, job))),
      );
    }
    if (this.maintenanceHost) {
      const maintenanceDb = this.maintenanceHost.db;
      for (const job of this.maintenanceJobs) {
        await boss.work(
          job.queue,
          {
            batchSize: 1,
            perJobResults: true,
            ...defined({ pollingIntervalSeconds: this.tuning.pollingIntervalSeconds }),
          },
          (jobs) =>
            Promise.all(jobs.map((pgJob) => this.processMaintenance(maintenanceDb, job, pgJob))),
        );
      }
    }
  }

  async onApplicationShutdown(): Promise<void> {
    const [worker, maintenance] = [this.worker, this.maintenance];
    this.worker = this.maintenance = undefined;
    await worker?.stop({ graceful: true, timeout: 10_000 });
    await maintenance?.stop({ graceful: false });
  }

  /** Satu job → status pg-boss. Log DLQ: `eventId`, `handler`, alasan; tanpa payload. */
  private async process(h: BoundOutboxHandler, job: Job<unknown>): Promise<JobResult> {
    const ref = `eventId=${eventIdOf(job.data)} handler=${h.meta.name}`;
    try {
      await runOutboxJob(this.db, h, job.data, this.matrix.modules);
      return { id: job.id, status: 'completed' };
    } catch (err) {
      const output = { message: message(err) };
      if (err instanceof PermanentError) {
        this.log.error(
          `job ke ${dlqName(h.meta.name)} tanpa retry (galat permanen): ${ref} alasan=${output.message}`,
        );
        return { id: job.id, status: 'deadletter', output };
      }
      if (job.retryCount >= RETRY_LIMIT)
        this.log.error(
          `job ke ${dlqName(h.meta.name)} setelah ${String(RETRY_LIMIT)} retry: ${ref} alasan=${output.message}`,
        );
      return { id: job.id, status: 'failed', output };
    }
  }

  /** Satu job pemeliharaan → status pg-boss. `run_id` = id job pg-boss; tanpa TenantContext. */
  private async processMaintenance(
    db: Db,
    spec: MaintenanceJob,
    job: Job<unknown>,
  ): Promise<JobResult> {
    try {
      const result = await spec.run(db, job.id);
      return { id: job.id, status: 'completed', output: result.counts };
    } catch (err) {
      const output = { message: message(err) };
      if (job.retryCount >= MAINTENANCE_RETRY_LIMIT) {
        this.log.error(
          `job ke ${dlqName(spec.queue)} setelah ${String(MAINTENANCE_RETRY_LIMIT)} retry: ` +
            `run_id=${job.id} queue=${spec.queue} alasan=${output.message}`,
        );
      }
      return { id: job.id, status: 'failed', output };
    }
  }

  private boss(opts: ConstructorOptions): PgBoss {
    const boss = new PgBoss({ ...QUIET, ...opts });
    boss.on('error', (err: unknown) => {
      this.log.error(`pg-boss: ${message(err)}`);
    });
    return boss;
  }
}
