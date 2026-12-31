import { FastifyInstance } from "fastify";
import { z } from "zod";
import { authenticate } from "../../middleware/auth";
import { query } from "../../db/client";
import { enqueueAnalysis } from "../../bull/queues";

const AnalyzeSchema = z.object({
  symbol: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9]{5,20}$/, "Invalid symbol (e.g. BTCUSDT)"),
  interval: z.enum(["1m", "5m", "15m", "30m", "1h", "2h", "4h", "1d"]).default("1h"),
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

      const { symbol, interval } = parsed.data;
      const job = await enqueueAnalysis(userId, symbol, interval);
      return reply.send({
        ok: true,
        queued: true,
        symbol,
        interval,
        jobId: job.job.id,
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
        `SELECT id, symbol, side, agent, confidence, reasoning, executed, created_at
         FROM decision_traces WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2`,
        [userId, limit]
      )) as any[];
      return reply.send({
        decisions: rows.map((r) => ({
          id: r.id,
          symbol: r.symbol,
          side: r.side,
          agent: r.agent,
          confidence: Number(r.confidence),
          reasoning: r.reasoning,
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
        `SELECT id, symbol, side, entry_price, quantity, leverage, sl_price, tp_price, status, pnl, opened_at, closed_at
         FROM positions WHERE user_id = $1 ORDER BY opened_at DESC LIMIT $2`,
        [userId, limit]
      )) as any[];
      return reply.send({
        positions: rows.map((r) => ({
          id: r.id,
          symbol: r.symbol,
          side: r.side,
          entryPrice: Number(r.entry_price),
          quantity: Number(r.quantity),
          leverage: Number(r.leverage),
          slPrice: r.sl_price !== null ? Number(r.sl_price) : null,
          tpPrice: r.tp_price !== null ? Number(r.tp_price) : null,
          status: r.status,
          pnl: Number(r.pnl),
          openedAt: r.opened_at,
          closedAt: r.closed_at,
        })),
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
        `SELECT id, exchange_order_id, symbol, side, type, price, quantity, status, filled_qty, created_at
         FROM orders WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2`,
        [userId, limit]
      )) as any[];
      return reply.send({
        orders: rows.map((r) => ({
          id: r.id,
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
