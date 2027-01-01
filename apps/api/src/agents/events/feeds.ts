import { query } from "../../db/client";
import { extractUsdtSymbolsFromText } from "./logic";

interface FeedCandidate {
  externalKey: string;
  title: string;
  category: "LISTING" | "DELISTING" | "REGULATORY" | "HACK" | "MACRO" | "CUSTOM";
  impact: "HIGH" | "MEDIUM";
  source: "rss" | "binance";
  symbols: string[];
  notes: string;
  startAtIso: string;
  preBufferMins: number;
  postWindowMins: number;
}

const RSS_QUERIES: Array<{ q: string; category: FeedCandidate["category"]; label: string }> = [
  { q: "Binance listing OR Binance delisting crypto", category: "LISTING", label: "Listing/Delisting" },
  { q: "SEC crypto ETF OR Bitcoin ETF approval", category: "REGULATORY", label: "Regulatory/ETF" },
  { q: "crypto hack exploit stablecoin depeg", category: "HACK", label: "Hack/Depeg" },
  { q: "emergency Federal Reserve rate decision crypto", category: "MACRO", label: "Emergency Macro" },
];

const HIGH_IMPACT_RSS_REGEX =
  /\b(list(?:s|ing)?|delist(?:s|ing)?|hack(?:ed)?|exploit|depeg|insolven|bankrupt|emergency rate|sec (?:approv|su|lawsuit|reject)|etf (?:approv|reject|inflow|outflow))\b/i;

function decodeXml(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

async function fetchGoogleNewsCandidates(nowMs: number): Promise<FeedCandidate[]> {
  const results: FeedCandidate[] = [];
  const maxAgeMs = 30 * 60_000;

  for (const rq of RSS_QUERIES) {
    try {
      const url = `https://news.google.com/rss/search?q=${encodeURIComponent(rq.q)}&hl=en-US&gl=US&ceid=US:en`;
      const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (!res.ok) continue;
      const xml = await res.text();
      const itemRegex = /<item>([\s\S]*?)<\/item>/g;
      let match: RegExpExecArray | null;
      let seen = 0;
      while ((match = itemRegex.exec(xml)) !== null && seen < 5) {
        seen++;
        const block = match[1];
        const titleMatch = block.match(/<title>([\s\S]*?)<\/title>/);
        const dateMatch = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/);
        const sourceMatch = block.match(/<source[^>]*>([\s\S]*?)<\/source>/);
        if (!titleMatch) continue;
        const title = decodeXml(titleMatch[1]);
        if (!HIGH_IMPACT_RSS_REGEX.test(title)) continue;

        const pubMs = dateMatch ? Date.parse(dateMatch[1].trim()) : NaN;
        if (!Number.isFinite(pubMs) || nowMs - pubMs > maxAgeMs || pubMs - nowMs > 5 * 60_000) continue;

        const symbols = extractUsdtSymbolsFromText(title);
        const category: FeedCandidate["category"] = /delist/i.test(title) ? "DELISTING" : rq.category;
        // 60-minute category bucket prevents one developing rumor from spawning duplicate alert events
        const hourBucket = Math.floor(pubMs / (60 * 60_000));
        results.push({
          externalKey: `rss:${category.toLowerCase()}:${hourBucket}`,
          title: title.slice(0, 140),
          category,
          impact: "HIGH",
          source: "rss",
          symbols: symbols.length > 0 ? symbols : ["BTCUSDT", "ETHUSDT", "SOLUSDT"],
          notes: `Breaking news (${sourceMatch ? decodeXml(sourceMatch[1]) : rq.label}) — RSS alert & auto-pause only (does not auto-trade).`,
          startAtIso: new Date(pubMs).toISOString(),
          preBufferMins: 0,
          postWindowMins: 20,
        });
      }
    } catch {
      // Ignore transient network errors
    }
  }
  return results;
}

async function fetchBinanceAnnouncements(nowMs: number): Promise<FeedCandidate[]> {
  const results: FeedCandidate[] = [];
  const maxAgeMs = 45 * 60_000;
  const catalogs: Array<{ id: number; category: "LISTING" | "DELISTING" }> = [
    { id: 48, category: "LISTING" },
    { id: 161, category: "DELISTING" },
  ];

  for (const cat of catalogs) {
    try {
      const url = `https://www.binance.com/bapi/composite/v1/public/cms/article/list/query?type=1&catalogId=${cat.id}&pageNo=1&pageSize=10`;
      const res = await fetch(url, {
        headers: { "User-Agent": "Mozilla/5.0" },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) continue;
      const json = (await res.json()) as any;
      const articles: any[] = json?.data?.catalogs?.[0]?.articles ?? [];
      for (const art of articles) {
        const title = String(art?.title ?? "").trim();
        const code = String(art?.code ?? art?.id ?? "").trim();
        const relMs = Number(art?.releaseDate ?? 0);
        if (!title || !code || !Number.isFinite(relMs) || relMs <= 0) continue;
        if (nowMs - relMs > maxAgeMs) continue;

        const symbols = extractUsdtSymbolsFromText(title);
        if (symbols.length === 0) continue;

        results.push({
          externalKey: `binance:${code}`,
          title: `[Binance] ${title}`.slice(0, 140),
          category: cat.category,
          impact: "HIGH",
          source: "binance",
          symbols,
          notes: "Official Binance listing/delisting announcement.",
          startAtIso: new Date(relMs).toISOString(),
          preBufferMins: 0,
          postWindowMins: 20,
        });
      }
    } catch {
      // Fail silently if Binance CMS is unreachable or blocked from VPS region
    }
  }
  return results;
}

export async function pollEventFeeds(nowMs = Date.now()): Promise<{ inserted: number; checked: number }> {
  const [rss, binance] = await Promise.all([
    fetchGoogleNewsCandidates(nowMs),
    fetchBinanceAnnouncements(nowMs),
  ]);
  const all = [...binance, ...rss];
  let inserted = 0;

  for (const ev of all) {
    const rows = (await query(
      `INSERT INTO market_events
         (user_id, title, category, impact, source, external_key, symbols, notes, start_at, pre_buffer_mins, post_window_mins, enabled)
       VALUES (NULL, $1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, true)
       ON CONFLICT (external_key) DO NOTHING
       RETURNING id`,
      [
        ev.title,
        ev.category,
        ev.impact,
        ev.source,
        ev.externalKey,
        JSON.stringify(ev.symbols),
        ev.notes,
        ev.startAtIso,
        ev.preBufferMins,
        ev.postWindowMins,
      ]
    )) as any[];
    if (rows.length > 0) inserted++;
  }

  return { inserted, checked: all.length };
}
