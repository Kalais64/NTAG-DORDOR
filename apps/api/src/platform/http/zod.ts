import type { PipeTransform } from '@nestjs/common';
import { z } from 'zod';

import { ApiException } from './api-exception.js';

/** Issue Zod → `details.issues` galat `VALIDATION` (path bertitik, mis. `lines.0.qty`). */
export function validationError(error: z.ZodError): ApiException<'VALIDATION'> {
  const issues = error.issues.map((i) => ({
    path: i.path.map(String).join('.'),
    message: i.message,
  }));
  return new ApiException('VALIDATION', 'Permintaan tidak valid', { issues });
}

/**
 * Pipe validasi dengan skema kontrak: `@Body(new ZodBody(Schema))`. `z.strictObject` → field asing ditolak 400.
 * Codec (mis. `RupiahCodec`) di-decode di sini, jadi handler menerima bentuk domain (Rupiah = bigint).
 */
export class ZodBody<S extends z.ZodType> implements PipeTransform<unknown, z.output<S>> {
  constructor(private readonly schema: S) {}

  transform(value: unknown): z.output<S> {
    const parsed = this.schema.safeParse(value);
    if (!parsed.success) throw validationError(parsed.error);
    return parsed.data;
  }
}

/** Bentuk domain → JSON wire lewat skema kontrak (codec Rupiah bigint → number). Gagal = bug server (500). */
export function encodeResponse<S extends z.ZodType>(schema: S, value: z.output<S>): z.input<S> {
  return z.encode(schema, value);
}
