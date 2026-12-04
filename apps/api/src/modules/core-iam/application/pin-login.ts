import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, isNull, or, sql } from 'drizzle-orm';

import { auditLog } from '../../../platform/audit/schema.js';
import { CLOCK } from '../../../platform/clock/clock.js';
import type { Clock } from '../../../platform/clock/clock.js';
import { verifyArgon2id } from '../../../platform/crypto/argon2id.js';
import { PlatformSettings } from '../../../platform/settings/platform-settings.js';
import type { TenantContext } from '../../../platform/tenancy/index.js';
import { TenantDb } from '../../../platform/tenancy/index.js';
import { role, rolePermission, user, userOutletRole } from '../infra/schema.js';

export interface LoggedInUser {
  id: string;
  displayName: string;
  roleCode: string;
  permissions: string[];
}

export type PinLoginResult =
  | { kind: 'ok'; user: LoggedInUser }
  | { kind: 'invalid'; attemptsLeft: number }
  | { kind: 'locked'; lockedUntil: Date }
  | { kind: 'not_in_outlet' };

/**
 * Login PIN kasir (CORE_IAM-001, BR-01-9/11). Tenant/outlet dari konteks token perangkat. Urutan: user di tenant
 * (RLS) → penugasan outlet (403, tanpa menghitung) → kunci (423, tidak diperpanjang) → argon2id → satu
 * `UPDATE … RETURNING` atomik yang menghitung salah PIN / mengunci / mereset. Hasil dikembalikan, bukan dilempar,
 * agar penambahan hitungan + audit tetap ter-commit saat respons 401/423.
 */
@Injectable()
export class PinLogin {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(PlatformSettings) private readonly settings: PlatformSettings,
  ) {}

  async execute(ctx: TenantContext, userId: string, pin: string): Promise<PinLoginResult> {
    const outletId = ctx.outletId ?? '';
    const now = this.clock.now();
    const found = await this.db.withTenant(ctx, async (tx) => {
      const limits = await this.settings.ints(tx);
      const [u] = await tx.select().from(user).where(eq(user.id, userId));
      if (u?.status !== 'active') return { limits, u: undefined };
      const [assignment] = await tx
        .select({ roleId: role.id, roleCode: role.code })
        .from(userOutletRole)
        .innerJoin(
          role,
          and(eq(role.tenantId, userOutletRole.tenantId), eq(role.id, userOutletRole.roleId)),
        )
        .where(
          and(
            eq(userOutletRole.userId, userId),
            or(eq(userOutletRole.outletId, outletId), isNull(userOutletRole.outletId)),
          ),
        )
        // Penugasan khusus outlet ini lebih diutamakan daripada "semua outlet".
        .orderBy(sql`${userOutletRole.outletId} is null`)
        .limit(1);
      const permissions = assignment
        ? await tx
            .select({ p: rolePermission.permission })
            .from(rolePermission)
            .where(eq(rolePermission.roleId, assignment.roleId))
            .orderBy(asc(rolePermission.permission))
        : [];
      return { limits, u, assignment, permissions: permissions.map((r) => r.p) };
    });

    const max = found.limits['auth.pin_max_attempts'];
    const { u } = found;
    if (!u) return { kind: 'invalid', attemptsLeft: max }; // tenant lain/nonaktif: tanpa menghitung
    if (!found.assignment) return { kind: 'not_in_outlet' };
    if (u.pinLockedUntil && u.pinLockedUntil > now) {
      return { kind: 'locked', lockedUntil: u.pinLockedUntil };
    }
    const ok = u.pinHash !== null && (await verifyArgon2id(u.pinHash, pin));
    const lockUntil = new Date(now.getTime() + found.limits['auth.pin_lock_minutes'] * 60_000);
    const notLocked = sql`(${user.pinLockedUntil} is null or ${user.pinLockedUntil} <= ${now.toISOString()}::timestamptz)`;

    return this.db.withTenant(ctx, async (tx): Promise<PinLoginResult> => {
      const where = and(eq(user.tenantId, ctx.tenantId), eq(user.id, userId), notLocked);
      const reached = sql`${user.pinFailedCount} + 1 >= ${max}`;
      const [row] = ok
        ? await tx
            .update(user)
            .set({ pinFailedCount: 0, updatedAt: sql`now()` })
            .where(where)
            .returning({ count: user.pinFailedCount, lockedUntil: user.pinLockedUntil })
        : await tx
            .update(user)
            .set({
              pinFailedCount: sql`case when ${reached} then 0 else ${user.pinFailedCount} + 1 end`,
              pinLockedUntil: sql`case when ${reached} then ${lockUntil.toISOString()}::timestamptz else ${user.pinLockedUntil} end`,
              updatedAt: sql`now()`,
            })
            .where(where)
            .returning({ count: user.pinFailedCount, lockedUntil: user.pinLockedUntil });

      if (!row) {
        // Dikunci percobaan paralel di antara baca dan update.
        const [cur] = await tx
          .select({ lockedUntil: user.pinLockedUntil })
          .from(user)
          .where(eq(user.id, userId));
        return { kind: 'locked', lockedUntil: cur?.lockedUntil ?? lockUntil };
      }
      if (ok) {
        return {
          kind: 'ok',
          user: {
            id: u.id,
            displayName: u.displayName,
            roleCode: found.assignment?.roleCode ?? '',
            permissions: found.permissions,
          },
        };
      }
      if (row.lockedUntil && row.lockedUntil > now) {
        await tx.insert(auditLog).values({
          tenantId: ctx.tenantId,
          outletId,
          actorUserId: userId,
          actorDeviceId: ctx.deviceId,
          action: 'auth.pin_locked',
          entityType: 'iam.user',
          entityId: userId,
          after: { lockedUntil: row.lockedUntil.toISOString(), maxAttempts: max },
        });
        return { kind: 'locked', lockedUntil: row.lockedUntil };
      }
      return { kind: 'invalid', attemptsLeft: max - row.count };
    });
  }
}
