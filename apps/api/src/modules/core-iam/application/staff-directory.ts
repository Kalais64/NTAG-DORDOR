import { Inject, Injectable } from '@nestjs/common';
import type { PinStatus, StaffListResponse } from '@seduhin/contracts';
import { and, asc, eq, isNotNull, isNull, or } from 'drizzle-orm';

import { CLOCK } from '../../../platform/clock/clock.js';
import type { Clock } from '../../../platform/clock/clock.js';
import type { TenantContext } from '../../../platform/tenancy/index.js';
import { TenantDb } from '../../../platform/tenancy/index.js';
import { outlet, user, userOutletRole } from '../infra/schema.js';

/** Status PIN (ERD §3 iam.user): blokir menang atas kunci sementara; kunci lewat = normal. */
export function pinStatusOf(
  u: { pinBlockedAt: Date | null; pinLockedUntil: Date | null },
  now: Date,
): PinStatus {
  if (u.pinBlockedAt) return 'blocked';
  return u.pinLockedUntil && u.pinLockedUntil > now ? 'locked' : 'normal';
}

/**
 * `GET /pos/staff`: staf aktif ber-PIN yang ditugaskan ke outlet perangkat (atau semua outlet), urut nama, dengan
 * status PIN (CORE_IAM-002; `lockedUntil` hanya bila terkunci sementara).
 */
@Injectable()
export class StaffDirectory {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  list(ctx: TenantContext, outletId: string): Promise<StaffListResponse> {
    const now = this.clock.now();
    return this.db.withTenant(ctx, async (tx) => {
      const [o] = await tx
        .select({ code: outlet.code, name: outlet.name, timezone: outlet.timezone })
        .from(outlet)
        .where(eq(outlet.id, outletId));
      if (!o) throw new Error(`outlet perangkat ${outletId} tidak ada`);
      const rows = await tx
        .selectDistinct({
          id: user.id,
          displayName: user.displayName,
          pinLockedUntil: user.pinLockedUntil,
          pinBlockedAt: user.pinBlockedAt,
        })
        .from(user)
        .innerJoin(
          userOutletRole,
          and(eq(userOutletRole.tenantId, user.tenantId), eq(userOutletRole.userId, user.id)),
        )
        .where(
          and(
            eq(user.status, 'active'),
            isNotNull(user.pinHash),
            or(eq(userOutletRole.outletId, outletId), isNull(userOutletRole.outletId)),
          ),
        )
        .orderBy(asc(user.displayName), asc(user.id));
      const staff = rows.map((r) => {
        const pinStatus = pinStatusOf(r, now);
        return {
          id: r.id,
          displayName: r.displayName,
          pinStatus,
          ...(pinStatus === 'locked' && r.pinLockedUntil
            ? { lockedUntil: r.pinLockedUntil.toISOString() }
            : {}),
        };
      });
      return { outlet: o, staff };
    });
  }
}
