#!/bin/bash
set -euo pipefail

echo "========================================="
echo "Binance Trader - VPS Deploy Script"
echo "========================================="

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VPS_USER="${VPS_USER:-root}"
VPS_HOST="${VPS_HOST:-148.113.20.131}"
VPS_PORT="${VPS_PORT:-20067}"
APP_DIR="${APP_DIR:-/root/new_trade_assistant}"
BRANCH="${BRANCH:-new_main}"
SSH_KEY="${SSH_KEY:-~/.ssh/vps_key}"
API_PUBLIC_URL="${API_PUBLIC_URL:-https://h7nda-3000.aiccloud.online}"
WS_PUBLIC_URL="${WS_PUBLIC_URL:-wss://h7nda-3000.aiccloud.online}"

ssh -i "$SSH_KEY" -p "$VPS_PORT" "$VPS_USER@$VPS_HOST" \
  "APP_DIR=$(printf '%q' "$APP_DIR") BRANCH=$(printf '%q' "$BRANCH") API_PUBLIC_URL=$(printf '%q' "$API_PUBLIC_URL") WS_PUBLIC_URL=$(printf '%q' "$WS_PUBLIC_URL") bash -s" \
  < "$SCRIPT_DIR/scripts/deploy-remote.sh"
