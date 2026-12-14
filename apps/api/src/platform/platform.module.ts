import { Global, Inject, Module } from '@nestjs/common';
import type { DynamicModule, OnApplicationShutdown } from '@nestjs/common';
import {
  APP_GUARD,
  APP_INTERCEPTOR,
  DiscoveryModule,
  DiscoveryService,
  MetadataScanner,
} from '@nestjs/core';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';

import { AccountAuth } from './account/account-auth.js';
import { AuthGuard } from './auth/auth.guard.js';
import { BackofficeAuthorizer } from './auth/permission-scope.js';
import { TokenService } from './auth/tokens.js';
import { withPoolErrorLog } from './db/pool-errors.js';
import { CLOCK, systemClock } from './clock/clock.js';
import type { Clock } from './clock/clock.js';
import { API_CONFIG } from './config/api-config.js';
import type { ApiConfig } from './config/api-config.js';
import { HealthController } from './http/health.controller.js';
import { IdempotencyInterceptor } from './idempotency/idempotency.interceptor.js';
import { IdempotencyNestInterceptor } from './idempotency/idempotency.nest.js';
import { OutboxWorkerHost, discoverOutboxHandlers } from './jobs/index.js';
import type { EventCatalog } from './jobs/index.js';
import { InProcessRelayWaker, OutboxHandlerRegistry, OutboxRelayHost } from './outbox/index.js';
import { ModuleGuard, ModulesController, ModuleStatus } from './modules/index.js';
import { PlatformSettings } from './settings/platform-settings.js';
import { SSE_OPTIONS, SseController, SseHub, DEFAULT_SSE_OPTIONS } from './sse/index.js';
import type { SseOptions } from './sse/index.js';
import { TenantDb } from './tenancy/with-tenant.js';

/**
 * Pool role `app`: privat untuk PlatformModule (tidak di-`exports` Nest). Modul ERP hanya memakai `TenantDb`;
 * pagar: `tenant-context-sources.test.ts` (QA-E3-01). Simbol diekspor TS hanya untuk test integrasi.
 */
export const PG_POOL = Symbol('PG_POOL');

export interface PlatformOptions {
  /** Test: jam palsu. */
  clock?: Clock;
  /** Test: heartbeat SSE lebih pendek, dsb. (produksi = aturan sistem `DEFAULT_SSE_OPTIONS`). */
  sse?: Partial<SseOptions>;
  /** Test: katalog event fixture untuk pagar startup handler (produksi = `EVENT_REGISTRY`, PLATFORM-009). */
  eventCatalog?: EventCatalog;
  /** Modul yang dirangkai akar komposisi (`app.module.ts`), mis. CoreDeviceModule penyedia `DeviceStatusPort`. */
  imports?: NonNullable<DynamicModule['imports']>;
}

/**
 * Fondasi bersama (global) sekaligus modul akar: pool role `app`, `TenantDb` (satu-satunya pintu data tenant),
 * jam, setelan platform, token, AuthGuard global, idempotensi, health. Tidak mengimpor modul ERP sendiri
 * (dependency-cruiser `platform-not-to-modules`); modul ERP dirangkai lewat `options.imports` oleh `app.module.ts`.
 * AuthGuard butuh `DEVICE_STATUS_PORT` + `USER_STATUS_PORT` + `PERMISSION_PORT` + `OUTLET_RESOLVER_PORT`: tanpa modul
 * penyedianya, app gagal saat startup.
 */
@Global()
@Module({})
export class PlatformModule implements OnApplicationShutdown {
  constructor(@Inject(PG_POOL) private readonly pool: pg.Pool) {}

  static forRoot(config: ApiConfig, options: PlatformOptions = {}): DynamicModule {
    const clock = options.clock ?? systemClock;
    return {
      module: PlatformModule,
      imports: [DiscoveryModule, ...(options.imports ?? [])],
      controllers: [HealthController, SseController, ModulesController],
      providers: [
        { provide: API_CONFIG, useValue: config },
        { provide: CLOCK, useValue: clock },
        {
          provide: PG_POOL,
          useFactory: () =>
            withPoolErrorLog(new pg.Pool({ connectionString: config.databaseUrl }), 'app'),
        },
        { provide: InProcessRelayWaker, useValue: new InProcessRelayWaker() },
        { provide: OutboxHandlerRegistry, useValue: new OutboxHandlerRegistry() },
        {
          provide: OutboxRelayHost,
          useFactory: (waker: InProcessRelayWaker, handlers: OutboxHandlerRegistry) =>
            new OutboxRelayHost(config.relayDatabaseUrl, config.outboxPollMs, waker, handlers),
          inject: [InProcessRelayWaker, OutboxHandlerRegistry],
        },
        {
          provide: TenantDb,
          useFactory: (pool: pg.Pool, waker: InProcessRelayWaker) =>
            new TenantDb(drizzle({ client: pool }), waker),
          inject: [PG_POOL, InProcessRelayWaker],
        },
        {
          provide: OutboxWorkerHost,
          useFactory: (
            db: TenantDb,
            pool: pg.Pool,
            handlers: OutboxHandlerRegistry,
            discovery: DiscoveryService,
            scanner: MetadataScanner,
            modules: ModuleStatus,
          ) =>
            new OutboxWorkerHost(
              db,
              handlers,
              config.bossDatabaseUrl === undefined
                ? undefined
                : { app: config.databaseUrl, boss: config.bossDatabaseUrl },
              () => discoverOutboxHandlers(discovery, scanner),
              {},
              { modules, catalog: options.eventCatalog },
              { db: drizzle({ client: pool }) },
            ),
          inject: [
            TenantDb,
            PG_POOL,
            OutboxHandlerRegistry,
            DiscoveryService,
            MetadataScanner,
            ModuleStatus,
          ],
        },
        { provide: PlatformSettings, useValue: new PlatformSettings(clock) },
        // CORE_IAM-005: fungsi login akun (sys_fn) tanpa konteks tenant, satu statement autocommit per panggilan.
        {
          provide: AccountAuth,
          useFactory: (pool: pg.Pool) => new AccountAuth(drizzle({ client: pool })),
          inject: [PG_POOL],
        },
        { provide: SSE_OPTIONS, useValue: { ...DEFAULT_SSE_OPTIONS, ...options.sse } },
        {
          provide: SseHub,
          useFactory: (relay: OutboxRelayHost) => {
            const hub = new SseHub();
            relay.onPublished(hub.publish);
            return hub;
          },
          inject: [OutboxRelayHost],
        },
        {
          provide: ModuleStatus,
          useFactory: (relay: OutboxRelayHost) => {
            const status = new ModuleStatus(clock);
            relay.onPublished(status.onPublished);
            return status;
          },
          inject: [OutboxRelayHost],
        },
        { provide: TokenService, useValue: new TokenService(config.keyring, clock) },
        {
          provide: IdempotencyInterceptor,
          useFactory: (db: TenantDb) =>
            new IdempotencyInterceptor(db, { lockTimeoutMs: config.idempotencyLockTimeoutMs }),
          inject: [TenantDb],
        },
        IdempotencyNestInterceptor,
        { provide: APP_INTERCEPTOR, useExisting: IdempotencyNestInterceptor },
        { provide: APP_GUARD, useClass: AuthGuard },
        { provide: APP_GUARD, useClass: ModuleGuard }, // setelah AuthGuard (urutan provider)
        BackofficeAuthorizer,
      ],
      exports: [
        API_CONFIG,
        CLOCK,
        TenantDb,
        PlatformSettings,
        ModuleStatus,
        AccountAuth,
        TokenService,
        OutboxHandlerRegistry,
        OutboxRelayHost,
        OutboxWorkerHost,
      ],
    };
  }

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}
