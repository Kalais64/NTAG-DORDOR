import { PERMISSION, type BackofficeMeResponse, type Staff } from '@seduhin/contracts';
import { describe, expect, it } from 'vitest';

import { actorOf, assignableRoles, canManage } from './staff-api';

const me = (...outlets: [id: string, roleCode: string, manage?: boolean][]) =>
  actorOf({
    user: { id: 'saya', displayName: 'Saya' },
    outlets: outlets.map(([id, roleCode, manage = true]) => ({
      id,
      roleCode,
      permissions: manage ? [PERMISSION.iamStaffManage] : [],
    })),
  } as BackofficeMeResponse);
const staff = (roleCode: Staff['roleCode'], outlets: Staff['outlets'], id = 'lain') =>
  ({ id, roleCode, outlets }) as Staff;

describe('wewenang kelola staf mengikuti server [CORE_IAM-007]', () => {
  it('Manager: pangkat di bawahnya, seluruh outlet di outlet pemegang izin', () => {
    const a = me(['SNP', 'manager'], ['KMG', 'kasir', false]);
    expect(assignableRoles(a)).toEqual(['kasir', 'barista', 'pelayan']);
    expect(canManage(a, staff('kasir', ['SNP']))).toBe(true);
    expect(canManage(a, staff('kasir', ['SNP', 'KMG']))).toBe(false);
    expect(canManage(a, staff('kasir', 'all'))).toBe(false);
    expect(canManage(a, staff('manager', ['SNP']))).toBe(false);
    expect(canManage(a, staff('manager', ['SNP'], 'saya'))).toBe(true);
  });

  it('staf tanpa penugasan hanya Owner', () => {
    expect(canManage(me(['SNP', 'manager']), staff('kasir', []))).toBe(false);
    expect(canManage(me(['SNP', 'owner']), staff('kasir', []))).toBe(true);
  });

  it('Owner boleh Owner lain, tetapi tidak di outlet di luar wewenangnya', () => {
    const a = me(['SNP', 'owner']);
    expect(canManage(a, staff('owner', 'all'))).toBe(true);
    expect(canManage(a, staff('kasir', ['KMG']))).toBe(false);
  });

  it('peran campuran → pangkat terendah (setiap peran pemegang izin harus lolos di server)', () => {
    const a = me(['SNP', 'owner'], ['KMG', 'manager']);
    expect(assignableRoles(a)).toEqual(['kasir', 'barista', 'pelayan']);
    expect(canManage(a, staff('manager', ['SNP']))).toBe(false);
  });
});
