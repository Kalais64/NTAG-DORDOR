import { Catch, HttpException, Logger } from '@nestjs/common';
import type { ArgumentsHost, ExceptionFilter } from '@nestjs/common';
import type { FastifyReply } from 'fastify';

import { ApiException } from './api-exception.js';
import type { ApiErrorWire } from './api-exception.js';

/** Galat Fastify/Nest berstatus (JSON rusak, media type, body terlalu besar, route tidak ada). */
function statusOf(err: unknown): number | undefined {
  if (err instanceof HttpException) return err.getStatus();
  const s = (err as { statusCode?: unknown } | null)?.statusCode;
  return typeof s === 'number' ? s : undefined;
}

/**
 * Galat apa pun → bentuk kontrak. Pesan galat internal (5xx) tidak pernah dikirim ke klien. `cause` = galat
 * tambahan untuk log saja (mis. issue Zod saat `details` ApiException tidak lolos `ApiErrorSchema`).
 */
export function toApiError(err: unknown): { status: number; body: ApiErrorWire; cause?: unknown } {
  if (err instanceof ApiException) {
    try {
      return { status: err.status, body: err.toBody() };
    } catch (cause) {
      return {
        status: 500,
        body: { code: 'INTERNAL', message: 'Terjadi galat di server' },
        cause,
      };
    }
  }
  const status = statusOf(err);
  const message = err instanceof Error ? err.message : 'galat';
  if (status === 401) return { status, body: { code: 'UNAUTHENTICATED', message } };
  if (status === 403) return { status, body: { code: 'FORBIDDEN', message } };
  if (status === 404) return { status, body: { code: 'NOT_FOUND', message } };
  if (status !== undefined && status >= 400 && status < 500) {
    // JSON rusak, media type, body terlalu besar, dsb.: galat klien → VALIDATION.
    return {
      status: 400,
      body: { code: 'VALIDATION', message, details: { issues: [{ path: '', message }] } },
    };
  }
  return { status: 500, body: { code: 'INTERNAL', message: 'Terjadi galat di server' } };
}

/** Filter global: setiap galat keluar sebagai `{ code, message, details? }` (packages/contracts common/http). */
@Catch()
export class ApiErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger('ApiErrorFilter');

  catch(err: unknown, host: ArgumentsHost): void {
    const { status, body, cause } = toApiError(err);
    if (body.code === 'INTERNAL')
      this.logger.error(err instanceof Error ? (err.stack ?? err.message) : err);
    if (cause !== undefined) {
      // Penyebab encode gagal (mis. issue Zod pada `details`); tidak ditelan, tidak dikirim ke klien.
      this.logger.error(
        'ApiException gagal di-encode lewat ApiErrorSchema',
        cause instanceof Error ? (cause.stack ?? cause.message) : cause,
      );
    }
    void host.switchToHttp().getResponse<FastifyReply>().status(status).send(body);
  }
}
