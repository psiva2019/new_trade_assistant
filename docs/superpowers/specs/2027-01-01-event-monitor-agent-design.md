# Event Monitor Agent & High-Volatility Auto-Pause — Design Doc

**Date:** 2027-01-01
**Status:** Approved (user confirmed Approach A + all conservative safety defaults)
**Repository:** `psiva2019/new_trade_assistant` (`apps/api`, `packages/shared`, `apps/web`)

---

## 1. Intent & Why

Major scheduled macro announcements (FOMC, US CPI, NFP, monthly BTC/ETH options expiry) and breaking crypto catalysts (Binance listings/delistings, hacks, regulatory news, upgrades) cause sharp price spikes and whipsaws.

Normal trading relies on slower S/R `LIMIT` entries and a 10-minute Auto-Pick cycle. The user wants:

1. **Auto-pause normal Auto-Pick** during high-impact event windows.
2. **A dedicated Event Monitor Agent** behind a toggle switch (with `ntfy.sh` + in-app notifications) that monitors live prices and news every **15–30s** (`20s` default) during an event window.
3. **Conservative opportunity capture:** Wait for the post-news momentum move, pick the **best coin** based on the event/news, take **at most 1 trade per event** (and across overlapping event windows), risk only **5% of balance**, choose **`SPOT` or `FUTURES` (`ISOLATED` margin, capped `2x` leverage)**, and enter with a **`MARKET` order** plus volatility/news-scaled **SL & TP**.
4. **Supervisor (`super`) control:** Every Event Monitor trade proposal must pass through `super-agent` before execution, with full audit traces in the Agents Inspector.

---

## 2. Finalized Safety Decisions (Builder Check Resolved)

1. **5% Hard Cap & Futures Leverage:**
   - Event trades use `allocationPct = Math.min(5, userEventAllocationPct)` (`5%` default).
   - **Never bump above 5%** to meet Binance `minNotional` — if 5% of free balance is below `minNotional`, **strictly skip** the trade with a clear trace.
   - On Futures event entries, leverage is capped at **`Math.min(riskMaxLeverage, 2)`** (conservative `max 2x` `ISOLATED` margin).
2. **Google News RSS vs. Scheduled/Manual/Binance Feeds:**
   - **`source: 'rss'` (Google News breaking headlines)** → **Auto-pause + `ntfy` alert ONLY** (never fires live `MARKET` orders automatically; deduplicated by category cooldown so one developing rumor cannot spawn repeated events).
   - **Scheduled presets, user manual events, and official Binance listing/delisting announcements (`source: 'preset' | 'manual' | 'binance'`)** → Eligible for Event Monitor auto-trading when `event_monitor_enabled = true`.
3. **Existing Positions & `EXECUTED` State Ownership:**
   - Symbols that already have an `open` or `pending` position are **excluded** from Event Monitor candidates (so an event breakout never accidentally closes an unrelated swing position).
   - **`execution-agent` owns finalizing `trade_executed = true`, `status = 'EXECUTED'`, and sending `EVENT_ENTRY`** — only **after** Binance accepts the order. If execution skips or fails, it marks `status = 'SKIPPED'` with the exact reason (no false alerts).
   - `super-agent` leaves `status = 'PROPOSED'` when enqueueing `executionQueue`.
4. **Multi-User Global Event Overrides:**
   - New `user_event_overrides (user_id, event_id, enabled)` table handles toggling global `preset`/`rss`/`binance` events per user without mutating shared rows.
5. **`BOTH` Mode, `maxOpenPositions`, and Overlapping Windows:**
   - In `BOTH` mode, event `BUY` stays pinned to **`SPOT LONG`** (no liquidation risk) and `SELL` opens **`FUTURES SHORT` (`ISOLATED`, max `2x`)**. In `FUTURES` mode, either `LONG` or `SHORT` is allowed. In `SPOT` mode, `SELL` breakouts are skipped cleanly.
   - If `openPositions >= maxOpenPositions`, Event Monitor skips LLM calls upfront (notes capacity limit).
   - At most **1 executed event trade across overlapping active event windows** per user.

---

## 3. Data Model (`apps/api/src/db/schema.ts` + idempotent `apps/api/scripts/migrate.ts`)

- **Enum:** `ALTER TYPE agent ADD VALUE IF NOT EXISTS 'event';`
- **`user_settings` columns:**
  - `event_guard_enabled` (`boolean`, default `true`)
  - `event_monitor_enabled` (`boolean`, default `false`)
  - `event_notify_enabled` (`boolean`, default `true`)
  - `event_allocation_pct` (`numeric(5,2)`, default `'5.00'`) — server-clamped `1..5`
  - `event_pre_buffer_mins` (`integer`, default `15`)
  - `event_post_window_mins` (`integer`, default `30`)
- **`market_events` table:** `id`, `user_id` (nullable = global), `title`, `category`, `impact` (`HIGH`|`MEDIUM`), `source` (`preset`|`manual`|`rss`|`binance`), `external_key` (unique nullable), `symbols` (`jsonb`), `notes`, `start_at`, `pre_buffer_mins`, `post_window_mins`, `enabled`, `created_at`.
- **`user_event_overrides` table:** `(user_id, event_id)` PK, `enabled` (`boolean`), `updated_at`.
- **`event_monitor_runs` table:** `id`, `user_id`, `event_id` (FK cascade), `status` (`PRE_PAUSE`|`WATCHING`|`PROPOSED`|`EXECUTED`|`SKIPPED`|`COMPLETED`), `checks_count`, `last_check_at`, `last_note`, `selected_symbol`, `selected_market`, `selected_side`, `trade_executed`, `position_id`, `notified_start`, `notified_end`, `created_at`, `updated_at`, `UNIQUE (user_id, event_id)`.

---

## 4. Verified 2027 Preset Seed (`apps/api/src/agents/events/presets.ts`)
- **FOMC Rate Decisions (7):** `2027-01-27T19:00:00Z`, `2027-03-17T18:00:00Z`, `2027-04-28T18:00:00Z`, `2027-06-09T18:00:00Z`, `2027-07-28T18:00:00Z`, `2027-09-15T18:00:00Z`, `2027-11-17T19:00:00Z`.
- **US CPI Releases (12, BLS 08:30 ET):** `2027-01-13T13:30:00Z`, `2027-02-11T13:30:00Z`, `2027-03-10T13:30:00Z`, `2027-04-13T12:30:00Z`, `2027-05-12T12:30:00Z`, `2027-06-10T12:30:00Z`, `2027-07-14T12:30:00Z`, `2027-08-11T12:30:00Z`, `2027-09-14T12:30:00Z`, `2027-10-14T12:30:00Z`, `2027-11-10T13:30:00Z`, `2027-12-10T13:30:00Z`.
- **US NFP (12, BLS 08:30 ET):** `2027-01-08T13:30:00Z` + 1st Friday of Feb–Dec 2027.
- **Monthly BTC & ETH Options Expiry (12):** Last Friday of every month at `08:00:00Z`, `symbols: ["BTCUSDT","ETHUSDT"]`.

---

## 5. Runtime Components & API Routes
- `apps/api/src/agents/events/logic.ts` — pure tested helpers: window checks, RSS/listing trade eligibility, deterministic breakout detector (`>= 60s` elapsed, move `>= 0.8%`, volume `>= 1.5×` trailing avg), market resolution (`SPOT`/`FUTURES` respecting `BOTH` safety rule), `clampEventAllocation`, `clampEventLeverage`, `clampEventSlTp`, `extractUsdtSymbols`.
- `apps/api/src/agents/events/presets.ts` — idempotent 2027 preset seeder.
- `apps/api/src/agents/events/feeds.ts` — 5-min poller for Google News RSS (alert/pause only + 60m category cooldown) & Binance CMS listing/delisting announcements (graceful fallback on block).
- `apps/api/src/agents/events/worker.ts` — BullMQ `event-monitor` worker (20s ticks during active windows only).
- `apps/api/src/agents/index.ts` — auto-pause guard in `runAutoPickSchedulerTick`, `20s` `eventMonitorTimer`, `5m` `eventFeedTimer`, seed presets on startup.
- `apps/api/src/agents/super/worker.ts` — handles `source: "event"` proposal approval/blocking (`MIN_EVENT_CONFIDENCE = 0.65`), leaves status `PROPOSED` until `execution` confirms.
- `apps/api/src/agents/execution/worker.ts` — adds explicit `orderType: "MARKET"`, `allocationPct` (hard-capped `<= 5%`, no `minNotional` bump), `maxLeverageOverride: 2`, `slPctOverride` / `tpPctOverride`, `eventId` / `eventTitle`, and finalizes `event_monitor_runs` + `EVENT_ENTRY` / `EVENT_SKIPPED`.
- `apps/api/src/lib/push.ts` — adds `EVENT_WINDOW`, `EVENT_ENTRY`, `EVENT_SKIPPED` notification types respecting `event_notify_enabled`.
- `apps/api/src/modules/events/routes.ts` — `GET /api/events`, `POST /api/events`, `PATCH /api/events/:id`, `DELETE /api/events/:id`, `POST /api/events/settings`, `POST /api/events/refresh-feeds`.
- `apps/api/src/modules/settings/routes.ts` — exposes `pausedByEventTitle` on `GET /api/settings/auto-pick`.

---

## 6. Web Mobile UI (`apps/web`)
- `apps/web/src/components/mobile/EventsView.tsx` — toggles (Auto-Pause, Event Monitor, Event Notifications), `1–5%` cap + `max 1/event` summary, Live Active Event status card, Upcoming Events countdown list with enable/delete & `Refresh Feeds`, `+ Add Event` bottom-sheet modal.
- `apps/web/src/app/dashboard/page.tsx` — 4-tab bottom bar (`Dashboard`, `Events` with live dot, `Agents`, `Settings`).
- `apps/web/src/components/mobile/AgentsView.tsx` & `types.ts` — adds `Event Monitor` node feeding into `Super Agent`.
- `apps/web/src/components/mobile/DashboardView.tsx` — shows `"Paused for Event: <title>"` in Auto-Pick Schedule when guarded.

---

## 7. Verification
- Unit tests in `apps/api/tests/events.test.ts` (all existing 12 + new event tests pass).
- `pnpm build` (API + shared) and `pnpm --dir apps/web exec tsc --noEmit && pnpm --dir apps/web run build`.
- Push to `origin/new_main`, verify GitHub Actions `Deploy to VPS` succeeds, and verify live routes return HTTP `200`.
