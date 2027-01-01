# Binance Trade Assistant — User Guide

Welcome to the **Binance Multi-Agent Trade Assistant**. This guide explains every tab, control, and automated safety feature inside the mobile-first web app.

> **Tip inside the app:** Almost every card, setting, and KPI has a small **`(i)`** button. Tap it anytime for a quick explanation without leaving your screen.

---

## 1. Quick Start Checklist

1. **Sign in** with your Google account and open the **Settings** tab.
2. **Start in Testnet Mode (ON)** until you have validated behavior end-to-end.
3. Add your **Binance API Keys** (Spot, plus separate Futures Testnet key if trading Futures on Testnet) and your **AI Provider** URL, Model, Fallback Model, and API Key.
4. Choose your **Binance Mode** (`SPOT`, `FUTURES`, or `BOTH`) and configure **Risk Rules**.
5. (Optional) Add a private **`ntfy.sh` Topic** and tap **Send Test Notification** to receive instant iPhone lock-screen alerts.
6. Tap **Save Changes**, then head to **Dashboard** to run your first analysis.

---

## 2. Understanding the 3 Trading Modes

| Mode | On `BUY` Signal | On `SELL` Signal (no open position) |
|---|---|---|
| **`SPOT`** | Opens **Spot `LONG`** | Skipped (Spot cannot short) |
| **`FUTURES`** | Opens **Futures `LONG` (`ISOLATED`)** | Opens **Futures `SHORT` (`ISOLATED`)** |
| **`BOTH`** | Opens **Spot `LONG`** (no liquidation risk) | Opens **Futures `SHORT` (`ISOLATED`)** |

- **`BOTH` never opens two trades at once** — it picks the safer market for the direction (`BUY` → Spot, `SELL` → Isolated Futures).
- If a coin already has an open or pending position:
  - **Same direction signal** → skipped (no duplicate entry).
  - **Opposite direction signal** → closes the existing position (or cancels it if still pending) in its original market.
- If using `BOTH` mode, keep USDT funded in **both** Spot and Futures wallets.

---

## 3. Navigation Tabs

### A. Dashboard
- **Run Agent Analysis:**
  - **Coin (USDT):** Pick any live Binance USDT pair from the searchable picker.
  - **Mode Override:** Use `Def` (Settings default) or override per run (`SPOT`, `FUT`, `BOTH`).
  - **Model / Fallback Override:** Optionally test another model for a single run.
  - **`▶ Analyze`:** Runs TA + Sentiment + Super agents on your chosen coin.
  - **`✦ Auto Pick`:** Runs the **Coin Analyser** first to choose the strongest liquid USDT pair automatically (skipping open/pending coins and coins on 12h post-SL cooldown).
- **Auto-Pick Schedule:** Set your interval in minutes and turn Auto Pick on/off. Displays the exact **next run time** and a live **countdown**. Automatically pauses when Max Positions is reached, during HIGH-impact Market Events, or when `Drawdown Kill %` triggers.
- **KPI Grid:** Active Positions (`open` + `pending`), **Net PnL** (30d realized + live uPnL, respecting exclusions/baseline), Decisions count, and Total Available USDT.
- **Binance Balance (USDT):** Live Spot & Futures wallet balances, open uPnL, 7d/30d realized PnL, and fees/funding.
- **Recent Decisions:** Shows only in-flight pipelines and active executed trades. Tap any step pill (`Coin Analyser`, `TA`, `Sentiment`, `Super`, `Exec`) to view reasoning and the full prompt sent to the LLM.
- **Active Positions:**
  - Shows only **`open`** and **`pending`** entries (closed trades move automatically to **History**).
  - Displays clear live status (`PENDING LIMIT · NEW`, partial fill %, `OPEN · SL/TP ✓`, or `OPEN · CHECKING SL/TP`).
  - Tap **`Check Status`** to immediately sync Binance fills, SL/TP orders, and closes on demand.
  - Tap **`View Chart (Entry / TP / SL)`** to expand an interactive candlestick/area chart.
  - **`Mark Closed` / `Mark Canceled`** is available as a manual fallback if an old record ever needs cleanup.
- **Interval Reports:** Periodic 4-hour portfolio snapshots showing balance, 4h PnL change, and open position count.

### B. History
- Dedicated archive separating **Futures positions** and **Spot trades** cleanly from the Dashboard.
- Filter by **Market** (`All`, `Futures`, `Spot`) and **Outcome** (`All`, `TP / Win`, `SL / Loss`, `Canceled`).
- Shows Entry price, real **Exit price**, SL/TP targets, S/R plan note, opened/closed timestamps, realized PnL, and foldable **Entry / Exit / SL / TP Chart**.
- **PnL Controls:**
  - **`Exclude from PnL` / `Include in PnL`:** Toggle any individual closed trade out of Dashboard Final Net PnL while **keeping it as a learning** for the AI agents.
  - **`Reset PnL`:** Sets a baseline timestamp to now so past closed losses no longer impact your displayed Net PnL going forward.

### C. Events
- Tracks major crypto & macro catalysts (FOMC, CPI, NFP, Binance listings/delistings, and custom user events).
- **Auto-Pause Normal Auto-Pick:** Automatically pauses standard Auto Pick cycles during HIGH-impact event buffers.
- **Event Monitor Agent:** Watches eligible events every ~20s for sharp breakouts (`>= 0.8%` 3m move + `>= 1.5x` volume spike). Requires Supervisor approval, max **1 trade per event**, hard **1%–5% allocation cap**, max **2x ISOLATED Futures**, and still uses an **S/R-checked `LIMIT` entry** (never `MARKET`).
- **Event Notifications:** Push alerts when event windows open/close, when Supervisor blocks a proposal, or when an event trade is placed.
- **Add Event:** Schedule custom events with title, category, impact, start time, pre/post buffers, and affected USDT pairs.

### D. Agents
- Displays **Total Tokens**, **Estimated Cost (USD)**, **Analysis Runs** (`auto · manual · event`), and **Agent Calls**.
- **Prompt, Token & Cost Inspector:** Expand any run to review each agent's vote, confidence, latency, token breakdown, cost, reasoning, and exact prompt sent.
- Filter by:
  - **Status:** `Orders Taken`, `HOLD / Skip`, `All`
  - **Category:** `All Types`, `Auto Pick`, `Manual`, `Event`
  - **Coin:** Any analyzed USDT pair

### E. Settings
- **Trading Controls:**
  - **Pause Trading (Kill-Switch):** Immediately blocks all new entries (open SL/TP orders stay live on Binance). Also turns ON automatically if `Drawdown Kill %` triggers.
  - **Testnet Mode:** Toggle between Binance Testnet and Mainnet.
  - **Binance Mode:** Default mode (`SPOT`, `FUTURES`, or `BOTH`).
- **Binance API Keys & AI Provider:** Encrypted with AES-256-GCM at rest. Leave key inputs blank after saving to keep existing values.
- **Risk Rules:**
  - **Max Alloc %:** Percentage of available USDT balance per trade (Spot notional, or Futures margin before leverage).
  - **Max Positions:** Max combined `open + pending` positions across Spot & Futures.
  - **Max Leverage:** Futures leverage cap (always `ISOLATED` margin; Event trades capped at `2x`).
  - **Drawdown Kill %:** Automatic daily loss circuit-breaker (% of live Spot + Futures USDT balance). When 24h non-excluded realized loss + live unrealized loss hits this %, trading **auto-pauses** and sends a push alert. Set to `0` to disable.
  - **Stop Loss % / Take Profit %:** Target risk percentages used alongside real 1h Support & Resistance zones.
- **Link iPhone App:** Generate a one-time 6-digit pairing code for the native iOS app.
- **App & Notifications:** Switch **Black / Light** theme, configure your **`ntfy.sh` topic**, and send a **Test Notification**.

---

## 4. How Entries, SL, and TP Work

1. **Real 1h Support & Resistance Planning:** Before every new entry, the system fetches the latest **100 × 1h candles** from Binance, clusters swing highs/lows within an ATR tolerance band, and computes **ATR(14)**.
2. **LIMIT-Only Entries:** All new entries (including Event Monitor) place **`LIMIT` (`GTC`)** orders slightly above support (for `BUY`) or slightly below resistance (for `SELL`)—never `MARKET`.
3. **SL & TP Placement:**
   - **SL** is placed below support (or above resistance) with a wick-safe ATR buffer (`0.45%–1.35%` and minimum `1.35%` distance floor).
   - **TP** is placed just inside nearest resistance (or support) where `R:R >= 1.1`.
   - **Spot:** Placed as a single **OCO** order (`LIMIT_MAKER` TP + `STOP_LOSS_LIMIT` SL) once the Limit entry fills.
   - **Futures:** Placed as `STOP_MARKET` and `TAKE_PROFIT_MARKET` conditional orders triggered on `MARK_PRICE` with `closePosition=true`.
4. **How Past Losses Protect Future Entries:**
   - **12h Auto-Pick Cooldown:** Coins stopped out by SL within 12 hours are skipped by Auto Pick.
   - **AI Prompt Learning:** Recent SL-hit details (entry, exit, SL distance %) are shown to TA & Super agents.
   - **Higher Confidence Bar:** Same-symbol re-entries within 12h require Super confidence `>= 0.72` (up from `0.60`).
   - **Extra SL Cushion:** Same-symbol trades within 72h receive a **`+25%` (`1.25x`) wider SL buffer**.
5. **Unfilled Limit TTL:** Pending Limit entries that do not fill within **4 hours** are automatically canceled.

---

## 5. Setting Up Free iPhone Lock-Screen Alerts (`ntfy.sh`)

1. Install the free **ntfy** app from the iOS App Store.
2. Subscribe to a hard-to-guess private topic name (e.g., `my-trader-alerts-x92k7`).
3. Enter that exact topic in **Settings → ntfy.sh Topic** and tap **Save Changes**.
4. Tap **Send Test Notification** to confirm lock-screen delivery.

You will receive alerts for: **Limit fills, TP hits, SL hits, Auto-Pick runs, Event pause/entries/blocks, SL/TP errors, and Drawdown Kill auto-pauses.**
