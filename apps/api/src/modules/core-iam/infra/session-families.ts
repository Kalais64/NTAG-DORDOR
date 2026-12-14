import { and, eq, ne, sql } from 'drizzle-orm';

import type { Tx } from '../../../platform/tenancy/index.js';
import { authSession } from './schema.js';

/** Batas ulang `lockBackofficeFamilies` (tiap ulang = login paralel baru; normalnya 1). */
const LOCK_ATTEMPTS = 5;

/** Sinyal internal `lockBackofficeFamilies`: daftar berubah → rollback savepoint, ulangi dengan daftar baru. */
class UnstableFamilies extends Error {
  constructor(readonly families: string[]) {
    super('daftar family berubah');
  }
}

/** Advisory lock transaksi per (tenant, family); reentrant, lepas saat commit/rollback. */
export async function lockFamily(tx: Tx, tenantId: string, familyId: string): Promise<void> {
  await tx.execute(sql`select iam.auth_session_family_lock(${tenantId}::uuid, ${familyId}::uuid)`);
}

/**
 * Kunci semua family yang belum dicabut milik user (atau seluruh tenant bila `userId` kosong), opsional satu `kind`, SELALU
 * dalam urutan global `family_id` naik (aturan untuk setiap jalur yang mengunci >1 family). Kunci diambil di savepoint lalu
 * daftar dibaca ulang (statement baru: melihat rotasi/login yang commit sebelum kunci didapat). Muncul family yang belum
 * dikunci (login paralel) → ROLLBACK TO SAVEPOINT (melepas kunci advisory transaksi yang diambil di dalamnya) dan ulangi
 * dengan daftar baru, sehingga kunci tidak pernah diambil keluar urutan (tanpa 40P01 dengan pengunci-banyak lain).
 * Family yang hilang (dicabut paralel) aman: kuncinya superset.
 */
export async function lockFamilies(
  tx: Tx,
  tenantId: string,
  filter: { userId?: string; kind?: 'backoffice' | 'pos_pin' },
): Promise<string[]> {
  const { userId, kind } = filter;
  const families = async (q: Tx) =>
    (
      await q
        .selectDistinct({ familyId: authSession.familyId })
        .from(authSession)
        .where(
          and(
            eq(authSession.tenantId, tenantId), // RLS sudah membatasi; eksplisit = pertahanan berlapis
            userId === undefined ? undefined : eq(authSession.userId, userId),
            kind === undefined ? undefined : eq(authSession.kind, kind),
            ne(authSession.status, 'revoked'),
          ),
        )
        .orderBy(authSession.familyId)
    ).map((r) => r.familyId);
  let want = await families(tx);
  for (let attempt = 1; ; attempt++) {
    const held = new Set(want);
    const now = await tx
      .transaction(async (sp) => {
        for (const f of want) await lockFamily(sp, tenantId, f);
        const again = await families(sp);
        if (again.every((f) => held.has(f))) return again;
        if (attempt >= LOCK_ATTEMPTS) throw new Error('family sesi terus bertambah saat dikunci');
        throw new UnstableFamilies(again);
      })
      .catch((e: unknown) => {
        if (e instanceof UnstableFamilies) return e;
        throw e;
      });
    if (!(now instanceof UnstableFamilies)) return now;
    want = now.families;
  }
}

/** `lockFamilies` untuk family `backoffice` (CORE_IAM-006/008). */
export function lockBackofficeFamilies(
  tx: Tx,
  tenantId: string,
  userId?: string,
): Promise<string[]> {
  return lockFamilies(tx, tenantId, { userId, kind: 'backoffice' });
}

/** Kunci family diambil di sini juga (reentrant) agar pemanggil baru tidak bisa lupa; trigger 0020 = pagar DB. */
export async function revokeFamily(
  tx: Tx,
  tenantId: string,
  familyId: string,
  now: Date,
): Promise<number> {
  await lockFamily(tx, tenantId, familyId);
  const rows = await tx
    .update(authSession)
    .set({ status: 'revoked', revokedAt: now, updatedAt: sql`now()` })
    .where(and(eq(authSession.familyId, familyId), ne(authSession.status, 'revoked')))
    .returning({ id: authSession.id });
  return rows.length;
}
