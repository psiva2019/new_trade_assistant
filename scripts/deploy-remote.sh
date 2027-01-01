#!/bin/bash
set -euo pipefail

APP_DIR="${APP_DIR:-/root/new_trade_assistant}"
BRANCH="${BRANCH:-new_main}"
API_PUBLIC_URL="${API_PUBLIC_URL:-https://h7nda-3000.aiccloud.online}"
WS_PUBLIC_URL="${WS_PUBLIC_URL:-wss://h7nda-3000.aiccloud.online}"
PNPM_BIN="$HOME/.local/share/pnpm/bin"
export PATH="$PNPM_BIN:$PATH"

load_api_env() {
  if [ -f "$APP_DIR/apps/api/.env" ]; then
    set -a && . "$APP_DIR/apps/api/.env" && set +a
  elif [ -f "$APP_DIR/.env" ]; then
    set -a && . "$APP_DIR/.env" && set +a
  fi
}

echo "[1/6] Pulling latest code from origin/$BRANCH..."
cd "$APP_DIR"
git fetch origin "$BRANCH"
git reset --hard "origin/$BRANCH"

echo "[2/6] Installing pnpm and API dependencies..."
command -v pnpm >/dev/null 2>&1 || curl -fsSL https://get.pnpm.io/install.sh | sh -
export PATH="$PNPM_BIN:$PATH"
cd "$APP_DIR" && pnpm install --frozen-lockfile

echo "[3/6] Building TypeScript (API)..."
cd "$APP_DIR" && pnpm build

echo "[4/6] Running database migration..."
cd "$APP_DIR/apps/api"
load_api_env
export DATABASE_URL="${DATABASE_URL:-postgresql://trader:trader@127.0.0.1:5432/trader}"
pnpm exec tsx scripts/migrate.ts

echo "[5/6] Configuring web env and building Next.js (Web)..."
cat > "$APP_DIR/apps/web/.env" <<ENVEOF
NEXT_PUBLIC_API_URL=$API_PUBLIC_URL
NEXT_PUBLIC_WS_URL=$WS_PUBLIC_URL
ENVEOF
cd "$APP_DIR/apps/web" && pnpm install --frozen-lockfile && pnpm run build

echo "[6/6] Restarting services..."
# Preserve existing apps/api/.env (secrets, AI keys, Binance keys); only warn if missing
if [ ! -f "$APP_DIR/apps/api/.env" ] && [ ! -f "$APP_DIR/.env" ]; then
  echo "WARNING: No .env found at $APP_DIR/apps/api/.env or $APP_DIR/.env"
  cat > "$APP_DIR/apps/api/.env" <<'ENVEOF'
DATABASE_URL=postgresql://trader:trader@127.0.0.1:5432/trader
REDIS_URL=redis://127.0.0.1:6379
ENVEOF
fi

pkill -f '[n]ode dist/index.js' || true
pkill -f '[n]ext-server' || true
pkill -f '[n]ext start' || true
sleep 2

cd "$APP_DIR/apps/api"
load_api_env
nohup node dist/index.js > /tmp/api.log 2>&1 < /dev/null &

cd "$APP_DIR/apps/web"
nohup pnpm run start > /tmp/web.log 2>&1 < /dev/null &

# Wait up to 20s for both API and Web to respond
API_OK=0
WEB_OK=0
for i in $(seq 1 10); do
  sleep 2
  if [ "$API_OK" -eq 0 ] && curl -sf http://localhost:3000/health >/dev/null 2>&1; then
    API_OK=1
  fi
  if [ "$WEB_OK" -eq 0 ] && curl -sf http://localhost:3001/ >/dev/null 2>&1; then
    WEB_OK=1
  fi
  if [ "$API_OK" -eq 1 ] && [ "$WEB_OK" -eq 1 ]; then
    break
  fi
done

echo "API health: $(curl -s http://localhost:3000/health || echo 'UNREACHABLE')"
echo "WEB status: $(curl -s -o /dev/null -w '%{http_code}' http://localhost:3001/ || echo 'UNREACHABLE')"

if [ "$API_OK" -ne 1 ]; then
  echo "ERROR: API failed health check. Last 40 lines of /tmp/api.log:"
  tail -n 40 /tmp/api.log || true
  exit 1
fi
if [ "$WEB_OK" -ne 1 ]; then
  echo "ERROR: Web failed health check. Last 40 lines of /tmp/web.log:"
  tail -n 40 /tmp/web.log || true
  exit 1
fi

echo "========================================="
echo "Deploy complete! (commit $(cd "$APP_DIR" && git rev-parse --short HEAD))"
echo "API: $API_PUBLIC_URL"
echo "Web: ${API_PUBLIC_URL/-3000/-3001}"
echo "========================================="
