// Keputusan kirim ulang/bentrok OpenShift tanpa DB: urutan baca dipaksa deterministik (repository di-mock) untuk
// interleaving yang di Postgres asli hanya muncul sesekali (CI run 47403434541, CORE_SHIFT-001).
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AuthPrincipal } from '../../../platform/auth/index.js';
import type { TenantDb, Tx } from '../../../platform/tenancy/index.js';
import { forSeed } from '../../../platform/tenancy/for-seed.js';
import type { ShiftRecord } from '../infra/shift.repository.js';
import { OpenShift } from './open-shift.js';

const repo = vi.hoisted(() => ({
  findShiftById: vi.fn(),
  findOpenShiftForShare: vi.fn(),
  insertShift: vi.fn(),
  ensureBusinessDay: vi.fn(),
  defaultOpeningFloat: vi.fn(),
}));
vi.mock('../infra/shift.repository.js', () => repo);
vi.mock('../../core-iam/index.js', () => ({
  CoreIam: {
    hasPermission: vi.fn(() => Promise.resolve(true)),
    // CORE_IAM-009: facade menghitung tanggal usaha (`outletClock(tx, outletId, at)`).
    outletClock: vi.fn(() =>
      Promise.resolve({ timezone: 'Asia/Jakarta', businessDate: '2026-12-09', cutoff: '05:00' }),
    ),
  },
}));

const T = '01938000-0000-7000-8000-000000000001';
const O = '01938000-0000-7000-8000-000000000002';
const D = '01938000-0000-7000-8000-000000000003';
const U = '01938000-0000-7000-8000-000000000004';
const ID = '01938000-0000-7000-8000-0000000000aa';
const OTHER = '01938000-0000-7000-8000-0000000000bb';

const auth: AuthPrincipal = {
  scheme: 'bearer',
  ctx: forSeed(T, { outletId: O, deviceId: D, userId: U }),
  tenantId: T,
  outletId: O,
  deviceId: D,
  ver: 1,
  userId: U,
};
const record = (id: string, deviceId = D): ShiftRecord => ({
  id,
  outletId: O,
  deviceId,
  businessDayId: '01938000-0000-7000-8000-0000000000dd',
  businessDate: '2026-12-09',
  openingFloat: 200_000n,
  openedBy: U,
  openedAt: new Date('2026-12-09T03:00:00Z'),
  openedOffline: false,
  status: 'open',
});

const tx = Object.create(null) as Tx; // tidak pernah dipakai: repository & CoreIam di-mock
const db = { withTenant: (_ctx: unknown, fn: (t: Tx) => Promise<unknown>) => fn(tx) };
const useCase = new OpenShift(db as unknown as TenantDb, { now: () => new Date() });

beforeEach(() => {
  vi.resetAllMocks();
});

describe('OpenShift replay/bentrok (CORE_SHIFT-001)', () => {
  it('transaksi paralel ID sama commit di antara dua baca → 200 replay data asli, bukan SHIFT_ALREADY_OPEN', async () => {
    const original = record(ID);
    repo.findShiftById.mockResolvedValueOnce(undefined); // baca 1: transaksi pertama belum commit
    repo.findOpenShiftForShare.mockResolvedValueOnce(original); // baca 2: sudah commit
    await expect(useCase.execute(auth, { id: ID })).resolves.toEqual({
      created: false,
      shift: original,
    });
    expect(repo.insertShift).not.toHaveBeenCalled();
  });

  it('perangkat sudah punya shift open ber-ID lain → 409 SHIFT_ALREADY_OPEN {shiftId}', async () => {
    repo.findShiftById.mockResolvedValueOnce(undefined);
    repo.findOpenShiftForShare.mockResolvedValueOnce(record(OTHER));
    await expect(useCase.execute(auth, { id: ID })).rejects.toMatchObject({
      code: 'SHIFT_ALREADY_OPEN',
      details: { shiftId: OTHER },
    });
  });

  it('ID dipakai perangkat lain → 409 ID_UNAVAILABLE tanpa details', async () => {
    repo.findShiftById.mockResolvedValueOnce(record(ID, OTHER));
    const e: unknown = await useCase.execute(auth, { id: ID }).catch((x: unknown) => x);
    expect(e).toMatchObject({ code: 'ID_UNAVAILABLE', status: 409, details: undefined });
  });

  it('ID dipakai baris tak terlihat RLS (insert bentrok, baca ulang kosong) → kode & pesan sama persis', async () => {
    repo.findShiftById.mockResolvedValue(undefined);
    repo.findOpenShiftForShare.mockResolvedValue(undefined);
    repo.ensureBusinessDay.mockResolvedValueOnce({ id: OTHER, status: 'open' });
    repo.insertShift.mockResolvedValueOnce(false);
    const hidden: unknown = await useCase
      .execute(auth, { id: ID, openingFloat: 0n })
      .catch((x: unknown) => x);
    repo.findShiftById.mockResolvedValueOnce(record(ID, OTHER));
    const visible: unknown = await useCase.execute(auth, { id: ID }).catch((x: unknown) => x);
    expect(hidden).toMatchObject({ code: 'ID_UNAVAILABLE', details: undefined });
    expect((hidden as Error).message).toBe((visible as Error).message);
  });
});
