import { describe, expect, it } from 'vitest';

import {
  MODIFIER_RULE_CODES,
  ModifierChangesSchema,
  ModifierGroupInputSchema,
  checkGroupRules,
} from './modifier.js';
import type { GroupRuleInput } from './modifier.js';

const opt = (code: string, isDefault = false, status: 'active' | 'archived' = 'active') => ({
  code,
  isDefault,
  status,
});
const susu = (patch: Partial<GroupRuleInput> = {}): GroupRuleInput => ({
  minSelect: 1,
  maxSelect: 1,
  maxQtyPerOption: 1,
  options: [opt('fresh', true), opt('oat')],
  ...patch,
});
const codes = (g: GroupRuleInput) => checkGroupRules(g).map((e) => e.code);

describe('checkGroupRules (CORE_CATALOG-003 BR-02-3)', () => {
  it('grup sah → tanpa galat', () => {
    expect(checkGroupRules(susu())).toEqual([]);
    expect(checkGroupRules(susu({ minSelect: 0, maxSelect: 3, maxQtyPerOption: 3 }))).toEqual([]);
  });

  it('AC2: kode per galat', () => {
    expect(codes(susu({ minSelect: -1 }))).toEqual(['MIN_SELECT_INVALID']);
    expect(codes(susu({ minSelect: 0, maxSelect: 0 }))).toEqual(['MAX_SELECT_INVALID']);
    expect(codes(susu({ minSelect: 2, maxSelect: 1 }))).toEqual(['MIN_GT_MAX']);
    for (const q of [0, 11, 1.5])
      expect(codes(susu({ maxQtyPerOption: q }))).toContain('MAX_QTY_INVALID');
    expect(codes(susu({ maxSelect: 2, maxQtyPerOption: 3 }))).toEqual(['MAX_QTY_INVALID']);
    expect(codes(susu({ options: [opt('fresh', true), opt('oat', true)] }))).toEqual([
      'DEFAULT_EXCEEDS_MAX',
    ]);
    expect(
      checkGroupRules(susu({ options: [opt('fresh'), opt('oat', true, 'archived')] })),
    ).toEqual([{ code: 'ARCHIVED_DEFAULT', option: 'oat' }]);
  });

  it('AC3: dapat dipenuhi = opsi aktif × maks kuantitas ≥ min; grup tanpa opsi aktif tidak diperiksa', () => {
    const shot = (maxQtyPerOption: number, options = [opt('espresso')]) =>
      susu({ minSelect: 2, maxSelect: 2, maxQtyPerOption, options });
    expect(codes(shot(1))).toEqual(['MIN_SELECT_UNSATISFIABLE']);
    expect(codes(shot(1, [opt('espresso'), opt('x', false, 'archived')]))).toEqual([
      'MIN_SELECT_UNSATISFIABLE',
    ]);
    expect(codes(shot(2))).toEqual([]);
    expect(codes(shot(1, [opt('espresso'), opt('decaf')]))).toEqual([]);
    expect(
      codes(susu({ options: [opt('fresh', false, 'archived'), opt('oat', false, 'archived')] })),
    ).toEqual([]);
  });

  it('skema memakai kode yang sama; grup tanpa opsi ditolak skema', () => {
    const base = {
      name: 'Susu',
      minSelect: 1,
      maxSelect: 1,
      options: [{ name: 'Fresh', priceDelta: 0 }],
    };
    const msg = (v: object) =>
      ModifierGroupInputSchema.safeParse({ ...base, ...v }).error?.issues.map((i) => i.message);
    expect(msg({ minSelect: -1 })).toEqual(['MIN_SELECT_INVALID']);
    expect(msg({ maxSelect: 0 })).toEqual(['MAX_SELECT_INVALID']);
    expect(msg({ maxQtyPerOption: 11 })).toEqual(['MAX_QTY_INVALID']);
    expect(ModifierGroupInputSchema.safeParse({ ...base, options: [] }).success).toBe(false);
    const ok = ModifierGroupInputSchema.parse(base);
    expect(ok).toMatchObject({ maxQtyPerOption: 1, sortOrder: 0 });
    expect(ok.options[0]).toEqual({
      name: 'Fresh',
      priceDelta: 0n,
      isDefault: false,
      sortOrder: 0,
      status: 'active',
    });
    expect(MODIFIER_RULE_CODES).toHaveLength(7);
  });

  it('menolak karakter kontrol (NUL/ESC-POS/C0/DEL/C1) & baris baru di kode dan nama modifier', () => {
    const NUL = String.fromCharCode(0x00);
    const ESC = String.fromCharCode(0x1b);
    const GS = String.fromCharCode(0x1d);
    const DEL = String.fromCharCode(0x7f);
    const bads = [
      `a${NUL}b`,
      `${ESC}@susu`,
      `a${GS}V\x01`,
      `a${DEL}b`,
      'a\tb',
      'a\nb',
      'a\rb',
      'a\u0085b',
      'a\u009b31mb',
      'a\u2028b',
      'a\u2029b',
    ];
    const base = {
      code: 'susu',
      name: 'Susu',
      minSelect: 1,
      maxSelect: 1,
      options: [{ code: 'fresh', name: 'Fresh', priceDelta: 0 }],
    };
    const productId = '0193a000-0000-7000-8000-000000000001';
    for (const bad of bads) {
      expect([bad, ModifierGroupInputSchema.safeParse({ ...base, code: bad }).success]).toEqual([
        bad,
        false,
      ]);
      expect([bad, ModifierGroupInputSchema.safeParse({ ...base, name: bad }).success]).toEqual([
        bad,
        false,
      ]);
      expect([
        bad,
        ModifierGroupInputSchema.safeParse({
          ...base,
          options: [{ ...base.options[0], code: bad }],
        }).success,
      ]).toEqual([bad, false]);
      expect([
        bad,
        ModifierGroupInputSchema.safeParse({
          ...base,
          options: [{ ...base.options[0], name: bad }],
        }).success,
      ]).toEqual([bad, false]);
      expect([
        bad,
        ModifierChangesSchema.safeParse({
          groups: [],
          links: [{ productId, groupCodes: [bad] }],
        }).success,
      ]).toEqual([bad, false]);
    }
  });
});
