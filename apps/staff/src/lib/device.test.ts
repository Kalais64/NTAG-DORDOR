// @vitest-environment jsdom
import { E1_DEVICE_TOKENS, E1_IDS } from '@seduhin/contracts/fixtures/e1';
import { describe, expect, it } from 'vitest';

import '../../test/harness';
import { db, getDevice, readDeviceClaims, saveDeviceToken, saveReceiptSeq } from './device';

describe('token perangkat', () => {
  it('membaca tid/oid/did dari token', () => {
    expect(readDeviceClaims(E1_DEVICE_TOKENS.B_SNP_K1)).toMatchObject({
      tid: E1_IDS.tenant.B,
      oid: E1_IDS.outlet.B_SNP,
      did: E1_IDS.deviceB.B_SNP_K1,
    });
    expect(() => readDeviceClaims('bukan.token')).toThrow();
  });

  it('ganti perangkat di outlet sama → keranjang dan nomor nota tetap', async () => {
    await saveDeviceToken(E1_DEVICE_TOKENS.A_SNP_K1);
    await saveReceiptSeq(7);
    await db.cart.put({ id: 'current', data: '{}' });

    await saveDeviceToken(E1_DEVICE_TOKENS.A_SNP_K2);
    expect((await getDevice())?.lastReceiptSeq).toBe(7);
    expect(await db.cart.count()).toBe(1);
  });

  it('ganti outlet atau tenant → keranjang dikosongkan, lastReceiptSeq direset', async () => {
    await saveDeviceToken(E1_DEVICE_TOKENS.A_SNP_K1);
    await saveReceiptSeq(3);
    await db.cart.put({ id: 'current', data: '{}' });
    await saveDeviceToken(E1_DEVICE_TOKENS.A_KMG_K1);
    expect(await db.cart.count()).toBe(0);
    expect((await getDevice())?.lastReceiptSeq).toBe(0);

    await db.cart.put({ id: 'current', data: '{}' });
    await saveDeviceToken(E1_DEVICE_TOKENS.B_SNP_K1);
    expect(await db.cart.count()).toBe(0);
    expect((await getDevice())?.tenantId).toBe(E1_IDS.tenant.B);
  });
});
