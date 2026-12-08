import { Injectable } from '@nestjs/common';
import type { OutletCreatedV1 } from '@seduhin/contracts';

import { OutboxHandler, PermanentError } from '../../../platform/jobs/index.js';
import type { OutboxEvent } from '../../../platform/jobs/index.js';
import type { Tx } from '../../../platform/tenancy/index.js';
import { insertOutletPosDefaults } from '../infra/outlet-defaults.repository.js';

/**
 * `OutletCreated@1` → pajak + metode bayar bawaan outlet (CORE_POS-004, tepi CORE_POS → CORE_IAM). Berjalan di tx
 * worker `withTenant(forJob)` (RLS tenant job) setelah `processed_event` ditulis. Pembuatan awal oleh sistem tidak
 * diaudit (bukan perubahan setelan; jejaknya event + `processed_event`).
 */
@Injectable()
export class PosOutletDefaultsHandler {
  @OutboxHandler({ event: 'OutletCreated@1', name: 'core-pos.outlet-defaults', module: 'CORE_POS' })
  async handle(tx: Tx, event: OutboxEvent<OutletCreatedV1>): Promise<void> {
    const { outletId } = event.payload;
    if (event.outletId !== outletId) throw new PermanentError('outlet event ≠ outlet payload');
    await insertOutletPosDefaults(tx, event.tenantId, outletId);
  }
}
