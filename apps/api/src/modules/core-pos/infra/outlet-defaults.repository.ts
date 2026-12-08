import { DEFAULT_OUTLET_TAX_SETTINGS, DEFAULT_PAYMENT_METHODS } from '@seduhin/contracts';

import type { Tx } from '../../../platform/tenancy/index.js';
import { outletPaymentMethod, outletTaxSettings } from './schema.js';

/**
 * Setelan pajak + metode bayar bawaan outlet (CORE_POS-004, ERD §5, F7) dari konstanta kontrak. Lapis idempotensi
 * kedua setelah `processed_event`: `ON CONFLICT DO NOTHING` pada kunci unik, jadi putar ulang tidak menggandakan dan
 * tidak menimpa nilai yang sudah diubah Owner. `version = 1` (baris baru, tanpa riwayat `tax_settings_history`).
 */
export async function insertOutletPosDefaults(
  tx: Tx,
  tenantId: string,
  outletId: string,
): Promise<void> {
  await tx
    .insert(outletTaxSettings)
    .values({ tenantId, outletId, ...DEFAULT_OUTLET_TAX_SETTINGS, version: 1 })
    .onConflictDoNothing({ target: [outletTaxSettings.tenantId, outletTaxSettings.outletId] });
  await tx
    .insert(outletPaymentMethod)
    .values(DEFAULT_PAYMENT_METHODS.map((m) => ({ tenantId, outletId, ...m })))
    .onConflictDoNothing({
      target: [
        outletPaymentMethod.tenantId,
        outletPaymentMethod.outletId,
        outletPaymentMethod.code,
      ],
    });
}
