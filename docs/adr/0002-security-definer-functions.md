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

## Adendum 3 — 2026-12-08 · **Diterima r2** (usulan PM dari CORE_IAM-004/005; r2 = perbaikan atas CHANGES REQUESTED supervisor PR #26; APPROVED supervisor pada uji ulang, disahkan orchestrator 2026-12-08 saat merge PR #26)
_Butir 4, 5c, 8 diubah **Amandemen 1 atas Adendum 3** (di bawah); bila bertentangan, Amandemen 1 yang berlaku._
Sumber `TenantContext` di luar token/job/CLI-baru dan baris audit tanpa tenant. Berlaku untuk CORE_IAM-004 (A) dan CORE_IAM-005/006/008 (B).
Tidak ada pintu transaksi baru: semua tulisan tenant tetap lewat `withTenant`; fungsi `sys_fn` tanpa konteks tenant dipanggil sebagai
**satu statement autocommit** di pool `app` tanpa `set_config`, sebelum `withTenant` dibuka, agar audit/hitungannya tidak ikut rollback.

**A. CLI operator pada tenant yang ada (melengkapi Adendum 2)**
1. `forOperator(tenantId)` di `platform/provisioning` (masuk `MINT_ALLOWED`) hanya menerima keluaran resolver `resolve_tenant_code`; konteks
   tanpa outlet; outlet hanya lewat `outletId` eksplisit (PLATFORM-006/011). Dipakai CORE_IAM-004, PLATFORM-010, CORE_IAM-008, G1-11.
2. **Sentinel UUID nol** (`00000000-0000-0000-0000-000000000000`) untuk audit tanpa tenant (resolve gagal, kunci akun, ganti sandi wajib).
   Ditegakkan di DB, bukan hanya di kode:
   - (a) `platform.current_tenant_id()` = `nullif(nullif(current_setting('app.tenant_id', true), '')::uuid, '<UUID nol>'::uuid)`.
     Perbandingan bertipe `uuid`, bukan teks, agar ejaan lain (huruf besar, `{…}`, tanpa tanda hubung) tidak lolos. Fungsi tetap SQL `STABLE`
     tanpa `SET` supaya di-inline. Akibatnya setiap policy `tenant_id = platform.current_tenant_id()` bernilai NULL untuk UUID nol: `app` tidak
     bisa membaca, dan `WITH CHECK` menolak tulisannya, walau `set_config` diisi UUID nol. `mintTenantContext` yang menolak UUID nol jadi lapis kedua.
   - (b) `platform.tenant` CHECK `id <> UUID nol`. Tulis: hanya fungsi `sys_fn`, lewat policy INSERT `TO sys_fn WITH CHECK (tenant_id = UUID nol
     AND action IN (<daftar action fungsi itu>))`.
   - (c) Baca operator: policy `audit_sentinel_read ON platform.audit_log FOR SELECT TO migrator USING (tenant_id = UUID nol)`, dibaca dari
     shell server. `FORCE RLS` berlaku bagi owner, jadi tanpa policy ini `migrator` melihat 0 baris. Ini pengecualian sempit dari alternatif
     ditolak baris 1 (hanya SELECT, hanya baris sentinel, hanya `audit_log`); test katalog mengunci daftar izin eksplisit policy `TO migrator`: `tenant_platform_write`, `platform_setting_platform_write` (0001) dan `audit_sentinel_read` — policy `TO migrator` lain membuat test gagal.
   - (d) Uji (Testcontainers, role non-superuser): `app` dengan `set_config` UUID nol dalam 3 ejaan → SELECT 0 baris, INSERT ditolak; `migrator`
     membaca baris sentinel tetapi 0 baris tenant; `sys_fn` tidak bisa INSERT `action` di luar daftar.
   - (e) Resolver dan fungsi `sys_fn` tanpa konteks tenant menolak dipanggil di dalam `withTenant`: GUC `app.tenant_id` terisi → `RAISE` 42501
     (`insufficient_privilege`, galat tak terduga menurut Adendum 1 butir 1). Ini menegakkan pola autocommit di atas, sehingga audit sentinel
     tidak ikut rollback transaksi tenant (Usulan 2 PR #29, diterima supervisor).
   - _Klaim r1 dicabut:_ "tidak terlihat `withTenant` mana pun" hanya bersandar pada `mintTenantContext` (kode), dan "dibaca operator lewat
     `migrator`" tidak mungkin tanpa policy (c).
3. Lock kuota/invarian lintas baris tinggal di **facade modul pemilik** (mis. `iam.outlet-quota:<tenant>`), bukan di CLI, agar jalur UI kelak ikut terlindungi.

**B. Login backoffice (akun global) — sumber `TenantContext` keempat**
4. **`forLogin(account: AuthenticatedAccount, tenantId)`** di `platform/auth` (masuk `MINT_ALLOWED`) membangun `{tenantId, userId}` tanpa
   outlet/perangkat. `AuthenticatedAccount` = tipe bermerek (`accountId`, `tokenVersion`, `memberships[]`) yang konstruktornya **hanya** di parser
   `platform/account` atas keluaran `account_login_record(challenge, success=true)` (butir 5a) atau `account_ticket_redeem` (butir 5c). Tidak ada
   fungsi yang mengembalikan keanggotaan dari `accountId` mentah. `tenantId` dari body (`select-tenant`) hanya pemilih di antara `memberships`
   (bukan anggota → 403). Fungsi hanya mengembalikan keanggotaan `active` pada tenant yang tidak `closed`. Test sumber: konstruktor hanya di
   `platform/account/`; `forLogin` hanya dipanggil use case login, select-tenant, dan ganti sandi wajib.
5. **DB tidak memercayai `success` lepas.** argon2id diverifikasi di API (Postgres tidak punya argon2id), jadi DB tidak bisa membuktikan sandi
   benar. Yang diikat DB:
   - (a) **Tantangan sekali pakai.** `account_login_lookup(email)` menulis baris `challenge` (id acak 128 bit, `account_id`, umur 60 dtk) dan
     mengembalikannya bersama hash. `account_login_record(challengeId, success)` mengonsumsinya atomik (`UPDATE … SET consumed_at = now() WHERE
     id = $1 AND kind = 'challenge' AND consumed_at IS NULL AND expires_at > now() RETURNING account_id`). Akun diambil dari challenge, bukan dari
     argumen; challenge tidak sah/terpakai → `{ok:false}` tanpa keanggotaan.
   - (b) **Hitungan pesimis.** `lookup` menaikkan `failed_login_count` sebelum hash keluar; hanya `record(challenge, true)` yang me-reset.
     `record` yang dilewati (crash, bug) tetap terhitung gagal; akun terkunci tidak mendapat hash/challenge, jadi `success` tidak bisa diklaim.
   - (c) **`loginTicket` sekali pakai.** Bila login butuh langkah lanjut (pilih tenant, ganti sandi wajib), `record(…, true)` menulis baris
     `ticket` (`jti`, `account_id`, umur 5 mnt) dan API menandatangani `{aid, tokenVersion, jti}`. `account_ticket_redeem(jti, aid)` mengonsumsi
     `jti` dengan pola (a) dan menolak bila `tokenVersion` ≠ `account.token_version`. Keluaran: `AuthenticatedAccount` + `email` akun itu (cek
     `contains_identity` kebijakan sandi, CORE_IAM-006) + `nextJti`, tiket pengganti yang **mewarisi `expires_at` tiket asal** (rantai tidak
     memperpanjang umur 5 mnt sejak login). API hanya menandatangani `nextJti` bila langkah gagal dan boleh diulang (422 ganti sandi wajib →
     `changeTicket` baru); selain itu tiket pengganti dibiarkan kedaluwarsa.
   - (d) Tabel `platform.account_login_grant` (`id`, `kind` challenge|ticket, `account_id`, `expires_at`, `consumed_at`, `created_at`): tanpa
     `tenant_id` (allowlist K11 seperti `platform.account`); `app` tanpa GRANT; `sys_fn` INSERT + UPDATE(`consumed_at`) lewat policy sempit;
     dibersihkan job F1-PLT-8. Umur 60 dtk / 5 mnt = konstanta keamanan platform, bukan setelan kafe.
   - Batas: kode jahat di proses API tetap bisa memanggil `lookup` → `record(true)`; itu di luar model ancaman karena proses API sudah memegang
     hak `app`. Yang ditutup: klaim tanpa `lookup`, pemakaian ulang challenge/tiket, dan lolos dari kunci. Pemanggil dibatasi test sumber (butir 9).
6. Konteks `forLogin` hanya untuk transaksi penerbitan sesi: baca `iam.user` (harus `active`), tulis `auth_session`, audit
   `auth.backoffice_login`. Setelah sesi terbit, konteks berikutnya selalu dari token (`tid`), seperti biasa.
7. **Pengecualian butir 3 Keputusan untuk fungsi login** (`account_login_lookup/record`, `account_ticket_redeem`, `account_auth_state`):
   - (a) `lookup` boleh mengembalikan `password_hash` satu akun yang diminta, **hanya** bila akun `active` dan tidak terkunci. Email tak dikenal,
     akun `disabled`, atau terkunci → `{ok:false}` tanpa hash dan tanpa challenge.
   - (b) Audit per panggilan diganti hitungan gagal di baris akun (`failed_login_count` → `login_locked_until`, rate-limit per kunci = akun) +
     audit saat terkunci (UUID nol) + audit sesi terbit (tenant). Rate-limit per IP di tepi (Cloudflare) dan API.
   - (c) **Setiap gagal login dicatat di log aplikasi** (OWASP Logging [5]): IP, `HMAC-SHA256(email ternormalisasi, kunci log)` (bukan email
     mentah; bukan hash tanpa kunci yang bisa dikamus), alasan internal (`unknown`/`bad_password`/`locked`/`disabled`; sumbernya `reason` dari `lookup`/`record`, Am. 1 butir 2), id permintaan; tanpa sandi
     atau hash. Kunci log = rahasia env `LOGIN_LOG_HMAC_KEY` (base64, ≥32 byte, berbeda per lingkungan; divalidasi EnvSchema saat
     CORE_IAM-005; didokumentasikan di `.env.example` + runbook, PR #42).
   - (d) Keluaran `email` hanya untuk akun yang dibuktikan (tiket di 5c, atau `aid` dari Bearer backoffice terverifikasi untuk
     `account_auth_state`, dipakai ganti sandi sukarela → `lookup`); tidak pernah dicatat mentah di log (pakai HMAC butir 7c).
   - Fungsi yang **mengubah** akun (`account_change_password`, `account_reset_password`) tetap mengaudit setiap panggilan.
8. **Respons seragam (menutup oracle enumerasi).** Email tak dikenal, sandi salah, akun terkunci, dan akun `disabled` → semua **401
   `INVALID_CREDENTIALS`** dengan isi dan pesan sama ("Email atau kata sandi salah. Setelah beberapa kali gagal, akun dikunci sementara."). Bila
   tidak ada hash, API tetap memverifikasi argon2id terhadap hash tiruan agar waktunya setara [6]. **Tidak ada 423 `ACCOUNT_LOCKED`.**
   - _Alasan:_ 423 hanya muncul untuk email yang ada, jadi membocorkan email Owner.
   - _Alternatif ditolak:_ (i) kunci palsu untuk email tak dikenal: butuh penghitung per email tak dikenal (state baru) dan tetap bocor lewat
     perilaku yang tidak konsisten; (ii) 423 hanya bila sandi benar saat terkunci: butuh hash keluar untuk akun terkunci (melanggar 7a).
   - _Risiko residual (diterima Fase 1): DoS kunci Owner._ Penyerang yang tahu email Owner bisa menguncinya berulang. Pembatas: kunci sementara
     (`auth.password_lock_minutes`), rate-limit per IP di tepi + API, pemulihan lewat operator **CORE_IAM-008** (reset sandi sekaligus membuka
     kunci, `--note`, audit). Ditinjau ulang (kunci per akun+IP, atau Cloudflare Turnstile Rp0) pada insiden kunci pertama atau tenant >10.
9. Penegakan: test katalog butir 5 Keputusan mencakup semua fungsi `account_*`/resolver (pemilik `sys_fn`, `search_path`, EXECUTE hanya `app`);
   test sumber membatasi pemanggil fungsi `account_*` ke `platform/account/` (dan `platform/provisioning/` untuk reset operator).

*Alternatif ditolak:* (i) token login sementara berisi `tid` lalu konteks "dari token" — tetap butuh membership yang diverifikasi, hanya
memindahkan masalah dan menambah jenis token; (ii) fungsi `sys_fn` yang menulis `auth_session` sendiri — memperluas hak `sys_fn` ke tabel
tenant dan menduplikasi logika rotasi PLATFORM-005; (iii) tabel audit platform terpisah untuk baris tanpa tenant — tabel/GRANT/redaksi
kedua untuk ±3 action, ditinjau ulang bila action UUID nol > 10 atau saat UI admin (Adendum 1 butir 5); (iv) verifikasi sandi di DB
(`pgcrypto crypt`) — hanya bcrypt/MD5, bukan argon2id (keputusan stack).

## Amandemen 1 atas Adendum 3 — 2026-12-08 · **Diterima** (review supervisor CORE_IAM-005, PR #46/#49/#50; disahkan orchestrator 2026-12-08)
Mengganti butir 4 (cara memilih tenant), 5c (signature `account_ticket_redeem`), dan 8 (nama kode galat); menambah aturan izin backoffice.
1. **Pilih tenant lewat tiket bertanda tangan per tenant (mengganti butir 4, kalimat `tenantId` dari body).** `POST /auth/login` yang butuh
   pilih tenant mengembalikan `tenants[]`; tiap elemen membawa `loginTicket` yang ditandatangani server dengan klaim `{aid, tokenVersion, jti,
   tid}`. `tid` hanya diambil dari keanggotaan yang dibuktikan DB (keluaran `record`, butir 5a); semua tiket satu login berbagi **satu `jti`
   sekali pakai**, jadi menukar satu tiket membatalkan yang lain. `POST /auth/select-tenant {loginTicket}` **tanpa `tenantId` di body**
   (QA-E3-02 tetap tertutup: tenant tidak pernah dari input pengguna). Redeem mengecek ulang keanggotaan `active` + tenant tidak `closed` pada
   `tid` → bukan anggota lagi → **403 `NOT_A_MEMBER`** (tiket tetap terkonsumsi). `forLogin(account, tid)` menerima `tid` dari tiket terverifikasi.
2. **Signature fungsi (mengganti butir 5c).** `account_ticket_redeem(jti, aid, tokenVersion, next)`: `tokenVersion` dari tiket bertanda tangan
   (DB membandingkannya dengan `account.token_version`, bukan nilai dari API di luar tiket); `next` = boolean, tiket pengganti (`nextJti`) hanya
   ditulis bila `true` (langkah boleh diulang, mis. 422 ganti sandi wajib), sehingga tidak ada baris tiket pengganti yatim. `lookup`/`record`
   mengembalikan `reason` internal (`unknown`/`bad_password`/`locked`/`disabled`) **hanya untuk log butir 7c**; tidak pernah masuk respons,
   dan test membuktikan body + status identik untuk keempat alasan. Refresh JWT backoffice membawa klaim `aid`; rotasi refresh menolak bila
   `aid` ≠ `auth_session.account_id`.
3. **Kode galat login backoffice = `LOGIN_FAILED` (mengganti nama kode di butir 8; isi lain tetap).** Tetap 401, body dan pesan identik untuk
   semua kegagalan, tanpa `details`, tanpa 423, hash tiruan tetap. `INVALID_CREDENTIALS` tetap milik login PIN (bentuk `details`
   `{attemptsLeft}`, CORE_IAM-001/002). Prinsip: **satu kode galat = satu bentuk `details`**. CORE_IAM-006 (sandi lama salah) memakai `LOGIN_FAILED`.
4. **Route backoffice berizin ditolak fail-closed.** Token backoffice tidak membawa outlet, sedangkan `@RequiresPermission` dievaluasi per
   outlet. Sampai pola izin per outlet untuk backoffice dijadwalkan (BACKLOG G1-5a, prasyarat endpoint backoffice berizin pertama), route
   ber-audience backoffice dengan `@RequiresPermission` → **403** fail-closed, tidak pernah lolos tanpa cek. Test CI memindai metadata semua
   route terdaftar: route backoffice + `@RequiresPermission` tanpa penanganan pola itu → test gagal.

*Alternatif ditolak:* (i) `tenantId` di body + cek keanggotaan (Adendum 3 r2) — tenant tetap berasal dari input pengguna, bertentangan dengan
aturan wajib dan QA-E3-02; (ii) satu tiket berisi daftar `tid` — butuh pemilih dari body lagi; (iii) mempertahankan `INVALID_CREDENTIALS`
dengan `details` opsional — klien tidak bisa memvalidasi satu skema per kode; (iv) izin backoffice = izin di semua outlet tenant — memberi
Manager satu outlet hak di outlet lain.

## Amandemen 2 atas Adendum 3 — 2026-12-14 · **Diterima** (usulan supervisor, review PR #94 / QA-I006-02; disahkan orchestrator 2026-12-14)
Menambah `account_forced_password_hash(jti, aid, tokenVersion)` ke daftar pengecualian butir 7 dan melengkapi 7a:
1. Fungsi ini boleh mengembalikan `password_hash` **hanya** atas `ticket` yang belum dikonsumsi dan belum kedaluwarsa milik akun itu, akun
   `active` + `must_change_password` + `token_version` sama; selain itu `{ok:false}`. Di konteks tenant → `42501`.
2. Tanpa audit per panggilan dan tanpa hitungan gagal. Kunci login tidak berlaku: tiket hanya terbit setelah sandi benar (butir 5c).
   Sandi salah → API menghanguskan tiket tanpa pengganti, 401 seragam, dan mencatat `auth.password_change_failed` di log aplikasi
   (`accountId` + alasan internal; tanpa email, sandi, atau hash).

*Alternatif ditolak:* (i) memakai `account_login_lookup` di mode wajib — menaikkan hitungan gagal dan menulis challenge yang tak terpakai;
(ii) klaim `same_as_current` dari klien saja — sandi sementara bisa dipertahankan lewat `currentPassword` palsu (QA-I006-02).

## Sumber
1. PostgreSQL 16, Row Security Policies (`FORCE ROW LEVEL SECURITY` untuk owner; `BYPASSRLS`):
   https://www.postgresql.org/docs/16/ddl-rowsecurity.html
2. PostgreSQL 16, CREATE FUNCTION, *Writing SECURITY DEFINER Functions Safely*:
   https://www.postgresql.org/docs/16/sql-createfunction.html#SQL-CREATEFUNCTION-SECURITY
3. AWS RDS, master user & role (tanpa superuser penuh):
   https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/Appendix.PostgreSQL.CommonDBATasks.Roles.html
4. PostgreSQL 16, ALTER FUNCTION (ganti owner butuh `SET ROLE` ke owner baru + CREATE di schema):
   https://www.postgresql.org/docs/16/sql-alterfunction.html
5. OWASP Logging Cheat Sheet (data yang tidak boleh dicatat; pseudonimisasi):
   https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html
6. OWASP Authentication Cheat Sheet (pesan galat generik, waktu respons setara, penguncian akun):
   https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html
