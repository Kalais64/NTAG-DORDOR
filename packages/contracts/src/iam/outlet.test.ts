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
  countReceiptLines,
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

  it('menolak karakter kontrol (NUL, ESC/POS, C0/DEL/C1) dan baris baru pada field satu baris (QA-SET-01)', () => {
    const NUL = String.fromCharCode(0x00);
    const ESC = String.fromCharCode(0x1b);
    const GS = String.fromCharCode(0x1d);
    const DEL = String.fromCharCode(0x7f);
    for (const body of [
      { receiptHeader: `Kopi${NUL}Nul` },
      { receiptFooter: `Terima${NUL}Kasih` },
      { name: `KOTA${NUL}Nul` },
      { npwpd: `123${NUL}456` },
      { receiptHeader: `KOTA${ESC}p\x01\x19\xfa` },
      { receiptFooter: `Thx${GS}V\x01` },
      { receiptHeader: `${ESC}@KOTA` },
      { receiptHeader: `A\x07\x08${DEL}B` },
      { receiptHeader: 'Tab\tDitolak' },
      { receiptFooter: 'A\u009b31mB' },
      { receiptHeader: 'A\u0085B' },
      { name: 'KOTA\nBaris2' },
      { name: 'KOTA\n' },
      { name: 'KOTA\u2028Baris2' },
      { npwpd: '123\r456' },
      { npwpd: '123\u2029456' },
    ])
      expect([body, parse(body)]).toEqual([body, false]);

    // CreateOutletInputSchema & CreateOutletArgsSchema juga menyaring karakter kontrol & batas baris.
    expect(CreateOutletInputSchema.safeParse({ code: 'KMG', name: `K${NUL}1` }).success).toBe(
      false,
    );
    expect(CreateOutletInputSchema.safeParse({ code: 'KMG', name: 'K\n2' }).success).toBe(false);
    expect(
      CreateOutletInputSchema.safeParse({ code: 'KMG', name: 'K', receiptHeader: `${ESC}@K` })
        .success,
    ).toBe(false);
    expect(
      CreateOutletInputSchema.safeParse({
        code: 'KMG',
        name: 'K',
        receiptFooter: Array(7).fill('x').join('\n'),
      }).success,
    ).toBe(false);
    expect(CreateOutletArgsSchema.safeParse({ ...ARGS, note: 'baris1\nbaris2' }).success).toBe(
      false,
    );

    // Teks cetak normal (termasuk LF/CRLF/CR ≤6 baris & karakter cetak ASCII/HTML) tetap sah.
    expect(parse({ receiptHeader: 'Kopi\r\nSenopati\rJakarta\nWIB' })).toBe(true);
    expect(parse({ receiptHeader: '<script>alert(1)</script>' })).toBe(true);
  });

  it('menghitung semua pemisah baris Unicode dalam batas 6 baris struk (QA-SET-02)', () => {
    for (const sep of ['\u2028', '\u2029', '\u0085']) {
      expect(countReceiptLines(Array(7).fill('x').join(sep))).toBe(7);
      expect(parse({ receiptHeader: Array(7).fill('x').join(sep) })).toBe(false);
      expect(parse({ receiptFooter: Array(7).fill('x').join(sep) })).toBe(false);
    }
    expect(countReceiptLines('a\r\nb\nc\rd\u2028e\u2029f')).toBe(6);
    expect(parse({ receiptHeader: Array(6).fill('x').join('\u2028') })).toBe(true);
    expect(parse({ receiptFooter: Array(6).fill('x').join('\u2029') })).toBe(true);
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
