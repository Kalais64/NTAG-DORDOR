// Seed E1 bagian 2 (docs/stories/E1-seed.md, PLATFORM-002): katalog, setelan pajak & shift, metode bayar `cash`.
// Prasyarat: bagian 1 (tenant + outlet, PLATFORM-004). Didaftarkan sebagai `E1SeedExtension` (extensions.ts) sehingga
// `db:seed:e1` menjalankan bagian 1+2 dalam SATU transaksi withTenant(forSeed(...)) per tenant, ditulis sebagai `app`.
// Idempoten + memulihkan: ID tetap dari E1_IDS + ON CONFLICT DO UPDATE ke nilai seed (kolom yang tidak disebut
// kembali ke default kolom lewat `excluded`). Baris hanya disentuh bila nilainya berbeda; `outlet_tax_settings.version`
// naik hanya saat nilai pajak benar-benar dipulihkan (snapshot order memakai version, ERD §5).
import {
  DEFAULT_OUTLET_TAX_SETTINGS,
  DEFAULT_PAYMENT_METHODS,
  DEFAULT_SHIFT_SETTINGS,
} from '@seduhin/contracts';
import type { OutletTaxSettings } from '@seduhin/contracts';
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';
import { sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';

import { category, product, variant } from '../modules/core-catalog/infra/schema.js';
import { outletPaymentMethod, outletTaxSettings } from '../modules/core-pos/infra/schema.js';
import { outletShiftSettings } from '../modules/core-shift/infra/schema.js';
import { forSeed } from '../platform/tenancy/for-seed.js';
import type { TenantDb, Tx } from '../platform/tenancy/with-tenant.js';
import type { E1SeedExtension, E1TenantKey } from './e1.js';

const I = E1_IDS;
/** Seed E1 hanya metode `cash` (ERD §4), nilai dari konstanta bawaan outlet (CORE_POS-004). */
const CASH = (() => {
  const m = DEFAULT_PAYMENT_METHODS.find((x) => x.code === 'cash');
  if (!m) throw new Error('DEFAULT_PAYMENT_METHODS tanpa cash');
  return m;
})();

interface OutletSeed {
  id: string;
  paymentMethodId: string;
  /** Hanya nilai non-default; sisanya DEFAULT_OUTLET_TAX_SETTINGS (konstanta sama dengan handler CORE_POS-004). */
  tax: Partial<OutletTaxSettings>;
  openingFloat?: bigint;
}
interface TenantSeed {
  tenantId: string;
  categoryId: string;
  product: { id: string; name: string; skuPrefix: string };
  variants: { id: string; name: string; price: bigint; isDefault: boolean }[];
  outlets: OutletSeed[];
}

export const E1_PART2: Readonly<Record<E1TenantKey, TenantSeed>> = {
  A: {
    tenantId: I.tenant.A,
    categoryId: I.catalogA.kopi,
    product: { id: I.catalogA.arenLatte, name: 'Aren Palm Latte', skuPrefix: 'AREN' },
    variants: [
      { id: I.catalogA.medium, name: 'Medium', price: 32_000n, isDefault: true },
      { id: I.catalogA.large, name: 'Large', price: 38_000n, isDefault: false },
    ],
    outlets: [
      {
        id: I.outlet.A_SNP,
        paymentMethodId: I.paymentMethod.A_SNP,
        tax: { scBp: 500, cashRoundingMode: 'down', cashRoundingUnit: 500 },
        openingFloat: 200_000n,
      },
      { id: I.outlet.A_KMG, paymentMethodId: I.paymentMethod.A_KMG, tax: {} },
    ],
  },
  B: {
    tenantId: I.tenant.B,
    categoryId: I.catalogB.kopi,
    product: { id: I.catalogB.americano, name: 'Iced Americano', skuPrefix: 'AMER' },
    variants: [
      { id: I.catalogB.medium, name: 'Medium', price: 28_000n, isDefault: true },
      { id: I.catalogB.large, name: 'Large', price: 33_000n, isDefault: false },
    ],
    outlets: [
      {
        id: I.outlet.B_SNP,
        paymentMethodId: I.paymentMethod.B_SNP,
        tax: { priceIncludesTax: true },
      },
    ],
  },
};

/** `SET kolom = excluded.kolom` + kondisi "ada yang berbeda" untuk ON CONFLICT DO UPDATE. */
function restore(cols: Record<string, PgColumn>): { set: Record<string, SQL>; setWhere: SQL } {
  const set: Record<string, SQL> = { updatedAt: sql`now()` };
  const current: SQL[] = [];
  const incoming: SQL[] = [];
  for (const [key, col] of Object.entries(cols)) {
    const excluded = sql`excluded.${sql.identifier(col.name)}`;
    set[key] = excluded;
    current.push(sql`${col}`);
    incoming.push(excluded);
  }
  const setWhere = sql`(${sql.join(current, sql`, `)}) is distinct from (${sql.join(incoming, sql`, `)})`;
  return { set, setWhere };
}

/** Seed bagian 2 untuk satu tenant di dalam transaksi withTenant(forSeed(tenant)) milik pemanggil. */
export async function seedE1Part2Tenant(tx: Tx, key: E1TenantKey): Promise<void> {
  const t = E1_PART2[key];
  const tenantId = t.tenantId;
  await tx
    .insert(category)
    .values({ id: t.categoryId, tenantId, name: 'Kopi', sortOrder: 1 })
    .onConflictDoUpdate({
      target: category.id,
      ...restore({ name: category.name, sortOrder: category.sortOrder, status: category.status }),
    });
  await tx
    .insert(product)
    .values({ id: t.product.id, tenantId, categoryId: t.categoryId, name: t.product.name })
    .onConflictDoUpdate({
      target: product.id,
      ...restore({
        categoryId: product.categoryId,
        name: product.name,
        taxable: product.taxable,
        requiresPreparation: product.requiresPreparation,
        status: product.status,
      }),
    });
  await tx
    .insert(variant)
    .values(
      t.variants.map((v) => ({
        id: v.id,
        tenantId,
        productId: t.product.id,
        sku: `${t.product.skuPrefix}-${v.name.charAt(0)}`,
        name: v.name,
        basePrice: v.price,
        isDefault: v.isDefault,
      })),
    )
    .onConflictDoUpdate({
      target: variant.id,
      ...restore({
        productId: variant.productId,
        sku: variant.sku,
        name: variant.name,
        basePrice: variant.basePrice,
        isDefault: variant.isDefault,
        status: variant.status,
      }),
    });
  for (const o of t.outlets) {
    const tax = restore({
      priceIncludesTax: outletTaxSettings.priceIncludesTax,
      taxBp: outletTaxSettings.taxBp,
      scBp: outletTaxSettings.scBp,
      scBase: outletTaxSettings.scBase,
      taxOnServiceCharge: outletTaxSettings.taxOnServiceCharge,
      cashRoundingMode: outletTaxSettings.cashRoundingMode,
      cashRoundingUnit: outletTaxSettings.cashRoundingUnit,
    });
    await tx
      .insert(outletTaxSettings)
      .values({ tenantId, outletId: o.id, ...DEFAULT_OUTLET_TAX_SETTINGS, ...o.tax })
      .onConflictDoUpdate({
        target: [outletTaxSettings.tenantId, outletTaxSettings.outletId],
        set: { ...tax.set, version: sql`${outletTaxSettings.version} + 1` },
        setWhere: tax.setWhere,
      });
    await tx
      .insert(outletShiftSettings)
      .values({
        tenantId,
        outletId: o.id,
        ...DEFAULT_SHIFT_SETTINGS,
        defaultOpeningFloat: o.openingFloat ?? DEFAULT_SHIFT_SETTINGS.defaultOpeningFloat,
      })
      .onConflictDoUpdate({
        target: [outletShiftSettings.tenantId, outletShiftSettings.outletId],
        ...restore({
          defaultOpeningFloat: outletShiftSettings.defaultOpeningFloat,
          cashVarianceTolerance: outletShiftSettings.cashVarianceTolerance,
          cashOutApprovalLimit: outletShiftSettings.cashOutApprovalLimit,
          blindClose: outletShiftSettings.blindClose,
          dayAutoCloseDelayMinutes: outletShiftSettings.dayAutoCloseDelayMinutes,
        }),
      });
    await tx
      .insert(outletPaymentMethod)
      .values({ id: o.paymentMethodId, tenantId, outletId: o.id, ...CASH })
      .onConflictDoUpdate({
        target: outletPaymentMethod.id,
        ...restore({
          outletId: outletPaymentMethod.outletId,
          code: outletPaymentMethod.code,
          kind: outletPaymentMethod.kind,
          label: outletPaymentMethod.label,
          provider: outletPaymentMethod.provider,
          credentialId: outletPaymentMethod.credentialId,
          isActive: outletPaymentMethod.isActive,
          requiresReference: outletPaymentMethod.requiresReference,
          qrisExpiryMinutes: outletPaymentMethod.qrisExpiryMinutes,
        }),
      });
  }
}

/** Adapter titik ekstensi seed E1 (didaftarkan di extensions.ts). */
export const E1_PART2_EXTENSION: E1SeedExtension = {
  name: 'e1-part2 (katalog, pajak, shift, metode bayar)',
  seedTenant: seedE1Part2Tenant,
};

/** Bagian 2 saja, satu transaksi per tenant (test PLATFORM-002 dengan prasyarat bagian 1 minimal). */
export async function seedE1Part2(db: TenantDb): Promise<void> {
  for (const key of Object.keys(E1_PART2) as E1TenantKey[])
    await db.withTenant(forSeed(E1_PART2[key].tenantId), (tx) => seedE1Part2Tenant(tx, key));
}
