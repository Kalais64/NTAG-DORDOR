import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { E1_IDS, E1_SHIFT } from '../fixtures/e1.js';
import {
  CurrentShiftResponseSchema,
  OpenShiftRequestSchema,
  ShiftOpenedV1Schema,
} from './index.js';

describe('shift contracts (CORE_SHIFT-001)', () => {
  it('GET /shifts/current: tanpa shift dan dengan shift, round-trip', () => {
    const S = CurrentShiftResponseSchema;
    const none = z.decode(S, E1_SHIFT.currentNone);
    expect(none).toEqual({ shift: null, defaultOpeningFloat: 200000n });
    const open = z.decode(S, E1_SHIFT.currentOpen);
    expect(open.shift?.openingFloat).toBe(200000n);
    expect(z.encode(S, open)).toEqual(E1_SHIFT.currentOpen);
  });

  it('POST /shifts/open: id UUIDv7, openingFloat opsional (Rupiah ≥0), strict', () => {
    const S = OpenShiftRequestSchema;
    expect(z.decode(S, E1_SHIFT.openRequest)).toEqual({ id: E1_IDS.shift.A_SNP_K1 });
    expect(z.decode(S, { id: E1_IDS.shift.A_SNP_K1, openingFloat: 150000 }).openingFloat).toBe(
      150000n,
    );
    const bad = [
      { id: '0193a2b0-0000-4000-8000-000000000001' },
      { id: E1_IDS.shift.A_SNP_K1, openingFloat: -1 },
      { id: E1_IDS.shift.A_SNP_K1, openingFloat: 1.5 },
      { id: E1_IDS.shift.A_SNP_K1, outletId: E1_IDS.outlet.A_SNP },
      { id: E1_IDS.shift.A_SNP_K1, businessDate: '2026-12-02' },
    ];
    for (const b of bad) expect(z.safeDecode(S, b as z.input<typeof S>).success).toBe(false);
  });

  it('Shift: businessDate tanggal, status enum', () => {
    const shift = E1_SHIFT.currentOpen.shift;
    const S = CurrentShiftResponseSchema;
    const bad = [
      { ...E1_SHIFT.currentOpen, shift: { ...shift, businessDate: '02-12-2026' } },
      { ...E1_SHIFT.currentOpen, shift: { ...shift, status: 'paused' } },
      { ...E1_SHIFT.currentOpen, shift: { ...shift, openedAt: 'kemarin' } },
    ];
    for (const b of bad) expect(z.safeDecode(S, b as z.input<typeof S>).success).toBe(false);
  });

  it('ShiftOpened v1: Rupiah bigint ↔ angka, round-trip', () => {
    const wire = {
      shiftId: E1_IDS.shift.A_SNP_K1,
      outletId: E1_IDS.outlet.A_SNP,
      deviceId: E1_IDS.device.A_SNP_K1,
      businessDayId: E1_IDS.shift.A_SNP_K1,
      businessDate: '2026-12-03',
      openingFloat: 200000,
      openedBy: E1_IDS.user.Sari,
      openedAt: '2026-12-02T22:00:00.000Z',
    };
    const e = z.decode(ShiftOpenedV1Schema, wire);
    expect(e.openingFloat).toBe(200000n);
    expect(z.encode(ShiftOpenedV1Schema, e)).toEqual(wire);
    const bad = { ...wire, openingFloat: -1 };
    expect(z.safeDecode(ShiftOpenedV1Schema, bad).success).toBe(false);
  });
});
