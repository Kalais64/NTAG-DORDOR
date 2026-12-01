import { describe, expect, it } from 'vitest';

import { PACKAGE_ID } from './index.js';

describe('@seduhin/api smoke', () => {
  it('toolchain dapat mengimpor dan menjalankan modul', () => {
    expect(PACKAGE_ID).toBe('api');
  });
});
