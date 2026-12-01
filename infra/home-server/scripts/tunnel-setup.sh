#!/usr/bin/env bash
# Membuat Cloudflare Tunnel BERNAMA via CLI (locally-managed; tanpa onboarding Zero Trust).
# DIJALANKAN FOUNDER SENDIRI: membuka browser untuk login Cloudflare dan MENGUBAH DNS
# (CNAME API_HOSTNAME → <uuid>.cfargotunnel.com). Butuh domain sudah memakai nameserver Cloudflare.
set -euo pipefail
# shellcheck source-path=SCRIPTDIR source=lib.sh
. "$(dirname "$0")/lib.sh"
: "${TUNNEL_NAME:?}" "${API_HOSTNAME:?}"

[ -f "$HOME/.cloudflared/cert.pem" ] || cloudflared tunnel login

if ! cloudflared tunnel info "$TUNNEL_NAME" >/dev/null 2>&1; then
  cloudflared tunnel create "$TUNNEL_NAME"
fi
uuid="$(cloudflared tunnel list --output json | python3 -c \
  "import json,sys; print(next(t['id'] for t in json.load(sys.stdin) if t['name']=='$TUNNEL_NAME'))")"
log "tunnel $TUNNEL_NAME = $uuid"

cf_dir="$HS_DIR/cloudflared"
sudo install -m 0400 -o 65532 -g 65532 "$HOME/.cloudflared/$uuid.json" "$cf_dir/$uuid.json"
sed -e "s/<TUNNEL-UUID>/$uuid/g" -e "s/api\.seduhin\.biz\.id/$API_HOSTNAME/" \
  "$cf_dir/config.example.yml" > "$cf_dir/config.yml"

read -r -p "Buat/ubah DNS CNAME $API_HOSTNAME → tunnel $TUNNEL_NAME? [y/N] " ok
[ "$ok" = "y" ] && cloudflared tunnel route dns "$TUNNEL_NAME" "$API_HOSTNAME"
log "selesai. Jalankan: docker compose --env-file .env up -d cloudflared"
