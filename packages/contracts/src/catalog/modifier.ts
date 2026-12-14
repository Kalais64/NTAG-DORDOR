import { z } from 'zod';

import { RupiahCodec } from '../common/rupiah.js';
import { singleLineText } from '../common/text.js';

// CORE_CATALOG-003 · masukan modifier (BR-02-3) untuk `ModifierWriter.apply` (impor `modifier.csv` CORE_CATALOG-002,
// UI katalog nanti). Fase 1 tanpa endpoint CRUD. Kode galat aturan grup sama di skema dan `checkGroupRules`.

export const MODIFIER_RULE_CODES = [
  'MIN_SELECT_INVALID',
  'MAX_SELECT_INVALID',
  'MIN_GT_MAX',
  'MAX_QTY_INVALID',
  'DEFAULT_EXCEEDS_MAX',
  'MIN_SELECT_UNSATISFIABLE',
  'ARCHIVED_DEFAULT',
] as const;
export type ModifierRuleCode = (typeof MODIFIER_RULE_CODES)[number];
/** Batas atas `max_qty_per_option` (setelan per grup, ERD §5). */
export const MODIFIER_MAX_QTY_LIMIT = 10;

/** Kunci upsert CSV (unik per tenant untuk grup, per grup untuk opsi); kosong = baris baru, kode dibuat server. */
const CodeSchema = singleLineText(40);
const NameSchema = singleLineText(80);

export const ModifierOptionInputSchema = z.object({
  code: CodeSchema.optional(),
  name: NameSchema,
  priceDelta: RupiahCodec,
  /** Mengarsipkan tanpa `isDefault` = mengosongkan default; `archived` + `true` → `ARCHIVED_DEFAULT`. */
  isDefault: z.boolean().default(false),
  sortOrder: z.int().default(0),
  status: z.enum(['active', 'archived']).default('active'),
});

/** Grup + opsi yang diubah/ditambah (opsi lama yang tidak disebut tetap). Status grup diturunkan dari opsinya. */
export const ModifierGroupInputSchema = z.object({
  code: CodeSchema.optional(),
  name: NameSchema,
  minSelect: z.int().min(0, { error: 'MIN_SELECT_INVALID' }),
  maxSelect: z.int().min(1, { error: 'MAX_SELECT_INVALID' }),
  maxQtyPerOption: z
    .int()
    .min(1, { error: 'MAX_QTY_INVALID' })
    .max(MODIFIER_MAX_QTY_LIMIT, { error: 'MAX_QTY_INVALID' })
    .default(1),
  sortOrder: z.int().default(0),
  options: z.array(ModifierOptionInputSchema).min(1),
});

/** `links`: daftar grup produk diganti (urutan = urutan tampil); grup yang dilepas → tautan `archived`. */
export const ModifierChangesSchema = z.object({
  groups: z.array(ModifierGroupInputSchema),
  links: z.array(z.object({ productId: z.uuid(), groupCodes: z.array(CodeSchema) })),
});

export type ModifierOptionInput = z.output<typeof ModifierOptionInputSchema>;
export type ModifierGroupInput = z.output<typeof ModifierGroupInputSchema>;
export type ModifierChanges = z.output<typeof ModifierChangesSchema>;

/** Galat `apply`: aturan grup, atau kode/produk tak ada di tenant (`NOT_FOUND`), atau kode ganda dalam satu operasi. */
export interface ModifierApplyError {
  code: ModifierRuleCode | 'NOT_FOUND' | 'DUPLICATE_CODE';
  group?: string;
  option?: string;
  productId?: string;
}

/** Keadaan akhir grup yang diperiksa (gabungan data lama + perubahan satu operasi). */
export interface GroupRuleInput {
  minSelect: number;
  maxSelect: number;
  maxQtyPerOption: number;
  options: readonly { code?: string; isDefault: boolean; status: 'active' | 'archived' }[];
}

const isInt = (n: number, min: number, max = Number.MAX_SAFE_INTEGER) =>
  Number.isInteger(n) && n >= min && n <= max;

/**
 * Aturan keadaan akhir grup (BR-02-3), murni: dipakai `ModifierWriter` dan pratinjau CSV. Grup tanpa opsi `active`
 * menjadi `archived`, sehingga syarat dapat-dipenuhi (`MIN_SELECT_UNSATISFIABLE`) hanya untuk grup yang masih aktif.
 */
export function checkGroupRules(g: GroupRuleInput): { code: ModifierRuleCode; option?: string }[] {
  const out: { code: ModifierRuleCode; option?: string }[] = [];
  const minOk = isInt(g.minSelect, 0);
  const maxOk = isInt(g.maxSelect, 1);
  if (!minOk) out.push({ code: 'MIN_SELECT_INVALID' });
  if (!maxOk) out.push({ code: 'MAX_SELECT_INVALID' });
  if (minOk && maxOk && g.minSelect > g.maxSelect) out.push({ code: 'MIN_GT_MAX' });
  const qty = g.maxQtyPerOption;
  if (!isInt(qty, 1, MODIFIER_MAX_QTY_LIMIT) || (maxOk && qty > g.maxSelect))
    out.push({ code: 'MAX_QTY_INVALID' });
  for (const o of g.options)
    if (o.status === 'archived' && o.isDefault)
      out.push({ code: 'ARCHIVED_DEFAULT', ...(o.code === undefined ? {} : { option: o.code }) });
  const active = g.options.filter((o) => o.status === 'active');
  if (maxOk && active.filter((o) => o.isDefault).length > g.maxSelect)
    out.push({ code: 'DEFAULT_EXCEEDS_MAX' });
  if (active.length > 0 && minOk && isInt(qty, 1) && active.length * qty < g.minSelect)
    out.push({ code: 'MIN_SELECT_UNSATISFIABLE' });
  return out;
}
