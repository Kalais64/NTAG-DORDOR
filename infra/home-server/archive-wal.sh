#!/bin/sh
# archive_command Postgres. Gagal (exit != 0) bila disk backup USB tidak terpasang:
# Postgres menahan WAL di pg_wal dan mencoba ulang, jadi tidak ada WAL yang hilang.
# Pantau pg_stat_archiver (scripts/backup-base.sh) agar pg_wal tidak memenuhi disk.
set -eu
if [ ! -f /backup/.seduhin-backup-disk ]; then
  echo "archive-wal: disk backup tidak terpasang (/backup/.seduhin-backup-disk tidak ada)" >&2
  exit 1
fi
exec wal-g wal-push "$1"
