// CORE_IAM-002 AC5 (unit): batas blokir efektif, rentang setelan, dan status PIN.
import { describe, expect, it } from 'vitest';

import { PlatformSettings } from '../../../platform/settings/platform-settings.js';
import type { Tx } from '../../../platform/tenancy/index.js';
import { blockLimit } from './pin-login.js';
import { pinStatusOf } from './staff-directory.js';

const clock = { now: () => new Date('2026-12-04T02:00:00Z') };
/** Tx palsu: hanya rantai `select().from().where()` yang dipakai PlatformSettings. */
const fakeTx = (rows: { key: string; value: unknown }[]) =>
  ({ select: () => ({ from: () => ({ where: () => Promise.resolve(rows) }) }) }) as unknown as Tx;
const read = (values: Record<string, unknown>) =>
  new PlatformSettings(clock).ints(
    fakeTx(Object.entries(values).map(([key, value]) => ({ key, value }))),
  );

describe('pin-settings (AC5)', () => {
  it('default: blokir 10, throttle perangkat 20', async () => {
    const l = await read({});
    expect(l['auth.pin_max_consecutive_failures']).toBe(10);
    expect(l['auth.pin_device_max_failures']).toBe(20);
    expect(blockLimit(l)).toBe(10);
  });

  it('blokir 3 sementara pin_max_attempts 5 → efektif 5', async () => {
    const l = await read({ 'auth.pin_max_consecutive_failures': 3, 'auth.pin_max_attempts': 5 });
    expect(blockLimit(l)).toBe(5);
  });

  it('di luar rentang / bukan bilangan bulat → default (blokir 50 → 10, perangkat 5/101/12.5 → 20)', async () => {
    expect(blockLimit(await read({ 'auth.pin_max_consecutive_failures': 50 }))).toBe(10);
    for (const v of [5, 101, 12.5, '30']) {
      expect(
        (await read({ 'auth.pin_device_max_failures': v }))['auth.pin_device_max_failures'],
      ).toBe(20);
    }
    expect(
      (await read({ 'auth.pin_device_max_failures': 100 }))['auth.pin_device_max_failures'],
    ).toBe(100);
  });
});

describe('pinStatusOf', () => {
  const now = clock.now();
  const later = new Date(now.getTime() + 1);
  it('blokir menang atas kunci; kunci lewat = normal', () => {
    expect(pinStatusOf({ pinBlockedAt: now, pinLockedUntil: later }, now)).toBe('blocked');
    expect(pinStatusOf({ pinBlockedAt: null, pinLockedUntil: later }, now)).toBe('locked');
    expect(pinStatusOf({ pinBlockedAt: null, pinLockedUntil: now }, now)).toBe('normal');
    expect(pinStatusOf({ pinBlockedAt: null, pinLockedUntil: null }, now)).toBe('normal');
  });
});
