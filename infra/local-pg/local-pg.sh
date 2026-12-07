#!/usr/bin/env bash
# Cluster PostgreSQL 16 lokal khusus Seduhin, tanpa Docker dan tanpa `brew services`.
# Terpisah total dari cluster lain di mesin (mis. 5432): data dir sendiri, port 5433, hanya 127.0.0.1.
#
#   local-pg.sh up      initdb (sekali) → start → infra/postgres/init/10-roles.sh → seduhin_dev + seduhin_test
#   local-pg.sh down    stop
#   local-pg.sh reset   stop → hapus data dir cluster ini → up
#   local-pg.sh test    test integrasi (*.int.test.ts) di cluster ini; argumen ekstra diteruskan ke turbo
#   local-pg.sh env     cetak URL koneksi
#
# Konfigurasi (env atau .env; .env.example sebagai cadangan): POSTGRES_PASSWORD (superuser bootstrap
# `postgres`), DB_MIGRATOR_PASSWORD, DB_APP_PASSWORD, DB_SYS_RELAY_PASSWORD, DB_SYS_BOSS_PASSWORD,
# SEDUHIN_PG_PORT (5433),
# SEDUHIN_PG_BIN (bin Postgres 16), SEDUHIN_PG_DATA (default <repo>/.local/pg).
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
INIT_SCRIPT="$REPO_ROOT/infra/postgres/init/10-roles.sh"
MARKER=".seduhin-local-pg"
HOST=127.0.0.1
SUPERUSER=postgres
DEV_DB=seduhin_dev
TEST_DB=seduhin_test

die() { echo "local-pg: GAGAL: $*" >&2; exit 1; }
log() { echo "local-pg: $*"; }

# Nilai dari env menang; lalu .env; lalu .env.example. File tidak di-source (tidak ada kode yang dieksekusi).
load_var() {
  local key="$1" file line
  [ -n "${!key:-}" ] && return 0
  for file in "$REPO_ROOT/.env" "$REPO_ROOT/.env.example"; do
    [ -f "$file" ] || continue
    line="$(grep -E "^${key}=" "$file" | tail -n 1 || true)"
    [ -n "$line" ] || continue
    line="${line#*=}"
    line="${line%\"}" && line="${line#\"}"
    line="${line%\'}" && line="${line#\'}"
    printf -v "$key" '%s' "$line"
    export "${key?}"
    return 0
  done
}

for v in POSTGRES_PASSWORD DB_MIGRATOR_PASSWORD DB_APP_PASSWORD DB_SYS_RELAY_PASSWORD DB_SYS_BOSS_PASSWORD \
  SEDUHIN_PG_PORT SEDUHIN_PG_BIN SEDUHIN_PG_DATA; do
  load_var "$v"
done
: "${POSTGRES_PASSWORD:?POSTGRES_PASSWORD kosong (isi .env)}"
: "${DB_MIGRATOR_PASSWORD:?}" "${DB_APP_PASSWORD:?}" "${DB_SYS_RELAY_PASSWORD:?}" "${DB_SYS_BOSS_PASSWORD:?}"

PORT="${SEDUHIN_PG_PORT:-5433}"
PGDATA_DIR="${SEDUHIN_PG_DATA:-$REPO_ROOT/.local/pg}"
LOG_FILE="$(dirname "$PGDATA_DIR")/$(basename "$PGDATA_DIR").log"
[ "$PORT" != "5432" ] || die "port 5432 dicadangkan untuk cluster milik pemilik; pakai port lain"

find_bin() {
  local d
  for d in "${SEDUHIN_PG_BIN:-}" /opt/homebrew/opt/postgresql@16/bin /usr/local/opt/postgresql@16/bin \
    /usr/lib/postgresql/16/bin; do
    if [ -n "$d" ] && [ -x "$d/pg_ctl" ]; then
      "$d/postgres" --version | grep -q ' 16\.' || die "$d bukan PostgreSQL 16"
      echo "$d"
      return 0
    fi
  done
  die "PostgreSQL 16 tidak ditemukan; isi SEDUHIN_PG_BIN (mis. /opt/homebrew/opt/postgresql@16/bin)"
}
PG_BIN="$(find_bin)"
export PATH="$PG_BIN:$PATH"

urlencode() {
  local s="$1" out="" c i
  for ((i = 0; i < ${#s}; i++)); do
    c="${s:i:1}"
    case "$c" in
      [a-zA-Z0-9.~_-]) out+="$c" ;;
      *) out+="$(printf '%%%02X' "'$c")" ;;
    esac
  done
  printf '%s' "$out"
}
url() { printf 'postgres://%s:%s@%s:%s/%s' "$1" "$(urlencode "$2")" "$HOST" "$PORT" "$3"; }

is_running() { pg_ctl -D "$PGDATA_DIR" status >/dev/null 2>&1; }

cmd_up() {
  if ! is_running && pg_isready -q -h "$HOST" -p "$PORT"; then
    die "port $PORT sudah dipakai server lain (cluster dari checkout/worktree lain?). Pakai itu: pnpm test:integration:local / pnpm db:local:env, atau isi SEDUHIN_PG_PORT"
  fi
  if [ ! -f "$PGDATA_DIR/PG_VERSION" ]; then
    [ ! -e "$PGDATA_DIR" ] || [ -z "$(ls -A "$PGDATA_DIR")" ] || die "$PGDATA_DIR ada tapi bukan cluster"
    log "initdb → $PGDATA_DIR"
    mkdir -p "$PGDATA_DIR"
    chmod 700 "$PGDATA_DIR"
    PWFILE="$(mktemp)"
    trap 'rm -f "$PWFILE"' EXIT
    printf '%s\n' "$POSTGRES_PASSWORD" >"$PWFILE"
    initdb -D "$PGDATA_DIR" --username="$SUPERUSER" --pwfile="$PWFILE" \
      --auth=scram-sha-256 --encoding=UTF8 --locale=en_US.UTF-8 >/dev/null
    rm -f "$PWFILE"
    cat >>"$PGDATA_DIR/postgresql.conf" <<CONF

# --- Seduhin local-pg (infra/local-pg/local-pg.sh) ---
port = $PORT
listen_addresses = '$HOST'
unix_socket_directories = ''
timezone = 'Asia/Jakarta'
log_timezone = 'Asia/Jakarta'
CONF
    touch "$PGDATA_DIR/$MARKER"
  fi
  [ -f "$PGDATA_DIR/$MARKER" ] || die "$PGDATA_DIR bukan cluster local-pg Seduhin (penanda $MARKER tidak ada)"

  if ! is_running; then
    log "start (port $PORT, log $LOG_FILE)"
    pg_ctl -D "$PGDATA_DIR" -l "$LOG_FILE" -w -t 60 start >/dev/null
  fi

  PGHOST="$HOST" PGPORT="$PORT" PGPASSWORD="$POSTGRES_PASSWORD" \
    POSTGRES_USER="$SUPERUSER" POSTGRES_DB=postgres SEDUHIN_DATABASES="$DEV_DB $TEST_DB" \
    bash "$INIT_SCRIPT"
  cmd_env
}

cmd_down() {
  if is_running; then
    pg_ctl -D "$PGDATA_DIR" -m fast -w stop >/dev/null
    log "berhenti"
  else
    log "tidak berjalan"
  fi
}

cmd_reset() {
  cmd_down
  if [ -e "$PGDATA_DIR" ]; then
    [ -f "$PGDATA_DIR/$MARKER" ] || die "menolak menghapus $PGDATA_DIR: penanda $MARKER tidak ada"
    rm -rf "$PGDATA_DIR"
    log "data dir dihapus"
  fi
  cmd_up
}

cmd_env() {
  cat <<ENV
DATABASE_URL=$(url app "$DB_APP_PASSWORD" "$DEV_DB")
MIGRATOR_DATABASE_URL=$(url migrator "$DB_MIGRATOR_PASSWORD" "$DEV_DB")
SYS_RELAY_DATABASE_URL=$(url sys_relay "$DB_SYS_RELAY_PASSWORD" "$DEV_DB")
SYS_BOSS_DATABASE_URL=$(url sys_boss "$DB_SYS_BOSS_PASSWORD" "$DEV_DB")
TEST_DATABASE_URL=$(url "$SUPERUSER" "$POSTGRES_PASSWORD" "$TEST_DB")
ENV
}

cmd_test() {
  pg_isready -q -h "$HOST" -p "$PORT" || die "cluster tidak berjalan di $HOST:$PORT; jalankan: pnpm db:local:up"
  export TEST_DATABASE_URL SEDUHIN_PG_BIN="$PG_BIN"
  TEST_DATABASE_URL="$(url "$SUPERUSER" "$POSTGRES_PASSWORD" "$TEST_DB")"
  cd "$REPO_ROOT"
  exec pnpm turbo run test:integration "$@"
}

case "${1:-}" in
  up) cmd_up ;;
  down) cmd_down ;;
  reset) cmd_reset ;;
  test) shift && cmd_test "$@" ;;
  env) cmd_env ;;
  *) die "pemakaian: local-pg.sh up|down|reset|test|env" ;;
esac
