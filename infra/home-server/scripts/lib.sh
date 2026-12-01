#!/usr/bin/env bash
# Fungsi bersama skrip server. Di-source, bukan dijalankan langsung.
# shellcheck disable=SC2034
set -euo pipefail

HS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${ENV_FILE:-$HS_DIR/.env}"
[ -f "$ENV_FILE" ] || { echo "GAGAL: $ENV_FILE tidak ada (salin dari .env.example)" >&2; exit 1; }
set -a
# shellcheck source=/dev/null
. "$ENV_FILE"
set +a

PG_IMAGE="seduhin/postgres-walg:16.16-walg3.0.10"
DB_NAME="seduhin"

log() { printf '%s %s\n' "$(date -Iseconds)" "$*"; }
die() { log "GAGAL: $*" >&2; exit 1; }

compose() { docker compose -f "$HS_DIR/compose.yml" --env-file "$ENV_FILE" "$@"; }
pg() { compose exec -T -u postgres postgres "$@"; }

# Disk backup harus benar-benar disk USB yang terpasang (bukan folder kosong di disk sistem).
require_backup_disk() {
  : "${BACKUP_USB_PATH:?BACKUP_USB_PATH belum diisi}"
  [ -f "$BACKUP_USB_PATH/.seduhin-backup-disk" ] \
    || die "penanda $BACKUP_USB_PATH/.seduhin-backup-disk tidak ada — disk USB belum terpasang?"
  local target
  target="$(findmnt -no TARGET -T "$BACKUP_USB_PATH")"
  [ "$target" != "/" ] || die "$BACKUP_USB_PATH berada di disk sistem, bukan disk USB"
}

# Gagal bila archive WAL macet (mis. disk USB tercabut) — pg_wal akan terus membesar.
check_archiver() {
  local row
  row="$(pg psql -d "$DB_NAME" -tAc "select coalesce(extract(epoch from now() - last_failed_time)::int, -1),
           coalesce(extract(epoch from now() - last_archived_time)::int, -1),
           coalesce(last_failed_time > last_archived_time, false)
         from pg_stat_archiver")"
  IFS='|' read -r since_fail since_ok failing <<<"$row"
  log "archiver: terakhir sukses ${since_ok}s lalu, terakhir gagal ${since_fail}s lalu"
  [ "$failing" != "t" ] || die "archive WAL sedang gagal (lihat log postgres)"
}
