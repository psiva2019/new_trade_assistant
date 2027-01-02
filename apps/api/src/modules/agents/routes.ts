import { FastifyInstance } from "fastify";
import { z } from "zod";
import { authenticate } from "../../middleware/auth";
import { query } from "../../db/client";
import { enqueueAnalysis, enqueueAutoAnalysis } from "../../bull/queues";
import { loadAgentContext } from "../../agents/context";
import { monitorPositionsForUser } from "../../agents/monitor";
import { roundDownToStep } from "../../agents/sr";
import { placeFuturesProtection, placeSpotProtection } from "../../agents/protection";
import { checkAndEnforceDrawdownKill } from "../../agents/drawdown";
import { sendExpoPush } from "../../lib/push";
import { clearUserPnlCache } from "../binance/routes";

const AnalyzeSchema = z.object({
  symbol: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9]{5,20}$/, "Invalid symbol (e.g. BTCUSDT)"),
  interval: z.enum(["1m", "5m", "15m", "30m", "1h", "2h", "4h", "1d"]).default("1h"),
  model: z.string().trim().min(1).max(120).optional(),
  fallbackModel: z.string().trim().min(1).max(120).optional(),
  binanceMode: z.enum(["SPOT", "FUTURES", "BOTH"]).optional(),
});

const AutoAnalyzeSchema = z.object({
  interval: z.enum(["1m", "5m", "15m", "30m", "1h", "2h", "4h", "1d"]).default("1h"),
  model: z.string().trim().min(1).max(120).optional(),
  fallbackModel: z.string().trim().min(1).max(120).optional(),
  binanceMode: z.enum(["SPOT", "FUTURES", "BOTH"]).optional(),
});

function limitFromQuery(raw: unknown, fallback = 50): number {
  const n = Number((raw as any)?.limit);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(Math.floor(n), 200);
}

export function agentRoutes(app: FastifyInstance, prefix = "") {
  // Trigger an analysis flow: super-agent + TA + sentiment (+ execution if signal)
  app.post(
    `${prefix}/analyze`,
    { preHandler: [authenticate] },
    async (request, reply) => {
      const userId = (request.user as { sub: string }).sub;
      const parsed = AnalyzeSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: "Invalid input", details: parsed.error.flatten() });
      }

      const settings = (await query(
        "SELECT paused, testnet FROM user_settings WHERE user_id = $1",
        [userId]
      )) as any[];
      if (settings.length === 0) {
        return reply.status(400).send({ error: "Settings not configured" });
      }
      if (settings[0].paused) {
        return reply.status(409).send({ error: "Trading is paused (kill-switch active)" });
      }

      const { symbol, interval, model, fallbackModel, binanceMode } = parsed.data;
      const job = await enqueueAnalysis(userId, symbol, interval, { model, fallbackModel, binanceMode });
      return reply.send({
        ok: true,
        queued: true,
        mode: "manual",
        symbol,
        interval,
        binanceMode: binanceMode ?? null,
        model: model ?? null,
        fallbackModel: fallbackModel ?? null,
        jobId: job.job.id,
        runId: job.runId,
        testnet: settings[0].testnet,
      });
    }
  );

  // Trigger an automatic analysis flow: Market Coin Analyser picks the coin, then TA + sentiment + super (+ execution)
  app.post(
    `${prefix}/analyze/auto`,
    { preHandler: [authenticate] },
    async (request, reply) => {
      const userId = (request.user as { sub: string }).sub;
      const parsed = AutoAnalyzeSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.status(400).send({ error: "Invalid input", details: parsed.error.flatten() });
      }

      const settings = (await query(
        "SELECT paused, testnet FROM user_settings WHERE user_id = $1",
        [userId]
      )) as any[];
      if (settings.length === 0) {
        return reply.status(400).send({ error: "Settings not configured" });
      }
      if (settings[0].paused) {
        return reply.status(409).send({ error: "Trading is paused (kill-switch active)" });
      }

      const { interval, model, fallbackModel, binanceMode } = parsed.data;
      const { job, runId } = await enqueueAutoAnalysis(userId, interval, { model, fallbackModel, binanceMode });
      return reply.send({
        ok: true,
        queued: true,
        mode: "auto",
        interval,
        binanceMode: binanceMode ?? null,
        model: model ?? null,
        fallbackModel: fallbackModel ?? null,
        jobId: job.id,
        runId,
        testnet: settings[0].testnet,
      });
    }
  );

  app.get(
    `${prefix}/decisions`,
    { preHandler: [authenticate] },
    async (request, reply) => {
      const userId = (request.user as { sub: string }).sub;
      const limit = limitFromQuery(request.query);
      const rows = (await query(
        `SELECT id, run_id, symbol, side, agent, confidence, reasoning, model, prompt,
                input_tokens, output_tokens, thought_tokens, total_tokens, cost_usd, latency_ms,
                executed, created_at
         FROM decision_traces
         WHERE user_id = $1
           AND NOT (
             run_id IS NULL
             AND agent = 'execution'
             AND (
               reasoning LIKE '[SPOT]%'
               OR reasoning LIKE '[FUTURES]%'
               OR reasoning LIKE '[MANUAL OVERRIDE]%'
               OR reasoning LIKE '[AUTO-DETECTED MANUAL CLOSE]%'
             )
           )
         ORDER BY created_at DESC LIMIT $2`,
        [userId, limit]
      )) as any[];
      return reply.send({
        decisions: rows.map((r) => ({
          id: r.id,
          runId: r.run_id ?? null,
          symbol: r.symbol,
          side: r.side,
          agent: r.agent,
          confidence: Number(r.confidence),
          reasoning: r.reasoning,
          model: r.model ?? null,
          prompt: r.prompt ?? null,
          inputTokens: r.input_tokens !== null ? Number(r.input_tokens) : null,
          outputTokens: r.output_tokens !== null ? Number(r.output_tokens) : null,
          thoughtTokens: r.thought_tokens !== null ? Number(r.thought_tokens) : null,
          totalTokens: r.total_tokens !== null ? Number(r.total_tokens) : null,
          costUsd: r.cost_usd !== null ? Number(r.cost_usd) : null,
          latencyMs: r.latency_ms !== null ? Number(r.latency_ms) : null,
          executed: r.executed,
          createdAt: r.created_at,
        })),
      });
    }
  );

  const RemoveDecisionSchema = z.object({
    runId: z.string().uuid().optional(),
    ids: z.array(z.string().uuid()).min(1).max(100).optional(),
  });

  app.post(
    `${prefix}/decisions/remove`,
    { preHandler: [authenticate] },
    async (request, reply) => {
      const userId = (request.user as { sub: string }).sub;
      const parsed = RemoveDecisionSchema.safeParse(request.body ?? {});
      if (!parsed.success || (!parsed.data.runId && !parsed.data.ids?.length)) {
        return reply.status(400).send({ ok: false, error: "Provide runId or ids to remove" });
      }
      if (parsed.data.runId) {
        await query("DELETE FROM decision_traces WHERE user_id = $1 AND run_id = $2", [
          userId,
          parsed.data.runId,
        ]);
      } else if (parsed.data.ids?.length) {
        await query("DELETE FROM decision_traces WHERE user_id = $1 AND id = ANY($2::uuid[])", [
          userId,
          parsed.data.ids,
        ]);
      }
      return reply.send({ ok: true });
    }
  );

  app.delete(
    `${prefix}/decisions`,
    { preHandler: [authenticate] },
    async (request, reply) => {
      const userId = (request.user as { sub: string }).sub;
      await query("DELETE FROM decision_traces WHERE user_id = $1", [userId]);
      return reply.send({ ok: true, message: "Decisions cleared" });
    }
  );

  app.get(
    `${prefix}/positions`,
    { preHandler: [authenticate] },
    async (request, reply) => {
      const userId = (request.user as { sub: string }).sub;
      const limit = limitFromQuery(request.query, 100);
      const q = request.query as { status?: string; market?: string } | undefined;
      const statusFilter = q?.status?.toLowerCase();
      const marketFilter = q?.market?.toUpperCase();

      const whereClauses = ["user_id = $1"];
      const params: any[] = [userId];
      if (statusFilter === "active") {
        whereClauses.push("status IN ('open', 'pending')");
      } else if (statusFilter === "history") {
        whereClauses.push("status IN ('closed', 'canceled')");
      }
      if (marketFilter === "SPOT" || marketFilter === "FUTURES") {
        params.push(marketFilter);
        whereClauses.push(`market = $${params.length}`);
      }
      params.push(limit);

      const rows = (await query(
        `SELECT id, market, symbol, side, entry_price, exit_price, quantity, leverage, margin_type,
                entry_order_id, entry_run_id, sl_price, tp_price, sl_placed, tp_placed,
                sl_order_id, tp_order_id, protection_error, sr_note, close_reason, exclude_from_pnl,
                status, pnl, opened_at, closed_at
         FROM positions WHERE ${whereClauses.join(" AND ")} ORDER BY opened_at DESC LIMIT $${params.length}`,
        params
      )) as any[];

      const hasOpenSpot = rows.some((r) => r.status === "open" && (r.market ?? "SPOT") === "SPOT");
      const hasOpenFutures = rows.some((r) => r.status === "open" && r.market === "FUTURES");
      const pendingRows = rows.filter((r) => r.status === "pending" && r.entry_order_id);

      let spotPrices: Map<string, number> | null = null;
      let futuresRisks: Map<string, any> | null = null;
      const pendingLiveOrders = new Map<string, { status: string; filledQty: number }>();

      if (hasOpenSpot || hasOpenFutures || pendingRows.length > 0) {
        try {
          const ctx = await loadAgentContext(userId);
          const [spotRes, futRes, ...pendingRes] = await Promise.allSettled([
            hasOpenSpot ? ctx.binance.spotTickerPrice() : Promise.resolve(null),
            hasOpenFutures ? ctx.binance.futuresPositionRisk() : Promise.resolve(null),
            ...pendingRows.map(async (r) => {
              const mkt = r.market === "FUTURES" ? "FUTURES" : "SPOT";
              const ord =
                mkt === "FUTURES"
                  ? await ctx.binance.futuresGetOrder(String(r.symbol), String(r.entry_order_id))
                  : await ctx.binance.spotGetOrder(String(r.symbol), String(r.entry_order_id));
              return {
                id: String(r.id),
                status: String(ord?.status ?? "NEW").toUpperCase(),
                filledQty: Number(ord?.executedQty ?? 0),
              };
            }),
          ]);
          if (spotRes.status === "fulfilled" && Array.isArray(spotRes.value)) {
            spotPrices = new Map();
            for (const item of spotRes.value) {
              const p = Number(item?.price);
              if (item?.symbol && Number.isFinite(p) && p > 0) {
                spotPrices.set(String(item.symbol), p);
              }
            }
          }
          if (futRes.status === "fulfilled" && Array.isArray(futRes.value)) {
            futuresRisks = new Map();
            for (const r of futRes.value) {
              if (r?.symbol && Math.abs(Number(r?.positionAmt ?? 0)) > 0) {
                futuresRisks.set(String(r.symbol), r);
              }
            }
          }
          for (const pr of pendingRes) {
            if (pr.status === "fulfilled" && pr.value?.id) {
              pendingLiveOrders.set(pr.value.id, {
                status: pr.value.status,
                filledQty: Number.isFinite(pr.value.filledQty) ? pr.value.filledQty : 0,
              });
            }
          }
        } catch {
          // Graceful fallback to DB values if Binance unavailable
        }
      }

      // DB fallback for pending orders if Binance call failed
      const missingPendingIds = pendingRows
        .filter((r) => !pendingLiveOrders.has(String(r.id)) && r.entry_order_id)
        .map((r) => String(r.entry_order_id));
      const dbOrdersMap = new Map<string, { status: string; filledQty: number }>();
      if (missingPendingIds.length > 0) {
        const ordRows = (await query(
          `SELECT exchange_order_id, status, filled_qty FROM orders WHERE user_id = $1 AND exchange_order_id = ANY($2::text[])`,
          [userId, missingPendingIds]
        )) as any[];
        for (const o of ordRows) {
          if (o.exchange_order_id) {
            dbOrdersMap.set(String(o.exchange_order_id), {
              status: String(o.status ?? "NEW"),
              filledQty: Number(o.filled_qty ?? 0),
            });
          }
        }
      }

      return reply.send({
        positions: rows.map((r) => {
          const market: "SPOT" | "FUTURES" = r.market === "FUTURES" ? "FUTURES" : "SPOT";
          const entryPrice = Number(r.entry_price);
          const exitPrice = r.exit_price !== null && r.exit_price !== undefined ? Number(r.exit_price) : null;
          const quantity = Number(r.quantity);
          const leverage = Number(r.leverage) || 1;
          let pnl = Number(r.pnl);
          let markPrice: number | null = exitPrice;
          let unrealizedPnl: number | null = null;
          let unrealizedPct: number | null = null;
          let pnlSource: "binance" | "db" = "db";

          if (r.status === "open") {
            if (market === "FUTURES" && futuresRisks?.has(r.symbol)) {
              const live = futuresRisks.get(r.symbol);
              const mp = Number(live?.markPrice);
              const up = Number(live?.unRealizedProfit);
              const liveEntry = Number(live?.entryPrice);
              const liveQty = Math.abs(Number(live?.positionAmt ?? quantity));
              if (Number.isFinite(mp) && mp > 0) markPrice = mp;
              if (Number.isFinite(up)) {
                unrealizedPnl = up;
                pnl = up;
                pnlSource = "binance";
                const notional = (Number.isFinite(liveEntry) && liveEntry > 0 ? liveEntry : entryPrice) * liveQty;
                const margin = leverage > 0 ? notional / leverage : notional;
                if (margin > 0) unrealizedPct = (up / margin) * 100;
              }
            } else if (market === "SPOT" && spotPrices?.has(r.symbol)) {
              const mp = spotPrices.get(r.symbol)!;
              markPrice = mp;
              unrealizedPnl = (mp - entryPrice) * quantity;
              pnl = unrealizedPnl;
              pnlSource = "binance";
              if (entryPrice > 0) {
                unrealizedPct = ((mp - entryPrice) / entryPrice) * 100;
              }
            }
          }

          const liveOrd =
            pendingLiveOrders.get(String(r.id)) ??
            (r.entry_order_id ? dbOrdersMap.get(String(r.entry_order_id)) : undefined);

          return {
            id: r.id,
            market,
            symbol: r.symbol,
            side: r.side,
            entryPrice,
            exitPrice,
            markPrice,
            quantity,
            leverage,
            marginType: r.margin_type ?? (market === "SPOT" ? "SPOT" : null),
            entryOrderId: r.entry_order_id ?? null,
            entryRunId: r.entry_run_id ?? null,
            exchangeOrderStatus: liveOrd?.status ?? null,
            filledQty: liveOrd?.filledQty ?? null,
            slPrice: r.sl_price !== null ? Number(r.sl_price) : null,
            tpPrice: r.tp_price !== null ? Number(r.tp_price) : null,
            slPlaced: Boolean(r.sl_placed),
            tpPlaced: Boolean(r.tp_placed),
            slOrderId: r.sl_order_id ?? null,
            tpOrderId: r.tp_order_id ?? null,
            protectionError: r.protection_error ?? null,
            srNote: r.sr_note ?? null,
            closeReason: r.close_reason ?? null,
            excludeFromPnl: Boolean(r.exclude_from_pnl),
            status: r.status,
            pnl,
            unrealizedPnl,
            unrealizedPct,
            pnlSource,
            openedAt: r.opened_at,
            closedAt: r.closed_at,
          };
        }),
      });
    }
  );

  // Force immediate Binance sync for pending LIMIT entries & open positions
  app.post(
    `${prefix}/positions/sync`,
    { preHandler: [authenticate] },
    async (request, reply) => {
      const userId = (request.user as { sub: string }).sub;
      const syncResult = await monitorPositionsForUser(userId);
      clearUserPnlCache(userId);
      return reply.send({ ok: true, ...syncResult });
    }
  );

  const ManualCloseSchema = z.object({
    reason: z.string().trim().max(240).optional(),
  });

  // Manual override close/cancel for an active open or pending entry (executes on Binance & tracks audit trail)
  app.post(
    `${prefix}/positions/:id/close`,
    { preHandler: [authenticate] },
    async (request, reply) => {
      const userId = (request.user as { sub: string }).sub;
      const { id } = request.params as { id: string };
      const parsed = ManualCloseSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.status(400).send({ ok: false, error: "Invalid manual close payload" });
      }
      const note = parsed.data.reason?.trim() || "";

      const existingRows = (await query(
        `SELECT * FROM positions WHERE id = $1 AND user_id = $2 LIMIT 1`,
        [id, userId]
      )) as any[];
      const existing = existingRows[0];
      if (!existing) {
        return reply.status(404).send({ ok: false, error: "Position not found" });
      }
      if (existing.status !== "open" && existing.status !== "pending") {
        return reply.status(409).send({
          ok: false,
          error: `Position is already ${existing.status}`,
        });
      }

      const market: "SPOT" | "FUTURES" = existing.market === "FUTURES" ? "FUTURES" : "SPOT";
      const symbol = String(existing.symbol).toUpperCase();
      const posSide: "LONG" | "SHORT" = existing.side === "SHORT" ? "SHORT" : "LONG";
      const entryPrice = Number(existing.entry_price) || 0;
      const posQty = Number(existing.quantity) || 0;
      const baseAsset = symbol.replace(/USDT$/, "");

      const ctx = await loadAgentContext(userId);
      const noteSuffix = note ? ` · Note: ${note}` : "";

      // Case 1: Cancel pending LIMIT entry on Binance
      if (existing.status === "pending") {
        if (existing.entry_order_id) {
          try {
            if (market === "FUTURES") {
              await ctx.binance.futuresCancelOrder(symbol, String(existing.entry_order_id));
            } else {
              await ctx.binance.spotCancelOrder(symbol, String(existing.entry_order_id));
            }
          } catch (err: any) {
            const msg = String(err?.message ?? "");
            // Proceed if Binance says order is already canceled/filled/unknown
            if (!/unknown order|does not exist|not found|-2011/i.test(msg)) {
              return reply.status(502).send({
                ok: false,
                error: `Failed to cancel Binance order: ${msg.slice(0, 180)}`,
              });
            }
          }
        }

        if (existing.entry_order_id) {
          await query(
            `UPDATE orders SET status = 'CANCELED' WHERE user_id = $1 AND exchange_order_id = $2`,
            [userId, String(existing.entry_order_id)]
          );
        }

        await query(
          `UPDATE positions
           SET status = 'canceled', close_reason = 'MANUAL_CANCEL', sl_placed = false, tp_placed = false,
               closed_at = NOW(),
               sr_note = CASE
                 WHEN $3::text <> '' THEN COALESCE(NULLIF(sr_note, '') || ' | ', '') || 'Manual cancel: ' || $3::text
                 ELSE sr_note
               END
           WHERE id = $1 AND user_id = $2`,
          [id, userId, note]
        );

        await query(
          `INSERT INTO decision_traces (user_id, run_id, symbol, side, agent, confidence, reasoning, executed)
           VALUES ($1, $2, $3, 'HOLD', 'execution', 1, $4, true)`,
          [
            userId,
            existing.entry_run_id ?? null,
            symbol,
            `[MANUAL OVERRIDE] Canceled pending ${market} ${posSide} LIMIT entry ${existing.entry_order_id ?? id}${noteSuffix}`,
          ]
        );

        void sendExpoPush(userId, {
          eventType: "MANUAL_CANCEL",
          title: `Manual Cancel · ${symbol}`,
          body: `Canceled pending ${market} ${posSide} LIMIT entry${noteSuffix}`,
          data: { positionId: id, market, symbol, closeReason: "MANUAL_CANCEL", note: note || null },
        });

        clearUserPnlCache(userId);
        return reply.send({
          ok: true,
          id,
          symbol,
          market,
          status: "canceled",
          closeReason: "MANUAL_CANCEL",
          exitPrice: null,
          pnl: 0,
          exchangeOrderId: existing.entry_order_id ?? null,
          note: note || null,
        });
      }

      // Case 2: Close OPEN position immediately via MARKET after canceling protection orders
      let exchangeOrderId: string | null = null;
      let exitPrice: number | null = null;
      let executedQty = posQty;
      let alreadyFlat = false;
      const closeOrderSide: "BUY" | "SELL" = posSide === "LONG" ? "SELL" : "BUY";

      try {
        if (market === "SPOT") {
          await ctx.binance.cancelAllSpotOpenOrders(symbol).catch(() => {});

          const [infoRes, accRes, tickerRes] = await Promise.all([
            ctx.binance.exchangeInfo(symbol).catch(() => null),
            ctx.binance.account().catch(() => null),
            ctx.binance.spotTickerPrice(symbol).catch(() => null),
          ]);

          const filters: any[] = (infoRes as any)?.symbols?.[0]?.filters || [];
          const lot =
            filters.find((f) => f.filterType === "LOT_SIZE") ||
            filters.find((f) => f.filterType === "MARKET_LOT_SIZE");
          const stepSize = String(lot?.stepSize ?? "0.00000001");
          const minQty = Number(lot?.minQty ?? 0);

          const balances: any[] = (accRes as any)?.balances || [];
          const assetRow = balances.find((b) => String(b.asset).toUpperCase() === baseAsset);
          const freeBase = Number(assetRow?.free ?? 0);
          const closeQtyRaw = Number.isFinite(freeBase) && freeBase > 0 ? Math.min(posQty, freeBase) : posQty;
          const qtyStr = roundDownToStep(closeQtyRaw, stepSize);
          const qtyNum = Number(qtyStr);

          const liveTickerPrice = Number((tickerRes as any)?.price ?? 0);
          if (!Number.isFinite(qtyNum) || qtyNum <= 0 || (minQty > 0 && qtyNum < minQty)) {
            alreadyFlat = true;
            exitPrice = liveTickerPrice > 0 ? liveTickerPrice : entryPrice;
          } else {
            const ord = await ctx.binance.placeOrder(symbol, "SELL", "MARKET", qtyStr);
            exchangeOrderId = ord?.orderId ? String(ord.orderId) : null;
            const filled = Number(ord?.executedQty ?? qtyNum);
            const cumQuote = Number(ord?.cummulativeQuoteQty ?? 0);
            executedQty = Number.isFinite(filled) && filled > 0 ? filled : qtyNum;
            exitPrice =
              cumQuote > 0 && executedQty > 0
                ? cumQuote / executedQty
                : liveTickerPrice > 0
                  ? liveTickerPrice
                  : entryPrice;
          }
        } else {
          // FUTURES (ISOLATED)
          await ctx.binance.futuresCancelAllOpenOrders(symbol).catch(() => {});

          const [modeRes, riskRes, infoRes] = await Promise.all([
            ctx.binance.futuresGetPositionMode().catch(() => ({ dualSidePosition: false })),
            ctx.binance.futuresPositionRisk(symbol).catch(() => []),
            ctx.binance.futuresExchangeInfo(symbol).catch(() => null),
          ]);
          const isHedge = Boolean((modeRes as any)?.dualSidePosition);
          const riskRows: any[] = Array.isArray(riskRes) ? riskRes : [];
          const match = isHedge
            ? riskRows.find(
                (r) =>
                  String(r?.symbol).toUpperCase() === symbol &&
                  String(r?.positionSide).toUpperCase() === posSide
              )
            : riskRows.find((r) => String(r?.symbol).toUpperCase() === symbol);

          const liveAmt = match ? Math.abs(Number(match.positionAmt ?? 0)) : 0;
          const liveMark = match ? Number(match.markPrice ?? 0) : 0;
          const filters: any[] = (infoRes as any)?.symbols?.[0]?.filters || [];
          const lot =
            filters.find((f) => f.filterType === "LOT_SIZE") ||
            filters.find((f) => f.filterType === "MARKET_LOT_SIZE");
          const stepSize = String(lot?.stepSize ?? "0.001");

          if (match && liveAmt <= 0) {
            alreadyFlat = true;
            exitPrice = liveMark > 0 ? liveMark : entryPrice;
          } else {
            const closeQtyRaw = liveAmt > 0 ? liveAmt : posQty;
            const qtyStr = roundDownToStep(closeQtyRaw, stepSize);
            const qtyNum = Number(qtyStr);
            if (!Number.isFinite(qtyNum) || qtyNum <= 0) {
              alreadyFlat = true;
              exitPrice = liveMark > 0 ? liveMark : entryPrice;
            } else {
              const ord = await ctx.binance.futuresPlaceOrder(symbol, closeOrderSide, "MARKET", qtyStr, {
                reduceOnly: !isHedge,
                positionSide: isHedge ? posSide : undefined,
              });
              exchangeOrderId = ord?.orderId ? String(ord.orderId) : null;
              const filled = Number(ord?.executedQty ?? qtyNum);
              const avgPx = Number(ord?.avgPrice ?? 0);
              const cumQuote = Number(ord?.cumQuote ?? 0);
              executedQty = Number.isFinite(filled) && filled > 0 ? filled : qtyNum;
              exitPrice =
                avgPx > 0
                  ? avgPx
                  : cumQuote > 0 && executedQty > 0
                    ? cumQuote / executedQty
                    : liveMark > 0
                      ? liveMark
                      : entryPrice;
            }
          }
        }
      } catch (err: any) {
        return reply.status(502).send({
          ok: false,
          error: `Binance manual close failed: ${String(err?.message ?? "unknown error").slice(0, 200)}`,
        });
      }

      const finalExit = exitPrice && Number.isFinite(exitPrice) && exitPrice > 0 ? exitPrice : entryPrice;
      const realizedPnl =
        posSide === "LONG"
          ? (finalExit - entryPrice) * executedQty
          : (entryPrice - finalExit) * executedQty;

      if (exchangeOrderId) {
        await query(
          `INSERT INTO orders (user_id, market, exchange_order_id, symbol, side, type, price, quantity, status, filled_qty)
           VALUES ($1, $2, $3, $4, $5, 'MARKET', $6, $7, 'FILLED', $7)`,
          [userId, market, exchangeOrderId, symbol, closeOrderSide, finalExit, executedQty]
        );
      }

      await query(
        `UPDATE positions
         SET status = 'closed', exit_price = $3, pnl = $4, close_reason = 'MANUAL_CLOSE',
             sl_placed = false, tp_placed = false, closed_at = NOW(),
             sr_note = CASE
               WHEN $5::text <> '' THEN COALESCE(NULLIF(sr_note, '') || ' | ', '') || 'Manual close: ' || $5::text
               ELSE sr_note
             END
         WHERE id = $1 AND user_id = $2`,
        [id, userId, finalExit, realizedPnl, note]
      );

      const pnlLabel = `${realizedPnl >= 0 ? "+" : ""}${realizedPnl.toFixed(4)} USDT`;
      await query(
        `INSERT INTO decision_traces (user_id, run_id, symbol, side, agent, confidence, reasoning, executed)
         VALUES ($1, $2, $3, $4, 'execution', 1, $5, true)`,
        [
          userId,
          existing.entry_run_id ?? null,
          symbol,
          closeOrderSide,
          `[MANUAL OVERRIDE] Closed ${market} ${posSide} @ ${finalExit.toFixed(6)} (${pnlLabel})${alreadyFlat ? " — exchange position was already flat" : ""}${exchangeOrderId ? ` [order ${exchangeOrderId}]` : ""}${noteSuffix}`,
        ]
      );

      void sendExpoPush(userId, {
        eventType: "MANUAL_CLOSE",
        title: `Manual Close · ${symbol}`,
        body: `${market} ${posSide} closed @ ${finalExit.toFixed(4)} (${pnlLabel})${noteSuffix}`,
        data: {
          positionId: id,
          market,
          symbol,
          closeReason: "MANUAL_CLOSE",
          exitPrice: finalExit,
          pnl: realizedPnl,
          exchangeOrderId,
          note: note || null,
        },
      });

      await checkAndEnforceDrawdownKill(userId, ctx).catch(() => {});
      clearUserPnlCache(userId);

      return reply.send({
        ok: true,
        id,
        symbol,
        market,
        status: "closed",
        closeReason: "MANUAL_CLOSE",
        exitPrice: finalExit,
        pnl: realizedPnl,
        alreadyFlat,
        exchangeOrderId,
        note: note || null,
      });
    }
  );

  const PatchPositionSchema = z.object({
    excludeFromPnl: z.boolean().optional(),
    status: z.enum(["closed", "canceled"]).optional(),
    exitPrice: z.number().positive().optional(),
    closeReason: z.enum(["TP_HIT", "SL_HIT", "MANUAL_CLOSE", "MANUAL_CANCEL", "CANCELED", "CLOSED"]).optional(),
  });

  app.patch(
    `${prefix}/positions/:id`,
    { preHandler: [authenticate] },
    async (request, reply) => {
      const userId = (request.user as { sub: string }).sub;
      const { id } = request.params as { id: string };
      const parsed = PatchPositionSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ ok: false, error: "Invalid position update payload" });
      }
      const existingRows = (await query(
        `SELECT * FROM positions WHERE id = $1 AND user_id = $2 LIMIT 1`,
        [id, userId]
      )) as any[];
      const existing = existingRows[0];
      if (!existing) {
        return reply.status(404).send({ ok: false, error: "Position not found" });
      }

      const data = parsed.data;
      const sets: string[] = [];
      const params: any[] = [id, userId];

      if (typeof data.excludeFromPnl === "boolean") {
        params.push(data.excludeFromPnl);
        sets.push(`exclude_from_pnl = $${params.length}`);
      }
      if (data.status) {
        params.push(data.status);
        sets.push(`status = $${params.length}`);
        sets.push(`closed_at = COALESCE(closed_at, NOW())`);
        const reason = data.closeReason ?? (data.status === "canceled" ? "CANCELED" : "MANUAL_CLOSE");
        params.push(reason);
        sets.push(`close_reason = $${params.length}`);
      } else if (data.closeReason) {
        params.push(data.closeReason);
        sets.push(`close_reason = $${params.length}`);
      }
      if (typeof data.exitPrice === "number") {
        params.push(data.exitPrice);
        sets.push(`exit_price = $${params.length}`);
      }

      if (sets.length > 0) {
        await query(
          `UPDATE positions SET ${sets.join(", ")} WHERE id = $1 AND user_id = $2`,
          params
        );
      }
      clearUserPnlCache(userId);
      return reply.send({ ok: true });
    }
  );

  // Add or edit manual TP / SL on a pending LIMIT entry (saved for fill) or open position (replaced live on Binance)
  const ManualSlTpSchema = z.object({
    slPrice: z.union([z.number().positive(), z.null()]).optional(),
    tpPrice: z.union([z.number().positive(), z.null()]).optional(),
  });

  app.post(
    `${prefix}/positions/:id/sl-tp`,
    { preHandler: [authenticate] },
    async (request, reply) => {
      const userId = (request.user as { sub: string }).sub;
      const { id } = request.params as { id: string };
      const parsed = ManualSlTpSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.status(400).send({
          ok: false,
          error: "Invalid TP/SL values. Provide positive numbers or null.",
        });
      }

      const rows = (await query(
        `SELECT id, market, symbol, side, status, entry_price, quantity, sl_price, tp_price, sr_note
         FROM positions
         WHERE id = $1 AND user_id = $2
         LIMIT 1`,
        [id, userId]
      )) as any[];
      if (rows.length === 0) {
        return reply.status(404).send({ ok: false, error: "Position not found" });
      }

      const pos = rows[0];
      const status = String(pos.status ?? "");
      if (status !== "pending" && status !== "open") {
        return reply.status(400).send({
          ok: false,
          error: `Cannot edit TP/SL on a ${status} position.`,
        });
      }

      const market = String(pos.market ?? "SPOT").toUpperCase() === "FUTURES" ? "FUTURES" : "SPOT";
      const symbol = String(pos.symbol ?? "").toUpperCase();
      const posSide: "LONG" | "SHORT" = String(pos.side ?? "LONG").toUpperCase() === "SHORT" ? "SHORT" : "LONG";
      const entryPrice = Number(pos.entry_price ?? 0);
      const quantity = Number(pos.quantity ?? 0);

      const nextSl =
        parsed.data.slPrice !== undefined
          ? parsed.data.slPrice
          : pos.sl_price !== null
            ? Number(pos.sl_price)
            : null;
      const nextTp =
        parsed.data.tpPrice !== undefined
          ? parsed.data.tpPrice
          : pos.tp_price !== null
            ? Number(pos.tp_price)
            : null;

      // Directional sanity checks relative to entry price
      if (entryPrice > 0) {
        if (nextSl !== null) {
          if (posSide === "LONG" && nextSl >= entryPrice) {
            return reply.status(400).send({
              ok: false,
              error: `For LONG, Stop Loss (${nextSl}) must be below entry (${entryPrice}).`,
            });
          }
          if (posSide === "SHORT" && nextSl <= entryPrice) {
            return reply.status(400).send({
              ok: false,
              error: `For SHORT, Stop Loss (${nextSl}) must be above entry (${entryPrice}).`,
            });
          }
        }
        if (nextTp !== null) {
          if (posSide === "LONG" && nextTp <= entryPrice) {
            return reply.status(400).send({
              ok: false,
              error: `For LONG, Take Profit (${nextTp}) must be above entry (${entryPrice}).`,
            });
          }
          if (posSide === "SHORT" && nextTp >= entryPrice) {
            return reply.status(400).send({
              ok: false,
              error: `For SHORT, Take Profit (${nextTp}) must be below entry (${entryPrice}).`,
            });
          }
        }
      }

      // Case 1: PENDING LIMIT entry — do NOT cancel the resting entry!
      // Save planned SL/TP in DB so monitor.ts attaches them immediately on fill.
      if (status === "pending") {
        await query(
          `UPDATE positions
           SET sl_price = $3,
               tp_price = $4,
               sl_placed = false,
               tp_placed = false,
               protection_error = NULL
           WHERE id = $1 AND user_id = $2`,
          [id, userId, nextSl, nextTp]
        );
        return reply.send({
          ok: true,
          mode: "planned",
          id,
          symbol,
          market,
          slPrice: nextSl,
          tpPrice: nextTp,
          slPlaced: false,
          tpPlaced: false,
          errors: [],
          note: "Saved planned SL/TP. Binance rejects reduce-only SL/TP before a LIMIT fills — they will be placed automatically once this order fills.",
        });
      }

      // Case 2: OPEN position — replace protection orders live on Binance
      const ctx = await loadAgentContext(userId);
      let stepSize = "0.00001";
      let tickSize = "0.01";
      let minQty = 0;
      let minNotional = 0;

      if (market === "SPOT") {
        const infoRes = (await ctx.binance.exchangeInfo(symbol).catch(() => null)) as any;
        const filters: any[] = infoRes?.symbols?.[0]?.filters || [];
        const lot = filters.find((f) => f.filterType === "LOT_SIZE");
        const priceF = filters.find((f) => f.filterType === "PRICE_FILTER");
        const notionalF = filters.find((f) => f.filterType === "NOTIONAL" || f.filterType === "MIN_NOTIONAL");
        if (lot?.stepSize) stepSize = String(lot.stepSize);
        if (lot?.minQty) minQty = Number(lot.minQty);
        if (priceF?.tickSize) tickSize = String(priceF.tickSize);
        if (notionalF?.minNotional) minNotional = Number(notionalF.minNotional);

        // Cancel existing open Spot protection orders before replacing with new manual levels
        await ctx.binance.cancelAllSpotOpenOrders(symbol).catch(() => {});
      } else {
        const infoRes = (await ctx.binance.futuresExchangeInfo(symbol).catch(() => null)) as any;
        const symInfo = (infoRes?.symbols || []).find((s: any) => s.symbol === symbol);
        const filters: any[] = symInfo?.filters || [];
        const lot = filters.find((f) => f.filterType === "LOT_SIZE");
        const priceF = filters.find((f) => f.filterType === "PRICE_FILTER");
        if (lot?.stepSize) stepSize = String(lot.stepSize);
        if (priceF?.tickSize) tickSize = String(priceF.tickSize);

        // Cancel existing Futures open/conditional algo protection orders before replacing
        await ctx.binance.futuresCancelAllOpenOrders(symbol).catch(() => {});
      }

      if (nextSl === null && nextTp === null) {
        await query(
          `UPDATE positions
           SET sl_price = NULL,
               tp_price = NULL,
               sl_placed = false,
               tp_placed = false,
               sl_order_id = NULL,
               tp_order_id = NULL,
               protection_error = NULL
           WHERE id = $1 AND user_id = $2`,
          [id, userId]
        );
        return reply.send({
          ok: true,
          mode: "live",
          id,
          symbol,
          market,
          slPrice: null,
          tpPrice: null,
          slPlaced: false,
          tpPlaced: false,
          errors: [],
          note: "Cleared existing SL/TP orders on Binance.",
        });
      }

      const prot =
        market === "SPOT"
          ? await placeSpotProtection({
              binance: ctx.binance,
              symbol,
              targetQty: quantity,
              slPrice: nextSl,
              tpPrice: nextTp,
              stepSize,
              tickSize,
              minQty,
              minNotional,
            })
          : await placeFuturesProtection({
              binance: ctx.binance,
              symbol,
              posSide,
              filledQty: quantity,
              slPrice: nextSl,
              tpPrice: nextTp,
              stepSize,
              tickSize,
            });

      const errText = prot.errors.length > 0 ? prot.errors.join("; ").slice(0, 400) : null;
      await query(
        `UPDATE positions
         SET sl_price = $3,
             tp_price = $4,
             sl_placed = $5,
             tp_placed = $6,
             sl_order_id = $7,
             tp_order_id = $8,
             protection_error = $9
         WHERE id = $1 AND user_id = $2`,
        [id, userId, nextSl, nextTp, prot.slPlaced, prot.tpPlaced, prot.slOrderId, prot.tpOrderId, errText]
      );

      clearUserPnlCache(userId);
      return reply.send({
        ok: true,
        mode: "live",
        id,
        symbol,
        market,
        slPrice: nextSl,
        tpPrice: nextTp,
        slPlaced: prot.slPlaced,
        tpPlaced: prot.tpPlaced,
        errors: prot.errors,
        note: prot.errors.length > 0
          ? `Saved, with warning: ${prot.errors.join("; ")}`
          : `Updated SL/TP live on Binance (${market}).`,
      });
    }
  );

  app.get(
    `${prefix}/orders`,
    { preHandler: [authenticate] },
    async (request, reply) => {
      const userId = (request.user as { sub: string }).sub;
      const limit = limitFromQuery(request.query);
      const rows = (await query(
        `SELECT id, market, exchange_order_id, symbol, side, type, price, quantity, status, filled_qty, created_at
         FROM orders WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2`,
        [userId, limit]
      )) as any[];
      return reply.send({
        orders: rows.map((r) => ({
          id: r.id,
          market: r.market ?? "SPOT",
          exchangeOrderId: r.exchange_order_id,
          symbol: r.symbol,
          side: r.side,
          type: r.type,
          price: r.price !== null ? Number(r.price) : null,
          quantity: Number(r.quantity),
          status: r.status,
          filledQty: Number(r.filled_qty),
          createdAt: r.created_at,
        })),
      });
    }
  );

  app.get(
    `${prefix}/reports`,
    { preHandler: [authenticate] },
    async (request, reply) => {
      const userId = (request.user as { sub: string }).sub;
      const limit = limitFromQuery(request.query, 20);
      const rows = (await query(
        `SELECT id, period_start, period_end, balance, pnl_4h, open_positions, watchlist, created_at
         FROM reports WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2`,
        [userId, limit]
      )) as any[];
      return reply.send({
        reports: rows.map((r) => ({
          id: r.id,
          periodStart: r.period_start,
          periodEnd: r.period_end,
          balance: Number(r.balance),
          pnl4h: Number(r.pnl_4h),
          openPositions: Number(r.open_positions),
          watchlist: r.watchlist,
          createdAt: r.created_at,
        })),
      });
    }
  );
}
