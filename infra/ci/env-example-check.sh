#!/usr/bin/env bash
# Setiap variabel yang divalidasi API saat startup (EnvSchema Zod di apps/api/src/platform/config/api-config.ts)
# WAJIB terdokumentasi di .env.example root (baris `NAMA=` atau `# NAMA=`). Mencegah env baru masuk kode tanpa
# arti/default/cara generate untuk operator. Validasi nilai tetap di API (gagal start), bukan di sini.
# Pemakaian: bash infra/ci/env-example-check.sh   (aman bash 3.2 macOS & Linux, tanpa dependensi)
set -euo pipefail

repo="$(cd "$(dirname "$0")/../.." && pwd)"
schema="$repo/apps/api/src/platform/config/api-config.ts"
example="$repo/.env.example"

# Kunci objek EnvSchema: baris `  NAMA_ENV: z....` di dalam `z.object({ ... })` pertama.
keys="$(awk '/z\.object\(\{/ { inside = 1; next } inside && /^\}\)/ { exit } inside' "$schema" |
  sed -n 's/^[[:space:]]*\([A-Z][A-Z0-9_]*\):.*/\1/p')"
[ -n "$keys" ] || { echo "GAGAL tidak ada kunci env terbaca dari $schema (pola berubah?)"; exit 1; }

fail=0
for k in $keys; do
  if grep -Eq "^(# ?)?${k}=" "$example"; then
    echo "OK    $k"
  else
    echo "GAGAL $k dibaca api-config.ts tetapi tidak ada di .env.example"
    fail=1
  fi
done
exit "$fail"
