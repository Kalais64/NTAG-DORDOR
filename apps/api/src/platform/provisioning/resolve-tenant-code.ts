import { sql } from 'drizzle-orm';
import { z } from 'zod';

import type { Db } from '../tenancy/with-tenant.js';

const ResolutionSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), tenantId: z.uuid() }),
  z.object({ ok: z.literal(false), code: z.enum(['NOT_FOUND', 'RATE_LIMITED']) }),
]);
export type TenantResolution = z.output<typeof ResolutionSchema>;

/**
 * Kode tenant → id lewat `platform.resolve_tenant_code` (fungsi `sys_fn`, ADR-002 Adendum 2 butir 5): SATU statement
 * autocommit di pool `app` tanpa konteks tenant, sebelum `withTenant(forOperator)`. Audit `tenant.resolve` dan hitungan
 * rate-limit ter-commit lebih dulu, jadi tidak hilang bila transaksi bisnis rollback. Bukan pintu transaksi: satu
 * pemanggilan fungsi, tanpa `set_config`. Hanya `platform/provisioning/` yang memanggil (test sumber).
 */
export class TenantCodeResolver {
  constructor(private readonly db: Db) {}

  async resolve(code: string): Promise<TenantResolution> {
    const { rows } = await this.db.execute<{ r: unknown }>(
      sql`select platform.resolve_tenant_code(${code}) as r`,
    );
    // Keluaran tak dikenal = galat teknis (exit 3), bukan penolakan.
    return ResolutionSchema.parse(rows[0]?.r);
  }
}
