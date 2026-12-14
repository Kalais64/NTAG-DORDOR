// Akar komposisi registry izin bawaan (CORE_IAM-002): setiap modul ERP mendaftarkan izinnya lewat facade, core-iam
// hanya menerima daftarnya (arah modul → core-iam, ADR-001). Dipakai API (provider `PERMISSION_REGISTRY`, app gagal
// start bila tidak sah), CLI provisioning, dan seed E1, jadi ketiganya memakai daftar yang sama.
import { CORE_CATALOG_DEFAULT_PERMISSIONS } from './modules/core-catalog/index.js';
import { CORE_IAM_DEFAULT_PERMISSIONS, buildPermissionRegistry } from './modules/core-iam/index.js';
import type { ModuleDefaultPermissions, PermissionRegistry } from './modules/core-iam/index.js';
import { CORE_POS_DEFAULT_PERMISSIONS } from './modules/core-pos/index.js';
import { CORE_SHIFT_DEFAULT_PERMISSIONS } from './modules/core-shift/index.js';

/** Satu entri per modul ERP yang punya izin bawaan (modul opsional menambah barisnya saat dibangun). */
export const MODULE_DEFAULT_PERMISSIONS: readonly ModuleDefaultPermissions[] = [
  CORE_IAM_DEFAULT_PERMISSIONS,
  CORE_CATALOG_DEFAULT_PERMISSIONS,
  CORE_SHIFT_DEFAULT_PERMISSIONS,
  CORE_POS_DEFAULT_PERMISSIONS,
];

/** Registry tervalidasi; `PermissionRegistryError` bila ada prefiks asing / pasangan ganda. */
export function permissionRegistry(): PermissionRegistry {
  return buildPermissionRegistry(MODULE_DEFAULT_PERMISSIONS);
}
