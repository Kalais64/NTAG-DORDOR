import { Inject, Injectable } from '@nestjs/common';
import type { BackofficeMeResponse } from '@seduhin/contracts';
import { and, asc, eq, inArray } from 'drizzle-orm';

import { AccountAuth } from '../../../platform/account/account-auth.js';
import type { BackofficePrincipal } from '../../../platform/auth/index.js';
import { TenantDb, tenantProfile } from '../../../platform/tenancy/index.js';
import { outlet, role, rolePermission, user, userOutletRole } from '../infra/schema.js';

/**
 * `GET /bo/me` (CORE_IAM-005): user + tenant konteks token + outlet yang ditugaskan dengan peran efektif dan izinnya
 * (penugasan khusus outlet menang atas "semua outlet"). Email dari `account_auth_state` (`aid` token terverifikasi),
 * dibaca sebelum `withTenant`. `undefined` = akun tidak ditemukan (401).
 */
@Injectable()
export class BackofficeMe {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(AccountAuth) private readonly accounts: AccountAuth,
  ) {}

  async get(p: BackofficePrincipal): Promise<BackofficeMeResponse | undefined> {
    const state = await this.accounts.authState(p.accountId);
    if (state?.status !== 'active' || p.userId === undefined) return undefined;
    const userId = p.userId;
    return this.db.withTenant(p.ctx, async (tx) => {
      const [u] = await tx
        .select({ id: user.id, displayName: user.displayName })
        .from(user)
        .where(eq(user.id, userId));
      if (!u) return undefined;
      const assigned = await tx
        .select({ outletId: userOutletRole.outletId, roleId: role.id, roleCode: role.code })
        .from(userOutletRole)
        .innerJoin(
          role,
          and(eq(role.tenantId, userOutletRole.tenantId), eq(role.id, userOutletRole.roleId)),
        )
        .where(eq(userOutletRole.userId, userId));
      const perms = assigned.length
        ? await tx
            .select({ roleId: rolePermission.roleId, p: rolePermission.permission })
            .from(rolePermission)
            .where(
              inArray(
                rolePermission.roleId,
                assigned.map((a) => a.roleId),
              ),
            )
            .orderBy(asc(rolePermission.permission))
        : [];
      const outlets = await tx
        .select({ id: outlet.id, code: outlet.code, name: outlet.name, status: outlet.status })
        .from(outlet)
        .orderBy(asc(outlet.code));
      const all = assigned.find((a) => a.outletId === null);
      return {
        user: u,
        account: { email: state.email },
        tenant: await tenantProfile(tx),
        outlets: outlets.flatMap((o) => {
          const a = assigned.find((x) => x.outletId === o.id) ?? all;
          if (!a) return [];
          const permissions = perms.filter((x) => x.roleId === a.roleId).map((x) => x.p);
          return [{ ...o, roleCode: a.roleCode, permissions }];
        }),
      };
    });
  }
}
