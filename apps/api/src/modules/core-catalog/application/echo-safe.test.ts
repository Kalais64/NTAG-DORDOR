import { describe, expect, it } from 'vitest';

import { ECHO_MAX_CHARS, echoSafe } from './echo-safe.js';

describe('core-catalog echoSafe (QA-CAT002-01)', () => {
  it('header normal tetap utuh', () => {
    expect(echoSafe('sku')).toBe('sku');
    expect(echoSafe('nama_varian')).toBe('nama_varian');
    expect(echoSafe('harga jual Rp')).toBe('harga jual Rp');
    expect(echoSafe('a'.repeat(ECHO_MAX_CHARS))).toBe('a'.repeat(ECHO_MAX_CHARS));
  });

  it('header 1 MiB → pesan pendek (≤40 karakter + …)', () => {
    const out = echoSafe('x'.repeat(1024 * 1024));
    expect(out).toBe(`${'x'.repeat(ECHO_MAX_CHARS)}…`);
    expect(Array.from(out)).toHaveLength(ECHO_MAX_CHARS + 1);
  });

  it('`sku\\x00` → tanpa \\u0000; C0/C1/DEL/U+2028/2029/bidi/BOM dibuang', () => {
    expect(echoSafe('sku\x00')).toBe('sku');
    const nasty = '\u0000\u0007\t\r\n\u001b[31m\u007f\u0085\u009f  ‮⁦​﻿sku';
    expect(echoSafe(nasty)).toBe('[31msku');
    expect(echoSafe('\u0000'.repeat(1024 * 1024))).toBe('');
  });

  it('tidak memotong pasangan surrogate; surrogate tunggal dibuang', () => {
    expect(echoSafe('☕'.repeat(50))).toBe(`${'☕'.repeat(ECHO_MAX_CHARS)}…`);
    expect(echoSafe('😀'.repeat(41))).toBe(`${'😀'.repeat(ECHO_MAX_CHARS)}…`);
    expect(echoSafe('a\ud800b')).toBe('ab');
  });
});
