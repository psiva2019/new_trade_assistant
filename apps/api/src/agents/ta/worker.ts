import { Worker, Job } from "bullmq";
import { RSI, MACD, BollingerBands, EMA } from "technicalindicators";
import { query } from "../../db/client";
import { loadAgentContext } from "../context";
import { aiVote, hold, AgentVote } from "../ai";
import { getWorkerConnection } from "../../bull/queues";
import { computeSupportResistance } from "../sr";
import { formatLossLessonsPrompt, getRecentSlLessons } from "../learnings";
import { buildTaRulesPrompt, computeTrendSummary } from "../prompts";

interface TaJobData {
  userId: string;
  symbol: string;
  interval?: string;
  runId?: string;
  model?: string;
  fallbackModel?: string;
}

interface TaResult extends AgentVote {
  agent: "ta";
}

async function runTa(job: Job<TaJobData>): Promise<TaResult> {
  const { userId, symbol, interval = "1h", runId, model, fallbackModel } = job.data;
  const ctx = await loadAgentContext(userId);
  const ai = {
    ...ctx.ai,
    ...(model ? { model } : {}),
    ...(fallbackModel ? { fallbackModel } : {}),
  };
  let vote: AgentVote;

  try {
    // Raw kline arrays: [openTime, open, high, low, close, volume, closeTime, ...]
    const raw = await ctx.binance.klines(symbol, interval, 100);
    if (!Array.isArray(raw) || raw.length < 35) {
      vote = hold(`Insufficient kline data for ${symbol} (${Array.isArray(raw) ? raw.length : 0} candles) — HOLD`);
    } else {
      const closes = raw.map((k) => parseFloat(String(k[4])));
      const highs = raw.map((k) => parseFloat(String(k[2])));
      const lows = raw.map((k) => parseFloat(String(k[3])));
      const volumes = raw.map((k) => parseFloat(String(k[5])));

      const rsiArr = new RSI({ period: 14, values: closes }).result as number[];
      const macdArr = new MACD({
        values: closes,
        fastPeriod: 12,
        slowPeriod: 26,
        signalPeriod: 9,
        SimpleMAOscillator: false,
        SimpleMASignal: false,
      }).result as any[];
      const bbArr = new BollingerBands({
        period: 20,
        values: closes,
        stdDev: 2,
      }).result as any[];
      const ema20Arr = new EMA({ period: 20, values: closes }).result as number[];
      const ema50Arr = new EMA({ period: 50, values: closes }).result as number[];

      const price = closes[closes.length - 1];
      const sr = computeSupportResistance(raw, price);
      const rsi = rsiArr[rsiArr.length - 1];
      const macd = macdArr[macdArr.length - 1];
      const bb = bbArr[bbArr.length - 1];
      const ema20 = ema20Arr[ema20Arr.length - 1];
      const ema50 = ema50Arr[ema50Arr.length - 1];

      const fmt = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? n.toFixed(4) : "n/a");
      const recentCloses = closes.slice(-5).map((c) => c.toFixed(2)).join(", ");
      const recentVolumes = volumes.slice(-5).map((v) => v.toFixed(2)).join(", ");
      const supList = sr.supports.map((z) => `${z.price.toFixed(4)}(x${z.touches})`).join(", ") || "none";
      const resList = sr.resistances.map((z) => `${z.price.toFixed(4)}(x${z.touches})`).join(", ") || "none";
      const slLessons = await getRecentSlLessons(userId);
      const lessonsBlock = formatLossLessonsPrompt(slLessons, symbol);
      const trend10 = computeTrendSummary(closes, 10);
      const trendLabel = `${trend10.changePct >= 0 ? "+" : ""}${trend10.changePct.toFixed(2)}% (${trend10.label}) over last ${trend10.barsUsed} bars`;

      const prompt = [
        `Technical analysis request for ${symbol} on ${interval} candles.`,
        `Last price: ${price}`,
        `10-bar trend: ${trendLabel}`,
        `ATR(14): ${fmt(sr.atr)} (${sr.atrPct.toFixed(2)}%)`,
        `Support zones: ${supList}`,
        `Resistance zones: ${resList}`,
        `RSI(14): ${fmt(rsi)}`,
        `MACD: line=${fmt(macd?.MACD)} signal=${fmt(macd?.signal)} histogram=${fmt(macd?.histogram)}`,
        `Bollinger(20,2): upper=${fmt(bb?.upper)} middle=${fmt(bb?.middle)} lower=${fmt(bb?.lower)}`,
        `EMA20: ${fmt(ema20)} EMA50: ${fmt(ema50)}`,
        `Last 5 closes: ${recentCloses}`,
        `Last 5 volumes: ${recentVolumes}`,
        `High(highs last 20): ${fmt(Math.max(...highs.slice(-20)))} Low(lows last 20): ${fmt(Math.min(...lows.slice(-20)))}`,
        lessonsBlock,
        buildTaRulesPrompt(ctx.binanceMode),
      ]
        .filter(Boolean)
        .join("\n");

      vote = await aiVote(ai, prompt, {
        defaultReason: "TA agent",
        retry: {
          maxRetries: 3,
          baseDelayMs: 2000,
          fallbackModel: ai.fallbackModel,
        },
      });
    }
  } catch (err: any) {
    vote = hold(`Market data unavailable (${err?.message ?? "error"}) — HOLD`);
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
      "ta",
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

  return { ...vote, agent: "ta" };
}

const worker = new Worker<TaJobData, TaResult>("ta-agent", runTa, {
  connection: getWorkerConnection(),
  concurrency: 2,
});

worker.on("failed", (job, err) => {
  console.error(`[ta-agent] job ${job?.id} failed:`, err.message);
});

export { worker };
