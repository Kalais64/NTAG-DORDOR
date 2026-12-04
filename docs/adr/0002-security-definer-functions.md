# ADR-002 — Fungsi `SECURITY DEFINER` (pemilik `sys_fn`)
_2026-12-02 · Status: **Diterima** (usulan supervisor, disetujui orchestrator) · Terkait: ARCHITECTURE §4, ERD `platform.*`,
ADR-001, PLATFORM-001, PLATFORM-004, story pairing CORE_DEVICE_

## Konteks
- Beberapa operasi harus melintasi batas tenant atau menyentuh tabel platform tanpa konteks tenant: provisioning tenant
  (BP-01.S1), penebusan `pairing_code` (perangkat belum punya tenant), dan akses `platform.account` (role `app` tanpa SELECT).
- ARCH §4 menyebut "role `migrator` / fungsi `SECURITY DEFINER`" tanpa menetapkan pemilik fungsi.
- `FORCE ROW LEVEL SECURITY` juga berlaku bagi **owner tabel** (`migrator`) [1]. Agar fungsi milik `migrator` jalan,
  policy harus `TO migrator` di banyak tabel. Itu terlalu luas, karena migrator memiliki semua tabel.
- Fungsi `SECURITY DEFINER` rawan dibajak lewat `search_path`, dan secara bawaan bisa dieksekusi `PUBLIC` [2].

## Keputusan
1. **Role khusus `sys_fn`**: `NOLOGIN`, `NOBYPASSRLS`, bukan owner tabel. Dibuat oleh bootstrap infra (bukan migrasi,
   sesuai DoD tanpa `CREATE ROLE`), bersama `migrator`/`app`/`sys_relay`. `migrator` diberi keanggotaan `sys_fn`
   (`INHERIT FALSE`) hanya agar bisa `ALTER FUNCTION … OWNER TO sys_fn`.
2. **Hak `sys_fn` sempit per tabel:** GRANT hanya kolom/aksi yang dipakai fungsinya, ditambah policy RLS `TO sys_fn`
   per tabel dengan predikat sesempit mungkin (mis. hanya baris `pairing_code` berstatus `issued` dan belum kedaluwarsa).
3. **Pola wajib setiap fungsi:**
   - `SECURITY DEFINER` + `SET search_path = pg_catalog, <schema>` (pg_temp terakhir/tidak ada); nama objek dikualifikasi schema.
   - `REVOKE EXECUTE … FROM PUBLIC`; `GRANT EXECUTE` hanya ke `app`.
   - **Audit:** setiap pemanggilan (berhasil/ditolak) menulis `audit_log` di dalam fungsi; penolakan bisnis lewat nilai kembali (Adendum 1).
   - **Rate-limit:** per kunci (IP/perangkat/aktor) di dalam fungsi, dihitung dari `audit_log` (Adendum 1), selain rate limit di API.
   - Input divalidasi di fungsi; keluaran minimal (id/token, bukan baris penuh).
4. **Pemakai:** provisioning tenant (PLATFORM-004) dan penebusan `pairing_code` (story pairing CORE_DEVICE). Akses
   `platform.account` (login global) memakai pola yang sama.
5. **Penegakan:** test katalog (lanjutan PLATFORM-001) gagal bila fungsi `SECURITY DEFINER` dimiliki selain `sys_fn`,
   tanpa `search_path` terkunci, atau `PUBLIC` masih punya EXECUTE.

## Alternatif ditolak
| Alternatif | Alasan ditolak |
|---|---|
| Fungsi milik `migrator` + policy `TO migrator` | Owner semua tabel; policy jadi pintu lebar ke seluruh data |
| Role ber-`BYPASSRLS` sebagai pemilik | Mematikan dinding tenant untuk seluruh isi fungsi |
| Operasi lintas tenant di aplikasi dengan role `app` | `app` butuh hak lintas tenant; melanggar "tenant hanya dari token" |
| Koneksi admin terpisah di API | Kredensial kuat di proses API; sulit diaudit |

## Konsekuensi
- (+) Hak lintas tenant terkurung di fungsi kecil yang teraudit dan diuji katalog.
- (−) Tambah satu role di bootstrap (devops) dan policy per tabel. Jalan di RDS: role biasa, tanpa superuser [3].
- Tindak lanjut: devops (role `sys_fn` di bootstrap), BA (PLATFORM-004, AC katalog fungsi di PLATFORM-001, story pairing),
  BE (fungsi + test).

## Adendum 1 — 2026-12-02 (review PLATFORM-004 oleh supervisor, disetujui orchestrator)
Berlaku untuk provisioning (PLATFORM-004) dan pairing.
1. **Tolak lewat nilai kembali, bukan `RAISE`.** Penolakan bisnis (kode dipakai, kuota habis, kode pairing salah) menulis
   audit `result=rejected` lalu mengembalikan `{ok:false, code}`. `RAISE` membatalkan transaksi beserta audit-nya, sehingga
   rate-limit tidak bisa menghitung kegagalan (dibuktikan supervisor di PG16). `RAISE` hanya untuk galat tak terduga.
2. **Rate-limit dari `audit_log`:** policy `TO sys_fn` FOR SELECT per `action` milik fungsi itu, dengan GRANT SELECT kolom
   terbatas (`action`, `occurred_at`, ditambah kunci rate-limit bila perlu). Tidak ada tabel penghitung terpisah.
   Fungsi **wajib** memanggil `pg_advisory_xact_lock(<kunci per action>)` di awal, sebelum menghitung. Tanpa lock ini, 3 sesi
   paralel lolos bersamaan (dibuktikan supervisor di PG16, ronde 2).
3. **Urutan migrasi kepemilikan fungsi:** `REVOKE EXECUTE … FROM PUBLIC` + `GRANT EXECUTE … TO app` → `GRANT CREATE ON
   SCHEMA … TO sys_fn` → `ALTER FUNCTION … OWNER TO sys_fn` → `REVOKE CREATE … FROM sys_fn`. *Ralat ronde 2:* setelah
   ALTER OWNER, `migrator` (`INHERIT FALSE`) tidak mewarisi hak owner [4], jadi GRANT/REVOKE berikutnya dijalankan lewat
   `SET ROLE sys_fn … RESET ROLE`. Mengubah isi fungsi = ulangi urutan `GRANT CREATE` → `SET ROLE sys_fn` +
   `CREATE OR REPLACE FUNCTION` → `RESET ROLE` → `REVOKE CREATE`.
4. **Sumber `TenantContext` ketiga: CLI operator.** Selain token dan payload job, konteks boleh dibuat oleh factory di
   `platform/provisioning` untuk perintah CLI di server (tenant id dibuat CLI, bukan diambil dari input bebas). Tidak ada
   endpoint HTTP untuk provisioning.
5. **Pemicu UI admin Seduhin:** lebih dari 10 tenant **atau** ada operator kedua. Sebelum itu cukup CLI.
6. **Konflik unik** (kode tenant, email, kode pairing): `INSERT … ON CONFLICT DO NOTHING` lalu periksa `ROW_COUNT`
   (`GET DIAGNOSTICS`). Bila 0 → audit `rejected` + `{ok:false, code}`. Tidak ada SELECT lebih dulu, karena celah antara cek
   dan tulis bisa dibalap sesi lain.

## Adendum 2 — 2026-12-04 (seleksi fitur F5, usulan supervisor, disetujui orchestrator)
Berlaku untuk perintah CLI operator pada tenant yang **sudah ada**: reset kata sandi (G1-9), izin & batas diskon per peran dan
aktif/nonaktif modul per outlet (G1-11, C4). Daftar story: `docs/BACKLOG.md`.
1. **Tenant dicari server dari `--tenant-code`.** Operator tidak pernah memasukkan `tenant_id`. Factory `platform/provisioning`
   me-resolve kode lewat fungsi `sys_fn` (pola ADR-002: `search_path` terkunci, `REVOKE … FROM PUBLIC`), lalu membangun
   `TenantContext` dari id hasil server. Kode tidak ditemukan → keluar dengan galat, tanpa perubahan. Outlet dipilih lewat kode
   outlet yang di-resolve di dalam `withTenant` (RLS), jadi tidak bisa menunjuk outlet tenant lain.
2. **`--note` wajib** (alasan/permintaan Owner); kosong → ditolak sebelum transaksi dibuka.
3. **Audit** dalam transaksi yang sama: `actor_label=platform-cli`, `reason` = note, `before`/`after`, `result`. Penolakan bisnis
   (mis. aktivasi melanggar matrix BR-01-3) mengikuti Adendum 1 butir 1 (audit `rejected` + `{ok:false, code}`).
4. **Batas tetap:** hanya dari shell server (tanpa endpoint HTTP); tenant context tetap tidak pernah dari input pengguna aplikasi.
   CLI tetap sumber `TenantContext` ketiga (Adendum 1 butir 4); pemicu UI admin tetap Adendum 1 butir 5.
5. **Hak & pemanggil resolver kode → id.** `EXECUTE` fungsi resolver hanya `GRANT … TO app`; `PUBLIC`, `sys_relay`, dan role lain
   tidak punya (test katalog butir 5 Keputusan diperluas: resolver hanya boleh di-EXECUTE `app`). Karena API dan CLI sama-sama login sebagai `app`, batas pemanggil ditegakkan di
   kode: hanya file di `platform/provisioning/` yang boleh memanggil resolver, dibuktikan test sumber dengan daftar izin eksplisit
   (pola `MINT_ALLOWED` di `platform/tenancy/tenant-context-sources.test.ts`, test gagal bila daftar kosong atau ada pemanggil
   lain). Fungsi hanya mengembalikan id (bukan baris), mengaudit setiap panggilan, dan memakai rate-limit Adendum 1 butir 2, jadi
   modul aplikasi tidak bisa mengenumerasi kode tenant. *Alternatif ditolak:* role login khusus CLI (pagar di DB lebih kuat, tetapi
   kredensial dan bootstrap baru); ditinjau ulang bersama pemicu UI admin (Adendum 1 butir 5).
6. **Advisory lock per tenant.** Setiap perintah CLI mengambil `pg_advisory_xact_lock(<kunci 'platform-cli' + tenant_id>)` di awal
   transaksi, setelah resolve dan sebelum membaca state. Dua perintah paralel pada tenant yang sama (mis. mematikan modul induk
   sambil mengaktifkan turunannya, atau dua reset kata sandi) berjalan berurutan, sehingga cek matrix BR-01-3 dan audit
   `before`/`after` tidak dibalap. Rate-limit di dalam fungsi `sys_fn` tetap memakai lock per `action` (Adendum 1 butir 2).

## Sumber
1. PostgreSQL 16, Row Security Policies (`FORCE ROW LEVEL SECURITY` untuk owner; `BYPASSRLS`):
   https://www.postgresql.org/docs/16/ddl-rowsecurity.html
2. PostgreSQL 16, CREATE FUNCTION, *Writing SECURITY DEFINER Functions Safely*:
   https://www.postgresql.org/docs/16/sql-createfunction.html#SQL-CREATEFUNCTION-SECURITY
3. AWS RDS, master user & role (tanpa superuser penuh):
   https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/Appendix.PostgreSQL.CommonDBATasks.Roles.html
4. PostgreSQL 16, ALTER FUNCTION (ganti owner butuh `SET ROLE` ke owner baru + CREATE di schema):
   https://www.postgresql.org/docs/16/sql-alterfunction.html
