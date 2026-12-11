import { randomBytes } from 'node:crypto';

import { RESET_TEMP_PASSWORD_MIN_LENGTH, ResetPasswordArgsSchema } from '@seduhin/contracts';
import type { ResetPasswordResult } from '@seduhin/contracts';
import { sql } from 'drizzle-orm';
import { z } from 'zod';

import type { AccountAuth } from '../account/account-auth.js';
import { hashArgon2id } from '../crypto/argon2id.js';
import type { TenantDb } from '../tenancy/with-tenant.js';
import { forOperator, lockOperatorTenant } from './for-operator.js';
import { ProvisionUsageError } from './provision-tenant.js';
import type { TenantCodeResolver } from './resolve-tenant-code.js';
import type { SessionRevokerPort } from './session-revoker.port.js';

const FnResultSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), userId: z.uuid() }),
  z.object({
    ok: z.literal(false),
    code: z.enum(['NOT_FOUND', 'MULTI_TENANT_ACCOUNT', 'RATE_LIMITED']),
    otherTenantCount: z.int().positive().optional(),
  }),
]);

/** Sandi sementara base64url dari `crypto.randomBytes`, panjang max(20, `auth.password_min_length`). */
function tempPassword(length: number): string {
  return randomBytes(Math.ceil((length * 3) / 4))
    .toString('base64url')
    .slice(0, length);
}

/**
 * CLI operator `account:reset-password` (CORE_IAM-008, ADR-002 Adendum 2): argumen tak valid → `ProvisionUsageError`
 * sebelum DB → resolve kode tenant (autocommit, teraudit) → sandi sementara + argon2id di luar transaksi → SATU transaksi
 * `withTenant(forOperator)`: kunci `platform-cli` → kunci family backoffice tenant (terurut, sebelum baris akun) →
 * `platform.account_reset_password` → cabut sesi backoffice user sasaran di tenant ini. Sandi sementara hanya di hasil.
 */
export class ResetAccountPassword {
  constructor(
    private readonly db: TenantDb,
    private readonly resolver: TenantCodeResolver,
    private readonly accounts: AccountAuth,
    private readonly sessions: SessionRevokerPort,
  ) {}

  async execute(raw: unknown): Promise<ResetPasswordResult> {
    const parsed = ResetPasswordArgsSchema.safeParse(raw);
    if (!parsed.success) {
      const fields = parsed.error.issues.map((i) => i.path.join('.') || '(root)');
      throw new ProvisionUsageError(`argumen tidak valid: ${[...new Set(fields)].join(', ')}`);
    }
    const args = parsed.data;
    const resolved = await this.resolver.resolve(args.tenantCode);
    if (!resolved.ok) return { ok: false, code: resolved.code };
    const length = Math.max(
      RESET_TEMP_PASSWORD_MIN_LENGTH,
      await this.accounts.passwordMinLength(),
    );
    const temp = tempPassword(length);
    const hash = await hashArgon2id(temp);
    const tenantId = resolved.tenantId;

    return this.db.withTenant(forOperator(tenantId), async (tx) => {
      await lockOperatorTenant(tx);
      await this.sessions.lockTenantBackoffice(tx, tenantId);
      const { rows } = await tx.execute<{ r: unknown }>(
        sql`select platform.account_reset_password(${args.email}, ${hash}, ${args.note},
              ${args.multiTenantAck}) as r`,
      );
      const r = FnResultSchema.parse(rows[0]?.r);
      if (!r.ok) return r;
      await this.sessions.revokeBackofficeSessions(tx, tenantId, r.userId);
      return { ok: true, tempPassword: temp };
    });
  }
}
