import { OutletTaxSettingsSchema, PaymentMethodKindSchema } from '@seduhin/contracts';
import type { OutletTaxSettings } from '@seduhin/contracts';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgSchema,
  text,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

import {
  at,
  idColumn,
  qty,
  rupiah,
  tenantIdColumn,
  timestamps,
} from '../../../platform/db/columns.js';

// Schema `pos` (ERD §3 core-pos, §4). Level outlet: `outlet_id` + ID modul lain (device, user, shift,
// variant) disimpan tanpa FK. order/order_line/payment: `app` tanpa DELETE, koreksi lewat status.
export const posSchema = pgSchema('pos');

// Nilai enum sc_base/cash_rounding_mode/payment_method_kind diambil dari kontrak (satu sumber).
// Zod mengetik `.options` sebagai array biasa; pgEnum butuh tuple tidak kosong.
function enumValues<T extends string>(options: readonly T[]): [T, ...T[]] {
  const [first, ...rest] = options;
  if (first === undefined) throw new Error('enum kontrak kosong');
  return [first, ...rest];
}
const taxShape = OutletTaxSettingsSchema.shape;
export const scBase = posSchema.enum('sc_base', enumValues(taxShape.scBase.options));
export const cashRoundingMode = posSchema.enum(
  'cash_rounding_mode',
  enumValues(taxShape.cashRoundingMode.options),
);
export const paymentMethodKind = posSchema.enum(
  'payment_method_kind',
  enumValues(PaymentMethodKindSchema.options),
);
export const paymentProvider = posSchema.enum('payment_provider', ['manual', 'midtrans']);
export const orderChannel = posSchema.enum('order_channel', ['pos', 'table', 'qr', 'aggregator']);
export const serviceType = posSchema.enum('service_type', ['dine_in', 'take_away', 'delivery']);
export const orderStatus = posSchema.enum('order_status', [
  'pending_acceptance',
  'open',
  'paid',
  'rejected',
  'voided',
]);
export const fulfillmentStatus = posSchema.enum('fulfillment_status', [
  'pending',
  'ready',
  'served',
]);
export const refundStatus = posSchema.enum('refund_status', ['none', 'partial', 'full']);
export const orderFlag = posSchema.enum('order_flag', [
  'price_mismatch',
  'shift_closed',
  'shift_overlap',
  'device_revoked',
  'receipt_no_conflict',
  'late_sync',
]);
export const orderLineStatus = posSchema.enum('order_line_status', ['active', 'voided']);
export const paymentStatus = posSchema.enum('payment_status', [
  'pending',
  'succeeded',
  'failed',
  'expired',
  'cancelled',
]);

const taxColumns = () => ({
  priceIncludesTax: boolean('price_includes_tax').notNull(),
  taxBp: integer('tax_bp').notNull(),
  scBp: integer('sc_bp').notNull(),
  scBase: scBase('sc_base').notNull(),
  taxOnServiceCharge: boolean('tax_on_service_charge').notNull(),
  cashRoundingMode: cashRoundingMode('cash_rounding_mode').notNull(),
  cashRoundingUnit: integer('cash_rounding_unit').notNull(),
});
const taxChecks = (t: { taxBp: unknown; scBp: unknown; cashRoundingUnit: unknown }, name: string) =>
  check(
    `${name}_tax_ck`,
    sql`${t.taxBp} between 0 and 1000 and ${t.scBp} between 0 and 10000 and ${t.cashRoundingUnit} in (100, 500, 1000)`,
  );

/** Satu per outlet; default = DEFAULT_OUTLET_TAX_SETTINGS (ERD §5). `version` naik setiap ubah (audit). */
export const outletTaxSettings = posSchema.table(
  'outlet_tax_settings',
  {
    id: idColumn(),
    tenantId: tenantIdColumn(),
    outletId: uuid('outlet_id').notNull(),
    priceIncludesTax: boolean('price_includes_tax').notNull().default(false),
    taxBp: integer('tax_bp').notNull().default(1000),
    scBp: integer('sc_bp').notNull().default(0),
    scBase: scBase('sc_base').notNull().default('after_discount'),
    taxOnServiceCharge: boolean('tax_on_service_charge').notNull().default(true),
    cashRoundingMode: cashRoundingMode('cash_rounding_mode').notNull().default('none'),
    cashRoundingUnit: integer('cash_rounding_unit').notNull().default(100),
    version: integer('version').notNull().default(1),
    ...timestamps(),
  },
  (t) => [
    unique('outlet_tax_settings_outlet_uq').on(t.tenantId, t.outletId),
    taxChecks(t, 'outlet_tax_settings'),
    check('outlet_tax_settings_version_ck', sql`${t.version} >= 1`),
  ],
);

/**
 * Riwayat setelan pajak (ERD §3, ADR-003 Am. 1): versi yang DIGANTIKAN, ditulis di transaksi PUT yang menaikkan
 * `outlet_tax_settings.version` (CORE_POS-005). Append-only: `app` SELECT/INSERT saja, tanpa `updated_at`.
 */
export const taxSettingsHistory = posSchema.table(
  'tax_settings_history',
  {
    id: idColumn(),
    tenantId: tenantIdColumn(),
    outletId: uuid('outlet_id').notNull(),
    version: integer('version').notNull(),
    /** Salinan `OutletTaxSettings` (skema CORE_POS-001); dibaca lewat parse kontrak. */
    settings: jsonb('settings').$type<OutletTaxSettings>().notNull(),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('tax_settings_history_version_uq').on(t.tenantId, t.outletId, t.version),
    foreignKey({
      name: 'tax_settings_history_settings_fk',
      columns: [t.tenantId, t.outletId],
      foreignColumns: [outletTaxSettings.tenantId, outletTaxSettings.outletId],
    }),
    check('tax_settings_history_version_ck', sql`${t.version} >= 1`),
  ],
);

export const outletPaymentMethod = posSchema.table(
  'outlet_payment_method',
  {
    id: idColumn(),
    tenantId: tenantIdColumn(),
    outletId: uuid('outlet_id').notNull(),
    /** Kunci seed idempoten per outlet (CORE_POS-004), pola `PAYMENT_METHOD_CODE_PATTERN`. */
    code: text('code').notNull(),
    kind: paymentMethodKind('kind').notNull(),
    label: text('label').notNull(),
    provider: paymentProvider('provider').notNull().default('manual'),
    /** FK ke payment_credential menyusul bersama tabelnya (di luar scope PLATFORM-002). */
    credentialId: uuid('credential_id'),
    isActive: boolean('is_active').notNull().default(true),
    requiresReference: boolean('requires_reference').notNull().default(true),
    qrisExpiryMinutes: integer('qris_expiry_minutes').notNull().default(15),
    ...timestamps(),
  },
  (t) => [
    // (tenant, outlet, id): FK payment memaksa metode bayar dari outlet yang sama dengan pembayaran.
    unique('outlet_payment_method_outlet_id_uq').on(t.tenantId, t.outletId, t.id),
    unique('outlet_payment_method_code_uq').on(t.tenantId, t.outletId, t.code),
    check('outlet_payment_method_code_ck', sql`${t.code} ~ '^[a-z0-9_]{2,30}$'`),
    index('outlet_payment_method_outlet_idx').on(t.tenantId, t.outletId),
    check('outlet_payment_method_qris_ck', sql`${t.qrisExpiryMinutes} between 15 and 60`),
  ],
);

export const order = posSchema.table(
  'order',
  {
    id: idColumn(),
    tenantId: tenantIdColumn(),
    outletId: uuid('outlet_id').notNull(),
    receiptNo: text('receipt_no').notNull(),
    deviceId: uuid('device_id'),
    cashierUserId: uuid('cashier_user_id'),
    channel: orderChannel('channel').notNull().default('pos'),
    serviceType: serviceType('service_type').notNull(),
    status: orderStatus('status').notNull(),
    fulfillmentStatus: fulfillmentStatus('fulfillment_status').notNull().default('pending'),
    businessDate: date('business_date').notNull(),
    tableSessionId: uuid('table_session_id'),
    customerId: uuid('customer_id'),
    label: text('label'),
    ...taxColumns(), // salinan setelan saat order dibuat (tanpa default: wajib disalin)
    taxSettingsVersion: integer('tax_settings_version').notNull(),
    grossTotal: rupiah('gross_total')
      .notNull()
      .default(sql`0`),
    discountTotal: rupiah('discount_total')
      .notNull()
      .default(sql`0`),
    netTotal: rupiah('net_total')
      .notNull()
      .default(sql`0`),
    taxableNetTotal: rupiah('taxable_net_total')
      .notNull()
      .default(sql`0`),
    serviceCharge: rupiah('service_charge')
      .notNull()
      .default(sql`0`),
    taxTotal: rupiah('tax_total')
      .notNull()
      .default(sql`0`),
    roundingTotal: rupiah('rounding_total')
      .notNull()
      .default(sql`0`),
    grandTotal: rupiah('grand_total')
      .notNull()
      .default(sql`0`),
    paidTotal: rupiah('paid_total')
      .notNull()
      .default(sql`0`),
    refundStatus: refundStatus('refund_status').notNull().default('none'),
    flags: orderFlag('flags')
      .array()
      .notNull()
      .default(sql`'{}'`),
    createdOffline: boolean('created_offline').notNull().default(false),
    clientCreatedAt: at('client_created_at'),
    paidAt: at('paid_at'),
    ...timestamps(),
  },
  (t) => [
    // (tenant, outlet, id): FK order_line/payment memaksa outlet_id anak = outlet_id order.
    unique('order_outlet_id_uq').on(t.tenantId, t.outletId, t.id),
    unique('order_receipt_no_uq').on(t.tenantId, t.outletId, t.receiptNo),
    index('order_outlet_business_date_idx').on(t.tenantId, t.outletId, t.businessDate),
    taxChecks(t, 'order'),
    // Order kasir selalu punya perangkat & kasir; channel table/qr/aggregator boleh kosong.
    check(
      'order_pos_actor_ck',
      sql`${t.channel} <> 'pos' or (${t.deviceId} is not null and ${t.cashierUserId} is not null)`,
    ),
    check(
      'order_money_ck',
      sql`least(${t.grossTotal}, ${t.discountTotal}, ${t.netTotal}, ${t.taxableNetTotal}, ${t.serviceCharge},
                ${t.taxTotal}, ${t.grandTotal}, ${t.paidTotal}) >= 0 and ${t.roundingTotal} <= 0`,
    ),
  ],
);

export const orderLine = posSchema.table(
  'order_line',
  {
    id: idColumn(),
    tenantId: tenantIdColumn(),
    outletId: uuid('outlet_id').notNull(),
    orderId: uuid('order_id').notNull(),
    lineNo: integer('line_no').notNull(),
    variantId: uuid('variant_id').notNull(),
    productId: uuid('product_id').notNull(),
    nameSnapshot: text('name_snapshot').notNull(),
    variantNameSnapshot: text('variant_name_snapshot').notNull(),
    unitPrice: rupiah('unit_price').notNull(),
    modifiersTotal: rupiah('modifiers_total')
      .notNull()
      .default(sql`0`),
    qty: qty('qty').notNull(),
    taxable: boolean('taxable').notNull(),
    grossAmount: rupiah('gross_amount').notNull(),
    discountAmount: rupiah('discount_amount')
      .notNull()
      .default(sql`0`),
    netAmount: rupiah('net_amount').notNull(),
    status: orderLineStatus('status').notNull().default('active'),
    voidReason: text('void_reason'),
    voidedBy: uuid('voided_by'),
    submittedAt: at('submitted_at'),
    readyAt: at('ready_at'),
    servedAt: at('served_at'),
    ...timestamps(),
  },
  (t) => [
    // (tenant, outlet, id): FK order_line_modifier memaksa outlet_id anak = outlet_id baris (CORE_POS-007).
    unique('order_line_outlet_id_uq').on(t.tenantId, t.outletId, t.id),
    unique('order_line_no_uq').on(t.tenantId, t.orderId, t.lineNo),
    foreignKey({
      name: 'order_line_order_fk',
      columns: [t.tenantId, t.outletId, t.orderId],
      foreignColumns: [order.tenantId, order.outletId, order.id],
    }),
    check('order_line_qty_ck', sql`${t.qty} > 0`),
    check(
      'order_line_money_ck',
      sql`least(${t.unitPrice}, ${t.modifiersTotal}, ${t.grossAmount}, ${t.discountAmount}, ${t.netAmount}) >= 0`,
    ),
  ],
);

/**
 * Salinan opsi modifier per baris order (CORE_POS-007, BR-02-4): nama & `price_delta` saat order, tidak ikut ubahan
 * katalog. ID katalog tanpa FK. Append-only (`app` SELECT/INSERT), tanpa status sendiri (ikut `order_line`).
 */
export const orderLineModifier = posSchema.table(
  'order_line_modifier',
  {
    id: idColumn(),
    tenantId: tenantIdColumn(),
    outletId: uuid('outlet_id').notNull(),
    orderLineId: uuid('order_line_id').notNull(),
    modifierOptionId: uuid('modifier_option_id').notNull(),
    modifierGroupId: uuid('modifier_group_id').notNull(),
    groupNameSnapshot: text('group_name_snapshot').notNull(),
    optionNameSnapshot: text('option_name_snapshot').notNull(),
    priceDelta: rupiah('price_delta').notNull(),
    /** ERD `qty`: hitungan opsi per 1 unit baris (int 1–10), bukan Qty numeric → nama fisik `qty_per_unit`. */
    qtyPerUnit: integer('qty_per_unit').notNull(),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('order_line_modifier_option_uq').on(t.tenantId, t.orderLineId, t.modifierOptionId),
    foreignKey({
      name: 'order_line_modifier_line_fk',
      columns: [t.tenantId, t.outletId, t.orderLineId],
      foreignColumns: [orderLine.tenantId, orderLine.outletId, orderLine.id],
    }),
    check('order_line_modifier_ck', sql`${t.priceDelta} >= 0 and ${t.qtyPerUnit} between 1 and 10`),
  ],
);

export const payment = posSchema.table(
  'payment',
  {
    id: idColumn(),
    tenantId: tenantIdColumn(),
    outletId: uuid('outlet_id').notNull(),
    orderId: uuid('order_id').notNull(),
    shiftId: uuid('shift_id'),
    paymentMethodId: uuid('payment_method_id').notNull(),
    kind: paymentMethodKind('kind').notNull(),
    amount: rupiah('amount').notNull(),
    tendered: rupiah('tendered'),
    changeAmount: rupiah('change_amount')
      .notNull()
      .default(sql`0`),
    status: paymentStatus('status').notNull().default('pending'),
    reference: text('reference'),
    receivedBy: uuid('received_by'),
    paidAt: at('paid_at'),
    ...timestamps(),
  },
  (t) => [
    index('payment_order_idx').on(t.tenantId, t.orderId),
    index('payment_shift_idx').on(t.tenantId, t.shiftId),
    foreignKey({
      name: 'payment_order_fk',
      columns: [t.tenantId, t.outletId, t.orderId],
      foreignColumns: [order.tenantId, order.outletId, order.id],
    }),
    foreignKey({
      name: 'payment_method_fk',
      columns: [t.tenantId, t.outletId, t.paymentMethodId],
      foreignColumns: [
        outletPaymentMethod.tenantId,
        outletPaymentMethod.outletId,
        outletPaymentMethod.id,
      ],
    }),
    check(
      'payment_money_ck',
      sql`${t.amount} > 0 and ${t.changeAmount} >= 0 and coalesce(${t.tendered}, 0) >= 0`,
    ),
  ],
);
