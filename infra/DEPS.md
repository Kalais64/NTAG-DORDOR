# Pengesahan dependensi (devops)

Aturan: versi exact di catalog `pnpm-workspace.yaml` (`catalogMode: strict`, `savePrefix: ''`), lisensi permisif,
umur rilis ≥ `minimumReleaseAge: 1440` (1 hari) saat dikunci, skrip install dependensi diblokir kecuali disahkan
(`allowBuilds`), izin lain pnpm 12 (agent skills) lewat `permissions`. Sumber: metadata registry npm
(`license`, `time[versi]`, `scripts`) dan `pnpm install --frozen-lockfile` ("Lockfile passes supply-chain policies").

## 2026-12-05 — catalog FE dari PR #5 (`48f7170`) + transitif

| Paket                                          | Versi    | Lisensi    | Rilis             | Skrip install       | Keputusan                      |
| ---------------------------------------------- | -------- | ---------- | ----------------- | ------------------- | ------------------------------ |
| @fontsource/bai-jamjuree                       | 5.3.0    | OFL-1.1    | 2026-07-19        | -                   | sah (font, OFL boleh dibundel) |
| @fontsource/oxanium                            | 5.3.0    | OFL-1.1    | 2026-07-19        | -                   | sah (font, OFL boleh dibundel) |
| @playwright/test                               | 1.65.1   | Apache-2.0 | 2026-11-13        | -                   | sah (dev)                      |
| @tailwindcss/vite                              | 4.3.5    | MIT        | 2026-11-06        | -                   | sah (dev)                      |
| @tanstack/react-query                          | 5.108.4  | MIT        | 2026-11-23        | -                   | sah                            |
| @tanstack/react-router                         | 1.170.46 | MIT        | 2026-10-22        | - (punya `skills/`) | sah; **skills ditolak**        |
| @testing-library/dom                           | 10.4.2   | MIT        | 2026-09-13        | -                   | sah (dev)                      |
| @testing-library/react                         | 16.3.3   | MIT        | 2026-08-27        | -                   | sah (dev)                      |
| @testing-library/user-event                    | 14.6.13  | MIT        | 2026-11-18        | -                   | sah (dev)                      |
| @types/react                                   | 19.3.3   | MIT        | 2026-11-25        | -                   | sah (dev)                      |
| @types/react-dom                               | 19.3.0   | MIT        | 2026-09-09        | -                   | sah (dev)                      |
| @vitejs/plugin-react                           | 6.3.0    | MIT        | 2026-11-09        | -                   | sah (dev)                      |
| class-variance-authority                       | 0.7.1    | Apache-2.0 | 2024-11-26        | -                   | sah                            |
| clsx                                           | 2.1.1    | MIT        | 2024-04-23        | -                   | sah                            |
| dexie                                          | 4.4.7    | Apache-2.0 | 2026-10-19        | -                   | sah                            |
| fake-indexeddb                                 | 6.2.8    | Apache-2.0 | 2026-11-08        | `prepare` (husky)¹  | sah (dev)                      |
| jsdom                                          | 31.0.1   | MIT        | 2026-11-13        | `prepare` (wireit)¹ | sah (dev)                      |
| msw                                            | 3.0.8    | MIT        | 2026-11-26        | -                   | sah (dev)                      |
| react                                          | 19.3.1   | MIT        | 2026-10-14        | -                   | sah                            |
| react-dom                                      | 19.3.1   | MIT        | 2026-10-14        | -                   | sah                            |
| tailwind-merge                                 | 3.7.2    | MIT        | 2026-11-30        | -                   | sah                            |
| tailwindcss                                    | 4.3.5    | MIT        | 2026-11-06        | -                   | sah (dev)                      |
| @babel/code-frame (transitif)                  | 7.29.17  | MIT        | 2026-12-02 17:26Z | -                   | sah                            |
| @babel/helper-validator-identifier (transitif) | 7.29.17  | MIT        | 2026-12-02 17:26Z | -                   | sah                            |
| @babel/runtime (transitif)                     | 7.29.17  | MIT        | 2026-12-02 17:26Z | -                   | sah                            |
| seroval (transitif, router)                    | 1.8.4    | MIT        | 2026-12-02 13:35Z | -                   | sah                            |
| seroval-plugins (transitif, router)            | 1.8.1    | MIT        | 2026-12-02 07:52Z | -                   | sah                            |

¹ `prepare` hanya dijalankan untuk dependensi git/lokal, tidak untuk tarball registry; tidak ada yang dijalankan.

Umur rilis: transitif termuda (@babel 7.29.17) masuk lockfile di `e719a7b` (2026-12-04 01:40Z), ±32 jam setelah
rilis → lolos 1440 menit. Semua versi exact, tidak ada perubahan versi.

## Izin pnpm (`pnpm permissions list`)

| Paket                                           | Izin   | Keputusan                                   | Alasan                                                                                                        |
| ----------------------------------------------- | ------ | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| argon2, cpu-features, esbuild, protobufjs, ssh2 | build  | ditolak (`allowBuilds: false`)              | prebuilt/fallback JS; lihat komentar di yaml                                                                  |
| @tanstack/react-router                          | skills | ditolak (`permissions.<pkg>.skills: false`) | skill agen hanya dikelola orchestrator di `.claude/`; paket pihak ketiga tidak boleh menyuntik instruksi agen |

Dibuat lewat `pnpm approve '!@tanstack/react-router'` (pnpm 12.25.1). Setelahnya install tidak lagi menampilkan
"Packages awaiting approval". Paket baru yang meminta izin akan muncul lagi di sana: putuskan di sini dulu.

## Temuan

Tidak ada paket yang gagal lisensi, umur rilis, versi exact, atau skrip install.
