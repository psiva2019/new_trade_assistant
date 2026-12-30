#!/bin/bash
set -e

echo "========================================="
echo "Binance Trader - VPS Deploy Script"
echo "========================================="

# ⚠️ SECURITY WARNING: Storing passwords in plain text is risky.
# Better alternative: Set up SSH keys (ssh-keygen + ssh-copy-id) and remove this variable.
VPS_USER="root"
VPS_HOST="148.113.20.131"
VPS_PORT="20067"
VPS_PASSWORD="YOUR_VPS_ROOT_PASSWORD_HERE"   # <-- CHANGE THIS
APP_DIR="/root/new_trade_assistant"

SSH_CMD="sshpass -p \"$VPS_PASSWORD\" ssh -p \"$VPS_PORT\" \"$VPS_USER@$VPS_HOST\""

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
echo "Restarting services..."
echo "========================================="

eval "$SSH_CMD \"
  pkill -f 'node dist/index.js' || true
  pkill -f 'next start' || true
  sleep 2
  cd $APP_DIR/apps/api && nohup node dist/index.js > /tmp/api.log 2>&1 &
  cd $APP_DIR/apps/web && nohup npm run start > /tmp/web.log 2>&1 &
  sleep 3
  echo 'API health:'
  curl -s http://localhost:3000/health
  echo ''
  echo 'Web health:'
  curl -s http://localhost:3001/
  echo ''
\""

echo "========================================="
echo "Deploy complete!"
echo "========================================="
echo "API:    https://h7nda-3000.aiccloud.online"
echo "Web:    https://h7nda-3001.aiccloud.online"
echo "========================================="
