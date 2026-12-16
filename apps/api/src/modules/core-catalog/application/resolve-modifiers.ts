import {
  MODIFIER_MAX_ISSUES,
  validateModifierSelection,
  type ModifierIssue,
  type ModifierSelection,
  type Rupiah,
} from '@seduhin/contracts';

import type { Tx } from '../../../platform/tenancy/index.js';
import { modifierGroupsFor } from './modifier-groups-for.js';

export interface ResolveModifiersLine {
  variantId: string;
  modifiers: ModifierSelection;
}

/** Salinan opsi untuk baris order (`order_line_modifier`, F1-POS-1); harga & nama dari katalog server. */
export interface ResolvedModifier {
  optionId: string;
  groupId: string;
  optionName: string;
  groupName: string;
  priceDelta: Rupiah;
  qty: number;
}

export interface ResolvedModifiers {
  /** Sejajar dengan `lines` masukan; `modifiersTotal` per unit = Σ(`priceDelta` × `qty`). */
  lines: { modifiers: ResolvedModifier[]; modifiersTotal: Rupiah }[];
  /** Kosong = semua pilihan sah; isi (≤100) → 422 `MODIFIER_SELECTION_INVALID` di pemanggil. */
  issues: ModifierIssue[];
}

/**
 * `CoreCatalog.resolveModifiers(tx, lines)` (CORE_CATALOG-004, order ONLINE): validasi pilihan tiap baris terhadap
 * grup aktif varian di tenant konteks `tx` (RLS) memakai `validateModifierSelection` yang sama dengan FE. Opsi arsip,
 * opsi grup yang tidak ditautkan ke produk varian, atau tenant lain tidak termuat → `OPTION_UNAVAILABLE` (hanya
 * `optionId` kiriman). Opsi default yang tidak dikirim TIDAK ditambahkan. Urut hasil = urut tampil katalog.
 * Sinkron offline (F1-OFF) memakai `pricesAt` (versi katalog klien), bukan fungsi ini.
 */
export async function resolveModifiers(
  tx: Tx,
  lines: readonly ResolveModifiersLine[],
): Promise<ResolvedModifiers> {
  // Semua baris dimuat: baris tanpa pilihan tetap diperiksa terhadap grup wajib (min ≥1 → `BELOW_MIN`).
  const groupsOf = await modifierGroupsFor(
    tx,
    lines.map((l) => l.variantId),
  );
  const issues: ModifierIssue[] = [];
  const out = lines.map((line, i) => {
    // Grup tanpa opsi aktif tidak dikirim `posMenu` → tidak diperiksa di sini juga (FE & BE melihat grup yang sama).
    const groups = (groupsOf.get(line.variantId.toLowerCase()) ?? []).filter(
      (g) => g.options.length > 0,
    );
    issues.push(...validateModifierSelection(groups, line.modifiers, i));
    const qtyOf = new Map<string, number>();
    for (const s of line.modifiers) if (!qtyOf.has(s.optionId)) qtyOf.set(s.optionId, s.qty);
    const modifiers = groups.flatMap((g) =>
      g.options.flatMap((o) => {
        const qty = qtyOf.get(o.id);
        return qty === undefined
          ? []
          : [
              {
                optionId: o.id,
                groupId: g.id,
                optionName: o.name,
                groupName: g.name,
                priceDelta: o.priceDelta,
                qty,
              },
            ];
      }),
    );
    const modifiersTotal = modifiers.reduce((sum, m) => sum + m.priceDelta * BigInt(m.qty), 0n);
    return { modifiers, modifiersTotal };
  });
  return { lines: out, issues: issues.slice(0, MODIFIER_MAX_ISSUES) };
}
