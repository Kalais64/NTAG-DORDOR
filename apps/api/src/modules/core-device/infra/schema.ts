import { index, integer, pgSchema, text, unique, uuid } from 'drizzle-orm/pg-core';

import { at, idColumn, tenantIdColumn, timestamps } from '../../../platform/db/columns.js';

// Schema `device` (ERD §3 core-device, §4). `outlet_id` milik core-iam: hanya ID, tanpa FK lintas modul.
export const deviceSchema = pgSchema('device');

export const deviceKind = deviceSchema.enum('device_kind', ['pos', 'kds', 'print_station']);
export const devicePlatform = deviceSchema.enum('device_platform', ['android', 'ipad']);
export const deviceStatus = deviceSchema.enum('device_status', ['pending', 'active', 'revoked']);

export const device = deviceSchema.table(
  'device',
  {
    id: idColumn(),
    tenantId: tenantIdColumn(),
    outletId: uuid('outlet_id').notNull(),
    code: text('code').notNull(),
    kind: deviceKind('kind').notNull(),
    platform: devicePlatform('platform').notNull(),
    status: deviceStatus('status').notNull().default('pending'),
    pairedAt: at('paired_at'),
    revokedAt: at('revoked_at'),
    lastSeenAt: at('last_seen_at'),
    /** Naik saat token perangkat dicabut/diterbitkan ulang; klaim `ver` token harus sama. */
    tokenVersion: integer('token_version').notNull().default(1),
    lastReceiptSeq: integer('last_receipt_seq').notNull().default(0),
    pendingOfflineCount: integer('pending_offline_count').notNull().default(0),
    ...timestamps(),
  },
  (t) => [
    unique('device_outlet_code_uq').on(t.tenantId, t.outletId, t.code),
    index('device_outlet_idx').on(t.outletId),
  ],
);
