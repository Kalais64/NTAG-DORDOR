import { Inject, Injectable } from '@nestjs/common';

import type { PermissionPort } from '../../../platform/auth/index.js';
import type { Tx } from '../../../platform/tenancy/index.js';
import { hasAllTenantWide, outletsWithAll, roleHasAll } from '../application/permissions.js';
import type { PermissionRegistry } from '../domain/default-roles.js';

/** Token DI registry izin bawaan tervalidasi (dibangun saat start oleh `CoreIamModule.forRoot`). */
export const PERMISSION_REGISTRY = Symbol('PERMISSION_REGISTRY');

/**
 * Implementasi `PermissionPort` (CORE_IAM-002) untuk `@RequiresPermission`. Kode izin route yang tidak terdaftar di
 * registry = salah ketik/izin lupa didaftarkan → galat (500, fail-closed) alih-alih 403 diam-diam untuk semua orang.
 */
@Injectable()
export class PermissionAdapter implements PermissionPort {
  private readonly known: ReadonlySet<string>;

  constructor(@Inject(PERMISSION_REGISTRY) registry: PermissionRegistry) {
    this.known = new Set(registry.map((g) => g.permission));
  }

  private assertKnown(permissions: readonly string[]): void {
    const unknown = permissions.filter((p) => !this.known.has(p));
    if (unknown.length > 0) throw new Error(`izin route tidak terdaftar: ${unknown.join(', ')}`);
  }

  async hasAll(
    tx: Tx,
    userId: string,
    outletId: string,
    permissions: readonly string[],
  ): Promise<boolean> {
    this.assertKnown(permissions);
    return roleHasAll(tx, userId, outletId, permissions);
  }

  /** CORE_IAM-010 `{scope:'tenant'}`: lewat penugasan semua outlet saja. */
  async hasAllTenantWide(tx: Tx, userId: string, permissions: readonly string[]): Promise<boolean> {
    this.assertKnown(permissions);
    return hasAllTenantWide(tx, userId, permissions);
  }

  /** CORE_IAM-010 `{scope:'any_outlet'}`: semua izin di ≥1 outlet yang SAMA. */
  async hasAllAnyOutlet(tx: Tx, userId: string, permissions: readonly string[]): Promise<boolean> {
    this.assertKnown(permissions);
    return (await outletsWithAll(tx, userId, permissions)).length > 0;
  }
}
