#!/bin/bash
set -e

echo "========================================="
echo "Binance Trader - VPS Deploy Script"
echo "========================================="

VPS_USER="${VPS_USER:-root}"
VPS_HOST="${VPS_HOST:-148.113.20.131}"
VPS_PORT="${VPS_PORT:-20067}"
APP_DIR="${APP_DIR:-/root/new_trade_assistant}"
SSH_KEY="${SSH_KEY:-~/.ssh/vps_key}"

# Write the remote deploy script to a temp file and execute it
ssh -i "$SSH_KEY" -p "$VPS_PORT" "$VPS_USER@$VPS_HOST" "cat > /tmp/deploy_remote.sh <<'REMOTEEOF'
#!/bin/bash
set -e

APP_DIR=\"${APP_DIR}\"
PNPM_BIN=\"\$HOME/.local/share/pnpm/bin\"

echo \"[1/6] Pulling latest code from GitHub...\"
cd \"\$APP_DIR\" && git reset --hard origin/main && git pull origin main

echo \"[2/6] Installing pnpm and dependencies...\"
command -v pnpm >/dev/null 2>&1 || curl -fsSL https://get.pnpm.io/install.sh | sh -
export PATH=\"\$PNPM_BIN:\$PATH\"
cd \"\$APP_DIR\" && pnpm install --frozen-lockfile

echo \"[3/6] Building TypeScript (API)...\"
export PATH=\"\$PNPM_BIN:\$PATH\"
cd \"\$APP_DIR\" && pnpm build

echo \"[4/6] Running database migration...\"
cd \"\$APP_DIR/apps/api\" && export DATABASE_URL=postgresql://trader:trader@127.0.0.1:5432/trader && npx tsx scripts/migrate.ts

echo \"[5/6] Building Next.js (Web)...\"
export PATH=\"\$PNPM_BIN:\$PATH\"
cd \"\$APP_DIR/apps/web\" && pnpm install --frozen-lockfile && pnpm run build

echo \"=========================================\"
echo \"Setting .env files and restarting services...\"
echo \"=========================================\"

cat > \"\$APP_DIR/apps/api/.env\" <<'ENVEOF'
DATABASE_URL=postgresql://trader:trader@127.0.0.1:5432/trader
REDIS_URL=redis://127.0.0.1:6379
ENVEOF

cat > \"\$APP_DIR/apps/web/.env\" <<'ENVEOF'
NEXT_PUBLIC_API_URL=https://h7nda-3000.aiccloud.online
NEXT_PUBLIC_WS_URL=wss://h7nda-3000.aiccloud.online
ENVEOF

pkill -f 'node dist/index.js' || true
pkill -f 'next start' || true
sleep 2
cd \"\$APP_DIR/apps/api\" && nohup node dist/index.js > /tmp/api.log 2>&1 &
cd \"\$APP_DIR/web\" && nohup pnpm run start > /tmp/web.log 2>&1 &
sleep 4
echo 'API:'; curl -s http://localhost:3000/health; echo ''
echo 'WEB:'; curl -s http://localhost:3001/ | head -c 100; echo ''

echo \"=========================================\"
echo \"Deploy complete!\"
echo \"=========================================\"
echo \"API:    https://h7nda-3000.aiccloud.online\"
echo \"Web:    https://h7nda-3001.aiccloud.online\"
echo \"=========================================\"
REMOTEEOF
chmod +x /tmp/deploy_remote.sh && bash /tmp/deploy_remote.sh"
