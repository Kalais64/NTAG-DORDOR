#!/usr/bin/env bash
# Bootstrap role + database Seduhin. Satu skrip untuk semua pemakai (tanpa duplikasi):
#   - Docker: entrypoint image postgres menjalankannya sekali (/docker-entrypoint-initdb.d) saat volume
#     kosong (docker-compose.yml, infra/home-server/compose.yml, Testcontainers).
#   - Cluster lokal tanpa Docker: infra/local-pg/local-pg.sh (lewat TCP, PGHOST/PGPORT/PGPASSWORD).
#   - Harness test lokal: infra/postgres/testing (SEDUHIN_INIT_ROLES=0, satu database per file test).
# Idempoten: aman dijalankan berulang.
#
# Role (global per cluster). Tidak ada yang SUPERUSER; superuser bootstrap hanya untuk bootstrap & backup.
#   migrator  : pemilik database & semua objek (menjalankan migrasi Drizzle).
#   app       : runtime API. NOBYPASSRLS, bukan pemilik apa pun → RLS selalu berlaku.
#   sys_relay : relay outbox / job lintas tenant. NOBYPASSRLS, bukan pemilik.
#   sys_fn    : NOLOGIN NOBYPASSRLS, pemilik fungsi SECURITY DEFINER (ADR-002). migrator menjadi anggota
#               dengan INHERIT FALSE: hanya bisa mengalihkan kepemilikan fungsi ke sys_fn, tidak mewarisi
#               haknya. GRANT/REVOKE EXECUTE dilakukan SEBELUM alih pemilik (sesudahnya migrator tidak bisa).
#   sys_boss  : login pemeliharaan pg-boss (supervise/schedule), pemilik schema pgboss (ADR-001 Amandemen 1).
#               NOBYPASSRLS, tanpa hak di schema lain. migrator anggota INHERIT FALSE, SET TRUE (pola sys_fn).
# GRANT per schema/tabel ditulis di migrasi (apps/api/drizzle), bukan di sini.
#
# Env:
#   POSTGRES_USER, POSTGRES_DB  superuser & database tempat psql terhubung (Docker mengisi keduanya).
#   SEDUHIN_DATABASES           database (pisah spasi) yang dibuat bila belum ada lalu dikeraskan.
#                               Default: POSTGRES_DB.
#   SEDUHIN_INIT_ROLES          1 (default) = buat/selaraskan role; 0 = hanya database.
#   DB_MIGRATOR_PASSWORD, DB_APP_PASSWORD, DB_SYS_RELAY_PASSWORD, DB_SYS_BOSS_PASSWORD
#                               wajib bila SEDUHIN_INIT_ROLES=1.
set -euo pipefail

: "${POSTGRES_USER:?POSTGRES_USER wajib diisi}"
: "${POSTGRES_DB:?POSTGRES_DB wajib diisi}"
databases="${SEDUHIN_DATABASES:-$POSTGRES_DB}"
init_roles="${SEDUHIN_INIT_ROLES:-1}"

run_psql() {
  local db="$1"
  shift
  psql -v ON_ERROR_STOP=1 -X -q --username "$POSTGRES_USER" --dbname "$db" "$@"
}

if [ "$init_roles" = "1" ]; then
  : "${DB_MIGRATOR_PASSWORD:?DB_MIGRATOR_PASSWORD wajib diisi}"
  : "${DB_APP_PASSWORD:?DB_APP_PASSWORD wajib diisi}"
  : "${DB_SYS_RELAY_PASSWORD:?DB_SYS_RELAY_PASSWORD wajib diisi}"
  : "${DB_SYS_BOSS_PASSWORD:?DB_SYS_BOSS_PASSWORD wajib diisi}"

  run_psql "$POSTGRES_DB" \
    -v migrator_pw="$DB_MIGRATOR_PASSWORD" \
    -v app_pw="$DB_APP_PASSWORD" \
    -v relay_pw="$DB_SYS_RELAY_PASSWORD" \
    -v boss_pw="$DB_SYS_BOSS_PASSWORD" <<'SQL'
SET client_min_messages = warning;

-- Buat bila belum ada (CREATE ROLE polos = NOLOGIN tanpa hak apa pun), lalu atribut ditegaskan di bawah.
SELECT format('CREATE ROLE %I', r)
  FROM unnest(ARRAY['migrator', 'app', 'sys_relay', 'sys_fn', 'sys_boss']) AS r
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r)
\gexec

-- Atribut ditulis ulang setiap kali: idempoten dan memperbaiki drift.
ALTER ROLE migrator  LOGIN PASSWORD :'migrator_pw'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
ALTER ROLE app       LOGIN PASSWORD :'app_pw'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
ALTER ROLE sys_relay LOGIN PASSWORD :'relay_pw'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
ALTER ROLE sys_fn    NOLOGIN PASSWORD NULL
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
ALTER ROLE sys_boss  LOGIN PASSWORD :'boss_pw'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;

-- ADR-002: migrator boleh SET ROLE sys_fn (syarat alih pemilik fungsi ke sys_fn) tanpa mewarisi haknya.
GRANT sys_fn TO migrator WITH INHERIT FALSE, SET TRUE;
-- ADR-001 Amandemen 1: migrator memasang/upgrade pg-boss lewat SET ROLE sys_boss, tanpa mewarisi haknya.
GRANT sys_boss TO migrator WITH INHERIT FALSE, SET TRUE;

-- Batas aman default untuk role runtime (bisa di-override per transaksi oleh aplikasi).
ALTER ROLE app       SET statement_timeout = '30s';
ALTER ROLE app       SET idle_in_transaction_session_timeout = '60s';
ALTER ROLE sys_relay SET idle_in_transaction_session_timeout = '60s';
ALTER ROLE sys_boss  SET idle_in_transaction_session_timeout = '60s';
SQL
  echo "init: role migrator/app/sys_relay/sys_fn/sys_boss siap"
fi

for db in $databases; do
  run_psql "$POSTGRES_DB" -v db="$db" <<'SQL'
SET client_min_messages = warning;

SELECT format('CREATE DATABASE %I OWNER migrator', :'db')
 WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = :'db')
\gexec

-- migrator memiliki database; public schema (pg_database_owner) ikut menjadi miliknya.
ALTER DATABASE :"db" OWNER TO migrator;
REVOKE ALL ON DATABASE :"db" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"db" TO app, sys_relay, sys_boss;

\connect :"db"
-- PG15+ sudah mencabut CREATE di public dari PUBLIC; ditegaskan ulang.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
SQL
  echo "init: database ${db} dimiliki migrator"
done
