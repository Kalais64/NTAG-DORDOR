#!/usr/bin/env bash
# Bukti negatif pagar dependency-cruiser: file probe yang melanggar HARUS ditolak, yang sah HARUS lolos.
# Mencegah aturan diam-diam tidak berlaku (regex path salah, rule terhapus). Dijalankan CI setelah `pnpm depcruise`.
# Pemakaian: bash infra/ci/depcruise-negative.sh   (dari mana saja, setelah `pnpm install`)
#
# Probe TIDAK pernah ditulis ke tree repo: skrip membuat cermin sementara di direktori temp (config, tsconfig,
# package.json, SALINAN apps/api/src, node_modules lewat symlink) dan menjalankan depcruise dengan cwd di sana,
# sehingga path relatif (`apps/api/src/...`) tetap cocok dengan rule. Salinan src (bukan stub) menjaga bukti tetap
# jujur: bila schema.ts dipindah/diganti nama, import probe gagal di-resolve dan cek `reject` ikut GAGAL.
# Aman bash 3.2 (macOS) & Linux.
set -euo pipefail

repo="$(cd "$(dirname "$0")/../.." && pwd)"
depcruise="$repo/node_modules/.bin/depcruise"
[ -x "$depcruise" ] || { echo "depcruise tidak ada; jalankan pnpm install dulu" >&2; exit 2; }

work="$(mktemp -d "${TMPDIR:-/tmp}/depcruise-probe.XXXXXX")"
# Hapus cermin walau skrip terhenti di tengah (string trap, bukan fungsi: tanpa SC2317).
trap 'rm -rf "$work"' EXIT

mkdir -p "$work/apps/api"
cp "$repo/.dependency-cruiser.cjs" "$repo/tsconfig.base.json" "$repo/package.json" "$work/"
cp "$repo/apps/api/package.json" "$work/apps/api/"
cp -R "$repo/apps/api/src" "$work/apps/api/src"
ln -s "$repo/node_modules" "$work/node_modules"
ln -s "$repo/apps/api/node_modules" "$work/apps/api/node_modules"
cd "$work"

api=apps/api/src
fail=0

# check <expect: reject|allow> <rule> <file probe> <import specifier>
check() {
  local expect="$1" rule="$2" file="$3" spec="$4" out status
  printf "import { auditLog } from '%s';\nexport const probe = auditLog;\n" "$spec" >"$file"
  set +e
  out="$("$depcruise" "$file" --config .dependency-cruiser.cjs --output-type err 2>&1)"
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

# Pagar isolasi: tree repo tidak boleh memuat probe (mis. sisa versi lama skrip ini).
leftover="$(find "$repo/apps/api/src" -name '__depcruise_probe*')"
if [ -n "$leftover" ]; then
  echo "GAGAL file probe tertinggal di tree repo:"
  echo "$leftover"
  fail=1
fi

exit "$fail"
