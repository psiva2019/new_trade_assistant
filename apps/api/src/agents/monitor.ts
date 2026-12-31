import { query } from "../db/client";
import { loadAgentContext } from "./context";
import { sendExpoPush } from "../lib/push";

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

/**
 * Checks open Spot and Futures positions against Binance to detect when a TP/SL
 * (or manual exchange exit) has filled, updates the DB, cleans orphaned Futures
 * conditional orders, writes a decision trace, and sends a notification.
 */
export async function monitorOpenPositions(): Promise<void> {
  const openRows = (await query(
    "SELECT * FROM positions WHERE status = 'open' ORDER BY opened_at ASC"
  )) as any[];
  if (openRows.length === 0) return;

  const byUser = new Map<string, any[]>();
  for (const row of openRows) {
    const uid = String(row.user_id);
    const list = byUser.get(uid);
    if (list) list.push(row);
    else byUser.set(uid, [row]);
  }

  for (const [userId, positions] of Array.from(byUser.entries())) {
    let ctx;
    try {
      ctx = await loadAgentContext(userId);
    } catch {
      continue;
    }

    // Fetch Spot account once per user if any Spot positions are open
    let spotBalances: any[] | null = null;
    if (positions.some((p) => (p.market ?? "SPOT") === "SPOT")) {
      try {
        const acc = await ctx.binance.account();
        spotBalances = acc?.balances ?? [];
      } catch {
        spotBalances = null;
      }
    }

    for (const pos of positions) {
      const symbol = String(pos.symbol);
      const market: "SPOT" | "FUTURES" = pos.market === "FUTURES" ? "FUTURES" : "SPOT";
      const side: "LONG" | "SHORT" = pos.side === "SHORT" ? "SHORT" : "LONG";
      const entryPrice = Number(pos.entry_price);
      const quantity = Number(pos.quantity);
      const slPrice = pos.sl_price !== null ? Number(pos.sl_price) : null;
      const tpPrice = pos.tp_price !== null ? Number(pos.tp_price) : null;

      try {
        if (market === "SPOT") {
          if (!spotBalances) continue;
          const asset = symbol.endsWith("USDT") ? symbol.slice(0, -4) : symbol;
          const bal = spotBalances.find((b) => b.asset === asset);
          const totalBase = Number(bal?.free ?? 0) + Number(bal?.locked ?? 0);

          // Still holding asset -> still open
          if (totalBase >= quantity * 0.5) continue;

          // Double-check no open orders are locking or pending
          try {
            const openOrders = await ctx.binance.spotOpenOrders(symbol);
            if (Array.isArray(openOrders) && openOrders.length > 0) continue;
          } catch {
            continue;
          }

          // Determine actual exit price & USDT commission from Spot SELL fills (weighted avg)
          let exitPrice = entryPrice;
          let exitFeeUsdt = 0;
          let exitQtyTotal = quantity;
          try {
            const openedMs = new Date(pos.opened_at).getTime();
            const trades = await ctx.binance.spotMyTrades(symbol, 50, Math.max(0, openedMs - 5000));
            const sells = (Array.isArray(trades) ? trades : []).filter(
              (t) => t?.isBuyer === false && Number(t?.time ?? 0) >= openedMs - 5000
            );
            if (sells.length > 0) {
              let sumQty = 0;
              let sumQuote = 0;
              for (const t of sells) {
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
            // Keep entryPrice fallback if price fetch fails
          }

          const pnl = (exitPrice - entryPrice) * exitQtyTotal - exitFeeUsdt;
          const { eventType, label } = classifyExit("LONG", exitPrice, entryPrice, slPrice, tpPrice);

          await query(
            "UPDATE positions SET status = 'closed', pnl = $2, closed_at = NOW() WHERE id = $1 AND status = 'open'",
            [pos.id, pnl]
          );
          const note = `[SPOT] ${label}: closed LONG ${quantity} ${symbol} @ ${exitPrice.toFixed(2)} (entry ${entryPrice.toFixed(2)}) · PnL ${pnl >= 0 ? "+" : ""}${pnl.toFixed(2)} USDT`;
          await query(
            "INSERT INTO decision_traces (user_id, symbol, side, agent, confidence, reasoning, executed) VALUES ($1, $2, 'SELL', 'execution', 1, $3, true)",
            [userId, symbol, note]
          );
          await sendExpoPush(userId, {
            eventType,
            title: `[SPOT] ${label} · ${symbol}`,
            body: `Exit ${exitPrice.toFixed(2)} (entry ${entryPrice.toFixed(2)}) · PnL ${pnl >= 0 ? "+" : ""}${pnl.toFixed(2)} USDT`,
            data: { market: "SPOT", symbol, exitPrice, entryPrice, pnl },
          });
        } else {
          // FUTURES position check
          const risks = await ctx.binance.futuresPositionRisk(symbol);
          const live = (Array.isArray(risks) ? risks : []).find((r) => r.symbol === symbol);
          if (!live) continue;
          const liveAmt = Math.abs(Number(live.positionAmt ?? 0));
          if (liveAmt > 0) continue;

          // Cancel any remaining orphaned conditional SL/TP algo order
          await ctx.binance.futuresCancelAllOpenOrders(symbol).catch(() => {});

          let exitPrice = entryPrice;
          let realizedPnl: number | null = null;
          try {
            const openedMs = new Date(pos.opened_at).getTime();
            const trades = await ctx.binance.futuresUserTrades(symbol, 50, Math.max(0, openedMs - 5000));
            const exitSide = side === "LONG" ? "SELL" : "BUY";
            const closes = (Array.isArray(trades) ? trades : []).filter(
              (t) => t?.side === exitSide && Number(t?.time ?? 0) >= openedMs - 5000
            );
            if (closes.length > 0) {
              let sumQty = 0;
              let sumQuote = 0;
              let grossRealized = 0;
              let feesUsdt = 0;
              for (const t of closes) {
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
          const { eventType, label } = classifyExit(side, exitPrice, entryPrice, slPrice, tpPrice);

          await query(
            "UPDATE positions SET status = 'closed', pnl = $2, closed_at = NOW() WHERE id = $1 AND status = 'open'",
            [pos.id, pnl]
          );
          const note = `[FUTURES] ${label}: closed ${side} ${quantity} ${symbol} @ ${exitPrice.toFixed(2)} (entry ${entryPrice.toFixed(2)}) · PnL ${pnl >= 0 ? "+" : ""}${pnl.toFixed(2)} USDT`;
          await query(
            "INSERT INTO decision_traces (user_id, symbol, side, agent, confidence, reasoning, executed) VALUES ($1, $2, $3, 'execution', 1, $4, true)",
            [userId, symbol, side === "LONG" ? "SELL" : "BUY", note]
          );
          await sendExpoPush(userId, {
            eventType,
            title: `[FUTURES] ${label} · ${symbol}`,
            body: `${side} exit ${exitPrice.toFixed(2)} (entry ${entryPrice.toFixed(2)}) · PnL ${pnl >= 0 ? "+" : ""}${pnl.toFixed(2)} USDT`,
            data: { market: "FUTURES", symbol, side, exitPrice, entryPrice, pnl },
          });
        }
      } catch (err: any) {
        console.warn(`[monitor] failed checking ${market} ${symbol}: ${err?.message ?? err}`);
      }
    }
  }
}
