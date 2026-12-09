// CORE_IAM-002: hierarki peran untuk tindakan atas staf lain (buka kunci PIN). Tanpa kolom peringkat: peran kustom
// dibandingkan lewat himpunan izin ("tidak bisa mengelola hak di atas hak sendiri", pola pencegahan eskalasi RBAC).

/** Satu peran beserta izinnya (baris `iam.role` + `iam.role_permission`). */
export interface RoleGrants {
  readonly code: string;
  readonly isSystem: boolean;
  readonly permissions: readonly string[];
}

export type HierarchyVerdict =
  | { readonly ok: true }
  | { readonly ok: false; readonly ownerOnly: boolean; readonly missingPermissions: string[] };

/** Peran sistem Owner (kode `owner` unik per tenant, peran kustom tidak bisa memakainya). */
export const isOwnerRole = (r: Pick<RoleGrants, 'code' | 'isSystem'>): boolean =>
  r.isSystem && r.code === 'owner';

/**
 * Pelaku (peran efektif di outlet token) boleh bertindak atas target (semua penugasannya di tenant, karena status PIN
 * berlaku di semua outlet) bila: pelaku Owner; atau target bukan Owner dan gabungan izin target ⊆ izin pelaku.
 * Setara (izin sama) → boleh. Target tanpa penugasan → boleh (izin kosong).
 */
export function canActOn(actor: RoleGrants, targetRoles: readonly RoleGrants[]): HierarchyVerdict {
  if (isOwnerRole(actor)) return { ok: true };
  if (targetRoles.some(isOwnerRole)) return { ok: false, ownerOnly: true, missingPermissions: [] };
  const held = new Set(actor.permissions);
  const missing = [...new Set(targetRoles.flatMap((r) => r.permissions))]
    .filter((p) => !held.has(p))
    .sort();
  return missing.length === 0
    ? { ok: true }
    : { ok: false, ownerOnly: false, missingPermissions: missing };
}
