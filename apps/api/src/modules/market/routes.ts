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

  // Live high-impact crypto news (Google News RSS, scored & cached 60s in memory)
  let newsCache: { fetchedAt: number; items: any[] } | null = null;
  const NEWS_CACHE_MS = 60_000;
  const HIGH_IMPACT_TERMS: Array<{ term: string; weight: number; tag: string }> = [
    { term: "fomc", weight: 4, tag: "MACRO" },
    { term: "federal reserve", weight: 4, tag: "MACRO" },
    { term: "fed ", weight: 3, tag: "MACRO" },
    { term: "cpi", weight: 4, tag: "MACRO" },
    { term: "inflation", weight: 3, tag: "MACRO" },
    { term: "interest rate", weight: 4, tag: "MACRO" },
    { term: "rate cut", weight: 4, tag: "MACRO" },
    { term: "rate hike", weight: 4, tag: "MACRO" },
    { term: "tariff", weight: 3, tag: "MACRO" },
    { term: "etf", weight: 3, tag: "ETF" },
    { term: "sec ", weight: 3, tag: "REG" },
    { term: "regulation", weight: 2, tag: "REG" },
    { term: "ban", weight: 3, tag: "REG" },
    { term: "lawsuit", weight: 3, tag: "REG" },
    { term: "approval", weight: 3, tag: "ETF" },
    { term: "hack", weight: 4, tag: "ALERT" },
    { term: "exploit", weight: 4, tag: "ALERT" },
    { term: "liquidation", weight: 3, tag: "VOLATILITY" },
    { term: "crash", weight: 3, tag: "VOLATILITY" },
    { term: "surge", weight: 2, tag: "MOMENTUM" },
    { term: "rally", weight: 2, tag: "MOMENTUM" },
    { term: "plunge", weight: 3, tag: "VOLATILITY" },
    { term: "dump", weight: 2, tag: "VOLATILITY" },
    { term: "outflow", weight: 3, tag: "FLOW" },
    { term: "inflow", weight: 3, tag: "FLOW" },
    { term: "blackrock", weight: 3, tag: "INST" },
    { term: "binance", weight: 2, tag: "EXCHANGE" },
    { term: "halving", weight: 3, tag: "CYCLE" },
    { term: "all-time high", weight: 3, tag: "MOMENTUM" },
    { term: "whale", weight: 2, tag: "FLOW" },
  ];

  function decodeXml(str: string): string {
    return str
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .trim();
  }

  app.get(`${prefix}/market/high-impact-news`, async (_request, reply) => {
    const now = Date.now();
    if (newsCache && now - newsCache.fetchedAt < NEWS_CACHE_MS) {
      return reply.send({
        ok: true,
        cached: true,
        fetchedAt: new Date(newsCache.fetchedAt).toISOString(),
        items: newsCache.items,
      });
    }

    const queries = [
      "https://news.google.com/rss/search?q=bitcoin+OR+ethereum+OR+crypto+ETF+OR+SEC+OR+FOMC&hl=en-US&gl=US&ceid=US:en",
      "https://news.google.com/rss/search?q=cryptocurrency+market+news+today&hl=en-US&gl=US&ceid=US:en",
    ];

    const seen = new Set<string>();
    const parsed: any[] = [];

    for (const feedUrl of queries) {
      try {
        const res = await fetch(feedUrl, { signal: AbortSignal.timeout(7000) });
        if (!res.ok) continue;
        const xml = await res.text();
        const itemRegex = /<item>([\s\S]*?)<\/item>/g;
        let match;
        while ((match = itemRegex.exec(xml)) && parsed.length < 30) {
          const block = match[1];
          const titleRaw = block.match(/<title>([\s\S]*?)<\/title>/)?.[1];
          const sourceRaw = block.match(/<source[^>]*>([\s\S]*?)<\/source>/)?.[1];
          const pubRaw = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1];
          const linkRaw = block.match(/<link>([\s\S]*?)<\/link>/)?.[1];
          if (!titleRaw) continue;
          const title = decodeXml(titleRaw);
          const normKey = title.toLowerCase().slice(0, 64);
          if (seen.has(normKey)) continue;
          seen.add(normKey);

          const lower = title.toLowerCase();
          let score = 0;
          const tags = new Set<string>();
          for (const rule of HIGH_IMPACT_TERMS) {
            if (lower.includes(rule.term)) {
              score += rule.weight;
              tags.add(rule.tag);
            }
          }
          const publishedMs = pubRaw ? new Date(pubRaw.trim()).getTime() : now;
          const safePubIso = Number.isFinite(publishedMs) ? new Date(publishedMs).toISOString() : new Date(now).toISOString();

          parsed.push({
            id: `hin-${parsed.length}-${Math.abs(normKey.length)}`,
            title,
            source: sourceRaw ? decodeXml(sourceRaw) : "Crypto News",
            url: linkRaw ? decodeXml(linkRaw) : "",
            publishedAt: safePubIso,
            publishedMs: Number.isFinite(publishedMs) ? publishedMs : 0,
            score,
            impact: score >= 3 ? "HIGH" : score >= 1 ? "MEDIUM" : "INFO",
            tags: Array.from(tags).slice(0, 2),
          });
        }
      } catch {
        continue;
      }
    }

    parsed.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return b.publishedMs - a.publishedMs;
    });

    const topItems = parsed.slice(0, 12).map(({ publishedMs: _ms, ...rest }) => rest);
    newsCache = { fetchedAt: now, items: topItems };
    return reply.send({
      ok: true,
      cached: false,
      fetchedAt: new Date(now).toISOString(),
      items: topItems,
    });
  });
}
