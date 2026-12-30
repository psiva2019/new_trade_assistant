#!/bin/bash
set -e

echo "========================================="
echo "Binance Trader - VPS Deploy Script"
echo "========================================="

VPS_USER="root"
VPS_HOST="148.113.20.131"
VPS_PORT="20067"
APP_DIR="/root/new_trade_assistant"

SSH_CMD="ssh -i ~/.ssh/vps_key -p \"$VPS_PORT\" \"$VPS_USER@$VPS_HOST\""

echo "[1/6] Pulling latest code from GitHub..."
eval "$SSH_CMD \"cd $APP_DIR && git reset --hard origin/main && git pull origin main\""

echo "[2/6] Installing API dependencies..."
eval "$SSH_CMD \"cd $APP_DIR/apps/api && npm install\""

echo "[3/6] Building TypeScript..."
eval "$SSH_CMD \"cd $APP_DIR/apps/api && npx tsc\""

echo "[4/6] Running database migration..."
eval "$SSH_CMD \"cd $APP_DIR/apps/api && export DATABASE_URL=postgresql://trader:trader@127.0.0.1:5432/trader && npx tsx scripts/migrate.ts\""

echo "[5/6] Installing Web dependencies..."
eval "$SSH_CMD \"cd $APP_DIR/apps/web && npm install\""

echo "[6/6] Building Next.js..."
eval "$SSH_CMD \"cd $APP_DIR/apps/web && npm run build\""

echo "========================================="
echo "Setting web .env and restarting services..."
echo "========================================="

eval "$SSH_CMD \"
  # Write web .env with API URL
  cat > $APP_DIR/apps/web/.env << 'WEBEOF'
NEXT_PUBLIC_API_URL=https://h7nda-3000.aiccloud.online
NEXT_PUBLIC_WS_URL=wss://h7nda-3000.aiccloud.online
WEBEOF

  # Kill existing processes
  pkill -f 'node dist/index.js' || true
  pkill -f 'next start' || true
  sleep 2

  # Start API
  cd $APP_DIR/apps/api && nohup node dist/index.js > /tmp/api.log 2>&1 &

  # Start Web
  cd $APP_DIR/apps/web && nohup npm run start > /tmp/web.log 2>&1 &

  sleep 4

  # Verify
  echo '=== API health ===' && curl -s http://localhost:3000/health && echo ''
  echo '=== Web health ===' && curl -s http://localhost:3001/ | head -c 200 && echo ''
\"
"

echo "========================================="
echo "Deploy complete!"
echo "========================================="
echo "API:    https://h7nda-3000.aiccloud.online"
echo "Web:    https://h7nda-3001.aiccloud.online"
echo "========================================="
