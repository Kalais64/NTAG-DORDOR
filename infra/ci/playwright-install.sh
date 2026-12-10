#!/usr/bin/env bash
# Pasang browser Playwright (chromium-headless-shell + webkit) dan dependensi sistem apt di CI Ubuntu 24.04.
# Akar masalah macet 15 mnt (log CI 2026-12-08): mirror apt EC2 kadang macet saat mengunduh ~190 paket .deb
# di setiap run (termasuk saat cache ~/.cache/ms-playwright hit). Solusi:
#   1) cache ~/.cache/ms-playwright + --with-deps hanya saat cache miss; pakai chromium-headless-shell (lebih kecil);
#   2) cache .deb (/var/cache/apt/archives <-> $APT_CACHE_DIR) agar run berikutnya tidak mengunduh ulang .deb;
#   3) timeout apt 20 dtk + retries 3 + IPv4 + batas langkah 240 dtk (+15 dtk SIGKILL);
#   4) bila gagal: matikan sisa apt-get/dpkg, `dpkg --configure -a` (tunggu lock maks 60 dtk), lalu jadikan
#      archive.ubuntu.com priority:1 di /etc/apt/apt-mirrors.txt (runner memakai `mirror+file:`) dan coba sekali lagi.
#      Kesiapan fallback diperiksa di awal setiap run; skrip gagal keras bila tidak ada sumber apt yang bisa dialihkan.
set -euo pipefail
shopt -s inherit_errexit

PW_CACHE_HIT="${PW_CACHE_HIT:-false}"
APT_CACHE_DIR="${APT_CACHE_DIR:-$HOME/.cache/pw-apt}"
STEP_TIMEOUT_SECS="${PW_INSTALL_TIMEOUT_SECS:-240}"
BROWSERS=(chromium-headless-shell webkit)
FALLBACK_MIRROR="http://archive.ubuntu.com/ubuntu/"
APT_MIRRORS_FILE="${APT_MIRRORS_FILE:-/etc/apt/apt-mirrors.txt}"
APT_SOURCE_FILES=(/etc/apt/sources.list.d/ubuntu.sources /etc/apt/sources.list)

configure_apt() {
  sudo tee /etc/apt/apt.conf.d/99-ci-playwright >/dev/null <<'EOF'
Acquire::ForceIPv4 "true";
Acquire::Retries "3";
Acquire::http::Timeout "20";
Acquire::https::Timeout "20";
DPkg::Lock::Timeout "60";
APT::Keep-Downloaded-Packages "true";
EOF
  sudo rm -f /etc/apt/apt.conf.d/docker-clean
}

restore_apt_cache() {
  mkdir -p "$APT_CACHE_DIR"
  shopt -s nullglob
  local cached=("$APT_CACHE_DIR"/*.deb)
  shopt -u nullglob
  if [ "${#cached[@]}" -gt 0 ]; then
    echo "playwright-install: pulihkan ${#cached[@]} paket .deb dari cache"
    sudo cp -n "${cached[@]}" /var/cache/apt/archives/
  fi
}

save_apt_cache() {
  mkdir -p "$APT_CACHE_DIR"
  shopt -s nullglob
  local debs=(/var/cache/apt/archives/*.deb)
  shopt -u nullglob
  if [ "${#debs[@]}" -gt 0 ]; then
    rm -f "$APT_CACHE_DIR"/*.deb
    cp "${debs[@]}" "$APT_CACHE_DIR/"
    echo "playwright-install: simpan ${#debs[@]} paket .deb ke cache"
  fi
}

# Runner GitHub (ubuntu-24.04): ubuntu.sources berisi `URIs: mirror+file:/etc/apt/apt-mirrors.txt`; apt memilih
# mirror menurut `priority:N` di berkas itu (bawaan: <region>.ec2.archive.ubuntu.com = 1). Fallback menulis ulang
# berkas itu dengan archive.ubuntu.com sebagai priority:1 (mirror lain tetap jadi cadangan di bawahnya).
# Format lama (URI mirror cloud langsung di ubuntu.sources / sources.list) ikut ditangani dengan sed.
# Menulis versi fallback ke direktori $1 tanpa menyentuh /etc; mencetak path /etc yang akan berubah.
render_fallback_sources() {
  local out="$1" f
  if [ -f "$APT_MIRRORS_FILE" ]; then
    awk -v fb="$FALLBACK_MIRROR" '
      BEGIN { printf "%s\tpriority:1\n", fb; n = 1 }
      NF && $1 !~ /^#/ && $1 !~ /^https?:\/\/archive\.ubuntu\.com\/ubuntu\/?$/ { n++; printf "%s\tpriority:%d\n", $1, n }
    ' "$APT_MIRRORS_FILE" >"$out/apt-mirrors.txt"
    if ! cmp -s "$APT_MIRRORS_FILE" "$out/apt-mirrors.txt"; then echo "$APT_MIRRORS_FILE"; fi
  fi
  for f in "${APT_SOURCE_FILES[@]}"; do
    if [ -f "$f" ]; then
      sed -E 's#https?://[a-z0-9.-]+\.archive\.ubuntu\.com/ubuntu#http://archive.ubuntu.com/ubuntu#g' "$f" \
        >"$out/$(basename "$f")"
      if ! cmp -s "$f" "$out/$(basename "$f")"; then echo "$f"; fi
    fi
  done
}

# Dijalankan di awal setiap run agar perubahan format image runner ketahuan sekarang, bukan saat fallback dibutuhkan.
check_fallback_mirror() {
  local tmp changed
  tmp="$(mktemp -d)"
  changed="$(render_fallback_sources "$tmp")"
  rm -rf "$tmp"
  if [ -z "$changed" ]; then
    echo "playwright-install: GAGAL: fallback mirror tidak akan mengubah sumber apt mana pun" >&2
    return 1
  fi
  echo "playwright-install: fallback mirror siap untuk: $(echo "$changed" | tr '\n' ' ')"
}

switch_to_fallback_mirror() {
  echo "playwright-install: beralih ke ${FALLBACK_MIRROR} sebagai mirror utama" >&2
  local tmp changed f
  tmp="$(mktemp -d)"
  changed="$(render_fallback_sources "$tmp")"
  if [ -z "$changed" ]; then
    echo "playwright-install: GAGAL: tidak ada sumber apt yang berubah" >&2
    return 1
  fi
  while IFS= read -r f; do
    sudo cp "$tmp/$(basename "$f")" "$f"
    if ! cmp -s "$tmp/$(basename "$f")" "$f"; then
      echo "playwright-install: GAGAL: $f tidak terubah" >&2
      return 1
    fi
    echo "playwright-install: diubah $f" >&2
  done <<<"$changed"
  rm -rf "$tmp"
  if [ -f "$APT_MIRRORS_FILE" ]; then
    cat "$APT_MIRRORS_FILE" >&2
    if [ "$(head -n1 "$APT_MIRRORS_FILE" | cut -f1)" != "$FALLBACK_MIRROR" ]; then
      echo "playwright-install: GAGAL: ${APT_MIRRORS_FILE} tidak diawali ${FALLBACK_MIRROR}" >&2
      return 1
    fi
  fi
  sudo find /var/cache/apt/archives/partial -mindepth 1 -delete 2>/dev/null || true
}

# `timeout` mematikan pnpm, tetapi apt-get/dpkg di bawah sudo bisa tersisa dan menahan lock.
# Hanya pembersihan sebelum percobaan ulang (`|| true` = tidak ada proses tersisa); kegagalan instal tetap fatal.
kill_leftover_apt() {
  sudo pkill -x apt-get || true
  sudo pkill -x dpkg || true
  sleep 2
}

# Instal pertama bisa terpotong `timeout` di tengah dpkg: tuntaskan paket yang setengah terpasang.
# dpkg tidak membaca DPkg::Lock::Timeout (hanya apt), jadi lock dari proses apt yatim ditunggu di sini (maks 60 dtk).
recover_dpkg() {
  local i
  for i in $(seq 1 12); do
    if sudo dpkg --configure -a; then
      return 0
    fi
    echo "playwright-install: dpkg --configure -a gagal/terkunci, tunggu 5 dtk (${i}/12)" >&2
    sleep 5
  done
  sudo dpkg --configure -a
}

run_install() {
  if [ "$PW_CACHE_HIT" != "true" ]; then
    echo "playwright-install: cache browser miss → install --with-deps (${BROWSERS[*]})"
    PLAYWRIGHT_DOWNLOAD_CONNECTION_TIMEOUT=60000 \
      timeout --kill-after=15s "${STEP_TIMEOUT_SECS}s" \
      pnpm --filter @seduhin/staff exec playwright install --with-deps "${BROWSERS[@]}"
  else
    echo "playwright-install: cache browser hit → install-deps saja (${BROWSERS[*]})"
    timeout --kill-after=15s "${STEP_TIMEOUT_SECS}s" \
      pnpm --filter @seduhin/staff exec playwright install-deps "${BROWSERS[@]}"
  fi
}

configure_apt
check_fallback_mirror
restore_apt_cache

if ! run_install; then
  echo "playwright-install: percobaan 1 gagal/timeout (${STEP_TIMEOUT_SECS}s), coba ulang dengan mirror cadangan" >&2
  kill_leftover_apt
  recover_dpkg
  switch_to_fallback_mirror
  run_install
fi

save_apt_cache
