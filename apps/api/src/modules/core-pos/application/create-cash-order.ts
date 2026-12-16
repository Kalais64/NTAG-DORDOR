import { Inject, Injectable } from '@nestjs/common';
import { ORDER_PAID, ORDER_SUBMITTED, PERMISSION } from '@seduhin/contracts';
import type {
  CreateCashOrderRequest,
  CreateCashOrderResponse,
  OrderPaidV1,
  OrderSubmittedV1,
} from '@seduhin/contracts';

import type { AuthPrincipal } from '../../../platform/auth/index.js';
import { CLOCK } from '../../../platform/clock/clock.js';
import type { Clock } from '../../../platform/clock/clock.js';
import { uuidv7 } from '../../../platform/db/uuidv7.js';
import { ApiException } from '../../../platform/http/api-exception.js';
import { outbox } from '../../../platform/outbox/index.js';
import type { Tx } from '../../../platform/tenancy/index.js';
import { CoreCatalog } from '../../core-catalog/index.js';
import { CoreDevice } from '../../core-device/index.js';
import { CoreIam } from '../../core-iam/index.js';
import { CoreShift } from '../../core-shift/index.js';
import {
  InsufficientTenderError,
  OrderAmountError,
  PriceChangedError,
  priceCashOrder,
} from '../domain/cash-order.js';
import { findCashMethod, insertPaidCashOrder } from '../infra/order.repository.js';
import type { PaidOrderLineRow } from '../infra/order.repository.js';
import { TaxSettingsRepository, outletNotReady } from '../infra/tax-settings.repository.js';

/** `OUTLET-PERANGKAT-urut`, urut minimal 4 digit (`SNP-K1-0001`, setelah 9999 → `SNP-K1-10000`). */
export const receiptNo = (outletCode: string, deviceCode: string, seq: number) =>
  `${outletCode}-${deviceCode}-${String(seq).padStart(4, '0')}`;

/**
 * Buat order + bayar tunai (CORE_POS-002, BP-04.S1/S3/S5/S6) di transaksi idempotensi pemanggil (`tx`, PLATFORM-003).
 * Urutan: izin → shift open (dikunci FOR SHARE) → varian (katalog server) → modifier (`resolveModifiers`,
 * CORE_POS-007) → pajak outlet → total, `expectedTotal` (409 `PRICE_CHANGED`) & tunai; semua validasi bisnis selesai
 * sebelum tulisan pertama. Lalu nomor nota (atomik) → order/baris/modifier/payment → outbox `OrderSubmitted` v1 +
 * `OrderPaid` v1. Galat apa pun membatalkan seluruh transaksi, termasuk rekaman idempotensi.
 */
@Injectable()
export class CreateCashOrder {
  constructor(
    @Inject(TaxSettingsRepository) private readonly taxSettings: TaxSettingsRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async execute(
    tx: Tx,
    auth: AuthPrincipal,
    req: CreateCashOrderRequest,
  ): Promise<CreateCashOrderResponse> {
    const { tenantId, outletId, deviceId, userId } = auth;
    if (
      userId === undefined ||
      !(await CoreIam.hasPermission(tx, userId, outletId, PERMISSION.posOrderCreate)) ||
      !(await CoreIam.hasPermission(tx, userId, outletId, PERMISSION.posPaymentCash))
    ) {
      throw new ApiException('FORBIDDEN', 'Tidak punya izin membuat order tunai');
    }
    const shift = await CoreShift.currentShift(tx, deviceId);
    if (!shift) throw new ApiException('NO_OPEN_SHIFT', 'Buka shift dulu');

    const { found, missing } = await CoreCatalog.variantsForSale(
      tx,
      req.lines.map((l) => l.variantId),
    );
    if (missing.length > 0) {
      throw new ApiException('VARIANT_NOT_FOUND', 'Varian tidak tersedia', { variantIds: missing });
    }
    const byId = new Map(found.map((v) => [v.variantId.toLowerCase(), v]));
    const picked = req.lines.map((l) => {
      const v = byId.get(l.variantId.toLowerCase());
      if (!v) throw new Error(`varian ${l.variantId} hilang setelah variantsForSale`);
      return { l, v };
    });
    // Varian sudah sah (prasyarat facade); ID kanonik dari katalog, opsi diseragamkan huruf kecil.
    const mods = await CoreCatalog.resolveModifiers(
      tx,
      picked.map(({ l, v }) => ({
        variantId: v.variantId,
        modifiers: (l.modifiers ?? []).map((m) => ({ ...m, optionId: m.optionId.toLowerCase() })),
      })),
    );
    if (mods.issues.length > 0) {
      throw new ApiException('MODIFIER_SELECTION_INVALID', 'Pilihan modifier tidak sah', {
        issues: mods.issues,
      });
    }
    const sale = picked.map(({ l, v: { price, ...rest } }, i) => {
      const m = mods.lines[i];
      if (!m) throw new Error('urutan baris modifier tidak cocok');
      return { ...rest, unitPrice: price, ...m, lineNo: i + 1, qty: l.qty };
    });
    const tax = await this.taxSettings.forOutlet(tx, outletId); // tanpa setelan → 409 OUTLET_NOT_READY
    const cash = await findCashMethod(tx, outletId);
    if (!cash) throw outletNotReady();
    const effective = sale.map((s) => ({ ...s, unitPrice: s.unitPrice + s.modifiersTotal }));
    let priced;
    try {
      priced = this.price(effective, tax, req.payment.tendered, req.expectedTotal);
    } catch (err) {
      if (!(err instanceof PriceChangedError)) throw err;
      throw new ApiException('PRICE_CHANGED', 'Harga berubah, muat ulang menu', {
        payable: err.payable,
        catalogVersion: await CoreCatalog.currentVersion(tx, outletId),
        taxSettingsVersion: tax.version,
      });
    }
    if (!cash.isActive) {
      throw new ApiException('PAYMENT_METHOD_INACTIVE', 'Metode bayar tunai tidak aktif', {
        kind: 'cash',
      });
    }
    const paymentMethodId = cash.id;

    // ── tulisan
    const at = this.clock.now();
    const rs = await CoreDevice.nextReceiptSeq(tx, deviceId);
    // AuthGuard sudah mencocokkan outlet perangkat; dicek ulang di transaksi ini (perangkat bisa dipindah).
    if (rs.outletId !== outletId) throw new Error(`perangkat ${deviceId} bukan milik outlet token`);
    const outletCode = await CoreIam.outletCode(tx, outletId);
    const lines: PaidOrderLineRow[] = sale.map((s, i) => {
      const p = priced.lines[i];
      if (p?.lineNo !== s.lineNo) throw new Error('urutan baris pricing tidak cocok');
      return { ...s, id: uuidv7(), gross: p.gross, discount: p.discount, net: p.net };
    });
    const orderId = uuidv7();
    const pay = {
      id: uuidv7(),
      shiftId: shift.id,
      paymentMethodId,
      amount: priced.totals.grandTotal,
      tendered: priced.tendered,
      change: priced.change,
    };
    const order = {
      id: orderId,
      receiptNo: receiptNo(outletCode, rs.deviceCode, rs.seq),
      businessDate: shift.businessDate,
      serviceType: req.serviceType,
      label: req.label ?? null,
    };
    await insertPaidCashOrder(tx, {
      ...order,
      tenantId,
      outletId,
      deviceId,
      cashierUserId: userId,
      tax,
      totals: priced.totals,
      lines,
      payment: pay,
      at,
    });
    await outbox.add(tx, {
      ...ORDER_SUBMITTED,
      payload: {
        orderId,
        outletId,
        businessDate: shift.businessDate,
        lines: lines.map((l) => ({
          orderLineId: l.id,
          productId: l.productId,
          variantId: l.variantId,
          qty: l.qty,
          modifiers: l.modifiers.map(({ optionId, groupName, optionName, qty }) => ({
            optionId,
            groupName,
            optionName,
            qty,
          })),
        })),
      } satisfies OrderSubmittedV1,
    });
    await outbox.add(tx, {
      ...ORDER_PAID,
      payload: {
        orderId,
        outletId,
        shiftId: shift.id,
        businessDate: shift.businessDate,
        grandTotal: priced.totals.grandTotal,
        taxTotal: priced.totals.tax,
        serviceCharge: priced.totals.serviceCharge,
        rounding: priced.totals.rounding,
        payments: [{ kind: 'cash', amount: pay.amount }],
      } satisfies OrderPaidV1,
    });

    return {
      order: {
        ...order,
        receiptSeq: rs.seq,
        status: 'paid',
        lines: lines.map((l) => ({
          lineNo: l.lineNo,
          productName: l.productName,
          variantName: l.variantName,
          unitPrice: l.unitPrice,
          modifiersTotal: l.modifiersTotal,
          modifiers: l.modifiers.map(({ optionId, groupName, optionName, priceDelta, qty }) => ({
            optionId,
            groupName,
            optionName,
            priceDelta,
            qty,
          })),
          qty: l.qty,
          gross: l.gross,
          discount: l.discount,
          net: l.net,
        })),
        totals: priced.totals,
        taxSnapshot: tax,
        payment: { id: pay.id, amount: pay.amount, tendered: pay.tendered, change: pay.change },
        createdAt: at.toISOString(),
      },
    };
  }

  /** Galat domain → galat kontrak: tunai kurang → 422 `{ payable }`; nilai di luar RUPIAH_MAX / total 0 → 400. */
  private price(...args: Parameters<typeof priceCashOrder>) {
    try {
      return priceCashOrder(...args);
    } catch (err) {
      if (err instanceof InsufficientTenderError) {
        throw new ApiException('INSUFFICIENT_TENDER', 'Uang tunai kurang', {
          payable: err.payable,
        });
      }
      if (err instanceof OrderAmountError) {
        throw new ApiException('VALIDATION', 'Total order tidak sah', {
          issues: [{ path: 'lines', message: err.message }],
        });
      }
      throw err;
    }
  }
}
