import { Injectable } from '@nestjs/common';
import { DEFAULT_SHIFT_SETTINGS } from '@seduhin/contracts';
import type { OutletCreatedV1 } from '@seduhin/contracts';

import { OutboxHandler, PermanentError } from '../../../platform/jobs/index.js';
import type { OutboxEvent } from '../../../platform/jobs/index.js';
import type { Tx } from '../../../platform/tenancy/index.js';
import { outletShiftSettings } from '../infra/schema.js';

/**
 * `OutletCreated@1` → setelan shift bawaan outlet (CORE_POS-004, ERD §5, tepi CORE_SHIFT → CORE_IAM). Idempoten dua
 * lapis: `processed_event` (worker) + `ON CONFLICT DO NOTHING` (nilai yang sudah diubah Owner tidak ditimpa).
 * Pembuatan awal oleh sistem tidak diaudit.
 */
@Injectable()
export class ShiftOutletDefaultsHandler {
  @OutboxHandler({
    event: 'OutletCreated@1',
    name: 'core-shift.outlet-defaults',
    module: 'CORE_SHIFT',
  })
  async handle(tx: Tx, event: OutboxEvent<OutletCreatedV1>): Promise<void> {
    const { outletId } = event.payload;
    if (event.outletId !== outletId) throw new PermanentError('outlet event ≠ outlet payload');
    await tx
      .insert(outletShiftSettings)
      .values({ tenantId: event.tenantId, outletId, ...DEFAULT_SHIFT_SETTINGS })
      .onConflictDoNothing({
        target: [outletShiftSettings.tenantId, outletShiftSettings.outletId],
      });
  }
}
