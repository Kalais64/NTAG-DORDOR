// CORE_CATALOG-002: parser body `text/csv` (tanpa DB): isi apa adanya, >1 MB → 413 CSV_TOO_LARGE bernama.
import { Body, Controller, Module, Post } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { ApiErrorSchema, CSV_IMPORT_MAX_BYTES } from '@seduhin/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createApp } from './create-app.js';
import { CsvTextBody } from './csv-body.js';

@Controller('t')
class EchoController {
  @Post('csv')
  csv(@Body(new CsvTextBody()) body: string) {
    return { length: body.length, head: body.slice(0, 4) };
  }
}
@Module({ controllers: [EchoController] })
class TestModule {}

let app: NestFastifyApplication;
beforeAll(async () => {
  app = await createApp(TestModule, { corsOrigins: [], logger: false });
});
afterAll(async () => {
  await app.close();
});

const post = (payload: string | Buffer, type = 'text/csv; charset=utf-8') =>
  app.inject({ method: 'POST', url: '/api/t/csv', headers: { 'content-type': type }, payload });

describe('body text/csv', () => {
  it('teks UTF-8 sampai batas diterima apa adanya (BOM dipertahankan untuk parseCsv)', async () => {
    const res = await post('﻿sku;nama\r\nA;Kopi é');
    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual({ length: 19, head: '﻿sku' });
  });

  it('tepat 1 MB lolos; 1 MB + 1 byte → 413 CSV_TOO_LARGE (bukan 400 VALIDATION)', async () => {
    expect((await post(Buffer.alloc(CSV_IMPORT_MAX_BYTES, 97))).statusCode).toBe(201);
    const res = await post(Buffer.alloc(CSV_IMPORT_MAX_BYTES + 1, 97));
    expect(res.statusCode).toBe(413);
    expect(ApiErrorSchema.parse(res.json()).code).toBe('CSV_TOO_LARGE');
  });

  it('media type lain (JSON) → 400 VALIDATION', async () => {
    const res = await post('{"a":1}', 'application/json');
    expect(res.statusCode).toBe(400);
    expect(ApiErrorSchema.parse(res.json()).code).toBe('VALIDATION');
  });
});
