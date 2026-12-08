// PLATFORM-009 AC2–AC3: ModuleGuard `@RequiresModule` lewat HTTP (Fastify inject, Postgres asli, role app, relay aktif).
// AC2 403 MODULE_INACTIVE tanpa efek/idempotency_record → aktif + `OutletModuleEnabled` terbit → 200 tanpa menunggu TTL;
// tanpa event berlaku ≤60 dtk (jam palsu). AC3 isolasi tenant: cache & baris B tidak terlihat dari A; 404 lintas tenant.
import { Controller, Module, Post } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { OUTLET_MODULE_ENABLED, OutletModulesResponseSchema } from '@seduhin/contracts';
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import { eq, sql } from 'drizzle-orm';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { appModule } from '../src/app.module.js';
import { TokenService } from '../src/platform/auth/index.js';
import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { createApp } from '../src/platform/http/create-app.js';
import { Idempotent } from '../src/platform/idempotency/index.js';
import {
  MODULE_CACHE_TTL_MS,
  ModuleStatus,
  RequiresModule,
} from '../src/platform/modules/index.js';
import { outletModule } from '../src/platform/modules/schema.js';
import { outbox } from '../src/platform/outbox/index.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import { TenantDb } from '../src/platform/tenancy/with-tenant.js';
import { testConfig } from './auth-support.js';
import { seedIam } from './iam-support.js';
import { startHarness } from './support.js';
import type { Harness } from './support.js';

const I = E1_IDS;
let now = new Date('2026-12-02T01:05:00Z');
const clock = { now: () => now };
let calls = 0;

@Controller('test-kds')
class KdsTestController {
  @Post('tickets')
  @RequiresModule('MOD_KDS')
  @Idempotent('test.kds_ticket')
  ticket() {
    calls += 1;
    return { ok: true };
  }
}
@Module({ controllers: [KdsTestController] })
class KdsTestModule {}

let h: Harness;
let admin: pg.Client;
let app: NestFastifyApplication;
let tokens: TokenService;

const SARI = {
  sub: I.user.Sari,
  tid: I.tenant.A,
  oid: I.outlet.A_SNP,
  did: I.device.A_SNP_K1,
  ver: 1,
};
const DEWI = {
  sub: I.userB.Dewi,
  tid: I.tenant.B,
  oid: I.outlet.B_SNP,
  did: I.deviceB.B_SNP_K1,
  ver: 1,
};
const bearer = async (w: typeof SARI) => `Bearer ${(await tokens.signAccess(w)).token}`;
const inject = (method: 'GET' | 'POST', url: string, authorization?: string) =>
  app
    .getHttpAdapter()
    .getInstance()
    .inject({
      method,
      url,
      headers: { ...(authorization ? { authorization } : {}), 'idempotency-key': uuidv7() },
    });
const kds = async (w = SARI) => inject('POST', '/api/test-kds/tickets', await bearer(w));
const records = async () =>
  (
    await admin.query<{ n: number }>(
      `select count(*)::int as n from platform.idempotency_record where scope = 'test.kds_ticket'`,
    )
  ).rows[0]?.n;

async function setKds(tenantId: string, outletId: string, enabled: boolean, publish = false) {
  const db = publish ? app.get(TenantDb) : h.tenantDb;
  return db.withTenant(forSeed(tenantId, { outletId }), async (tx) => {
    await tx
      .insert(outletModule)
      .values({ id: uuidv7(), tenantId, outletId, module: 'MOD_KDS', enabled })
      .onConflictDoUpdate({
        target: [outletModule.tenantId, outletModule.outletId, outletModule.module],
        set: { enabled },
      });
    if (!publish) return undefined;
    return (
      await outbox.add(tx, { ...OUTLET_MODULE_ENABLED, payload: { outletId, module: 'MOD_KDS' } })
    ).eventId;
  });
}

beforeAll(async () => {
  h = await startHarness({ seed: false });
  await seedIam(h, h.tenantDb);
  admin = await h.db.connect('admin');
  const config = testConfig(h.db.url('app'), {
    OUTBOX_RELAY: 'on',
    SYS_RELAY_DATABASE_URL: h.db.url('sys_relay'),
    OUTBOX_WORKER: 'on', // relay hidup wajib bersama worker (PLATFORM-007)
    SYS_BOSS_DATABASE_URL: h.db.url('sys_boss'),
    OUTBOX_POLL_MS: '60000', // invalidasi hanya lewat waker pasca-commit, bukan poll
  });
  app = await createApp(appModule(config, { clock, extraImports: [KdsTestModule] }), {
    corsOrigins: [],
    logger: false,
  });
  tokens = app.get(TokenService);
  await setKds(I.tenant.A, I.outlet.A_SNP, false);
  await setKds(I.tenant.B, I.outlet.B_SNP, true);
});
afterAll(async () => {
  await app.close();
  await admin.end();
  await h.stop();
});

describe('AC2 ModuleGuard', () => {
  it('KDS nonaktif → 403 MODULE_INACTIVE sebelum controller, tanpa idempotency_record; tanpa token → 401', async () => {
    const res = await kds();
    expect(res.statusCode).toBe(403);
    expect(res.json<{ code: string }>().code).toBe('MODULE_INACTIVE');
    expect(calls).toBe(0);
    expect(await records()).toBe(0);
    expect((await inject('POST', '/api/test-kds/tickets')).statusCode).toBe(401);
  });

  it('diaktifkan + OutletModuleEnabled terbit → 200 tanpa menunggu TTL; tanpa event berlaku ≤60 dtk', async () => {
    const eventId = await setKds(I.tenant.A, I.outlet.A_SNP, true, true);
    await expect
      .poll(
        async () =>
          (
            await admin.query(
              'select 1 from platform.outbox_event where id = $1 and seq is not null',
              [eventId],
            )
          ).rowCount,
      )
      .toBe(1);
    await expect.poll(async () => (await kds()).statusCode).toBe(201);
    expect(calls).toBeGreaterThan(0);

    await setKds(I.tenant.A, I.outlet.A_SNP, false); // tanpa event: cache bertahan sampai TTL
    expect((await kds()).statusCode).toBe(201);
    now = new Date(now.getTime() + MODULE_CACHE_TTL_MS);
    expect((await kds()).statusCode).toBe(403);
  });
});

describe('AC3 isolasi tenant', () => {
  it('KDS aktif di B·SNP, nonaktif di A·SNP: A 403, B 201; cache A tidak terisi dari baris B', async () => {
    expect((await kds(SARI)).statusCode).toBe(403);
    expect((await kds(DEWI)).statusCode).toBe(201);
    const status = app.get(ModuleStatus);
    const seenByA = await app
      .get(TenantDb)
      .withTenant(forSeed(I.tenant.A), (tx) =>
        tx.select().from(outletModule).where(eq(outletModule.outletId, I.outlet.B_SNP)),
      );
    expect(seenByA).toEqual([]);
    // facade dengan konteks A tidak melihat B·SNP walau outletId B diberikan
    expect(
      await app
        .get(TenantDb)
        .withTenant(forSeed(I.tenant.A), (tx) => status.isEnabled(tx, I.outlet.B_SNP, 'MOD_KDS')),
    ).toBe(false);
    expect(
      await app.get(TenantDb).withTenant(forSeed(I.tenant.A), (tx) =>
        tx
          .select({ n: sql<number>`count(*)::int` })
          .from(outletModule)
          .where(eq(outletModule.module, 'MOD_KDS')),
      ),
    ).toEqual([{ n: 1 }]);
  });

  it('GET /outlets/:id/modules: outlet sendiri → status modul tersedia; outlet tenant lain → 404', async () => {
    const own = await inject('GET', `/api/outlets/${I.outlet.B_SNP}/modules`, await bearer(DEWI));
    expect(own.statusCode).toBe(200);
    expect(OutletModulesResponseSchema.parse(own.json())).toEqual({
      modules: [
        { code: 'MOD_TABLE_QR', enabled: false, config: {} },
        { code: 'MOD_KDS', enabled: true, config: {} },
      ],
    });
    for (const oid of [I.outlet.B_SNP, I.outlet.A_KMG]) {
      const res = await inject('GET', `/api/outlets/${oid}/modules`, await bearer(SARI));
      expect({ oid, status: res.statusCode }).toEqual({ oid, status: 404 });
    }
  });
});
