# LinkedIn Post & Article Drafts

> Review and customize the bracketed placeholders (like `[link]` or screenshots) before publishing.

---

## Option 1: Short LinkedIn Post (Ready to Paste)

I built a **multi-agent AI crypto trading assistant** for Binance Spot & USD-M Futures — focused less on "letting an LLM gamble" and more on **real engineering guardrails**.

What started as a simple dashboard turned into a full mobile-first trading system with:

- **6 specialized agents (BullMQ + Redis):** Coin Analyser, Technical Analysis (RSI/MACD/Bollinger/EMA/ATR + 1h S/R), Sentiment (Fear & Greed + news), Event Monitor, Supervisor AI, and a deterministic Execution Agent.
- **LIMIT-only entries (never MARKET):** Every new trade checks the last 100 × 1h Binance candles, clusters real swing Support & Resistance zones, and places `GTC` Limit orders — even for breaking market events.
- **Real Binance SL/TP protection:** Spot uses OCO orders with settlement retries; Futures strictly enforce `ISOLATED` margin and place `MARK_PRICE` conditional algo orders (`closePosition=true`).
- **Self-learning from stop-outs:** Recent SL hits automatically feed back into TA & Supervisor prompts, trigger a 12h Auto-Pick cooldown on that coin, raise required AI confidence (`0.60 → 0.72`), and widen the SL cushion (`1.25x`) for 72h to avoid repeat wick sweeps.
- **Automatic Drawdown Kill %:** Continuously tracks 24h realized + open unrealized loss against live wallet equity and auto-pauses trading (with an instant `ntfy.sh` push alert) if the daily loss limit is hit.
- **Mobile-first OLED Black / Light dashboard (Next.js 14):** Active vs. History separation, interactive Entry/Exit/SL/TP charts, tap-friendly `(i)` info sheets on every control, and a full Prompt/Token/Cost Inspector.

**Stack:** TypeScript · Fastify · BullMQ · Redis · PostgreSQL · Next.js 14 · Recharts · Binance API · GitHub Actions CI/CD (auto-test, build, migrate & deploy to VPS).

Biggest lesson building this: *The AI should propose and analyze — deterministic risk code should decide if, how, and how much to execute.*

Full README & User Guide: `[GitHub Repo URL]`

*(Built for learning & engineering experimentation — always test thoroughly on Binance Testnet.)*

#AI #SoftwareEngineering #TypeScript #NextJS #MultiAgent #FinTech #AlgorithmicTrading #BuildInPublic

---

## Option 2: LinkedIn Article Outline / Full Draft

### Title
**I Built a Multi-Agent AI Trading Assistant — Here’s Why Guardrails Matter More Than Prompts**

### Opening
Most AI trading demos stop at *"ask an LLM whether to buy BTC and send a market order."*

When I built my own Binance Spot & USD-M Futures assistant, reality hit quickly: tight stop-losses get swept by normal 1h wicks, Binance rejects SL/TP orders due to settlement lag or `markPrice` checks, volatile news events wreck naive schedules, and LLM token costs add up fast if you can't inspect them.

So I redesigned it around one principle: **LLMs analyze and vote; deterministic code enforces risk.**

### 1. The Multi-Agent Pipeline
Instead of one giant prompt, the backend splits work across independent **BullMQ** queues:
1. **Coin Analyser (`scanner`)** picks liquid USDT pairs while skipping open positions and recently stopped-out symbols.
2. **TA Agent** evaluates RSI(14), MACD, Bollinger Bands, EMA20/50, ATR(14), and real clustered 1h Support & Resistance levels.
3. **Sentiment Agent** brings in Fear & Greed context and recent news headlines.
4. **Event Monitor Agent** watches scheduled catalysts (FOMC, CPI, NFP, Binance listings/delistings) and pauses regular Auto-Pick during high-volatility windows.
5. **Supervisor Agent** synthesizes all signals and enforces hard confidence gates before anything reaches execution.
6. **Execution Agent** is **100% non-LLM** — it handles sizing, margin safety, S/R Limit order calculation, and Binance order placement.

### 2. Five Engineering Lessons That Made It Reliable
1. **Never Chase Market Entries:** Every new entry — even event breakouts — computes real 1h Support & Resistance and submits a `LIMIT` (`GTC`) order.
2. **Isolate Risk by Default:** In `BOTH` mode, bullish `BUY` signals route to **Spot `LONG`** (zero liquidation risk), while bearish `SELL` signals route to **`ISOLATED` Futures `SHORT`** — never opening two duplicate trades.
3. **Turn Stop-Outs Into Structured Memory:** A recent SL hit automatically teaches TA & Super what happened, cools down that symbol for 12 hours in Auto Pick, raises the required confidence bar (`0.60 → 0.72`), and widens the SL buffer (`1.25x`) against wick noise.
4. **Real Exchange-Side Protection & Repair:** Spot OCO orders retry around base-fee settlement lag; Futures check Hedge vs. One-Way mode and `MARK_PRICE` before placing conditional SL/TP orders. A 24/7 monitor promotes pending Limit fills immediately and cleans up orphaned orders when positions close.
5. **Circuit Breakers Beat Hope:** `Drawdown Kill %` monitors live 24h realized + open unrealized loss against actual wallet equity and automatically pauses new trading if the limit triggers — sending an instant `ntfy.sh` lock-screen alert.

### 3. Observability & Mobile-First UX
To actually trust an automated system from my phone, I built a **Next.js 14** mobile-first dashboard with:
- Clean separation between **Active Positions** and **History** (`Futures` vs. `Spot`)
- Foldable candlestick charts showing **Entry, Exit, SL, and TP**
- A **Prompt, Token & Cost Inspector** filterable by status, category (`Auto Pick` / `Manual` / `Event`), and coin
- Tap-friendly **`(i)` Info buttons** on every control so every rule is transparent at a glance

### Closing
The repo includes a full architecture `README.md` and `docs/USER_GUIDE.md`. If you're building with AI agents in real-world workflows, I'd love to hear how you separate **AI reasoning** from **deterministic safety gates**.

*(Educational & engineering project — test on Binance Testnet before ever touching live funds.)*
