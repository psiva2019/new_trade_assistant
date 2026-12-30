import { FastifyInstance } from "fastify";
import { BinanceClient } from "../../binance/client";
import { authenticate } from "../../middleware/auth";

function modeFromQuery(query: unknown): { testnet: boolean; label: "testnet" | "live" } {
  const mode = (query as { mode?: string } | undefined)?.mode?.toLowerCase();
  const testnet = mode !== "live";
  return { testnet, label: testnet ? "testnet" : "live" };
}

export function binanceRoutes(app: FastifyInstance, prefix = "") {
  // Public: connectivity check + server time
  app.get(`${prefix}/binance/ping`, async (request, reply) => {
    const { testnet, label } = modeFromQuery(request.query);
    const client = BinanceClient.fromEnv(testnet);
    try {
      const time = await client.serverTime();
      return reply.send({ ok: true, mode: label, serverTime: time.serverTime, testnet });
    } catch (err: any) {
      return reply.status(502).send({ ok: false, mode: label, error: err.message });
    }
  });

  // Public: market data (no credentials needed)
  app.get(`${prefix}/binance/klines/:symbol`, async (request, reply) => {
    const { symbol } = request.params as { symbol: string };
    const { testnet, label } = modeFromQuery(request.query);
    const q = request.query as { interval?: string; limit?: string };
    const client = BinanceClient.fromEnv(testnet);
    try {
      const raw = await client.klines(symbol.toUpperCase(), q.interval || "1h", Number(q.limit) || 10);
      const klines = raw.map((k) => ({
        openTime: k[0],
        open: k[1],
        high: k[2],
        low: k[3],
        close: k[4],
        volume: k[5],
        closeTime: k[6],
      }));
      return reply.send({ ok: true, mode: label, symbol: symbol.toUpperCase(), klines });
    } catch (err: any) {
      return reply.status(502).send({ ok: false, mode: label, error: err.message });
    }
  });

  // Authenticated: account info (balances etc.)
  app.get(
    `${prefix}/binance/account`,
    { preHandler: [authenticate] },
    async (request, reply) => {
      const { testnet, label } = modeFromQuery(request.query);
      const client = BinanceClient.fromEnv(testnet);
      try {
        const acc = await client.account();
        const balances = (acc.balances || [])
          .filter((b: any) => Number(b.free) > 0 || Number(b.locked) > 0)
          .map((b: any) => ({ asset: b.asset, free: b.free, locked: b.locked }));
        return reply.send({
          ok: true,
          mode: label,
          accountType: acc.accountType,
          canTrade: acc.canTrade,
          canWithdraw: acc.canWithdraw,
          balances,
        });
      } catch (err: any) {
        return reply.status(502).send({ ok: false, mode: label, error: err.message });
      }
    }
  );
}
