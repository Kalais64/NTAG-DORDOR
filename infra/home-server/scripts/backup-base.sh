#!/usr/bin/env bash
# Harian: base backup WAL-G ke disk USB + retensi + verifikasi rantai WAL + cek archiver.
# WAL di-archive terus-menerus oleh Postgres (archive-wal.sh) → PITR sampai ±1 menit terakhir.
set -euo pipefail
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "$0")/lib.sh"

require_backup_disk
log "base backup WAL-G dimulai"
pg wal-g backup-push /var/lib/postgresql/data
pg wal-g delete retain FULL "${WALG_RETAIN_FULL:-7}" --confirm
pg wal-g wal-verify integrity timeline
pg wal-g backup-list --pretty
check_archiver
log "base backup WAL-G selesai"
