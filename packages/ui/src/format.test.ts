import { describe, expect, it } from 'vitest';

import { formatRupiah, parseRupiahDigits } from './format.js';

describe('formatRupiah', () => {
  it('memakai pemisah ribuan id-ID tanpa desimal', () => {
    expect(formatRupiah(0n)).toBe('Rp0');
    expect(formatRupiah(80500n)).toBe('Rp80.500');
    expect(formatRupiah(999_999_999_999n)).toBe('Rp999.999.999.999');
  });

  it('nilai negatif memakai tanda minus di depan', () => {
    expect(formatRupiah(-350n)).toBe('−Rp350');
  });
});

describe('parseRupiahDigits', () => {
  it('mengambil digit saja', () => {
    expect(parseRupiahDigits('Rp 100.000')).toBe(100000n);
    expect(parseRupiahDigits('0050')).toBe(50n);
    expect(parseRupiahDigits('0')).toBe(0n);
  });

  it('tanpa digit → null', () => {
    expect(parseRupiahDigits('')).toBeNull();
    expect(parseRupiahDigits('Rp')).toBeNull();
  });
});
