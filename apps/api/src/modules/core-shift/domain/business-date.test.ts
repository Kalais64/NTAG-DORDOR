import { describe, expect, it } from 'vitest';

import { businessDateFor } from './business-date.js';

const at = (iso: string) => new Date(iso);

describe('businessDateFor (BR-09-1, CORE_SHIFT-001 AC2)', () => {
  it.each([
    // A·SNP WIB cutoff 05:00
    ['2026-12-02T21:30:00Z', 'Asia/Jakarta', '05:00', '2026-12-02'], // 04:30 lokal
    ['2026-12-02T22:00:00Z', 'Asia/Jakarta', '05:00', '2026-12-03'], // 05:00 lokal = cutoff → hari baru
    ['2026-12-02T21:59:59Z', 'Asia/Jakarta', '05:00', '2026-12-02'], // 04:59:59 lokal
    // B·SNP WITA cutoff 04:00
    ['2026-12-02T20:30:00Z', 'Asia/Makassar', '04:00', '2026-12-03'], // 04:30 lokal
    ['2026-12-02T19:30:00Z', 'Asia/Makassar', '04:00', '2026-12-02'], // 03:30 lokal
    // WIT, siang hari
    ['2026-12-03T03:00:00Z', 'Asia/Jayapura', '04:00', '2026-12-03'], // 12:00 lokal
  ])('%s @ %s cutoff %s → %s', (iso, tz, cutoff, expected) => {
    expect(businessDateFor(at(iso), tz, cutoff)).toBe(expected);
  });

  it('pergantian bulan dan tahun', () => {
    // 01:00 WIB 1 Jan 2027 → hari usaha 31 Des 2026
    expect(businessDateFor(at('2026-12-31T18:00:00Z'), 'Asia/Jakarta', '04:00')).toBe('2026-12-31');
    // 02:00 WIB 1 Mar 2028 (tahun kabisat) → 29 Feb 2028
    expect(businessDateFor(at('2028-02-29T19:00:00Z'), 'Asia/Jakarta', '04:00')).toBe('2028-02-29');
    expect(businessDateFor(at('2027-02-28T19:00:00Z'), 'Asia/Jakarta', '04:00')).toBe('2027-02-28');
  });

  it('cutoff 00:00: tidak pernah mundur; tengah malam lokal = hari baru', () => {
    expect(businessDateFor(at('2026-12-02T17:00:00Z'), 'Asia/Jakarta', '00:00')).toBe('2026-12-03');
    expect(businessDateFor(at('2026-12-02T16:59:00Z'), 'Asia/Jakarta', '00:00')).toBe('2026-12-02');
  });

  it('cutoff tidak sah → RangeError', () => {
    for (const bad of ['5:00', '24:00', '05:00:00', ''])
      expect(() => businessDateFor(at('2026-12-02T22:00:00Z'), 'Asia/Jakarta', bad)).toThrow(
        RangeError,
      );
  });
});
