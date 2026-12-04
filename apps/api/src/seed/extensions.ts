import type { E1SeedExtension } from './e1.js';
import { E1_PART2_EXTENSION } from './e1-part2.js';

/**
 * Ekstensi seed E1, dijalankan `seedE1` di transaksi withTenant(forSeed(...)) yang sama dengan bagian 1, per tenant.
 * Urutan array = urutan jalan. Bagian 2 (PLATFORM-002): setelan pajak `pos.outlet_tax_settings`, setelan shift,
 * metode bayar `cash`, katalog (nilai = docs/stories/E1-seed.md).
 */
export const E1_EXTENSIONS: readonly E1SeedExtension[] = [E1_PART2_EXTENSION];
