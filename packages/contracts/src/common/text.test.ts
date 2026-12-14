// Helper teks satu baris bersama (`packages/contracts/src/common/text.ts`).
import { describe, expect, it } from 'vitest';

import { singleLineText } from './text.js';

describe('singleLineText', () => {
  const S = singleLineText(10);

  it('menerima teks satu baris valid, melakukan trim, dan menegakkan batas 1..max', () => {
    expect(S.parse('  QRIS  ')).toBe('QRIS');
    expect(S.parse('a'.repeat(10))).toBe('a'.repeat(10));
    expect(S.parse('  ' + 'a'.repeat(10) + '  ')).toBe('a'.repeat(10));
    expect(S.safeParse('').success).toBe(false);
    expect(S.safeParse('   ').success).toBe(false);
    expect(S.safeParse('a'.repeat(11)).success).toBe(false);
  });

  it('menolak NUL, ESC/POS, C0/DEL/C1, tab, dan seluruh pemisah baris Unicode (termasuk di tepi)', () => {
    const NUL = String.fromCharCode(0x00);
    const BEL = String.fromCharCode(0x07);
    const BS = String.fromCharCode(0x08);
    const ESC = String.fromCharCode(0x1b);
    const GS = String.fromCharCode(0x1d);
    const DEL = String.fromCharCode(0x7f);

    for (const bad of [
      NUL,
      `A${NUL}B`,
      `${ESC}@A`,
      `${GS}V\x01`,
      `A${BEL}B`,
      `A${BS}B`,
      `A${DEL}B`,
      'A\tB',
      '\tA',
      'A\u009bB',
      'A\nB',
      'A\n',
      'A\rB',
      'A\u0085B',
      'A\u2028B',
      'A\u2029B',
    ]) {
      expect([bad, S.safeParse(bad).success]).toEqual([bad, false]);
    }
  });

  it('mendukung batas bawah kustom (min) setelah trim', () => {
    const M = singleLineText(10, 3);
    expect(M.parse('  abc  ')).toBe('abc');
    expect(M.safeParse('ab').success).toBe(false);
    expect(M.safeParse('   ab  ').success).toBe(false);
    expect(M.safeParse(`ab${String.fromCharCode(0x00)}c`).success).toBe(false);
  });
});
