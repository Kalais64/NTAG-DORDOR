import { Inject, Injectable } from '@nestjs/common';
import { and, eq, isNull, lt, or } from 'drizzle-orm';

import type { DeviceStatus, DeviceStatusPort } from '../../../platform/auth/index.js';
import { CLOCK } from '../../../platform/clock/clock.js';
import type { Clock } from '../../../platform/clock/clock.js';
import type { Tx } from '../../../platform/tenancy/index.js';
import { device } from './schema.js';

/** `last_seen_at` ditulis paling cepat tiap 60 dtk (ERD device.device). */
const LAST_SEEN_EVERY_MS = 60_000;

/**
 * Implementasi `DeviceStatusPort` (CORE_IAM-001): baca status + `token_version` di `tx` withTenant konteks token
 * milik AuthGuard (tenant dari RLS).
 */
@Injectable()
export class DeviceStatusAdapter implements DeviceStatusPort {
  constructor(@Inject(CLOCK) private readonly clock: Clock) {}

  async check(tx: Tx, deviceId: string, ver: number, outletId: string): Promise<DeviceStatus> {
    const [row] = await tx
      .select({
        status: device.status,
        tokenVersion: device.tokenVersion,
        outletId: device.outletId,
      })
      .from(device)
      .where(eq(device.id, deviceId));
    // Tidak ada (tenant lain / dihapus) atau pindah outlet → token tidak berlaku lagi.
    if (row?.outletId !== outletId) return 'stale';
    if (row.status === 'revoked') return 'revoked';
    if (row.status !== 'active' || row.tokenVersion !== ver) return 'stale';
    const now = this.clock.now();
    await tx
      .update(device)
      .set({ lastSeenAt: now })
      .where(
        and(
          eq(device.id, deviceId),
          or(
            isNull(device.lastSeenAt),
            lt(device.lastSeenAt, new Date(now.getTime() - LAST_SEEN_EVERY_MS)),
          ),
        ),
      );
    return 'active';
  }
}
