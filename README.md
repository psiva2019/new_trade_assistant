# Binance Multi-Agent Trade Assistant

An AI-assisted, risk-guarded **Binance Spot & USD-M Futures** trading platform built with a multi-agent **BullMQ** pipeline, real-time **1h Support & Resistance** planning, automated **SL/TP protection**, **loss-learning feedback**, **market-event guards**, and a **mobile-first OLED Black / Light web dashboard**.

> **Disclaimer:** This software is for educational, engineering, and automated workflow experimentation. Always validate thoroughly on **Binance Testnet** before considering Mainnet. Cryptocurrency trading involves significant financial risk.

---

## Key Features

### Multi-Agent Analysis Pipeline
- **Coin Analyser (`scanner`)**: Scans top liquid USDT pairs on Binance, excludes open/pending positions and coins on **12-hour post-SL cooldown**, and rotates candidates automatically.
- **Technical Analysis Agent (`ta`)**: Computes **RSI(14)**, **MACD**, **Bollinger Bands (20,2)**, **EMA20 / EMA50**, **ATR(14)**, and clustered **1h Support & Resistance zones**, enriched with recent SL-hit learnings.
- **Sentiment Agent (`sentiment`)**: Evaluates Fear & Greed index and recent crypto news headlines.
- **Event Monitor Agent (`event`)**: Tracks scheduled macro events (FOMC, CPI, NFP), custom user events, and official Binance listings/delistings. Auto-pauses regular Auto-Pick during HIGH-impact windows and watches for breakout momentum (`>= 0.8%` 3m move + `>= 1.5x` volume spike).
- **Supervisor Agent (`super`)**: Synthesizes TA + Sentiment (or reviews Event Monitor proposals) and enforces strict confidence gates (`>= 0.60` normal, **`>= 0.72` during 12h post-SL cooldown**, `>= 0.65` for event proposals).
- **Execution Agent (`execution`)**: Non-LLM deterministic executor enforcing risk limits, `ISOLATED` Futures margin, S/R-checked `LIMIT` entries, and real Binance SL/TP placement.

### Risk & Protection Engineering
- **Always S/R-Checked `LIMIT` Entries:** Every new entry (Manual, Auto Pick, Scheduler, and Event Monitor) analyzes the last 100 × 1h Binance candles and submits a `LIMIT` (`GTC`) order — never `MARKET`. *(Only reversal closes exit via `MARKET`.)*
- **Real Binance SL/TP Protection:**
  - **Spot:** Places **OCO** orders (`LIMIT_MAKER` TP + `STOP_LOSS_LIMIT` SL) with balance-settlement retries and standalone fallback.
  - **Futures (`ISOLATED` only):** Auto-detects Hedge vs. One-Way mode, checks live `markPrice`, and places `STOP_MARKET` / `TAKE_PROFIT_MARKET` conditional algo orders (`MARK_PRICE`, `closePosition=true`).
- **SL-Hit Learning & Wick-Safe Buffers:** Recent stop-loss hits are fed back into TA & Super prompts, trigger a 12h Auto-Pick cooldown, and add a **`+25%` (`1.25x`) extra SL cushion** for 72h on the same symbol.
- **Automatic `Drawdown Kill %` Circuit Breaker:** Monitors **24h non-excluded realized PnL + live open unrealized PnL** against your configured % of live Spot + Futures balance. Automatically flips **Pause Trading** ON, blocks new entries, and sends a push alert when triggered.
- **`BOTH` Mode Safety Routing:** Never opens duplicate positions across markets.
  - `BUY` → **Spot `LONG`** (zero liquidation risk).
  - `SELL` → **Futures `SHORT` (`ISOLATED`)**.
- **24/7 Position Monitor & Auto-Repair:** Promotes filled pending Limit entries immediately to active SL/TP protection, retries missing protection legs every 5 minutes, detects closed Spot/Futures exits cleanly (saving `exit_price` and `close_reason`), cancels stale 4h Limit orders, and cleans up orphaned conditional orders.

### Mobile-First Web Dashboard (`apps/web`)
- **5-Tab Navigation:** `Dashboard`, `History`, `Events`, `Agents`, `Settings`
- **OLED Black & Light Themes** with tap-friendly **`(i)` Info buttons** explaining every control
- **Interactive Foldable Charts:** Inspect candlestick/area charts with Entry, Exit, SL, TP, and Risk:Reward overlay
- **Active vs. History Separation:** Dashboard shows only active `open`/`pending` positions and in-flight/active decisions; **History** separates Futures positions & Spot trades with Win/Loss/Canceled filters, per-trade `Exclude/Include in PnL`, and `Reset PnL` baseline
- **On-Demand `Check Status` Sync:** Immediately syncs live Binance fills/closes without waiting for the background loop
- **Prompt, Token & Cost Inspector:** Inspect full LLM prompts, reasoning, latency, and USD cost with **Status**, **Category (`Auto Pick` / `Manual` / `Event`)**, and **Coin** filters
- **Lock-Screen Alerts via `ntfy.sh`:** Instant alerts for Limit fills, SL/TP hits, Auto Pick runs, Market Events, and Drawdown Kill triggers

---

## Architecture

```mermaid
flowchart TD
    Trigger["Manual Analyze / Auto-Pick Scheduler / Event Monitor"] --> Scanner["Coin Analyser (Auto Only)"]
    Scanner --> TA["TA Agent (Indicators + 1h S/R + SL Lessons)"]
    Scanner --> Sent["Sentiment Agent (Fear & Greed + News)"]
    Trigger -->|Manual| TA
    Trigger -->|Manual| Sent
    TA --> Super["Super Agent (Confidence + Cooldown Gates)"]
    Sent --> Super
    Events["Event Monitor Agent (20s Post-News Watch)"] --> Super
    Super -->|BUY / SELL| Exec["Execution Agent (Risk Gates + Drawdown Kill %)"]
    Exec --> SR["1h S/R LIMIT Entry + SL/TP Plan"]
    SR -->|BUY in BOTH / SPOT| Spot["Binance Spot (OCO SL/TP)"]
    SR -->|SELL in BOTH / FUTURES| Fut["Binance Futures ISOLATED (Algo SL/TP)"]
    Spot --> Mon["Position Monitor (Fill, Repair, Exit, Drawdown Check)"]
    Fut --> Mon
    Mon --> Notify["In-App + ntfy.sh / Expo Push Alerts"]
```

---

## Repository Structure

```text
new_trade_assistant/
├── apps/
│   ├── api/                 # Fastify 4 API, BullMQ workers, Binance client, unit tests
│   │   ├── scripts/         # Idempotent Postgres migrations (migrate.ts)
│   │   ├── src/agents/      # scanner, ta, sentiment, events, super, execution, monitor, sr, protection, drawdown, learnings
│   │   ├── src/modules/     # auth, settings, agents, binance, events routes
│   │   └── tests/           # Pure Node test suite (tsx --test)
│   ├── web/                 # Next.js 14 mobile-first dashboard (OLED Black & Light themes)
│   └── mobile/              # Expo React Native iOS companion app
├── packages/shared/         # Shared TypeScript definitions
├── docs/
│   ├── USER_GUIDE.md        # Complete end-user manual
│   ├── HANDOFF.md           # Developer / Antigravity context handoff
│   └── LINKEDIN_POST.md     # LinkedIn post & article drafts
└── .github/workflows/
    ├── deploy.yml           # CI tests/builds + automatic SSH deploy to VPS
    └── build-ios-ipa.yml    # Unsigned iOS IPA build workflow
```

---

## Tech Stack
- **Backend:** Node.js 22, TypeScript, Fastify 4, BullMQ, Redis (`ioredis`), PostgreSQL (`pg` + Drizzle ORM), Zod, `technicalindicators`, OpenAI-compatible / Gemini LLM client
- **Frontend:** Next.js 14 (App Router), React 18, Tailwind CSS, Recharts, Lucide Icons
- **Mobile:** Expo / React Native (optional companion app)
- **Infra / CI:** pnpm workspaces, Docker Compose, GitHub Actions (`deploy.yml`), `ntfy.sh` push alerts

---

## Getting Started (Local / Self-Hosted)

### 1. Prerequisites
- Node.js 22+ and `pnpm`
- PostgreSQL 15+ and Redis 7+
- Binance Testnet or Mainnet API keys (Spot & optional USD-M Futures)
- Gemini or OpenAI-compatible API key

### 2. Configure Environment
```bash
cp .env.example .env
# Fill in DATABASE_URL, REDIS_URL, MASTER_ENCRYPTION_KEY, JWT_SECRET,
# GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET, AI & Binance settings.
```

> API keys entered in the **Settings** tab are encrypted at rest with `AES-256-GCM` using `MASTER_ENCRYPTION_KEY`.

### 3. Install, Migrate & Run
```bash
pnpm install

# Start Postgres & Redis locally (optional)
docker compose up -d

# Run idempotent database migrations
pnpm --dir apps/api exec tsx scripts/migrate.ts

# Run API (:3000) & BullMQ workers
pnpm --dir apps/api dev

# Run Web Dashboard (:3001)
pnpm --dir apps/web dev
```

### 4. Verify Tests & Production Builds
```bash
# Run all API unit tests (26 tests)
pnpm --dir apps/api exec tsx --test tests/*.test.ts

# Build API & type-check + build Web
pnpm --dir apps/api build
pnpm --dir apps/web exec tsc --noEmit
pnpm --dir apps/web build
```

---

## CI/CD Deployment

Every push to `new_main` runs `.github/workflows/deploy.yml`:
1. **Verify (Tests + Builds):** Installs dependencies, runs unit tests, compiles `apps/api`, type-checks and builds `apps/web`.
2. **Deploy to VPS:** Connects over SSH using GitHub Secrets (`VPS_HOST`, `VPS_PORT`, `VPS_USER`, `VPS_SSH_KEY`), pulls latest code, runs idempotent DB migrations (`scripts/migrate.ts`), builds, and restarts both API (`:3000`) and Web (`:3001`).

---

## Documentation
- **[User Guide](docs/USER_GUIDE.md)** — Step-by-step guide to every screen, setting, risk control, and trading rule.
- **[Handoff Guide](docs/HANDOFF.md)** — Engineering architecture & onboarding notes for continuing development.
- **[LinkedIn Post & Article Draft](docs/LINKEDIN_POST.md)** — Ready-to-publish write-up for sharing this project.
