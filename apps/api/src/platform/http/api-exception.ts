import { ApiErrorSchema, ERROR_STATUS } from '@seduhin/contracts';
import type { ApiError, ApiErrorCode } from '@seduhin/contracts';
import { z } from 'zod';

/** Body galat dalam bentuk JSON wire (uang di `details` sudah angka lewat codec kontrak). */
export type ApiErrorWire = z.input<typeof ApiErrorSchema>;

type DetailsOf<C extends ApiErrorCode> =
  Extract<ApiError, { code: C }> extends { details: infer D } ? D : undefined;

/**
 * Galat bernama dari kontrak (`ApiErrorSchema`). Status HTTP selalu dari `ERROR_STATUS`, jadi kode dan status tidak
 * bisa tidak cocok. Dipetakan ke body `{ code, message, details? }` oleh `ApiErrorFilter`.
 */
export class ApiException<C extends ApiErrorCode = ApiErrorCode> extends Error {
  override readonly name = 'ApiException';
  readonly status: number;

  constructor(
    readonly code: C,
    message: string,
    readonly details?: DetailsOf<C>,
  ) {
    super(message);
    this.status = ERROR_STATUS[code];
  }

  /** Bentuk wire lewat `ApiErrorSchema` (mis. `details.payable` bigint → angka); details tak sah = bug server. */
  toBody(): ApiErrorWire {
    const body = { code: this.code, message: this.message };
    const error = (
      this.details === undefined ? body : { ...body, details: this.details }
    ) as ApiError;
    return z.encode(ApiErrorSchema, error);
  }
}
