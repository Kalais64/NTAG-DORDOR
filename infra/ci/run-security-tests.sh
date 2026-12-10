#!/usr/bin/env bash
# Jalankan suite `tests/security/*.test.mjs` terhadap API nyata + PostgreSQL 16 (migrasi + seed E1).
# Dipakai oleh job CI `integration` (memakai Postgres `docker compose` yang sudah hidup) dan bisa dijalankan lokal
# terhadap cluster uji (mis. `local-pg.sh` di port unik ≥5434). Tanpa secret statis di repo.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$REPO_ROOT"

: "${DATABASE_URL:?DATABASE_URL (role app) wajib diisi}"
: "${MIGRATOR_DATABASE_URL:?MIGRATOR_DATABASE_URL (role migrator) wajib diisi}"
: "${SYS_RELAY_DATABASE_URL:?SYS_RELAY_DATABASE_URL (role sys_relay) wajib diisi}"
: "${SYS_BOSS_DATABASE_URL:?SYS_BOSS_DATABASE_URL (role sys_boss) wajib diisi}"
: "${E2E_DB_URL:?E2E_DB_URL (superuser postgres DB uji) wajib diisi}"
: "${AUTH_JWT_KEYS:?AUTH_JWT_KEYS wajib diisi}"
: "${LOGIN_LOG_HMAC_KEY:?LOGIN_LOG_HMAC_KEY wajib diisi}"

API_PORT="${API_PORT:-3000}"
E2E_PSQL="${E2E_PSQL:-psql}"
command -v "$E2E_PSQL" >/dev/null 2>&1 || {
  echo "run-security-tests: GAGAL: $E2E_PSQL tidak ditemukan di PATH" >&2
  exit 1
}

work_dir="$(mktemp -d "${TMPDIR:-/tmp}/seduhin-sec.XXXXXX")"
api_log="$work_dir/api.log"
tap_log="$work_dir/security.tap"
api_pid=""

cleanup() {
  if [ -n "$api_pid" ] && kill -0 "$api_pid" 2>/dev/null; then
    kill "$api_pid" 2>/dev/null || true
    wait "$api_pid" 2>/dev/null || true
  fi
  rm -rf "$work_dir"
}
trap cleanup EXIT

echo "run-security-tests: build @seduhin/api"
pnpm turbo run build --filter=@seduhin/api

echo "run-security-tests: migrate + seed E1"
node apps/api/dist/platform/db/migrate-cli.js
seed_out="$(node apps/api/dist/seed/e1-cli.js)"

extract_token() {
  local label="$1" tok
  tok="$(printf '%s\n' "$seed_out" | awk -F '\t' -v lbl="$label" '$1 == lbl { print $2; exit }')"
  if [ -z "$tok" ]; then
    echo "run-security-tests: GAGAL: token perangkat '$label' tidak ditemukan di keluaran db:seed:e1" >&2
    exit 1
  fi
  printf '%s' "$tok"
}

E2E_DEVICE_TOKEN_KOTA="$(extract_token 'KOTA·SNP·K1')"
E2E_DEVICE_TOKEN_KOTA_K2="$(extract_token 'KOTA·SNP·K2')"
E2E_DEVICE_TOKEN_KOTA_KMG="$(extract_token 'KOTA·KMG·K1')"
E2E_DEVICE_TOKEN_SINAR="$(extract_token 'SINAR·SNP·K1')"
E2E_DEVICE_TOKEN_SINAR_K9="$(extract_token 'SINAR·SNP·K9 (revoked)')"

if [ -n "${GITHUB_ACTIONS:-}" ]; then
  for tok in \
    "$E2E_DEVICE_TOKEN_KOTA" \
    "$E2E_DEVICE_TOKEN_KOTA_K2" \
    "$E2E_DEVICE_TOKEN_KOTA_KMG" \
    "$E2E_DEVICE_TOKEN_SINAR" \
    "$E2E_DEVICE_TOKEN_SINAR_K9"; do
    echo "::add-mask::$tok"
  done
fi

echo "run-security-tests: start API pada 127.0.0.1:${API_PORT}"
API_HOST=127.0.0.1 API_PORT="$API_PORT" OUTBOX_RELAY=on OUTBOX_WORKER=on \
  node apps/api/dist/main.js >"$api_log" 2>&1 &
api_pid="$!"

ready=0
for ((i = 0; i < 60; i++)); do
  if ! kill -0 "$api_pid" 2>/dev/null; then
    echo "run-security-tests: GAGAL: proses API berhenti lebih awal" >&2
    cat "$api_log" >&2
    exit 1
  fi
  if curl -fsS "http://127.0.0.1:${API_PORT}/health" >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 0.5
done
if [ "$ready" -ne 1 ]; then
  echo "run-security-tests: GAGAL: API tidak sehat setelah 30 detik" >&2
  cat "$api_log" >&2
  exit 1
fi

export E2E_API_URL="http://127.0.0.1:${API_PORT}"
export SEDUHIN_API_URL="http://127.0.0.1:${API_PORT}/api"
export E2E_DB_URL
export E2E_APP_DB_URL="$DATABASE_URL"
export E2E_AUTH_JWT_KEYS="$AUTH_JWT_KEYS"
export E2E_LOGIN_LOG_HMAC_KEY="$LOGIN_LOG_HMAC_KEY"
export E2E_API_LOG="$api_log"
export E2E_PSQL
export E2E_DEVICE_TOKEN_KOTA E2E_DEVICE_TOKEN_KOTA_K2 E2E_DEVICE_TOKEN_KOTA_KMG
export E2E_DEVICE_TOKEN_SINAR E2E_DEVICE_TOKEN_SINAR_K9

shopt -s nullglob
test_files=(tests/security/*.test.mjs)
shopt -u nullglob
if [ "${#test_files[@]}" -eq 0 ]; then
  echo "run-security-tests: GAGAL: tidak ada file tests/security/*.test.mjs" >&2
  exit 1
fi

echo "run-security-tests: jalankan ${#test_files[@]} file (${test_files[*]})"
node --test --test-concurrency=1 \
  --test-reporter=spec --test-reporter-destination=stdout \
  --test-reporter=tap --test-reporter-destination="$tap_log" \
  "${test_files[@]}"

# Pagar anti silent-skip: di CI dengan seluruh env lengkap, hanya 1 skip yang diketahui (QA-E1-02 KOTA·K2 setelah e1-api).
# Jika skip melebihi ambang atau 0 test lulus, gagalkan job agar API mati / env kosong tidak lolos diam-diam.
passed="$(awk '/^# pass / { print $3 }' "$tap_log" | tail -n 1)"
skipped="$(awk '/^# skipped / { print $3 }' "$tap_log" | tail -n 1)"
max_skipped="${SECURITY_MAX_SKIPPED:-1}"
if [ -z "$passed" ] || [ "$passed" -lt 1 ]; then
  echo "run-security-tests: GAGAL: tidak ada test yang lulus (pass=${passed:-0})" >&2
  exit 1
fi
if [ -n "$skipped" ] && [ "$skipped" -gt "$max_skipped" ]; then
  echo "run-security-tests: GAGAL: terlalu banyak test dilewati (skipped=$skipped > $max_skipped)" >&2
  exit 1
fi
echo "run-security-tests: LULUS (pass=$passed, skipped=${skipped:-0})"
