import { describe, expect, it } from 'vitest';

import { bpToPercent, percentToBp } from './percent';

describe('isian persen ↔ basis poin [CORE_POS-005]', () => {
  it.each([
    ['10', 1000],
    ['5,5', 550],
    ['5.5', 550],
    ['12,25', 1225],
    ['0', 0],
    [' 7 ', 700],
    ['100', 10_000],
    ['0,01', 1],
  ])('%j → %i bp', (text, bp) => {
    expect(percentToBp(text)).toBe(bp);
  });

  it.each(['', '5,555', 'abc', '-1', '1e1', '10%', '1000', ',5', '5,'])(
    '%j ditolak (null)',
    (text) => {
      expect(percentToBp(text)).toBeNull();
    },
  );

  it.each([
    [1000, '10'],
    [550, '5,5'],
    [1225, '12,25'],
    [5, '0,05'],
    [0, '0'],
    [10_000, '100'],
  ])('%i bp → %j', (bp, text) => {
    expect(bpToPercent(bp)).toBe(text);
    expect(percentToBp(text)).toBe(bp);
  });
});
