import type { SystemRoleCode } from './default-roles.js';

// Anti-eskalasi tindakan atas staf lain, satu aturan untuk CORE_IAM-002 (buka kunci PIN) dan CORE_IAM-007 (kelola staf).
// Peran sistem memakai pangkat (CORE_IAM-007 "Anti-eskalasi"); peran kustom (tanpa pangkat) dibandingkan lewat
// himpunan izin ("tidak bisa mengelola hak di atas hak sendiri", pola pencegahan eskalasi RBAC).

/** Satu peran beserta izinnya (baris `iam.role` + `iam.role_permission`). */
export interface RoleGrants {
  readonly code: string;
  readonly isSystem: boolean;
  readonly permissions: readonly string[];
}

/**
 * Penolakan: `ownerOnly` = target memegang Owner (hanya Owner yang boleh); `outranked` = kode peran sistem target yang
 * pangkatnya tidak di bawah pelaku; `missingPermissions` = izin peran target yang tidak dipegang pelaku (aturan kustom).
 */
export type HierarchyVerdict =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly ownerOnly: boolean;
      readonly outranked: string[];
      readonly missingPermissions: string[];
    };

/** Pangkat peran sistem (aturan sistem CORE_IAM-007): Owner 3, Manager 2, Kasir/Barista/Pelayan 1. */
export const SYSTEM_ROLE_RANK: Readonly<Record<SystemRoleCode, number>> = {
  owner: 3,
  manager: 2,
  kasir: 1,
  barista: 1,
  pelayan: 1,
};

/** Peran sistem Owner (kode `owner` unik per tenant, peran kustom tidak bisa memakainya). */
export const isOwnerRole = (r: Pick<RoleGrants, 'code' | 'isSystem'>): boolean =>
  r.isSystem && r.code === 'owner';

/** Pangkat peran sistem; peran non-sistem atau kode di luar katalog = galat invarian (tanpa default yang meloloskan). */
export function systemRank(r: Pick<RoleGrants, 'code' | 'isSystem'>): number {
  const rank: number | undefined = r.isSystem
    ? (SYSTEM_ROLE_RANK as Partial<Record<string, number>>)[r.code]
    : undefined;
  if (rank === undefined) throw new Error(`Invarian: peran tanpa pangkat sistem (${r.code})`);
  return rank;
}

/**
 * Pelaku (peran efektifnya) boleh bertindak atas staf yang memegang `targetRoles` bila SETIAP peran target lolos:
 * - pelaku Owner → selalu (termasuk Owner lain);
 * - target Owner → ditolak (`ownerOnly`; peran kustom tidak pernah Owner);
 * - pelaku dan target peran sistem → pangkat target < pangkat pelaku (setara ditolak);
 * - pelaku atau target peran kustom → izin target ⊆ izin pelaku.
 * `targetRoles` = semua peran yang relevan: CORE_IAM-002 semua penugasan target di tenant; CORE_IAM-007 gabungan peran
 * lama dan baru. Target tanpa peran → boleh.
 */
export function canActOn(actor: RoleGrants, targetRoles: readonly RoleGrants[]): HierarchyVerdict {
  if (isOwnerRole(actor)) return { ok: true };
  if (targetRoles.some(isOwnerRole))
    return { ok: false, ownerOnly: true, outranked: [], missingPermissions: [] };
  const held = new Set(actor.permissions);
  const outranked = new Set<string>();
  const missing = new Set<string>();
  for (const t of targetRoles) {
    if (actor.isSystem && t.isSystem) {
      if (systemRank(t) >= systemRank(actor)) outranked.add(t.code);
    } else {
      for (const p of t.permissions) if (!held.has(p)) missing.add(p);
    }
  }
  return outranked.size === 0 && missing.size === 0
    ? { ok: true }
    : {
        ok: false,
        ownerOnly: false,
        outranked: [...outranked].sort(),
        missingPermissions: [...missing].sort(),
      };
}
