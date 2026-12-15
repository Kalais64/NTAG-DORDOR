// CORE_CATALOG-004 AC2–AC4 (fungsi murni, dipakai FE & BE) + bentuk kontrak modifier/isu/galat 422.
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { ApiErrorSchema, ERROR_STATUS } from '../common/http.js';
import { E1_CATALOG } from '../fixtures/e1.js';
import { PosCatalogResponseSchema } from './index.js';
import {
  ModifierIssueSchema,
  ModifierSelectionSchema,
  initialModifierSelection,
  validateModifierSelection,
} from './modifier-selection.js';
import type { ModifierGroupRules, ModifierSelection } from './modifier-selection.js';

const id = (n: number) => `0190f000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const FRESH = id(1);
const OAT = id(2);
const BOBA = id(3);
const JELLY = id(4);
const PUDDING = id(5);
const ESPRESSO = id(6);
const CARAMEL = id(7);

const group = (
  gid: number,
  min: number,
  max: number,
  options: [string, boolean][],
  maxQtyPerOption = 1,
): ModifierGroupRules => ({
  id: id(100 + gid),
  minSelect: min,
  maxSelect: max,
  maxQtyPerOption,
  options: options.map(([oid, isDefault]) => ({ id: oid, isDefault })),
});
const susu = (
  options: [string, boolean][] = [
    [FRESH, true],
    [OAT, false],
  ],
  min = 1,
  max = 1,
) => group(1, min, max, options);
const topping = group(2, 0, 2, [
  [BOBA, false],
  [JELLY, false],
  [PUDDING, false],
]);
const extraShot = group(
  3,
  0,
  3,
  [
    [ESPRESSO, false],
    [CARAMEL, false],
  ],
  2,
);
const sel = (...s: [string, number][]): ModifierSelection =>
  s.map(([optionId, qty]) => ({ optionId, qty }));
const reasons = (groups: ModifierGroupRules[], s: ModifierSelection) =>
  validateModifierSelection(groups, s).map((i) => i.reason);

describe('modifier-selection.initial (AC2)', () => {
  it('item baru: semua default aktif ×1; edit: pilihan tersimpan tidak ditimpa default', () => {
    expect(initialModifierSelection([susu(), topping])).toEqual(sel([FRESH, 1]));
    const saved = sel([OAT, 1]);
    const edit = initialModifierSelection([susu(), topping], saved);
    expect(edit).toEqual(sel([OAT, 1]));
    expect(edit).not.toBe(saved);
    expect(validateModifierSelection([susu(), topping], edit)).toEqual([]);
  });

  it('Oat diarsipkan → OPTION_UNAVAILABLE (grup Susu kembali BELOW_MIN)', () => {
    const archived = susu([[FRESH, true]]);
    expect(
      validateModifierSelection([archived], initialModifierSelection([archived], sel([OAT, 1]))),
    ).toEqual([
      { line: 0, optionId: OAT, reason: 'OPTION_UNAVAILABLE' },
      { line: 0, groupId: archived.id, reason: 'BELOW_MIN', selected: 0, min: 1 },
    ]);
  });

  it('Susu tanpa default → [] + BELOW_MIN; min 2/maks 3 dengan 1 default → BELOW_MIN sampai 1 opsi lagi', () => {
    const noDefault = susu([
      [FRESH, false],
      [OAT, false],
    ]);
    const first = initialModifierSelection([noDefault]);
    expect(first).toEqual([]);
    expect(validateModifierSelection([noDefault], first)).toEqual([
      { line: 0, groupId: noDefault.id, reason: 'BELOW_MIN', selected: 0, min: 1 },
    ]);
    const two = susu(
      [
        [FRESH, true],
        [OAT, false],
        [BOBA, false],
      ],
      2,
      3,
    );
    const init = initialModifierSelection([two]);
    expect(init).toEqual(sel([FRESH, 1]));
    expect(reasons([two], init)).toEqual(['BELOW_MIN']);
    expect(reasons([two], [...init, ...sel([OAT, 1])])).toEqual([]);
  });
});

describe('modifier-selection.limits (AC3)', () => {
  it('Topping min 0/maks 2: 0 & 2 sah, 3 → ABOVE_MAX {3, 2}', () => {
    expect(reasons([topping], [])).toEqual([]);
    expect(reasons([topping], sel([BOBA, 1], [JELLY, 1]))).toEqual([]);
    expect(
      validateModifierSelection([topping], sel([BOBA, 1], [JELLY, 1], [PUDDING, 1]), 4),
    ).toEqual([{ line: 4, groupId: topping.id, reason: 'ABOVE_MAX', selected: 3, max: 2 }]);
  });

  it('optionId dua kali → DUPLICATE_OPTION, tidak dihitung sebagai pilihan kedua', () => {
    expect(validateModifierSelection([topping], sel([BOBA, 1], [BOBA, 1], [JELLY, 1]))).toEqual([
      { line: 0, groupId: topping.id, optionId: BOBA, reason: 'DUPLICATE_OPTION' },
    ]);
  });
});

describe('modifier-selection.quantity (AC4)', () => {
  it('Extra Shot maks 3, maxQtyPerOption 2: ×2 sah, ×3 OPTION_QTY_ABOVE_MAX, 2+2 ABOVE_MAX (4 > 3)', () => {
    expect(reasons([extraShot], sel([ESPRESSO, 2]))).toEqual([]);
    expect(validateModifierSelection([extraShot], sel([ESPRESSO, 3]))).toEqual([
      {
        line: 0,
        groupId: extraShot.id,
        optionId: ESPRESSO,
        reason: 'OPTION_QTY_ABOVE_MAX',
        selected: 3,
        max: 2,
      },
    ]);
    expect(validateModifierSelection([extraShot], sel([ESPRESSO, 2], [CARAMEL, 2]))).toEqual([
      { line: 0, groupId: extraShot.id, reason: 'ABOVE_MAX', selected: 4, max: 3 },
    ]);
  });

  it('grup maxQtyPerOption 1 dengan qty 2 → OPTION_QTY_ABOVE_MAX; jumlah grup = Σ qty', () => {
    expect(reasons([topping], sel([BOBA, 2]))).toEqual(['OPTION_QTY_ABOVE_MAX']);
    expect(reasons([topping], sel([BOBA, 2], [JELLY, 1]))).toEqual([
      'OPTION_QTY_ABOVE_MAX',
      'ABOVE_MAX',
    ]);
  });
});

describe('kontrak modifier (CORE_CATALOG-004)', () => {
  it('ModifierSelectionSchema: UUID, qty 1–10, ≤50 opsi; strict — klien tidak mengirim harga', () => {
    const ok = ModifierSelectionSchema.parse([{ optionId: FRESH, qty: 1 }]);
    expect(ok).toEqual([{ optionId: FRESH, qty: 1 }]);
    const bad = [
      [{ optionId: FRESH, qty: 1, priceDelta: 0 }],
      [{ optionId: 'oat', qty: 1 }],
      [{ optionId: FRESH, qty: 0 }],
      [{ optionId: FRESH, qty: 11 }],
      [{ optionId: FRESH, qty: 1.5 }],
      Array.from({ length: 51 }, (_, i) => ({ optionId: id(i), qty: 1 })),
    ];
    for (const b of bad) expect(ModifierSelectionSchema.safeParse(b).success).toBe(false);
  });

  it('galat 422 MODIFIER_SELECTION_INVALID: 1–100 isu ModifierIssueSchema', () => {
    expect(ERROR_STATUS.MODIFIER_SELECTION_INVALID).toBe(422);
    const issue = { line: 0, groupId: id(101), reason: 'BELOW_MIN', selected: 0, min: 1 };
    const e = { code: 'MODIFIER_SELECTION_INVALID', message: 'x', details: { issues: [issue] } };
    expect(ApiErrorSchema.parse(e)).toEqual(e);
    for (const issues of [
      [],
      Array.from({ length: 101 }, () => issue),
      [{ ...issue, reason: 'X' }],
    ])
      expect(ApiErrorSchema.safeParse({ ...e, details: { issues } }).success).toBe(false);
    expect(ModifierIssueSchema.safeParse({ line: -1, reason: 'BELOW_MIN' }).success).toBe(false);
  });

  it('PosProduct.modifierGroups: round-trip Rupiah, grup tanpa opsi / maxQtyPerOption >10 ditolak', () => {
    const base = E1_CATALOG.A_SNP;
    const p = base.products[0];
    if (!p) throw new Error('fixture');
    const g = {
      id: id(101),
      name: 'Susu',
      minSelect: 1,
      maxSelect: 1,
      maxQtyPerOption: 1,
      options: [{ id: OAT, name: 'Oat Milk', priceDelta: 8000, isDefault: false }],
    };
    const withGroup = (x: unknown) => ({ ...base, products: [{ ...p, modifierGroups: [x] }] });
    const decoded = z.decode(PosCatalogResponseSchema, withGroup(g) as never);
    expect(decoded.products[0]?.modifierGroups[0]?.options[0]?.priceDelta).toBe(8000n);
    expect(z.encode(PosCatalogResponseSchema, decoded)).toEqual(withGroup(g));
    for (const bad of [
      { ...g, options: [] },
      { ...g, maxQtyPerOption: 11 },
      { ...g, maxSelect: 0 },
    ])
      expect(PosCatalogResponseSchema.safeParse(withGroup(bad)).success).toBe(false);
  });
});
