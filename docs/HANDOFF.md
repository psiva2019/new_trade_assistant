# Project Handoff Guide (Antigravity / Developer Onboarding)

> **To a new Antigravity session / account:** Read this file first to catch up quickly on `psiva2019/new_trade_assistant` without needing the prior chat history. No secrets or API keys are stored here.

## 1. Repository & Branch
- **Repo:** `https://github.com/psiva2019/new_trade_assistant`
- **Primary working branch:** `new_main`
- **Current state:** `61a29e8` (clean CI/CD deploy verified on VPS)
- **Apps in monorepo:**
  - `apps/api` — Fastify 4 + TypeScript + PostgreSQL (`pg` + Drizzle schema) + Redis/BullMQ multi-agent trading engine (`:3000`)
  - `apps/web` — Next.js 14 (App Router) mobile-first web dashboard with OLED Black / Light themes (`:3001`)
  - `apps/mobile` — Expo React Native iOS app (**constraint: do NOT modify `apps/mobile` unless explicitly requested**)
  - `packages/shared` — shared types/utilities

## 2. Core Non-Negotiable Trading Rules
Keep these invariants intact on every future change:
1. **Always S/R-checked `LIMIT` (`GTC`) entries — NEVER `MARKET` entries:**
   - Every new entry (Manual, Auto Pick, Scheduler, and Event Monitor, on both Spot and Futures) computes 1h Support/Resistance (`computeSupportResistance` + `computeTradePlan` in `apps/api/src/agents/sr.ts`) and submits a `LIMIT` order.
   - Only reversal exit signals close existing positions via `MARKET`.
2. **Futures are strictly `ISOLATED` margin** (never `CROSSED`). Refuses entry if `ISOLATED` margin enforcement fails.
3. **`BOTH` mode routing (`apps/api/src/agents/execution/worker.ts` & `events/logic.ts`):**
   - Never opens two positions for the same signal.
   - `BUY` → **Spot `LONG`** (no liquidation risk).
   - `SELL` → **Futures `SHORT` (`ISOLATED`)**.
   - Opposite signal on an existing coin closes/cancels the existing position in its original market.
4. **SL-Hit Learning & Wick-Safe SL (`sr.ts`, `learnings-core.ts`, `learnings.ts`):**
   - `slBufferPct` is `0.45%–1.35%`; `minSlDistPct` has an ATR-aware floor (`>= 1.35%`).
   - Recent `SL_HIT` / losing closed trades are injected into **TA** and **Super** agent prompts (even if excluded from Final PnL).
   - A symbol hit by SL within **12h** is put on Auto Pick cooldown (`scanner/worker.ts`) and requires higher Super confidence (`0.72` vs `0.60`).
   - A symbol hit by SL within **72h** gets a `1.25x` extra SL cushion in `computeTradePlan`.
5. **Automatic `Drawdown Kill %` Auto-Stop (`drawdown-core.ts`, `drawdown.ts`):**
   - Compares **24h non-excluded realized PnL + live open unrealized PnL** against `riskDailyDrawdownKillPct` of live Spot + Futures USDT wallet balance.
   - When reached, automatically sets `user_settings.paused = true`, blocks new entries in `execution/worker.ts` and `scanner/worker.ts`, checks after position closes in `monitor.ts`, and sends a `DRAWDOWN_KILL` push alert. Set to `0` to disable.
6. **Clean Active vs. History & Inspector Separation:**
   - `monitor.ts` must **not** insert standalone `run_id = NULL` `execution` rows into `decision_traces` (those create fake `MANUAL Exec BUY/SELL 1.00` runs).
   - Dashboard `Active Positions` shows only `open` and `pending` positions; `Recent Decisions` hides runs tied to closed/canceled positions.
   - `History` tab (`HistoryView.tsx`) separates `All` / `Futures` / `Spot` closed & canceled trades with outcome filters, exit prices, and per-trade `exclude_from_pnl` + `Reset PnL` baseline controls.
   - `AgentsView.tsx` has **Pipeline Flow Diagram removed/always hidden** and includes a category filter (`All Types`, `Auto Pick`, `Manual`, `Event`).
7. **Event Monitor Safety:**
   - Auto-pauses normal Auto Pick during HIGH-impact event windows.
   - RSS news only alerts/pauses (never auto-trades).
   - Tradable sources (presets, manual events, Binance listings/delistings) require `>= 0.8%` 3m move + `>= 1.5x` volume spike, Supervisor approval, `1–5%` max balance (no min-notional bump), `<= 2x` ISOLATED Futures cap, max 1 trade per event, and S/R-checked `LIMIT` entry.

## 3. Key Files Map
- **Database schema & migrations:** `apps/api/src/db/schema.ts`, `apps/api/scripts/migrate.ts` (idempotent SQL; runs automatically in deploy)
- **Agents:**
  - `apps/api/src/agents/scanner/worker.ts` — Auto Pick coin selector (+ 12h SL cooldown + drawdown check)
  - `apps/api/src/agents/ta/worker.ts` — Technical indicators + S/R + SL-hit lessons
  - `apps/api/src/agents/sentiment/worker.ts` — Fear & Greed + RSS news sentiment
  - `apps/api/src/agents/events/worker.ts`, `events/logic.ts` — Event Guard & Event Monitor Agent
  - `apps/api/src/agents/super/worker.ts` — Final AI decision & Event approval (+ 12h SL cooldown confidence bar)
  - `apps/api/src/agents/execution/worker.ts` — Risk gates, S/R `LIMIT` execution, `ISOLATED` Futures, Spot/Futures protection
  - `apps/api/src/agents/monitor.ts` — Pending fill promotion, SL/TP auto-repair, exit detection (fixes omitted Futures `positionRisk`), closes persistence (`exit_price`, `close_reason`), drawdown check
  - `apps/api/src/agents/protection.ts` — Spot OCO (`LIMIT_MAKER` + `STOP_LOSS_LIMIT`) and Futures Algo (`STOP_MARKET` / `TAKE_PROFIT_MARKET` on `MARK_PRICE`)
  - `apps/api/src/agents/sr.ts` — Real 1h swing S/R clustering, ATR(14), wick-safe SL/TP trade plans
  - `apps/api/src/agents/learnings-core.ts` & `learnings.ts` — SL-hit lesson formatting & cooldowns
  - `apps/api/src/agents/drawdown-core.ts` & `drawdown.ts` — Daily Drawdown Kill % auto-stop
- **API routes:**
  - `apps/api/src/modules/agents/routes.ts` — `/analyze`, `/analyze/auto`, `/decisions`, `/positions` (with `?status=&market=`), `POST /positions/sync`, `PATCH /positions/:id`, `/orders`, `/reports`
  - `apps/api/src/modules/binance/routes.ts` & `pnl-filter.ts` — `/binance/balances`, `/binance/pnl`, `POST /binance/pnl/reset-baseline`, `/binance/klines/:symbol`, `/binance/symbols`
  - `apps/api/src/modules/settings/routes.ts` — encrypted API keys, AI model config, risk rules, Auto-Pick schedule, pause toggle, push test
  - `apps/api/src/modules/events/routes.ts` — Market Events CRUD & Event Monitor toggles
- **Web UI (`apps/web/src/components/mobile/`):**
  - `apps/web/src/app/dashboard/page.tsx` — 5-tab mobile shell (`Dashboard`, `History`, `Events`, `Agents`, `Settings`)
  - `DashboardView.tsx`, `HistoryView.tsx`, `EventsView.tsx`, `AgentsView.tsx`, `SettingsView.tsx`, `InfoTip.tsx`, `types.ts`
  - `apps/web/src/components/PositionChart.tsx` — Interactive foldable Entry / Exit / SL / TP candlestick chart
- **Push notifications:** `apps/api/src/lib/push.ts` (in-app DB + `ntfy.sh` + Expo Push)

## 4. Verification & Deployment Workflow
Run before pushing any change:
```bash
pnpm --dir apps/api exec tsx --test tests/*.test.ts
pnpm --dir apps/api build
pnpm --dir apps/web exec tsc --noEmit
pnpm --dir apps/web build
```
Push to `new_main` to trigger `.github/workflows/deploy.yml`:
1. Runs **Verify (Tests + Builds)** (26+ API unit tests, API `tsc`, Web `tsc --noEmit` & `next build`).
2. Runs **Deploy to VPS** over SSH (runs idempotent `scripts/migrate.ts`, builds, restarts API `:3000` and Web `:3001`).

**Important testing rule:** Pure helper tests (`*-core.ts`, `pnl-filter.ts`, `sr.ts`, `events/logic.ts`) must never import `apps/api/src/config/env.ts` directly (Zod throws without env vars in CI).

## 5. Recent Key Commits
- `61a29e8` — Fix Events tab infinite refresh loop (stabilize `onActiveChange` ref & callbacks)
- `9e1fb3e` — Enforce S/R `LIMIT` entries everywhere (including Event Monitor) + implement automatic `Drawdown Kill %` auto-stop
- `2357608` — Add tap-friendly `(i)` InfoTip buttons across all 5 web tabs
- `b8de173` — SL-hit learnings & wick-safe SL buffers, Final PnL loss exclusion & baseline reset, History tab, `Check Status` sync, hide Pipeline Flow, Inspector category filter
- `98d2390` — Event Monitor Agent, Auto-Pause Guard, Supervisor approval, mobile Events tab
