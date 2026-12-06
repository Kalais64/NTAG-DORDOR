import { z } from 'zod';

import { uuidv7 } from '../db/uuidv7.js';
import { actorLabelOf } from '../tenancy/tenant-context.js';
import { tenantContextOf } from '../tenancy/with-tenant.js';
import type { Tx } from '../tenancy/with-tenant.js';
import { auditActionSpec } from './actions.js';
import type { AppAuditAction } from './actions.js';
import { redactSecrets } from './redact.js';
import { auditLog } from './schema.js';

/** Batas sistem `before`+`after` (JSON UTF-8, setelah redaksi); lebih besar → pemanggil meringkas. */
export const AUDIT_MAX_BYTES = 16 * 1024;

export interface AuditEntry {
  action: AppAuditAction;
  entityType: string;
  entityId: string;
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
  reason?: string;
  approvedBy?: string;
  result?: 'ok' | 'rejected';
}

export interface AuditOptions {
  /** Hanya untuk konteks tanpa outlet (CLI operator, job); konteks ber-outlet + outlet lain → galat. */
  outletId?: string;
}

export class AuditError extends Error {
  override readonly name = 'AuditError';
}

const json = z.record(z.string(), z.unknown());
// strictObject: kolom pelaku (tenant/outlet/actor*) tidak bisa diselipkan lewat entry.
const EntrySchema = z.strictObject({
  action: z.string(),
  entityType: z.string().min(1),
  entityId: z.string().min(1).max(200),
  before: json.optional(),
  after: json.optional(),
  reason: z.string().max(1000).optional(),
  approvedBy: z.uuid().optional(),
  result: z.enum(['ok', 'rejected']).optional(),
});
const OptionsSchema = z.strictObject({ outletId: z.uuid().optional() });

const present = (v: unknown) => v !== undefined && v !== null;

/** JSON polos → redaksi (urutan ini wajib: lihat `toPlainJson`); hasil harus objek JSON. */
function sanitize(value: Record<string, unknown> | undefined): Record<string, unknown> | null {
  if (value === undefined) return null;
  let out: unknown;
  try {
    out = redactSecrets(value);
  } catch {
    throw new AuditError('before/after tidak bisa diserialisasi ke JSON');
  }
  if (typeof out !== 'object' || out === null || Array.isArray(out)) {
    throw new AuditError('before/after harus objek JSON');
  }
  return out as Record<string, unknown>;
}

/**
 * Satu-satunya penulis `platform.audit_log` dari TypeScript (PLATFORM-011). Ditulis di transaksi pemanggil
 * (commit/rollback bersama). Tenant, outlet, dan pelaku dari `TenantContext` tx; validasi gagal → galat sebelum
 * insert, sehingga transaksi bisnis ikut gagal.
 */
async function record(
  tx: Tx,
  entry: AuditEntry,
  options: AuditOptions = {},
): Promise<{ auditId: string }> {
  const ctx = tenantContextOf(tx);
  const e = EntrySchema.safeParse(entry);
  const o = OptionsSchema.safeParse(options);
  if (!e.success || !o.success) throw new AuditError('entri audit tidak sah');
  const { action, entityType, entityId, reason, approvedBy, result } = e.data;
  const spec = auditActionSpec(action);
  if (!spec) throw new AuditError(`action audit tidak terdaftar: ${action}`);
  if (spec.writer !== 'app') throw new AuditError(`action ${action} hanya ditulis fungsi sys_fn`);
  if (entityType !== spec.entityType)
    throw new AuditError(`entityType ${action} harus ${spec.entityType}`);
  if (spec.requiresReason && !reason?.trim()) throw new AuditError(`${action} wajib reason`);
  if (spec.requiresBefore && !present(e.data.before))
    throw new AuditError(`${action} wajib before`);
  if (spec.requiresAfter && !present(e.data.after)) throw new AuditError(`${action} wajib after`);

  const outletId = o.data.outletId;
  if (ctx.outletId !== undefined && outletId !== undefined && outletId !== ctx.outletId) {
    throw new AuditError('outletId berbeda dengan outlet konteks');
  }
  const before = sanitize(e.data.before);
  const after = sanitize(e.data.after);
  const size = Buffer.byteLength(JSON.stringify(before) + JSON.stringify(after), 'utf8');
  if (size > AUDIT_MAX_BYTES) throw new AuditError(`before+after ${String(size)} B > 16 KB`);

  const id = uuidv7();
  await tx.insert(auditLog).values({
    id,
    tenantId: ctx.tenantId,
    outletId: ctx.outletId ?? outletId ?? null,
    actorUserId: ctx.userId ?? null,
    actorDeviceId: ctx.deviceId ?? null,
    actorLabel: actorLabelOf(ctx) ?? null,
    action,
    result: result ?? 'ok',
    entityType,
    entityId,
    before,
    after,
    reason: reason ?? null,
    approvedBy: approvedBy ?? null,
  });
  return { auditId: id };
}

export const audit = { record } as const;
