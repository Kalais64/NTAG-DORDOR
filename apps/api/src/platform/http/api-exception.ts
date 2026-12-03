import { ERROR_STATUS } from '@seduhin/contracts';
import type { ApiError, ApiErrorCode } from '@seduhin/contracts';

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

  toBody(): ApiError {
    const body = { code: this.code, message: this.message };
    return (this.details === undefined ? body : { ...body, details: this.details }) as ApiError;
  }
}
