import { isAuthenticatedAccount } from '../account/account-auth.js';
import type { AuthenticatedAccount } from '../account/account-auth.js';
import { TenantContextError, mintTenantContext } from '../tenancy/tenant-context.js';
import type { TenantContext } from '../tenancy/tenant-context.js';

/**
 * Sumber `TenantContext` keempat (ADR-002 Adendum 3 butir 4, 6): akun yang dibuktikan DB + `tenantId` pemilih. Konteks
 * `{tenantId, userId}` tanpa outlet/perangkat, hanya untuk transaksi penerbitan sesi backoffice. `undefined` = bukan
 * keanggotaan aktif akun itu (→ 403 `NOT_A_MEMBER`). Pemanggil dibatasi test sumber (use case login/select-tenant).
 */
export function forLogin(
  account: AuthenticatedAccount,
  tenantId: string,
): { ctx: TenantContext; userId: string } | undefined {
  if (!isAuthenticatedAccount(account)) throw new TenantContextError('akun tidak terbukti');
  const m = account.memberships.find((x) => x.tenantId === tenantId);
  if (!m) return undefined;
  return { ctx: mintTenantContext({ tenantId: m.tenantId, userId: m.userId }), userId: m.userId };
}
