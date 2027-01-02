import { Worker, Job } from "bullmq";
import { query } from "../../db/client";
import { loadAgentContext } from "../context";
import { aiPickCoin, CoinPick } from "../ai";
import { enqueueAnalysis, getWorkerConnection } from "../../bull/queues";
import { getRecentSlLessons, hasRecentSymbolSlCooldown } from "../learnings";
import { checkAndEnforceDrawdownKill } from "../drawdown";
import { buildScannerRulesPrompt, computeRangePositionPct } from "../prompts";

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
  posInRangePct: number;
  hasOpenPosition: boolean;
}

const EXCLUDED_BASE = new Set([
  "USDC", "FDUSD", "TUSD", "USDP", "DAI", "BUSD", "EUR", "AEUR", "EURI",
  "USDE", "USD1", "WBTC", "PAXG", "XAUT", "RLUSD", "BFUSD",
]);

const FALLBACK_CANDIDATES = [
  "BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT", "ADAUSDT", "DOGEUSDT", "LINKUSDT",
  "AVAXUSDT", "LTCUSDT", "TRXUSDT", "UNIUSDT", "ATOMUSDT", "NEARUSDT",
];

const COOLDOWN_MINUTES = 60;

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
    const posInRangePct = computeRangePositionPct(price, low, high);
    filtered.push({
      symbol,
      price,
      changePct24h: Number.isFinite(changePct24h) ? changePct24h : 0,
      quoteVolumeM: quoteVolume / 1_000_000,
      rangePct24h: Number.isFinite(rangePct24h) ? rangePct24h : 0,
      posInRangePct,
      hasOpenPosition: openSymbols.has(symbol),
    });
  }

  // Prefer high liquidity pairs; keep top 20 by 24h quote volume so exclusions still leave fresh options
  filtered.sort((a, b) => b.quoteVolumeM - a.quoteVolumeM);
  return filtered.slice(0, 20);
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

  const drawdown = await checkAndEnforceDrawdownKill(userId, ctx);
  if (drawdown.triggered) {
    await query(
      "INSERT INTO decision_traces (user_id, run_id, symbol, side, agent, confidence, reasoning) VALUES ($1, $2, 'MARKET', 'HOLD', 'scanner', 0, $3)",
      [userId, runId, `${drawdown.reason} — auto-paused trading`]
    );
    return { agent: "scanner", skipped: true, reason: "drawdown-kill" };
  }

  const openRows = (await query(
    "SELECT symbol FROM positions WHERE user_id = $1 AND status IN ('open', 'pending')",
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

  // Query recently picked coins (last 60m) so auto-pick rotates instead of repeating the same coin
  const recentRows = (await query(
    `SELECT symbol, MAX(created_at) AS last_scanned_at
     FROM decision_traces
     WHERE user_id = $1
       AND agent = 'scanner'
       AND created_at >= NOW() - ($2::int * INTERVAL '1 minute')
     GROUP BY symbol`,
    [userId, COOLDOWN_MINUTES]
  )) as any[];
  const recentMap = new Map<string, number>();
  for (const r of recentRows) {
    recentMap.set(String(r.symbol), new Date(r.last_scanned_at).getTime());
  }

  let candidates: CandidateMetric[] = [];
  let marketSource = "binance";
  try {
    candidates = await fetchCandidatesFromBinance((path) => ctx.binance.get(path), openSymbols);
  } catch (err: any) {
    marketSource = `fallback (${err?.message ?? "Binance unavailable"})`;
  }

  const slLessons = await getRecentSlLessons(userId, 2, 12);
  const nowMs = Date.now();
  const excludedOpen: string[] = [];
  const excludedCooldown: string[] = [];
  const excludedSlCooldown: string[] = [];
  const withoutOpen = candidates.filter((c) => {
    if (openSymbols.has(c.symbol)) {
      excludedOpen.push(c.symbol);
      return false;
    }
    return true;
  });

  // Exclude coins scanned recently OR stopped out by SL within last 12h; rotate only if all candidates are cooling down
  let eligible = withoutOpen.filter((c) => {
    if (hasRecentSymbolSlCooldown(slLessons, c.symbol, nowMs, 12)) {
      excludedSlCooldown.push(c.symbol);
      return false;
    }
    if (recentMap.has(c.symbol)) {
      excludedCooldown.push(c.symbol);
      return false;
    }
    return true;
  });
  let rotatedFromCooldown = false;
  if (eligible.length === 0 && withoutOpen.length > 0) {
    const nonSlCandidates = withoutOpen.filter(
      (c) => !hasRecentSymbolSlCooldown(slLessons, c.symbol, nowMs, 12)
    );
    const poolBase = nonSlCandidates.length > 0 ? nonSlCandidates : withoutOpen;
    eligible = [...poolBase]
      .sort((a, b) => (recentMap.get(a.symbol) ?? 0) - (recentMap.get(b.symbol) ?? 0))
      .slice(0, 6);
    rotatedFromCooldown = true;
  }

  const filterNoteParts: string[] = [];
  if (excludedOpen.length > 0) {
    filterNoteParts.push(`excluded open: ${excludedOpen.join(", ")}`);
  }
  if (excludedSlCooldown.length > 0) {
    filterNoteParts.push(`SL cooldown (12h): ${excludedSlCooldown.join(", ")}`);
  }
  if (excludedCooldown.length > 0) {
    filterNoteParts.push(
      rotatedFromCooldown
        ? `all on ${COOLDOWN_MINUTES}m cooldown (rotated to least recent)`
        : `cooldown (${COOLDOWN_MINUTES}m): ${excludedCooldown.join(", ")}`
    );
  }
  const filterNote = filterNoteParts.length > 0 ? ` [${filterNoteParts.join("; ")}]` : "";

  let pick: CoinPick;
  if (eligible.length > 0) {
    const pool = eligible.slice(0, 12);
    const table = pool
      .map(
        (c) =>
          `${c.symbol}: price=${c.price}, 24h=${c.changePct24h >= 0 ? "+" : ""}${c.changePct24h.toFixed(2)}%, vol=$${c.quoteVolumeM.toFixed(1)}M, range=${c.rangePct24h.toFixed(2)}%, posInRange=${c.posInRangePct.toFixed(0)}%`
      )
      .join("\n");
    const prompt = [
      `Select the single best USDT coin for ${interval} short-term trading analysis from these top liquid Binance spot pairs:`,
      table,
      openSymbols.size > 0
        ? `Already open (excluded until closed by TP/SL/SELL): ${Array.from(openSymbols).join(", ")}.`
        : "",
      excludedCooldown.length > 0
        ? `Recently scanned in last ${COOLDOWN_MINUTES}m (${rotatedFromCooldown ? "prioritize least-recently scanned" : "already excluded"}): ${excludedCooldown.join(", ")}.`
        : "",
      buildScannerRulesPrompt(binanceMode ?? ctx.binanceMode),
      `Reply with JSON only.`,
    ]
      .filter(Boolean)
      .join("\n");

    pick = await aiPickCoin(
      ai,
      pool.map((c) => c.symbol),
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
    // Fallback list: still strictly exclude open positions and apply cooldown rotation
    const fbNoOpen = FALLBACK_CANDIDATES.filter((s) => !openSymbols.has(s));
    if (fbNoOpen.length === 0) {
      await query(
        "INSERT INTO decision_traces (user_id, run_id, symbol, side, agent, confidence, reasoning) VALUES ($1, $2, 'MARKET', 'HOLD', 'scanner', 0, $3)",
        [userId, runId, `Skipped auto-pick: all candidate coins already have open positions (${Array.from(openSymbols).join(", ")})`]
      );
      return { agent: "scanner", skipped: true, reason: "all candidates open" };
    }
    const fbEligible = fbNoOpen.filter((s) => !recentMap.has(s));
    const fbPool = fbEligible.length > 0
      ? fbEligible
      : [...fbNoOpen].sort((a, b) => (recentMap.get(a) ?? 0) - (recentMap.get(b) ?? 0));

    const prompt = [
      `Live Binance 24h ticker data was unavailable (${marketSource}).`,
      `Choose the single best liquid major USDT pair to analyze next on ${interval} candles from: ${fbPool.join(", ")}.`,
      openSymbols.size > 0
        ? `Open positions (excluded until closed): ${Array.from(openSymbols).join(", ")}.`
        : "User currently has no open positions.",
      `Reply with JSON only.`,
    ].join("\n");

    pick = await aiPickCoin(ai, fbPool, prompt, {
      retry: {
        maxRetries: 3,
        baseDelayMs: 2000,
        fallbackModel: ai.fallbackModel,
      },
    });
  }

  const note =
    marketSource === "binance"
      ? `Selected ${pick.symbol} from ${eligible.length} eligible USDT pairs${filterNote}. ${pick.reasoning}`
      : `Selected ${pick.symbol} (${marketSource})${filterNote}. ${pick.reasoning}`;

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
    runId,
    source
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
