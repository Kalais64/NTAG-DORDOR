import { z } from 'zod';

import { RupiahCodec } from '../common/rupiah.js';
import { MODIFIER_MAX_QTY_LIMIT } from './modifier.js';

// CORE_CATALOG-004 · modifier di `GET /pos/catalog` + pilihan per baris item. Fungsi murni di bawah dipakai FE (sheet
// POS, QR, snapshot offline) dan BE (`CoreCatalog.resolveModifiers`), jadi aturan BR-02-3 sama di semua tempat.

export const PosModifierOptionSchema = z.object({
  id: z.uuid(),
  name: z.string().min(1),
  priceDelta: RupiahCodec,
  isDefault: z.boolean(),
});

/** Respons `z.object` (strip): field baru di server tidak menggagalkan klien lama. */
export const PosModifierGroupSchema = z.object({
  id: z.uuid(),
  name: z.string().min(1),
  minSelect: z.int().min(0),
  maxSelect: z.int().min(1),
  maxQtyPerOption: z.int().min(1).max(MODIFIER_MAX_QTY_LIMIT),
  options: z.array(PosModifierOptionSchema).min(1),
});

/** Batas opsi per baris item dan isu per galat 422 `MODIFIER_SELECTION_INVALID`. */
export const MODIFIER_SELECTION_MAX = 50;
export const MODIFIER_MAX_ISSUES = 100;

/**
 * Pilihan satu baris item (bagian body request → strict: klien mengirim `priceDelta`/harga = 400 `VALIDATION`, harga
 * selalu dari katalog server). `optionId` sama dua kali → `DUPLICATE_OPTION` (kuantitas memakai `qty`).
 */
export const ModifierSelectionSchema = z
  .array(z.strictObject({ optionId: z.uuid(), qty: z.int().min(1).max(MODIFIER_MAX_QTY_LIMIT) }))
  .max(MODIFIER_SELECTION_MAX);

export const MODIFIER_ISSUE_REASONS = [
  'BELOW_MIN',
  'ABOVE_MAX',
  'OPTION_QTY_ABOVE_MAX',
  'DUPLICATE_OPTION',
  /** Opsi arsip, milik produk lain, atau tenant lain: satu alasan, tanpa membedakan (tidak membocorkan data). */
  'OPTION_UNAVAILABLE',
] as const;

/** `line` = indeks baris request; `selected` = Σ qty grup (atau qty opsi untuk `OPTION_QTY_ABOVE_MAX`). */
export const ModifierIssueSchema = z.object({
  line: z.int().min(0),
  groupId: z.uuid().optional(),
  optionId: z.uuid().optional(),
  reason: z.enum(MODIFIER_ISSUE_REASONS),
  selected: z.int().min(0).optional(),
  min: z.int().min(0).optional(),
  max: z.int().min(1).optional(),
});

export type PosModifierOption = z.output<typeof PosModifierOptionSchema>;
export type PosModifierGroup = z.output<typeof PosModifierGroupSchema>;
export type ModifierSelection = z.output<typeof ModifierSelectionSchema>;
export type ModifierIssue = z.output<typeof ModifierIssueSchema>;

/** Bentuk minimum grup untuk aturan pilihan (dipenuhi `PosModifierGroup` dan grup facade server). */
export interface ModifierGroupRules {
  id: string;
  minSelect: number;
  maxSelect: number;
  maxQtyPerOption: number;
  options: readonly { id: string; isDefault: boolean }[];
}

/**
 * Pilihan awal sheet: item baru = semua opsi default grup aktif (qty 1); edit item (`saved`) = pilihan tersimpan apa
 * adanya (default katalog tidak menimpa; opsi yang sudah tidak ada dilaporkan `validateModifierSelection`).
 */
export function initialModifierSelection(
  groups: readonly ModifierGroupRules[],
  saved?: ModifierSelection,
): ModifierSelection {
  if (saved !== undefined) return saved.map((s) => ({ ...s }));
  return groups.flatMap((g) =>
    g.options.filter((o) => o.isDefault).map((o) => ({ optionId: o.id, qty: 1 })),
  );
}

/**
 * Isu pilihan satu baris (kosong = sah). Jumlah grup = Σ `qty` opsinya; grup yang tidak dikirim = 0. Kemunculan kedua
 * `optionId` → `DUPLICATE_OPTION` dan tidak dihitung. Opsi di luar `groups` → `OPTION_UNAVAILABLE` (hanya `optionId`).
 */
export function validateModifierSelection(
  groups: readonly ModifierGroupRules[],
  selection: ModifierSelection,
  line = 0,
): ModifierIssue[] {
  const byOption = new Map<string, ModifierGroupRules>();
  for (const g of groups) for (const o of g.options) byOption.set(o.id, g);
  const issues: ModifierIssue[] = [];
  const seen = new Set<string>();
  const sums = new Map<string, number>();
  for (const { optionId, qty } of selection) {
    const g = byOption.get(optionId);
    const at = g === undefined ? { line, optionId } : { line, groupId: g.id, optionId };
    if (seen.has(optionId)) {
      issues.push({ ...at, reason: 'DUPLICATE_OPTION' });
      continue;
    }
    seen.add(optionId);
    if (g === undefined) {
      issues.push({ ...at, reason: 'OPTION_UNAVAILABLE' });
      continue;
    }
    if (qty > g.maxQtyPerOption)
      issues.push({ ...at, reason: 'OPTION_QTY_ABOVE_MAX', selected: qty, max: g.maxQtyPerOption });
    sums.set(g.id, (sums.get(g.id) ?? 0) + qty);
  }
  for (const g of groups) {
    const selected = sums.get(g.id) ?? 0;
    if (selected < g.minSelect)
      issues.push({ line, groupId: g.id, reason: 'BELOW_MIN', selected, min: g.minSelect });
    if (selected > g.maxSelect)
      issues.push({ line, groupId: g.id, reason: 'ABOVE_MAX', selected, max: g.maxSelect });
  }
  return issues;
}
