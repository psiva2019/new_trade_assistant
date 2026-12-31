import { FastifyInstance } from "fastify";
import { authenticate } from "../../middleware/auth";
import { query } from "../../db/client";

const COINGECKO = "https://api.coingecko.com/api/v3";

async function fetchJson(url: string) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Upstream ${res.status}`);
  return res.json();
}

export function marketRoutes(app: FastifyInstance, prefix = "") {
  // Top 25 coins by market cap with 24h change (for heat map)
  app.get(`${prefix}/market/coins`, async (_request, reply) => {
    try {
      const data = await fetchJson(
        `${COINGECKO}/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=25&page=1&sparkline=false&price_change_percentage=24h`
      );
      const coins = (data as any[]).map((c) => ({
        id: c.id,
        symbol: c.symbol.toUpperCase(),
        name: c.name,
        image: c.image,
        currentPrice: c.current_price,
        priceChange24h: c.price_change_percentage_24h ?? 0,
        marketCap: c.market_cap,
        volume: c.total_volume,
      }));
      return reply.send({ ok: true, coins });
    } catch (err: any) {
      return reply.status(502).send({ ok: false, error: err.message });
    }
  });

  // Generic crypto news (public, no key)
  app.get(`${prefix}/market/news`, async (_request, reply) => {
    try {
      const data = await fetchJson(
        `${COINGECKO}/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=10&page=1&sparkline=false`
      );
      const news = (data as any[]).map((c, i) => ({
        id: `news-${i}`,
        title: `${c.name} market update`,
        summary: `${c.symbol.toUpperCase()} trading at $${c.current_price} with ${(c.price_change_percentage_24h ?? 0).toFixed(2)}% 24h change.`,
        source: "CoinGecko",
        url: `https://www.coingecko.com/en/coins/${c.id}`,
        publishedAt: new Date().toISOString(),
        image: c.image,
        symbol: c.symbol.toUpperCase(),
      }));
      return reply.send({ ok: true, news });
    } catch (err: any) {
      return reply.status(502).send({ ok: false, error: err.message });
    }
  });

  // Agent performance / traces summary for the agents tab
  app.get(
    `${prefix}/agents/performance`,
    { preHandler: [authenticate] },
    async (request, reply) => {
      const userId = (request.user as { sub: string }).sub;
      const rows = (await query(
        `SELECT agent, symbol, side, confidence, model, input_tokens, output_tokens,
                thought_tokens, total_tokens, cost_usd, latency_ms, executed, created_at
         FROM decision_traces WHERE user_id = $1 ORDER BY created_at DESC LIMIT 200`,
        [userId]
      )) as any[];

      const byAgent: Record<
        string,
        {
          total: number;
          executed: number;
          avgConf: number;
          totalTokens: number;
          totalInputTokens: number;
          totalOutputTokens: number;
          totalThoughtTokens: number;
          totalCostUsd: number;
          avgLatencyMs: number;
          latencyCount: number;
        }
      > = {};

      let grandTokens = 0;
      let grandInputTokens = 0;
      let grandOutputTokens = 0;
      let grandThoughtTokens = 0;
      let grandCostUsd = 0;

      for (const r of rows) {
        if (!byAgent[r.agent]) {
          byAgent[r.agent] = {
            total: 0,
            executed: 0,
            avgConf: 0,
            totalTokens: 0,
            totalInputTokens: 0,
            totalOutputTokens: 0,
            totalThoughtTokens: 0,
            totalCostUsd: 0,
            avgLatencyMs: 0,
            latencyCount: 0,
          };
        }
        const a = byAgent[r.agent];
        a.total += 1;
        if (r.executed) a.executed += 1;
        a.avgConf += Number(r.confidence);
        const inTok = r.input_tokens !== null ? Number(r.input_tokens) : 0;
        const outTok = r.output_tokens !== null ? Number(r.output_tokens) : 0;
        const thinkTok = r.thought_tokens !== null ? Number(r.thought_tokens) : 0;
        const totTok = r.total_tokens !== null ? Number(r.total_tokens) : 0;
        const cost = r.cost_usd !== null ? Number(r.cost_usd) : 0;
        a.totalInputTokens += inTok;
        a.totalOutputTokens += outTok;
        a.totalThoughtTokens += thinkTok;
        a.totalTokens += totTok;
        a.totalCostUsd += cost;
        grandInputTokens += inTok;
        grandOutputTokens += outTok;
        grandThoughtTokens += thinkTok;
        grandTokens += totTok;
        grandCostUsd += cost;
        if (r.latency_ms !== null) {
          a.avgLatencyMs += Number(r.latency_ms);
          a.latencyCount += 1;
        }
      }
      for (const a of Object.values(byAgent)) {
        a.avgConf = a.total ? a.avgConf / a.total : 0;
        a.avgLatencyMs = a.latencyCount ? Math.round(a.avgLatencyMs / a.latencyCount) : 0;
      }

      const timeline = rows.map((r) => ({
        agent: r.agent,
        symbol: r.symbol,
        side: r.side,
        confidence: Number(r.confidence),
        model: r.model ?? null,
        totalTokens: r.total_tokens !== null ? Number(r.total_tokens) : null,
        costUsd: r.cost_usd !== null ? Number(r.cost_usd) : null,
        latencyMs: r.latency_ms !== null ? Number(r.latency_ms) : null,
        executed: r.executed,
        createdAt: r.created_at,
      }));

      return reply.send({
        ok: true,
        totals: {
          totalTokens: grandTokens,
          totalInputTokens: grandInputTokens,
          totalOutputTokens: grandOutputTokens,
          totalThoughtTokens: grandThoughtTokens,
          totalCostUsd: grandCostUsd,
        },
        byAgent,
        timeline,
      });
    }
  );
}
