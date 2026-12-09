import {
  EDGES,
  MODULES,
  OUTLET_MODULE_DISABLED,
  OUTLET_MODULE_ENABLED,
  moduleConfigSchema,
} from '@seduhin/contracts';
import type { ModuleCode, ModuleDef, ModuleEdge, ModuleToggleRejectCode } from '@seduhin/contracts';
import { eq, sql } from 'drizzle-orm';

import { audit } from '../audit/index.js';
import { uuidv7 } from '../db/uuidv7.js';
import { outbox } from '../outbox/index.js';
import { tenantContextOf } from '../tenancy/with-tenant.js';
import type { Tx } from '../tenancy/with-tenant.js';
import type { OutletRef } from './outlet-lookup.port.js';
import { outletModule } from './schema.js';

/** Matrix yang dipakai cek aktivasi; test menyuntik fixture (PLATFORM-010 AC2), produksi = `MODULES`/`EDGES`. */
export interface ModuleMatrix {
  readonly modules: Readonly<Record<ModuleCode, ModuleDef>>;
  readonly edges: readonly ModuleEdge[];
}
export const DEFAULT_MATRIX: ModuleMatrix = { modules: MODULES, edges: EDGES };

export type ActivationRejectCode = Exclude<ModuleToggleRejectCode, 'NOT_FOUND' | 'RATE_LIMITED'>;

/**
 * BR-01-3 (murni), modul opsional tersedia: aktifkan butuh semua tujuan `requires` aktif (inti selalu aktif);
 * nonaktifkan ditolak selama ada modul aktif yang `requires` modul ini. `active` = modul opsional aktif di outlet.
 */
export function dependencyRejection(
  m: ModuleMatrix,
  code: ModuleCode,
  enable: boolean,
  active: ReadonlySet<string>,
): 'MODULE_DEPENDENCY_MISSING' | 'MODULE_HAS_DEPENDENTS' | null {
  const requires = m.edges.filter((e) => e.kind === 'requires');
  if (enable) {
    const missing = requires.some(
      (e) => e.from === code && m.modules[e.to].kind !== 'core' && !active.has(e.to),
    );
    return missing ? 'MODULE_DEPENDENCY_MISSING' : null;
  }
  return requires.some((e) => e.to === code && active.has(e.from)) ? 'MODULE_HAS_DEPENDENTS' : null;
}

export interface SetOutletModuleInput {
  /** `null` = kode outlet tidak ditemukan di tenant `tx` (ditolak teraudit). */
  readonly outlet: OutletRef | null;
  readonly outletCode: string;
  readonly module: ModuleCode;
  readonly enabled: boolean;
  readonly reason: string;
}

export type SetOutletModuleResult =
  | { ok: true; changed: boolean; enabled: boolean; outletModuleId?: string }
  | { ok: false; code: ActivationRejectCode };

/** Semua baris `outlet_module` tenant `tx` (RLS). */
export function outletModuleRows(tx: Tx) {
  return tx
    .select({
      id: outletModule.id,
      outletId: outletModule.outletId,
      module: outletModule.module,
      enabled: outletModule.enabled,
    })
    .from(outletModule);
}

/**
 * Satu-satunya penulis `platform.outlet_module` (PLATFORM-010, BP-01.S4) di transaksi `withTenant` pemanggil:
 * kunci per tenant (cek dependensi membaca beberapa baris) → cek → upsert → audit `module.enable|disable` →
 * `OutletModuleEnabled|Disabled@1` ber-`outlet_id` target. Sudah dalam keadaan diminta = audit ok tanpa event.
 * Aktivasi pertama mengisi `config` bawaan `configSchema`; nonaktif/aktif ulang tidak mengubah `config` maupun data
 * modul (BR-01-4). `entity_id` = id baris (atau id yang akan dipakai bila baris belum ada, pola `outlet.create`).
 */
export async function setOutletModule(
  tx: Tx,
  input: SetOutletModuleInput,
  matrix: ModuleMatrix = DEFAULT_MATRIX,
): Promise<SetOutletModuleResult> {
  const { tenantId } = tenantContextOf(tx);
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`platform.outlet-module:${tenantId}`}, 0))`,
  );
  const { outlet, module, enabled, outletCode, reason } = input;
  const rows = outlet
    ? (await outletModuleRows(tx)).filter((r) => r.outletId === outlet.outletId)
    : [];
  const row = rows.find((r) => r.module === module);
  const id = row?.id ?? uuidv7();
  const before = { module, enabled: row?.enabled ?? false };
  const record = (after: Record<string, unknown>, result: 'ok' | 'rejected') =>
    audit.record(
      tx,
      {
        action: enabled ? 'module.enable' : 'module.disable',
        entityType: 'platform.outlet_module',
        entityId: id,
        before,
        after: { module, outletCode, ...after },
        reason,
        result,
      },
      outlet ? { outletId: outlet.outletId } : {},
    );

  const reject = async (rejectCode: ActivationRejectCode): Promise<SetOutletModuleResult> => {
    await record({ enabled: before.enabled, rejectCode }, 'rejected');
    return { ok: false, code: rejectCode };
  };
  if (!outlet) return reject('OUTLET_NOT_FOUND');
  const def = matrix.modules[module];
  const active = new Set(rows.filter((r) => r.enabled).map((r) => r.module));
  const code =
    def.kind !== 'optional' || !def.available
      ? 'MODULE_UNAVAILABLE'
      : outlet.status === 'closed'
        ? 'OUTLET_CLOSED'
        : dependencyRejection(matrix, module, enabled, active);
  if (code !== null) return reject(code);
  if (before.enabled === enabled) {
    await record({ enabled }, 'ok');
    return { ok: true, changed: false, enabled, ...(row ? { outletModuleId: row.id } : {}) };
  }

  if (row) {
    await tx
      .update(outletModule)
      .set({ enabled, updatedAt: sql`now()` })
      .where(eq(outletModule.id, row.id));
  } else {
    const config = moduleConfigSchema(module).parse({}) as Record<string, unknown>;
    await tx
      .insert(outletModule)
      .values({ id, tenantId, outletId: outlet.outletId, module, enabled, config });
  }
  await record({ enabled }, 'ok');
  await outbox.add(
    tx,
    {
      ...(enabled ? OUTLET_MODULE_ENABLED : OUTLET_MODULE_DISABLED),
      payload: { outletId: outlet.outletId, module },
    },
    { outletId: outlet.outletId },
  );
  return { ok: true, changed: true, enabled, outletModuleId: id };
}
