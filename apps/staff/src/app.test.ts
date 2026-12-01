import { describe, expect, it } from 'vitest';

import { APP_ID, APP_TITLE } from './app';

describe('@seduhin/staff smoke', () => {
  it('toolchain dapat mengimpor dan menjalankan modul', () => {
    expect(APP_ID).toBe('staff');
    expect(APP_TITLE).toBe('Seduhin Staff');
  });
});
