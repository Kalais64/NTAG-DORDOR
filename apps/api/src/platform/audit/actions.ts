/**
 * Katalog action audit (PLATFORM-011): satu sumber. Menambah action = bagian AC story pemiliknya.
 * `writer: 'sys_fn'` = ditulis fungsi SECURITY DEFINER di SQL (ADR-002), ditolak `audit.record`.
 */
export interface AuditActionSpec {
  readonly entityType: string;
  readonly requiresReason: boolean;
  readonly requiresBefore: boolean;
  readonly requiresAfter: boolean;
  readonly writer: 'app' | 'sys_fn';
}

export const AUDIT_ACTIONS = {
  /** CORE_IAM-001: PIN dikunci setelah batas salah PIN (BR-01-9). */
  'auth.pin_locked': {
    entityType: 'iam.user',
    requiresReason: false,
    requiresBefore: false,
    requiresAfter: true,
    writer: 'app',
  },
  /** PLATFORM-004: `platform.provision_tenant` (0005_provision_tenant_fn.sql). */
  'tenant.provision': {
    entityType: 'tenant',
    requiresReason: false,
    requiresBefore: false,
    requiresAfter: true,
    writer: 'sys_fn',
  },
} as const satisfies Record<string, AuditActionSpec>;

export type AuditAction = keyof typeof AUDIT_ACTIONS;
/** Action yang boleh ditulis lewat `audit.record` (writer `app`). */
export type AppAuditAction = {
  [K in AuditAction]: (typeof AUDIT_ACTIONS)[K]['writer'] extends 'app' ? K : never;
}[AuditAction];

export function auditActionSpec(action: string): AuditActionSpec | undefined {
  return Object.hasOwn(AUDIT_ACTIONS, action)
    ? (AUDIT_ACTIONS as Record<string, AuditActionSpec>)[action]
    : undefined;
}
