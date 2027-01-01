# Support/Resistance Limit Entries, Isolated Futures & Reliable TP/SL Plan

> **For agentic workers:** Native execution in this session. Verify with unit tests and TypeScript build before claiming completion.

**Goal:** Fix broken Spot OCO and Futures conditional SL/TP placement, add Support/Resistance (S/R)-aware LIMIT entries and TP/SL anchoring, enforce `ISOLATED` margin mode on all Futures entries, and add monitor reconciliation for pending limit fills and missing protection orders.

**Architecture:** Extract pure S/R + rounding + trade-plan math into `apps/api/src/agents/sr.ts` and shared order-protection logic into `apps/api/src/agents/protection.ts`. Upgrade `BinanceClient` for isolated margin, hedge-mode detection, order querying/canceling, and `closePosition` algo orders. Update `execution/worker.ts`, `monitor.ts`, `ta/worker.ts`, `scanner/worker.ts`, `agents/index.ts`, `migrate.ts`, and `db/schema.ts`. Keep all API responses backwards-compatible with `apps/mobile` (no edits to `apps/mobile`).

**Tech Stack:** TypeScript, Node 20+, Fastify, PostgreSQL, BullMQ, Binance Spot & USD-M Futures REST API.

## Global Constraints
- Futures entries MUST use `ISOLATED` margin mode; skip entry if Binance refuses to set `ISOLATED`.
- New entries (Spot & Futures) use `LIMIT` orders anchored carefully to Support/Resistance; closes stay `MARKET`.
- TP and SL MUST consider current Support/Resistance levels bounded by user's `riskSlPct` / `riskTpPct`.
- Do NOT modify `apps/mobile` (user will apply mobile changes separately later).
- Preserve existing `apps/api/.env` during deploy via `deploy.sh`.

## Review Focus
- Scientific notation `tickSize`/`stepSize` (e.g. `1e-7`, `1e-8`) rounding to `"0"`.
- Futures Hedge Mode (`dualSidePosition: true`) rejecting `reduceOnly: "true"` or `closePosition` combinations.
- Spot fee deduction / balance settlement race causing OCO `-2010` insufficient balance.
- Live market/mark price drifting across planned TP/SL between fill and protection order (`-2021` / immediate match).
- Resting LIMIT entry orders never duplicating on the same symbol, auto-attaching SL/TP on fill, and canceling after TTL.

---

### Task 1: S/R, Rounding & Trade-Plan Module
- Create `apps/api/src/agents/sr.ts`
- Test `apps/api/src/agents/sr.test.ts`
- Export `parseStepDecimals`, `roundDownToStep`, `roundUpToStep`, `roundPriceToTick`, `computeAtr`, `computeSupportResistance`, `computeTradePlan`.
- Verify with `npx tsx --test src/agents/sr.test.ts`.

### Task 2: Binance Client Upgrades
- Modify `apps/api/src/binance/client.ts`
- Add `futuresKlines`, `futuresSetMarginType`, `futuresGetPositionMode`, `futuresOpenOrders`, `futuresOpenAlgoOrders`, `futuresGetOrder`, `futuresCancelOrder`, `spotGetOrder`, `spotCancelOrder`.
- Upgrade `futuresPlaceConditionalOrder` to support `closePosition` and `positionSide` cleanly (mutually exclusive with `quantity`/`reduceOnly`).

### Task 3: DB Schema, Migration & Shared Protection Helper
- Modify `apps/api/src/db/schema.ts`, `apps/api/scripts/migrate.ts`, `packages/shared/src/schema.ts`.
- Add nullable/defaulted columns on `positions`: `entry_order_id`, `margin_type`, `sl_placed`, `tp_placed`, `sl_order_id`, `tp_order_id`, `protection_error`, `sr_note`.
- Create `apps/api/src/agents/protection.ts` with `placeSpotProtection` and `placeFuturesProtection` (live price checks, fee/settlement retries, Hedge Mode + `closePosition` fallback, failure push alert).

### Task 4: Execution, Monitor, TA, Scanner & Scheduler Integration
- Modify `apps/api/src/agents/execution/worker.ts`: enforce `ISOLATED`, fetch 100 klines, compute S/R limit entry + SL/TP, submit `LIMIT` GTC entry, attach protection if immediately filled else persist `status = 'pending'`.
- Modify `apps/api/src/agents/monitor.ts`: promote filled `pending` entries to `open` and attach SL/TP, cancel expired pending orders (>4h), detect & repair missing SL/TP on `open` positions (checking Binance open orders first to avoid duplicating manual orders).
- Modify `apps/api/src/agents/ta/worker.ts`: include S/R zones and ATR(14) in the TA prompt.
- Modify `apps/api/src/agents/scanner/worker.ts`, `apps/api/src/agents/index.ts`, `apps/api/src/modules/settings/routes.ts`: count `status IN ('open', 'pending')` toward `maxOpenPositions` and scanner exclusion.
- Modify `apps/api/src/modules/agents/routes.ts`: expose new optional protection/limit/S/R fields on `GET /api/positions`.

### Task 5: Web Dashboard Indicators (Minimal) & Verification
- Check/update `apps/web/src/app/dashboard/page.tsx` to display `pending` status, `ISOLATED` badge, and SL/TP placement status warning if missing.
- Run unit tests, `pnpm build` (API), and `apps/web` build if dependencies installed.
- Note deploy steps with `deploy.sh` (SSH key not present on this VM) and optional mobile follow-ups.
