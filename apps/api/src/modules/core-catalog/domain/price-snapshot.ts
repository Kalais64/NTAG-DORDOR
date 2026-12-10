import { RupiahCodec } from '@seduhin/contracts';
import { z } from 'zod';

const ItemStatusSchema = z.enum(['active', 'archived']);

/**
 * Isi `catalog.price_snapshot.prices` (ERD §4): harga efektif outlet pada satu versi katalog (Fase 1 tanpa
 * `outlet_price`, jadi sama untuk semua outlet tenant). Disimpan bentuk wire (Rupiah = integer JSON); `pricesAt`
 * (CORE_CATALOG-002) men-decode. `status` = dapat dijual pada versi itu: varian `active` bila varian, produk, dan
 * kategori `active` (aturan `posMenu`); opsi `active` bila opsi dan grupnya `active`.
 */
export const PriceSnapshotPricesSchema = z.object({
  variants: z.record(
    z.uuid(),
    z.object({
      price: RupiahCodec,
      taxable: z.boolean(),
      productId: z.uuid(),
      name: z.string(),
      status: ItemStatusSchema,
    }),
  ),
  options: z.record(
    z.uuid(),
    z.object({ priceDelta: RupiahCodec, name: z.string(), status: ItemStatusSchema }),
  ),
});
export type PriceSnapshotPrices = z.output<typeof PriceSnapshotPricesSchema>;
