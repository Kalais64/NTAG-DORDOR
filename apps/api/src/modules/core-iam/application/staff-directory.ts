import { Inject, Injectable } from '@nestjs/common';
import type { StaffListResponse } from '@seduhin/contracts';
import { and, asc, eq, isNotNull, isNull, or } from 'drizzle-orm';

import type { TenantContext } from '../../../platform/tenancy/index.js';
import { TenantDb } from '../../../platform/tenancy/index.js';
import { outlet, user, userOutletRole } from '../infra/schema.js';

/** `GET /pos/staff`: staf aktif ber-PIN yang ditugaskan ke outlet perangkat (atau semua outlet), urut nama. */
@Injectable()
export class StaffDirectory {
  constructor(@Inject(TenantDb) private readonly db: TenantDb) {}

  list(ctx: TenantContext, outletId: string): Promise<StaffListResponse> {
    return this.db.withTenant(ctx, async (tx) => {
      const [o] = await tx
        .select({ code: outlet.code, name: outlet.name, timezone: outlet.timezone })
        .from(outlet)
        .where(eq(outlet.id, outletId));
      if (!o) throw new Error(`outlet perangkat ${outletId} tidak ada`);
      const staff = await tx
        .selectDistinct({ id: user.id, displayName: user.displayName })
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
      return { outlet: o, staff };
    });
  }
}
