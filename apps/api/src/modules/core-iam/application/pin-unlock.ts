import { Inject, Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';

import { audit } from '../../../platform/audit/index.js';
import { CLOCK } from '../../../platform/clock/clock.js';
import type { Clock } from '../../../platform/clock/clock.js';
import type { TenantContext } from '../../../platform/tenancy/index.js';
import { TenantDb } from '../../../platform/tenancy/index.js';
import { user } from '../infra/schema.js';
import { effectiveRole, hierarchyVerdict } from './permissions.js';
import { pinStatusOf } from './staff-directory.js';

export type PinUnlockResult =
  | { kind: 'ok'; changed: boolean }
  | { kind: 'self' }
  | { kind: 'role_hierarchy' }
  | { kind: 'not_found' }
  | { kind: 'not_in_outlet' };

/**
 * Buka kunci/blokir PIN staf (CORE_IAM-002). Izin `iam.pin.unlock` sudah dicek AuthGuard; pembuka = user token,
 * outlet = outlet token. Target wajib di tenant (RLS → 404) dan ditugaskan di outlet token (atau semua outlet), bukan
 * diri sendiri, dan perannya di bawah pembuka (`canActOn`: Owner hanya dibuka Owner; peran sistem berpangkat < pembuka; peran kustom →
 * izin target ⊆ izin pembuka).
 * Pelanggaran hierarki → audit `auth.pin_unlocked` `rejected` (ter-commit, tanpa perubahan PIN), dicek sebelum status
 * PIN agar penolakan tidak membocorkan apakah target terkunci. Baris target dikunci (`FOR UPDATE`) agar status `before`
 * di audit konsisten dengan login paralel. Target tidak terkunci → tanpa perubahan & tanpa audit. Tidak mengubah
 * sesi/token (tanpa `lockFamily`).
 */
@Injectable()
export class PinUnlock {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  execute(ctx: TenantContext, targetUserId: string, reason: string): Promise<PinUnlockResult> {
    // Pertahanan berlapis (QA-I002-01): controller sudah menormalisasi; UUID dibandingkan tanpa peka huruf.
    if (targetUserId.toLowerCase() === ctx.userId?.toLowerCase()) {
      return Promise.resolve({ kind: 'self' });
    }
    const now = this.clock.now();
    return this.db.withTenant(ctx, async (tx): Promise<PinUnlockResult> => {
      const [u] = await tx
        .select({
          pinFailedCount: user.pinFailedCount,
          pinLockedUntil: user.pinLockedUntil,
          pinConsecutiveFailures: user.pinConsecutiveFailures,
          pinBlockedAt: user.pinBlockedAt,
        })
        .from(user)
        .where(eq(user.id, targetUserId))
        .for('update');
      if (!u) return { kind: 'not_found' };
      const outletId = ctx.outletId ?? '';
      if (!(await effectiveRole(tx, targetUserId, outletId))) {
        return { kind: 'not_in_outlet' };
      }
      const pinStatus = pinStatusOf(u, now);
      const before = {
        pinStatus,
        lockedUntil: u.pinLockedUntil?.toISOString() ?? null,
        blockedAt: u.pinBlockedAt?.toISOString() ?? null,
        failedCount: u.pinFailedCount,
        consecutiveFailures: u.pinConsecutiveFailures,
      };
      const verdict = await hierarchyVerdict(tx, ctx.userId ?? '', outletId, targetUserId);
      if (!verdict.ok) {
        await audit.record(tx, {
          action: 'auth.pin_unlocked',
          entityType: 'iam.user',
          entityId: targetUserId,
          result: 'rejected',
          before,
          after: {
            pinStatus,
            rejectCode: 'ROLE_HIERARCHY',
            ownerOnly: verdict.ownerOnly,
            outranked: verdict.outranked,
            targetRoles: verdict.targetRoles,
            missingPermissions: verdict.missingPermissions,
          },
          reason,
        });
        return { kind: 'role_hierarchy' };
      }
      if (pinStatus === 'normal') return { kind: 'ok', changed: false };
      await tx
        .update(user)
        .set({
          pinFailedCount: 0,
          pinLockedUntil: null,
          pinConsecutiveFailures: 0,
          pinBlockedAt: null,
          updatedAt: sql`now()`,
        })
        .where(eq(user.id, targetUserId));
      await audit.record(tx, {
        action: 'auth.pin_unlocked',
        entityType: 'iam.user',
        entityId: targetUserId,
        before,
        after: { pinStatus: 'normal' },
        reason,
      });
      return { kind: 'ok', changed: true };
    });
  }
}
