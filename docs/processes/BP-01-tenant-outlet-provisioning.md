# BP-01 Tenant & Outlet Provisioning
**Tujuan:** brand (tenant) dan cabangnya siap bertransaksi: profil, staf & hak akses, modul aktif, pajak, metode bayar, perangkat.
**Aktor:** Operator platform (founder), Owner brand, Manager outlet. **Pemicu:** kafe baru ikut pilot/berlangganan; owner
menambah outlet, staf, perangkat, atau mengubah modul/pajak. **Fase:** 1.

```mermaid
flowchart LR
  S1[Operator buat tenant + akun owner] --> S2[Owner buat outlet] --> S3[Atur pajak, SC, setelan shift]
  S3 --> S4[Aktifkan modul per outlet] --> S5[Staf, peran, PIN]
  S5 --> S6[Kode pairing sekali pakai → perangkat & printer] --> S7[Metode bayar & kunci BYO] --> R((Outlet siap))
  S8[Operator ubah status langganan] -.-> S1
```

| Langkah | Uraian | Modul pemilik |
|---|---|---|
| BP-01.S1 | Operator membuat tenant, langganan trial, akun global owner + keanggotaan tenant (fungsi teraudit `SECURITY DEFINER` milik `sys_fn`, ADR-002, dengan batas per jam), peran bawaan (facade core-iam), dalam satu transaksi | platform, core-iam |
| BP-01.S2 | Outlet dibuat (kode, nama, zona waktu, jam tutup hari, NPWPD, header/footer struk berisi alamat) berstatus `setup` → audit + `OutletCreated`. Fase 1: operator lewat CLI teraudit atas permintaan Owner (CORE_IAM-004); form Owner ditunda. Pendengar `OutletCreated` mengisi setelan bawaan (S3, S7) | core-iam |
| BP-01.S3 | Owner meninjau setelan outlet yang terisi default (ERD §5): pajak & SC (BR-01-7), setelan shift & hari usaha (kas awal, toleransi selisih, batas kas keluar, hitung buta, tutup hari otomatis). Semua field `outlet_tax_settings` dalam satu form | core-pos, core-shift |
| BP-01.S4 | Aktivasi modul opsional per outlet (Fase 1: operator lewat CLI teraudit atas permintaan Owner; toggle backoffice ditunda) menulis `platform.outlet_module`, dicek terhadap matrix di `packages/contracts` (satu sumber, direncanakan F1-PLT-5; BR-01-3), diaudit, dan memancarkan outbox `OutletModuleEnabled`/`OutletModuleDisabled` dalam transaksi yang sama; modul pendengar menyiapkan data awalnya secara idempoten (mod-kds: stasiun bawaan, BR-05-1). Owner lalu mengisi konfigurasinya: setelan modul (`outlet_module.config`), denah area & meja + QR, stasiun KDS, koneksi aggregator, bagan akun & aturan posting akuntansi | platform, mod-* |
| BP-01.S5 | Owner/manager mengundang staf (akun global bila perlu backoffice), peran, izin, PIN, penugasan outlet | core-iam, platform |
| BP-01.S6 | Manager membuat kode pairing sekali pakai; perangkat (POS, layar KDS, Print Station) menukarnya; daftar printer & rute cetak. Pairing POS memanggil `CoreIam.recordPosDevicePaired(tx)` (BR-01-2) | core-device (+core-iam via facade), platform |
| BP-01.S7 | Owner meninjau metode bayar outlet (bawaan terisi idempoten saat `OutletCreated`: Tunai, QRIS statis, EDC aktif; GoFood/GrabFood/ShopeeFood nonaktif; ERD §4) dan mengaktifkan yang dipakai; mengisi & memverifikasi kunci Midtrans (BYO) | core-pos |
| BP-01.S8 | Operator mengubah status tenant/langganan (aktif, menunggak, ditangguhkan, ditutup), kuota outlet, dan setelan platform (BR-01-9/10/13) | platform |

## Aturan bisnis
- **BR-01-1** Tenant = brand. Menu, resep, pelanggan, staf, pemasok milik tenant; transaksi, shift, stok, meja, perangkat milik outlet.
- **BR-01-2** Jumlah outlet yang belum `closed` (`setup`, `active`, `temporarily_closed`) ≤ kuota langganan tenant (`subscription.outlet_quota`, default 1, diatur admin Seduhin per tenant); dicek saat outlet dibuat, sehingga kuota tidak bisa dilewati lewat outlet `setup`. Outlet baru berstatus `setup` sampai ada ≥1 perangkat POS dan ≥1 kasir.
  Transisi `setup → active` hanya dilakukan core-iam: core-device memanggil facade `CoreIam.recordPosDevicePaired(tx)` di transaksi pairing
  POS (mengisi `outlet.first_pos_paired_at`), dan penugasan kasir di core-iam memeriksa ulang syarat yang sama. `active` tidak turun otomatis.
- **BR-01-3** Modul inti selalu aktif. Modul opsional mengikuti Module Dependency Matrix (satu sumber: `packages/contracts`, direncanakan di F1-PLT-5, belum ada di kode): mengaktifkan
  ditolak bila tujuan tepi kerasnya belum aktif; menonaktifkan modul induk ditolak selama turunannya aktif. Setiap perubahan
  `outlet_module` diaudit dan memancarkan `OutletModuleEnabled`/`OutletModuleDisabled` (outbox, transaksi yang sama).
- **BR-01-4** Menonaktifkan modul menyembunyikan UI/endpoint, data tetap disimpan; mengaktifkan lagi tidak memproses ulang event selama nonaktif.
- **BR-01-5** Setiap tenant punya ≥1 owner aktif; owner tidak bisa mencabut peran owner terakhir.
- **BR-01-6** Peran bawaan: Owner, Manager, Kasir, Barista/Dapur, Pelayan. Izin per peran (`role_permission`) default sesuai matriks
  bawaan (satu sumber `defaultRoles`; sync hanya menambah izin bawaan baru, tidak mengembalikan izin yang dicabut). Fase 1: editor peran
  ditunda dan belum ada peran baru; perubahan izin/batas diskon per kafe dilakukan operator Seduhin lewat CLI teraudit atas permintaan
  Owner. Izin modul opsional didaftarkan modulnya sendiri. Default izin sensitif (void, refund, diskon manual di atas
  batas, ubah harga, buka laci tanpa transaksi, setujui selisih kas/kas keluar, ubah pajak/setelan, ubah hak akses, penyesuaian poin manual,
  buka kunci PIN staf `iam.pin.unlock`) hanya Owner/Manager. Tukar poin (`crm.redeem`) default Owner, Manager, Kasir.
- **BR-01-7** Setelan pajak: default exclude, PB1 10%, SC 0%, dasar SC setelah diskon [S1], SC kena PB1, pembulatan tunai nonaktif
  (kelipatan 100); dapat diatur Owner per outlet. Rentang: include/exclude; PB1 0–10% (batas UU 1/2022 [S2]); SC 0–100%; dasar SC
  setelah/sebelum diskon; SC kena PB1 ya/tidak; pembulatan nonaktif/ke bawah, kelipatan 100/500/1.000.
  Outlet di bawah ambang PBJT daerah (mis. DKI ≤Rp42 jt/bln [S1]) mengatur tarif 0%.
- **BR-01-8** Perubahan setiap setelan (daftar lengkap: `docs/data/ERD.md` §5), harga, peran/izin tercatat di audit log;
  setelan pajak hanya berlaku untuk order baru.
- **BR-01-9** Identitas login = **akun global** (email + kata sandi) yang punya keanggotaan di satu atau lebih tenant. Setelah login,
  pengguna memilih tenant dari keanggotaannya; token hanya memuat tenant yang keanggotaannya terverifikasi server.
  Kata sandi minimal 15 karakter (setelan platform `auth.password_min_length`, rentang 15–64; NIST SP 800-63B-4 untuk sandi faktor
  tunggal; dinormalisasi NFC), tanpa aturan komposisi, ditolak bila seluruhnya sama dengan sandi umum atau dengan email/nama brand (dan
  turunan sederhananya). Salah kata sandi 10× (setelan `auth.password_max_attempts`, 5–100) → akun dikunci 15 menit
  (`auth.password_lock_minutes`, 5–1.440); semua kegagalan login (termasuk akun terkunci/nonaktif/email tak dikenal) dijawab dengan pesan
  seragam agar email tidak bisa ditebak, dan reset oleh operator sekaligus membuka kunci (ADR-002 Adendum 3). Kata sandi sementara (provisioning,
  reset operator) wajib diganti sebelum akses apa pun; ganti/reset kata sandi mengakhiri sesi backoffice lain akun itu (CORE_IAM-005/006/008).
  Staf POS boleh tanpa akun global: pilih nama + PIN 6 digit (aturan sistem) di perangkat terpasang. Salah PIN
  sebanyak batas percobaan (default 5, rentang 3–10) → PIN terkunci selama durasi kunci (default 15 menit, rentang 5–60) atau dibuka lebih awal
  oleh pemegang izin `iam.pin.unlock` (BR-01-6, teraudit); batas dan durasi = setelan platform `auth.pin_*` yang diatur admin Seduhin (parameter keamanan, sama untuk semua kafe).
  Gagal PIN **beruntun** seorang staf (tidak direset oleh kunci sementara, hanya oleh login sukses staf itu, buka kunci, atau reset PIN)
  mencapai batas blokir (default 10, rentang 3–10 dan ≥ batas percobaan; PIN diverifikasi server = *memorized secret*,
  [NIST SP 800-63B §5.2.2 / rev4 §3.2.2](https://pages.nist.gov/800-63-3/sp800-63b.html) membatasi ≤100; default 10 lebih ketat) → PIN **diblokir** sampai dibuka pemegang `iam.pin.unlock` (bukan diri sendiri) atau PIN direset.
  Gagal PIN semua staf di satu perangkat mencapai batas perangkat (default 20 per jendela `auth.pin_lock_minutes`, rentang 10–100) → semua
  login PIN di perangkat itu ditunda sampai jendela berakhir (cegah tebak PIN bergiliran antar nama). Ketiganya teraudit (CORE_IAM-002).
  Staf yang dinonaktifkan atau dicabut dari outlet ditolak pada request berikutnya walau token masih berlaku (CORE_IAM-003).
- **BR-01-10** Pairing: manager membuat kode sekali pakai (aturan sistem) untuk outlet tertentu; masa berlaku default 10 menit
  (rentang 5–30) dan batas percobaan default 5 (rentang 3–10), setelan platform yang diatur admin Seduhin. Server menukarnya lewat
  fungsi teraudit. Kode tenant/outlet saja tidak pernah memberi akses.
- **BR-01-11** Satu perangkat terpasang ke tepat satu outlet. Pencabutan ada dua jenis (ADR-003 #11): **pensiun** (`retiring`) — hanya
  sinkron antrean yang diterima sampai antrean kosong atau masa kuras habis (default 72 jam, dapat diatur Owner per outlet, rentang 1–168),
  lalu `revoked`; **dicuri** — langsung `revoked`, semua request ditolak, antrean di perangkat dianggap hilang (Manager mencatat kas
  manual), dan staf yang login PIN di perangkat itu dalam jendela offline wajib reset PIN. Perangkat yang dicabut tidak bisa login lagi;
  order tunai yang dibuat sebelum waktu pencabutan tetap diterima saat sinkron dengan flag `device_revoked`.
- **BR-01-12** Kunci BYO disimpan terenkripsi, hanya owner yang mengubah, ditampilkan tersamar, tidak pernah dikirim ke perangkat.
  Metode Midtrans aktif hanya setelah verifikasi kunci berhasil.
- **BR-01-13** Status langganan: `past_due` → banner peringatan selama masa tenggang (default 7 hari, rentang 0–30), operasi normal;
  lalu tenant `suspended` → backoffice hanya-baca; shift & hari usaha baru diblokir; shift yang sedang terbuka boleh diselesaikan
  (default `finish_open_shift`, pilihan lain `block_all` = semua transaksi langsung diblokir). Masa tenggang dan perilaku suspended
  adalah setelan platform yang diatur admin Seduhin, bukan kafe. Ekspor data selalu tersedia (aturan sistem).

## Pengecualian
- Outlet ditutup permanen saat masih ada shift/order terbuka → ditolak sampai ditutup/di-void.
- Verifikasi kunci Midtrans gagal → metode tetap nonaktif; outlet tetap bisa tunai/QRIS statis/EDC.
- Kode pairing kedaluwarsa/salah berulang → ditolak; batas percobaan per IP & per outlet.
- Perangkat hilang → manager mencabut dari backoffice; sesi perangkat langsung tidak berlaku.
- Modul dinonaktifkan saat ada tiket KDS/aktivitas terbuka → tiket dibiarkan selesai, tidak ada tiket baru.

## Domain event
`TenantProvisioned`, `OutletCreated`, `OutletModuleEnabled`, `OutletModuleDisabled`, `TaxSettingsChanged`, `DevicePaired`, `DeviceRevoked`.

## Modul opsional nonaktif
MOD_KDS nonaktif → tidak ada stasiun; rute cetak hanya struk. MOD_TABLE_QR nonaktif → tidak ada denah meja/QR.
MOD_DELIVERY nonaktif → tidak ada koneksi aggregator.

## Android vs iPad
Pairing lewat PWA di keduanya. iPad wajib dipasang ke Home Screen sebelum pairing (penyimpanan offline persisten).
Print Station harus Android; printer Bluetooth/USB hanya bisa dipasang ke perangkat Android; iPad memakai printer AirPrint
atau meneruskan ke Print Station.
