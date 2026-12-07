#!/usr/bin/env bash
# Uji restore (WAJIB lulus sebelum data kafe nyata masuk; ulangi tiap bulan).
#  A. WAL-G: base backup terakhir + replay WAL dari disk USB → Postgres sementara (tanpa jaringan).
#  B. pg_dump: unduh dump terbaru dari Google Drive (rclone crypt) → pg_restore ke Postgres sementara.
# Keduanya memeriksa: database terbuka, role migrator/app/sys_relay/sys_boss tetap non-superuser & NOBYPASSRLS,
# dan jumlah tabel. Hasil dicatat ke $BACKUP_USB_PATH/drill/. Exit 0 hanya bila A dan B lulus.
set -euo pipefail
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "$0")/lib.sh"
: "${RCLONE_REMOTE:?}"

require_backup_disk
ts="$(date +%Y%m%d-%H%M%S)"
drill_dir="$BACKUP_USB_PATH/drill"
mkdir -p "$drill_dir"
exec > >(tee -a "$drill_dir/restore-drill-$ts.log") 2>&1

walg_ctr="seduhin-drill-walg-$ts"; walg_vol="seduhin-drill-walg-$ts"
dump_ctr="seduhin-drill-dump-$ts"; work="$(mktemp -d)"
cleanup() {
  docker rm -f "$walg_ctr" "$dump_ctr" >/dev/null 2>&1 || true
  docker volume rm "$walg_vol" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

wait_ready() { # container
  for _ in $(seq 1 120); do
    if [ "$(docker exec "$1" psql -U postgres -tAc 'select not pg_is_in_recovery()' 2>/dev/null)" = "t" ]; then
      return 0
    fi
    sleep 2
  done
  docker logs --tail 50 "$1"; return 1
}

verify() { # container label
  local c=$1 label=$2 bad tables
  bad="$(docker exec "$c" psql -U postgres -d "$DB_NAME" -tAc \
    "select count(*) from pg_roles where rolname in ('migrator','app','sys_relay','sys_boss')
       and not rolsuper and not rolbypassrls")"
  [ "$bad" = "4" ] || die "$label: role migrator/app/sys_relay/sys_boss tidak lengkap atau punya hak berlebih"
  tables="$(docker exec "$c" psql -U postgres -d "$DB_NAME" -tAc \
    "select count(*) from pg_tables where schemaname not in ('pg_catalog','information_schema')")"
  log "$label: LULUS — $tables tabel, role aman"
  docker exec "$c" psql -U postgres -d "$DB_NAME" -c \
    "select schemaname, relname, n_live_tup from pg_stat_user_tables order by 1,2"
}

# ---------- A. WAL-G ----------
log "A. restore WAL-G (LATEST + replay WAL)"
docker volume create "$walg_vol" >/dev/null
docker run --rm --network none \
  -v "$walg_vol":/var/lib/postgresql/data -v "$BACKUP_USB_PATH":/backup:ro \
  -e WALG_FILE_PREFIX=/backup/walg -e WALG_LIBSODIUM_KEY -e WALG_LIBSODIUM_KEY_TRANSFORM=hex \
  --entrypoint bash "$PG_IMAGE" -euc '
    d=/var/lib/postgresql/data
    wal-g backup-fetch "$d" LATEST
    touch "$d/recovery.signal"
    printf "%s\n" "restore_command = '"'"'wal-g wal-fetch %f %p'"'"'" \
      "recovery_target_action = promote" "archive_mode = off" >>"$d/postgresql.auto.conf"
    chown -R postgres:postgres "$d"; chmod 700 "$d"'
docker run -d --name "$walg_ctr" --network none \
  -v "$walg_vol":/var/lib/postgresql/data -v "$BACKUP_USB_PATH":/backup:ro \
  -e WALG_FILE_PREFIX=/backup/walg -e WALG_LIBSODIUM_KEY -e WALG_LIBSODIUM_KEY_TRANSFORM=hex \
  "$PG_IMAGE" postgres -c archive_mode=off >/dev/null
wait_ready "$walg_ctr" || die "A: Postgres hasil restore WAL-G tidak siap"
docker exec "$walg_ctr" psql -U postgres -tAc \
  "select 'transaksi terakhir yang di-replay: ' || coalesce(pg_last_xact_replay_timestamp()::text, '-')"
verify "$walg_ctr" "A (WAL-G)"

# ---------- B. pg_dump dari Google Drive ----------
latest="$(rclone lsf "${RCLONE_REMOTE}dumps/" --include 'seduhin-*.dump' | sort | tail -1)"
[ -n "$latest" ] || die "B: tidak ada dump di ${RCLONE_REMOTE}dumps/"
log "B. restore pg_dump $latest dari Google Drive"
rclone copy "${RCLONE_REMOTE}dumps/$latest" "$work/"
pw="$(openssl rand -hex 16)"
docker run -d --name "$dump_ctr" --network none \
  -e POSTGRES_DB="$DB_NAME" -e POSTGRES_PASSWORD="$pw" -e DB_MIGRATOR_PASSWORD="$pw" \
  -e DB_APP_PASSWORD="$pw" -e DB_SYS_RELAY_PASSWORD="$pw" -e DB_SYS_BOSS_PASSWORD="$pw" \
  -v "$HS_DIR/../postgres/init":/docker-entrypoint-initdb.d:ro \
  "$PG_IMAGE" >/dev/null
for _ in $(seq 1 60); do
  docker exec "$dump_ctr" pg_isready -h 127.0.0.1 -U postgres -d "$DB_NAME" >/dev/null 2>&1 && break
  sleep 2
done
docker exec -i "$dump_ctr" pg_restore -U postgres -d "$DB_NAME" --exit-on-error <"$work/$latest"
verify "$dump_ctr" "B (pg_dump)"

log "RESTORE DRILL LULUS (A WAL-G + B pg_dump). Log: $drill_dir/restore-drill-$ts.log"
