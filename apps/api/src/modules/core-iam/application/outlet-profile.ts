import { Inject, Injectable } from '@nestjs/common';
import { PERMISSION } from '@seduhin/contracts';
import type { OutletProfileResponse, UpdateOutletProfileRequest } from '@seduhin/contracts';

import { audit } from '../../../platform/audit/index.js';
import type { BackofficePrincipal, ResolvedOutlet } from '../../../platform/auth/index.js';
import { ApiException } from '../../../platform/http/api-exception.js';
import { TenantDb } from '../../../platform/tenancy/index.js';
import type { Tx } from '../../../platform/tenancy/index.js';
import { businessDay } from '../domain/business-date.js';
import type { CutoffSchedule } from '../domain/business-date.js';
import { consolidate, planDayCutoff } from '../domain/day-cutoff-plan.js';
import { findOutletProfile, updateOutletProfile } from '../infra/outlet-profile.repository.js';
import type { OutletProfileFields, OutletProfileRow } from '../infra/outlet-profile.repository.js';
import { hasPermission } from './permissions.js';

const FIELDS = ['name', 'npwpd', 'receiptHeader', 'receiptFooter', 'timezone'] as const;

async function load(tx: Tx, outletId: string, forUpdate = false): Promise<OutletProfileRow> {
  const row = await findOutletProfile(tx, outletId, forUpdate);
  if (!row) throw new ApiException('NOT_FOUND', 'Outlet tidak ditemukan');
  return row;
}

const pick = (f: OutletProfileFields): OutletProfileFields => ({
  name: f.name,
  npwpd: f.npwpd,
  receiptHeader: f.receiptHeader,
  receiptFooter: f.receiptFooter,
  timezone: f.timezone,
});
/** Isi audit before/after: kolom profil + jadwal jam tutup apa adanya (urutan kunci tetap). */
const snapshot = (f: OutletProfileFields, s: CutoffSchedule) => ({
  ...pick(f),
  dayCutoff: s.dayCutoff,
  dayCutoffNext: s.next,
});
const same = (a: object, b: object) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Profil outlet & teks struk (CORE_IAM-009, BP-01.S3, BR-09-1). Outlet sudah diotorisasi guard
 * (`@PermissionScope({scope:'outlet'})`); tenant dari token lewat `withTenant`. `now` = argumen (jam server dari
 * controller), bukan jam palsu. Tanpa outbox: POS mengambil profil lewat ETag snapshot (ADR-003 #2).
 */
@Injectable()
export class OutletProfileService {
  constructor(@Inject(TenantDb) private readonly db: TenantDb) {}

  get(p: BackofficePrincipal, outlet: ResolvedOutlet, now: Date): Promise<OutletProfileResponse> {
    return this.db.withTenant(p.ctx, async (tx) =>
      this.respond(tx, p, outlet.id, await load(tx, outlet.id), now),
    );
  }

  /**
   * Satu transaksi: kunci baris → konsolidasi jam tutup → validasi zona/jam tutup → update. Isi profil sama → tanpa
   * audit (konsolidasi saja tetap disimpan, tanpa audit tersendiri); beda → update + audit `iam.outlet.update`.
   */
  update(
    p: BackofficePrincipal,
    outlet: ResolvedOutlet,
    req: UpdateOutletProfileRequest,
    now: Date,
  ): Promise<OutletProfileResponse> {
    return this.db.withTenant(p.ctx, async (tx) => {
      const before = await load(tx, outlet.id, true);
      if (
        req.timezone !== undefined &&
        req.timezone !== before.timezone &&
        before.status !== 'setup'
      )
        throw new ApiException(
          'OUTLET_NOT_IN_SETUP',
          'Zona waktu hanya bisa diubah saat outlet setup',
        );
      const tz = req.timezone ?? before.timezone;
      const today = businessDay(now, tz, before.schedule).businessDate;
      const plan = planDayCutoff(before.schedule, now, tz, req.dayCutoff);
      if (!plan.ok)
        throw new ApiException('DAY_CUTOFF_RECENTLY_CHANGED', 'Jam tutup hari baru saja berubah', {
          availableFrom: plan.availableFrom,
        });
      const fields = pick(before);
      for (const k of FIELDS) if (req[k] !== undefined) Object.assign(fields, { [k]: req[k] });
      const after = snapshot(fields, plan.schedule);
      const changed = !same(after, snapshot(before, consolidate(before.schedule, today)));
      if (changed || !same(plan.schedule, before.schedule))
        await updateOutletProfile(tx, outlet.id, fields, plan.schedule);
      if (changed)
        await audit.record(
          tx,
          {
            action: 'iam.outlet.update',
            entityType: 'iam.outlet',
            entityId: outlet.id,
            before: snapshot(before, before.schedule),
            after,
          },
          { outletId: outlet.id },
        );
      const row = { ...fields, status: before.status, schedule: plan.schedule };
      return this.respond(tx, p, outlet.id, row, now);
    });
  }

  /** `canEdit` = user memegang `iam.outlet.manage` di outlet itu (dibaca ulang, tanpa cache). */
  private async respond(
    tx: Tx,
    p: BackofficePrincipal,
    outletId: string,
    row: OutletProfileRow,
    now: Date,
  ): Promise<OutletProfileResponse> {
    const { schedule, status, ...fields } = row;
    const { businessDate, cutoff } = businessDay(now, fields.timezone, schedule);
    const canEdit =
      p.userId !== undefined &&
      (await hasPermission(tx, p.userId, outletId, PERMISSION.iamOutletManage));
    const pending = schedule.next && schedule.next.from > businessDate ? schedule.next : undefined;
    return {
      profile: { ...fields, dayCutoff: cutoff, status },
      ...(pending ? { dayCutoffNext: pending } : {}),
      canEdit,
    };
  }
}
