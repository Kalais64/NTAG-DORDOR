import { describe, expect, it } from 'vitest';

import { sanitizeEscPosText, toEscPosAscii } from './sanitize.js';

describe('sanitizeEscPosText (QA-POS006-01)', () => {
  it('membuang seluruh karakter kontrol C0 (0x00–0x1F), DEL (0x7F), C1 (0x80–0x9F), LS (U+2028) & PS (U+2029)', () => {
    const forbidden: number[] = [];
    for (let c = 0x00; c <= 0x1f; c++) forbidden.push(c);
    for (let c = 0x7f; c <= 0x9f; c++) forbidden.push(c);
    forbidden.push(0x2028, 0x2029);

    for (const code of forbidden) {
      const ch = String.fromCharCode(code);
      expect(sanitizeEscPosText(`A${ch}B`)).toBe('AB');
    }
  });

  it('menetralkan payload injeksi ESC/POS nyata (drawer kick, cut, init, NUL, CSI)', () => {
    const NUL = String.fromCharCode(0x00);
    const ESC = String.fromCharCode(0x1b);
    const GS = String.fromCharCode(0x1d);
    const DEL = String.fromCharCode(0x7f);

    expect(sanitizeEscPosText(`Tunai${ESC}p${NUL}\x19\xfa`)).toBe('Tunaip\xfa');
    expect(sanitizeEscPosText(`Kopi${GS}V\x01Susu`)).toBe('KopiVSusu');
    expect(sanitizeEscPosText(`${ESC}@Header${DEL}\u009b31m\u2028Line2\u2029`)).toBe(
      '@Header31mLine2',
    );
    expect(sanitizeEscPosText(`Baris1\r\nBaris2\tTab${NUL}`)).toBe('Baris1Baris2Tab');
  });

  it('mempertahankan ASCII cetak (0x20–0x7E) dan teks Unicode cetak', () => {
    let ascii = '';
    for (let c = 0x20; c <= 0x7e; c++) ascii += String.fromCharCode(c);
    expect(sanitizeEscPosText(ascii)).toBe(ascii);
    expect(sanitizeEscPosText('Café Aren — Rp32.000')).toBe('Café Aren — Rp32.000');
  });
});

describe('toEscPosAscii', () => {
  it('mentransliterasi tanda baca tipografis & diakritik menjadi ASCII cetak murni 0x20–0x7E', () => {
    expect(toEscPosAscii('Café “KOTA” — 2× Rp32.000 (−Rp350)…')).toBe(
      'Cafe "KOTA" - 2x Rp32.000 (-Rp350)...',
    );
    expect(toEscPosAscii('Kopi ☕ Susu')).toBe('Kopi ? Susu');
  });

  it('tidak pernah menyisakan byte di luar 0x20–0x7E bahkan dari payload biner acak', () => {
    const NUL = String.fromCharCode(0x00);
    const ESC = String.fromCharCode(0x1b);
    const GS = String.fromCharCode(0x1d);
    const input = `${NUL}${ESC}p\x01\x19\xfa${GS}V\x01\x7f\u009b\u2028\u2029Café☕`;
    const out = toEscPosAscii(input);
    expect(out).toBe('puVCafe?');
    for (let i = 0; i < out.length; i++) {
      const code = out.charCodeAt(i);
      expect(code).toBeGreaterThanOrEqual(0x20);
      expect(code).toBeLessThanOrEqual(0x7e);
    }
  });
});
