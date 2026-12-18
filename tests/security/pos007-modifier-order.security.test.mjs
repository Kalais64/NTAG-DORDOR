// CORE_POS-007 (modifier di order + harga dihitung server, PR #120 di atas PR #116 CORE_CATALOG-004) ·
// Uji keamanan terhadap API BERJALAN (black-box) + bukti DB langsung role `app` (NOBYPASSRLS).
//
// Cakupan:
//   1. Manipulasi harga dari klien: field harga/subtotal palsu ditolak strictObject (400), expectedTotal rendah → 409,
//      tendered kurang → 422, hitung ulang server (exclude+SC+round, taxable=false, include, default tidak ditambahkan).
//   2. IDOR & isolasi opsi/grup lintas tenant, lintas produk, opsi/grup/tautan arsip, & UUID acak → 422 OPTION_UNAVAILABLE
//      seragam (zero oracle), isolasi GET /pos/catalog + decoy header/query + lintas outlet.
//   3. Otorisasi & skema token: tanpa auth / Device / backoffice / revoked → 401; Barista tanpa izin → 403 sebelum katalog.
//   4. Pelanggaran min/maks grup, maxQtyPerOption, duplikasi (termasuk beda kapital & ID asing), galat per grup/baris
//      (bukan 500), batas 100 isu, dan normalisasi UUID huruf besar.
//   5. Kuantitas negatif/nol/besar/desimal/tipe salah, batas array (50 opsi, 100 baris), SQLi/prototype pollution → 400.
//   6. Overflow Rupiah bigint (wire & server: effectiveUnitPrice, gross, SC+PB1, multi-baris, total 0, batas valid >int32).
//   7. Idempotensi: replay identik (+ kunci huruf besar), payload/modifier beda → 422, gagal tidak tersimpan,
//      isolasi lintas tenant, dan balapan 2 request paralel berkunci sama.
//   8. Harga basi (409 PRICE_CHANGED): ubah harga/arsip modifier via POST /catalog/import/modifier & ubah pajak via
//      PUT /outlets/:id/tax-settings antara keranjang & bayar; cek sebelum INSUFFICIENT_TENDER; isolasi catalogVersion.
//   9. Audit & snapshot permanen di pos.order_line, pos.order_line_modifier, & outbox OrderSubmitted/OrderPaid.
//  10. RLS langsung role `app` (NOBYPASSRLS), append-only (tolak UPDATE/DELETE/TRUNCATE), FK komposit 3 kolom, CHECK/UNIQUE.
//  11. Karakter kontrol (NUL/ESC-POS/C0/C1/LS/PS) pada `label` order & CSV modifier, header keamanan, kebersihan log API.
//
// Env: `./lib/e1-client.mjs` + `./lib/pg-admin.mjs` (`E2E_DB_URL`, `E2E_APP_DB_URL`, `E2E_PSQL`, `E2E_API_LOG`).
// Tanpa literal rahasia/JWT di repo — seluruh akun, sandi, dan fixture uji dibangkitkan saat runtime.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { after, describe, test } from 'node:test';

import { ZERO_UUID, boSession, createAccount } from './lib/bo-fixture.mjs';
import {
  ID,
  PIN,
  T,
  assertApiError,
  bearer,
  call,
  ensureShift,
  guard,
  order,
  setupApiProbe,
  uuidv7,
} from './lib/e1-client.mjs';
import { APP_DB, DB, lit, q, q1, qErr } from './lib/pg-admin.mjs';

setupApiProbe(['kota', 'sinar']);

const RUPIAH_MAX = 999_999_999_999;

const dbGuard = (t, ...tokens) => {
  if (guard(t, ...tokens)) return true;
  if (!DB) return (t.skip('E2E_DB_URL kosong'), true);
  return false;
};

const appDbGuard = (t, ...tokens) => {
  if (dbGuard(t, ...tokens)) return true;
  if (!APP_DB) return (t.skip('E2E_APP_DB_URL kosong'), true);
  return false;
};

const randTag = () => randomBytes(4).toString('hex');

const created = {
  products: [],
  variants: [],
  groups: [],
  accounts: [],
  taxRestores: [],
};

const orderCounts = () => {
  const [r] = q(`select
    (select count(*) from pos."order"),
    (select count(*) from pos.order_line),
    (select count(*) from pos.order_line_modifier),
    (select count(*) from platform.outbox_event where type like 'Order%'),
    (select count(*) from platform.idempotency_record)`);
  return r.map(Number);
};

function createProductWithVariant(
  tenantId,
  categoryId,
  { name, sku, variantName = 'Large', basePrice, taxable = true },
) {
  const productId = uuidv7();
  const variantId = uuidv7();
  q(
    `insert into catalog.product (id, tenant_id, category_id, name, taxable, status)
     values (${lit(productId)}, ${lit(tenantId)}, ${lit(categoryId)}, ${lit(name)}, ${String(taxable)}, 'active')`,
  );
  q(
    `insert into catalog.variant (id, tenant_id, product_id, sku, name, base_price, is_default, status)
     values (${lit(variantId)}, ${lit(tenantId)}, ${lit(productId)}, ${lit(sku)}, ${lit(variantName)}, ${String(basePrice)}, true, 'active')`,
  );
  created.products.push(productId);
  created.variants.push(variantId);
  return { productId, variantId };
}

function createModifierGroup(
  tenantId,
  {
    code,
    name,
    minSelect = 1,
    maxSelect = 1,
    maxQtyPerOption = 1,
    sortOrder = 1,
    status = 'active',
    options = [],
    links = [],
  },
) {
  const groupId = uuidv7();
  q(
    `insert into catalog.modifier_group
       (id, tenant_id, code, name, min_select, max_select, max_qty_per_option, sort_order, status)
     values (${lit(groupId)}, ${lit(tenantId)}, ${lit(code)}, ${lit(name)},
             ${String(minSelect)}, ${String(maxSelect)}, ${String(maxQtyPerOption)}, ${String(sortOrder)}, ${lit(status)})`,
  );
  created.groups.push(groupId);
  const optMap = {};
  for (const o of options) {
    const id = uuidv7();
    q(
      `insert into catalog.modifier_option
         (id, tenant_id, group_id, code, name, price_delta, is_default, sort_order, status)
       values (${lit(id)}, ${lit(tenantId)}, ${lit(groupId)}, ${lit(o.code)}, ${lit(o.name)},
               ${String(o.priceDelta ?? 0)}, ${String(Boolean(o.isDefault))}, ${String(o.sortOrder ?? 1)}, ${lit(o.status ?? 'active')})`,
    );
    optMap[o.code] = id;
  }
  for (const l of links) {
    const prodId = typeof l === 'string' ? l : l.productId;
    const lSort = typeof l === 'string' ? 1 : (l.sortOrder ?? 1);
    const lStatus = typeof l === 'string' ? 'active' : (l.status ?? 'active');
    q(
      `insert into catalog.product_modifier_group (id, tenant_id, product_id, group_id, sort_order, status)
       values (${lit(uuidv7())}, ${lit(tenantId)}, ${lit(prodId)}, ${lit(groupId)}, ${String(lSort)}, ${lit(lStatus)})`,
    );
  }
  return { groupId, options: optMap };
}

/** Fixture katalog modifier terisolasi (tidak mengubah produk seed E1) untuk seluruh skenario POS-007. */
let fx;
function ensureFixture() {
  if (fx) return fx;
  const tag = randTag();
  const latte = createProductWithVariant(ID.tenantA, '01a22ee6-b000-7000-8000-000000a0c001', {
    name: `QA Latte ${tag}`,
    sku: `QALAT-${tag}`,
    variantName: 'Large',
    basePrice: 38_000,
    taxable: true,
  });
  const teh = createProductWithVariant(ID.tenantA, '01a22ee6-b000-7000-8000-000000a0c001', {
    name: `QA Teh ${tag}`,
    sku: `QATEH-${tag}`,
    variantName: 'Reguler',
    basePrice: 20_000,
    taxable: false,
  });
  const amerB = createProductWithVariant(ID.tenantB, '01a22ee6-b000-7000-8000-000000b0c001', {
    name: `QA Amer B ${tag}`,
    sku: `QAAMB-${tag}`,
    variantName: 'Medium',
    basePrice: 28_000,
    taxable: true,
  });

  // Grup wajib Susu (min 1, maks 1) pada Latte, termasuk 1 opsi arsip untuk uji OPTION_UNAVAILABLE.
  const susu = createModifierGroup(ID.tenantA, {
    code: `qa_susu_${tag}`,
    name: 'Susu',
    minSelect: 1,
    maxSelect: 1,
    maxQtyPerOption: 1,
    sortOrder: 1,
    options: [
      { code: 'fresh', name: 'Fresh Milk', priceDelta: 0, isDefault: true, sortOrder: 1 },
      { code: 'oat', name: 'Oat Milk', priceDelta: 8_000, sortOrder: 2 },
      {
        code: 'soy_arch',
        name: 'Soy Archived',
        priceDelta: 5_000,
        status: 'archived',
        sortOrder: 3,
      },
    ],
    links: [{ productId: latte.productId, sortOrder: 1 }],
  });

  // Grup opsional Extra (min 0, maks 3, maxQtyPerOption 2) pada Latte.
  const extra = createModifierGroup(ID.tenantA, {
    code: `qa_extra_${tag}`,
    name: 'Extra',
    minSelect: 0,
    maxSelect: 3,
    maxQtyPerOption: 2,
    sortOrder: 2,
    options: [
      { code: 'shot', name: 'Extra Shot', priceDelta: 6_000, sortOrder: 1 },
      { code: 'caramel', name: 'Caramel Drizzle', priceDelta: 5_000, sortOrder: 2 },
    ],
    links: [{ productId: latte.productId, sortOrder: 2 }],
  });

  // Grup opsional ber-default berbayar pada Teh (uji server tidak menambahkan default otomatis).
  const sirup = createModifierGroup(ID.tenantA, {
    code: `qa_sirup_${tag}`,
    name: 'Sirup',
    minSelect: 0,
    maxSelect: 2,
    maxQtyPerOption: 1,
    sortOrder: 3,
    options: [
      { code: 'aren', name: 'Gula Aren', priceDelta: 3_000, isDefault: true, sortOrder: 1 },
      { code: 'madu', name: 'Madu', priceDelta: 4_000, sortOrder: 2 },
    ],
    links: [{ productId: teh.productId, sortOrder: 1 }],
  });

  // Grup arsip (status='archived') & grup tautan dilepas (product_modifier_group.status='archived') pada Latte.
  const archGroup = createModifierGroup(ID.tenantA, {
    code: `qa_archgrp_${tag}`,
    name: 'Grup Arsip Rahasia',
    minSelect: 0,
    maxSelect: 1,
    status: 'archived',
    options: [{ code: 'arch_g_opt', name: 'Opsi Grup Arsip', priceDelta: 7_000 }],
    links: [{ productId: latte.productId, sortOrder: 4 }],
  });
  const detachedGroup = createModifierGroup(ID.tenantA, {
    code: `qa_detach_${tag}`,
    name: 'Grup Dilepas',
    minSelect: 0,
    maxSelect: 1,
    options: [{ code: 'detached_opt', name: 'Opsi Dilepas', priceDelta: 9_000 }],
    links: [{ productId: latte.productId, sortOrder: 5, status: 'archived' }],
  });

  // Produk dengan grup minSelect=2 untuk uji duplikasi tidak dihitung ganda & BELOW_MIN.
  const combo = createProductWithVariant(ID.tenantA, '01a22ee6-b000-7000-8000-000000a0c001', {
    name: `QA Combo ${tag}`,
    sku: `QACMB-${tag}`,
    variantName: 'Pack',
    basePrice: 30_000,
    taxable: true,
  });
  const minTwo = createModifierGroup(ID.tenantA, {
    code: `qa_min2_${tag}`,
    name: 'Pilih Dua',
    minSelect: 2,
    maxSelect: 2,
    maxQtyPerOption: 1,
    sortOrder: 1,
    options: [
      { code: 'p1', name: 'Topping Satu', priceDelta: 2_000, sortOrder: 1 },
      { code: 'p2', name: 'Topping Dua', priceDelta: 2_000, sortOrder: 2 },
      { code: 'p3', name: 'Topping Tiga', priceDelta: 2_000, sortOrder: 3 },
    ],
    links: [{ productId: combo.productId, sortOrder: 1 }],
  });

  // Grup tenant B untuk uji IDOR silang & pricing include PB1.
  const modB = createModifierGroup(ID.tenantB, {
    code: `qa_modb_${tag}`,
    name: 'Tambahan Rahasia B',
    minSelect: 0,
    maxSelect: 2,
    maxQtyPerOption: 2,
    sortOrder: 1,
    options: [{ code: 'shotb', name: 'Shot Rahasia B', priceDelta: 5_000, sortOrder: 1 }],
    links: [{ productId: amerB.productId, sortOrder: 1 }],
  });

  // Fixture batas overflow Rupiah bigint & total nol.
  const bigMax = createProductWithVariant(ID.tenantA, '01a22ee6-b000-7000-8000-000000a0c001', {
    name: `QA Max ${tag}`,
    sku: `QAMAX-${tag}`,
    basePrice: RUPIAH_MAX,
    taxable: true,
  });
  const bigMaxGrp = createModifierGroup(ID.tenantA, {
    code: `qa_bigmax_${tag}`,
    name: 'Add Max',
    minSelect: 0,
    maxSelect: 10,
    maxQtyPerOption: 10,
    options: [{ code: 'maxopt', name: 'Opt Max', priceDelta: RUPIAH_MAX }],
    links: [{ productId: bigMax.productId }],
  });

  const bigQty = createProductWithVariant(ID.tenantA, '01a22ee6-b000-7000-8000-000000a0c001', {
    name: `QA BigQty ${tag}`,
    sku: `QABIQ-${tag}`,
    basePrice: 1_500_000_000,
    taxable: true,
  });
  const bigQtyGrp = createModifierGroup(ID.tenantA, {
    code: `qa_bigqty_${tag}`,
    name: 'Add BigQty',
    minSelect: 0,
    maxSelect: 1,
    options: [{ code: 'bopt', name: 'Opt Billion', priceDelta: 1_000_000_000 }],
    links: [{ productId: bigQty.productId }],
  });

  const bigTax = createProductWithVariant(ID.tenantA, '01a22ee6-b000-7000-8000-000000a0c001', {
    name: `QA BigTax ${tag}`,
    sku: `QABTX-${tag}`,
    basePrice: 500_000_000_000,
    taxable: true,
  });
  const bigTaxGrp = createModifierGroup(ID.tenantA, {
    code: `qa_bigtax_${tag}`,
    name: 'Add BigTax',
    minSelect: 0,
    maxSelect: 1,
    options: [
      { code: 't450', name: 'Opt 450B', priceDelta: 450_000_000_000 },
      { code: 't300', name: 'Opt 300B', priceDelta: 300_000_000_000 },
    ],
    links: [{ productId: bigTax.productId }],
  });

  const zeroProd = createProductWithVariant(ID.tenantA, '01a22ee6-b000-7000-8000-000000a0c001', {
    name: `QA Zero ${tag}`,
    sku: `QAZER-${tag}`,
    basePrice: 0,
    taxable: true,
  });
  const zeroGrp = createModifierGroup(ID.tenantA, {
    code: `qa_zero_${tag}`,
    name: 'Free Add',
    minSelect: 0,
    maxSelect: 1,
    options: [{ code: 'free', name: 'Free Opt', priceDelta: 0 }],
    links: [{ productId: zeroProd.productId }],
  });

  const roundZeroProd = createProductWithVariant(
    ID.tenantA,
    '01a22ee6-b000-7000-8000-000000a0c001',
    {
      name: `QA Tiny ${tag}`,
      sku: `QATNY-${tag}`,
      basePrice: 100,
      taxable: true,
    },
  );

  // Fixture terpisah khusus uji stale price & snapshot (aman dimutasi lewat HTTP CSV import).
  const staleProd = createProductWithVariant(ID.tenantA, '01a22ee6-b000-7000-8000-000000a0c001', {
    name: `QA Stale ${tag}`,
    sku: `QASTL-${tag}`,
    variantName: 'Large',
    basePrice: 38_000,
    taxable: true,
  });
  const staleGrpCode = `qa_stale_${tag}`;
  const staleGrp = createModifierGroup(ID.tenantA, {
    code: staleGrpCode,
    name: 'Stale Susu',
    minSelect: 1,
    maxSelect: 1,
    maxQtyPerOption: 1,
    options: [
      { code: 's_fresh', name: 'Stale Fresh', priceDelta: 0, isDefault: true, sortOrder: 1 },
      { code: 's_oat', name: 'Stale Oat', priceDelta: 8_000, sortOrder: 2 },
    ],
    links: [{ productId: staleProd.productId, sortOrder: 1 }],
  });

  fx = {
    tag,
    latte,
    teh,
    amerB,
    susu,
    extra,
    sirup,
    archGroup,
    detachedGroup,
    combo,
    minTwo,
    modB,
    bigMax,
    bigMaxGrp,
    bigQty,
    bigQtyGrp,
    bigTax,
    bigTaxGrp,
    zeroProd,
    zeroGrp,
    roundZeroProd,
    staleProd,
    staleGrpCode,
    staleGrp,
  };
  return fx;
}

const latteBody = (modifiers, extra = {}, { qty = 2, tendered = 150_000 } = {}) => ({
  serviceType: 'take_away',
  lines: [
    { variantId: fx.latte.variantId, qty, ...(modifiers !== undefined ? { modifiers } : {}) },
  ],
  payment: { kind: 'cash', tendered },
  ...extra,
});

let cachedOwnerBoAuth;
async function ownerBoAuth() {
  if (cachedOwnerBoAuth) return cachedOwnerBoAuth;
  const acc = await createAccount([[ID.tenantA, ID.rina]], { tag: 'pos007-owner' });
  created.accounts.push(acc.id);
  const sess = await boSession(acc);
  cachedOwnerBoAuth = `Bearer ${sess.accessToken}`;
  return cachedOwnerBoAuth;
}

after(() => {
  if (!DB) return;
  for (const restore of created.taxRestores.reverse()) {
    try {
      q(restore);
    } catch {
      /* abaikan saat teardown */
    }
  }
  for (const id of created.groups) {
    try {
      q(`delete from catalog.product_modifier_group where group_id = ${lit(id)}`);
      q(`delete from catalog.modifier_option where group_id = ${lit(id)}`);
      q(`delete from catalog.modifier_group where id = ${lit(id)}`);
    } catch {
      /* abaikan */
    }
  }
  for (const id of created.variants) {
    try {
      q(`delete from catalog.variant where id = ${lit(id)}`);
    } catch {
      /* abaikan */
    }
  }
  for (const id of created.products) {
    try {
      q(`delete from catalog.product where id = ${lit(id)}`);
    } catch {
      /* abaikan */
    }
  }
  for (const id of created.accounts) {
    try {
      q(`delete from iam.auth_session where account_id = ${lit(id)}`);
      q(`delete from platform.user_tenant_membership where account_id = ${lit(id)}`);
      q(`delete from platform.account where id = ${lit(id)}`);
    } catch {
      /* abaikan */
    }
  }
});

describe('Keamanan CORE_POS-007 · 1. Manipulasi harga klien & hitung ulang server', () => {
  test('field harga/subtotal palsu di root, baris, modifier, & payment → 400 VALIDATION tanpa tulisan DB', async (t) => {
    if (dbGuard(t, 'kota')) return;
    ensureFixture();
    const a = await bearer(T.kota, ID.sari, PIN.sari);
    await ensureShift(a);
    const before = orderCounts();

    const validMod = { optionId: fx.susu.options.oat, qty: 1 };
    const tampered = [
      // Tingkat modifier
      latteBody([{ ...validMod, priceDelta: 0 }]),
      latteBody([{ ...validMod, price: 0 }]),
      latteBody([{ ...validMod, groupName: 'Palsu' }]),
      latteBody([{ ...validMod, optionName: 'Palsu' }]),
      latteBody([{ ...validMod, total: 0 }]),
      // Tingkat baris
      {
        serviceType: 'take_away',
        lines: [{ variantId: fx.latte.variantId, qty: 1, modifiers: [validMod], unitPrice: 1 }],
        payment: { kind: 'cash', tendered: 100_000 },
      },
      {
        serviceType: 'take_away',
        lines: [
          { variantId: fx.latte.variantId, qty: 1, modifiers: [validMod], modifiersTotal: 0 },
        ],
        payment: { kind: 'cash', tendered: 100_000 },
      },
      {
        serviceType: 'take_away',
        lines: [{ variantId: fx.latte.variantId, qty: 1, modifiers: [validMod], gross: 1 }],
        payment: { kind: 'cash', tendered: 100_000 },
      },
      {
        serviceType: 'take_away',
        lines: [{ variantId: fx.latte.variantId, qty: 1, modifiers: [validMod], grossAmount: 1 }],
        payment: { kind: 'cash', tendered: 100_000 },
      },
      {
        serviceType: 'take_away',
        lines: [{ variantId: fx.latte.variantId, qty: 1, modifiers: [validMod], discount: 50_000 }],
        payment: { kind: 'cash', tendered: 100_000 },
      },
      {
        serviceType: 'take_away',
        lines: [{ variantId: fx.latte.variantId, qty: 1, modifiers: [validMod], taxable: false }],
        payment: { kind: 'cash', tendered: 100_000 },
      },
      // Tingkat root & payment
      latteBody([validMod], { grandTotal: 1 }),
      latteBody([validMod], { subtotal: 1 }),
      latteBody([validMod], { gross: 1 }),
      latteBody([validMod], { tax: 0 }),
      latteBody([validMod], { serviceCharge: 0 }),
      latteBody([validMod], { rounding: -50_000 }),
      latteBody([validMod], { totals: { grandTotal: 1 } }),
      latteBody([validMod], { tenantId: ID.tenantB }),
      latteBody([validMod], { outletId: ID.outletB }),
      {
        serviceType: 'take_away',
        lines: [{ variantId: fx.latte.variantId, qty: 1, modifiers: [validMod] }],
        payment: { kind: 'cash', tendered: 100_000, amount: 1 },
      },
      {
        serviceType: 'take_away',
        lines: [{ variantId: fx.latte.variantId, qty: 1, modifiers: [validMod] }],
        payment: { kind: 'cash', tendered: 100_000, change: 99_999 },
      },
    ];

    for (const body of tampered) {
      const r = await order(a, body);
      assertApiError(r, 400, 'VALIDATION');
    }
    assert.deepEqual(orderCounts(), before);
  });

  test('server hitung ulang harga (exclude+SC+round, taxable=false, include B) & abaikan default tak dikirim', async (t) => {
    if (dbGuard(t, 'kota', 'sinar')) return;
    ensureFixture();
    const a = await bearer(T.kota, ID.sari, PIN.sari);
    const b = await bearer(T.sinar, ID.dewi, PIN.dewi);
    await ensureShift(a);
    await ensureShift(b);

    const ac1Mods = [
      { optionId: fx.susu.options.oat, qty: 1 },
      { optionId: fx.extra.options.shot, qty: 2 },
    ];

    // expectedTotal dipalsukan lebih rendah (mengabaikan modifier) → 409 PRICE_CHANGED, bukan diterima di harga klien.
    const beforeLow = orderCounts();
    const lowExp = await order(a, latteBody(ac1Mods, { expectedTotal: 76_000 }));
    assertApiError(lowExp, 409, 'PRICE_CHANGED');
    assert.equal(lowExp.json.details.payable, 133_500);
    assert.deepEqual(orderCounts(), beforeLow);

    // Tanpa expectedTotal tetapi tendered hanya cukup harga dasar (tanpa modifier) → 422 INSUFFICIENT_TENDER.
    const lowTend = await order(a, latteBody(ac1Mods, {}, { tendered: 90_000 }));
    assertApiError(lowTend, 422, 'INSUFFICIENT_TENDER');
    assert.equal(lowTend.json.details.payable, 133_500);

    // AC1: 2 × (38.000 + 8.000 + 2×6.000) = 116.000; SC 5% = 5.800; PB1 10% = 12.180; bulat −480 → 133.500.
    const okA = await order(a, latteBody(ac1Mods, { expectedTotal: 133_500 }));
    assert.equal(okA.status, 201, okA.text);
    const ordA = okA.json.order;
    assert.equal(ordA.lines[0].unitPrice, 38_000);
    assert.equal(ordA.lines[0].modifiersTotal, 20_000);
    assert.equal(ordA.lines[0].gross, 116_000);
    assert.equal(ordA.totals.serviceCharge, 5_800);
    assert.equal(ordA.totals.tax, 12_180);
    assert.equal(ordA.totals.rounding, -480);
    assert.equal(ordA.totals.grandTotal, 133_500);
    assert.equal(ordA.payment.change, 16_500);

    // Produk taxable=false + modifier: tambahan harga ikut bebas PB1 (tetap kena SC 5% di A·SNP).
    const okTeh = await order(a, {
      serviceType: 'take_away',
      lines: [
        {
          variantId: fx.teh.variantId,
          qty: 1,
          modifiers: [{ optionId: fx.sirup.options.aren, qty: 1 }],
        },
      ],
      payment: { kind: 'cash', tendered: 50_000 },
    });
    assert.equal(okTeh.status, 201, okTeh.text);
    assert.equal(okTeh.json.order.lines[0].modifiersTotal, 3_000);
    assert.equal(okTeh.json.order.totals.gross, 23_000);
    assert.equal(okTeh.json.order.totals.taxableNet, 0);
    assert.equal(okTeh.json.order.totals.tax, 0);

    // Default berbayar (Gula Aren +3.000) di grup opsional (minSelect=0) tidak dikirim → server TIDAK menambahkannya.
    const okNoDef = await order(a, {
      serviceType: 'take_away',
      lines: [{ variantId: fx.teh.variantId, qty: 1, modifiers: [] }],
      payment: { kind: 'cash', tendered: 50_000 },
    });
    assert.equal(okNoDef.status, 201, okNoDef.text);
    assert.equal(okNoDef.json.order.lines[0].modifiersTotal, 0);
    assert.deepEqual(okNoDef.json.order.lines[0].modifiers, []);
    assert.equal(okNoDef.json.order.totals.gross, 20_000);

    // Tenant B (priceIncludesTax=true, PB1 10%, SC 0%): 28.000 + 5.000 = 33.000, PB1 = 3.000.
    const okB = await order(b, {
      serviceType: 'take_away',
      lines: [
        {
          variantId: fx.amerB.variantId,
          qty: 1,
          modifiers: [{ optionId: fx.modB.options.shotb, qty: 1 }],
        },
      ],
      expectedTotal: 33_000,
      payment: { kind: 'cash', tendered: 50_000 },
    });
    assert.equal(okB.status, 201, okB.text);
    assert.equal(okB.json.order.lines[0].modifiersTotal, 5_000);
    assert.equal(okB.json.order.totals.grandTotal, 33_000);
    assert.equal(okB.json.order.totals.tax, 3_000);

    // Dua baris dengan varian SAMA tetapi kombinasi modifier BERBEDA → dipisah per order_line, pajak/SC per nota.
    // Baris 1: 1×(38.000+8.000)=46.000; Baris 2: 1×(38.000+0+12.000)=50.000; gross=96.000; SC 5%=4.800; PB1 10%=10.080;
    // total=110.880; bulat −380 → 110.500.
    const multiSameVar = await order(a, {
      serviceType: 'dine_in',
      lines: [
        {
          variantId: fx.latte.variantId,
          qty: 1,
          modifiers: [{ optionId: fx.susu.options.oat, qty: 1 }],
        },
        {
          variantId: fx.latte.variantId,
          qty: 1,
          modifiers: [
            { optionId: fx.susu.options.fresh, qty: 1 },
            { optionId: fx.extra.options.shot, qty: 2 },
          ],
        },
      ],
      expectedTotal: 110_500,
      payment: { kind: 'cash', tendered: 120_000 },
    });
    assert.equal(multiSameVar.status, 201, multiSameVar.text);
    assert.equal(multiSameVar.json.order.lines[0].modifiersTotal, 8_000);
    assert.equal(multiSameVar.json.order.lines[1].modifiersTotal, 12_000);
    assert.equal(multiSameVar.json.order.totals.grandTotal, 110_500);
    const modCountMulti = Number(
      q1(
        `select count(*) from pos.order_line_modifier m
          join pos.order_line l on l.id = m.order_line_id
         where l.order_id = ${lit(multiSameVar.json.order.id)}`,
      ),
    );
    assert.equal(modCountMulti, 3);
  });
});

describe('Keamanan CORE_POS-007 · 2. IDOR opsi/grup lintas tenant, produk lain, & nonaktif (zero oracle)', () => {
  test('opsi tenant B, produk lain, arsip, grup arsip, tautan dilepas, & UUID acak → 422 OPTION_UNAVAILABLE identik', async (t) => {
    if (dbGuard(t, 'kota', 'sinar')) return;
    ensureFixture();
    const a = await bearer(T.kota, ID.sari, PIN.sari);
    const b = await bearer(T.sinar, ID.dewi, PIN.dewi);
    await ensureShift(a);
    await ensureShift(b);
    const before = orderCounts();

    const foreignIds = [
      ['tenant B', fx.modB.options.shotb],
      ['produk lain (Teh → Latte)', fx.sirup.options.aren],
      ['opsi arsip', fx.susu.options.soy_arch],
      ['grup arsip', fx.archGroup.options.arch_g_opt],
      ['tautan dilepas', fx.detachedGroup.options.detached_opt],
      ['UUID acak', uuidv7()],
    ];

    for (const [label, optionId] of foreignIds) {
      const r = await order(
        a,
        latteBody([
          { optionId: fx.susu.options.fresh, qty: 1 },
          { optionId, qty: 1 },
        ]),
      );
      assertApiError(r, 422, 'MODIFIER_SELECTION_INVALID');
      assert.deepEqual(
        r.json.details.issues,
        [{ line: 0, optionId, reason: 'OPTION_UNAVAILABLE' }],
        `bentuk isu ${label} harus seragam tanpa groupId/nama/harga`,
      );
      for (const secret of [
        'Shot Rahasia B',
        'Tambahan Rahasia B',
        'Gula Aren',
        'Soy Archived',
        'Grup Arsip Rahasia',
        'Opsi Dilepas',
        '5000',
        '7000',
        '9000',
      ]) {
        assert.ok(!r.text.includes(secret), `${label} membocorkan "${secret}": ${r.text}`);
      }
    }

    // Arah sebaliknya: Tenant B mencoba memakai opsi Tenant A → 422 OPTION_UNAVAILABLE tanpa bocor data A.
    const revB = await order(b, {
      serviceType: 'take_away',
      lines: [
        {
          variantId: fx.amerB.variantId,
          qty: 1,
          modifiers: [{ optionId: fx.susu.options.oat, qty: 1 }],
        },
      ],
      payment: { kind: 'cash', tendered: 100_000 },
    });
    assertApiError(revB, 422, 'MODIFIER_SELECTION_INVALID');
    assert.deepEqual(revB.json.details.issues, [
      { line: 0, optionId: fx.susu.options.oat, reason: 'OPTION_UNAVAILABLE' },
    ]);
    assert.ok(!/Oat Milk|Susu|8000/.test(revB.text), revB.text);

    // Varian tenant B + modifier tenant A → 422 VARIANT_NOT_FOUND lebih dulu sebelum resolveModifiers.
    const crossVar = await order(a, {
      serviceType: 'take_away',
      lines: [
        {
          variantId: fx.amerB.variantId,
          qty: 1,
          modifiers: [{ optionId: fx.susu.options.oat, qty: 1 }],
        },
      ],
      payment: { kind: 'cash', tendered: 100_000 },
    });
    assertApiError(crossVar, 422, 'VARIANT_NOT_FOUND');

    // Produk tanpa grup (seed E1 Aren Palm Latte) menerima [] tetapi menolak opsi produk lain / tenant B.
    const foreignOnNoGroup = await order(a, {
      serviceType: 'take_away',
      lines: [
        { variantId: ID.aMedium, qty: 1, modifiers: [{ optionId: fx.susu.options.oat, qty: 1 }] },
      ],
      payment: { kind: 'cash', tendered: 100_000 },
    });
    assertApiError(foreignOnNoGroup, 422, 'MODIFIER_SELECTION_INVALID');
    assert.deepEqual(foreignOnNoGroup.json.details.issues, [
      { line: 0, optionId: fx.susu.options.oat, reason: 'OPTION_UNAVAILABLE' },
    ]);

    assert.deepEqual(orderCounts(), before);
  });

  test('GET /pos/catalog & lintas outlet: decoy header/query diabaikan, grup/opsi arsip & tenant lain tersembunyi', async (t) => {
    if (dbGuard(t, 'kota', 'sinar', 'kotaKmg')) return;
    ensureFixture();
    const a = await bearer(T.kota, ID.sari, PIN.sari);
    const b = await bearer(T.sinar, ID.dewi, PIN.dewi);
    const kmg = await bearer(T.kotaKmg, ID.joko, PIN.joko);
    await ensureShift(kmg);

    const catA = await call('GET', `/pos/catalog?tenantId=${ID.tenantB}&outletId=${ID.outletB}`, {
      auth: a,
      headers: { 'x-tenant-id': ID.tenantB, 'x-outlet-id': ID.outletB },
    });
    assert.equal(catA.status, 200, catA.text);
    assert.ok(Number.isInteger(catA.json.catalogVersion) && catA.json.catalogVersion >= 1);
    for (const hidden of [
      fx.modB.options.shotb,
      'Tambahan Rahasia B',
      'Shot Rahasia B',
      fx.susu.options.soy_arch,
      'Soy Archived',
      'Grup Arsip Rahasia',
      'Opsi Dilepas',
    ]) {
      assert.ok(!catA.text.includes(hidden), `katalog A membocorkan "${hidden}"`);
    }

    const catB = await call('GET', `/pos/catalog?tenantId=${ID.tenantA}&outletId=${ID.outletA}`, {
      auth: b,
      headers: { 'x-tenant-id': ID.tenantA, 'x-outlet-id': ID.outletA },
    });
    assert.equal(catB.status, 200, catB.text);
    for (const hidden of [fx.susu.options.oat, 'Oat Milk', 'Extra Shot', fx.latte.productId]) {
      assert.ok(!catB.text.includes(hidden), `katalog B membocorkan "${hidden}"`);
    }

    // Lintas outlet tenant A: A·KMG (tanpa SC, tanpa pembulatan) menolak expectedTotal milik A·SNP walau decoy header A·SNP.
    // Di A·KMG: 2 × (38.000 + 8.000 + 12.000) = 116.000; PB1 10% = 11.600 → payable = 127.600 (bukan 133.500).
    const crossOutlet = await call('POST', '/pos/orders', {
      auth: kmg,
      headers: { 'idempotency-key': uuidv7(), 'x-outlet-id': ID.outletA },
      body: latteBody(
        [
          { optionId: fx.susu.options.oat, qty: 1 },
          { optionId: fx.extra.options.shot, qty: 2 },
        ],
        { expectedTotal: 133_500 },
      ),
    });
    assertApiError(crossOutlet, 409, 'PRICE_CHANGED');
    assert.equal(crossOutlet.json.details.payable, 127_600);
  });
});

describe('Keamanan CORE_POS-007 · 3. Otorisasi & skema token', () => {
  test('tanpa token, Device, backoffice JWT, perangkat dicabut → 401; Barista tanpa izin → 403 sebelum katalog', async (t) => {
    if (dbGuard(t, 'kota', 'sinarK9')) return;
    ensureFixture();
    const before = orderCounts();

    const boAuth = await ownerBoAuth();
    const invalidAuths = [undefined, `Device ${T.kota}`, boAuth, `Device ${T.sinarK9}`];
    for (const auth of invalidAuths) {
      const r = await order(auth, latteBody([{ optionId: fx.susu.options.fresh, qty: 1 }]));
      assert.equal(r.status, 401, `auth ${String(auth).slice(0, 14)} → ${r.status} ${r.text}`);
    }

    // Barista Bima (tanpa izin pos.order.create / pos.payment.cash) mengirim opsi Tenant B → 403 sebelum cek katalog.
    const barista = await bearer(T.kota, ID.bima, PIN.bima);
    const rBarista = await order(barista, latteBody([{ optionId: fx.modB.options.shotb, qty: 1 }]));
    assertApiError(rBarista, 403, 'FORBIDDEN');
    assert.deepEqual(orderCounts(), before);
  });
});

describe('Keamanan CORE_POS-007 · 4. Aturan grup (min/maks/qty/duplikat), galat per grup, & batas isu', () => {
  test('BELOW_MIN, ABOVE_MAX, OPTION_QTY_ABOVE_MAX, DUPLICATE_OPTION (termasuk kapital & asing), multi-baris, & cap 100', async (t) => {
    if (dbGuard(t, 'kota')) return;
    ensureFixture();
    const a = await bearer(T.kota, ID.sari, PIN.sari);
    await ensureShift(a);
    const before = orderCounts();

    // Grup wajib Susu kosong ([] dan tanpa field modifiers).
    for (const mods of [[], undefined]) {
      const r = await order(a, latteBody(mods));
      assertApiError(r, 422, 'MODIFIER_SELECTION_INVALID');
      assert.deepEqual(r.json.details.issues, [
        { line: 0, groupId: fx.susu.groupId, reason: 'BELOW_MIN', selected: 0, min: 1 },
      ]);
    }

    // ABOVE_MAX: Extra (maxSelect 3, maxQtyPerOption 2) diberi shot×2 + caramel×2 = 4 > 3.
    const aboveMax = await order(
      a,
      latteBody([
        { optionId: fx.susu.options.fresh, qty: 1 },
        { optionId: fx.extra.options.shot, qty: 2 },
        { optionId: fx.extra.options.caramel, qty: 2 },
      ]),
    );
    assertApiError(aboveMax, 422, 'MODIFIER_SELECTION_INVALID');
    assert.deepEqual(aboveMax.json.details.issues, [
      { line: 0, groupId: fx.extra.groupId, reason: 'ABOVE_MAX', selected: 4, max: 3 },
    ]);

    // OPTION_QTY_ABOVE_MAX: Susu maxQtyPerOption=1 diberi qty 2; Extra shot maxQtyPerOption=2 diberi qty 3.
    const qtyMax = await order(
      a,
      latteBody([
        { optionId: fx.susu.options.oat, qty: 2 },
        { optionId: fx.extra.options.shot, qty: 3 },
      ]),
    );
    assertApiError(qtyMax, 422, 'MODIFIER_SELECTION_INVALID');
    assert.ok(
      qtyMax.json.details.issues.some(
        (i) =>
          i.groupId === fx.susu.groupId &&
          i.optionId === fx.susu.options.oat &&
          i.reason === 'OPTION_QTY_ABOVE_MAX' &&
          i.selected === 2 &&
          i.max === 1,
      ),
      qtyMax.text,
    );
    assert.ok(
      qtyMax.json.details.issues.some(
        (i) =>
          i.groupId === fx.extra.groupId &&
          i.optionId === fx.extra.options.shot &&
          i.reason === 'OPTION_QTY_ABOVE_MAX' &&
          i.selected === 3 &&
          i.max === 2,
      ),
      qtyMax.text,
    );

    // DUPLICATE_OPTION: tidak dihitung sebagai pilihan kedua (minSelect=2 pada Combo → DUPLICATE_OPTION + BELOW_MIN).
    const dupCombo = await order(a, {
      serviceType: 'take_away',
      lines: [
        {
          variantId: fx.combo.variantId,
          qty: 1,
          modifiers: [
            { optionId: fx.minTwo.options.p1, qty: 1 },
            { optionId: fx.minTwo.options.p1.toUpperCase(), qty: 1 }, // beda kapital → tetap terdeteksi duplikat
          ],
        },
      ],
      payment: { kind: 'cash', tendered: 100_000 },
    });
    assertApiError(dupCombo, 422, 'MODIFIER_SELECTION_INVALID');
    assert.ok(
      dupCombo.json.details.issues.some(
        (i) =>
          i.line === 0 && i.optionId === fx.minTwo.options.p1 && i.reason === 'DUPLICATE_OPTION',
      ),
      dupCombo.text,
    );
    assert.ok(
      dupCombo.json.details.issues.some(
        (i) =>
          i.line === 0 &&
          i.groupId === fx.minTwo.groupId &&
          i.reason === 'BELOW_MIN' &&
          i.selected === 1 &&
          i.min === 2,
      ),
      dupCombo.text,
    );

    // Duplikasi opsi Tenant B → OPTION_UNAVAILABLE + DUPLICATE_OPTION tanpa bocor groupId B.
    const dupForeign = await order(
      a,
      latteBody([
        { optionId: fx.susu.options.fresh, qty: 1 },
        { optionId: fx.modB.options.shotb, qty: 1 },
        { optionId: fx.modB.options.shotb.toUpperCase(), qty: 1 },
      ]),
    );
    assertApiError(dupForeign, 422, 'MODIFIER_SELECTION_INVALID');
    assert.deepEqual(dupForeign.json.details.issues, [
      { line: 0, optionId: fx.modB.options.shotb, reason: 'OPTION_UNAVAILABLE' },
      { line: 0, optionId: fx.modB.options.shotb, reason: 'DUPLICATE_OPTION' },
    ]);

    // Multi-baris & multi-grup dalam satu request → semua galat dilaporkan per line & groupId (bukan 500).
    const multi = await order(a, {
      serviceType: 'take_away',
      lines: [
        { variantId: fx.latte.variantId, qty: 1, modifiers: [] }, // line 0: BELOW_MIN Susu
        {
          variantId: fx.combo.variantId,
          qty: 1,
          modifiers: [
            { optionId: fx.minTwo.options.p1, qty: 1 },
            { optionId: fx.minTwo.options.p2, qty: 1 },
            { optionId: fx.minTwo.options.p3, qty: 1 },
          ],
        }, // line 1: ABOVE_MAX Combo
      ],
      payment: { kind: 'cash', tendered: 200_000 },
    });
    assertApiError(multi, 422, 'MODIFIER_SELECTION_INVALID');
    assert.ok(
      multi.json.details.issues.some(
        (i) => i.line === 0 && i.groupId === fx.susu.groupId && i.reason === 'BELOW_MIN',
      ),
    );
    assert.ok(
      multi.json.details.issues.some(
        (i) => i.line === 1 && i.groupId === fx.minTwo.groupId && i.reason === 'ABOVE_MAX',
      ),
    );

    // Stres batas 100 isu (4 baris × 30 opsi tak tersedia = 120 isu → dipotong rapi ke 100, bukan 500).
    const manyLines = Array.from({ length: 4 }, () => ({
      variantId: fx.teh.variantId,
      qty: 1,
      modifiers: Array.from({ length: 30 }, () => ({ optionId: uuidv7(), qty: 1 })),
    }));
    const capped = await order(a, {
      serviceType: 'take_away',
      lines: manyLines,
      payment: { kind: 'cash', tendered: 500_000 },
    });
    assertApiError(capped, 422, 'MODIFIER_SELECTION_INVALID');
    assert.equal(capped.json.details.issues.length, 100);

    assert.deepEqual(orderCounts(), before);

    // UUID huruf besar yang sah diterima & dinormalisasi huruf kecil.
    const upperOk = await order(a, {
      serviceType: 'take_away',
      lines: [
        {
          variantId: fx.latte.variantId.toUpperCase(),
          qty: 1,
          modifiers: [{ optionId: fx.susu.options.oat.toUpperCase(), qty: 1 }],
        },
      ],
      payment: { kind: 'cash', tendered: 100_000 },
    });
    assert.equal(upperOk.status, 201, upperOk.text);
    assert.equal(upperOk.json.order.lines[0].modifiers[0].optionId, fx.susu.options.oat);
  });
});

describe('Keamanan CORE_POS-007 · 5. Kuantitas negatif/nol/besar/desimal & batas array', () => {
  test('qty modifier & baris tidak valid, >50 modifier, >100 baris, optionId SQLi/non-UUID → 400 VALIDATION', async (t) => {
    if (dbGuard(t, 'kota')) return;
    ensureFixture();
    const a = await bearer(T.kota, ID.sari, PIN.sari);
    await ensureShift(a);
    const before = orderCounts();

    const badModQtys = [-1, -999, 0, 11, 999_999, 1.5, 0.5, '1', null, 2 ** 53];
    for (const qty of badModQtys) {
      const r = await order(a, latteBody([{ optionId: fx.susu.options.fresh, qty }]));
      assertApiError(r, 400, 'VALIDATION');
    }

    const badLineQtys = [-1, 0, 1000, 9_999_999, 1.5, 0.25, '2', null, 2 ** 53];
    for (const qty of badLineQtys) {
      const r = await order(
        a,
        latteBody([{ optionId: fx.susu.options.fresh, qty: 1 }], {}, { qty }),
      );
      assertApiError(r, 400, 'VALIDATION');
    }

    // optionId non-UUID / SQLi / tipe salah.
    for (const optionId of ['', 'not-a-uuid', "' OR 1=1 --", null, 12345]) {
      const r = await order(a, latteBody([{ optionId, qty: 1 }]));
      assertApiError(r, 400, 'VALIDATION');
    }

    // > 50 modifier per baris (MODIFIER_SELECTION_MAX = 50).
    const overMods = Array.from({ length: 51 }, () => ({ optionId: uuidv7(), qty: 1 }));
    assertApiError(await order(a, latteBody(overMods)), 400, 'VALIDATION');

    // > 100 baris per order.
    const overLines = Array.from({ length: 101 }, () => ({
      variantId: fx.teh.variantId,
      qty: 1,
      modifiers: [],
    }));
    assertApiError(
      await order(a, {
        serviceType: 'take_away',
        lines: overLines,
        payment: { kind: 'cash', tendered: 5_000_000 },
      }),
      400,
      'VALIDATION',
    );

    // Prototype pollution di dalam modifiers[].
    const protoBody =
      `{"serviceType":"take_away","lines":[{"variantId":"${fx.latte.variantId}","qty":1,` +
      `"modifiers":[{"optionId":"${fx.susu.options.fresh}","qty":1,"__proto__":{"priceDelta":0}}]}],` +
      '"payment":{"kind":"cash","tendered":100000}}';
    assertApiError(await order(a, protoBody), 400, 'VALIDATION');

    assert.deepEqual(orderCounts(), before);
  });
});

describe('Keamanan CORE_POS-007 · 6. Overflow Rupiah bigint & batas uang', () => {
  test('overflow wire & server (effectiveUnitPrice, gross, SC+PB1, multi-baris, total 0) → 400; batas valid >int32 → 201', async (t) => {
    if (dbGuard(t, 'kota')) return;
    ensureFixture();
    const a = await bearer(T.kota, ID.sari, PIN.sari);
    await ensureShift(a);
    const before = orderCounts();

    // Wire overflow pada expectedTotal & tendered.
    for (const bad of [-1, 1.5, '100000', RUPIAH_MAX + 1, Number.MAX_SAFE_INTEGER, 2 ** 53]) {
      assertApiError(
        await order(
          a,
          latteBody([{ optionId: fx.susu.options.fresh, qty: 1 }], { expectedTotal: bad }),
        ),
        400,
        'VALIDATION',
      );
      assertApiError(
        await order(
          a,
          latteBody([{ optionId: fx.susu.options.fresh, qty: 1 }], {}, { tendered: bad }),
        ),
        400,
        'VALIDATION',
      );
    }

    // 1) effectiveUnitPrice = RUPIAH_MAX + 10 × RUPIAH_MAX > RUPIAH_MAX → 400 (bukan 500).
    assertApiError(
      await order(a, {
        serviceType: 'take_away',
        lines: [
          {
            variantId: fx.bigMax.variantId,
            qty: 1,
            modifiers: [{ optionId: fx.bigMaxGrp.options.maxopt, qty: 10 }],
          },
        ],
        payment: { kind: 'cash', tendered: RUPIAH_MAX },
      }),
      400,
      'VALIDATION',
    );

    // 2) gross = (1.5B + 1B) × 999 = 2.4975T > RUPIAH_MAX → 400.
    assertApiError(
      await order(a, {
        serviceType: 'take_away',
        lines: [
          {
            variantId: fx.bigQty.variantId,
            qty: 999,
            modifiers: [{ optionId: fx.bigQtyGrp.options.bopt, qty: 1 }],
          },
        ],
        payment: { kind: 'cash', tendered: RUPIAH_MAX },
      }),
      400,
      'VALIDATION',
    );

    // 3) gross = 950B (<= RUPIAH_MAX) namun setelah SC 5% + PB1 10% → 1.09725T > RUPIAH_MAX → 400.
    assertApiError(
      await order(a, {
        serviceType: 'take_away',
        lines: [
          {
            variantId: fx.bigTax.variantId,
            qty: 1,
            modifiers: [{ optionId: fx.bigTaxGrp.options.t450, qty: 1 }],
          },
        ],
        payment: { kind: 'cash', tendered: RUPIAH_MAX },
      }),
      400,
      'VALIDATION',
    );

    // 4) Multi-baris: 3 × 500B = 1.5T > RUPIAH_MAX → 400.
    assertApiError(
      await order(a, {
        serviceType: 'take_away',
        lines: [
          { variantId: fx.bigTax.variantId, qty: 1, modifiers: [] },
          { variantId: fx.bigTax.variantId, qty: 1, modifiers: [] },
          { variantId: fx.bigTax.variantId, qty: 1, modifiers: [] },
        ],
        payment: { kind: 'cash', tendered: RUPIAH_MAX },
      }),
      400,
      'VALIDATION',
    );

    // 5) Total 0 (basePrice=0 + priceDelta=0, dan Rp100 dibulatkan turun 500 → 0) → 400 (bukan 500 CHECK DB).
    assertApiError(
      await order(a, {
        serviceType: 'take_away',
        lines: [
          {
            variantId: fx.zeroProd.variantId,
            qty: 1,
            modifiers: [{ optionId: fx.zeroGrp.options.free, qty: 1 }],
          },
        ],
        payment: { kind: 'cash', tendered: 1_000 },
      }),
      400,
      'VALIDATION',
    );
    assertApiError(
      await order(a, {
        serviceType: 'take_away',
        lines: [{ variantId: fx.roundZeroProd.variantId, qty: 1, modifiers: [] }],
        payment: { kind: 'cash', tendered: 1_000 },
      }),
      400,
      'VALIDATION',
    );

    assert.deepEqual(orderCounts(), before);

    // 6) Batas valid > int32 (500B + 300B = 800B; SC 5% = 40B; PB1 10% = 84B; grandTotal = 924B <= RUPIAH_MAX).
    const bigOk = await order(a, {
      serviceType: 'take_away',
      lines: [
        {
          variantId: fx.bigTax.variantId,
          qty: 1,
          modifiers: [{ optionId: fx.bigTaxGrp.options.t300, qty: 1 }],
        },
      ],
      expectedTotal: 924_000_000_000,
      payment: { kind: 'cash', tendered: 924_000_000_000 },
    });
    assert.equal(bigOk.status, 201, bigOk.text);
    assert.equal(bigOk.json.order.lines[0].modifiersTotal, 300_000_000_000);
    assert.equal(bigOk.json.order.totals.grandTotal, 924_000_000_000);
    assert.equal(bigOk.json.order.payment.change, 0);
  });
});

describe('Keamanan CORE_POS-007 · 7. Idempotensi (replay, tampering payload, rollback, lintas tenant, race)', () => {
  test('replay identik (+ huruf besar), payload/modifier beda → 422, gagal rollback, lintas tenant & paralel aman', async (t) => {
    if (dbGuard(t, 'kota', 'sinar')) return;
    ensureFixture();
    const a = await bearer(T.kota, ID.sari, PIN.sari);
    const b = await bearer(T.sinar, ID.dewi, PIN.dewi);
    await ensureShift(a);
    await ensureShift(b);

    // 1) Galat (400/422/409) tidak menulis rekaman idempotensi → kunci sama boleh dipakai untuk body sah berikutnya.
    const retryKey = uuidv7();
    assertApiError(await order(a, latteBody([]), retryKey), 422, 'MODIFIER_SELECTION_INVALID');
    assertApiError(
      await order(
        a,
        latteBody([{ optionId: fx.susu.options.oat, qty: 1 }], { expectedTotal: 1 }),
        retryKey,
      ),
      409,
      'PRICE_CHANGED',
    );
    const body1 = latteBody(
      [
        { optionId: fx.susu.options.oat, qty: 1 },
        { optionId: fx.extra.options.shot, qty: 2 },
      ],
      { expectedTotal: 133_500 },
    );
    const first = await order(a, body1, retryKey);
    assert.equal(first.status, 201, first.text);
    assert.equal(first.headers.get('idempotent-replayed'), null);
    const afterFirst = orderCounts();

    // 2) Replay kunci sama (termasuk huruf besar + urutan kunci JSON berbeda) → 201 byte-identik + Idempotent-Replayed.
    const reorderedBody = {
      payment: { tendered: 150_000, kind: 'cash' },
      expectedTotal: 133_500,
      lines: [
        {
          modifiers: [
            { qty: 1, optionId: fx.susu.options.oat },
            { qty: 2, optionId: fx.extra.options.shot },
          ],
          qty: 2,
          variantId: fx.latte.variantId,
        },
      ],
      serviceType: 'take_away',
    };
    const rep1 = await order(a, reorderedBody, retryKey);
    assert.equal(rep1.status, 201, rep1.text);
    assert.equal(rep1.headers.get('idempotent-replayed'), 'true');
    assert.equal(rep1.text, first.text);

    const repUpper = await order(a, body1, retryKey.toUpperCase());
    assert.equal(repUpper.status, 201, repUpper.text);
    assert.equal(repUpper.headers.get('idempotent-replayed'), 'true');
    assert.equal(repUpper.text, first.text);
    assert.deepEqual(orderCounts(), afterFirst);

    // 3) Kunci sama + payload beda (opsi beda, qty modifier beda, urutan array modifier beda, label beda, expectedTotal beda) → 422.
    const mutations = [
      latteBody(
        [
          { optionId: fx.susu.options.fresh, qty: 1 },
          { optionId: fx.extra.options.shot, qty: 2 },
        ],
        { expectedTotal: 133_500 },
      ),
      latteBody(
        [
          { optionId: fx.susu.options.oat, qty: 1 },
          { optionId: fx.extra.options.shot, qty: 1 },
        ],
        { expectedTotal: 133_500 },
      ),
      latteBody(
        [
          { optionId: fx.extra.options.shot, qty: 2 },
          { optionId: fx.susu.options.oat, qty: 1 },
        ],
        { expectedTotal: 133_500 },
      ),
      latteBody(
        [
          { optionId: fx.susu.options.oat, qty: 1 },
          { optionId: fx.extra.options.shot, qty: 2 },
        ],
        { expectedTotal: 133_500, label: 'Meja 9' },
      ),
      latteBody(
        [
          { optionId: fx.susu.options.oat, qty: 1 },
          { optionId: fx.extra.options.shot, qty: 2 },
        ],
        { expectedTotal: 133_000 },
      ),
    ];
    for (const mut of mutations) {
      assertApiError(await order(a, mut, retryKey), 422, 'IDEMPOTENCY_KEY_REUSED');
    }
    assertApiError(
      await order(a, mutations[0], retryKey.toUpperCase()),
      422,
      'IDEMPOTENCY_KEY_REUSED',
    );
    assert.deepEqual(orderCounts(), afterFirst);

    // 4) Isolasi lintas tenant: Tenant B memakai Idempotency-Key yang persis sama → 201 baru untuk B (bukan replay A).
    const crossKey = await order(
      b,
      {
        serviceType: 'take_away',
        lines: [
          {
            variantId: fx.amerB.variantId,
            qty: 1,
            modifiers: [{ optionId: fx.modB.options.shotb, qty: 1 }],
          },
        ],
        expectedTotal: 33_000,
        payment: { kind: 'cash', tendered: 50_000 },
      },
      retryKey,
    );
    assert.equal(crossKey.status, 201, crossKey.text);
    assert.equal(crossKey.headers.get('idempotent-replayed'), null);
    assert.notEqual(crossKey.json.order.id, first.json.order.id);

    // 5) Balapan 2 request paralel berkunci sama → keduanya 201 (1 baru + 1 replay), tepat 1 order & 2 baris modifier.
    const raceKey = uuidv7();
    const beforeRace = orderCounts();
    const [r1, r2] = await Promise.all([order(a, body1, raceKey), order(a, body1, raceKey)]);
    assert.equal(r1.status, 201, r1.text);
    assert.equal(r2.status, 201, r2.text);
    assert.equal(r1.json.order.id, r2.json.order.id);
    const replayedFlags = [
      r1.headers.get('idempotent-replayed'),
      r2.headers.get('idempotent-replayed'),
    ];
    assert.equal(replayedFlags.filter((v) => v === 'true').length, 1);
    assert.equal(replayedFlags.filter((v) => v === null).length, 1);
    const afterRace = orderCounts();
    assert.equal(afterRace[0] - beforeRace[0], 1, 'harus tepat 1 order baru');
    assert.equal(afterRace[2] - beforeRace[2], 2, 'harus tepat 2 baris order_line_modifier');
  });
});

describe('Keamanan CORE_POS-007 · 8. Harga basi (katalog & pajak berubah antara keranjang & bayar)', () => {
  test('ubah harga/arsip modifier via CSV & ubah pajak via HTTP → 409 PRICE_CHANGED / 422; refetch → 201', async (t) => {
    if (dbGuard(t, 'kota', 'sinar')) return;
    ensureFixture();
    const a = await bearer(T.kota, ID.sari, PIN.sari);
    const b = await bearer(T.sinar, ID.dewi, PIN.dewi);
    const bo = await ownerBoAuth();
    await ensureShift(a);

    const catA1 = await call('GET', '/pos/catalog', { auth: a });
    const catB1 = await call('GET', '/pos/catalog', { auth: b });
    assert.equal(catA1.status, 200, catA1.text);
    const verA1 = catA1.json.catalogVersion;
    const verB1 = catB1.json.catalogVersion;
    const taxVer1 = catA1.json.taxSettings.version;

    // 1 × (38.000 + 8.000) = 46.000; SC 5% = 2.300; PB1 10% = 4.830; total = 53.130; bulat −130 → 53.000.
    const makeStaleBody = (expectedTotal, tendered = 100_000) => ({
      serviceType: 'take_away',
      lines: [
        {
          variantId: fx.staleProd.variantId,
          qty: 1,
          modifiers: [{ optionId: fx.staleGrp.options.s_oat, qty: 1 }],
        },
      ],
      expectedTotal,
      payment: { kind: 'cash', tendered },
    });

    // Order awal menyimpan snapshot sebelum mutasi (juga dipakai di uji snapshot #9).
    const snapKey = uuidv7();
    const initOrder = await order(a, makeStaleBody(53_000), snapKey);
    assert.equal(initOrder.status, 201, initOrder.text);
    const initOrderId = initOrder.json.order.id;

    // Backoffice menaikkan harga Stale Oat dari 8.000 → 10.000 via POST /catalog/import/modifier (menaikkan catalogVersion).
    const csvPriceUp = [
      'group_code,group_name,min_select,max_select,max_qty_per_option,group_sort,option_code,option_name,price_delta,is_default,option_sort,status',
      `${fx.staleGrpCode},Stale Susu Baru,1,1,1,1,s_oat,Stale Oat Baru,10000,false,2,active`,
    ].join('\r\n');
    const imp1 = await call('POST', '/catalog/import/modifier', {
      auth: bo,
      headers: { 'content-type': 'text/csv; charset=utf-8' },
      body: csvPriceUp,
    });
    assert.equal(imp1.status, 200, imp1.text);

    // 1 × (38.000 + 10.000) = 48.000; SC 5% = 2.400; PB1 10% = 5.040; total = 55.440; bulat −440 → 55.000.
    const beforeStale = orderCounts();
    for (const tendered of [100_000, 1_000]) {
      const r = await order(a, makeStaleBody(53_000, tendered));
      assertApiError(r, 409, 'PRICE_CHANGED');
      assert.equal(r.json.details.payable, 55_000);
      assert.equal(r.json.details.catalogVersion, verA1 + 1);
      assert.equal(r.json.details.taxSettingsVersion, taxVer1);
    }
    assert.deepEqual(orderCounts(), beforeStale);

    // catalogVersion tenant B tidak ikut naik.
    const catB2 = await call('GET', '/pos/catalog', { auth: b });
    assert.equal(catB2.json.catalogVersion, verB1);

    // Ubah setelan pajak outlet A·SNP via PUT /outlets/:outletId/tax-settings (SC 5% → 10%).
    const curTax = catA1.json.taxSettings;
    created.taxRestores.push(
      `delete from pos.tax_settings_history
        where outlet_id = ${lit(ID.outletA)} and version >= ${String(curTax.version)};
       update pos.outlet_tax_settings
          set price_includes_tax = ${String(curTax.priceIncludesTax)},
              tax_bp = ${String(curTax.taxBp)},
              sc_bp = ${String(curTax.scBp)},
              sc_base = ${lit(curTax.scBase)},
              tax_on_service_charge = ${String(curTax.taxOnServiceCharge)},
              cash_rounding_mode = ${lit(curTax.cashRoundingMode)},
              cash_rounding_unit = ${String(curTax.cashRoundingUnit)},
              version = ${String(curTax.version)}
        where outlet_id = ${lit(ID.outletA)}`,
    );
    const putTax = await call('PUT', `/outlets/${ID.outletA}/tax-settings`, {
      auth: bo,
      body: {
        settings: {
          priceIncludesTax: curTax.priceIncludesTax,
          taxBp: curTax.taxBp,
          scBp: 1000, // 10%
          scBase: curTax.scBase,
          taxOnServiceCharge: curTax.taxOnServiceCharge,
          cashRoundingMode: curTax.cashRoundingMode,
          cashRoundingUnit: curTax.cashRoundingUnit,
        },
        version: curTax.version,
      },
    });
    assert.equal(putTax.status, 200, putTax.text);
    const taxVer2 = putTax.json.version;
    assert.equal(taxVer2, taxVer1 + 1);

    // 48.000; SC 10% = 4.800; PB1 10% × 52.800 = 5.280; total = 58.080; bulat −80 → 58.000.
    const rTaxStale = await order(a, makeStaleBody(55_000));
    assertApiError(rTaxStale, 409, 'PRICE_CHANGED');
    assert.equal(rTaxStale.json.details.payable, 58_000);
    assert.equal(rTaxStale.json.details.catalogVersion, verA1 + 1);
    assert.equal(rTaxStale.json.details.taxSettingsVersion, taxVer2);

    // Refetch katalog & kirim ulang dengan expectedTotal baru + Idempotency-Key baru → 201.
    const catA2 = await call('GET', '/pos/catalog', { auth: a });
    assert.equal(catA2.json.catalogVersion, verA1 + 1);
    assert.equal(catA2.json.taxSettings.version, taxVer2);
    const okRefreshed = await order(a, makeStaleBody(58_000));
    assert.equal(okRefreshed.status, 201, okRefreshed.text);
    assert.equal(okRefreshed.json.order.totals.grandTotal, 58_000);

    // Arsipkan opsi Stale Oat via POST /catalog/import/modifier → order baru ditolak 422 OPTION_UNAVAILABLE.
    const csvArchive = [
      'group_code,group_name,min_select,max_select,max_qty_per_option,group_sort,option_code,option_name,price_delta,is_default,option_sort,status',
      `${fx.staleGrpCode},Stale Susu Baru,1,1,1,1,s_oat,Stale Oat Baru,10000,false,2,archived`,
    ].join('\r\n');
    const imp2 = await call('POST', '/catalog/import/modifier', {
      auth: bo,
      headers: { 'content-type': 'text/csv; charset=utf-8' },
      body: csvArchive,
    });
    assert.equal(imp2.status, 200, imp2.text);
    const afterArch = await order(a, makeStaleBody(58_000));
    assertApiError(afterArch, 422, 'MODIFIER_SELECTION_INVALID');
    assert.deepEqual(afterArch.json.details.issues, [
      { line: 0, optionId: fx.staleGrp.options.s_oat, reason: 'OPTION_UNAVAILABLE' },
      { line: 0, groupId: fx.staleGrp.groupId, reason: 'BELOW_MIN', selected: 0, min: 1 },
    ]);

    // Pulihkan setelan pajak A·SNP segera agar test berikutnya memakai nilai seed.
    q(created.taxRestores.pop());

    // 9. Audit & snapshot permanen: order awal tetap menyimpan nama & harga lama (Stale Susu / Stale Oat / 8000).
    const [modSnap] = q(
      `select m.group_name_snapshot, m.option_name_snapshot, m.price_delta, m.qty_per_unit,
              l.unit_price, l.modifiers_total, l.gross_amount
         from pos.order_line_modifier m
         join pos.order_line l on l.id = m.order_line_id
        where l.order_id = ${lit(initOrderId)}`,
    );
    assert.deepEqual(modSnap, ['Stale Susu', 'Stale Oat', '8000', '1', '38000', '8000', '46000']);

    // Outbox OrderSubmitted memuat rincian modifier sesuai snapshot & OrderPaid sesuai grandTotal.
    const outboxSubmitted = JSON.parse(
      q1(
        `select payload::text from platform.outbox_event
          where type = 'OrderSubmitted' and payload->>'orderId' = ${lit(initOrderId)}`,
      ),
    );
    assert.deepEqual(outboxSubmitted.lines[0].modifiers, [
      {
        optionId: fx.staleGrp.options.s_oat,
        groupName: 'Stale Susu',
        optionName: 'Stale Oat',
        qty: 1,
      },
    ]);
    const outboxPaid = JSON.parse(
      q1(
        `select payload::text from platform.outbox_event
          where type = 'OrderPaid' and payload->>'orderId' = ${lit(initOrderId)}`,
      ),
    );
    assert.equal(outboxPaid.grandTotal, 53_000);

    // Replay kunci order awal tetap mengembalikan snapshot harga lama byte-identik.
    const replayOld = await order(a, makeStaleBody(53_000), snapKey);
    assert.equal(replayOld.status, 201, replayOld.text);
    assert.equal(replayOld.headers.get('idempotent-replayed'), 'true');
    assert.equal(replayOld.text, initOrder.text);
  });
});

describe('Keamanan CORE_POS-007 · 9. RLS langsung role `app`, imutabilitas, FK komposit, & CHECK/UNIQUE DB', () => {
  test('role app NOBYPASSRLS, FORCE RLS aktif, isolasi A↔B, append-only, FK 3-kolom, CHECK & UNIQUE ditegakkan', async (t) => {
    if (appDbGuard(t, 'kota', 'sinar')) return;
    ensureFixture();
    const a = await bearer(T.kota, ID.sari, PIN.sari);
    const b = await bearer(T.sinar, ID.dewi, PIN.dewi);
    await ensureShift(a);
    await ensureShift(b);

    // Pastikan kedua tenant punya minimal 1 baris di pos.order_line_modifier.
    const oa = await order(
      a,
      latteBody([{ optionId: fx.susu.options.oat, qty: 1 }], {}, { qty: 1 }),
    );
    assert.equal(oa.status, 201, oa.text);
    const ob = await order(b, {
      serviceType: 'take_away',
      lines: [
        {
          variantId: fx.amerB.variantId,
          qty: 1,
          modifiers: [{ optionId: fx.modB.options.shotb, qty: 1 }],
        },
      ],
      payment: { kind: 'cash', tendered: 50_000 },
    });
    assert.equal(ob.status, 201, ob.text);

    const lineIdA = q1(`select id from pos.order_line where order_id = ${lit(oa.json.order.id)}`);
    const lineIdB = q1(`select id from pos.order_line where order_id = ${lit(ob.json.order.id)}`);
    assert.ok(lineIdA && lineIdB);

    // 1) Verifikasi role `app` bukan superuser & NOBYPASSRLS; tabel memakai RLS + FORCE RLS; hak minimal per role.
    const [roleFlags] = q(
      "select rolsuper, rolbypassrls from pg_roles where rolname = 'app'",
      APP_DB,
    );
    assert.deepEqual(roleFlags, ['f', 'f']);
    const [rlsFlags] = q(
      `select c.relrowsecurity, c.relforcerowsecurity
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'pos' and c.relname = 'order_line_modifier'`,
      APP_DB,
    );
    assert.deepEqual(rlsFlags, ['t', 't']);
    const privs = q(
      `select r,
              has_table_privilege(r, 'pos.order_line_modifier', 'SELECT'),
              has_table_privilege(r, 'pos.order_line_modifier', 'INSERT'),
              has_table_privilege(r, 'pos.order_line_modifier', 'UPDATE'),
              has_table_privilege(r, 'pos.order_line_modifier', 'DELETE'),
              has_table_privilege(r, 'pos.order_line_modifier', 'TRUNCATE')
         from unnest(array['app', 'sys_relay', 'sys_boss', 'public']) as r`,
    );
    assert.deepEqual(privs, [
      ['app', 't', 't', 'f', 'f', 'f'],
      ['sys_relay', 'f', 'f', 'f', 'f', 'f'],
      ['sys_boss', 'f', 'f', 'f', 'f', 'f'],
      ['public', 'f', 'f', 'f', 'f', 'f'],
    ]);

    // 2) Tanpa app.tenant_id maupun dengan ZERO_UUID → 0 baris di tabel modifier/order/katalog.
    const countAsTenant = (tenantId, tbl, whereSql = '') =>
      q(
        `begin; select set_config('app.tenant_id', ${lit(tenantId)}, true);
         select count(*) from ${tbl}${whereSql ? ` where ${whereSql}` : ''}; commit;`,
        APP_DB,
      ).at(-1)?.[0];

    for (const tbl of [
      'pos.order_line_modifier',
      'pos.order_line',
      'pos."order"',
      'catalog.modifier_group',
      'catalog.modifier_option',
      'catalog.catalog_version',
    ]) {
      assert.equal(q1(`select count(*) from ${tbl}`, APP_DB), '0', `${tbl} tanpa tenant_id`);
      assert.equal(countAsTenant(ZERO_UUID, tbl), '0', `${tbl} ZERO_UUID`);
    }

    // 3) Isolasi baca A ↔ B pada pos.order_line_modifier (dan baca milik sendiri > 0).
    assert.equal(
      countAsTenant(ID.tenantB, 'pos.order_line_modifier', `tenant_id = ${lit(ID.tenantA)}`),
      '0',
    );
    assert.equal(
      countAsTenant(ID.tenantA, 'pos.order_line_modifier', `tenant_id = ${lit(ID.tenantB)}`),
      '0',
    );
    assert.ok(Number(countAsTenant(ID.tenantA, 'pos.order_line_modifier')) >= 1);
    assert.ok(Number(countAsTenant(ID.tenantB, 'pos.order_line_modifier')) >= 1);

    // 4) INSERT lintas tenant ditolak WITH CHECK RLS; INSERT lintas outlet ditolak FK komposit 3-kolom.
    const errCrossTenant = qErr(
      `begin; select set_config('app.tenant_id', ${lit(ID.tenantB)}, true);
       insert into pos.order_line_modifier
         (id, tenant_id, outlet_id, order_line_id, modifier_option_id, modifier_group_id,
          group_name_snapshot, option_name_snapshot, price_delta, qty_per_unit)
       values (${lit(uuidv7())}, ${lit(ID.tenantA)}, ${lit(ID.outletA)}, ${lit(lineIdA)},
               ${lit(fx.susu.options.fresh)}, ${lit(fx.susu.groupId)}, 'S', 'F', 0, 1);
       commit;`,
      APP_DB,
    );
    assert.ok(errCrossTenant && /row-level security/i.test(errCrossTenant), String(errCrossTenant));

    const errCrossOutlet = qErr(
      `begin; select set_config('app.tenant_id', ${lit(ID.tenantA)}, true);
       insert into pos.order_line_modifier
         (id, tenant_id, outlet_id, order_line_id, modifier_option_id, modifier_group_id,
          group_name_snapshot, option_name_snapshot, price_delta, qty_per_unit)
       values (${lit(uuidv7())}, ${lit(ID.tenantA)}, ${lit(ID.outletAKmg)}, ${lit(lineIdA)},
               ${lit(fx.extra.options.shot)}, ${lit(fx.extra.groupId)}, 'E', 'S', 6000, 1);
       commit;`,
      APP_DB,
    );
    assert.ok(
      errCrossOutlet && /order_line_modifier_line_fk|foreign key/i.test(errCrossOutlet),
      String(errCrossOutlet),
    );

    // 5) Append-only: UPDATE, DELETE, TRUNCATE ditolak `permission denied` sebagai `app`.
    for (const sql of [
      `begin; select set_config('app.tenant_id', ${lit(ID.tenantA)}, true); update pos.order_line_modifier set price_delta = 0; commit;`,
      `begin; select set_config('app.tenant_id', ${lit(ID.tenantA)}, true); delete from pos.order_line_modifier; commit;`,
      'truncate table pos.order_line_modifier;',
    ]) {
      const e = qErr(sql, APP_DB);
      assert.ok(e && /permission denied/i.test(e), `harus permission denied: ${String(e)}`);
    }

    // 6) CHECK (price_delta >= 0, qty_per_unit 1..10) & UNIQUE (tenant_id, order_line_id, modifier_option_id).
    for (const [delta, qty, pat] of [
      [-1, 1, /order_line_modifier_ck/i],
      [0, 0, /order_line_modifier_ck/i],
      [0, 11, /order_line_modifier_ck/i],
    ]) {
      const e = qErr(
        `begin; select set_config('app.tenant_id', ${lit(ID.tenantA)}, true);
         insert into pos.order_line_modifier
           (id, tenant_id, outlet_id, order_line_id, modifier_option_id, modifier_group_id,
            group_name_snapshot, option_name_snapshot, price_delta, qty_per_unit)
         values (${lit(uuidv7())}, ${lit(ID.tenantA)}, ${lit(ID.outletA)}, ${lit(lineIdA)},
                 ${lit(uuidv7())}, ${lit(fx.extra.groupId)}, 'E', 'X', ${String(delta)}, ${String(qty)});
         commit;`,
        APP_DB,
      );
      assert.ok(e && pat.test(e), `CHECK harus menolak (${delta}, ${qty}): ${String(e)}`);
    }

    const errDupDb = qErr(
      `begin; select set_config('app.tenant_id', ${lit(ID.tenantA)}, true);
       insert into pos.order_line_modifier
         (id, tenant_id, outlet_id, order_line_id, modifier_option_id, modifier_group_id,
          group_name_snapshot, option_name_snapshot, price_delta, qty_per_unit)
       values (${lit(uuidv7())}, ${lit(ID.tenantA)}, ${lit(ID.outletA)}, ${lit(lineIdA)},
               ${lit(fx.susu.options.oat)}, ${lit(fx.susu.groupId)}, 'Susu', 'Oat Milk', 8000, 1);
       commit;`,
      APP_DB,
    );
    assert.ok(
      errDupDb && /order_line_modifier_option_uq|duplicate key/i.test(errDupDb),
      String(errDupDb),
    );
  });
});

describe('Keamanan CORE_POS-007 · 10. Karakter kontrol (singleLineText), header keamanan, & kebersihan log', () => {
  test('NUL/ESC-POS/C0/C1/LS/PS pada label order & nama modifier CSV ditolak 4xx; header keamanan & log bersih', async (t) => {
    if (dbGuard(t, 'kota')) return;
    ensureFixture();
    const a = await bearer(T.kota, ID.sari, PIN.sari);
    const bo = await ownerBoAuth();
    await ensureShift(a);
    const before = orderCounts();

    const controlLabels = [
      'Meja\u00001', // NUL byte
      '\x1bp\x01\x19\xfaMeja 1', // ESC/POS pulse cash drawer
      '\x1dV\x01Meja 2', // GS V paper cut
      '\x1b@Meja 3', // ESC @ reset printer
      'Meja\x07Bell', // BEL C0
      'Meja\x08BS', // BS C0
      'Meja\tTab', // TAB C0
      'Meja\nBaris2', // LF
      'Meja\rCR', // CR
      'Meja\x1fUS', // US C0
      'Meja\x7fDEL', // DEL
      'Meja\u0085NEL', // C1 NEL
      'Meja\u009bCSI', // C1 CSI
      'Meja\u2028LS', // Line Separator
      'Meja\u2029PS', // Paragraph Separator
      '   ', // kosong setelah trim
      'A'.repeat(41), // melebihi batas 40 karakter
    ];

    for (const label of controlLabels) {
      const r = await order(
        a,
        latteBody([{ optionId: fx.susu.options.fresh, qty: 1 }], { label }, { qty: 1 }),
      );
      assertApiError(r, 400, 'VALIDATION');
    }
    assert.deepEqual(orderCounts(), before);

    // Label sah (di-trim + batas tepat 40 kar) & payload HTML tersimpan aman dengan header keamanan JSON.
    const trimmed = await order(
      a,
      latteBody([{ optionId: fx.susu.options.fresh, qty: 1 }], { label: '  Meja 7  ' }, { qty: 1 }),
    );
    assert.equal(trimmed.status, 201, trimmed.text);
    assert.equal(trimmed.json.order.label, 'Meja 7');

    const htmlLabel = await order(
      a,
      latteBody(
        [{ optionId: fx.susu.options.fresh, qty: 1 }],
        { label: '<script>alert(1)</script>' },
        { qty: 1 },
      ),
    );
    assert.equal(htmlLabel.status, 201, htmlLabel.text);
    assert.equal(htmlLabel.headers.get('content-type')?.split(';')[0], 'application/json');
    assert.equal(htmlLabel.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(htmlLabel.headers.get('x-frame-options'), 'DENY');
    assert.equal(
      htmlLabel.headers.get('content-security-policy'),
      "default-src 'none'; frame-ancestors 'none'",
    );
    assert.equal(htmlLabel.headers.get('cache-control'), 'no-store');

    // CSV impor modifier dengan karakter kontrol (NUL/ESC-POS/C1/LS) ditolak (tidak bisa menyusup ke snapshot nota).
    for (const badName of ['Opsi\u0000Nul', '\x1b@OpsiEsc', 'Opsi\u009bCsi', 'Opsi\u2028Ls']) {
      const csv = [
        'group_code,group_name,min_select,max_select,max_qty_per_option,group_sort,option_code,option_name,price_delta,is_default,option_sort,status',
        `qa_ctrl_${randTag()},Grup Ctrl,0,1,1,1,opt_c,${badName},1000,false,1,active`,
      ].join('\r\n');
      const r = await call('POST', '/catalog/import/modifier', {
        auth: bo,
        headers: { 'content-type': 'text/csv; charset=utf-8' },
        body: csv,
      });
      assert.ok(
        r.status === 400 || r.status === 422,
        `CSV kontrol harus 4xx, bukan ${r.status}: ${r.text}`,
      );
    }

    // Jika log API disediakan, pastikan 0 byte NUL/ESC dan 0 stack 500 tak tertangani.
    if (process.env.E2E_API_LOG) {
      const log = readFileSync(process.env.E2E_API_LOG, 'utf8');
      assert.ok(!log.includes('\u0000'), 'log API memuat byte NUL');
      assert.ok(
        !log.includes('ApiException gagal di-encode'),
        'log API memuat galat encode ApiException',
      );
    }
  });
});
