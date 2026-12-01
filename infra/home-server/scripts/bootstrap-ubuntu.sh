#!/usr/bin/env bash
# Sekali jalan di server founder (Ubuntu 24.04 LTS). Butuh sudo. Tidak membuat akun apa pun.
# Memasang: Docker Engine + Compose plugin (repo resmi), cloudflared (repo resmi), rclone (deb resmi,
# checksum dikunci), firewall (tanpa port masuk — tunnel hanya keluar), update keamanan otomatis,
# dan mematikan sleep/suspend (laptop tetap hidup saat lid ditutup).
set -euo pipefail

RCLONE_VERSION=1.76.0
declare -A RCLONE_SHA256=(
  [amd64]=9db7ee9b725bce7cdd195b9183449a4c6fb93cad3e6578e70b87c0bc7f6062e9
  [arm64]=c486d404ecbc4bb3d54052a0efaf9e652cf0d2c645e4523f7a2aefa112fe029c
)

[ "$(id -u)" -ne 0 ] || { echo "Jalankan sebagai user biasa (skrip memakai sudo)." >&2; exit 1; }
# shellcheck source=/dev/null
. /etc/os-release
[ "${ID}" = "ubuntu" ] || { echo "Hanya untuk Ubuntu." >&2; exit 1; }
arch="$(dpkg --print-architecture)"

sudo apt-get update
sudo apt-get install -y ca-certificates curl ufw unattended-upgrades

# --- Docker Engine (https://docs.docker.com/engine/install/ubuntu/) ---
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc
sudo tee /etc/apt/sources.list.d/docker.sources >/dev/null <<SRC
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: ${UBUNTU_CODENAME:-$VERSION_CODENAME}
Components: stable
Signed-By: /etc/apt/keyrings/docker.asc
SRC

# --- cloudflared (https://pkg.cloudflare.com/) ---
sudo mkdir -p --mode=0755 /usr/share/keyrings
curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg | sudo tee /usr/share/keyrings/cloudflare-main.gpg >/dev/null
echo 'deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main' \
  | sudo tee /etc/apt/sources.list.d/cloudflared.list >/dev/null

sudo apt-get update
sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin cloudflared
sudo usermod -aG docker "$USER"

# --- rclone (deb resmi, checksum dikunci) ---
tmp="$(mktemp -d)"
deb="rclone-v${RCLONE_VERSION}-linux-${arch}.deb"
curl -fsSLo "$tmp/$deb" "https://downloads.rclone.org/v${RCLONE_VERSION}/${deb}"
echo "${RCLONE_SHA256[$arch]}  $tmp/$deb" | sha256sum -c -
sudo apt-get install -y "$tmp/$deb"
rm -rf "$tmp"

# --- Firewall: tidak ada port masuk; SSH hanya bila memang dipakai di LAN ---
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow OpenSSH
sudo ufw --force enable

# --- Update keamanan otomatis ---
sudo dpkg-reconfigure -f noninteractive unattended-upgrades

# --- Jangan tidur (laptop/PC harus menyala 24 jam) ---
sudo systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target
sudo mkdir -p /etc/systemd/logind.conf.d
printf '[Login]\nHandleLidSwitch=ignore\nHandleLidSwitchExternalPower=ignore\n' \
  | sudo tee /etc/systemd/logind.conf.d/seduhin-no-sleep.conf >/dev/null

docker --version || true
cloudflared --version
rclone version | head -1
echo "Selesai. Logout/login ulang agar grup docker aktif."
