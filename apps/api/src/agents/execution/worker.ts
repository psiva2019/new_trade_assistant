import { Worker, Job } from "bullmq";
import { query } from "../../db/client";
import { loadAgentContext } from "../context";
import { getWorkerConnection } from "../../bull/queues";
import { sendExpoPush } from "../../lib/push";

interface ExecutionJobData {
  userId: string;
  runId?: string;
  symbol: string;
  side: "BUY" | "SELL";
  confidence: number;
  reasoning: string;
  traceId?: string;
  binanceMode?: "SPOT" | "FUTURES" | "BOTH";
}

function decimalsFromStep(stepSize: string): number {
  const frac = stepSize.split(".")[1] ?? "";
  return Math.min(frac.replace(/0+$/, "").length, 8);
}

function roundDownToStep(value: number, stepSize: string): string {
  const step = Number(stepSize);
  if (!Number.isFinite(step) || step <= 0) return value.toFixed(8);
  const decimals = decimalsFromStep(stepSize);
  const n = Math.floor(value / step + 1e-12) * step;
  return n.toFixed(decimals);
}

function roundPriceToTick(value: number, tickSize: string): string {
  const tick = Number(tickSize);
  if (!Number.isFinite(tick) || tick <= 0) return value.toFixed(2);
  const decimals = decimalsFromStep(tickSize);
  const n = Math.round(value / tick) * tick;
  return n.toFixed(decimals);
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
  const { userId, runId, symbol, side, confidence, reasoning, traceId } = jobData;
  const skip = async (reason: string) => {
    await recordExecutionTrace(userId, symbol, "HOLD", 0, `SKIPPED [SPOT]: ${reason}`, runId);
    return { executed: false, skipped: true, market: "SPOT", reason };
  };

  let account = await ctx.binance.account();
  let balances: any[] = account.balances || [];
  const asset = symbol.endsWith("USDT") ? symbol.slice(0, -4) : symbol;
  let freeUsdt = Number(balances.find((b) => b.asset === "USDT")?.free ?? 0);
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
  const price = Number(priceRes.price);
  if (!Number.isFinite(price) || price <= 0) return skip("No valid price available");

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

  let bumpedToMinNotional = false;
  let targetNotional = freeUsdt * (ctx.risk.maxAllocationPct / 100);
  // Ensure the entry is large enough that even the SL limit order (below entry + fee + 0.3% cushion) clears minNotional
  const slNotionalFactor = 1 + (Math.max(0, ctx.risk.slPct) + 1.5) / 100;
  const minEntryForOco = minNotional * slNotionalFactor;
  if (action === "OPEN_LONG" && targetNotional < minEntryForOco) {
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

  let rawQty =
    action === "OPEN_LONG"
      ? targetNotional / price
      : Math.min(Number(existing.quantity), freeBase);

  let quantity = roundDownToStep(rawQty, stepSize);
  let qtyNum = Number(quantity);

  // If rounding down to stepSize dropped just under minNotional, bump by 1 step if balance allows
  const stepNum = Number(stepSize);
  if (
    action === "OPEN_LONG" &&
    Number.isFinite(stepNum) &&
    stepNum > 0 &&
    qtyNum * price < minNotional &&
    (qtyNum + stepNum) * price <= freeUsdt
  ) {
    qtyNum = qtyNum + stepNum;
    quantity = qtyNum.toFixed(decimalsFromStep(stepSize));
    bumpedToMinNotional = true;
  }

  if (!Number.isFinite(qtyNum) || qtyNum <= 0 || qtyNum < minQty) {
    return skip(`Quantity ${quantity} below minimum ${minQty}`);
  }
  const notionalValue = qtyNum * price;
  if (notionalValue < minNotional) {
    return skip(`Order notional ${notionalValue.toFixed(2)} USDT below minimum ${minNotional} USDT`);
  }

  const order = (await ctx.binance.placeOrder(symbol, side, "MARKET", quantity)) as any;
  const filledQty = Number(order.executedQty ?? qtyNum);
  const quoteQty = Number(order.cummulativeQuoteQty ?? filledQty * price);
  const avgPrice = filledQty > 0 && quoteQty > 0 ? quoteQty / filledQty : price;

  const orderRows = (await query(
    `INSERT INTO orders (user_id, market, exchange_order_id, symbol, side, type, price, quantity, status, filled_qty)
     VALUES ($1, 'SPOT', $2, $3, $4, 'MARKET', $5, $6, $7, $8) RETURNING id`,
    [userId, String(order.orderId ?? ""), symbol, side, avgPrice, quantity, order.status ?? "NEW", filledQty]
  )) as any[];
  const orderId = orderRows[0].id;

  let positionNote = "";
  if (action === "OPEN_LONG") {
    const tickNum = Number(tickSize);
    const tpStr = roundPriceToTick(avgPrice * (1 + ctx.risk.tpPct / 100), tickSize);
    const slStr = roundPriceToTick(avgPrice * (1 - ctx.risk.slPct / 100), tickSize);
    const slLimitRaw = Math.min(
      avgPrice * (1 - ctx.risk.slPct / 100) * 0.997,
      Number(slStr) - (Number.isFinite(tickNum) && tickNum > 0 ? tickNum : 0)
    );
    const slLimitStr = roundPriceToTick(slLimitRaw, tickSize);
    const slPrice = Number(slStr);
    const tpPrice = Number(tpStr);

    // Re-read freeBase after the MARKET BUY fills so base-asset fees don't cause OCO -2010 insufficient balance
    let ocoQtyNum = filledQty;
    try {
      const freshAcc = await ctx.binance.account();
      const freshFree = Number((freshAcc.balances || []).find((b: any) => b.asset === asset)?.free ?? filledQty);
      if (Number.isFinite(freshFree) && freshFree > 0) {
        ocoQtyNum = Math.min(filledQty, freshFree);
      }
    } catch {
      // Fall back to filledQty
    }
    const ocoQty = roundDownToStep(ocoQtyNum, stepSize);

    let slTpNote = "";
    if (ctx.risk.slPct > 0 && ctx.risk.tpPct > 0) {
      if (
        Number(ocoQty) >= minQty &&
        Number(ocoQty) * Number(slLimitStr) >= minNotional &&
        tpPrice > avgPrice &&
        slPrice < avgPrice &&
        Number(slLimitStr) < slPrice
      ) {
        try {
          const oco = await ctx.binance.placeSpotOcoOrder(
            symbol,
            ocoQty,
            tpStr,
            slStr,
            slLimitStr
          );
          slTpNote = ` [OCO #${oco?.orderListId ?? "?"} placed: SL ${slStr} (lim ${slLimitStr}) / TP ${tpStr} qty ${ocoQty}]`;
        } catch (err: any) {
          slTpNote = ` [OCO FAILED: ${String(err?.message ?? "error").slice(0, 140)}]`;
        }
      } else {
        slTpNote = ` [OCO skipped: qty ${ocoQty} or limit notional ${(Number(ocoQty) * Number(slLimitStr)).toFixed(2)} below min ${minNotional}]`;
      }
    } else {
      slTpNote = " [SL/TP disabled (0%)]";
    }

    await query(
      `INSERT INTO positions (user_id, market, symbol, side, entry_price, quantity, leverage, sl_price, tp_price, status)
       VALUES ($1, 'SPOT', $2, 'LONG', $3, $4, 1, $5, $6, 'open')`,
      [userId, symbol, avgPrice, Number(ocoQty) > 0 ? Number(ocoQty) : filledQty, slPrice, tpPrice]
    );
    positionNote = `opened SPOT LONG ${filledQty} @ ${avgPrice.toFixed(2)} (SL ${slStr} / TP ${tpStr})${slTpNote}`;
  } else {
    const entry = Number(existing.entry_price);
    const closedQty = Math.min(Number(existing.quantity), filledQty);
    const pnl = (avgPrice - entry) * closedQty;
    await query(
      "UPDATE positions SET status = 'closed', pnl = $2, closed_at = NOW() WHERE id = $1",
      [existing.id, pnl]
    );
    positionNote = `closed SPOT LONG ${closedQty} @ ${avgPrice.toFixed(2)} pnl=${pnl.toFixed(2)} USDT`;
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
    `[SPOT] Order ${order.orderId} ${order.status ?? "NEW"}: ${positionNote}${allocNote}. Risk: alloc ${ctx.risk.maxAllocationPct}% SL ${ctx.risk.slPct}% TP ${ctx.risk.tpPct}%. ${reasoning}`,
    runId
  );
  void sendExpoPush(userId, {
    eventType: action === "OPEN_LONG" ? "ENTRY" : "CLOSE",
    title: `[SPOT] ${side} ${symbol}`,
    body: positionNote,
    data: { market: "SPOT", symbol, side, orderId: String(order.orderId ?? "") },
  });

  return {
    executed: true,
    market: "SPOT",
    orderId,
    exchangeOrderId: order.orderId,
    symbol,
    side,
    avgPrice,
    filledQty,
    status: order.status,
    position: positionNote,
  };
}

async function runFuturesExecution(
  ctx: Awaited<ReturnType<typeof loadAgentContext>>,
  jobData: ExecutionJobData,
  existing: any | undefined,
  action: "OPEN_LONG" | "OPEN_SHORT" | "CLOSE_LONG" | "CLOSE_SHORT"
) {
  const { userId, runId, symbol, side, confidence, reasoning, traceId } = jobData;
  const skip = async (reason: string) => {
    await recordExecutionTrace(userId, symbol, "HOLD", 0, `SKIPPED [FUTURES]: ${reason}`, runId);
    return { executed: false, skipped: true, market: "FUTURES", reason };
  };

  const isOpen = action === "OPEN_LONG" || action === "OPEN_SHORT";
  const leverage = Math.max(1, Math.min(20, Math.floor(ctx.risk.maxLeverage || 1)));

  const info = (await ctx.binance.futuresExchangeInfo(symbol)) as any;
  const symbolInfo = info?.symbols?.[0];
  if (!symbolInfo) return skip(`Symbol ${symbol} not found in futures exchangeInfo`);
  if (symbolInfo.status && symbolInfo.status !== "TRADING") {
    return skip(`Symbol ${symbol} is not trading on Futures (status=${symbolInfo.status})`);
  }

  const filters: any[] = symbolInfo.filters || [];
  const lot = filters.find((f) => f.filterType === "LOT_SIZE" || f.filterType === "MARKET_LOT_SIZE");
  const priceFilter = filters.find((f) => f.filterType === "PRICE_FILTER");
  const minNotionalFilter = filters.find((f) => f.filterType === "MIN_NOTIONAL");
  const stepSize = lot?.stepSize ?? "0.001";
  const tickSize = priceFilter?.tickSize ?? "0.01";
  const minQty = Number(lot?.minQty ?? 0);
  const minNotional = Number(minNotionalFilter?.notional ?? minNotionalFilter?.minNotional ?? 5);

  const priceRes = await ctx.binance.futuresPrice(symbol);
  const price = Number(priceRes.price);
  if (!Number.isFinite(price) || price <= 0) return skip("No valid futures price available");

  let rawQty: number;
  let maxNotionalAvailable = Infinity;
  let bumpedToMinNotional = false;
  if (isOpen) {
    const fBalances = await ctx.binance.futuresBalance();
    const usdt = (Array.isArray(fBalances) ? fBalances : []).find((b) => b.asset === "USDT");
    const available = Number(usdt?.availableBalance ?? 0);
    if (!Number.isFinite(available) || available <= 0) {
      return skip("No available USDT balance in Futures wallet");
    }
    try {
      await ctx.binance.futuresSetLeverage(symbol, leverage);
    } catch (err: any) {
      // -4028: Leverage not modified; continue if already set, otherwise skip for safety
      const msg = String(err?.message ?? "");
      if (!/-4028|not modified/i.test(msg)) {
        return skip(`Failed to set ${leverage}x leverage: ${msg.slice(0, 120)}`);
      }
    }
    const marginUsdt = available * (ctx.risk.maxAllocationPct / 100);
    maxNotionalAvailable = available * leverage;
    let targetNotional = marginUsdt * leverage;
    if (targetNotional < minNotional) {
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
    rawQty = targetNotional / price;
  } else {
    // Close tracked position quantity (capped to live exchange size if available)
    rawQty = Number(existing.quantity);
    try {
      const risks = await ctx.binance.futuresPositionRisk(symbol);
      const live = (Array.isArray(risks) ? risks : []).find((r) => r.symbol === symbol);
      const liveAbs = Math.abs(Number(live?.positionAmt ?? 0));
      if (Number.isFinite(liveAbs) && liveAbs > 0) {
        rawQty = Math.min(rawQty, liveAbs);
      } else if (live) {
        // Position already closed on exchange; sync DB cleanly
        await query(
          "UPDATE positions SET status = 'closed', closed_at = NOW() WHERE id = $1",
          [existing.id]
        );
        return skip(`Position ${symbol} was already flat on Futures — synced DB to closed`);
      }
    } catch {
      // Fall back to tracked DB quantity if positionRisk fetch fails
    }
  }

  let quantity = roundDownToStep(rawQty, stepSize);
  let qtyNum = Number(quantity);
  const stepNum = Number(stepSize);
  if (
    isOpen &&
    Number.isFinite(stepNum) &&
    stepNum > 0 &&
    qtyNum * price < minNotional &&
    (qtyNum + stepNum) * price <= maxNotionalAvailable
  ) {
    qtyNum = qtyNum + stepNum;
    quantity = qtyNum.toFixed(decimalsFromStep(stepSize));
    bumpedToMinNotional = true;
  }
  if (!Number.isFinite(qtyNum) || qtyNum <= 0 || qtyNum < minQty) {
    return skip(`Quantity ${quantity} below futures minimum ${minQty}`);
  }
  const notionalValue = qtyNum * price;
  if (isOpen && notionalValue < minNotional) {
    return skip(`Order notional ${notionalValue.toFixed(2)} USDT below futures minimum ${minNotional} USDT`);
  }

  const order = (await ctx.binance.futuresPlaceOrder(symbol, side, "MARKET", quantity, {
    reduceOnly: !isOpen,
  })) as any;

  const filledQty = Number(order.executedQty ?? 0) > 0 ? Number(order.executedQty) : qtyNum;
  const avgPrice = Number(order.avgPrice ?? 0) > 0 ? Number(order.avgPrice) : price;

  const orderRows = (await query(
    `INSERT INTO orders (user_id, market, exchange_order_id, symbol, side, type, price, quantity, status, filled_qty)
     VALUES ($1, 'FUTURES', $2, $3, $4, 'MARKET', $5, $6, $7, $8) RETURNING id`,
    [userId, String(order.orderId ?? ""), symbol, side, avgPrice, quantity, order.status ?? "NEW", filledQty]
  )) as any[];
  const orderId = orderRows[0].id;

  let positionNote = "";
  let slTpNote = "";

  if (isOpen) {
    const posSide = action === "OPEN_LONG" ? "LONG" : "SHORT";
    const exitSide: "BUY" | "SELL" = posSide === "LONG" ? "SELL" : "BUY";
    const slPriceRaw =
      posSide === "LONG"
        ? avgPrice * (1 - ctx.risk.slPct / 100)
        : avgPrice * (1 + ctx.risk.slPct / 100);
    const tpPriceRaw =
      posSide === "LONG"
        ? avgPrice * (1 + ctx.risk.tpPct / 100)
        : avgPrice * (1 - ctx.risk.tpPct / 100);
    const slStr = roundPriceToTick(slPriceRaw, tickSize);
    const tpStr = roundPriceToTick(tpPriceRaw, tickSize);
    const slPrice = Number(slStr);
    const tpPrice = Number(tpStr);

    await query(
      `INSERT INTO positions (user_id, market, symbol, side, entry_price, quantity, leverage, sl_price, tp_price, status)
       VALUES ($1, 'FUTURES', $2, $3, $4, $5, $6, $7, $8, 'open')`,
      [userId, symbol, posSide, avgPrice, filledQty, leverage, slPrice, tpPrice]
    );

    // Best-effort protective reduce-only SL & TP conditional algo orders (POST /fapi/v1/algoOrder)
    const slTpParts: string[] = [];
    if (ctx.risk.slPct > 0) {
      const slValid = posSide === "LONG" ? slPrice < avgPrice : slPrice > avgPrice;
      if (slValid) {
        try {
          const slOrder = await ctx.binance.futuresPlaceConditionalOrder(
            symbol,
            exitSide,
            "STOP_MARKET",
            quantity,
            slStr,
            "MARK_PRICE"
          );
          slTpParts.push(`SL ${slStr} placed (#${slOrder?.algoId ?? slOrder?.orderId ?? "?"})`);
        } catch (err: any) {
          slTpParts.push(`SL FAILED (${String(err?.message ?? "error").slice(0, 140)})`);
        }
      } else {
        slTpParts.push(`SL skipped (invalid trigger ${slStr} vs ${avgPrice.toFixed(2)})`);
      }
    }
    if (ctx.risk.tpPct > 0) {
      const tpValid = posSide === "LONG" ? tpPrice > avgPrice : tpPrice < avgPrice;
      if (tpValid) {
        try {
          const tpOrder = await ctx.binance.futuresPlaceConditionalOrder(
            symbol,
            exitSide,
            "TAKE_PROFIT_MARKET",
            quantity,
            tpStr,
            "MARK_PRICE"
          );
          slTpParts.push(`TP ${tpStr} placed (#${tpOrder?.algoId ?? tpOrder?.orderId ?? "?"})`);
        } catch (err: any) {
          slTpParts.push(`TP FAILED (${String(err?.message ?? "error").slice(0, 140)})`);
        }
      } else {
        slTpParts.push(`TP skipped (invalid trigger ${tpStr} vs ${avgPrice.toFixed(2)})`);
      }
    }
    slTpNote = slTpParts.length > 0 ? ` [${slTpParts.join(", ")}]` : "";
    positionNote = `opened FUTURES ${posSide} ${leverage}x ${filledQty} @ ${avgPrice.toFixed(2)} (SL ${slStr} / TP ${tpStr})${slTpNote}`;
  } else {
    // Cancel any leftover conditional SL/TP algo orders after closing the Futures position
    await ctx.binance.futuresCancelAllOpenOrders(symbol).catch(() => {});
    const entry = Number(existing.entry_price);
    const closedQty = Math.min(Number(existing.quantity), filledQty);
    const pnl =
      existing.side === "SHORT"
        ? (entry - avgPrice) * closedQty
        : (avgPrice - entry) * closedQty;
    await query(
      "UPDATE positions SET status = 'closed', pnl = $2, closed_at = NOW() WHERE id = $1",
      [existing.id, pnl]
    );
    positionNote = `closed FUTURES ${existing.side} ${closedQty} @ ${avgPrice.toFixed(2)} pnl=${pnl.toFixed(2)} USDT`;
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
    `[FUTURES] Order ${order.orderId} ${order.status ?? "NEW"}: ${positionNote}${allocNote}. Risk: alloc ${ctx.risk.maxAllocationPct}% lev ${leverage}x SL ${ctx.risk.slPct}% TP ${ctx.risk.tpPct}%. ${reasoning}`,
    runId
  );
  void sendExpoPush(userId, {
    eventType: isOpen ? "ENTRY" : "CLOSE",
    title: `[FUTURES ${leverage}x] ${side} ${symbol}`,
    body: positionNote,
    data: { market: "FUTURES", symbol, side, leverage, orderId: String(order.orderId ?? "") },
  });

  return {
    executed: true,
    market: "FUTURES",
    orderId,
    exchangeOrderId: order.orderId,
    symbol,
    side,
    leverage,
    avgPrice,
    filledQty,
    status: order.status,
    position: positionNote,
  };
}

async function runExecution(job: Job<ExecutionJobData>) {
  const { userId, runId, symbol, side, binanceMode } = job.data;
  const ctx = await loadAgentContext(userId);
  const effectiveMode = binanceMode ?? ctx.binanceMode;

  const skip = async (reason: string) => {
    await recordExecutionTrace(userId, symbol, "HOLD", 0, `SKIPPED: ${reason}`, runId);
    return { executed: false, skipped: true, reason };
  };

  // Risk gate 1: kill-switch
  if (ctx.paused) return skip("Kill-switch active (trading paused)");

  // Risk gate 2: load open positions across Spot + Futures combined
  const openPositions = (await query(
    "SELECT * FROM positions WHERE user_id = $1 AND status = 'open' ORDER BY opened_at ASC",
    [userId]
  )) as any[];

  const existing = openPositions.find((p) => p.symbol === symbol);

  // If a position is already open for this symbol, manage/close it on the SAME market it was opened on.
  if (existing) {
    const posMarket: "SPOT" | "FUTURES" = existing.market === "FUTURES" ? "FUTURES" : "SPOT";
    if (existing.side === "LONG" && side === "SELL") {
      return posMarket === "FUTURES"
        ? runFuturesExecution(ctx, job.data, existing, "CLOSE_LONG")
        : runSpotExecution(ctx, job.data, existing, "CLOSE_LONG");
    }
    if (existing.side === "SHORT" && side === "BUY" && posMarket === "FUTURES") {
      return runFuturesExecution(ctx, job.data, existing, "CLOSE_SHORT");
    }
    return skip(`Open ${posMarket} ${existing.side} position already exists for ${symbol}`);
  }

  // Opening a new position: enforce maxOpenPositions across Spot + Futures combined.
  if (openPositions.length >= ctx.risk.maxOpenPositions) {
    return skip(`Max open positions reached (${openPositions.length}/${ctx.risk.maxOpenPositions})`);
  }

  // Deterministic routing by effectiveMode:
  // - SPOT: BUY -> Spot LONG (SELL skips)
  // - FUTURES: BUY -> Futures LONG, SELL -> Futures SHORT
  // - BOTH: BUY -> Spot LONG (no liquidation risk), SELL -> Futures SHORT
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

  // BOTH mode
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
