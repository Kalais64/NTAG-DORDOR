import { Logger } from '@nestjs/common';
import type { OnModuleDestroy } from '@nestjs/common';
import { EVENT_REGISTRY, eventKey } from '@seduhin/contracts';
import type { SseMessage } from '@seduhin/contracts';

import type { PublishedRow } from '../outbox/index.js';
import type { SseStream } from './sse-stream.js';

/** Aturan sistem: stream ke-3 satu perangkat menutup yang tertua. */
export const MAX_STREAMS_PER_DEVICE = 2;

/** Setelan platform `sse.max_streams_per_outlet` / `sse.max_streams_per_process`. */
export interface StreamLimits {
  readonly perOutlet: number;
  readonly perProcess: number;
}

const log = new Logger('SseHub');

/** Event tipis lewat proyeksi `sse` registry; `undefined` = tidak dikirim ke stream (tanpa proyeksi / payload rusak). */
export function toSseMessage(row: PublishedRow): SseMessage | undefined {
  const project = EVENT_REGISTRY.get(eventKey(row.type, row.version))?.sse;
  if (!project) return undefined;
  try {
    return {
      seq: Number(row.seq),
      type: row.type,
      v: row.version,
      outletId: row.outletId,
      occurredAt: row.occurredAt.toISOString(),
      ref: project(row.payload),
    };
  } catch (err) {
    log.error(`proyeksi SSE ${row.type}@${String(row.version)} gagal: ${String(err)}`);
    return undefined;
  }
}

/**
 * Pelanggan `RelayPublished` di proses ini (satu instance API, ARCH §9). Routing: tenant sama DAN (outlet sama ATAU
 * event level tenant). Tenant/outlet stream selalu dari token (controller), bukan dari input.
 */
export class SseHub implements OnModuleDestroy {
  private readonly byTenant = new Map<string, Set<SseStream>>();
  private total = 0;

  /** Daftarkan stream (sinkron, tanpa celah antar cek & tambah). `false` = batas outlet/proses tercapai. */
  admit(stream: SseStream, limits: StreamLimits): boolean {
    const set = this.byTenant.get(stream.id.tenantId) ?? new Set<SseStream>();
    const all = [...set];
    const sameDevice = all.filter((s) => s.id.deviceId === stream.id.deviceId);
    const evict = sameDevice.slice(0, Math.max(0, sameDevice.length - MAX_STREAMS_PER_DEVICE + 1));
    const outlet = all.filter((s) => s.id.outletId === stream.id.outletId).length;
    if (outlet - evict.length >= limits.perOutlet || this.total - evict.length >= limits.perProcess)
      return false;
    for (const old of evict) old.close('evicted'); // urutan Set = urutan daftar: yang tertua dulu
    set.add(stream);
    this.byTenant.set(stream.id.tenantId, set);
    this.total += 1;
    return true;
  }

  remove(stream: SseStream): void {
    const set = this.byTenant.get(stream.id.tenantId);
    if (!set?.delete(stream)) return;
    this.total -= 1;
    if (set.size === 0) this.byTenant.delete(stream.id.tenantId);
  }

  get size(): number {
    return this.total;
  }

  /** Dipanggil relay setelah commit. */
  readonly publish = (batch: readonly (PublishedRow & { tenantId: string })[]): void => {
    for (const row of batch) {
      const set = this.byTenant.get(row.tenantId);
      if (!set) continue;
      const msg = toSseMessage(row);
      if (!msg) continue;
      for (const s of set) if (row.outletId === null || row.outletId === s.id.outletId) s.push(msg);
    }
  };

  /** Sebelum server HTTP ditutup: akhiri semua stream agar `app.close()` tidak menunggu koneksi terbuka. */
  onModuleDestroy(): void {
    for (const set of [...this.byTenant.values()]) for (const s of [...set]) s.close('done');
  }
}
