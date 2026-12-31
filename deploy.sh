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
export PATH=\"\$PNPM_BIN:\$PATH\"

echo \"[1/6] Pulling latest code from GitHub...\"
cd \"\$APP_DIR\" && git fetch origin new_main && git reset --hard origin/new_main

echo \"[2/6] Installing pnpm and dependencies...\"
command -v pnpm >/dev/null 2>&1 || curl -fsSL https://get.pnpm.io/install.sh | sh -
export PATH=\"\$PNPM_BIN:\$PATH\"
cd \"\$APP_DIR\" && pnpm install --frozen-lockfile

echo \"[3/6] Building TypeScript (API)...\"
cd \"\$APP_DIR\" && pnpm build

echo \"[4/6] Running database migration...\"
cd \"\$APP_DIR/apps/api\"
if [ -f \"\$APP_DIR/apps/api/.env\" ]; then
  set -a && . \"\$APP_DIR/apps/api/.env\" && set +a
elif [ -f \"\$APP_DIR/.env\" ]; then
  set -a && . \"\$APP_DIR/.env\" && set +a
fi
export DATABASE_URL=\"\${DATABASE_URL:-postgresql://trader:trader@127.0.0.1:5432/trader}\"
pnpm exec tsx scripts/migrate.ts

echo \"[5/6] Configuring web env and building Next.js (Web)...\"
cat > \"\$APP_DIR/apps/web/.env\" <<'ENVEOF'
NEXT_PUBLIC_API_URL=https://h7nda-3000.aiccloud.online
NEXT_PUBLIC_WS_URL=wss://h7nda-3000.aiccloud.online
ENVEOF
cd \"\$APP_DIR/apps/web\" && pnpm install && pnpm run build

echo \"[6/6] Restarting services...\"
# Preserve existing apps/api/.env (secrets, AI keys, Binance keys); only warn if missing
if [ ! -f \"\$APP_DIR/apps/api/.env\" ] && [ ! -f \"\$APP_DIR/.env\" ]; then
  echo \"WARNING: No .env found at \$APP_DIR/apps/api/.env or \$APP_DIR/.env\"
  cat > \"\$APP_DIR/apps/api/.env\" <<'ENVEOF'
DATABASE_URL=postgresql://trader:trader@127.0.0.1:5432/trader
REDIS_URL=redis://127.0.0.1:6379
ENVEOF
fi

pkill -f '[n]ode dist/index.js' || true
pkill -f '[n]ext-server' || true
pkill -f '[n]ext start' || true
sleep 2

cd \"\$APP_DIR/apps/api\"
if [ -f \"\$APP_DIR/apps/api/.env\" ]; then
  set -a && . \"\$APP_DIR/apps/api/.env\" && set +a
elif [ -f \"\$APP_DIR/.env\" ]; then
  set -a && . \"\$APP_DIR/.env\" && set +a
fi
nohup node dist/index.js > /tmp/api.log 2>&1 &

cd \"\$APP_DIR/apps/web\"
nohup pnpm run start > /tmp/web.log 2>&1 &

sleep 5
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
