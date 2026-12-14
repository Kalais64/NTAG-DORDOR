import { describe, expect, it } from 'vitest';

import { ERROR_STATUS } from '../common/http.js';
import {
  CreateStaffRequestSchema,
  SetStaffPinRequestSchema,
  StaffAdminListResponseSchema,
  StaffParamsSchema,
  UpdateStaffRequestSchema,
  isWeakPin,
} from './staff.js';

const SNP = '01900000-0000-7000-8000-00000000a100';
const KMG = '01900000-0000-7000-8000-00000000a200';
const ok = (s: { safeParse(v: unknown): { success: boolean } }, v: unknown) =>
  s.safeParse(v).success;

describe('kontrak staf (CORE_IAM-007)', () => {
  it('PIN lemah: digit sama atau urutan naik/turun; lainnya kuat', () => {
    for (const p of ['111111', '000000', '123456', '654321', '012345', '987654', '456789'])
      expect([p, isWeakPin(p)]).toEqual([p, true]);
    for (const p of ['482915', '121212', '123457', '900001', '135790', '098765'])
      expect([p, isWeakPin(p)]).toEqual([p, false]);
  });

  it('POST: strict, nama 1–40 di-trim, outlets all atau 1–20 unik, PIN 6 digit opsional', () => {
    const base = { displayName: ' Tono ', roleCode: 'kasir', outlets: [SNP] };
    expect(CreateStaffRequestSchema.parse({ ...base, pin: '482915' }).displayName).toBe('Tono');
    expect(ok(CreateStaffRequestSchema, { ...base, outlets: 'all' })).toBe(true);
    for (const bad of [
      { ...base, tenantId: SNP },
      { ...base, displayName: '' },
      { ...base, displayName: 'x'.repeat(41) },
      { ...base, displayName: 'To\nno' },
      { ...base, roleCode: 'admin' },
      { ...base, outlets: [] },
      { ...base, outlets: [SNP, SNP] },
      {
        ...base,
        outlets: Array.from(
          { length: 21 },
          (_, i) => SNP.slice(0, -2) + String(i).padStart(2, '0'),
        ),
      },
      { ...base, outlets: 'semua' },
      { ...base, pin: '12345' },
      { ...base, pin: '12345a' },
    ])
      expect([bad, ok(CreateStaffRequestSchema, bad)]).toEqual([bad, false]);
  });

  it('PATCH: ≥1 field, strict; PUT pin strict; id path huruf kecil', () => {
    expect(ok(UpdateStaffRequestSchema, {})).toBe(false);
    expect(ok(UpdateStaffRequestSchema, { pin: '482915' })).toBe(false);
    expect(ok(UpdateStaffRequestSchema, { status: 'disabled' })).toBe(true);
    expect(ok(UpdateStaffRequestSchema, { outlets: [SNP, KMG], roleCode: 'manager' })).toBe(true);
    expect(ok(SetStaffPinRequestSchema, { pin: '482915', userId: SNP })).toBe(false);
    expect(StaffParamsSchema.parse({ id: SNP.toUpperCase() }).id).toBe(SNP);
  });

  it('daftar staf: pinStatus 4 nilai, outlets all atau uuid[]', () => {
    const s = {
      id: SNP,
      displayName: 'Sari',
      roleCode: 'kasir',
      outlets: [SNP],
      status: 'active',
      hasPin: true,
      pinStatus: 'reset_required',
      hasAccount: false,
    };
    expect(
      StaffAdminListResponseSchema.parse({ staff: [s, { ...s, outlets: 'all' }] }).staff,
    ).toHaveLength(2);
    expect(ok(StaffAdminListResponseSchema, { staff: [{ ...s, pinStatus: 'x' }] })).toBe(false);
  });

  it('kode galat baru', () => {
    expect(ERROR_STATUS.SELF_CHANGE_FORBIDDEN).toBe(403);
    expect(ERROR_STATUS.LAST_OWNER).toBe(409);
    expect(ERROR_STATUS.NAME_TAKEN).toBe(409);
    expect(ERROR_STATUS.PIN_WEAK).toBe(422);
    expect(ERROR_STATUS.OUTLET_NOT_FOUND).toBe(422);
  });
});
