declare const tenantContextBrand: unique symbol;

/**
 * Konteks tenant ber-*brand*. Sumber sah (ARCHITECTURE §4, ADR-002 Adendum 1): AuthGuard (token), payload job,
 * factory `forProvisioning()` CLI, dan `forSeed()` (seed/test). Tidak pernah dari body/query/argumen bebas.
 * Brand tipe mencegah literal objek; registri runtime menolak objek hasil cast (`as TenantContext`).
 */
export interface TenantContext {
  readonly tenantId: string;
  readonly outletId?: string;
  readonly userId?: string;
  readonly deviceId?: string;
  readonly [tenantContextBrand]: true;
}

export type TenantContextFields = Omit<TenantContext, typeof tenantContextBrand>;

export class TenantContextError extends Error {
  override readonly name = 'TenantContextError';
}

const minted = new WeakSet<object>();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function checkId(field: string, value: string | undefined): string | undefined {
  if (value !== undefined && !UUID.test(value)) {
    throw new TenantContextError(`${field} bukan UUID`);
  }
  return value;
}

/**
 * @internal Hanya dipanggil sumber sah di `platform/tenancy` (dan kelak AuthGuard, job, provisioning).
 * Ditegakkan test `tenant-context-sources.test.ts`.
 */
export function mintTenantContext(fields: TenantContextFields): TenantContext {
  const tenantId = checkId('tenantId', fields.tenantId);
  if (tenantId === undefined) throw new TenantContextError('tenantId wajib');
  // Salin hanya field yang dikenal: properti tambahan dari objek masukan tidak ikut.
  const ctx = Object.freeze({
    tenantId,
    outletId: checkId('outletId', fields.outletId),
    userId: checkId('userId', fields.userId),
    deviceId: checkId('deviceId', fields.deviceId),
  }) as TenantContext;
  minted.add(ctx);
  return ctx;
}

export function assertTenantContext(ctx: unknown): asserts ctx is TenantContext {
  if (typeof ctx !== 'object' || ctx === null || !minted.has(ctx)) {
    throw new TenantContextError('TenantContext tidak sah atau tidak ada');
  }
}
