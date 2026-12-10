import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { EVENT_REGISTRY } from '../events/registry.js';
import {
  CreateOutletArgsSchema,
  CreateOutletInputSchema,
  CreateOutletResultSchema,
  OutletCreatedV1Schema,
  OutletProfileResponseSchema,
  UpdateOutletProfileRequestSchema,
} from './index.js';
import { ApiErrorSchema, ERROR_STATUS } from '../common/http.js';

const ARGS = { tenantCode: ' kopc ', code: 'snp', name: ' Kopi C Senopati ', note: 'onboarding' };
const ID = '019300aa-0000-7000-8000-000000000001';

describe('kontrak buat outlet (CORE_IAM-004)', () => {
  it('default Asia/Jakarta + 04:00; kode dinormalkan huruf besar', () => {
    expect(CreateOutletArgsSchema.parse(ARGS)).toEqual({
      tenantCode: 'KOPC',
      code: 'SNP',
      name: 'Kopi C Senopati',
      timezone: 'Asia/Jakarta',
      dayCutoff: '04:00',
      note: 'onboarding',
    });
  });

  it.each([
    ['kode outlet berangka', { code: 'snp1' }],
    ['kode outlet 7 huruf', { code: 'ABCDEFG' }],
    ['zona waktu di luar WIB/WITA/WIT', { timezone: 'Asia/Tokyo' }],
    ['jam tutup > 12:00', { dayCutoff: '13:00' }],
    ['jam tutup bukan HH:MM', { dayCutoff: '4:00' }],
    ['note kosong', { note: '  ' }],
    ['nama 81 karakter', { name: 'x'.repeat(81) }],
    ['npwpd 31 karakter', { npwpd: '1'.repeat(31) }],
    ['header struk 301 karakter', { receiptHeader: 'x'.repeat(301) }],
    ['kunci asing (tenantId)', { tenantId: ID }],
  ])('menolak %s', (_n, patch) => {
    expect(CreateOutletArgsSchema.safeParse({ ...ARGS, ...patch }).success).toBe(false);
  });

  it('isi outlet tanpa tenantCode/note (dipakai ulang form Owner) dan 00:00/12:00 sah', () => {
    expect(CreateOutletInputSchema.safeParse({ ...ARGS }).success).toBe(false);
    for (const dayCutoff of ['00:00', '12:00'])
      expect(CreateOutletInputSchema.parse({ code: 'KMG', name: 'K', dayCutoff }).dayCutoff).toBe(
        dayCutoff,
      );
  });

  it('keluaran: berhasil = kode outlet + setup; ditolak = kode penolakan', () => {
    expect(
      CreateOutletResultSchema.parse({ ok: true, outletId: ID, code: 'SNP', status: 'setup' }),
    ).toMatchObject({ ok: true });
    expect(
      CreateOutletResultSchema.safeParse({ ok: false, code: 'OUTLET_QUOTA_EXCEEDED' }).success,
    ).toBe(true);
    expect(CreateOutletResultSchema.safeParse({ ok: false, code: 'SNP' }).success).toBe(false);
  });

  it('OutletCreated@1 terdaftar (pemancar core-iam) dan menolak payload rusak', () => {
    const def = EVENT_REGISTRY.get('OutletCreated@1');
    expect(def?.emitter).toBe('core-iam');
    const payload = {
      outletId: ID,
      code: 'SNP',
      name: 'Kopi',
      timezone: 'Asia/Makassar',
      dayCutoff: '05:00',
    };
    expect(z.encode(def?.schema ?? z.never(), payload)).toEqual(payload);
    expect(OutletCreatedV1Schema.safeParse({ ...payload, dayCutoff: '13:00' }).success).toBe(false);
  });
});

describe('kontrak profil outlet (CORE_IAM-009)', () => {
  const parse = (body: unknown) => UpdateOutletProfileRequestSchema.safeParse(body).success;

  it('PATCH: ≥1 field, npwpd null sah, header/footer ≤300 karakter dan ≤6 baris, jam tutup 00:00–12:00', () => {
    expect(parse({})).toBe(false);
    expect(parse({ npwpd: null })).toBe(true);
    expect(parse({ receiptFooter: Array(6).fill('x').join('\n') })).toBe(true);
    expect(parse({ receiptFooter: Array(7).fill('x').join('\n') })).toBe(false);
    expect(parse({ receiptHeader: Array(7).fill('x').join('\r\n') })).toBe(false);
    expect(parse({ receiptHeader: 'x'.repeat(300) })).toBe(true);
    expect(parse({ receiptHeader: 'x'.repeat(301) })).toBe(false);
    expect(parse({ dayCutoff: '12:00' })).toBe(true);
    expect(parse({ dayCutoff: '13:00' })).toBe(false);
    expect(parse({ name: '  ' })).toBe(false);
    expect(parse({ name: 'x'.repeat(81) })).toBe(false);
    expect(parse({ npwpd: '1'.repeat(31) })).toBe(false);
    expect(parse({ name: 'A', outletId: ID })).toBe(false);
  });

  it('respons: dayCutoffNext opsional (tanggal usaha), canEdit wajib', () => {
    const profile = {
      name: 'Kopi',
      npwpd: null,
      receiptHeader: '',
      receiptFooter: 'Terima kasih',
      timezone: 'Asia/Jakarta',
      dayCutoff: '05:00',
      status: 'active',
    };
    expect(OutletProfileResponseSchema.safeParse({ profile, canEdit: false }).success).toBe(true);
    const next = { value: '03:00', from: '2026-12-08' };
    expect(
      OutletProfileResponseSchema.safeParse({ profile, dayCutoffNext: next, canEdit: true })
        .success,
    ).toBe(true);
    expect(
      OutletProfileResponseSchema.safeParse({
        profile,
        dayCutoffNext: { ...next, from: '8 Des' },
        canEdit: true,
      }).success,
    ).toBe(false);
  });

  it('galat 409 OUTLET_NOT_IN_SETUP polos; DAY_CUTOFF_RECENTLY_CHANGED membawa availableFrom', () => {
    expect([ERROR_STATUS.OUTLET_NOT_IN_SETUP, ERROR_STATUS.DAY_CUTOFF_RECENTLY_CHANGED]).toEqual([
      409, 409,
    ]);
    const e = { code: 'DAY_CUTOFF_RECENTLY_CHANGED', message: 'm' };
    expect(ApiErrorSchema.safeParse(e).success).toBe(false);
    expect(
      ApiErrorSchema.safeParse({ ...e, details: { availableFrom: '2026-12-11' } }).success,
    ).toBe(true);
    expect(ApiErrorSchema.safeParse({ code: 'OUTLET_NOT_IN_SETUP', message: 'm' }).success).toBe(
      true,
    );
  });
});
