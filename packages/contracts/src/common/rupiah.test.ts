// K7: batas uang hanya didefinisikan di sini.
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  AMOUNT_OUT_OF_RANGE,
  isRupiahInRange,
  RUPIAH_INVALID,
  RUPIAH_MAX,
  RupiahCodec,
  RupiahSchema,
  SignedRupiahCodec,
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

  // AC5 CORE_CATALOG-001 (`rupiah-codec`).
  it('RupiahCodec: decode JSON integer → bigint, encode bigint → number', () => {
    expect(z.decode(RupiahCodec, 32000)).toBe(32000n);
    expect(z.encode(RupiahCodec, 80500n)).toBe(80500);
    expect(z.decode(RupiahCodec, 0)).toBe(0n);
    expect(z.decode(RupiahCodec, Number(RUPIAH_MAX))).toBe(RUPIAH_MAX);
    expect(z.encode(RupiahCodec, z.decode(RupiahCodec, 999_999))).toBe(999_999);
  });

  it.each([
    [1.5, RUPIAH_INVALID],
    [-1, RUPIAH_INVALID],
    ['32000', RUPIAH_INVALID],
    [32000n, RUPIAH_INVALID],
    [null, RUPIAH_INVALID],
    [Number(RUPIAH_MAX) + 1, AMOUNT_OUT_OF_RANGE],
  ])('RupiahCodec: decode %s → galat %s', (input, code) => {
    expect(messages(z.safeDecode(RupiahCodec, input as number))).toEqual([code]);
  });

  it('RupiahCodec: integer di luar safe range (presisi hilang) ditolak', () => {
    expect(z.safeDecode(RupiahCodec, Number.MAX_SAFE_INTEGER + 2).success).toBe(false);
  });

  it('RupiahCodec: encode menolak di luar 0..RUPIAH_MAX', () => {
    expect(messages(z.safeEncode(RupiahCodec, RUPIAH_MAX + 1n))).toEqual([AMOUNT_OUT_OF_RANGE]);
    expect(messages(z.safeEncode(RupiahCodec, -1n))).toEqual([RUPIAH_INVALID]);
    expect(messages(z.safeEncode(RupiahCodec, 5 as unknown as bigint))).toEqual([RUPIAH_INVALID]);
  });

  it('SignedRupiahCodec: ±RUPIAH_MAX, menolak di luarnya', () => {
    expect(z.decode(SignedRupiahCodec, -350)).toBe(-350n);
    expect(z.encode(SignedRupiahCodec, -350n)).toBe(-350);
    expect(z.decode(SignedRupiahCodec, -Number(RUPIAH_MAX))).toBe(-RUPIAH_MAX);
    expect(messages(z.safeDecode(SignedRupiahCodec, -(Number(RUPIAH_MAX) + 1)))).toEqual([
      AMOUNT_OUT_OF_RANGE,
    ]);
    expect(messages(z.safeDecode(SignedRupiahCodec, -0.5))).toEqual([RUPIAH_INVALID]);
    expect(messages(z.safeEncode(SignedRupiahCodec, -RUPIAH_MAX - 1n))).toEqual([
      AMOUNT_OUT_OF_RANGE,
    ]);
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
