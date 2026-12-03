// PR 0 · adapter Nest idempotensi lewat HTTP (Fastify inject) di Postgres asli: replay + header, 400/422/409,
// parameter path ikut di-hash, pemindaian handler saat startup. Konteks tenant di sini dari guard uji (forSeed).
import { Controller, Get, Injectable, Module, Param, Post, UseGuards } from '@nestjs/common';
import type { CanActivate, ExecutionContext } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { ApiErrorSchema } from '@seduhin/contracts';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { appModule } from '../src/app.module.js';
import { loadApiConfig } from '../src/platform/config/api-config.js';
import { uuidv7 } from '../src/platform/db/uuidv7.js';
import { createApp } from '../src/platform/http/create-app.js';
import { setRequestTenant } from '../src/platform/http/request-context.js';
import { Idempotent, IdempotencyConfigError } from '../src/platform/idempotency/index.js';
import {
  IdempotencyNestInterceptor,
  IdempotencyTx,
} from '../src/platform/idempotency/idempotency.nest.js';
import { forSeed } from '../src/platform/tenancy/for-seed.js';
import type { Tx } from '../src/platform/tenancy/with-tenant.js';
import { A, B, startHarness } from './support.js';
import type { Harness } from './support.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let calls = 0;

/** Guard uji: tenant dari header `x-test-tenant` (A/B). Produksi: AuthGuard dari token. */
@Injectable()
class TestTenantGuard implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<{ headers: Record<string, string | undefined> }>();
    setRequestTenant(req, forSeed(req.headers['x-test-tenant'] === 'B' ? B.tenant : A.tenant));
    return true;
  }
}

@Controller('t')
@UseGuards(TestTenantGuard)
class ItemsController {
  @Post('orders/:id/pay')
  @Idempotent('test.pay')
  async pay(@Param('id') id: string, @IdempotencyTx() tx: Tx) {
    calls += 1;
    await tx.execute(
      sql`insert into platform.audit_log (id, tenant_id, action, entity_type, entity_id)
          values (${uuidv7()}, platform.current_tenant_id(), 'test.pay', 'order', ${id})`,
    );
    if (id === 'slow') await sleep(600);
    return { orderId: id, call: calls };
  }
}
@Module({ controllers: [ItemsController], providers: [TestTenantGuard] })
// eslint-disable-next-line @typescript-eslint/no-extraneous-class -- kelas @Module Nest memang kosong (lihat Usulan allowWithDecorator)
class ItemsModule {}

let h: Harness;
let app: NestFastifyApplication;

beforeAll(async () => {
  h = await startHarness();
  const config = loadApiConfig({
    DATABASE_URL: h.db.url('app'),
    API_IDEMPOTENCY_LOCK_TIMEOUT_MS: '200',
  });
  const root = appModule(config);
  app = await createApp(
    { ...root, imports: [...(root.imports ?? []), ItemsModule] },
    {
      corsOrigins: [],
      logger: false,
    },
  );
});
afterAll(async () => {
  await app.close();
  await h.stop();
});

const pay = (id: string, key: string | undefined, body: object, tenant: 'A' | 'B' = 'A') =>
  app
    .getHttpAdapter()
    .getInstance()
    .inject({
      method: 'POST',
      url: `/api/t/orders/${id}/pay`,
      payload: body,
      headers: {
        'x-test-tenant': tenant,
        ...(key === undefined ? {} : { 'idempotency-key': key }),
      },
    });
const codeOf = (res: { json(): unknown }) => ApiErrorSchema.parse(res.json()).code;

describe('adapter Nest idempotensi (HTTP)', () => {
  it('pemindaian startup mendaftarkan handler @Idempotent dari fungsi final', () => {
    const scan = app.get(IdempotencyNestInterceptor);
    expect(scan.registeredScope(Reflect.get(ItemsController.prototype, 'pay'))).toBe('test.pay');
  });

  it('kunci sama 2× → respons identik + Idempotent-Replayed: true, handler 1×', async () => {
    const key = uuidv7();
    const before = calls;
    const first = await pay('o1', key, { amount: 80_500 });
    const second = await pay('o1', key, { amount: 80_500 });
    expect(first.statusCode).toBe(201);
    expect(first.headers['idempotent-replayed']).toBeUndefined();
    expect(second.statusCode).toBe(201);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.body).toBe(first.body);
    expect(calls - before).toBe(1);
  });

  it('tanpa header / bukan UUIDv7 → 400 IDEMPOTENCY_KEY_INVALID', async () => {
    for (const key of [undefined, 'abc', '0193a2b0-0000-4000-8000-000000000001']) {
      const res = await pay('o2', key, {});
      expect(res.statusCode).toBe(400);
      expect(codeOf(res)).toBe('IDEMPOTENCY_KEY_INVALID');
    }
  });

  it('body lain ATAU parameter path lain dengan kunci sama → 422 IDEMPOTENCY_KEY_REUSED (bukan replay)', async () => {
    const key = uuidv7();
    expect((await pay('o3', key, { amount: 1 })).statusCode).toBe(201);
    const otherBody = await pay('o3', key, { amount: 2 });
    expect(otherBody.statusCode).toBe(422);
    expect(codeOf(otherBody)).toBe('IDEMPOTENCY_KEY_REUSED');
    const otherOrder = await pay('o4', key, { amount: 1 });
    expect(otherOrder.statusCode).toBe(422);
    expect(codeOf(otherOrder)).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('permintaan paralel melewati lock timeout → 409 IDEMPOTENCY_IN_PROGRESS; setelah selesai → replay', async () => {
    const key = uuidv7();
    const first = pay('slow', key, {});
    await sleep(150);
    const second = await pay('slow', key, {}); // lock timeout 200 ms < handler 600 ms
    expect(second.statusCode).toBe(409);
    expect(codeOf(second)).toBe('IDEMPOTENCY_IN_PROGRESS');
    expect((await first).statusCode).toBe(201);
    const third = await pay('slow', key, {});
    expect(third.statusCode).toBe(201);
    expect(third.headers['idempotent-replayed']).toBe('true');
  });

  it('paralel lintas tenant dengan kunci sama → keduanya diproses (201), masing-masing 1 rekaman', async () => {
    const key = uuidv7();
    const [a, b] = await Promise.all([pay('x1', key, {}, 'A'), pay('x1', key, {}, 'B')]);
    expect([a.statusCode, b.statusCode]).toEqual([201, 201]);
    expect(a.headers['idempotent-replayed']).toBeUndefined();
    expect(b.headers['idempotent-replayed']).toBeUndefined();
    const admin = await h.db.connect('admin');
    const { rows } = await admin.query<{ tenant_id: string }>(
      'select tenant_id from platform.idempotency_record where key = $1 order by tenant_id',
      [key],
    );
    await admin.end();
    expect(rows.map((r) => r.tenant_id).sort()).toEqual([A.tenant, B.tenant].sort());
  });
});

describe('pemindaian startup menolak konfigurasi salah', () => {
  it('@Idempotent pada route GET → createApp gagal (IdempotencyConfigError)', async () => {
    @Controller('bad')
    class BadController {
      @Get()
      @Idempotent('test.bad')
      read() {
        return 1;
      }
    }
    @Module({ controllers: [BadController] })
    // eslint-disable-next-line @typescript-eslint/no-extraneous-class -- kelas @Module Nest memang kosong (lihat Usulan allowWithDecorator)
    class BadModule {}
    const root = appModule(loadApiConfig({ DATABASE_URL: h.db.url('app') }));
    await expect(
      createApp(
        { ...root, imports: [...(root.imports ?? []), BadModule] },
        { corsOrigins: [], logger: false },
      ),
    ).rejects.toThrow(IdempotencyConfigError);
  });
});
