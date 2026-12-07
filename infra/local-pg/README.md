# Postgres lokal tanpa Docker

Cluster PostgreSQL 16 khusus Seduhin: data di `.local/pg` (di-gitignore), port **5433**, hanya `127.0.0.1`,
dijalankan dengan `pg_ctl` (tanpa `brew services`). Cluster lain di port 5432 tidak disentuh.
Butuh `postgresql@16` (Homebrew) atau `SEDUHIN_PG_BIN`. Password diambil dari `.env` (cadangan: `.env.example`).

| Perintah                                   | Fungsi                                                                                                                                                         |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm db:local:up`                         | initdb (sekali) → start → `infra/postgres/init/10-roles.sh` (role `migrator`/`app`/`sys_relay`/`sys_fn`/`sys_boss`) → `seduhin_dev`, `seduhin_test`. Idempoten |
| `pnpm db:local:down`                       | stop (`pg_ctl -m fast`)                                                                                                                                        |
| `pnpm db:local:reset`                      | stop → hapus `.local/pg` → up (data dev hilang)                                                                                                                |
| `pnpm db:local:env`                        | cetak `DATABASE_URL`, `MIGRATOR_DATABASE_URL`, `SYS_RELAY_DATABASE_URL`, `SYS_BOSS_DATABASE_URL`, `TEST_DATABASE_URL`                                          |
| `pnpm test:integration:local [turbo args]` | semua `*.int.test.ts` di cluster ini, mis. `pnpm test:integration:local --filter=@seduhin/api`                                                                 |

**Test integrasi.** Pakai `startTestDatabase()` dari `@seduhin/infra-postgres/testing` di `beforeAll`:

- `TEST_DATABASE_URL` terisi → database baru `t_<acak>` per pemanggilan (dikeraskan oleh `10-roles.sh`,
  di-DROP di `stop()`), jadi file test aman paralel dan diulang;
- kosong (CI) → container Testcontainers baru dengan image `docker-compose.yml` dan skrip init yang sama.
- `db.url('migrator' | 'app' | 'sys_relay' | 'sys_boss' | 'admin')` untuk pg/Drizzle/pg-boss; `db.connect(role)` untuk client.

**Catatan.** Satu port = satu cluster: worktree lain cukup memakai cluster yang sudah berjalan (`up` di sana
akan menolak bila port terpakai). Sandbox Claude Code memblokir shared memory dan bind port Postgres,
jadi `db:local:*` dan test lokal dijalankan di luar sandbox. Log server: `.local/pg.log`.

**Migrasi & seed dari root.** Pakai `pnpm db:migrate` dan `pnpm db:seed:e1` (turbo `dependsOn: ^build` →
`@seduhin/contracts` dkk. dibangun dulu). `pnpm --filter @seduhin/api db:migrate` langsung melewati turbo dan gagal
di checkout bersih (`Cannot find module '@seduhin/contracts'`) kecuali `pnpm build:libs` dijalankan lebih dulu.
CLI membaca env proses, bukan `.env`: muat dulu, mis. `set -a; . ./.env; set +a` (bash/zsh).
