import { Worker, Job } from "bullmq";
import { query } from "../../db/client";
import { loadAgentContext } from "../context";
import { aiPickCoin, CoinPick } from "../ai";
import { enqueueAnalysis, getWorkerConnection } from "../../bull/queues";

interface ScannerJobData {
  userId: string;
  interval?: string;
  runId: string;
  source?: "manual" | "scheduler";
  model?: string;
  fallbackModel?: string;
  binanceMode?: "SPOT" | "FUTURES" | "BOTH";
}

interface CandidateMetric {
  symbol: string;
  price: number;
  changePct24h: number;
  quoteVolumeM: number;
  rangePct24h: number;
  hasOpenPosition: boolean;
}

const EXCLUDED_BASE = new Set([
  "USDC", "FDUSD", "TUSD", "USDP", "DAI", "BUSD", "EUR", "AEUR", "EURI",
  "USDE", "USD1", "WBTC", "PAXG", "XAUT", "RLUSD", "BFUSD",
]);

const FALLBACK_CANDIDATES = [
  "BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT", "ADAUSDT", "DOGEUSDT", "LINKUSDT",
];

function isTradableSpotUsdt(symbol: string): boolean {
  if (!symbol.endsWith("USDT") || symbol.length <= 4) return false;
  const base = symbol.slice(0, -4);
  if (EXCLUDED_BASE.has(base)) return false;
  if (/(UP|DOWN|BULL|BEAR)$/.test(base)) return false;
  return /^[A-Z0-9]{2,12}$/.test(base);
}

async function fetchCandidatesFromBinance(
  binanceGet: <T>(path: string) => Promise<T>,
  openSymbols: Set<string>
): Promise<CandidateMetric[]> {
  const tickers = await binanceGet<any[]>("/api/v3/ticker/24hr");
  if (!Array.isArray(tickers)) return [];

  const filtered: CandidateMetric[] = [];
  for (const t of tickers) {
    const symbol = String(t?.symbol ?? "");
    if (!isTradableSpotUsdt(symbol)) continue;
    const price = Number(t?.lastPrice);
    const quoteVolume = Number(t?.quoteVolume);
    const high = Number(t?.highPrice);
    const low = Number(t?.lowPrice);
    const changePct24h = Number(t?.priceChangePercent);
    if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(quoteVolume) || quoteVolume <= 0) {
      continue;
    }
    const rangePct24h = low > 0 ? ((high - low) / low) * 100 : 0;
    filtered.push({
      symbol,
      price,
      changePct24h: Number.isFinite(changePct24h) ? changePct24h : 0,
      quoteVolumeM: quoteVolume / 1_000_000,
      rangePct24h: Number.isFinite(rangePct24h) ? rangePct24h : 0,
      hasOpenPosition: openSymbols.has(symbol),
    });
  }

  // Prefer high liquidity pairs; keep top 12 by 24h quote volume
  filtered.sort((a, b) => b.quoteVolumeM - a.quoteVolumeM);
  return filtered.slice(0, 12);
}

async function runScanner(job: Job<ScannerJobData>) {
  const { userId, interval = "1h", runId, source = "manual", model, fallbackModel, binanceMode } = job.data;
  const ctx = await loadAgentContext(userId);
  const ai = {
    ...ctx.ai,
    ...(model ? { model } : {}),
    ...(fallbackModel ? { fallbackModel } : {}),
  };

  // Respect global kill-switch
  if (ctx.paused) {
    await query(
      "INSERT INTO decision_traces (user_id, run_id, symbol, side, agent, confidence, reasoning) VALUES ($1, $2, 'MARKET', 'HOLD', 'scanner', 0, $3)",
      [userId, runId, "Kill-switch active (trading paused) — skipped auto coin selection"]
    );
    return { agent: "scanner", skipped: true, reason: "paused" };
  }

  const openRows = (await query(
    "SELECT symbol FROM positions WHERE user_id = $1 AND status = 'open'",
    [userId]
  )) as any[];
  const openCount = openRows.length;
  const openSymbols = new Set<string>(openRows.map((r) => String(r.symbol)));

  // Guard for scheduled auto-pick cycles: wait until open entries (spot + futures combined) drop below maxOpenPositions
  if (source === "scheduler" && openCount >= ctx.risk.maxOpenPositions) {
    console.log(
      `[scanner-agent] skipped scheduled auto-pick for user ${userId}: max open positions reached (${openCount}/${ctx.risk.maxOpenPositions})`
    );
    return {
      agent: "scanner",
      skipped: true,
      reason: `Max open positions reached (${openCount}/${ctx.risk.maxOpenPositions})`,
    };
  }

  let candidates: CandidateMetric[] = [];
  let marketSource = "binance";
  try {
    candidates = await fetchCandidatesFromBinance((path) => ctx.binance.get(path), openSymbols);
  } catch (err: any) {
    marketSource = `fallback (${err?.message ?? "Binance unavailable"})`;
  }

  let pick: CoinPick;
  if (candidates.length > 0) {
    const table = candidates
      .map(
        (c) =>
          `${c.symbol}: price=${c.price}, 24h=${c.changePct24h >= 0 ? "+" : ""}${c.changePct24h.toFixed(2)}%, vol=$${c.quoteVolumeM.toFixed(1)}M, range=${c.rangePct24h.toFixed(2)}%, open=${c.hasOpenPosition ? "yes" : "no"}`
      )
      .join("\n");
    const prompt = [
      `Select the single best USDT coin for ${interval} short-term trading analysis from these top liquid Binance spot pairs:`,
      table,
      `Prefer strong liquidity, clear momentum or meaningful volatility range, and avoid chasing extreme vertical spikes. Mention why this coin beats the alternatives.`,
      `Reply with JSON only.`,
    ].join("\n");

    pick = await aiPickCoin(
      ai,
      candidates.map((c) => c.symbol),
      prompt,
      {
        retry: {
          maxRetries: 3,
          baseDelayMs: 2000,
          fallbackModel: ai.fallbackModel,
        },
      }
    );
  } else {
    const prompt = [
      `Live Binance 24h ticker data was unavailable (${marketSource}).`,
      `Choose the single best liquid major USDT pair to analyze next on ${interval} candles from: ${FALLBACK_CANDIDATES.join(", ")}.`,
      openSymbols.size > 0
        ? `User currently has open positions in: ${Array.from(openSymbols).join(", ")}.`
        : "User currently has no open positions.",
      `Reply with JSON only.`,
    ].join("\n");

    pick = await aiPickCoin(ai, FALLBACK_CANDIDATES, prompt, {
      retry: {
        maxRetries: 3,
        baseDelayMs: 2000,
        fallbackModel: ai.fallbackModel,
      },
    });
  }

  const note =
    marketSource === "binance"
      ? `Selected ${pick.symbol} from ${candidates.length} liquid USDT pairs. ${pick.reasoning}`
      : `Selected ${pick.symbol} (${marketSource}). ${pick.reasoning}`;

  await query(
    `INSERT INTO decision_traces
      (user_id, run_id, symbol, side, agent, confidence, reasoning, model, prompt, input_tokens, output_tokens, thought_tokens, total_tokens, cost_usd, latency_ms)
     VALUES ($1, $2, $3, 'HOLD', 'scanner', $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
    [
      userId,
      runId,
      pick.symbol,
      pick.confidence,
      note,
      pick.model ?? null,
      pick.prompt ?? null,
      pick.inputTokens ?? null,
      pick.outputTokens ?? null,
      pick.thoughtTokens ?? null,
      pick.totalTokens ?? null,
      pick.costUsd ?? null,
      pick.latencyMs ?? null,
    ]
  );

  // Hand off to TA -> Sentiment -> Super -> (Execution) sharing the same runId
  const flow = await enqueueAnalysis(
    userId,
    pick.symbol,
    interval,
    { model, fallbackModel, binanceMode },
    runId
  );

  return {
    agent: "scanner",
    runId,
    symbol: pick.symbol,
    confidence: pick.confidence,
    model: pick.model ?? null,
    reasoning: note,
    analysisJobId: flow.job.id,
  };
}

const worker = new Worker<ScannerJobData>("scanner-agent", runScanner, {
  connection: getWorkerConnection(),
  concurrency: 2,
});

worker.on("failed", (job, err) => {
  console.error(`[scanner-agent] job ${job?.id} failed:`, err.message);
});

export { worker };
