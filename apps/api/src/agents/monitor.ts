import { query } from "../db/client";
import { loadAgentContext } from "./context";
import { sendExpoPush } from "../lib/push";
import { placeSpotProtection, placeFuturesProtection } from "./protection";
import { checkAndEnforceDrawdownKill } from "./drawdown";
import { detectExitReason } from "./close-detect";
import { detectLiveFuturesFill } from "./pending-reconcile";

const PENDING_TTL_MS = 4 * 60 * 60 * 1000; // Auto-cancel unfilled LIMIT entries after 4 hours
const REPAIR_COOLDOWN_MS = 5 * 60 * 1000; // Retry missing SL/TP protection at most every 5 minutes
const repairCooldowns = new Map<string, number>();

function classifyExit(
  side: "LONG" | "SHORT",
  exitPrice: number,
  entryPrice: number,
  slPrice: number | null,
  tpPrice: number | null
): { eventType: "TP_HIT" | "SL_HIT" | "CLOSE"; label: string } {
  const pnl = side === "SHORT" ? entryPrice - exitPrice : exitPrice - entryPrice;
  if (tpPrice !== null && ((side === "LONG" && exitPrice >= tpPrice * 0.998) || (side === "SHORT" && exitPrice <= tpPrice * 1.002))) {
    return { eventType: "TP_HIT", label: "TP HIT" };
  }
  if (slPrice !== null && ((side === "LONG" && exitPrice <= slPrice * 1.002) || (side === "SHORT" && exitPrice >= slPrice * 0.998))) {
    return { eventType: "SL_HIT", label: "SL HIT" };
  }
  if (pnl > 0) return { eventType: "TP_HIT", label: "CLOSED IN PROFIT" };
  if (pnl < 0) return { eventType: "SL_HIT", label: "CLOSED AT LOSS" };
  return { eventType: "CLOSE", label: "CLOSED" };
}

async function fetchSymbolFilters(
  ctx: Awaited<ReturnType<typeof loadAgentContext>>,
  market: "SPOT" | "FUTURES",
  symbol: string
): Promise<{ stepSize: string; tickSize: string; minQty: number; minNotional: number }> {
  if (market === "SPOT") {
    const info = (await ctx.binance.exchangeInfo(symbol)) as any;
    const filters: any[] = info?.symbols?.[0]?.filters || [];
    const lot = filters.find((f) => f.filterType === "LOT_SIZE");
    const pf = filters.find((f) => f.filterType === "PRICE_FILTER");
    const not = filters.find((f) => f.filterType === "NOTIONAL" || f.filterType === "MIN_NOTIONAL");
    return {
      stepSize: lot?.stepSize ?? "0.00000001",
      tickSize: pf?.tickSize ?? "0.01",
      minQty: Number(lot?.minQty ?? 0),
      minNotional: Number(not?.minNotional ?? 10),
    };
  }
  const info = (await ctx.binance.futuresExchangeInfo(symbol)) as any;
  const filters: any[] = info?.symbols?.[0]?.filters || [];
  const lot =
    filters.find((f) => f.filterType === "LOT_SIZE") ||
    filters.find((f) => f.filterType === "MARKET_LOT_SIZE");
  const pf = filters.find((f) => f.filterType === "PRICE_FILTER");
  const not = filters.find((f) => f.filterType === "MIN_NOTIONAL");
  return {
    stepSize: lot?.stepSize ?? "0.001",
    tickSize: pf?.tickSize ?? "0.01",
    minQty: Number(lot?.minQty ?? 0),
    minNotional: Number(not?.notional ?? not?.minNotional ?? 5),
  };
}

export interface MonitorSyncResult {
  checked: number;
  filled: number;
  closed: number;
  canceled: number;
}

/**
 * Checks pending LIMIT entries and open Spot/Futures positions against Binance for a single user:
 * 1. Promotes filled pending LIMIT entries to 'open' and immediately places real SL/TP orders.
 * 2. Cancels stale unfilled LIMIT entries after PENDING_TTL_MS (4h).
 * 3. Repairs missing SL/TP protection on open positions (checking Binance first so manual orders are untouched).
 * 4. Detects closed positions / TP / SL fills, updates DB (exit_price, close_reason, pnl), cleans orphaned orders, and pushes alerts.
 */
export async function monitorPositionsForUser(
  userId: string,
  preloadedRows?: any[]
): Promise<MonitorSyncResult> {
  const result: MonitorSyncResult = { checked: 0, filled: 0, closed: 0, canceled: 0 };
  const positions =
    preloadedRows ??
    ((await query(
      "SELECT * FROM positions WHERE user_id = $1 AND status IN ('open', 'pending') ORDER BY opened_at ASC",
      [userId]
    )) as any[]);
  if (positions.length === 0) return result;

  let ctx;
  try {
    ctx = await loadAgentContext(userId);
  } catch {
    return result;
  }

  // Fetch Spot account once per user if any OPEN Spot positions exist
  let spotBalances: any[] | null = null;
  if (positions.some((p) => p.status === "open" && (p.market ?? "SPOT") === "SPOT")) {
    try {
      const acc = await ctx.binance.account();
      spotBalances = acc?.balances ?? [];
    } catch {
      spotBalances = null;
    }
  }

  for (const pos of positions) {
    result.checked += 1;
      const symbol = String(pos.symbol);
      const market: "SPOT" | "FUTURES" = pos.market === "FUTURES" ? "FUTURES" : "SPOT";
      const side: "LONG" | "SHORT" = pos.side === "SHORT" ? "SHORT" : "LONG";
      const entryPrice = Number(pos.entry_price);
      const quantity = Number(pos.quantity);
      const slPrice = pos.sl_price !== null ? Number(pos.sl_price) : null;
      const tpPrice = pos.tp_price !== null ? Number(pos.tp_price) : null;

      try {
        // --- A. Pending LIMIT entry order monitoring ---
        if (pos.status === "pending") {
          const orderId = pos.entry_order_id;
          let status = "NEW";
          let executedQty = 0;
          let avgFill = entryPrice;
          let orderLookupError: string | null = null;

          if (orderId) {
            try {
              const liveOrder =
                market === "SPOT"
                  ? await ctx.binance.spotGetOrder(symbol, orderId)
                  : await ctx.binance.futuresGetOrder(symbol, orderId);

              status = String(liveOrder?.status ?? "NEW").toUpperCase();
              executedQty = Number(liveOrder?.executedQty ?? 0);
              avgFill =
                market === "SPOT"
                  ? executedQty > 0 && Number(liveOrder?.cummulativeQuoteQty ?? 0) > 0
                    ? Number(liveOrder.cummulativeQuoteQty) / executedQty
                    : entryPrice
                  : Number(liveOrder?.avgPrice ?? 0) > 0
                    ? Number(liveOrder.avgPrice)
                    : entryPrice;
            } catch (err: any) {
              orderLookupError = String(err?.message ?? err);
              console.warn(`[monitor] ${market} getOrder failed for ${symbol} (${orderId}): ${orderLookupError}`);
            }
          }

          // Cross-check live Futures positionRisk whenever getOrder fails or still reports NEW / PARTIALLY_FILLED.
          // Fixes cases where Binance filled the LIMIT entry but getOrder lagged, timed out, or returned -2013.
          let reconciledFromRisk = false;
          if (
            market === "FUTURES" &&
            status !== "FILLED" &&
            (orderLookupError !== null || status === "NEW" || status === "PARTIALLY_FILLED" || !orderId)
          ) {
            try {
              const risks = await ctx.binance.futuresPositionRisk(symbol);
              const rec = detectLiveFuturesFill(risks, symbol, side, quantity, entryPrice);
              if (rec.filled) {
                status = "FILLED";
                executedQty = rec.filledQty;
                avgFill = rec.entryPrice;
                reconciledFromRisk = true;
                console.log(
                  `[monitor] reconciled pending FUTURES ${side} ${symbol} via positionRisk: qty=${rec.filledQty} entry=${rec.entryPrice}`
                );
              }
            } catch (riskErr: any) {
              console.warn(`[monitor] futuresPositionRisk reconcile failed for ${symbol}: ${riskErr?.message ?? riskErr}`);
            }
          }

          const ageMs = Date.now() - new Date(pos.opened_at).getTime();
          const isStale = !reconciledFromRisk && status === "NEW" && ageMs >= PENDING_TTL_MS && orderId && !orderLookupError;

          if (isStale) {
            if (market === "SPOT") {
              await ctx.binance.spotCancelOrder(symbol, orderId).catch(() => {});
            } else {
              await ctx.binance.futuresCancelOrder(symbol, orderId).catch(() => {});
            }
          }

          if (status === "FILLED" || (isStale && executedQty > 0) || ((status === "CANCELED" || status === "EXPIRED") && executedQty > 0)) {
            const filledQty = executedQty > 0 ? executedQty : quantity;
            const filters = await fetchSymbolFilters(ctx, market, symbol);

            // Re-anchor SL/TP percentages relative to real fill price ONLY if planned level drifted across fill
            let effSl = slPrice;
            let effTp = tpPrice;
            if (effSl !== null && ((side === "LONG" && effSl >= avgFill) || (side === "SHORT" && effSl <= avgFill))) {
              effSl = ctx.risk.slPct > 0
                ? side === "LONG"
                  ? avgFill * (1 - ctx.risk.slPct / 100)
                  : avgFill * (1 + ctx.risk.slPct / 100)
                : null;
            }
            if (effTp !== null && ((side === "LONG" && effTp <= avgFill) || (side === "SHORT" && effTp >= avgFill))) {
              effTp = ctx.risk.tpPct > 0
                ? side === "LONG"
                  ? avgFill * (1 + ctx.risk.tpPct / 100)
                  : avgFill * (1 - ctx.risk.tpPct / 100)
                : null;
            }

            const prot =
              market === "SPOT"
                ? await placeSpotProtection({
                    binance: ctx.binance,
                    symbol,
                    targetQty: filledQty,
                    slPrice: effSl,
                    tpPrice: effTp,
                    stepSize: filters.stepSize,
                    tickSize: filters.tickSize,
                    minQty: filters.minQty,
                    minNotional: filters.minNotional,
                  })
                : await placeFuturesProtection({
                    binance: ctx.binance,
                    symbol,
                    posSide: side,
                    filledQty,
                    slPrice: effSl,
                    tpPrice: effTp,
                    stepSize: filters.stepSize,
                    tickSize: filters.tickSize,
                  });

            const finalQty = market === "SPOT" && prot.qtyUsed && prot.qtyUsed > 0 ? prot.qtyUsed : filledQty;
            await query(
              `UPDATE positions
               SET status = 'open',
                   entry_price = $2,
                   quantity = $3,
                   sl_price = $4,
                   tp_price = $5,
                   sl_placed = $6,
                   tp_placed = $7,
                   sl_order_id = $8,
                   tp_order_id = $9,
                   protection_error = $10,
                   opened_at = NOW()
               WHERE id = $1 AND status = 'pending'`,
              [
                pos.id,
                avgFill,
                finalQty,
                effSl,
                effTp,
                prot.slPlaced,
                prot.tpPlaced,
                prot.slOrderId,
                prot.tpOrderId,
                prot.errors.length > 0 ? prot.errors.join("; ").slice(0, 400) : null,
              ]
            );
            await query(
              "UPDATE orders SET status = 'FILLED', filled_qty = $2, price = $3 WHERE exchange_order_id = $1",
              [String(orderId), filledQty, avgFill]
            );

            result.filled += 1;
            const missingProt = (effSl !== null && !prot.slPlaced) || (effTp !== null && !prot.tpPlaced);
            await sendExpoPush(userId, {
              eventType: missingProt ? "SL_TP_FAILED" : "ENTRY",
              title: missingProt ? `[${market}] SL/TP FAILED · ${symbol}` : `[${market}] LIMIT FILLED · ${symbol}`,
              body: `[${market}] LIMIT ${side} FILLED: ${filledQty} ${symbol} @ ${avgFill} (SL ${effSl ?? "off"} / TP ${effTp ?? "off"})${prot.note}`,
              data: { market, symbol, side, entryPrice: avgFill, slPlaced: prot.slPlaced, tpPlaced: prot.tpPlaced },
            });
          } else if (isStale || status === "CANCELED" || status === "EXPIRED" || status === "REJECTED") {
            await query(
              "UPDATE positions SET status = 'canceled', close_reason = 'CANCELED', closed_at = NOW() WHERE id = $1 AND status = 'pending'",
              [pos.id]
            );
            await query(
              "UPDATE orders SET status = 'CANCELED' WHERE exchange_order_id = $1",
              [String(orderId)]
            );
            result.canceled += 1;
          } else if (status === "PARTIALLY_FILLED" || executedQty > 0) {
            await query(
              "UPDATE orders SET status = 'PARTIALLY_FILLED', filled_qty = $2 WHERE exchange_order_id = $1",
              [String(orderId), executedQty]
            );
          }
          continue;
        }

        // --- B. Open position exit detection ---
        if (market === "SPOT") {
          if (!spotBalances) continue;
          const asset = symbol.endsWith("USDT") ? symbol.slice(0, -4) : symbol;
          const bal = spotBalances.find((b) => b.asset === asset);
          const totalBase = Number(bal?.free ?? 0) + Number(bal?.locked ?? 0);

          if (totalBase >= quantity * 0.5) {
            // Still open — repair missing SL/TP if needed (checks Binance open orders first!)
            const needsSl = slPrice !== null && slPrice > 0 && !pos.sl_placed;
            const needsTp = tpPrice !== null && tpPrice > 0 && !pos.tp_placed;
            if (needsSl || needsTp) {
              const lastTry = repairCooldowns.get(String(pos.id)) ?? 0;
              if (Date.now() - lastTry >= REPAIR_COOLDOWN_MS) {
                repairCooldowns.set(String(pos.id), Date.now());
                const filters = await fetchSymbolFilters(ctx, "SPOT", symbol);
                const prot = await placeSpotProtection({
                  binance: ctx.binance,
                  symbol,
                  targetQty: Math.min(quantity, totalBase),
                  slPrice: needsSl ? slPrice : null,
                  tpPrice: needsTp ? tpPrice : null,
                  stepSize: filters.stepSize,
                  tickSize: filters.tickSize,
                  minQty: filters.minQty,
                  minNotional: filters.minNotional,
                });
                await query(
                  `UPDATE positions
                   SET sl_placed = CASE WHEN $2 THEN true ELSE sl_placed END,
                       tp_placed = CASE WHEN $3 THEN true ELSE tp_placed END,
                       sl_order_id = COALESCE($4, sl_order_id),
                       tp_order_id = COALESCE($5, tp_order_id),
                       protection_error = $6
                   WHERE id = $1`,
                  [
                    pos.id,
                    prot.slPlaced,
                    prot.tpPlaced,
                    prot.slOrderId,
                    prot.tpOrderId,
                    prot.errors.length > 0 ? prot.errors.join("; ").slice(0, 400) : null,
                  ]
                );
              }
            }
            continue;
          }

          // Double-check no open orders are locking or pending
          try {
            const openOrders = await ctx.binance.spotOpenOrders(symbol);
            if (Array.isArray(openOrders) && openOrders.length > 0) continue;
          } catch {
            continue;
          }

          let exitPrice = entryPrice;
          let exitFeeUsdt = 0;
          let exitQtyTotal = quantity;
          const closingOrderIds: string[] = [];
          let hasClosingTrades = false;
          try {
            const openedMs = new Date(pos.opened_at).getTime();
            const trades = await ctx.binance.spotMyTrades(symbol, 50, Math.max(0, openedMs - 5000));
            const sells = (Array.isArray(trades) ? trades : []).filter(
              (t) => t?.isBuyer === false && Number(t?.time ?? 0) >= openedMs - 5000
            );
            if (sells.length > 0) {
              hasClosingTrades = true;
              let sumQty = 0;
              let sumQuote = 0;
              for (const t of sells) {
                if (t?.orderId !== undefined && t?.orderId !== null) {
                  closingOrderIds.push(String(t.orderId));
                }
                const q = Number(t?.qty ?? 0);
                const p = Number(t?.price ?? 0);
                if (q > 0 && p > 0) {
                  sumQty += q;
                  sumQuote += q * p;
                }
                if (String(t?.commissionAsset ?? "").toUpperCase() === "USDT") {
                  const fee = Number(t?.commission ?? 0);
                  if (Number.isFinite(fee)) exitFeeUsdt += fee;
                }
              }
              if (sumQty > 0 && sumQuote > 0) {
                exitPrice = sumQuote / sumQty;
                exitQtyTotal = Math.min(quantity, sumQty);
              }
            } else {
              const ticker = await ctx.binance.get<{ price: string }>("/api/v3/ticker/price", { symbol });
              exitPrice = Number(ticker.price);
            }
          } catch {
            // Keep entryPrice fallback
          }

          let slOrderStatus: string | null = null;
          let tpOrderStatus: string | null = null;
          if (hasClosingTrades && pos.sl_order_id && /^\d+$/.test(String(pos.sl_order_id))) {
            const ord = await ctx.binance.spotGetOrder(symbol, String(pos.sl_order_id)).catch(() => null);
            slOrderStatus = ord?.status ? String(ord.status) : null;
          }
          if (hasClosingTrades && pos.tp_order_id && /^\d+$/.test(String(pos.tp_order_id))) {
            const ord = await ctx.binance.spotGetOrder(symbol, String(pos.tp_order_id)).catch(() => null);
            tpOrderStatus = ord?.status ? String(ord.status) : null;
          }

          const pnl = (exitPrice - entryPrice) * exitQtyTotal - exitFeeUsdt;
          const detected = detectExitReason({
            side: "LONG",
            exitPrice,
            entryPrice,
            slPrice,
            tpPrice,
            slOrderId: pos.sl_order_id ? String(pos.sl_order_id) : null,
            tpOrderId: pos.tp_order_id ? String(pos.tp_order_id) : null,
            closingOrderIds,
            slOrderStatus,
            tpOrderStatus,
            hasClosingTrades,
          });
          const { closeReason, eventType, label } = detected;

          repairCooldowns.delete(String(pos.id));
          await query(
            "UPDATE positions SET status = 'closed', pnl = $2, exit_price = $3, close_reason = $4, sl_placed = false, tp_placed = false, closed_at = NOW() WHERE id = $1 AND status = 'open'",
            [pos.id, pnl, exitPrice, closeReason]
          );
          if (closeReason === "MANUAL_CLOSE" && pos.entry_run_id) {
            await query(
              `INSERT INTO decision_traces (user_id, run_id, symbol, side, agent, confidence, reasoning, executed)
               VALUES ($1, $2, $3, 'SELL', 'execution', 1, $4, true)`,
              [
                userId,
                pos.entry_run_id,
                symbol,
                `[AUTO-DETECTED MANUAL CLOSE] Spot LONG closed directly on Binance @ ${exitPrice.toFixed(6)} (${pnl >= 0 ? "+" : ""}${pnl.toFixed(4)} USDT)${closingOrderIds.length > 0 ? ` [order ${closingOrderIds[0]}]` : ""}`,
              ]
            );
          }
          result.closed += 1;
          await sendExpoPush(userId, {
            eventType,
            title: `[SPOT] ${label} · ${symbol}`,
            body: `Exit ${exitPrice.toFixed(4)} (entry ${entryPrice.toFixed(4)}) · PnL ${pnl >= 0 ? "+" : ""}${pnl.toFixed(2)} USDT`,
            data: { market: "SPOT", symbol, exitPrice, entryPrice, pnl, closeReason },
          });
        } else {
          // FUTURES open position check
          const risks = await ctx.binance.futuresPositionRisk(symbol);
          if (!Array.isArray(risks)) continue;
          const live = risks.find((r) => {
            if (r?.symbol !== symbol) return false;
            if (r?.positionSide && r.positionSide !== "BOTH") return r.positionSide === side;
            return true;
          });
          const liveAmt = live ? Math.abs(Number(live.positionAmt ?? 0)) : 0;

          if (liveAmt > 0) {
            // Still open — repair missing SL/TP if needed (checks openAlgoOrders + openOrders first!)
            const needsSl = slPrice !== null && slPrice > 0 && !pos.sl_placed;
            const needsTp = tpPrice !== null && tpPrice > 0 && !pos.tp_placed;
            if (needsSl || needsTp) {
              const lastTry = repairCooldowns.get(String(pos.id)) ?? 0;
              if (Date.now() - lastTry >= REPAIR_COOLDOWN_MS) {
                repairCooldowns.set(String(pos.id), Date.now());
                const filters = await fetchSymbolFilters(ctx, "FUTURES", symbol);
                const prot = await placeFuturesProtection({
                  binance: ctx.binance,
                  symbol,
                  posSide: side,
                  filledQty: liveAmt,
                  slPrice: needsSl ? slPrice : null,
                  tpPrice: needsTp ? tpPrice : null,
                  stepSize: filters.stepSize,
                  tickSize: filters.tickSize,
                });
                await query(
                  `UPDATE positions
                   SET sl_placed = CASE WHEN $2 THEN true ELSE sl_placed END,
                       tp_placed = CASE WHEN $3 THEN true ELSE tp_placed END,
                       sl_order_id = COALESCE($4, sl_order_id),
                       tp_order_id = COALESCE($5, tp_order_id),
                       protection_error = $6
                   WHERE id = $1`,
                  [
                    pos.id,
                    prot.slPlaced,
                    prot.tpPlaced,
                    prot.slOrderId,
                    prot.tpOrderId,
                    prot.errors.length > 0 ? prot.errors.join("; ").slice(0, 400) : null,
                  ]
                );
              }
            }
            continue;
          }

          // Guard against closing if entry order is still open/unfilled
          if (pos.entry_order_id) {
            try {
              const entryOrd = await ctx.binance.futuresGetOrder(symbol, pos.entry_order_id);
              const ordSt = String(entryOrd?.status ?? "").toUpperCase();
              if (ordSt === "NEW" || ordSt === "PARTIALLY_FILLED") continue;
            } catch {
              // Ignore lookup failure; proceed to trades check
            }
          }

          // Cancel any remaining orphaned conditional SL/TP algo order
          await ctx.binance.futuresCancelAllOpenOrders(symbol).catch(() => {});

          let exitPrice = entryPrice;
          let realizedPnl: number | null = null;
          const closingOrderIds: string[] = [];
          let hasClosingTrades = false;
          const exitSide = side === "LONG" ? "SELL" : "BUY";
          try {
            const openedMs = new Date(pos.opened_at).getTime();
            const trades = await ctx.binance.futuresUserTrades(symbol, 50, Math.max(0, openedMs - 5000));
            const closes = (Array.isArray(trades) ? trades : []).filter(
              (t) => t?.side === exitSide && Number(t?.time ?? 0) >= openedMs - 5000
            );
            if (closes.length > 0) {
              hasClosingTrades = true;
              let sumQty = 0;
              let sumQuote = 0;
              let grossRealized = 0;
              let feesUsdt = 0;
              for (const t of closes) {
                if (t?.orderId !== undefined && t?.orderId !== null) {
                  closingOrderIds.push(String(t.orderId));
                }
                const q = Number(t?.qty ?? 0);
                const p = Number(t?.price ?? 0);
                if (q > 0 && p > 0) {
                  sumQty += q;
                  sumQuote += q * p;
                }
                grossRealized += Number(t?.realizedPnl ?? 0);
                if (String(t?.commissionAsset ?? "").toUpperCase() === "USDT") {
                  const fee = Number(t?.commission ?? 0);
                  if (Number.isFinite(fee)) feesUsdt += fee;
                }
              }
              if (sumQty > 0 && sumQuote > 0) {
                exitPrice = sumQuote / sumQty;
              }
              const rp = grossRealized - feesUsdt;
              if (Number.isFinite(rp)) realizedPnl = rp;
            } else {
              const ticker = await ctx.binance.futuresPrice(symbol);
              exitPrice = Number(ticker.price);
            }
          } catch {
            // Keep fallback
          }

          const pnl =
            realizedPnl !== null
              ? realizedPnl
              : side === "SHORT"
                ? (entryPrice - exitPrice) * quantity
                : (exitPrice - entryPrice) * quantity;
          const detected = detectExitReason({
            side,
            exitPrice,
            entryPrice,
            slPrice,
            tpPrice,
            slOrderId: pos.sl_order_id ? String(pos.sl_order_id) : null,
            tpOrderId: pos.tp_order_id ? String(pos.tp_order_id) : null,
            closingOrderIds,
            hasClosingTrades,
          });
          const { closeReason, eventType, label } = detected;

          repairCooldowns.delete(String(pos.id));
          await query(
            "UPDATE positions SET status = 'closed', pnl = $2, exit_price = $3, close_reason = $4, sl_placed = false, tp_placed = false, closed_at = NOW() WHERE id = $1 AND status = 'open'",
            [pos.id, pnl, exitPrice, closeReason]
          );
          if (closeReason === "MANUAL_CLOSE" && pos.entry_run_id) {
            await query(
              `INSERT INTO decision_traces (user_id, run_id, symbol, side, agent, confidence, reasoning, executed)
               VALUES ($1, $2, $3, $4, 'execution', 1, $5, true)`,
              [
                userId,
                pos.entry_run_id,
                symbol,
                exitSide,
                `[AUTO-DETECTED MANUAL CLOSE] Futures ${side} closed directly on Binance @ ${exitPrice.toFixed(6)} (${pnl >= 0 ? "+" : ""}${pnl.toFixed(4)} USDT)${closingOrderIds.length > 0 ? ` [order ${closingOrderIds[0]}]` : ""}`,
              ]
            );
          }
          result.closed += 1;
          await sendExpoPush(userId, {
            eventType,
            title: `[FUTURES] ${label} · ${symbol}`,
            body: `${side} exit ${exitPrice.toFixed(4)} (entry ${entryPrice.toFixed(4)}) · PnL ${pnl >= 0 ? "+" : ""}${pnl.toFixed(2)} USDT`,
            data: { market: "FUTURES", symbol, side, exitPrice, entryPrice, pnl, closeReason },
          });
        }
      } catch (err: any) {
        console.warn(`[monitor] failed checking ${market} ${pos.status} ${symbol}: ${err?.message ?? err}`);
      }
  }
  if (result.closed > 0) {
    await checkAndEnforceDrawdownKill(userId, ctx);
  }
  return result;
}

export async function monitorOpenPositions(): Promise<void> {
  const activeRows = (await query(
    "SELECT * FROM positions WHERE status IN ('open', 'pending') ORDER BY opened_at ASC"
  )) as any[];
  if (activeRows.length === 0) return;

  const byUser = new Map<string, any[]>();
  for (const row of activeRows) {
    const uid = String(row.user_id);
    const list = byUser.get(uid);
    if (list) list.push(row);
    else byUser.set(uid, [row]);
  }

  for (const [userId, positions] of Array.from(byUser.entries())) {
    await monitorPositionsForUser(userId, positions);
  }
}
