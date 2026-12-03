// Seed E1 bagian 2 (docs/stories/E1-seed.md, PLATFORM-002): katalog, setelan pajak & shift, metode bayar `cash`.
// Prasyarat: bagian 1 (tenant + outlet, PLATFORM-004). Idempoten: ID tetap dari E1_IDS + ON CONFLICT DO NOTHING,
// jadi jalan ulang tidak menimpa setelan yang sudah diubah. Ditulis sebagai `app` lewat withTenant(forSeed(...)).
import type { OutletTaxSettings } from '@seduhin/contracts';
import { E1_IDS } from '@seduhin/contracts/fixtures/e1';

import { category, product, variant } from '../modules/core-catalog/infra/schema.js';
import { outletPaymentMethod, outletTaxSettings } from '../modules/core-pos/infra/schema.js';
import { outletShiftSettings } from '../modules/core-shift/infra/schema.js';
import { forSeed } from '../platform/tenancy/for-seed.js';
import type { TenantDb } from '../platform/tenancy/with-tenant.js';

const I = E1_IDS;

interface OutletSeed {
  id: string;
  paymentMethodId: string;
  /** Hanya nilai non-default; sisanya default kolom (= DEFAULT_OUTLET_TAX_SETTINGS). */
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

export const E1_PART2: readonly TenantSeed[] = [
  {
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
  {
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
];

export async function seedE1Part2(db: TenantDb): Promise<void> {
  for (const t of E1_PART2) {
    const tenantId = t.tenantId;
    await db.withTenant(forSeed(tenantId), async (tx) => {
      await tx
        .insert(category)
        .values({ id: t.categoryId, tenantId, name: 'Kopi', sortOrder: 1 })
        .onConflictDoNothing();
      await tx
        .insert(product)
        .values({ id: t.product.id, tenantId, categoryId: t.categoryId, name: t.product.name })
        .onConflictDoNothing();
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
        .onConflictDoNothing();
      for (const o of t.outlets) {
        await tx
          .insert(outletTaxSettings)
          .values({ tenantId, outletId: o.id, ...o.tax })
          .onConflictDoNothing();
        await tx
          .insert(outletShiftSettings)
          .values({ tenantId, outletId: o.id, defaultOpeningFloat: o.openingFloat ?? 0n })
          .onConflictDoNothing();
        await tx
          .insert(outletPaymentMethod)
          .values({
            id: o.paymentMethodId,
            tenantId,
            outletId: o.id,
            kind: 'cash',
            label: 'Tunai',
            requiresReference: false,
          })
          .onConflictDoNothing();
      }
    });
  }
}
