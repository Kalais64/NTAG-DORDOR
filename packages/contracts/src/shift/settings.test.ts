import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { PERMISSION } from '../iam/permission.js';
import {
  DEFAULT_SHIFT_SETTINGS,
  ShiftSettingsResponseSchema,
  UpdateShiftSettingsRequestSchema,
} from './index.js';

const AC1 = {
  defaultOpeningFloat: 200_000,
  cashVarianceTolerance: 5_000,
  cashOutApprovalLimit: 50_000,
  blindClose: false,
  dayAutoCloseDelayMinutes: 30,
};

describe('shift settings contracts (CORE_SHIFT-002)', () => {
  it('PUT: Rupiah JSON ↔ bigint, round-trip; batas atas Rp100.000.000 dan 360 menit diterima', () => {
    const S = UpdateShiftSettingsRequestSchema;
    const v = z.decode(S, AC1);
    expect(v.defaultOpeningFloat).toBe(200_000n);
    expect(z.encode(S, v)).toEqual(AC1);
    const max = { ...AC1, cashOutApprovalLimit: 100_000_000, dayAutoCloseDelayMinutes: 360 };
    expect(S.safeParse(max).success).toBe(true);
    expect(
      S.safeParse({ ...AC1, defaultOpeningFloat: 0, dayAutoCloseDelayMinutes: 0 }).success,
    ).toBe(true);
  });

  it('di luar rentang, bukan integer, field kurang/asing → ditolak (strict)', () => {
    const S = UpdateShiftSettingsRequestSchema;
    const missing: Record<string, unknown> = { ...AC1 };
    delete missing.blindClose;
    for (const bad of [
      { ...AC1, cashVarianceTolerance: -1 },
      { ...AC1, cashOutApprovalLimit: 100_000_001 },
      { ...AC1, defaultOpeningFloat: 1.5 },
      { ...AC1, defaultOpeningFloat: '200000' },
      { ...AC1, dayAutoCloseDelayMinutes: 400 },
      { ...AC1, dayAutoCloseDelayMinutes: -1 },
      { ...AC1, dayAutoCloseDelayMinutes: 30.5 },
      { ...AC1, blindClose: 'false' },
      missing,
      { ...AC1, outletId: '0193a2b0-0000-7000-8000-000000000001' },
    ])
      expect([bad, S.safeParse(bad).success]).toEqual([bad, false]);
  });

  it('GET: {settings, canEdit}; default ERD §5 lolos skema', () => {
    const body = { settings: z.encode(UpdateShiftSettingsRequestSchema, DEFAULT_SHIFT_SETTINGS) };
    expect(body.settings).toEqual({
      defaultOpeningFloat: 0,
      cashVarianceTolerance: 10_000,
      cashOutApprovalLimit: 100_000,
      blindClose: true,
      dayAutoCloseDelayMinutes: 60,
    });
    const r = z.decode(ShiftSettingsResponseSchema, { ...body, canEdit: false });
    expect(r).toEqual({ settings: DEFAULT_SHIFT_SETTINGS, canEdit: false });
  });

  it('kode izin: tulis shift.settings.manage, baca iam.outlet.settings.view', () => {
    expect(PERMISSION.shiftSettingsManage).toBe('shift.settings.manage');
    expect(PERMISSION.iamOutletSettingsView).toBe('iam.outlet.settings.view');
  });
});
