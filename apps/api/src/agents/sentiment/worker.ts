import { Worker, Job } from "bullmq";
import { query } from "../../db/client";
import { loadAgentContext } from "../context";
import { aiVote, hold, AgentVote } from "../ai";
import { getWorkerConnection } from "../../bull/queues";

interface SentimentJobData {
  userId: string;
  symbol?: string;
  interval?: string;
  runId?: string;
  model?: string;
  fallbackModel?: string;
}

interface NewsItem {
  title: string;
  source?: string;
  publishedAt?: string;
  url?: string;
}

interface SentimentResult extends AgentVote {
  agent: "sentiment";
  fearGreed?: { value: number; classification: string };
  news?: NewsItem[];
}

async function fetchFearGreed(): Promise<{ value: number; classification: string } | null> {
  try {
    const res = await fetch("https://api.alternative.me/fng/?limit=1", {
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as any;
    const item = json?.data?.[0];
    const value = Number(item?.value);
    if (!Number.isFinite(value)) return null;
    return { value, classification: String(item?.value_classification ?? "Unknown") };
  } catch {
    return null;
  }
}

async function fetchCoinNews(symbol: string): Promise<NewsItem[]> {
  const coinName = symbol.replace("USDT", "").replace("USDC", "").replace("BUSD", "");
  const queries = [
    `https://news.google.com/rss/search?q=${encodeURIComponent(coinName + " cryptocurrency")}&hl=en-US&gl=US&ceid=US:en`,
    `https://news.google.com/rss/search?q=${encodeURIComponent(coinName + " crypto")}&hl=en-US&gl=US&ceid=US:en`,
  ];

  for (const url of queries) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
      if (!res.ok) continue;
      const text = await res.text();
      const items: NewsItem[] = [];
      const itemRegex = /<item>([\s\S]*?)<\/item>/g;
      let match;
      while ((match = itemRegex.exec(text)) && items.length < 5) {
        const itemBlock = match[1];
        const titleMatch = itemBlock.match(/<title>([\s\S]*?)<\/title>/);
        const sourceMatch = itemBlock.match(/<source[^>]*>([\s\S]*?)<\/source>/);
        const dateMatch = itemBlock.match(/<pubDate>([\s\S]*?)<\/pubDate>/);
        const linkMatch = itemBlock.match(/<link>([\s\S]*?)<\/link>/);
        if (titleMatch) {
          items.push({
            title: titleMatch[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").trim(),
            source: sourceMatch?.[1]?.trim(),
            publishedAt: dateMatch?.[1]?.trim(),
            url: linkMatch?.[1]?.trim(),
          });
        }
      }
      if (items.length > 0) return items;
    } catch {
      continue;
    }
  }
  return [];
}

function formatNewsForPrompt(news: NewsItem[]): string {
  if (news.length === 0) return "No recent news found.";
  return news
    .map((n, i) => `${i + 1}. ${n.title}${n.source ? ` (${n.source})` : ""}`)
    .join("\n");
}

async function runSentiment(job: Job<SentimentJobData>): Promise<SentimentResult> {
  const { userId, symbol = "MARKET", runId, model, fallbackModel } = job.data;
  const ctx = await loadAgentContext(userId);
  const ai = {
    ...ctx.ai,
    ...(model ? { model } : {}),
    ...(fallbackModel ? { fallbackModel } : {}),
  };
  let vote: AgentVote;
  let fearGreed: { value: number; classification: string } | null = null;
  let news: NewsItem[] = [];

  try {
    fearGreed = await fetchFearGreed();
    news = await fetchCoinNews(symbol);

    if (!fearGreed && news.length === 0) {
      vote = hold("Crypto Fear & Greed index and news unavailable — HOLD");
    } else {
      const promptParts = [
        `Crypto market sentiment check for ${symbol}.`,
      ];

      if (fearGreed) {
        promptParts.push(
          `Crypto Fear & Greed Index (alternative.me): value=${fearGreed.value}/100, classification="${fearGreed.classification}".`
        );
      } else {
        promptParts.push("Crypto Fear & Greed Index: unavailable.");
      }

      if (news.length > 0) {
        promptParts.push(
          `Latest news for ${symbol}:\n${formatNewsForPrompt(news)}`
        );
      } else {
        promptParts.push("Latest news: unavailable.");
      }

      promptParts.push(
        `Interpret the Fear & Greed index and news headlines as a short-term sentiment signal for ${symbol}. Extreme fear can mean capitulation/buy zone, extreme greed can mean overextension; moderate readings are neutral. Positive news can be bullish, negative news can be bearish.`,
        `Give a BUY/SELL/HOLD vote with confidence 0-1 and concise reasoning.`
      );

      const prompt = promptParts.join("\n");
      vote = await aiVote(ai, prompt, {
        defaultReason: "sentiment agent",
        retry: {
          maxRetries: 3,
          baseDelayMs: 2000,
          fallbackModel: ai.fallbackModel,
        },
      });
    }
  } catch (err: any) {
    vote = hold(`Sentiment data error (${err?.message ?? "error"}) — HOLD`);
  }

  await query(
    `INSERT INTO decision_traces
      (user_id, run_id, symbol, side, agent, confidence, reasoning, model, prompt, input_tokens, output_tokens, thought_tokens, total_tokens, cost_usd, latency_ms)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
    [
      userId,
      runId ?? null,
      symbol,
      vote.side,
      "sentiment",
      vote.confidence,
      vote.reasoning,
      vote.model ?? null,
      vote.prompt ?? null,
      vote.inputTokens ?? null,
      vote.outputTokens ?? null,
      vote.thoughtTokens ?? null,
      vote.totalTokens ?? null,
      vote.costUsd ?? null,
      vote.latencyMs ?? null,
    ]
  );

  return { ...vote, agent: "sentiment", fearGreed: fearGreed ?? undefined, news: news.length > 0 ? news : undefined };
}

const worker = new Worker<SentimentJobData, SentimentResult>("sentiment-agent", runSentiment, {
  connection: getWorkerConnection(),
  concurrency: 2,
});

worker.on("failed", (job, err) => {
  console.error(`[sentiment-agent] job ${job?.id} failed:`, err.message);
});

export { worker };
