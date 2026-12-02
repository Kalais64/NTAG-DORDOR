import { describe, expect, it } from 'vitest';

import { E1_ERRORS, E1_IDS } from '../fixtures/e1.js';
import { ApiErrorSchema, ERROR_CODES, ERROR_STATUS, IdempotencyKeySchema } from './http.js';

describe('common/http', () => {
  it('IdempotencyKeySchema hanya menerima UUIDv7', () => {
    expect(IdempotencyKeySchema.parse(E1_IDS.idempotencyKey)).toBe(E1_IDS.idempotencyKey);
    for (const bad of ['', 'abc', '0193a2b0-0000-4000-8000-000000000001', null]) {
      expect(IdempotencyKeySchema.safeParse(bad).success).toBe(false);
    }
  });

  it('setiap kode galat punya status HTTP 4xx/5xx', () => {
    expect(ERROR_CODES.length).toBe(Object.keys(ERROR_STATUS).length);
    for (const code of ERROR_CODES) expect(ERROR_STATUS[code]).toBeGreaterThanOrEqual(400);
    expect(ERROR_STATUS.PIN_LOCKED).toBe(423);
    expect(ERROR_STATUS.VARIANT_NOT_FOUND).toBe(422);
  });

  it('semua contoh galat E1 lolos ApiErrorSchema', () => {
    for (const e of Object.values(E1_ERRORS)) expect(ApiErrorSchema.parse(e)).toEqual(e);
  });

  it('menolak kode tak dikenal dan details yang tidak cocok dengan kode', () => {
    const bad = [
      { code: 'TEAPOT', message: 'x' },
      { code: 'PIN_LOCKED', message: 'x' },
      { code: 'PIN_LOCKED', message: 'x', details: { lockedUntil: 'besok' } },
      { code: 'INVALID_CREDENTIALS', message: 'x', details: { attemptsLeft: -1 } },
      { code: 'VARIANT_NOT_FOUND', message: 'x', details: { variantIds: [] } },
      { code: 'NO_OPEN_SHIFT' },
    ];
    for (const b of bad) expect(ApiErrorSchema.safeParse(b).success).toBe(false);
  });
});
