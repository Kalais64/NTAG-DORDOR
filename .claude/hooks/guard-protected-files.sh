#!/usr/bin/env bash
# PreToolUse (Write|Edit): any change to an already-committed test file or to
# CI / lint / test-runner / dependency-cruiser config needs explicit approval
# from the owner. New test files are allowed. Prevents agents from "passing"
# a gate by weakening it.
set -euo pipefail

input="$(cat)"
file="$(jq -r '.tool_input.file_path // empty' <<<"$input")"
[ -z "$file" ] && exit 0

dir="$(cd "$(dirname "$file")" 2>/dev/null && pwd -P)" || exit 0   # resolve symlinks (/tmp -> /private/tmp)
root="$(git -C "$dir" rev-parse --show-toplevel 2>/dev/null || true)"
[ -z "$root" ] && exit 0
rel="${dir#"$root"}/$(basename "$file")"
rel="${rel#/}"

protected=0
case "$rel" in
  *.test.ts|*.test.tsx|*.spec.ts|*.spec.tsx) protected=1 ;;
  .github/*|vitest.config.*|*/vitest.config.*|playwright.config.*|*/playwright.config.*) protected=1 ;;
  eslint.config.*|*/eslint.config.*|.eslintrc*|.dependency-cruiser.*|turbo.json) protected=1 ;;
esac
[ "$protected" -eq 0 ] && exit 0

# Only guard files that already exist in git history.
git -C "$root" ls-files --error-unmatch -- "$rel" >/dev/null 2>&1 || exit 0

# Pemilik (7 Des 2026): semua otomatis, tanpa dialog izin. Edit diizinkan, tetapi agen diingatkan dan
# wajib menyebut file ini di laporannya; supervisor membandingkan assertion sebelum merge (pagar lewat review + CI).
jq -n --arg rel "$rel" '{
  hookSpecificOutput: {
    hookEventName: "PreToolUse",
    permissionDecision: "allow",
    permissionDecisionReason: ("File terlindungi (test/CI/lint yang sudah di-commit): " + $rel + " — diizinkan otomatis."),
    additionalContext: ("PERINGATAN: " + $rel + " adalah file pagar yang sudah di-commit. Hanya boleh MEMPERKETAT atau menambah (bukan melemahkan, menghapus assertion, .skip/.only, atau melonggarkan aturan). Sebutkan perubahan file ini dan alasannya di laporan akhir; supervisor memeriksanya sebelum merge.")
  }
}'
