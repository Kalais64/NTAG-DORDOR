import { Injectable, Logger } from '@nestjs/common';
import { and, eq, exists, isNull, or, sql } from 'drizzle-orm';

import type { UserStatus, UserStatusPort } from '../../../platform/auth/index.js';
import type { Tx } from '../../../platform/tenancy/index.js';
import { user, userOutletRole } from './schema.js';

/**
 * Implementasi `UserStatusPort` (CORE_IAM-003): satu query berindeks (PK `user` + unik `user_outlet_role
 * (tenant_id, user_id, outlet_id)`) di `tx` withTenant konteks token milik AuthGuard, tanpa cache.
 * `active` hanya bila `status = active` DAN ada penugasan ke outlet token atau semua outlet (`outlet_id` kosong).
 * User tenant lain tidak terlihat (RLS) → `inactive`, jadi token yang `tid`-nya bukan pemilik `sub` selalu ditolak.
 * Alasan penolakan hanya ke log (klien menerima 401 umum); bukan aksi pengguna, jadi tidak diaudit.
 */
@Injectable()
export class UserStatusAdapter implements UserStatusPort {
  private readonly logger = new Logger('UserStatus');

  async check(tx: Tx, userId: string, outletId?: string): Promise<UserStatus> {
    const assignment = tx
      .select({ one: sql`1` })
      .from(userOutletRole)
      .where(
        and(
          eq(userOutletRole.tenantId, user.tenantId),
          eq(userOutletRole.userId, user.id),
          outletId === undefined
            ? undefined
            : or(eq(userOutletRole.outletId, outletId), isNull(userOutletRole.outletId)),
        ),
      );
    const [row] = await tx
      .select({ status: user.status, assigned: exists(assignment).mapWith(Boolean) })
      .from(user)
      .where(eq(user.id, userId));
    if (row?.status === 'active' && (row.assigned || outletId === undefined)) return 'active';
    const reason = !row
      ? 'tidak ditemukan'
      : row.status !== 'active'
        ? row.status
        : 'tanpa penugasan outlet';
    this.logger.warn(`token user ${userId} ditolak di outlet ${outletId ?? '-'}: ${reason}`);
    return 'inactive';
  }
}
