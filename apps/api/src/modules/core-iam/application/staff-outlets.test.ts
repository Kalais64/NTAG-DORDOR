import { describe, expect, it } from 'vitest';

import { canonicalOutlets } from './staff-admin.js';

describe('canonicalOutlets (QA-I007-03)', () => {
  it("mempertahankan literal 'all'", () => {
    expect(canonicalOutlets('all')).toBe('all');
  });

  it('mengurutkan dan menghilangkan duplikat tanpa memutasi larik masukan', () => {
    const input = ['01900000-0000-7000-8000-000000000002', '01900000-0000-7000-8000-000000000001'];
    const copy = [...input];
    expect(canonicalOutlets(input)).toEqual([
      '01900000-0000-7000-8000-000000000001',
      '01900000-0000-7000-8000-000000000002',
    ]);
    expect(input).toEqual(copy);
    expect(
      canonicalOutlets([
        '01900000-0000-7000-8000-000000000002',
        '01900000-0000-7000-8000-000000000001',
        '01900000-0000-7000-8000-000000000002',
      ]),
    ).toEqual(['01900000-0000-7000-8000-000000000001', '01900000-0000-7000-8000-000000000002']);
  });
});
