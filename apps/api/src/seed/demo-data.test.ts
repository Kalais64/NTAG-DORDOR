import {
  ModifierGroupInputSchema,
  OutletTaxSettingsSchema,
  StaffDisplayNameSchema,
  StaffPinSchema,
  checkGroupRules,
  isWeakPin,
} from '@seduhin/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { defaultRoles } from '../modules/core-iam/index.js';
import {
  DEMO_CATEGORIES,
  DEMO_MODIFIER_GROUPS,
  DEMO_PRODUCTS,
  DEMO_STAFF,
  DEMO_TAX_SETTINGS,
  demoOwnerEmail,
  demoPinEnv,
  resolveDemoStaff,
} from './demo-data.js';
import { demoUuid } from './demo.js';

describe('seed DEMO: validasi data katalog, modifier, staf, dan determinisme UUID', () => {
  it('memuat 6 kategori, 26 produk (23 inti + 3 seasonal), dan 78 varian ber-SKU unik', () => {
    expect(DEMO_CATEGORIES).toHaveLength(6);
    expect(DEMO_PRODUCTS).toHaveLength(26);
    const categoryKeys = new Set(DEMO_CATEGORIES.map((c) => c.key));
    const skus = new Set<string>();
    const prodKeys = new Set<string>();

    for (const p of DEMO_PRODUCTS) {
      expect(categoryKeys.has(p.category)).toBe(true);
      expect(prodKeys.has(p.key)).toBe(false);
      prodKeys.add(p.key);
      expect(p.variants).toHaveLength(3);
      expect(p.variants.filter((v) => v.isDefault)).toHaveLength(1);
      for (const v of p.variants) {
        const sku = `${p.skuPrefix}-${v.suffix}`;
        expect(sku.length).toBeGreaterThanOrEqual(1);
        expect(sku.length).toBeLessThanOrEqual(40);
        expect(skus.has(sku)).toBe(false);
        skus.add(sku);
        expect(v.price).toBeGreaterThan(0n);
      }
    }
    expect(skus.size).toBe(78);
  });

  it('semua grup modifier & opsi mematuhi kontrak CORE_CATALOG-003 dan tertaut dengan benar', () => {
    const groupCodes = new Set<string>();
    for (const g of DEMO_MODIFIER_GROUPS) {
      expect(groupCodes.has(g.code)).toBe(false);
      groupCodes.add(g.code);
      const parsed = ModifierGroupInputSchema.safeParse({
        code: g.code,
        name: g.name,
        minSelect: g.minSelect,
        maxSelect: g.maxSelect,
        maxQtyPerOption: g.maxQtyPerOption,
        sortOrder: g.sortOrder,
        options: g.options.map((o) => ({
          code: o.code,
          name: o.name,
          priceDelta: Number(o.priceDelta),
          isDefault: o.isDefault,
          sortOrder: o.sortOrder,
          status: 'active',
        })),
      });
      expect(parsed.success).toBe(true);
      expect(
        checkGroupRules({
          minSelect: g.minSelect,
          maxSelect: g.maxSelect,
          maxQtyPerOption: g.maxQtyPerOption,
          options: g.options.map((o) => ({
            code: o.code,
            isDefault: o.isDefault,
            status: 'active',
          })),
        }),
      ).toEqual([]);
    }
    for (const p of DEMO_PRODUCTS) {
      for (const code of p.modifierGroupCodes) expect(groupCodes.has(code)).toBe(true);
    }
  });

  it('5 staf mencakup semua 5 peran bawaan (CORE_IAM-007) dengan PIN valid & tidak lemah', () => {
    expect(DEMO_STAFF).toHaveLength(5);
    const roles = new Set(DEMO_STAFF.map((s) => s.role));
    for (const r of defaultRoles) expect(roles.has(r.code)).toBe(true);
    const names = new Set<string>();
    for (const s of DEMO_STAFF) {
      expect(StaffDisplayNameSchema.safeParse(s.name).success).toBe(true);
      expect(names.has(s.name.toLowerCase())).toBe(false);
      names.add(s.name.toLowerCase());
      expect(StaffPinSchema.safeParse(s.pin).success).toBe(true);
      expect(isWeakPin(s.pin)).toBe(false);
    }
    expect(OutletTaxSettingsSchema.safeParse(DEMO_TAX_SETTINGS).success).toBe(true);
    expect(demoOwnerEmail('DEMO')).toBe('owner-demo@kota.demo.id');
  });

  it('PIN staf bisa di-override env SEED_DEMO_PIN_<KEY>; tanpa env tetap default; override lemah/invalid ditolak', () => {
    expect(demoPinEnv('kasir')).toBe('SEED_DEMO_PIN_KASIR');
    expect(resolveDemoStaff({})).toEqual(DEMO_STAFF.map((s) => ({ ...s, pinFromEnv: false })));
    expect(resolveDemoStaff({ SEED_DEMO_PIN_KASIR: '' }).map((s) => s.pinFromEnv)).not.toContain(
      true,
    );
    const pin = ['7', '3', '8', '2', '1', '4'].join('');
    const staff = resolveDemoStaff({ SEED_DEMO_PIN_KASIR: pin });
    expect(staff.find((s) => s.key === 'kasir')).toMatchObject({ pin, pinFromEnv: true });
    expect(staff.filter((s) => s.pinFromEnv).map((s) => s.key)).toEqual(['kasir']);
    for (const bad of ['123456', '111111', '12345', 'abcdef', '1234567'])
      expect(() => resolveDemoStaff({ SEED_DEMO_PIN_OWNER: bad })).toThrow(/SEED_DEMO_PIN_OWNER/);
  });

  it('demoUuid deterministik per tenant dan menghasilkan UUID valid berbeda antar tenant', () => {
    const t1 = '0195c0a0-0000-7000-8000-000000000001';
    const t2 = '0195c0a0-0000-7000-8000-000000000002';
    const a1 = demoUuid(t1, 'prod:matcha-nitro');
    const a2 = demoUuid(t1, 'prod:matcha-nitro');
    const b1 = demoUuid(t2, 'prod:matcha-nitro');
    expect(a1).toBe(a2);
    expect(a1).not.toBe(b1);
    expect(z.uuid().safeParse(a1).success).toBe(true);
    expect(z.uuid().safeParse(b1).success).toBe(true);
  });
});
