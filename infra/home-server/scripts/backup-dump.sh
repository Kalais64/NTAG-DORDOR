#!/usr/bin/env bash
# Harian: pg_dump (format custom) → disk USB → Google Drive lewat remote rclone `crypt`
# (terenkripsi sebelum keluar rumah). Salinan kedua yang independen dari WAL-G.
# Memakai superuser `postgres`: role lain tunduk FORCE RLS sehingga dump-nya akan kosong.
set -euo pipefail
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "$0")/lib.sh"
: "${RCLONE_REMOTE:?}"

require_backup_disk
dump_dir="$BACKUP_USB_PATH/dumps"
mkdir -p "$dump_dir"
out="$dump_dir/seduhin-$(date +%Y%m%d-%H%M%S).dump"

log "pg_dump → $out"
pg pg_dump -Fc -d "$DB_NAME" >"$out.partial"
# Dump harus bisa dibaca ulang sebelum dianggap sah.
compose exec -T postgres pg_restore --list <"$out.partial" >/dev/null
mv "$out.partial" "$out"

log "unggah ke $RCLONE_REMOTE"
rclone copy "$out" "${RCLONE_REMOTE}dumps/" --immutable
rclone check "$dump_dir" "${RCLONE_REMOTE}dumps/" --one-way --include "$(basename "$out")"

find "$dump_dir" -name 'seduhin-*.dump' -mtime "+${DUMP_RETAIN_LOCAL_DAYS:-14}" -delete
rclone delete "${RCLONE_REMOTE}dumps/" --min-age "${DUMP_RETAIN_REMOTE_DAYS:-30}d"
log "pg_dump selesai"
