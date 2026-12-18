# CORE_POS-009 — Open bill: simpan pesanan terbuka, daftar, detail, ubah label
**Modul:** CORE_POS (+ baca facade `CoreCatalog.variantsForSale`/`resolveModifiers`, `CoreIam.outletClock`/`outletCode`, `CoreDevice.nextReceiptSeq`) · **BP:** BP-04.S1, S3; BP-05.S1; BR-03-2/8, BR-04-1/2/3/9, BR-05-3/7 · **Backlog:** F1-POS-3 (open bill 1/2, P1) · **Estimasi:** ≤1 hari agen (BE 1 PR + FE 1 PR) · **Status:** Ready (PM + supervisor APPROVED, PR #111)
**Dependensi:** CORE_POS-002/003, CORE_POS-007 (baris + modifier + `expectedTotal`), CORE_IAM-009 (`outletClock`), PLATFORM-003/006/008 (SSE) · **Dibutuhkan oleh:** CORE_POS-013 (tambah item & lunasi), CORE_POS-011 (void open bill), CORE_POS-012 (`GET /pos/orders/:orderId`, setelan lazy), CORE_POS-014 (editor setelan, tanpa migrasi), F1-KDS, F1-REP
**Urutan merge:** BE — PR 0 CORE_POS-010 (izin) → {CORE_POS-010 PR 1 ∥ 009} → 013; 011/012 setelah PR 0. FE — 010 → **009** → 013 → 011 → 012.
**Konteks (≤5):** `BP-04` (BR-04-1/2/9), `ERD.md` §3–5, `CORE_POS-008.md` (kontrak order terbaru).

**User story:** Sebagai pelayan atau kasir, saya dapat menyimpan pesanan terbuka atas nama pelanggan atau nomor meja teks, melihatnya dari perangkat mana pun di outlet, dan mengganti labelnya, agar layanan *dine-in* bayar belakangan berjalan cepat lintas perangkat.

## Aturan
- **DILARANG offline (ADR-003 #1/#14):** semua operasi open bill (`create`, `list`, `detail`, `rename label`) **wajib online**, tidak pernah masuk antrean Dexie. Saat offline tombol "Simpan Bill" dan tab "Open Bill" nonaktif dengan alasan *"Open bill butuh koneksi internet"*. Token `pos.sync` ditolak 403.
- **Tanpa syarat shift (BR-03-2/8):** `POST /pos/orders/open`, `GET`, dan `PATCH` memakai izin `pos.order.create` (bawaan Owner, Manager, Kasir, **Pelayan**) dan **tidak mensyaratkan shift terbuka**; `order.business_date` sementara dari `CoreIam.outletClock(tx, outletId, now).businessDate` (diganti hari usaha shift saat lunas, CORE_POS-013). Open bill tidak menahan tutup shift (BR-03-8).
- **Simpan (`POST /pos/orders/open`, `Idempotency-Key` UUIDv7, scope `pos.order.create_open`):** `label` **wajib** (`singleLineText(40)`, nama tamu atau nomor meja teks saat `MOD_TABLE_QR` nonaktif); `serviceType` default `dine_in` (`dine_in` | `take_away`). Nomor nota langsung dialokasikan (`CoreDevice.nextReceiptSeq`, BR-05-7). Order `status = 'open'`, `version = 1`, menyalin `outlet_tax_settings` + `tax_settings_version` (BR-04-2; ubah pajak outlet tidak memengaruhi open bill berjalan). Semua baris `submitted_at = now` (penghapusan wajib lewat void CORE_POS-011, BR-04-9). Total via `computeOrderTotals` **tanpa** `applyCashRounding` (Rupiah bigint; pembulatan tunai hanya saat lunas). Memancarkan `OrderSubmitted@1` dalam transaksi yang sama (outbox).
- **Daftar & detail level outlet (`GET /pos/orders/open`, `GET /pos/orders/:orderId`):** semua order `status = 'open'` di **outlet token** (dibuat di tablet A, terlihat di tablet B), urut `created_at` naik, memuat `version`, `label`, jumlah item aktif, `grandTotal`, `createdAt`, dan `isStale` bila umur > setelan `pos.outlet_pos_settings.open_bill_stale_warn_minutes` (default **120 menit**, rentang 0–1440, 0 = nonaktif, diatur Owner per outlet lewat `pos.settings.manage` di CORE_POS-014; rentang & default dari konstanta kontrak `OUTLET_POS_SETTINGS`, ERD §5). Daftar diperbarui lewat SSE (`OrderSubmitted`, `OrderPaid`, serta `OrderVoided`/`OrderLineVoided` setelah CORE_POS-011).
- **Ubah label (`PATCH /pos/orders/:orderId`):** hanya `label` (mis. "Meja 2" → "Meja 5"), cek `status = 'open'` (selain itu 409 `ORDER_NOT_OPEN`) + `version` optimistik (beda → 409 `VERSION_CONFLICT { current }`), `version + 1`, tanpa mengubah baris/uang.
- **Perangkat & modul:** Android Chrome & iPad Safari identik (tab Open Bill, badge kuning `isStale`, target ketuk ≥44 px); `MOD_TABLE_QR`/`MOD_KDS`/`MOD_CRM` nonaktif tidak menghalangi.

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Simpan tanpa shift.** **Given** Dika (Pelayan, `pos.order.create` saja) di A·SNP·K2 **tanpa shift terbuka**, A·SNP exclude PB1 10% SC 5% **When** `POST /pos/orders/open` `label: "Meja 4"`, 1× Latte Large + Oat **Then** 201 `status: 'open'`, `version: 1`, `receiptNo` `SNP-K2-0001`, `submittedAt` terisi, `taxSettingsVersion: 1`, `rounding: 0`, 1 `OrderSubmitted@1`; replay `Idempotency-Key` sama → 201 `Idempotent-Replayed: true` tanpa order/event kedua | `open-bill.create` |
| AC2 | **Daftar & detail lintas perangkat.** **Given** bill AC1 **When** Sari (Kasir) di A·SNP·K1 `GET /pos/orders/open` lalu `GET /pos/orders/:id` **Then** bill tampil dengan `activeLineCount: 1`, `grandTotal`, `version: 1`, baris + modifier; bill umur 130 mnt → `isStale: true`, setelan 0 → `false`; order `paid` tidak masuk daftar | `open-bill.list-and-detail` |
| AC3 | **Ubah label & penolakan.** **When** `PATCH` `label: "Meja 5"`, `version: 1` → 200 `version: 2`, total tidak berubah; `PATCH` paralel dua perangkat `version: 1` → satu 200, satu 409 `VERSION_CONFLICT { current: 2 }`; `PATCH` order `paid` → 409 `ORDER_NOT_OPEN`; `label` kosong → 400 `VALIDATION`; token `pos.sync` → 403 | `open-bill.rename-and-guards` |
| AC4 | **Isolasi tenant & outlet + CHECK.** **Given** bill A·SNP dan baris `pos.outlet_pos_settings` A·SNP disisipkan lebih dulu (`forSeed`, agar uji 0 baris bermakna) **When** perangkat A·KMG atau tenant B memanggil `GET`/`PATCH` dengan `orderId` A·SNP **Then** 404 `NOT_FOUND`; `GET /pos/orders/open` di A·KMG tidak memuat bill A·SNP; `withTenant(B)` membaca 0 baris `pos.order`/`pos.outlet_pos_settings` A (`withTenant(A)` membaca 1 baris setelan); `app` UPDATE order `status = 'paid'` dengan `paid_at` NULL → ditolak CHECK `order_paid_at_ck` | `open-bill.tenant-isolation` |
| AC5 | **FE Android & iPad + offline.** **Given** layar kasir (MSW & API nyata) **When** simpan bill `"Meja 4"` → tampil di tab Open Bill (badge kuning bila `isStale`) → buka detail → ubah label **Then** 409 `VERSION_CONFLICT` memuat ulang detail otomatis; saat offline tombol open bill nonaktif + *"Open bill butuh koneksi internet"*; lulus di `Galaxy Tab S4 landscape` dan `iPad (gen 7) landscape` (≥44 px) | `cashier.open-bill`, `e2e/pos-open-bill.spec.ts` |

## Sketsa kontrak (`packages/contracts/src/pos/open-bill.ts` & `common/http.ts`) · Bearer PIN
| Endpoint / Bagian | Request (Zod strict) | Respons |
|---|---|---|
| `POST /pos/orders/open` · `pos.order.create` · `Idempotency-Key` | `{ serviceType: z.enum(['dine_in', 'take_away']) (tanpa `delivery`), label: singleLineText(40), lines: [LineInput] (1–100), expectedTotal?: RupiahCodec }` | 201 `{ order: OrderDetail }` · 400 · 403 · 409 `PRICE_CHANGED` · 422 |
| `GET /pos/orders/open` · `pos.order.create` | — | 200 `{ orders: [{ id, receiptNo, label, serviceType, activeLineCount, grandTotal, version, createdAt, isStale }], staleWarnMinutes }` |
| `GET /pos/orders/:orderId` · `pos.order.create` | — | 200 `{ order: OrderDetail }` (baris + modifier + diskon + payment + `refundStatus` + `version`) · 404 |
| `PATCH /pos/orders/:orderId` · `pos.order.create` | `{ version: int ≥1, label: singleLineText(40) }` | 200 `{ order: OrderDetail }` · 404 · 409 `ORDER_NOT_OPEN` / `VERSION_CONFLICT` |
| Galat baru | `ORDER_NOT_OPEN: 409` (memakai ulang `VERSION_CONFLICT`, `PRICE_CHANGED`) | — |

## Dampak data
| Tabel | Baca / tulis | Level |
|---|---|---|
| pos.order (+ `version int NOT NULL DEFAULT 1 CHECK (version >= 1)` + CHECK `order_paid_at_ck`: `(status = 'paid') = (paid_at IS NOT NULL)`, migrasi baru), pos.order_line (`submitted_at`), pos.order_line_modifier | baca / tulis (`app` tanpa DELETE) | outlet |
| pos.outlet_pos_settings (tabel baru, lazy, RLS + FORCE): migrasi story ini langsung membuat **ketiga kolom** ERD §4 (`open_bill_stale_warn_minutes`, `refund_max_days`, `refund_transfer_requires_reference`; CHECK rentang = `OUTLET_POS_SETTINGS`) agar 012/014 tanpa migrasi. Tanpa baris = default konstanta; endpoint ubah di CORE_POS-014 | baca | outlet |
| platform.idempotency_record, outbox_event · device.device (`nextReceiptSeq`) · catalog.* · iam.outlet (`outletClock`) | baca / tulis lewat facade | tenant / outlet |

## Pembagian tugas (M4: ≤±400 non-test per PR)
| Peran | Tugas | Area file |
|---|---|---|
| BE · PR 1 (±290 non-test) | Migrasi `pos.order.version` + `order_paid_at_ck` + `pos.outlet_pos_settings` (3 kolom) + RLS, konstanta `OUTLET_POS_SETTINGS` (`{ min, default, max }` per kolom, pola `OFFLINE_PIN_WINDOW_HOURS`) di `packages/contracts/src/pos/pos-settings.ts`, kontrak `open-bill.ts` + galat, 4 endpoint, test AC1–4 | `apps/api/drizzle/`, `packages/contracts/src/{pos,common}/`, `apps/api/src/modules/core-pos/` |
| FE · PR 2 (±270 non-test) | Tombol "Simpan Bill" + dialog label, tab daftar Open Bill + badge `isStale` + refresh SSE + detail + ubah label, guard offline, MSW, test AC5 & E2E | `apps/staff/src/features/order/`, `apps/staff/src/mocks/`, `apps/staff/e2e/` |
| QA · DevOps | QA: `orderId` lintas outlet/tenant, `PATCH` balapan (`tests/security/`) · DevOps: — | `tests/security/` |

**Riset.** Moka *Save Bill* + *Billing List* ([Moka POS](https://help.mokapos.com/materi-8-menggunakan-aplikasi-moka)); Majoo *Simpan* → *Daftar Order* lintas shift ([Majoo Simpan Order](https://majoo.id/panduan-pengguna/detail/56)). Tanpa-shift saat buka bill mengikuti BR-03-2/8.

**Di luar scope:** tambah item & lunasi open bill (CORE_POS-013), void (CORE_POS-011), bayar non-tunai (CORE_POS-010), pisah/gabung bill & pindah meja terstruktur (`MOD_TABLE_QR`, P22), cetak pre-bill (G1-10), split tender (P21).
