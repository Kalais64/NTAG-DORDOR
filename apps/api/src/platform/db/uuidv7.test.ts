import { describe, expect, it } from 'vitest';

import { uuidv7 } from './uuidv7.js';

describe('uuidv7', () => {
  it('format RFC 9562 versi 7, varian 10xx', () => {
    for (let i = 0; i < 100; i++) {
      expect(uuidv7()).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
    }
  });

  it('48 bit awal = milidetik, sehingga urut menurut waktu', () => {
    const ms = Date.UTC(2026, 11, 6);
    expect(Number.parseInt(uuidv7(ms).replace('-', '').slice(0, 12), 16)).toBe(ms);
    expect(uuidv7(ms) < uuidv7(ms + 1)).toBe(true);
  });

  it('monoton naik dalam milidetik yang sama (urutan id = urutan pembuatan), rand_b tetap acak', () => {
    const ms = Date.UTC(2026, 11, 15);
    const ids = Array.from({ length: 1000 }, () => uuidv7(ms));
    for (let i = 1; i < ids.length; i++) expect((ids[i - 1] ?? '') < (ids[i] ?? '')).toBe(true);
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]/);
    expect(new Set(ids.map((id) => id.slice(19))).size).toBe(ids.length);
  });
});
