import { FastifyInstance } from "fastify";
import { z } from "zod";
import { authenticate } from "../../middleware/auth";
import { query } from "../../db/client";
import { enqueueAnalysis, enqueueAutoAnalysis } from "../../bull/queues";
import { loadAgentContext } from "../../agents/context";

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
         FROM decision_traces WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2`,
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
      const limit = limitFromQuery(request.query);
      const rows = (await query(
        `SELECT id, market, symbol, side, entry_price, quantity, leverage, margin_type, entry_order_id,
                sl_price, tp_price, sl_placed, tp_placed, sl_order_id, tp_order_id, protection_error, sr_note,
                status, pnl, opened_at, closed_at
         FROM positions WHERE user_id = $1 ORDER BY opened_at DESC LIMIT $2`,
        [userId, limit]
      )) as any[];

      const hasOpenSpot = rows.some((r) => r.status === "open" && (r.market ?? "SPOT") === "SPOT");
      const hasOpenFutures = rows.some((r) => r.status === "open" && r.market === "FUTURES");

      let spotPrices: Map<string, number> | null = null;
      let futuresRisks: Map<string, any> | null = null;

      if (hasOpenSpot || hasOpenFutures) {
        try {
          const ctx = await loadAgentContext(userId);
          const [spotRes, futRes] = await Promise.allSettled([
            hasOpenSpot ? ctx.binance.spotTickerPrice() : Promise.resolve(null),
            hasOpenFutures ? ctx.binance.futuresPositionRisk() : Promise.resolve(null),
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
        } catch {
          // Graceful fallback to DB values if Binance unavailable
        }
      }

      return reply.send({
        positions: rows.map((r) => {
          const market: "SPOT" | "FUTURES" = r.market === "FUTURES" ? "FUTURES" : "SPOT";
          const entryPrice = Number(r.entry_price);
          const quantity = Number(r.quantity);
          const leverage = Number(r.leverage) || 1;
          let pnl = Number(r.pnl);
          let markPrice: number | null = null;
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

          return {
            id: r.id,
            market,
            symbol: r.symbol,
            side: r.side,
            entryPrice,
            markPrice,
            quantity,
            leverage,
            marginType: r.margin_type ?? (market === "SPOT" ? "SPOT" : null),
            entryOrderId: r.entry_order_id ?? null,
            slPrice: r.sl_price !== null ? Number(r.sl_price) : null,
            tpPrice: r.tp_price !== null ? Number(r.tp_price) : null,
            slPlaced: Boolean(r.sl_placed),
            tpPlaced: Boolean(r.tp_placed),
            slOrderId: r.sl_order_id ?? null,
            tpOrderId: r.tp_order_id ?? null,
            protectionError: r.protection_error ?? null,
            srNote: r.sr_note ?? null,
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
