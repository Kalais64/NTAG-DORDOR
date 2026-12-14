// Bootstrap HTTP (PR 0) tanpa DB: prefix, health, filter galat kontrak, validasi Zod strict, codec, CORS, DI eksplisit.
import { Body, Controller, Get, Header, Inject, Injectable, Module, Post } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { ApiErrorSchema, RupiahCodec } from '@seduhin/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { ApiException } from './api-exception.js';
import { CORS_ALLOWED_METHODS, createApp } from './create-app.js';
import { toApiError } from './error.filter.js';
import { HealthController } from './health.controller.js';
import { SECURITY_HEADERS } from './security-headers.js';
import { ZodBody, encodeResponse } from './zod.js';

const Req = z.strictObject({ name: z.string().min(1), price: RupiahCodec });
const Res = z.object({ name: z.string(), price: RupiahCodec, doubled: RupiahCodec });

@Controller('t')
class TestController {
  @Post('echo')
  echo(@Body(new ZodBody(Req)) body: z.output<typeof Req>) {
    return encodeResponse(Res, { ...body, doubled: body.price * 2n });
  }
  @Get('boom')
  boom(): never {
    throw new Error('rahasia internal: koneksi db');
  }
  @Get('cacheable')
  @Header('Cache-Control', 'public, max-age=60')
  cacheable() {
    return { ok: true };
  }
  @Get('locked')
  locked(): never {
    throw new ApiException('PIN_LOCKED', 'PIN terkunci', {
      lockedUntil: '2026-12-04T10:00:00.000Z',
    });
  }
}

@Module({ controllers: [HealthController, TestController] })
class TestModule {}

let app: NestFastifyApplication;

beforeAll(async () => {
  app = await createApp(TestModule, { corsOrigins: ['http://localhost:5173'], logger: false });
});
afterAll(async () => {
  await app.close();
});

const call = (o: {
  method: 'GET' | 'POST' | 'OPTIONS';
  url: string;
  payload?: unknown;
  headers?: Record<string, string>;
}) =>
  app
    .getHttpAdapter()
    .getInstance()
    .inject(o as never);

describe('bootstrap HTTP', () => {
  it('GET /health di luar prefix; /api/health → 404 NOT_FOUND', async () => {
    const ok = await call({ method: 'GET', url: '/health' });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ status: 'ok' });
    const nf = await call({ method: 'GET', url: '/api/health' });
    expect(nf.statusCode).toBe(404);
    expect(ApiErrorSchema.parse(nf.json()).code).toBe('NOT_FOUND');
  });

  it('body valid → codec Rupiah decode (bigint) lalu encode ke JSON number', async () => {
    const res = await call({
      method: 'POST',
      url: '/api/t/echo',
      payload: { name: 'Latte', price: 32_000 },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual({ name: 'Latte', price: 32_000, doubled: 64_000 });
  });

  it('skema strict: field asing (tenantId) dan tipe salah → 400 VALIDATION dengan path', async () => {
    const extra = await call({
      method: 'POST',
      url: '/api/t/echo',
      payload: { name: 'x', price: 1, tenantId: 'a' },
    });
    expect(extra.statusCode).toBe(400);
    expect(ApiErrorSchema.parse(extra.json()).code).toBe('VALIDATION');
    const wrong = await call({
      method: 'POST',
      url: '/api/t/echo',
      payload: { name: 'x', price: 1.5 },
    });
    const body = ApiErrorSchema.parse(wrong.json());
    expect(body.code === 'VALIDATION' && body.details.issues.map((i) => i.path)).toEqual(['price']);
  });

  it('JSON rusak → 400 VALIDATION', async () => {
    const res = await call({
      method: 'POST',
      url: '/api/t/echo',
      payload: '{"name":',
      headers: { 'content-type': 'application/json' },
    });
    expect(res.statusCode).toBe(400);
    expect(ApiErrorSchema.parse(res.json()).code).toBe('VALIDATION');
  });

  it('galat tak dikenal → 500 INTERNAL tanpa membocorkan pesan; ApiException → kode + details', async () => {
    const boom = await call({ method: 'GET', url: '/api/t/boom' });
    expect(boom.statusCode).toBe(500);
    expect(boom.json()).toEqual({ code: 'INTERNAL', message: 'Terjadi galat di server' });
    const locked = await call({ method: 'GET', url: '/api/t/locked' });
    expect(locked.statusCode).toBe(423);
    expect(ApiErrorSchema.parse(locked.json())).toEqual({
      code: 'PIN_LOCKED',
      message: 'PIN terkunci',
      details: { lockedUntil: '2026-12-04T10:00:00.000Z' },
    });
  });

  it('details ApiException tak lolos ApiErrorSchema → 500 INTERNAL + penyebab (issue Zod) untuk log', () => {
    const bad = new ApiException('INSUFFICIENT_TENDER', 'x', { payable: -1n });
    const r = toApiError(bad);
    expect(r.status).toBe(500);
    expect(r.body).toEqual({ code: 'INTERNAL', message: 'Terjadi galat di server' });
    expect(r.cause).toBeInstanceOf(z.ZodError);
    expect(toApiError(new ApiException('NO_OPEN_SHIFT', 'x')).cause).toBeUndefined();
  });

  it('CORS: origin Vite dev diizinkan (Idempotency-Key, expose Idempotent-Replayed); origin lain tidak', async () => {
    const pre = await call({
      method: 'OPTIONS',
      url: '/api/t/echo',
      headers: {
        origin: 'http://localhost:5173',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'idempotency-key,content-type,authorization',
      },
    });
    expect(pre.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    expect(String(pre.headers['access-control-allow-headers'])).toContain('Idempotency-Key');
    const get = await call({
      method: 'GET',
      url: '/health',
      headers: { origin: 'http://localhost:5173' },
    });
    expect(get.headers['access-control-expose-headers']).toBe('Idempotent-Replayed');
    const evil = await call({
      method: 'GET',
      url: '/health',
      headers: { origin: 'https://evil.example' },
    });
    expect(evil.headers['access-control-allow-origin']).toBeUndefined();

    for (const reqMethod of ['PUT', 'PATCH', 'DELETE'] as const) {
      const okPre = await call({
        method: 'OPTIONS',
        url: '/api/t/echo',
        headers: {
          origin: 'http://localhost:5173',
          'access-control-request-method': reqMethod,
          'access-control-request-headers': 'authorization,content-type',
        },
      });
      expect(okPre.statusCode).toBe(204);
      expect(okPre.headers['access-control-allow-origin']).toBe('http://localhost:5173');
      const allowed = String(okPre.headers['access-control-allow-methods'])
        .split(',')
        .map((m) => m.trim());
      expect(allowed).toEqual(expect.arrayContaining([...CORS_ALLOWED_METHODS]));
      expect(allowed).toContain(reqMethod);

      const evilPre = await call({
        method: 'OPTIONS',
        url: '/api/t/echo',
        headers: {
          origin: 'https://evil.example',
          'access-control-request-method': reqMethod,
        },
      });
      expect(evilPre.headers['access-control-allow-origin']).toBeUndefined();
    }
  });
});

describe('DI eksplisit (tanpa emitDecoratorMetadata)', () => {
  it('parameter konstruktor tanpa @Inject(token) → startup gagal', async () => {
    @Injectable()
    class Dep {}
    @Injectable()
    class Lupa {
      constructor(readonly dep: Dep) {}
    }
    @Module({ providers: [Dep, Lupa] })
    class Broken {}
    await expect(createApp(Broken, { corsOrigins: [], logger: false })).rejects.toThrow(/Lupa#0/);

    @Injectable()
    class Benar {
      constructor(@Inject(Dep) readonly dep: Dep) {}
    }
    @Module({ providers: [Dep, Benar] })
    class Fine {}
    const ok = await createApp(Fine, { corsOrigins: [], logger: false });
    expect(ok.get(Benar).dep).toBeInstanceOf(Dep);
    await ok.close();
  });
});

describe('header keamanan (QA-E1-01)', () => {
  const expectSecure = (res: { headers: Record<string, unknown> }, cache = 'no-store') => {
    expect(res.headers).toMatchObject({ ...SECURITY_HEADERS, 'cache-control': cache });
    expect(res.headers['x-powered-by']).toBeUndefined();
  };

  it('semua jenis respons: data 201, 400 VALIDATION, 423 galat ber-details, 500, 404, preflight CORS, /health', async () => {
    const responses = [
      await call({ method: 'POST', url: '/api/t/echo', payload: { name: 'Latte', price: 1 } }),
      await call({ method: 'POST', url: '/api/t/echo', payload: { name: '' } }),
      await call({ method: 'GET', url: '/api/t/locked' }),
      await call({ method: 'GET', url: '/api/t/boom' }),
      await call({ method: 'GET', url: '/api/tidak-ada' }),
      await call({
        method: 'OPTIONS',
        url: '/api/t/echo',
        headers: { origin: 'http://localhost:5173', 'access-control-request-method': 'POST' },
      }),
      await call({ method: 'GET', url: '/health' }),
    ];
    expect(responses.map((r) => r.statusCode)).toEqual([201, 400, 423, 500, 404, 204, 200]);
    for (const r of responses) expectSecure(r);
  });

  it('rute yang memasang Cache-Control sendiri tidak ditimpa; header lain tetap', async () => {
    const res = await call({ method: 'GET', url: '/api/t/cacheable' });
    expect(res.statusCode).toBe(200);
    expectSecure(res, 'public, max-age=60');
  });
});
