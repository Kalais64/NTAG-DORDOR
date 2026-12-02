// K7: batas uang hanya didefinisikan di sini.
import { describe, expect, it } from 'vitest';

import {
  AMOUNT_OUT_OF_RANGE,
  isRupiahInRange,
  RUPIAH_INVALID,
  RUPIAH_MAX,
  RupiahSchema,
  SignedRupiahSchema,
} from './rupiah.js';

const messages = (r: { success: boolean; error?: { issues: { message: string }[] } }) =>
  r.error?.issues.map((i) => i.message) ?? [];

describe('common/rupiah', () => {
  it('RUPIAH_MAX = 999.999.999.999 dan < Number.MAX_SAFE_INTEGER', () => {
    expect(RUPIAH_MAX).toBe(999_999_999_999n);
    expect(RUPIAH_MAX < BigInt(Number.MAX_SAFE_INTEGER)).toBe(true);
  });

  it('RupiahSchema: 0..RUPIAH_MAX diterima, di luar itu galat bernama', () => {
    expect(RupiahSchema.parse(0n)).toBe(0n);
    expect(RupiahSchema.parse(RUPIAH_MAX)).toBe(RUPIAH_MAX);
    expect(messages(RupiahSchema.safeParse(RUPIAH_MAX + 1n))).toEqual([AMOUNT_OUT_OF_RANGE]);
    expect(messages(RupiahSchema.safeParse(-1n))).toEqual([RUPIAH_INVALID]);
    expect(messages(RupiahSchema.safeParse(1))).toEqual([RUPIAH_INVALID]);
  });

  it('SignedRupiahSchema: ±RUPIAH_MAX', () => {
    expect(SignedRupiahSchema.parse(-RUPIAH_MAX)).toBe(-RUPIAH_MAX);
    expect(SignedRupiahSchema.parse(RUPIAH_MAX)).toBe(RUPIAH_MAX);
    expect(messages(SignedRupiahSchema.safeParse(-RUPIAH_MAX - 1n))).toEqual([AMOUNT_OUT_OF_RANGE]);
    expect(messages(SignedRupiahSchema.safeParse(RUPIAH_MAX + 1n))).toEqual([AMOUNT_OUT_OF_RANGE]);
  });

  it('isRupiahInRange', () => {
    expect([-1n, 0n, RUPIAH_MAX, RUPIAH_MAX + 1n].map(isRupiahInRange)).toEqual([
      false,
      true,
      true,
      false,
    ]);
  });
});
