import {
  ProvisionRejectCodeSchema,
  ProvisionTenantArgsSchema,
  TENANT_PROVISIONED,
} from '@seduhin/contracts';
import type {
  ProvisionRejectCode,
  ProvisionTenantResult,
  TenantProvisionedV1,
} from '@seduhin/contracts';
import { sql } from 'drizzle-orm';

import { generateTempPassword, hashArgon2id } from '../crypto/argon2id.js';
import { uuidv7 } from '../db/uuidv7.js';
import { outboxEvent } from '../outbox/schema.js';
import type { TenantDb } from '../tenancy/with-tenant.js';
import { forProvisioning } from './for-provisioning.js';
import type { TenantDefaultsPort } from './tenant-defaults.port.js';

/** Argumen CLI tidak lengkap/bentuk salah: ditolak sebelum menyentuh DB (tanpa audit). */
export class ProvisionUsageError extends Error {
  override readonly name = 'ProvisionUsageError';
}

type FnResult =
  | { ok: true; accountId: string; accountCreated: boolean }
  | { ok: false; code: ProvisionRejectCode };

function asFnResult(v: unknown): FnResult {
  const r = v as Partial<{ ok: boolean; code: string; accountId: string; accountCreated: boolean }>;
  if (r.ok === true && typeof r.accountId === 'string' && typeof r.accountCreated === 'boolean')
    return { ok: true, accountId: r.accountId, accountCreated: r.accountCreated };
  // Kode penolakan divalidasi terhadap enum kontrak: kode SQL yang tidak dikenal = galat teknis (rollback).
  if (r.ok === false) return { ok: false, code: ProvisionRejectCodeSchema.parse(r.code) };
  throw new Error('provision_tenant: keluaran tidak dikenal');
}

/**
 * BP-01.S1 dalam SATU transaksi `withTenant(forProvisioning())` sebagai `app` (PLATFORM-004):
 * fungsi `platform.provision_tenant` → bila ok, `TenantDefaultsPort.apply` + outbox `TenantProvisioned` v1 → commit.
 * Penolakan bisnis tetap commit (audit `rejected` tersimpan); galat teknis = rollback penuh.
 */
export class ProvisionTenant {
  constructor(
    private readonly db: TenantDb,
    private readonly defaults: TenantDefaultsPort,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async execute(raw: unknown): Promise<ProvisionTenantResult> {
    const parsed = ProvisionTenantArgsSchema.safeParse(raw);
    if (!parsed.success) {
      const fields = parsed.error.issues.map((i) => i.path.join('.') || '(root)');
      throw new ProvisionUsageError(`argumen tidak valid: ${[...new Set(fields)].join(', ')}`);
    }
    const args = parsed.data;
    const ctx = forProvisioning();
    const tenantId = ctx.tenantId;
    const ownerUserId = uuidv7();
    // Dibuat selalu karena app tidak bisa melihat apakah akun sudah ada; hanya dipakai bila akun baru.
    const tempPassword = generateTempPassword();
    const passwordHash = await hashArgon2id(tempPassword);

    return this.db.withTenant(ctx, async (tx) => {
      const { rows } = await tx.execute<{ r: unknown }>(
        sql`select platform.provision_tenant(${tenantId}::uuid, ${args.code}, ${args.name},
              ${args.ownerEmail}, ${passwordHash}, ${ownerUserId}::uuid, ${args.note}) as r`,
      );
      const r = asFnResult(rows[0]?.r);
      if (!r.ok) return { ok: false, code: r.code, tenantId, ownerUserId, accountCreated: false };

      await this.defaults.apply(tx, {
        tenantId,
        ownerUserId,
        accountId: r.accountId,
        ownerName: args.ownerName,
      });
      const payload: TenantProvisionedV1 = {
        tenantId,
        code: args.code,
        name: args.name,
        ownerUserId,
        provisionedAt: this.now().toISOString(),
      };
      await tx.insert(outboxEvent).values({
        id: uuidv7(),
        tenantId,
        type: TENANT_PROVISIONED.type,
        version: TENANT_PROVISIONED.version,
        payload,
      });
      return {
        ok: true,
        tenantId,
        ownerUserId,
        accountCreated: r.accountCreated,
        ...(r.accountCreated ? { tempPassword } : {}),
      };
    });
  }
}
