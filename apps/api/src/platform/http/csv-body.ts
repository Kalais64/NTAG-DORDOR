import type { PipeTransform } from '@nestjs/common';
import { CSV_IMPORT_MAX_BYTES, CsvImportTextSchema } from '@seduhin/contracts';
import type { FastifyInstance } from 'fastify';

import { ApiException } from './api-exception.js';
import { validationError } from './zod.js';

/**
 * Parser body `text/csv` (CORE_CATALOG-002): membaca stream sampai `CSV_IMPORT_MAX_BYTES`; lebih dari itu → 413
 * `CSV_TOO_LARGE` (galat bernama, bukan 400 `VALIDATION` bawaan Fastify) tanpa menampung sisa body. Isi = teks UTF-8
 * apa adanya (BOM dibuang `parseCsv`); validasi isi di use case.
 */
export function registerCsvBodyParser(fastify: FastifyInstance): void {
  fastify.addContentTypeParser('text/csv', (_req, payload, done) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let failed = false;
    payload.on('data', (chunk: Buffer) => {
      if (failed) return;
      size += chunk.length;
      if (size > CSV_IMPORT_MAX_BYTES) {
        failed = true;
        chunks.length = 0;
        payload.resume();
        done(new ApiException('CSV_TOO_LARGE', 'File CSV lebih dari 1 MB'));
        return;
      }
      chunks.push(chunk);
    });
    payload.on('end', () => {
      if (!failed) done(null, Buffer.concat(chunks).toString('utf8'));
    });
    payload.on('error', (err: Error) => {
      if (!failed) done(err);
    });
  });
}

/** Pipe body impor CSV: hanya teks dari parser `text/csv` (JSON/tanpa body → 400 `VALIDATION`). */
export class CsvTextBody implements PipeTransform<unknown, string> {
  transform(value: unknown): string {
    const parsed = CsvImportTextSchema.safeParse(value);
    if (!parsed.success) throw validationError(parsed.error);
    return parsed.data;
  }
}
