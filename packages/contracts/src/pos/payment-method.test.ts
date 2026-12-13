// CORE_POS-006: kontrak setelan metode bayar outlet (PATCH strict ≥1 field, label trim 1–30, galat 422).
import { describe, expect, it } from 'vitest';

import { ERROR_STATUS } from '../common/http.js';
import {
  DEFAULT_PAYMENT_METHODS,
  PaymentMethodsResponseSchema,
  UpdatePaymentMethodRequestSchema,
  paymentMethodAcceptsReference,
} from './payment-method.js';

const ok = (v: unknown) => UpdatePaymentMethodRequestSchema.safeParse(v).success;

describe('UpdatePaymentMethodRequestSchema (CORE_POS-006)', () => {
  it('minimal satu field; kunci asing ditolak (strict)', () => {
    expect(ok({})).toBe(false);
    expect(ok({ label: undefined })).toBe(false);
    expect(ok({ isActive: false })).toBe(true);
    expect(ok({ requiresReference: false, label: 'Kartu Debit' })).toBe(true);
    expect(ok({ isActive: true, outletId: 'x' })).toBe(false);
    expect(ok({ isActive: 'false' })).toBe(false);
  });

  it('label di-trim lalu 1–30 karakter', () => {
    expect(UpdatePaymentMethodRequestSchema.parse({ label: '  Kartu Debit ' })).toEqual({
      label: 'Kartu Debit',
    });
    expect(ok({ label: 'a'.repeat(30) })).toBe(true);
    expect(ok({ label: 'a'.repeat(31) })).toBe(false);
    expect(ok({ label: '   ' })).toBe(false);
  });

  it('requiresReference tidak berlaku untuk tunai saja; galat 422', () => {
    expect(
      DEFAULT_PAYMENT_METHODS.map((m) => [m.code, paymentMethodAcceptsReference(m.kind)]),
    ).toEqual([
      ['cash', false],
      ['qris_static', true],
      ['edc', true],
      ['gofood', true],
      ['grabfood', true],
      ['shopeefood', true],
    ]);
    expect([ERROR_STATUS.CASH_ALWAYS_ACTIVE, ERROR_STATUS.NOT_APPLICABLE]).toEqual([422, 422]);
  });

  it('respons GET: id uuid + kode sah', () => {
    const m = {
      id: '0193a000-0000-7000-8000-000000000001',
      code: 'cash',
      kind: 'cash',
      label: 'Tunai',
    };
    const parse = (x: object) =>
      PaymentMethodsResponseSchema.safeParse({
        methods: [{ ...m, isActive: true, requiresReference: false, ...x }],
        canEdit: true,
      }).success;
    expect(parse({})).toBe(true);
    expect(parse({ code: 'Tunai' })).toBe(false);
  });
});
