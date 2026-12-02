#!/usr/bin/env bash
# PreToolUse(Bash) untuk agen yang Bash-nya hanya untuk membaca (business-analyst).
# Menolak perintah yang menulis file; agen harus memakai Write/Edit.
cmd="$(jq -r '.tool_input.command // ""')"
# buang redirect yang aman sebelum dicek
clean="$(printf '%s' "$cmd" | sed -E 's/[0-9]?>&?[[:space:]]*\/dev\/null//g; s/2>&1//g')"
if printf '%s' "$clean" | grep -Eq '(^|[^<>=])>{1,2}[^>=]|\btee\b|sed[[:space:]]+(-[a-zA-Z]*i|--in-place)|perl[[:space:]]+-[a-zA-Z]*i|writeFile|appendFile|createWriteStream|write_text|write_bytes|open\([^)]*,[[:space:]]*["'"'"'][wax]|\b(cp|mv|rm|touch|mkdir|ln|truncate|dd)\b|git[[:space:]]+(add|commit|push|checkout|reset|restore|stash|rm|mv)'; then
  jq -n '{hookSpecificOutput:{hookEventName:"PreToolUse",permissionDecision:"deny",permissionDecisionReason:"Bash untuk peran ini hanya untuk membaca (cat, grep, sed -n, ls, git log/diff). Ubah file memakai Write/Edit."}}'
fi
exit 0
