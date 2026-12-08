import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { EVENT_REGISTRY } from '../events/registry.js';
import {
  CreateOutletArgsSchema,
  CreateOutletInputSchema,
  CreateOutletResultSchema,
  OutletCreatedV1Schema,
} from './index.js';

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
