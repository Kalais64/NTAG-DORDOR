import { PERMISSION } from '@seduhin/contracts';
import { sql } from 'drizzle-orm';

import { audit } from '../../../platform/audit/index.js';
import type { Tx } from '../../../platform/tenancy/index.js';

/**
 * Evaluator aktivasi outlet (G1-8, BR-01-2): outlet `setup` + `first_pos_paired_at` terisi + ≥1 staf `active` ber-PIN
 * (bukan `pin_reset_required`) yang peran EFEKTIF-nya di outlet itu (khusus outlet mengalahkan semua outlet) memegang
 * `pos.payment.cash` → `active` + audit `outlet.activate`. Satu `UPDATE … WHERE status = 'setup'` atomik (paralel aman,
 * hanya satu yang mengaudit). Tidak pernah menurunkan status. Dipanggil setiap tulis staf yang menyentuh penugasan/PIN/
 * peran/status (CORE_IAM-007) dan pairing POS pertama (G1-3). `trigger` = action pemicu untuk audit.
 */
export async function activateOutletIfReady(
  tx: Tx,
  outletId: string,
  trigger: string,
): Promise<boolean> {
  const { rows } = await tx.execute<{ id: string }>(sql`
    update iam.outlet o set status = 'active', updated_at = now()
     where o.id = ${outletId} and o.status = 'setup' and o.first_pos_paired_at is not null
       and exists (
         select 1 from iam."user" u
           join iam.user_outlet_role a on a.tenant_id = u.tenant_id and a.user_id = u.id
           join iam.role_permission p on p.role_id = a.role_id and p.permission = ${PERMISSION.posPaymentCash}
          where u.status = 'active' and u.pin_hash is not null and not u.pin_reset_required
            and (a.outlet_id = o.id
                 or (a.outlet_id is null and not exists (
                       select 1 from iam.user_outlet_role x
                        where x.tenant_id = u.tenant_id and x.user_id = u.id and x.outlet_id = o.id))))
    returning o.id`);
  if (rows.length === 0) return false;
  await audit.record(
    tx,
    {
      action: 'outlet.activate',
      entityType: 'iam.outlet',
      entityId: outletId,
      before: { status: 'setup' },
      after: { status: 'active', trigger },
    },
    { outletId },
  );
  return true;
}

/** Evaluasi outlet `setup` tenant yang tersentuh penugasan (`'all'` = semua outlet `setup` tenant). */
export async function activateOutletsIfReady(
  tx: Tx,
  outlets: 'all' | readonly string[],
  trigger: string,
): Promise<void> {
  const { rows } = await tx.execute<{ id: string }>(
    outlets === 'all'
      ? sql`select id from iam.outlet where status = 'setup' order by id`
      : sql`select id from iam.outlet where status = 'setup'
              and id in (${sql.join(
                outlets.map((o) => sql`${o}::uuid`),
                sql`, `,
              )}) order by id`,
  );
  for (const r of rows) await activateOutletIfReady(tx, r.id, trigger);
}
