import { describe, expect, it } from 'vitest';

import { APP_ID, APP_TITLE } from './app';

describe('@seduhin/order smoke', () => {
  it('toolchain dapat mengimpor dan menjalankan modul', () => {
    expect(APP_ID).toBe('order');
    expect(APP_TITLE).toBe('Seduhin Order');
  });
});
