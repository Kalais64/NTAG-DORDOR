import { Inject, Injectable } from '@nestjs/common';
import { OutletShiftSettingsSchema, PERMISSION } from '@seduhin/contracts';
import type {
  OutletShiftSettings,
  ShiftSettingsResponse,
  UpdateShiftSettingsResponse,
} from '@seduhin/contracts';
import { z } from 'zod';

import { audit } from '../../../platform/audit/index.js';
import type { BackofficePrincipal, ResolvedOutlet } from '../../../platform/auth/index.js';
import { ApiException } from '../../../platform/http/api-exception.js';
import { TenantDb } from '../../../platform/tenancy/index.js';
import type { Tx } from '../../../platform/tenancy/index.js';
import { CoreIam } from '../../core-iam/index.js';
import { findShiftSettings, updateShiftSettings } from '../infra/shift-settings.repository.js';
import type { ShiftSettingsRow } from '../infra/shift-settings.repository.js';

const KEYS = Object.keys(OutletShiftSettingsSchema.shape) as (keyof OutletShiftSettings)[];
const same = (a: OutletShiftSettings, b: OutletShiftSettings) => KEYS.every((k) => a[k] === b[k]);
/** Bentuk JSON (Rupiah angka) untuk before/after audit. */
const wire = (s: OutletShiftSettings) => z.encode(OutletShiftSettingsSchema, s);

async function load(tx: Tx, outletId: string, forUpdate = false): Promise<ShiftSettingsRow> {
  const row = await findShiftSettings(tx, outletId, forUpdate);
  if (!row)
    throw new ApiException('OUTLET_NOT_READY', 'Outlet belum siap: setelan shift belum dibuat');
  return row;
}

/**
 * Setelan shift & kas outlet (CORE_SHIFT-002, BR-03-3/5/6/7, BR-09-2). Outlet sudah diotorisasi guard
 * (`@PermissionScope({scope:'outlet'})`); tenant dari token lewat `withTenant`. Tanpa outbox: POS membaca setelan
 * saat aksinya terjadi (kas awal default dibaca `POST /shifts/open`).
 */
@Injectable()
export class ShiftSettingsService {
  constructor(@Inject(TenantDb) private readonly db: TenantDb) {}

  /** `canEdit` = user memegang `shift.settings.manage` di outlet itu (dibaca ulang, tanpa cache). */
  get(p: BackofficePrincipal, outlet: ResolvedOutlet): Promise<ShiftSettingsResponse> {
    return this.db.withTenant(p.ctx, async (tx) => {
      const { settings } = await load(tx, outlet.id);
      const canEdit =
        p.userId !== undefined &&
        (await CoreIam.hasPermission(tx, p.userId, outlet.id, PERMISSION.shiftSettingsManage));
      return { settings, canEdit };
    });
  }

  /** Satu transaksi: kunci baris → isi sama = 200 tanpa audit; beda = update + audit before/after. */
  update(
    p: BackofficePrincipal,
    outlet: ResolvedOutlet,
    next: OutletShiftSettings,
  ): Promise<UpdateShiftSettingsResponse> {
    return this.db.withTenant(p.ctx, async (tx) => {
      const { id, settings: before } = await load(tx, outlet.id, true);
      if (same(before, next)) return { settings: before };
      await updateShiftSettings(tx, id, next);
      await audit.record(
        tx,
        {
          action: 'shift.settings.update',
          entityType: 'shift.outlet_shift_settings',
          entityId: id,
          before: wire(before),
          after: wire(next),
        },
        { outletId: outlet.id },
      );
      return { settings: next };
    });
  }
}
