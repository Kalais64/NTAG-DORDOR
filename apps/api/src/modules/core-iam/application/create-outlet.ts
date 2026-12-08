import { OUTLET_CREATED } from '@seduhin/contracts';
import type { OutletCreatedV1 } from '@seduhin/contracts';
import { count, inArray, sql } from 'drizzle-orm';

import { audit } from '../../../platform/audit/index.js';
import { uuidv7 } from '../../../platform/db/uuidv7.js';
import { outbox } from '../../../platform/outbox/index.js';
import type {
  OutletCreateInput,
  OutletCreateRejectCode,
  OutletCreateResult,
} from '../../../platform/provisioning/index.js';
import { tenantStanding } from '../../../platform/tenancy/index.js';
import type { Tx } from '../../../platform/tenancy/index.js';
import { outlet } from '../infra/schema.js';

/** Status yang memakai kuota (BR-01-2): `setup` ikut dihitung, `closed` tidak. */
const QUOTA_STATUSES = ['setup', 'active', 'temporarily_closed'] as const;

/**
 * `CoreIam.createOutlet(tx, input)` (CORE_IAM-004, BP-01.S2) di transaksi `withTenant` pemanggil. Kunci kuota per
 * tenant DI SINI (bukan di CLI) agar pemanggil lain kelak (form Owner) ikut terserialkan → tenant aktif → kuota →
 * `INSERT … ON CONFLICT DO NOTHING` (kode bentrok = 0 baris) → audit `outlet.create` → outbox `OutletCreated@1`.
 * Penolakan = audit `rejected` + `{ok:false}`; isi tidak divalidasi ulang di sini (CHECK DB = pagar terakhir).
 */
export async function createOutlet(tx: Tx, input: OutletCreateInput): Promise<OutletCreateResult> {
  const outletId = uuidv7();
  const after = {
    code: input.code,
    name: input.name,
    timezone: input.timezone,
    dayCutoff: input.dayCutoff,
    status: 'setup',
  };
  const reject = async (code: OutletCreateRejectCode): Promise<OutletCreateResult> => {
    await audit.record(tx, {
      action: 'outlet.create',
      entityType: 'iam.outlet',
      entityId: outletId,
      after: { ...after, rejectCode: code },
      reason: input.reason,
      result: 'rejected',
    });
    return { ok: false, code };
  };

  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(
    'iam.outlet-quota:' || platform.current_tenant_id()::text, 0))`);
  const standing = await tenantStanding(tx);
  if (!standing.active) return reject('TENANT_INACTIVE');
  const [used] = await tx
    .select({ n: count() })
    .from(outlet)
    .where(inArray(outlet.status, [...QUOTA_STATUSES]));
  if ((used?.n ?? 0) >= standing.outletQuota) return reject('OUTLET_QUOTA_EXCEEDED');

  const inserted = await tx
    .insert(outlet)
    .values({
      id: outletId,
      tenantId: sql`platform.current_tenant_id()`,
      code: input.code,
      name: input.name,
      timezone: input.timezone,
      dayCutoff: input.dayCutoff,
      npwpd: input.npwpd ?? null,
      receiptHeader: input.receiptHeader ?? '',
      receiptFooter: input.receiptFooter ?? '',
      status: 'setup',
    })
    .onConflictDoNothing()
    .returning({ id: outlet.id });
  if (inserted.length === 0) return reject('OUTLET_CODE_TAKEN');

  await audit.record(
    tx,
    {
      action: 'outlet.create',
      entityType: 'iam.outlet',
      entityId: outletId,
      after,
      reason: input.reason,
    },
    { outletId },
  );
  const payload: OutletCreatedV1 = {
    outletId,
    code: input.code,
    name: input.name,
    timezone: input.timezone,
    dayCutoff: input.dayCutoff,
  };
  await outbox.add(tx, { ...OUTLET_CREATED, payload }, { outletId });
  return { ok: true, outletId };
}
