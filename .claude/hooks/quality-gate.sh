#!/usr/bin/env bash
# SubagentStop: when an agent finishes with uncommitted code changes under
# apps/ or packages/, run lint + typecheck + test for affected packages.
# On failure, exit 2 so the agent keeps working with the errors in view.
# No-op until the pnpm/turbo monorepo exists.
set -uo pipefail

input="$(cat)"
[ "$(jq -r '.stop_hook_active // false' <<<"$input")" = "true" ] && exit 0

root="$(git rev-parse --show-toplevel 2>/dev/null)" || exit 0
cd "$root" || exit 0

[ -f turbo.json ] && [ -f pnpm-workspace.yaml ] || exit 0
[ -n "$(git status --porcelain -- apps packages 2>/dev/null)" ] || exit 0

if command -v pnpm >/dev/null 2>&1; then pnpm=(pnpm)
elif command -v corepack >/dev/null 2>&1; then pnpm=(corepack pnpm)
else echo "quality-gate: pnpm tidak ditemukan, gate dilewati" >&2; exit 0
fi

log="$(mktemp)"
if "${pnpm[@]}" -s turbo run lint typecheck test --filter='...[HEAD]' >"$log" 2>&1; then
  rm -f "$log"; exit 0
fi

{
  echo "Quality gate GAGAL (lint/typecheck/test). Perbaiki kodenya, jangan melemahkan test atau konfigurasi."
  tail -n 60 "$log"
} >&2
rm -f "$log"
exit 2
