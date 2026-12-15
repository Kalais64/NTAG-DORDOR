import {
  API_PREFIX,
  CSV_MAX_BYTES,
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENT_REPLAYED_HEADER,
} from '@seduhin/contracts';
import { NestFactory } from '@nestjs/core';
import type { LogLevel } from '@nestjs/common';
import { NestApplicationContextOptions } from '@nestjs/common/interfaces/nest-application-context-options.interface.js';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';

import { ApiException } from './api-exception.js';
import { ApiErrorFilter } from './error.filter.js';
import { assertExplicitInjection } from './explicit-injection.js';
import { registerSecurityHeaders } from './security-headers.js';

/** Method HTTP yang diizinkan CORS (default `@fastify/cors` hanya GET, HEAD, POST). */
export const CORS_ALLOWED_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

export interface CreateAppOptions {
  corsOrigins: string[];
  /** `false` = senyap (test). */
  logger?: LogLevel[] | false;
}

/**
 * Membuat aplikasi Nest + Fastify (dipakai `main.ts` dan test e2e `inject`): prefix `/api` (kecuali `/health`),
 * CORS untuk Vite dev, filter galat kontrak, header keamanan di semua respons (QA-E1-01).
 * `abortOnError: false` → galat DI/startup dilempar, bukan `process.exit`.
 */
export async function createApp(
  rootModule: unknown,
  opts: CreateAppOptions,
): Promise<NestFastifyApplication> {
  // Kelas opsi Nest (bukan literal objek) agar lolos lint `no-unsafe-class-instance-assignment`.
  const options = new NestApplicationContextOptions();
  options.abortOnError = false;
  options.logger = opts.logger ?? ['log', 'warn', 'error'];
  const app = await NestFactory.create<NestFastifyApplication>(
    rootModule as Parameters<typeof NestFactory.create>[0],
    new FastifyAdapter(),
    options,
  );
  try {
    assertExplicitInjection(app);
    const fastify = app.getHttpAdapter().getInstance();
    registerSecurityHeaders(fastify);
    // CORE_CATALOG-002: terima `text/csv` sebagai Buffer ≤1 MiB; selebihnya 413 CSV_TOO_LARGE tanpa menampung di RAM.
    fastify.addContentTypeParser('text/csv', (req, payload, done) => {
      const tooLarge = () =>
        new ApiException(
          'CSV_TOO_LARGE',
          `Ukuran berkas melebihi batas ${String(CSV_MAX_BYTES)} byte`,
        );
      if (Number(req.headers['content-length']) > CSV_MAX_BYTES) {
        done(tooLarge());
        return;
      }
      const chunks: Buffer[] = [];
      let total = 0;
      const stop = () => {
        payload.off('data', onData).off('end', onEnd).off('error', onErr);
      };
      const onData = (c: Buffer | string) => {
        const b = typeof c === 'string' ? Buffer.from(c) : c;
        if ((total += b.length) > CSV_MAX_BYTES) {
          stop();
          done(tooLarge());
        } else chunks.push(b);
      };
      const onEnd = () => {
        stop();
        done(null, Buffer.concat(chunks));
      };
      const onErr = (err: Error) => {
        stop();
        done(err);
      };
      payload.on('data', onData).on('end', onEnd).on('error', onErr);
    });
    app.setGlobalPrefix(API_PREFIX.replace(/^\//, ''), { exclude: ['health'] });
    app.useGlobalFilters(new ApiErrorFilter());
    app.enableCors({
      origin: opts.corsOrigins,
      methods: [...CORS_ALLOWED_METHODS],
      allowedHeaders: ['Authorization', 'Content-Type', IDEMPOTENCY_KEY_HEADER],
      exposedHeaders: [IDEMPOTENT_REPLAYED_HEADER],
    });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  } catch (err) {
    await app.close();
    throw err;
  }
  return app;
}
