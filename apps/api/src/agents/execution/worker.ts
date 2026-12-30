import { Worker, Job } from "bullmq";
import { query } from "../../db/client";
import { loadAgentContext } from "../context";
import { getWorkerConnection } from "../../bull/queues";

interface ExecutionJobData {
  userId: string;
  symbol: string;
  side: "BUY" | "SELL";
  confidence: number;
  reasoning: string;
  traceId?: string;
}

function roundDownToStep(value: number, stepSize: string): string {
  const step = Number(stepSize);
  if (!Number.isFinite(step) || step <= 0) return value.toFixed(8);
  const decimals = Math.min((stepSize.split(".")[1] ?? "").replace(/0+$/, "").length, 8);
  const n = Math.floor(value / step + 1e-12) * step;
  return n.toFixed(decimals);
}

async function recordExecutionTrace(
  userId: string,
  symbol: string,
  side: "BUY" | "SELL" | "HOLD",
  confidence: number,
  reasoning: string
) {
  await query(
    "INSERT INTO decision_traces (user_id, symbol, side, agent, confidence, reasoning) VALUES ($1, $2, $3, 'execution', $4, $5)",
    [userId, symbol, side, confidence, reasoning]
  );
}

async function runExecution(job: Job<ExecutionJobData>) {
  const { userId, symbol, side, confidence, reasoning, traceId } = job.data;
  const ctx = await loadAgentContext(userId);

  const skip = async (reason: string) => {
    await recordExecutionTrace(userId, symbol, "HOLD", 0, `SKIPPED: ${reason}`);
    return { executed: false, skipped: true, reason };
  };

  // Risk gate 1: kill-switch
  if (ctx.paused) return skip("Kill-switch active (trading paused)");

  // Risk gate 2: spot long-only closes; futures/margin not implemented yet
  if (ctx.binanceMode !== "SPOT") {
    return skip(`Mode ${ctx.binanceMode} not supported by execution agent yet (SPOT only)`);
  }

  // Risk gate 3: max open positions + one position per symbol
  const openPositions = (await query(
    "SELECT * FROM positions WHERE user_id = $1 AND status = 'open' ORDER BY opened_at ASC",
    [userId]
  )) as any[];

  if (openPositions.length >= ctx.risk.maxOpenPositions) {
    return skip(`Max open positions reached (${openPositions.length}/${ctx.risk.maxOpenPositions})`);
  }

  const existing = openPositions.find((p) => p.symbol === symbol);
  if (side === "BUY" && existing) {
    return skip(`Open position already exists for ${symbol}`);
  }
  if (side === "SELL" && !existing) {
    return skip(`No open position to close for ${symbol}`);
  }

  // Account balances + price + symbol filters
  const account = await ctx.binance.account();
  const balances: any[] = account.balances || [];
  const asset = symbol.endsWith("USDT") ? symbol.slice(0, -4) : symbol;
  const freeUsdt = Number(balances.find((b) => b.asset === "USDT")?.free ?? 0);
  const freeBase = Number(balances.find((b) => b.asset === asset)?.free ?? 0);

  const priceRes = await ctx.binance.get<{ price: string }>("/api/v3/ticker/price", { symbol });
  const price = Number(priceRes.price);
  if (!Number.isFinite(price) || price <= 0) return skip("No valid price available");

  const info = (await ctx.binance.exchangeInfo(symbol)) as any;
  const symbolInfo = info?.symbols?.[0];
  if (!symbolInfo) return skip(`Symbol ${symbol} not found in exchangeInfo`);
  if (symbolInfo.status && symbolInfo.status !== "TRADING") {
    return skip(`Symbol ${symbol} is not trading (status=${symbolInfo.status})`);
  }

  const filters: any[] = symbolInfo.filters || [];
  const lot = filters.find((f) => f.filterType === "LOT_SIZE");
  const notional = filters.find((f) => f.filterType === "NOTIONAL" || f.filterType === "MIN_NOTIONAL");
  const stepSize = lot?.stepSize ?? "0.00000001";
  const minQty = Number(lot?.minQty ?? 0);
  const minNotional = Number(notional?.minNotional ?? 10);

  let rawQty: number;
  if (side === "BUY") {
    const allocation = freeUsdt * (ctx.risk.maxAllocationPct / 100);
    rawQty = allocation / price;
  } else {
    // Close: use the tracked position quantity, capped by available balance
    rawQty = Math.min(Number(existing.quantity), freeBase);
  }

  const quantity = roundDownToStep(rawQty, stepSize);
  const qtyNum = Number(quantity);
  if (!Number.isFinite(qtyNum) || qtyNum <= 0 || qtyNum < minQty) {
    return skip(`Quantity ${quantity} below minimum ${minQty}`);
  }
  const notionalValue = qtyNum * price;
  if (notionalValue < minNotional) {
    return skip(`Order notional ${notionalValue.toFixed(2)} USDT below minimum ${minNotional} USDT`);
  }

  // Place market order (single attempt, no retries)
  const order = (await ctx.binance.placeOrder(symbol, side, "MARKET", quantity)) as any;
  const filledQty = Number(order.executedQty ?? qtyNum);
  const quoteQty = Number(order.cummulativeQuoteQty ?? filledQty * price);
  const avgPrice = filledQty > 0 && quoteQty > 0 ? quoteQty / filledQty : price;

  const orderRows = (await query(
    `INSERT INTO orders (user_id, exchange_order_id, symbol, side, type, price, quantity, status, filled_qty)
     VALUES ($1, $2, $3, $4, 'MARKET', $5, $6, $7, $8) RETURNING id`,
    [userId, String(order.orderId ?? ""), symbol, side, avgPrice, quantity, order.status ?? "NEW", filledQty]
  )) as any[];
  const orderId = orderRows[0].id;

  let positionNote = "";
  if (side === "BUY") {
    const slPrice = avgPrice * (1 - ctx.risk.slPct / 100);
    const tpPrice = avgPrice * (1 + ctx.risk.tpPct / 100);
    await query(
      `INSERT INTO positions (user_id, symbol, side, entry_price, quantity, sl_price, tp_price, status)
       VALUES ($1, $2, 'LONG', $3, $4, $5, $6, 'open')`,
      [userId, symbol, avgPrice, filledQty, slPrice, tpPrice]
    );
    positionNote = `opened LONG ${filledQty} @ ${avgPrice.toFixed(2)} (SL ${slPrice.toFixed(2)} / TP ${tpPrice.toFixed(2)})`;
  } else {
    const entry = Number(existing.entry_price);
    const closedQty = Math.min(Number(existing.quantity), filledQty);
    const pnl = (avgPrice - entry) * closedQty;
    await query(
      "UPDATE positions SET status = 'closed', pnl = $2, closed_at = NOW() WHERE id = $1",
      [existing.id, pnl]
    );
    positionNote = `closed LONG ${closedQty} @ ${avgPrice.toFixed(2)} pnl=${pnl.toFixed(2)} USDT`;
  }

  if (traceId) {
    await query("UPDATE decision_traces SET executed = true WHERE id = $1", [traceId]);
  } else {
    await query(
      `UPDATE decision_traces SET executed = true
       WHERE id = (SELECT id FROM decision_traces WHERE user_id = $1 AND symbol = $2 AND agent = 'super' ORDER BY created_at DESC LIMIT 1)`,
      [userId, symbol]
    );
  }

  await recordExecutionTrace(
    userId,
    symbol,
    side,
    confidence,
    `Order ${order.orderId} ${order.status ?? "NEW"}: ${positionNote}. Risk: alloc ${ctx.risk.maxAllocationPct}% SL ${ctx.risk.slPct}% TP ${ctx.risk.tpPct}%. ${reasoning}`
  );

  return {
    executed: true,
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

const worker = new Worker<ExecutionJobData, any>("execution-agent", runExecution, {
  connection: getWorkerConnection(),
  concurrency: 1,
});

worker.on("failed", (job, err) => {
  console.error(`[execution-agent] job ${job?.id} failed:`, err.message);
});

export { worker };
