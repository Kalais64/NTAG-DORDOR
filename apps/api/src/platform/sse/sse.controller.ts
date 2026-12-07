import { Controller, Get, Inject, Logger, Param, Query, Res } from '@nestjs/common';
import { SSE_CONTROL, StreamQuerySchema } from '@seduhin/contracts';
import type { FastifyReply } from 'fastify';
import type { z } from 'zod';

import { AuthSchemes, CurrentAuth } from '../auth/auth.decorators.js';
import type { AuthPrincipal } from '../auth/auth.decorators.js';
import { DEVICE_STATUS_PORT } from '../auth/device-status.port.js';
import type { DeviceStatusPort } from '../auth/device-status.port.js';
import { USER_STATUS_PORT } from '../auth/user-status.port.js';
import type { UserStatusPort } from '../auth/user-status.port.js';
import { CLOCK } from '../clock/clock.js';
import type { Clock } from '../clock/clock.js';
import { ApiException } from '../http/api-exception.js';
import { SECURITY_HEADERS } from '../http/security-headers.js';
import { ZodBody } from '../http/zod.js';
import { PlatformSettings } from '../settings/platform-settings.js';
import { TenantDb } from '../tenancy/with-tenant.js';
import { loadCatchUp } from './catch-up.js';
import { SseHub } from './sse-hub.js';
import { SseStream } from './sse-stream.js';
import type { SseOptions } from './sse-stream.js';

export const SSE_OPTIONS = Symbol('SSE_OPTIONS');
/** Detik sebelum klien mencoba lagi setelah 503 `STREAM_LIMIT`. */
export const STREAM_RETRY_AFTER_S = 30;
export const SSE_HEADERS = {
  'content-type': 'text/event-stream; charset=utf-8',
  'cache-control': 'no-store, no-transform',
  'x-accel-buffering': 'no',
} as const;

/**
 * `GET /outlets/:outletId/stream?since=<seq>` (PLATFORM-008, ADR-001 §6). Tenant/outlet stream = token; `:outletId`
 * lain → 404. Respons di-`hijack`: hook `onSend` (header keamanan) dilewati, jadi header dipasang manual (QA-E1-03).
 */
@Controller()
export class SseController {
  private readonly log = new Logger('SseController');

  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(SseHub) private readonly hub: SseHub,
    @Inject(PlatformSettings) private readonly settings: PlatformSettings,
    @Inject(DEVICE_STATUS_PORT) private readonly devices: DeviceStatusPort,
    @Inject(USER_STATUS_PORT) private readonly users: UserStatusPort,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(SSE_OPTIONS) private readonly opts: SseOptions,
  ) {}

  @Get('outlets/:outletId/stream')
  @AuthSchemes('bearer', 'device')
  async stream(
    @Param('outletId') outletId: string,
    @Query(new ZodBody(StreamQuerySchema)) query: z.output<typeof StreamQuerySchema>,
    @CurrentAuth() auth: AuthPrincipal,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    if (outletId !== auth.outletId) throw new ApiException('NOT_FOUND', 'Tidak ditemukan');
    const ints = await this.db.withTenant(auth.ctx, (tx) => this.settings.ints(tx));
    const stream = new SseStream(
      { tenantId: auth.tenantId, outletId: auth.outletId, deviceId: auth.deviceId },
      reply.raw,
      this.opts,
      {
        revalidate: () => this.stillValid(auth),
        onClose: (s) => {
          this.hub.remove(s);
        },
        expiresInMs:
          auth.expiresAt === undefined
            ? undefined
            : auth.expiresAt * 1000 - this.clock.now().getTime(),
      },
    );
    const limits = {
      perOutlet: ints['sse.max_streams_per_outlet'],
      perProcess: ints['sse.max_streams_per_process'],
    };
    if (!this.hub.admit(stream, limits)) {
      void reply.header('retry-after', String(STREAM_RETRY_AFTER_S));
      throw new ApiException('STREAM_LIMIT', 'Batas stream tercapai, coba lagi nanti');
    }

    reply.hijack();
    const headers = Object.fromEntries(
      Object.entries(reply.getHeaders()).filter(([, v]) => v !== undefined),
    ) as Record<string, string | number | string[]>;
    reply.raw.writeHead(200, { ...headers, ...SECURITY_HEADERS, ...SSE_HEADERS });
    reply.raw.on('close', () => {
      stream.close('client');
    });
    stream.start();
    try {
      const c = await this.db.withTenant(auth.ctx, (tx) => loadCatchUp(tx, outletId, query.since));
      stream.control(SSE_CONTROL.hello, { headSeq: c.headSeq });
      if (c.reset) {
        stream.control(SSE_CONTROL.reset, { headSeq: c.headSeq });
        stream.close('done');
        return;
      }
      for (const m of c.messages) stream.send(m);
      stream.goLive(Math.max(query.since ?? c.headSeq, c.messages.at(-1)?.seq ?? 0));
    } catch (err) {
      this.log.error(`catch-up stream gagal: ${String(err)}`);
      stream.close('backpressure'); // putus: klien menyambung lagi dengan `since`
    }
  }

  /** Cek ulang tiap heartbeat, port yang sama dengan AuthGuard, satu transaksi konteks token. */
  private stillValid(auth: AuthPrincipal): Promise<boolean> {
    return this.db.withTenant(auth.ctx, async (tx) => {
      const d = await this.devices.check(tx, auth.deviceId, auth.ver, auth.outletId);
      if (d !== 'active') return false;
      if (auth.userId === undefined) return true;
      return (await this.users.check(tx, auth.userId, auth.outletId)) === 'active';
    });
  }
}
