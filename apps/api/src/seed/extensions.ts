import type { E1SeedExtension } from './e1.js';

/**
 * Seed E1 bagian 2 didaftarkan di sini setelah tabelnya ada (PLATFORM-002): setelan pajak `pos.outlet_tax_settings`
 * (A·SNP exclude + SC 5% + bulat ke bawah 500; B·SNP include; nilai = `E1_CATALOG.*.taxSettings` di fixture),
 * setelan shift (A·SNP kas awal Rp200.000), metode bayar `cash`, katalog. Urutan array = urutan jalan.
 */
export const E1_EXTENSIONS: readonly E1SeedExtension[] = [];
