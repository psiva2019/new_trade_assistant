import { Worker, Job } from "bullmq";
import { query } from "../../db/client";
import { loadAgentContext } from "../context";
import { getWorkerConnection } from "../../bull/queues";
import { sendExpoPush } from "../../lib/push";
import {
  computeSupportResistance,
  computeTradePlan,
  parseStepDecimals,
  roundDownToStep,
} from "../sr";
import { placeSpotProtection, placeFuturesProtection } from "../protection";
import { countRecentSymbolSlHits, getRecentSlLessons } from "../learnings";

interface ExecutionJobData {
  userId: string;
  runId?: string;
  symbol: string;
  side: "BUY" | "SELL";
  confidence: number;
  reasoning: string;
  traceId?: string;
  binanceMode?: "SPOT" | "FUTURES" | "BOTH";
  source?: "manual" | "scheduler" | "event";
  orderType?: "LIMIT" | "MARKET";
  allocationPct?: number;
  maxLeverageOverride?: number;
  slPctOverride?: number;
  tpPctOverride?: number;
  eventId?: string;
  eventTitle?: string;
}

async function finalizeEventRun(
  userId: string,
  eventId: string | undefined,
  status: "EXECUTED" | "SKIPPED",
  note: string,
  extras?: { symbol?: string; market?: string; side?: string; tradeExecuted?: boolean }
) {
  if (!eventId) return;
  try {
    await query(
      `UPDATE event_monitor_runs
       SET status = $3,
           trade_executed = COALESCE($4, trade_executed),
           selected_symbol = COALESCE($5, selected_symbol),
           selected_market = COALESCE($6, selected_market),
           selected_side = COALESCE($7, selected_side),
           last_note = $8,
           updated_at = NOW()
       WHERE user_id = $1 AND event_id = $2`,
      [
        userId,
        eventId,
        status,
        extras?.tradeExecuted ?? null,
        extras?.symbol ?? null,
        extras?.market ?? null,
        extras?.side ?? null,
        note.slice(0, 500),
      ]
    );
  } catch (err: any) {
    console.warn(`[execution-agent] failed to update event_monitor_runs: ${err?.message ?? err}`);
  }
}

async function recordExecutionTrace(
  userId: string,
  symbol: string,
  side: "BUY" | "SELL" | "HOLD",
  confidence: number,
  reasoning: string,
  runId?: string
) {
  await query(
    "INSERT INTO decision_traces (user_id, run_id, symbol, side, agent, confidence, reasoning) VALUES ($1, $2, $3, $4, 'execution', $5, $6)",
    [userId, runId ?? null, symbol, side, confidence, reasoning]
  );
}

async function markTraceExecuted(userId: string, symbol: string, traceId?: string) {
  if (traceId) {
    await query("UPDATE decision_traces SET executed = true WHERE id = $1", [traceId]);
  } else {
    await query(
      `UPDATE decision_traces SET executed = true
       WHERE id = (SELECT id FROM decision_traces WHERE user_id = $1 AND symbol = $2 AND agent = 'super' ORDER BY created_at DESC LIMIT 1)`,
      [userId, symbol]
    );
  }
}

async function runSpotExecution(
  ctx: Awaited<ReturnType<typeof loadAgentContext>>,
  jobData: ExecutionJobData,
  existing: any | undefined,
  action: "OPEN_LONG" | "CLOSE_LONG"
) {
  const { userId, runId, symbol, side, confidence, reasoning, traceId, eventId, eventTitle } = jobData;
  const isEventOrder = jobData.source === "event" || jobData.orderType === "MARKET";
  const skip = async (reason: string) => {
    await recordExecutionTrace(userId, symbol, "HOLD", 0, `SKIPPED [SPOT]: ${reason}`, runId);
    if (isEventOrder && eventId) {
      await finalizeEventRun(userId, eventId, "SKIPPED", `SPOT skipped: ${reason}`, {
        symbol,
        market: "SPOT",
        side,
        tradeExecuted: false,
      });
    }
    return { executed: false, skipped: true, market: "SPOT", reason };
  };

  // Cancel resting LIMIT entry order if closing before it filled
  if (action === "CLOSE_LONG" && existing?.status === "pending") {
    if (existing.entry_order_id) {
      await ctx.binance.spotCancelOrder(symbol, existing.entry_order_id).catch(() => {});
    }
    await query(
      "UPDATE positions SET status = 'canceled', closed_at = NOW() WHERE id = $1",
      [existing.id]
    );
    await markTraceExecuted(userId, symbol, traceId);
    await recordExecutionTrace(
      userId,
      symbol,
      "HOLD",
      confidence,
      `[SPOT] Canceled pending LIMIT BUY #${existing.entry_order_id ?? "?"} for ${symbol} due to SELL signal`,
      runId
    );
    return { executed: true, market: "SPOT", canceledPending: true, symbol };
  }

  let account = await ctx.binance.account();
  let balances: any[] = account.balances || [];
  const asset = symbol.endsWith("USDT") ? symbol.slice(0, -4) : symbol;
  const freeUsdt = Number(balances.find((b) => b.asset === "USDT")?.free ?? 0);
  let freeBase = Number(balances.find((b) => b.asset === asset)?.free ?? 0);

  // When closing an existing Spot LONG, cancel open OCO/SL/TP orders first so the base balance is unlocked
  if (action === "CLOSE_LONG") {
    try {
      await ctx.binance.cancelAllSpotOpenOrders(symbol);
      account = await ctx.binance.account();
      balances = account.balances || [];
      freeBase = Number(balances.find((b) => b.asset === asset)?.free ?? 0);
    } catch {
      // -2011 means no open orders exist; continue with current freeBase
    }
  }

  const priceRes = await ctx.binance.get<{ price: string }>("/api/v3/ticker/price", { symbol });
  const livePrice = Number(priceRes.price);
  if (!Number.isFinite(livePrice) || livePrice <= 0) return skip("No valid price available");

  const info = (await ctx.binance.exchangeInfo(symbol)) as any;
  const symbolInfo = info?.symbols?.[0];
  if (!symbolInfo) return skip(`Symbol ${symbol} not found in spot exchangeInfo`);
  if (symbolInfo.status && symbolInfo.status !== "TRADING") {
    return skip(`Symbol ${symbol} is not trading (status=${symbolInfo.status})`);
  }

  const filters: any[] = symbolInfo.filters || [];
  const lot = filters.find((f) => f.filterType === "LOT_SIZE");
  const priceFilter = filters.find((f) => f.filterType === "PRICE_FILTER");
  const notional = filters.find((f) => f.filterType === "NOTIONAL" || f.filterType === "MIN_NOTIONAL");
  const stepSize = lot?.stepSize ?? "0.00000001";
  const tickSize = priceFilter?.tickSize ?? "0.01";
  const minQty = Number(lot?.minQty ?? 0);
  const minNotional = Number(notional?.minNotional ?? 10);

  // For new entries: compute S/R-aware LIMIT price, SL, and TP
  let plan: ReturnType<typeof computeTradePlan> | null = null;
  let sizingPrice = livePrice;
  const effectiveAllocPct =
    isEventOrder && jobData.allocationPct != null
      ? Math.min(5, Math.max(1, jobData.allocationPct))
      : ctx.risk.maxAllocationPct;
  const effectiveSlPct =
    isEventOrder && jobData.slPctOverride != null
      ? Math.min(4, Math.max(1, jobData.slPctOverride))
      : ctx.risk.slPct;
  const effectiveTpPct =
    isEventOrder && jobData.tpPctOverride != null
      ? Math.min(10, Math.max(2, jobData.tpPctOverride))
      : ctx.risk.tpPct;

  if (action === "OPEN_LONG") {
    if (isEventOrder) {
      const slRaw = livePrice * (1 - effectiveSlPct / 100);
      const tpRaw = livePrice * (1 + effectiveTpPct / 100);
      const tickDec = parseStepDecimals(tickSize);
      const slStr = roundDownToStep(slRaw, tickSize);
      const tpStr = roundDownToStep(tpRaw, tickSize);
      const slLimitRaw = slRaw * 0.997;
      const slLimitStr = roundDownToStep(slLimitRaw, tickSize);
      plan = {
        entryPrice: livePrice,
        entryPriceStr: livePrice.toFixed(tickDec),
        slPrice: Number(slStr),
        slPriceStr: slStr,
        slLimitPrice: Number(slLimitStr),
        slLimitPriceStr: slLimitStr,
        tpPrice: Number(tpStr),
        tpPriceStr: tpStr,
        rrRatio: effectiveSlPct > 0 ? Number((effectiveTpPct / effectiveSlPct).toFixed(2)) : 0,
        supportUsed: null,
        resistanceUsed: null,
        atr: 0,
        usedSrEntry: false,
        usedSrSl: false,
        usedSrTp: false,
        reasoning: `Event MARKET entry (${eventTitle ?? "Market Event"}): SL -${effectiveSlPct}% / TP +${effectiveTpPct}%`,
      };
      sizingPrice = livePrice;
    } else {
      let klines: unknown[][] = [];
      try {
        klines = await ctx.binance.klines(symbol, "1h", 100);
      } catch {
        klines = [];
      }
      const slLessons = await getRecentSlLessons(userId, 3, 10);
      const recentSlHitsOnSymbol = countRecentSymbolSlHits(slLessons, symbol);
      const sr = computeSupportResistance(klines, livePrice);
      plan = computeTradePlan({
        side: "BUY",
        currentPrice: livePrice,
        sr,
        risk: { slPct: ctx.risk.slPct, tpPct: ctx.risk.tpPct },
        tickSize,
        recentSlHitsOnSymbol,
      });
      sizingPrice = plan.entryPrice > 0 ? plan.entryPrice : livePrice;
    }
  }

  let bumpedToMinNotional = false;
  let targetNotional = freeUsdt * (effectiveAllocPct / 100);
  // Ensure the entry is large enough that even the SL limit order (below entry + fee + cushion) clears minNotional
  const slNotionalFactor = 1 + (Math.max(0, effectiveSlPct) + 1.5) / 100;
  const minEntryForOco = minNotional * slNotionalFactor;
  if (action === "OPEN_LONG" && targetNotional < minEntryForOco) {
    if (isEventOrder) {
      return skip(
        `Event 5% cap (${targetNotional.toFixed(2)} USDT) is below minimum notional ${minEntryForOco.toFixed(2)} USDT (strict no-bump rule)`
      );
    }
    if (freeUsdt >= minEntryForOco) {
      targetNotional = minEntryForOco;
      bumpedToMinNotional = true;
    } else if (freeUsdt >= minNotional * 1.02) {
      targetNotional = minNotional * 1.02;
      bumpedToMinNotional = true;
    } else if (freeUsdt >= minNotional) {
      targetNotional = freeUsdt;
      bumpedToMinNotional = true;
    } else {
      return skip(`Free balance ${freeUsdt.toFixed(2)} USDT below minimum notional ${minNotional} USDT`);
    }
  }

  const rawQty =
    action === "OPEN_LONG"
      ? targetNotional / sizingPrice
      : Math.min(Number(existing.quantity), freeBase);

  let quantity = roundDownToStep(rawQty, stepSize);
  let qtyNum = Number(quantity);

  // If rounding down to stepSize dropped just under minNotional, bump by 1 step only for normal orders
  const stepNum = Number(stepSize);
  if (
    action === "OPEN_LONG" &&
    !isEventOrder &&
    Number.isFinite(stepNum) &&
    stepNum > 0 &&
    qtyNum * sizingPrice < minNotional &&
    (qtyNum + stepNum) * sizingPrice <= freeUsdt
  ) {
    qtyNum = qtyNum + stepNum;
    quantity = qtyNum.toFixed(parseStepDecimals(stepSize));
    bumpedToMinNotional = true;
  }

  if (!Number.isFinite(qtyNum) || qtyNum <= 0 || qtyNum < minQty) {
    return skip(`Quantity ${quantity} below minimum ${minQty}`);
  }
  const notionalValue = qtyNum * sizingPrice;
  if (notionalValue < minNotional) {
    return skip(`Order notional ${notionalValue.toFixed(2)} USDT below minimum ${minNotional} USDT`);
  }

  // Normal entries use LIMIT GTC anchored to S/R; event entries and closes use MARKET
  const orderType: "LIMIT" | "MARKET" =
    action === "OPEN_LONG" && plan && !isEventOrder ? "LIMIT" : "MARKET";
  const order = (await ctx.binance.placeOrder(
    symbol,
    side,
    orderType,
    quantity,
    orderType === "LIMIT" && plan ? plan.entryPriceStr : undefined
  )) as any;

  const exchangeOrderId = String(order.orderId ?? "");
  const orderStatus = String(order.status ?? "NEW").toUpperCase();
  const executedQty = Number(order.executedQty ?? 0);
  const quoteQty = Number(order.cummulativeQuoteQty ?? 0);
  const avgPrice =
    executedQty > 0 && quoteQty > 0
      ? quoteQty / executedQty
      : orderType === "LIMIT" && plan
        ? plan.entryPrice
        : livePrice;

  await query(
    `INSERT INTO orders (user_id, market, exchange_order_id, symbol, side, type, price, quantity, status, filled_qty)
     VALUES ($1, 'SPOT', $2, $3, $4, $5, $6, $7, $8, $9)`,
    [userId, exchangeOrderId, symbol, side, orderType, avgPrice, quantity, orderStatus, executedQty]
  );

  let positionNote = "";
  let pushEvent: "ENTRY" | "CLOSE" | "SL_TP_FAILED" | "EVENT_ENTRY" =
    isEventOrder && action === "OPEN_LONG"
      ? "EVENT_ENTRY"
      : action === "OPEN_LONG"
        ? "ENTRY"
        : "CLOSE";
  let pushTitle = isEventOrder && action === "OPEN_LONG"
    ? `[EVENT SPOT] ${side} ${symbol}`
    : `[SPOT] ${side} ${symbol}`;

  if (action === "OPEN_LONG" && plan) {
    const slPrice = effectiveSlPct > 0 ? plan.slPrice : null;
    const tpPrice = effectiveTpPct > 0 ? plan.tpPrice : null;
    const isFilled = orderStatus === "FILLED" || executedQty >= qtyNum * 0.999;

    if (isFilled) {
      const filledQty = executedQty > 0 ? executedQty : qtyNum;
      const prot = await placeSpotProtection({
        binance: ctx.binance,
        symbol,
        targetQty: filledQty,
        slPrice,
        tpPrice,
        stepSize,
        tickSize,
        minQty,
        minNotional,
      });

      const posQty = prot.qtyUsed && prot.qtyUsed > 0 ? prot.qtyUsed : filledQty;
      await query(
        `INSERT INTO positions
          (user_id, market, symbol, side, entry_price, quantity, leverage, margin_type, entry_order_id, entry_run_id,
           sl_price, tp_price, sl_placed, tp_placed, sl_order_id, tp_order_id, protection_error, sr_note, status)
         VALUES ($1, 'SPOT', $2, 'LONG', $3, $4, 1, 'SPOT', $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'open')`,
        [
          userId,
          symbol,
          avgPrice,
          posQty,
          exchangeOrderId,
          runId ?? null,
          slPrice,
          tpPrice,
          prot.slPlaced,
          prot.tpPlaced,
          prot.slOrderId,
          prot.tpOrderId,
          prot.errors.length > 0 ? prot.errors.join("; ").slice(0, 400) : null,
          plan.reasoning,
        ]
      );
      positionNote = `opened SPOT LONG ${filledQty} @ ${avgPrice} (SL ${slPrice ?? "off"} / TP ${tpPrice ?? "off"})${prot.note}`;
      if ((slPrice !== null && !prot.slPlaced) || (tpPrice !== null && !prot.tpPlaced)) {
        pushEvent = "SL_TP_FAILED";
        pushTitle = `[SPOT] SL/TP FAILED · ${symbol}`;
      }
    } else {
      // Resting LIMIT BUY order: monitor.ts will promote to open and immediately attach OCO on fill
      await query(
        `INSERT INTO positions
          (user_id, market, symbol, side, entry_price, quantity, leverage, margin_type, entry_order_id, entry_run_id,
           sl_price, tp_price, sl_placed, tp_placed, sr_note, status)
         VALUES ($1, 'SPOT', $2, 'LONG', $3, $4, 1, 'SPOT', $5, $6, $7, $8, false, false, $9, 'pending')`,
        [userId, symbol, plan.entryPrice, qtyNum, exchangeOrderId, runId ?? null, slPrice, tpPrice, plan.reasoning]
      );
      positionNote = `placed SPOT LIMIT BUY ${quantity} @ ${plan.entryPriceStr} (awaiting fill; planned SL ${plan.slPriceStr} / TP ${plan.tpPriceStr}) · ${plan.reasoning}`;
      pushTitle = `[SPOT] LIMIT BUY ${symbol}`;
    }
  } else {
    const filledQty = executedQty > 0 ? executedQty : qtyNum;
    const entry = Number(existing.entry_price);
    const closedQty = Math.min(Number(existing.quantity), filledQty);
    const pnl = (avgPrice - entry) * closedQty;
    await query(
      "UPDATE positions SET status = 'closed', pnl = $2, exit_price = $3, close_reason = $4, closed_at = NOW() WHERE id = $1",
      [existing.id, pnl, avgPrice, "MANUAL_CLOSE"]
    );
    positionNote = `closed SPOT LONG ${closedQty} @ ${avgPrice.toFixed(4)} pnl=${pnl.toFixed(2)} USDT`;
  }

  const allocNote = bumpedToMinNotional
    ? ` (bumped to min notional ${notionalValue.toFixed(2)} USDT)`
    : "";
  await markTraceExecuted(userId, symbol, traceId);
  await recordExecutionTrace(
    userId,
    symbol,
    side,
    confidence,
    `[SPOT] Order ${exchangeOrderId} (${orderType}) ${orderStatus}: ${positionNote}${allocNote}. Risk: alloc ${effectiveAllocPct}% SL ${effectiveSlPct}% TP ${effectiveTpPct}%. ${reasoning}`,
    runId
  );
  if (isEventOrder && eventId && action === "OPEN_LONG") {
    await finalizeEventRun(userId, eventId, "EXECUTED", positionNote, {
      symbol,
      market: "SPOT",
      side,
      tradeExecuted: true,
    });
  }
  void sendExpoPush(userId, {
    eventType: pushEvent,
    title: pushTitle,
    body: positionNote,
    data: { market: "SPOT", symbol, side, orderType, orderId: exchangeOrderId, ...(eventId ? { eventId } : {}) },
  });

  return {
    executed: true,
    market: "SPOT",
    orderType,
    exchangeOrderId,
    symbol,
    side,
    avgPrice,
    filledQty: executedQty,
    status: orderStatus,
    position: positionNote,
  };
}

async function runFuturesExecution(
  ctx: Awaited<ReturnType<typeof loadAgentContext>>,
  jobData: ExecutionJobData,
  existing: any | undefined,
  action: "OPEN_LONG" | "OPEN_SHORT" | "CLOSE_LONG" | "CLOSE_SHORT"
) {
  const { userId, runId, symbol, side, confidence, reasoning, traceId, eventId, eventTitle } = jobData;
  const isEventOrder = jobData.source === "event" || jobData.orderType === "MARKET";
  const skip = async (reason: string) => {
    await recordExecutionTrace(userId, symbol, "HOLD", 0, `SKIPPED [FUTURES]: ${reason}`, runId);
    if (isEventOrder && eventId) {
      await finalizeEventRun(userId, eventId, "SKIPPED", `FUTURES skipped: ${reason}`, {
        symbol,
        market: "FUTURES",
        side,
        tradeExecuted: false,
      });
    }
    return { executed: false, skipped: true, market: "FUTURES", reason };
  };

  // Cancel resting LIMIT entry order if opposite signal arrives before fill
  if (!action.startsWith("OPEN_") && existing?.status === "pending") {
    if (existing.entry_order_id) {
      await ctx.binance.futuresCancelOrder(symbol, existing.entry_order_id).catch(() => {});
    }
    await query(
      "UPDATE positions SET status = 'canceled', closed_at = NOW() WHERE id = $1",
      [existing.id]
    );
    await markTraceExecuted(userId, symbol, traceId);
    await recordExecutionTrace(
      userId,
      symbol,
      "HOLD",
      confidence,
      `[FUTURES] Canceled pending LIMIT ${existing.side} #${existing.entry_order_id ?? "?"} for ${symbol} due to ${side} signal`,
      runId
    );
    return { executed: true, market: "FUTURES", canceledPending: true, symbol };
  }

  const isOpen = action === "OPEN_LONG" || action === "OPEN_SHORT";
  const posSide: "LONG" | "SHORT" =
    action === "OPEN_LONG" || action === "CLOSE_LONG" ? "LONG" : "SHORT";
  const baseLeverage = Math.max(1, Math.min(20, Math.floor(ctx.risk.maxLeverage || 1)));
  const leverage =
    isEventOrder && jobData.maxLeverageOverride != null
      ? Math.max(1, Math.min(baseLeverage, Math.floor(jobData.maxLeverageOverride)))
      : baseLeverage;
  const effectiveAllocPct =
    isEventOrder && jobData.allocationPct != null
      ? Math.min(5, Math.max(1, jobData.allocationPct))
      : ctx.risk.maxAllocationPct;
  const effectiveSlPct =
    isEventOrder && jobData.slPctOverride != null
      ? Math.min(4, Math.max(1, jobData.slPctOverride))
      : ctx.risk.slPct;
  const effectiveTpPct =
    isEventOrder && jobData.tpPctOverride != null
      ? Math.min(10, Math.max(2, jobData.tpPctOverride))
      : ctx.risk.tpPct;

  const info = (await ctx.binance.futuresExchangeInfo(symbol)) as any;
  const symbolInfo = info?.symbols?.[0];
  if (!symbolInfo) return skip(`Symbol ${symbol} not found in futures exchangeInfo`);
  if (symbolInfo.status && symbolInfo.status !== "TRADING") {
    return skip(`Symbol ${symbol} is not trading on Futures (status=${symbolInfo.status})`);
  }

  const filters: any[] = symbolInfo.filters || [];
  // Prefer exact LOT_SIZE for LIMIT entries (fallback to MARKET_LOT_SIZE only if missing)
  const lot =
    filters.find((f) => f.filterType === "LOT_SIZE") ||
    filters.find((f) => f.filterType === "MARKET_LOT_SIZE");
  const priceFilter = filters.find((f) => f.filterType === "PRICE_FILTER");
  const minNotionalFilter = filters.find((f) => f.filterType === "MIN_NOTIONAL");
  const stepSize = lot?.stepSize ?? "0.001";
  const tickSize = priceFilter?.tickSize ?? "0.01";
  const minQty = Number(lot?.minQty ?? 0);
  const minNotional = Number(minNotionalFilter?.notional ?? minNotionalFilter?.minNotional ?? 5);

  const priceRes = await ctx.binance.futuresPrice(symbol);
  const livePrice = Number(priceRes.price);
  if (!Number.isFinite(livePrice) || livePrice <= 0) return skip("No valid futures price available");

  // Detect Hedge Mode once so entries and exits pass the right parameters
  let hedgeMode = false;
  try {
    const mode = await ctx.binance.futuresGetPositionMode();
    hedgeMode = mode.dualSidePosition;
  } catch {
    hedgeMode = false;
  }
  const positionSide = hedgeMode ? posSide : undefined;

  let plan: ReturnType<typeof computeTradePlan> | null = null;
  let sizingPrice = livePrice;
  let rawQty: number;
  let maxNotionalAvailable = Infinity;
  let bumpedToMinNotional = false;

  if (isOpen) {
    // 1. STRICTLY enforce ISOLATED margin mode (never trade in CROSSED mode)
    try {
      await ctx.binance.futuresSetMarginType(symbol, "ISOLATED");
    } catch (err: any) {
      const msg = String(err?.message ?? "");
      // -4046: "No need to change margin type" (already ISOLATED)
      if (!/-4046|no need to change margin type/i.test(msg)) {
        return skip(`Refusing entry — failed to enforce ISOLATED margin mode: ${msg.slice(0, 140)}`);
      }
    }

    // 2. Verify balance & set leverage
    const fBalances = await ctx.binance.futuresBalance();
    const usdt = (Array.isArray(fBalances) ? fBalances : []).find((b) => b.asset === "USDT");
    const available = Number(usdt?.availableBalance ?? 0);
    if (!Number.isFinite(available) || available <= 0) {
      return skip("No available USDT balance in Futures wallet");
    }
    try {
      await ctx.binance.futuresSetLeverage(symbol, leverage);
    } catch (err: any) {
      const msg = String(err?.message ?? "");
      if (!/-4028|not modified/i.test(msg)) {
        return skip(`Failed to set ${leverage}x leverage: ${msg.slice(0, 120)}`);
      }
    }

    // 3. Compute plan: event orders use live MARKET price + event SL/TP; normal orders use S/R LIMIT
    if (isEventOrder) {
      const slRaw = side === "BUY" ? livePrice * (1 - effectiveSlPct / 100) : livePrice * (1 + effectiveSlPct / 100);
      const tpRaw = side === "BUY" ? livePrice * (1 + effectiveTpPct / 100) : livePrice * (1 - effectiveTpPct / 100);
      const tickDec = parseStepDecimals(tickSize);
      const slStr = roundDownToStep(slRaw, tickSize);
      const tpStr = roundDownToStep(tpRaw, tickSize);
      const slLimitRaw = side === "BUY" ? slRaw * 0.997 : slRaw * 1.003;
      const slLimitStr = roundDownToStep(slLimitRaw, tickSize);
      plan = {
        entryPrice: livePrice,
        entryPriceStr: livePrice.toFixed(tickDec),
        slPrice: Number(slStr),
        slPriceStr: slStr,
        slLimitPrice: Number(slLimitStr),
        slLimitPriceStr: slLimitStr,
        tpPrice: Number(tpStr),
        tpPriceStr: tpStr,
        rrRatio: effectiveSlPct > 0 ? Number((effectiveTpPct / effectiveSlPct).toFixed(2)) : 0,
        supportUsed: null,
        resistanceUsed: null,
        atr: 0,
        usedSrEntry: false,
        usedSrSl: false,
        usedSrTp: false,
        reasoning: `Event MARKET entry (${eventTitle ?? "Market Event"}): ISOLATED ${leverage}x, SL ${effectiveSlPct}% / TP ${effectiveTpPct}%`,
      };
      sizingPrice = livePrice;
    } else {
      let klines: unknown[][] = [];
      try {
        klines = await ctx.binance.futuresKlines(symbol, "1h", 100);
      } catch {
        try {
          klines = await ctx.binance.klines(symbol, "1h", 100);
        } catch {
          klines = [];
        }
      }
      const slLessons = await getRecentSlLessons(userId, 3, 10);
      const recentSlHitsOnSymbol = countRecentSymbolSlHits(slLessons, symbol);
      const sr = computeSupportResistance(klines, livePrice);
      plan = computeTradePlan({
        side,
        currentPrice: livePrice,
        sr,
        risk: { slPct: ctx.risk.slPct, tpPct: ctx.risk.tpPct },
        tickSize,
        recentSlHitsOnSymbol,
      });
      sizingPrice = plan.entryPrice > 0 ? plan.entryPrice : livePrice;
    }

    const marginUsdt = available * (effectiveAllocPct / 100);
    maxNotionalAvailable = available * leverage;
    let targetNotional = marginUsdt * leverage;
    if (targetNotional < minNotional) {
      if (isEventOrder) {
        return skip(
          `Event ${effectiveAllocPct}% margin (${targetNotional.toFixed(2)} USDT notional at ${leverage}x) below minimum ${minNotional} USDT (strict no-bump rule)`
        );
      }
      const safeMin = minNotional * 1.02;
      if (maxNotionalAvailable >= safeMin) {
        targetNotional = safeMin;
        bumpedToMinNotional = true;
      } else if (maxNotionalAvailable >= minNotional) {
        targetNotional = maxNotionalAvailable;
        bumpedToMinNotional = true;
      } else {
        return skip(
          `Futures available notional ${maxNotionalAvailable.toFixed(2)} USDT below minimum ${minNotional} USDT`
        );
      }
    }
    rawQty = targetNotional / sizingPrice;
  } else {
    // Close tracked position quantity (capped to live exchange size if available)
    rawQty = Number(existing.quantity);
    try {
      const risks = await ctx.binance.futuresPositionRisk(symbol);
      const live = (Array.isArray(risks) ? risks : []).find((r) => {
        if (r?.symbol !== symbol) return false;
        if (hedgeMode) return r?.positionSide === posSide;
        return true;
      });
      const liveAbs = Math.abs(Number(live?.positionAmt ?? 0));
      if (Number.isFinite(liveAbs) && liveAbs > 0) {
        rawQty = Math.min(rawQty, liveAbs);
      } else if (live) {
        await query(
          "UPDATE positions SET status = 'closed', closed_at = NOW() WHERE id = $1",
          [existing.id]
        );
        return skip(`Position ${symbol} was already flat on Futures — synced DB to closed`);
      }
    } catch {
      // Fall back to tracked DB quantity
    }
  }

  let quantity = roundDownToStep(rawQty, stepSize);
  let qtyNum = Number(quantity);
  const stepNum = Number(stepSize);
  if (
    isOpen &&
    !isEventOrder &&
    Number.isFinite(stepNum) &&
    stepNum > 0 &&
    qtyNum * sizingPrice < minNotional &&
    (qtyNum + stepNum) * sizingPrice <= maxNotionalAvailable
  ) {
    qtyNum = qtyNum + stepNum;
    quantity = qtyNum.toFixed(parseStepDecimals(stepSize));
    bumpedToMinNotional = true;
  }
  if (!Number.isFinite(qtyNum) || qtyNum <= 0 || qtyNum < minQty) {
    return skip(`Quantity ${quantity} below futures minimum ${minQty}`);
  }
  const notionalValue = qtyNum * sizingPrice;
  if (isOpen && notionalValue < minNotional) {
    return skip(`Order notional ${notionalValue.toFixed(2)} USDT below futures minimum ${minNotional} USDT`);
  }

  // Normal Futures entries use LIMIT GTC anchored to S/R; event entries and closes use MARKET
  const orderType: "LIMIT" | "MARKET" = isOpen && plan && !isEventOrder ? "LIMIT" : "MARKET";
  const order = (await ctx.binance.futuresPlaceOrder(symbol, side, orderType, quantity, {
    price: orderType === "LIMIT" && plan ? plan.entryPriceStr : undefined,
    timeInForce: orderType === "LIMIT" ? "GTC" : undefined,
    reduceOnly: !isOpen && !positionSide,
    positionSide,
  })) as any;

  const exchangeOrderId = String(order.orderId ?? "");
  const orderStatus = String(order.status ?? "NEW").toUpperCase();
  const executedQty = Number(order.executedQty ?? 0);
  const avgPrice =
    Number(order.avgPrice ?? 0) > 0
      ? Number(order.avgPrice)
      : orderType === "LIMIT" && plan
        ? plan.entryPrice
        : livePrice;

  await query(
    `INSERT INTO orders (user_id, market, exchange_order_id, symbol, side, type, price, quantity, status, filled_qty)
     VALUES ($1, 'FUTURES', $2, $3, $4, $5, $6, $7, $8, $9)`,
    [userId, exchangeOrderId, symbol, side, orderType, avgPrice, quantity, orderStatus, executedQty]
  );

  let positionNote = "";
  let pushEvent: "ENTRY" | "CLOSE" | "SL_TP_FAILED" | "EVENT_ENTRY" =
    isEventOrder && isOpen
      ? "EVENT_ENTRY"
      : isOpen
        ? "ENTRY"
        : "CLOSE";
  let pushTitle = isEventOrder && isOpen
    ? `[EVENT FUTURES ${leverage}x] ${side} ${symbol}`
    : `[FUTURES ISOLATED ${leverage}x] ${side} ${symbol}`;

  if (isOpen && plan) {
    const slPrice = effectiveSlPct > 0 ? plan.slPrice : null;
    const tpPrice = effectiveTpPct > 0 ? plan.tpPrice : null;
    const isFilled = orderStatus === "FILLED" || executedQty >= qtyNum * 0.999;

    if (isFilled) {
      const filledQty = executedQty > 0 ? executedQty : qtyNum;
      const prot = await placeFuturesProtection({
        binance: ctx.binance,
        symbol,
        posSide,
        filledQty,
        slPrice,
        tpPrice,
        stepSize,
        tickSize,
      });

      await query(
        `INSERT INTO positions
          (user_id, market, symbol, side, entry_price, quantity, leverage, margin_type, entry_order_id, entry_run_id,
           sl_price, tp_price, sl_placed, tp_placed, sl_order_id, tp_order_id, protection_error, sr_note, status)
         VALUES ($1, 'FUTURES', $2, $3, $4, $5, $6, 'ISOLATED', $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, 'open')`,
        [
          userId,
          symbol,
          posSide,
          avgPrice,
          filledQty,
          leverage,
          exchangeOrderId,
          runId ?? null,
          slPrice,
          tpPrice,
          prot.slPlaced,
          prot.tpPlaced,
          prot.slOrderId,
          prot.tpOrderId,
          prot.errors.length > 0 ? prot.errors.join("; ").slice(0, 400) : null,
          plan.reasoning,
        ]
      );
      positionNote = `opened FUTURES ISOLATED ${posSide} ${leverage}x ${filledQty} @ ${avgPrice} (SL ${slPrice ?? "off"} / TP ${tpPrice ?? "off"})${prot.note}`;
      if ((slPrice !== null && !prot.slPlaced) || (tpPrice !== null && !prot.tpPlaced)) {
        pushEvent = "SL_TP_FAILED";
        pushTitle = `[FUTURES] SL/TP FAILED · ${symbol}`;
      }
    } else {
      // Resting LIMIT entry: monitor.ts will promote to open & attach algo SL/TP once filled
      await query(
        `INSERT INTO positions
          (user_id, market, symbol, side, entry_price, quantity, leverage, margin_type, entry_order_id, entry_run_id,
           sl_price, tp_price, sl_placed, tp_placed, sr_note, status)
         VALUES ($1, 'FUTURES', $2, $3, $4, $5, $6, 'ISOLATED', $7, $8, $9, $10, false, false, $11, 'pending')`,
        [userId, symbol, posSide, plan.entryPrice, qtyNum, leverage, exchangeOrderId, runId ?? null, slPrice, tpPrice, plan.reasoning]
      );
      positionNote = `placed FUTURES ISOLATED LIMIT ${posSide} ${leverage}x ${quantity} @ ${plan.entryPriceStr} (awaiting fill; planned SL ${plan.slPriceStr} / TP ${plan.tpPriceStr}) · ${plan.reasoning}`;
      pushTitle = `[FUTURES ISOLATED ${leverage}x] LIMIT ${posSide} ${symbol}`;
    }
  } else {
    // Cancel any leftover conditional SL/TP algo orders after closing the Futures position
    await ctx.binance.futuresCancelAllOpenOrders(symbol).catch(() => {});
    const filledQty = executedQty > 0 ? executedQty : qtyNum;
    const entry = Number(existing.entry_price);
    const closedQty = Math.min(Number(existing.quantity), filledQty);
    const pnl =
      existing.side === "SHORT"
        ? (entry - avgPrice) * closedQty
        : (avgPrice - entry) * closedQty;
    await query(
      "UPDATE positions SET status = 'closed', pnl = $2, exit_price = $3, close_reason = $4, closed_at = NOW() WHERE id = $1",
      [existing.id, pnl, avgPrice, "MANUAL_CLOSE"]
    );
    positionNote = `closed FUTURES ${existing.side} ${closedQty} @ ${avgPrice.toFixed(4)} pnl=${pnl.toFixed(2)} USDT`;
  }

  const allocNote = bumpedToMinNotional
    ? ` (bumped to min notional ${notionalValue.toFixed(2)} USDT)`
    : "";
  await markTraceExecuted(userId, symbol, traceId);
  await recordExecutionTrace(
    userId,
    symbol,
    side,
    confidence,
    `[FUTURES ISOLATED] Order ${exchangeOrderId} (${orderType}) ${orderStatus}: ${positionNote}${allocNote}. Risk: alloc ${effectiveAllocPct}% lev ${leverage}x SL ${effectiveSlPct}% TP ${effectiveTpPct}%. ${reasoning}`,
    runId
  );
  if (isEventOrder && eventId && isOpen) {
    await finalizeEventRun(userId, eventId, "EXECUTED", positionNote, {
      symbol,
      market: "FUTURES",
      side,
      tradeExecuted: true,
    });
  }
  void sendExpoPush(userId, {
    eventType: pushEvent,
    title: pushTitle,
    body: positionNote,
    data: { market: "FUTURES", symbol, side, leverage, marginType: "ISOLATED", orderType, orderId: exchangeOrderId, ...(eventId ? { eventId } : {}) },
  });

  return {
    executed: true,
    market: "FUTURES",
    marginType: "ISOLATED",
    orderType,
    exchangeOrderId,
    symbol,
    side,
    leverage,
    avgPrice,
    filledQty: executedQty,
    status: orderStatus,
    position: positionNote,
  };
}

async function runExecution(job: Job<ExecutionJobData>) {
  const { userId, runId, symbol, side, binanceMode, eventId } = job.data;
  const isEventOrder = job.data.source === "event" || job.data.orderType === "MARKET";
  const ctx = await loadAgentContext(userId);
  const effectiveMode = binanceMode ?? ctx.binanceMode;

  const skip = async (reason: string) => {
    await recordExecutionTrace(userId, symbol, "HOLD", 0, `SKIPPED: ${reason}`, runId);
    if (isEventOrder && eventId) {
      await finalizeEventRun(userId, eventId, "SKIPPED", reason, {
        symbol,
        side,
        tradeExecuted: false,
      });
    }
    return { executed: false, skipped: true, reason };
  };

  // Risk gate 1: kill-switch
  if (ctx.paused) return skip("Kill-switch active (trading paused)");

  // Risk gate 2: load open AND pending positions across Spot + Futures combined
  const activePositions = (await query(
    "SELECT * FROM positions WHERE user_id = $1 AND status IN ('open', 'pending') ORDER BY opened_at ASC",
    [userId]
  )) as any[];

  const existing = activePositions.find((p) => p.symbol === symbol);

  // Event orders must NEVER accidentally close/reverse an unrelated normal position
  if (existing) {
    if (isEventOrder) {
      return skip(`Event order skipped: existing ${existing.status.toUpperCase()} ${existing.market} ${existing.side} on ${symbol}`);
    }
    const posMarket: "SPOT" | "FUTURES" = existing.market === "FUTURES" ? "FUTURES" : "SPOT";
    if (existing.side === "LONG" && side === "SELL") {
      return posMarket === "FUTURES"
        ? runFuturesExecution(ctx, job.data, existing, "CLOSE_LONG")
        : runSpotExecution(ctx, job.data, existing, "CLOSE_LONG");
    }
    if (existing.side === "SHORT" && side === "BUY" && posMarket === "FUTURES") {
      return runFuturesExecution(ctx, job.data, existing, "CLOSE_SHORT");
    }
    return skip(`${existing.status.toUpperCase()} ${posMarket} ${existing.side} already exists for ${symbol}`);
  }

  // Opening a new position: enforce maxOpenPositions across Spot + Futures combined (open + pending).
  if (activePositions.length >= ctx.risk.maxOpenPositions) {
    return skip(`Max open positions reached (${activePositions.length}/${ctx.risk.maxOpenPositions})`);
  }

  if (effectiveMode === "SPOT") {
    if (side === "BUY") return runSpotExecution(ctx, job.data, undefined, "OPEN_LONG");
    return skip(`No open SPOT position to close for ${symbol}`);
  }

  if (effectiveMode === "FUTURES") {
    return runFuturesExecution(
      ctx,
      job.data,
      undefined,
      side === "BUY" ? "OPEN_LONG" : "OPEN_SHORT"
    );
  }

  // BOTH mode: BUY -> Spot LONG (no liquidation risk), SELL -> Futures SHORT (ISOLATED)
  if (side === "BUY") {
    return runSpotExecution(ctx, job.data, undefined, "OPEN_LONG");
  }
  return runFuturesExecution(ctx, job.data, undefined, "OPEN_SHORT");
}

const worker = new Worker<ExecutionJobData, any>("execution-agent", runExecution, {
  connection: getWorkerConnection(),
  concurrency: 1,
});

worker.on("failed", (job, err) => {
  console.error(`[execution-agent] job ${job?.id} failed:`, err.message);
});

export { worker };
