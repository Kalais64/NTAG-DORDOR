import { UuidV7Schema } from '@seduhin/contracts';
import { describe, expect, it } from 'vitest';

import { uuidv7 } from './uuidv7';

describe('uuidv7', () => {
  it('lolos skema kontrak UuidV7Schema dan unik', () => {
    const ids = Array.from({ length: 200 }, () => uuidv7());
    for (const id of ids) expect(UuidV7Schema.safeParse(id).success).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('48 bit pertama = milidetik Unix', () => {
    const now = Date.UTC(2026, 11, 2, 1, 0, 0);
    expect(uuidv7(now).replace(/-/g, '').slice(0, 12)).toBe(now.toString(16).padStart(12, '0'));
  });
});
