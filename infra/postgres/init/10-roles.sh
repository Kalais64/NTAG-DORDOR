#!/usr/bin/env bash
# Dijalankan SEKALI oleh entrypoint image postgres saat data directory masih kosong
# (/docker-entrypoint-initdb.d). Membuat tiga role aplikasi:
#   migrator   : pemilik database & semua objek (menjalankan migrasi Drizzle).
#   app        : role runtime API. NOBYPASSRLS, bukan pemilik apa pun → RLS selalu berlaku.
#   sys_relay  : relay outbox / job lintas tenant. NOBYPASSRLS, bukan pemilik.
# Tidak ada yang SUPERUSER. Superuser bawaan (POSTGRES_USER) hanya untuk bootstrap & backup.
# GRANT per schema/tabel ditulis di migrasi (apps/api/src/drizzle), bukan di sini.
set -euo pipefail

: "${POSTGRES_DB:?}"
: "${DB_MIGRATOR_PASSWORD:?DB_MIGRATOR_PASSWORD wajib diisi}"
: "${DB_APP_PASSWORD:?DB_APP_PASSWORD wajib diisi}"
: "${DB_SYS_RELAY_PASSWORD:?DB_SYS_RELAY_PASSWORD wajib diisi}"

psql -v ON_ERROR_STOP=1 \
  --username "$POSTGRES_USER" \
  --dbname "$POSTGRES_DB" \
  -v db="$POSTGRES_DB" \
  -v migrator_pw="$DB_MIGRATOR_PASSWORD" \
  -v app_pw="$DB_APP_PASSWORD" \
  -v relay_pw="$DB_SYS_RELAY_PASSWORD" <<'SQL'
\set QUIET on

CREATE ROLE migrator  LOGIN PASSWORD :'migrator_pw'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE app       LOGIN PASSWORD :'app_pw'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE sys_relay LOGIN PASSWORD :'relay_pw'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;

-- migrator memiliki database; public schema (pg_database_owner) ikut menjadi miliknya.
ALTER DATABASE :"db" OWNER TO migrator;
REVOKE ALL ON DATABASE :"db" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"db" TO app, sys_relay;

-- PG15+ sudah mencabut CREATE di public dari PUBLIC; ditegaskan ulang.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;

-- Batas aman default untuk role runtime (bisa di-override per transaksi oleh aplikasi).
ALTER ROLE app       SET statement_timeout = '30s';
ALTER ROLE app       SET idle_in_transaction_session_timeout = '60s';
ALTER ROLE sys_relay SET idle_in_transaction_session_timeout = '60s';
SQL

echo "init: role migrator/app/sys_relay dibuat untuk database ${POSTGRES_DB}"
