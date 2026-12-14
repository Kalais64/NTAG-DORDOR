// Data murni seed DEMO untuk uji lokal pemilik (bukan data test E1).
// Katalog diturunkan dari prototipe KOTA COFFEE di branch main (`git show origin/main:menu-data.js`):
// 6 kategori, 26 produk (23 inti + 3 seasonal Berry Cheesecake), 78 varian ukuran/harga,
// 8 grup modifier & 26 opsi (susu, gula, es, add-on per kategori), 5 staf (5 peran bawaan CORE_IAM-007),
// dan setelan pajak/shift contoh. Kolom gambar tidak ada di skema catalog.product sehingga dilewati.
// PIN di bawah adalah data demo lokal (bukan rahasia); dapat di-override env `SEED_DEMO_PIN_<KEY>`.
import { StaffPinSchema, isWeakPin } from '@seduhin/contracts';
import type { OutletTaxSettings, Rupiah } from '@seduhin/contracts';

import type { SystemRoleCode } from '../modules/core-iam/index.js';

export type DemoCategoryKey = 'signature' | 'coffee' | 'non-coffee' | 'food' | 'pastry' | 'merch';

export interface DemoCategory {
  readonly key: DemoCategoryKey;
  readonly name: string;
  readonly sortOrder: number;
}

export interface DemoVariant {
  readonly suffix: 'S' | 'M' | 'L';
  readonly name: string;
  readonly price: Rupiah;
  readonly isDefault: boolean;
}

export interface DemoProduct {
  readonly key: string;
  readonly skuPrefix: string;
  readonly name: string;
  readonly category: DemoCategoryKey;
  readonly taxable: boolean;
  readonly requiresPreparation: boolean;
  readonly variants: readonly DemoVariant[];
  readonly modifierGroupCodes: readonly string[];
}

export interface DemoModifierOption {
  readonly code: string;
  readonly name: string;
  readonly priceDelta: Rupiah;
  readonly isDefault: boolean;
  readonly sortOrder: number;
}

export interface DemoModifierGroup {
  readonly code: string;
  readonly name: string;
  readonly minSelect: number;
  readonly maxSelect: number;
  readonly maxQtyPerOption: number;
  readonly sortOrder: number;
  readonly options: readonly DemoModifierOption[];
}

export interface DemoStaff {
  readonly key: string;
  readonly name: string;
  readonly role: SystemRoleCode;
  readonly allOutlets: boolean;
  readonly pin: string;
}

export const DEMO_DEFAULTS = {
  tenantCode: 'DEMO',
  tenantName: 'KOTA Coffee Demo',
  ownerName: 'Rina Wijaya',
  outlet: {
    code: 'SNP',
    name: 'KOTA Coffee Senopati',
    timezone: 'Asia/Jakarta' as const,
    dayCutoff: '05:00',
    receiptHeader: 'KOTA COFFEE — SENOPATI',
    receiptFooter: 'Terima kasih telah berkunjung!',
  },
  device: {
    code: 'K1',
    platform: 'android' as const,
  },
} as const;

/** Catatan `provision:tenant` seed demo; baris audit-nya menjadi penanda tenant demo (lihat demo.ts). */
export const DEMO_PROVISION_NOTE = 'seed demo kafe';

/** Email akun owner demo per kode tenant (valid menurut regex platform.provision_tenant). */
export function demoOwnerEmail(tenantCode: string): string {
  return `owner-${tenantCode.toLowerCase()}@kota.demo.id`;
}

/** 5 staf contoh dengan 5 peran bawaan (CORE_IAM-007); semua PIN 6 digit non-lemah (`!isWeakPin`). */
export const DEMO_STAFF: readonly DemoStaff[] = [
  { key: 'owner', name: 'Rina Wijaya', role: 'owner', allOutlets: true, pin: '901201' },
  { key: 'manager', name: 'Darma Putra', role: 'manager', allOutlets: false, pin: '204802' },
  { key: 'kasir', name: 'Sari Lestari', role: 'kasir', allOutlets: false, pin: '305903' },
  { key: 'barista', name: 'Bima Pratama', role: 'barista', allOutlets: false, pin: '406104' },
  { key: 'pelayan', name: 'Nadia Putri', role: 'pelayan', allOutlets: false, pin: '507205' },
];

export type ResolvedDemoStaff = DemoStaff & { readonly pinFromEnv: boolean };

/** Nama env override PIN per staf demo, mis. `SEED_DEMO_PIN_KASIR`. */
export const demoPinEnv = (key: string): string => `SEED_DEMO_PIN_${key.toUpperCase()}`;

/**
 * PIN staf demo: default di atas (data demo publik, preseden e1.ts) kecuali env `SEED_DEMO_PIN_<KEY>` diisi.
 * Override wajib 6 digit dan tidak lemah; PIN dari env tidak pernah dicetak CLI.
 */
export function resolveDemoStaff(env: Readonly<Record<string, string | undefined>>) {
  return DEMO_STAFF.map((s): ResolvedDemoStaff => {
    const name = demoPinEnv(s.key);
    const raw = env[name];
    if (raw === undefined || raw === '') return { ...s, pinFromEnv: false };
    if (!StaffPinSchema.safeParse(raw).success || isWeakPin(raw))
      throw new Error(`${name} harus 6 digit dan tidak lemah`);
    return { ...s, pin: raw, pinFromEnv: true };
  });
}

/** Setelan pajak contoh kafe: PB1 10% + service charge 5% + pembulatan tunai ke bawah Rp500. */
export const DEMO_TAX_SETTINGS: OutletTaxSettings = {
  priceIncludesTax: false,
  taxBp: 1000,
  scBp: 500,
  scBase: 'after_discount',
  taxOnServiceCharge: true,
  cashRoundingMode: 'down',
  cashRoundingUnit: 500,
};

export const DEMO_SHIFT_OPENING_FLOAT: Rupiah = 300_000n;

export const DEMO_CATEGORIES: readonly DemoCategory[] = [
  { key: 'signature', name: 'Signature Blends', sortOrder: 1 },
  { key: 'coffee', name: 'Coffee', sortOrder: 2 },
  { key: 'non-coffee', name: 'Non-Coffee & Tea', sortOrder: 3 },
  { key: 'food', name: 'Food & Brunch', sortOrder: 4 },
  { key: 'pastry', name: 'Pastry & Dessert', sortOrder: 5 },
  { key: 'merch', name: 'Merch & Beans', sortOrder: 6 },
];

const opt = (
  code: string,
  name: string,
  priceDelta: Rupiah,
  sortOrder: number,
  isDefault = false,
): DemoModifierOption => ({ code, name, priceDelta, isDefault, sortOrder });

export const DEMO_MODIFIER_GROUPS: readonly DemoModifierGroup[] = [
  {
    code: 'MILK',
    name: 'Pilihan Susu',
    minSelect: 1,
    maxSelect: 1,
    maxQtyPerOption: 1,
    sortOrder: 1,
    options: [
      opt('DAIRY', 'Fresh Dairy', 0n, 1, true),
      opt('OAT', 'Oatside Oat', 10_000n, 2),
      opt('ALMOND', 'Almond Milk', 10_000n, 3),
      opt('SOY', 'Organic Soy', 7_000n, 4),
    ],
  },
  {
    code: 'SUGAR',
    name: 'Tingkat Gula',
    minSelect: 1,
    maxSelect: 1,
    maxQtyPerOption: 1,
    sortOrder: 2,
    options: [
      opt('NORMAL', 'Normal Sugar', 0n, 1, true),
      opt('LESS', 'Less Sugar (50%)', 0n, 2),
      opt('NO_SUGAR', 'No Sugar (0%)', 0n, 3),
    ],
  },
  {
    code: 'ICE',
    name: 'Es Batu',
    minSelect: 1,
    maxSelect: 1,
    maxQtyPerOption: 1,
    sortOrder: 3,
    options: [
      opt('NORMAL', 'Normal Ice', 0n, 1, true),
      opt('LESS', 'Less Ice', 0n, 2),
      opt('NO_ICE', 'No Ice', 0n, 3),
    ],
  },
  {
    code: 'ADDON_SIGNATURE',
    name: 'Add-on Signature',
    minSelect: 0,
    maxSelect: 4,
    maxQtyPerOption: 2,
    sortOrder: 4,
    options: [
      opt('DOUBLE_SHOT', 'Extra Espresso Shot', 8_000n, 1),
      opt('EXTRA_MATCHA', 'Extra Uji Matcha Scoop', 12_000n, 2),
      opt('CHEESE_FOAM', 'Sea Salt Cheese Foam', 9_000n, 3),
    ],
  },
  {
    code: 'ADDON_COFFEE',
    name: 'Add-on Kopi',
    minSelect: 0,
    maxSelect: 5,
    maxQtyPerOption: 2,
    sortOrder: 5,
    options: [
      opt('DOUBLE_SHOT', 'Extra Espresso Shot', 8_000n, 1),
      opt('CHEESE_FOAM', 'Sea Salt Cheese Foam', 9_000n, 2),
      opt('BROWN_BOBA', 'Brown Sugar Boba', 7_000n, 3),
      opt('WHIP_CREAM', 'Whipped Cream Crown', 6_000n, 4),
      opt('BISCOFF_CRUMBLE', 'Biscoff Crumble', 8_000n, 5),
    ],
  },
  {
    code: 'ADDON_NON_COFFEE',
    name: 'Add-on Minuman',
    minSelect: 0,
    maxSelect: 5,
    maxQtyPerOption: 2,
    sortOrder: 6,
    options: [
      opt('EXTRA_MATCHA', 'Extra Uji Matcha Scoop', 12_000n, 1),
      opt('CHEESE_FOAM', 'Sea Salt Cheese Foam', 9_000n, 2),
      opt('BROWN_BOBA', 'Brown Sugar Boba', 7_000n, 3),
      opt('WHIP_CREAM', 'Whipped Cream Crown', 6_000n, 4),
      opt('BISCOFF_CRUMBLE', 'Biscoff Crumble', 8_000n, 5),
    ],
  },
  {
    code: 'ADDON_FOOD',
    name: 'Add-on Makanan',
    minSelect: 0,
    maxSelect: 3,
    maxQtyPerOption: 2,
    sortOrder: 7,
    options: [
      opt('TRUFFLE_BUTTER', 'Extra Truffle Butter', 9_000n, 1),
      opt('WARM_CHEESE', 'Melted Gruyere Add-on', 10_000n, 2),
    ],
  },
  {
    code: 'ADDON_PASTRY',
    name: 'Add-on Pastry',
    minSelect: 0,
    maxSelect: 2,
    maxQtyPerOption: 2,
    sortOrder: 8,
    options: [opt('BISCOFF_CRUMBLE', 'Biscoff Crumble', 8_000n, 1)],
  },
];

const ADDON_BY_CATEGORY: Partial<Record<DemoCategoryKey, string>> = {
  signature: 'ADDON_SIGNATURE',
  coffee: 'ADDON_COFFEE',
  'non-coffee': 'ADDON_NON_COFFEE',
  food: 'ADDON_FOOD',
  pastry: 'ADDON_PASTRY',
};

function drinkSizes(small: Rupiah, medium: Rupiah, large: Rupiah): readonly DemoVariant[] {
  return [
    { suffix: 'S', name: 'Small', price: small, isDefault: false },
    { suffix: 'M', name: 'Medium', price: medium, isDefault: true },
    { suffix: 'L', name: 'Large', price: large, isDefault: false },
  ];
}

function customSizes(
  s: [string, Rupiah],
  m: [string, Rupiah],
  l: [string, Rupiah],
): readonly DemoVariant[] {
  return [
    { suffix: 'S', name: s[0], price: s[1], isDefault: true },
    { suffix: 'M', name: m[0], price: m[1], isDefault: false },
    { suffix: 'L', name: l[0], price: l[1], isDefault: false },
  ];
}

function drinkModifiers(category: DemoCategoryKey, hasMilk: boolean): readonly string[] {
  const groups: string[] = [];
  if (hasMilk) groups.push('MILK');
  groups.push('SUGAR', 'ICE');
  const addon = ADDON_BY_CATEGORY[category];
  if (addon) groups.push(addon);
  return groups;
}

function drink(
  key: string,
  skuPrefix: string,
  name: string,
  category: 'signature' | 'coffee' | 'non-coffee',
  hasMilk: boolean,
  prices: [Rupiah, Rupiah, Rupiah],
): DemoProduct {
  return {
    key,
    skuPrefix,
    name,
    category,
    taxable: true,
    requiresPreparation: true,
    variants: drinkSizes(prices[0], prices[1], prices[2]),
    modifierGroupCodes: drinkModifiers(category, hasMilk),
  };
}

function plate(
  key: string,
  skuPrefix: string,
  name: string,
  category: 'food' | 'pastry' | 'merch',
  sizes: [[string, Rupiah], [string, Rupiah], [string, Rupiah]],
): DemoProduct {
  const addon = ADDON_BY_CATEGORY[category];
  return {
    key,
    skuPrefix,
    name,
    category,
    taxable: true,
    requiresPreparation: category !== 'merch',
    variants: customSizes(sizes[0], sizes[1], sizes[2]),
    modifierGroupCodes: addon ? [addon] : [],
  };
}

export const DEMO_PRODUCTS: readonly DemoProduct[] = [
  // Signature Blends (4)
  drink('matcha-nitro', 'SIG-MNT', 'Matcha Nitro', 'signature', false, [36_000n, 42_000n, 49_000n]),
  drink('blue-cloud-latte', 'SIG-BCL', 'Blue Cloud Latte', 'signature', true, [
    34_000n,
    40_000n,
    47_000n,
  ]),
  drink('yuzu-matcha-fizz', 'SIG-YMF', 'Yuzu Matcha Fizz', 'signature', false, [
    33_000n,
    38_000n,
    45_000n,
  ]),
  drink('hojicha-oat-cloud', 'SIG-HOC', 'Hojicha Oat Cloud', 'signature', true, [
    34_000n,
    39_000n,
    46_000n,
  ]),

  // Coffee (5 + 1 seasonal)
  drink('aren-palm-latte', 'COF-ARN', 'Aren Palm Latte', 'coffee', true, [
    27_000n,
    32_000n,
    38_000n,
  ]),
  drink('iced-americano', 'COF-AMR', 'Iced Americano', 'coffee', false, [
    24_000n,
    28_000n,
    33_000n,
  ]),
  drink('caramel-macchiato', 'COF-CRM', 'Caramel Macchiato', 'coffee', true, [
    32_000n,
    37_000n,
    44_000n,
  ]),
  drink('biscoff-choco-frappe', 'COF-BCF', 'Biscoff Choco Frappe', 'coffee', true, [
    34_000n,
    39_000n,
    46_000n,
  ]),
  drink('vanilla-cinnamon-latte', 'COF-VCL', 'Vanilla Cinnamon Latte', 'coffee', true, [
    30_000n,
    35_000n,
    42_000n,
  ]),
  drink('creamy-cheesecake-latte', 'EVT-CCL', 'Cheesecake Latte', 'coffee', true, [
    28_000n,
    32_000n,
    38_000n,
  ]),

  // Non-Coffee & Tea (4 + 2 seasonal)
  drink('strawberry-matcha-cloud', 'NCF-SMC', 'Strawberry Matcha', 'non-coffee', true, [
    34_000n,
    39_000n,
    45_000n,
  ]),
  drink('belgian-dark-choco', 'NCF-BDC', 'Belgian Dark Choco', 'non-coffee', true, [
    32_000n,
    37_000n,
    44_000n,
  ]),
  drink('lychee-rose-tea', 'NCF-LRT', 'Lychee Rose Tea', 'non-coffee', false, [
    27_000n,
    32_000n,
    38_000n,
  ]),
  drink('thai-milk-tea', 'NCF-TMT', 'Thai Milk Tea', 'non-coffee', true, [
    25_000n,
    29_000n,
    35_000n,
  ]),
  drink('strawberry-cheesecake-frappe', 'EVT-SCF', 'Strawberry Cheesecake', 'non-coffee', true, [
    29_000n,
    34_000n,
    40_000n,
  ]),
  drink('blueberry-cheesecake-frappe', 'EVT-BCF', 'Blueberry Cheesecake', 'non-coffee', true, [
    29_000n,
    34_000n,
    40_000n,
  ]),

  // Food & Brunch (3)
  plate('butter-croissant', 'FOD-CRS', 'Butter Croissant', 'food', [
    ['1 Piece', 28_000n],
    ['Duo (2)', 52_000n],
    ['Box (4)', 98_000n],
  ]),
  plate('truffle-egg-brioche', 'FOD-TEB', 'Truffle Egg Brioche', 'food', [
    ['Regular', 54_000n],
    ['+ Fries', 68_000n],
    ['Brunch Duo', 102_000n],
  ]),
  plate('smoked-beef-panini', 'FOD-SBP', 'Smoked Beef Panini', 'food', [
    ['Half', 42_000n],
    ['Full Panini', 64_000n],
    ['+ Salad', 78_000n],
  ]),

  // Pastry & Dessert (4)
  plate('spirulina-cake', 'PST-SPC', 'Spirulina Cake', 'pastry', [
    ['1 Slice', 38_000n],
    ['Duo (2)', 72_000n],
    ['Box (4)', 138_000n],
  ]),
  plate('matcha-mochi', 'PST-MMC', 'Matcha Mochi', 'pastry', [
    ['Single', 28_000n],
    ['Box (3)', 78_000n],
    ['Box (6)', 148_000n],
  ]),
  plate('blueberry-tart', 'PST-BBT', 'Blueberry Tart', 'pastry', [
    ['1 Slice', 36_000n],
    ['Duo (2)', 68_000n],
    ['Box (4)', 130_000n],
  ]),
  plate('yuzu-matcha-roll', 'PST-YMR', 'Yuzu Matcha Roll', 'pastry', [
    ['1 Slice', 32_000n],
    ['Half Roll', 60_000n],
    ['Whole Roll', 115_000n],
  ]),

  // Merch & Beans (3)
  plate('glass-tumbler', 'MRC-TMB', 'Glass Tumbler', 'merch', [
    ['350 ML', 185_000n],
    ['480 ML', 225_000n],
    ['Duo Set', 410_000n],
  ]),
  plate('uji-matcha-tin', 'MRC-UJI', 'Uji Matcha Tin', 'merch', [
    ['30 g', 165_000n],
    ['50 g', 245_000n],
    ['100 g', 440_000n],
  ]),
  plate('espresso-beans-bag', 'MRC-BNS', 'House Blend Beans', 'merch', [
    ['250 g', 135_000n],
    ['500 g', 245_000n],
    ['1 kg Barista', 450_000n],
  ]),
];
