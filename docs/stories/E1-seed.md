# E1 — Data seed bersama
_Dipakai semua story E1 (`PLATFORM-001..004`, `CORE_IAM-001`, `CORE_SHIFT-001`, `CORE_CATALOG-001`, `CORE_POS-001..003`). Data dev, bukan rahasia;
tidak pernah dijalankan di lingkungan berisi data kafe nyata. ID memakai UUIDv7 tetap yang diekspor modul seed agar test deterministik._

**Bagian (pemilik = story yang membangun dan menguji seed-nya):**
| Bagian | Pemilik | Isi | Catatan |
|---|---|---|---|
| 1 | **`PLATFORM-004`** | tenant, outlet, `platform_setting`, peran & izin, staf, perangkat | Tabel dari PLATFORM-001; peran & izin butuh `defaultRoles` + `syncSystemRoles` yang dibangun PLATFORM-004 (`apps/api/src/seed/e1.ts`) |
| 2 | `PLATFORM-002` | setelan pajak & shift, metode bayar, katalog | Titik ekstensi `E1SeedExtension` (`seed/e1-part2.ts`) |
| token | `CORE_IAM-001` | token perangkat dicetak ke konsol | `seed/device-tokens.ts` |
**Cara jalan:** seed idempoten (jalan 2× = hasil sama). Baris level platform (`tenant`, `platform_setting`) ditulis role `migrator`;
data tenant ditulis lewat `withTenant(forSeed(tenantId))` per tenant dengan role `app` (sekaligus membuktikan policy RLS mengizinkan tulis
yang sah). `forSeed()` hanya boleh diimpor `src/seed` dan test (dependency-cruiser). Peran & izin diambil dari `defaultRoles` +
`syncSystemRoles` yang diekspor `core-iam/index.ts` (sumber yang sama dengan provisioning, PLATFORM-004); seed tidak mengimpor `domain/`.

## Tenant, outlet, setelan
| Tenant (`code`) | Outlet (`code`) | Zona · jam tutup hari | Pajak `outlet_tax_settings` | Shift `outlet_shift_settings` |
|---|---|---|---|---|
| A `kota` "KOTA Coffee", `active` | `SNP` "Senopati" | Asia/Jakarta · **05:00** | exclude · PB1 10% · **SC 5%** · after_discount · SC kena PB1 · **pembulatan ke bawah · 500** | kas awal **Rp200.000**, lainnya default |
| A `kota` | `KMG` "Kemang" | Asia/Jakarta · 04:00 | semua default (exclude, 10%, SC 0%, after, ya, nonaktif/100) | semua default (Rp0) |
| B `sinar` "Sinar Pagi Kopi", `active` | `SNP` "Pettarani" (kode sama dengan A, sengaja) | **Asia/Makassar** · 04:00 | **include** · PB1 10% · SC 0% · after · ya · nonaktif/100 | semua default (Rp0) |

`platform_setting` = default Katalog setelan (`auth.pin_max_attempts` 5, `auth.pin_lock_minutes` 15, lainnya default); test yang butuh
nilai lain mengubahnya di fixture lalu mengembalikannya. Metode bayar: tiap outlet punya satu `code`/`kind` `cash` "Tunai" aktif (seed G1-4 lengkap tidak dipakai di E1).

## Peran & izin (per tenant, `is_system`)
| Peran | Izin E1 | `manual_discount_limit_bp` |
|---|---|---|
| owner, manager | `shift.open`, `pos.order.create`, `pos.payment.cash` | 10000 |
| kasir | `shift.open`, `pos.order.create`, `pos.payment.cash` | 0 |
| barista | (tidak ada izin E1) | 0 |
| pelayan | `pos.order.create` | 0 |

## Staf (PIN 6 digit, `argon2id`)
| Tenant | Nama | Peran · outlet | PIN | Tujuan uji |
|---|---|---|---|---|
| A | Rina | owner · semua outlet (`outlet_id` kosong) | 900001 | owner lintas outlet |
| A | Sari | kasir · SNP | 111111 | alur utama |
| A | Bima | barista · SNP | 222222 | ditolak izin (403) |
| A | Joko | kasir · KMG | 333333 | ditolak di perangkat SNP; setelan default |
| B | Andi | owner · semua outlet | 900002 | owner tenant B |
| B | Dewi | kasir · SNP | 111111 (sama dengan Sari, sengaja) | isolasi tenant |

## Perangkat (`kind` = pos)
| Tenant · outlet | `code` | `platform` | `status` | `token_version` | `last_receipt_seq` |
|---|---|---|---|---|---|
| A · SNP | K1 | android | active | 1 | 0 |
| A · SNP | K2 | ipad | active | 1 | 0 |
| A · KMG | K1 | android | active | 1 | 0 |
| B · SNP | K1 | android | active | 1 | 0 |
| B · SNP | K9 | android | **revoked** | 2 | 0 |
Token perangkat (`kid` kunci aktif, `ver` = `token_version`; lihat `CORE_IAM-001`) dicetak seed ke konsol; UI pairing di luar E1.

## Katalog (2 varian per tenant, produk kena PB1)
| Tenant | Kategori › Produk | Varian · `base_price` |
|---|---|---|
| A | Kopi › Aren Palm Latte | Medium Rp32.000 (default) · Large Rp38.000 |
| B | Kopi › Iced Americano | Medium Rp28.000 (default) · Large Rp33.000 |

## Angka acuan (dihitung manual, dipakai `CORE_POS-002` dan `CORE_POS-003`)
| Outlet | Keranjang | Net | SC | PB1 | Total | Pembulatan | Ditagih | Tunai → kembali |
|---|---|---|---|---|---|---|---|---|
| A·SNP | 1 Medium + 1 Large | 70.000 | 3.500 | 7.350 | 80.850 | −350 | 80.500 | 100.000 → 19.500 |
| A·KMG | 1 Medium + 1 Large | 70.000 | 0 | 7.000 | 77.000 | 0 | 77.000 | 77.000 → 0 |
| B·SNP | 2 Medium + 1 Large | 89.000 | 0 | 8.091 (termasuk) | 89.000 | 0 | 89.000 | 100.000 → 11.000 |
