import { Inject, Injectable } from '@nestjs/common';

import type { PermissionPort } from '../../../platform/auth/index.js';
import type { Tx } from '../../../platform/tenancy/index.js';
import { roleHasAll } from '../application/permissions.js';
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

  async hasAll(
    tx: Tx,
    userId: string,
    outletId: string,
    permissions: readonly string[],
  ): Promise<boolean> {
    const unknown = permissions.filter((p) => !this.known.has(p));
    if (unknown.length > 0) throw new Error(`izin route tidak terdaftar: ${unknown.join(', ')}`);
    return roleHasAll(tx, userId, outletId, permissions);
  }
}
