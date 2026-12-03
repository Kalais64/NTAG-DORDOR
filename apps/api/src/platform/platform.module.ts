import { Global, Inject, Module } from '@nestjs/common';
import type { DynamicModule, OnApplicationShutdown } from '@nestjs/common';
import { APP_INTERCEPTOR, DiscoveryModule } from '@nestjs/core';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';

import { API_CONFIG } from './config/api-config.js';
import type { ApiConfig } from './config/api-config.js';
import { HealthController } from './http/health.controller.js';
import { IdempotencyInterceptor } from './idempotency/idempotency.interceptor.js';
import { IdempotencyNestInterceptor } from './idempotency/idempotency.nest.js';
import { TenantDb } from './tenancy/with-tenant.js';

export const PG_POOL = Symbol('PG_POOL');

/**
 * Fondasi bersama (global): pool role `app`, `TenantDb` (satu-satunya pintu data tenant), idempotensi, health.
 * Tidak mengimpor modul ERP (dependency-cruiser `platform-not-to-modules`).
 */
@Global()
@Module({})
export class PlatformModule implements OnApplicationShutdown {
  constructor(@Inject(PG_POOL) private readonly pool: pg.Pool) {}

  static forRoot(config: ApiConfig): DynamicModule {
    return {
      module: PlatformModule,
      imports: [DiscoveryModule],
      controllers: [HealthController],
      providers: [
        { provide: API_CONFIG, useValue: config },
        {
          provide: PG_POOL,
          useFactory: () => new pg.Pool({ connectionString: config.databaseUrl }),
        },
        {
          provide: TenantDb,
          useFactory: (pool: pg.Pool) => new TenantDb(drizzle({ client: pool })),
          inject: [PG_POOL],
        },
        {
          provide: IdempotencyInterceptor,
          useFactory: (db: TenantDb) =>
            new IdempotencyInterceptor(db, { lockTimeoutMs: config.idempotencyLockTimeoutMs }),
          inject: [TenantDb],
        },
        IdempotencyNestInterceptor,
        { provide: APP_INTERCEPTOR, useExisting: IdempotencyNestInterceptor },
      ],
      exports: [API_CONFIG, PG_POOL, TenantDb],
    };
  }

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}
