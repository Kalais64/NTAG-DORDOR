# CORE_POS-014 — Kebijakan POS outlet: peringatan open bill lama, batas hari refund, wajib ref transfer
**Modul:** CORE_POS · **BP:** BP-01.S3; BR-01-8, BR-04-9 · **Backlog:** F1-POS-7 (bagian setelan, dipisah dari CORE_POS-012) · **Estimasi:** ≤0,5 hari agen (BE 1 PR + FE 1 PR) · **Status:** Ready (PM + supervisor APPROVED, PR #111)
**Dependensi:** CORE_POS-009 (tabel `pos.outlet_pos_settings` 3 kolom + konstanta `OUTLET_POS_SETTINGS`), CORE_POS-005 (kerangka halaman setelan outlet), CORE_IAM-005 (Bearer backoffice), izin `pos.settings.manage` & `iam.outlet.settings.view` (sudah ada) · **Dibutuhkan oleh:** — (CORE_POS-009/012 berjalan dengan default lazy tanpa story ini)
**Urutan merge:** BE & FE setelah CORE_POS-009 merge; tidak menghalangi rantai FE 010 → 009 → 013 → 011 → 012.
**Konteks (≤5):** `BP-01` (S3), `ERD.md` §4–5, `CORE_POS-005.md`, `CORE_POS-009.md`, `CORE_POS-012.md`.

**User story:** Sebagai Owner, saya dapat mengatur kebijakan POS per outlet (peringatan open bill lama, batas hari refund, wajib nomor referensi refund transfer) agar aturan kasir sesuai cara kerja kafe saya tanpa mengubah kode.

## Aturan
- **Lazy & satu sumber default:** tanpa baris `pos.outlet_pos_settings` = default `OUTLET_POS_SETTINGS` (`packages/contracts`, ERD §5): `openBillStaleWarnMinutes` 120 (0–1440, 0 = nonaktif), `refundMaxDays` 7 (0–30, 0 = hanya hari usaha sama), `refundTransferRequiresReference` true. Validasi Zod & CHECK DB memakai rentang konstanta yang sama.
- **Baca (`GET /outlets/:outletId/pos-settings`, `iam.outlet.settings.view`):** mengembalikan nilai efektif (baris atau default) + `canEdit` (pemegang `pos.settings.manage`).
- **Ubah (`PATCH /outlets/:outletId/pos-settings`, `pos.settings.manage`, bawaan Owner):** partial; upsert baris pertama kali (`ON CONFLICT (tenant_id, outlet_id)`), audit `pos.pos_settings.update` (before/after) hanya bila ada nilai yang berubah; isi sama → 200 tanpa audit. Berlaku pada request berikutnya (refund dicek saat diproses; `isStale` dihitung saat daftar dimuat).
- **Online saja** (backoffice); outlet tenant/akses lain → 404. Android Chrome, iPad Safari & ponsel (backoffice) identik, ≥44 px.

## Acceptance criteria
| # | Given / When / Then | Test |
|---|---|---|
| AC1 | **Default lazy.** **Given** outlet SNP tanpa baris setelan **When** Rina (Owner) `GET /outlets/{SNP}/pos-settings` **Then** 200 `{ refundMaxDays: 7, refundTransferRequiresReference: true, openBillStaleWarnMinutes: 120, canEdit: true }`, nilai sama dengan `OUTLET_POS_SETTINGS.*.default`; 0 baris tertulis | `pos-settings.default` |
| AC2 | **Ubah + audit.** **When** Rina `PATCH` `{ refundMaxDays: 0, refundTransferRequiresReference: false }` **Then** 200, 1 baris setelan, 1 audit `pos.pos_settings.update` (before/after); `PATCH` isi sama → 200 tanpa audit; refund CORE_POS-012 order kemarin kini 422 `REFUND_WINDOW_EXCEEDED { maxDays: 0 }` | `pos-settings.update-and-audit` |
| AC3 | **Validasi & izin.** `refundMaxDays: 31` / `openBillStaleWarnMinutes: -1` → 400 `VALIDATION`; Mila (Manager) `GET` → 200 `canEdit: false`, `PATCH` → 403; Rina `PATCH` outlet tenant B → 404; `withTenant(B)` membaca baris setelan A → 0 baris | `pos-settings.authz-and-isolation` |
| AC4 | **FE backoffice.** **Given** halaman setelan outlet (MSW & API nyata) **When** Owner membuka bagian "Kebijakan POS" → ubah batas hari refund → simpan **Then** toast sukses + nilai tersimpan setelah muat ulang; Manager melihat hanya-baca; lulus `Galaxy Tab S4 landscape`, `iPad (gen 7) landscape`, `Pixel 7` (≥44 px) | `outlet-settings.pos-policy`, `e2e/outlet-pos-policy.spec.ts` |

## Sketsa kontrak (`packages/contracts/src/pos/pos-settings.ts`) · Bearer backoffice
| Endpoint / Bagian | Bentuk (Zod strict) |
|---|---|
| `OUTLET_POS_SETTINGS` (dari CORE_POS-009) | `{ openBillStaleWarnMinutes: { min: 0, default: 120, max: 1440 }, refundMaxDays: { min: 0, default: 7, max: 30 }, refundTransferRequiresReference: { default: true } }` |
| `GET /outlets/:outletId/pos-settings` | 200 `OutletPosSettingsSchema & { canEdit }` · 404 |
| `PATCH /outlets/:outletId/pos-settings` | req `OutletPosSettingsSchema.partial()` (min 1 kunci) → 200 `OutletPosSettingsSchema` · 400/403/404 |

## Dampak data
| Tabel | Baca / tulis | Level |
|---|---|---|
| pos.outlet_pos_settings (tanpa migrasi; upsert lazy) | baca / tulis | outlet |
| platform.audit_log (`pos.pos_settings.update`) · iam.role_permission | tulis / baca | tenant / outlet |

## Pembagian tugas
| Peran | Tugas | Area file |
|---|---|---|
| BE · PR 1 (±120 non-test) | Kontrak `OutletPosSettingsSchema`, `GET/PATCH` + upsert + audit action, test AC1–3 | `packages/contracts/src/pos/`, `apps/api/src/modules/core-pos/`, `apps/api/src/platform/audit/actions.ts` |
| FE · PR 2 (±150 non-test) | Bagian "Kebijakan POS" di `features/outlet-settings/sections/`, hanya-baca bila `!canEdit`, MSW, test AC4 & E2E | `apps/staff/src/features/outlet-settings/sections/`, `apps/staff/src/mocks/`, `apps/staff/e2e/` |
| QA · DevOps | QA: PATCH lintas tenant/outlet, eskalasi Manager (`tests/security/`) · DevOps: — | `tests/security/` |

**Riset.** Moka & Majoo menaruh batasan refund/PIN dan pengaturan transaksi di backoffice per outlet ([Moka PIN Access](https://help.mokapos.com/cara-mengatur-pin-untuk-akses-karyawan), [Majoo Refund](https://majoo.id/panduan-pengguna/detail/152)); nilai default dari riset CORE_POS-009/012.

**Di luar scope:** setelan pajak (CORE_POS-005), metode bayar (CORE_POS-006), setelan shift (CORE_SHIFT-002), batas diskon peran (CORE_IAM-011).
