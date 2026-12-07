#!/usr/bin/env bash
# Bukti negatif pagar dependency-cruiser: file probe yang melanggar HARUS ditolak, yang sah HARUS lolos.
# Mencegah aturan diam-diam tidak berlaku (regex path salah, rule terhapus). Dijalankan CI setelah `pnpm depcruise`.
# Pemakaian: bash infra/ci/depcruise-negative.sh   (dari root repo, setelah `pnpm install`)
set -euo pipefail

cd "$(dirname "$0")/../.."
api=apps/api/src
# Hapus probe walau skrip terhenti di tengah (string trap, bukan fungsi: tanpa SC2317).
trap 'rm -f "$api"/platform/*/__depcruise_probe* "$api"/modules/*/__depcruise_probe*' EXIT

fail=0

# check <expect: reject|allow> <rule> <file probe> <import specifier>
check() {
  local expect="$1" rule="$2" file="$3" spec="$4" out status
  printf "import { auditLog } from '%s';\nexport const probe = auditLog;\n" "$spec" >"$file"
  set +e
  out="$(pnpm exec depcruise "$file" --config .dependency-cruiser.cjs --output-type err 2>&1)"
  status=$?
  set -e
  rm -f "$file"
  if [ "$expect" = reject ]; then
    if [ "$status" -ne 0 ] && grep -q "$rule" <<<"$out"; then
      echo "OK   ditolak  ($rule): $file"
    else
      echo "GAGAL seharusnya ditolak oleh $rule: $file"
      echo "$out"
      fail=1
    fi
  else
    if [ "$status" -eq 0 ]; then
      echo "OK   lolos            : $file"
    else
      echo "GAGAL seharusnya lolos: $file"
      echo "$out"
      fail=1
    fi
  fi
}

check reject audit-schema-only-audit "$api/platform/http/__depcruise_probe.ts" '../audit/schema.js'
check reject audit-schema-only-audit "$api/modules/core-pos/__depcruise_probe.ts" '../../platform/audit/schema.js'
check allow audit-schema-only-audit "$api/platform/audit/__depcruise_probe.ts" './schema.js'
check allow audit-schema-only-audit "$api/platform/http/__depcruise_probe.test.ts" '../audit/schema.js'

exit "$fail"
