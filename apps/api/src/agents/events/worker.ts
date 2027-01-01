import { randomUUID } from "node:crypto";
import { Worker, Job } from "bullmq";
import { query } from "../../db/client";
import { loadAgentContext } from "../context";
import { aiVote, AgentVote } from "../ai";
import { getQueues, getWorkerConnection } from "../../bull/queues";
import {
  clampEventAllocationPct,
  clampEventSlTp,
  DEFAULT_EVENT_SYMBOLS,
  detectBreakout,
  isEventPastSettle,
  isEventTradableSource,
  MIN_EVENT_CONFIDENCE,
  resolveEventMarket,
  type BreakoutSignal,
  type SimpleKline,
} from "./logic";
import { hasExecutedEventInActiveWindow } from "./queries";

export interface EventMonitorJobData {
  userId: string;
  eventId: string;
}

async function fetchRecentNewsHeadlines(symbol: string): Promise<string[]> {
  const coin = symbol.replace(/(USDT|USDC|BUSD)$/i, "");
  try {
    const url = `https://news.google.com/rss/search?q=${encodeURIComponent(`${coin} crypto`)}&hl=en-US&gl=US&ceid=US:en`;
    const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
    if (!res.ok) return [];
    const xml = await res.text();
    const out: string[] = [];
    const rx = /<item>[\s\S]*?<title>([\s\S]*?)<\/title>[\s\S]*?<\/item>/g;
    let m: RegExpExecArray | null;
    while ((m = rx.exec(xml)) !== null && out.length < 4) {
      out.push(m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").trim());
    }
    return out;
  } catch {
    return [];
  }
}

async function recordEventTrace(
  userId: string,
  symbol: string,
  vote: AgentVote,
  runId: string
): Promise<string> {
  const rows = (await query(
    `INSERT INTO decision_traces
       (user_id, run_id, symbol, side, agent, confidence, reasoning, model, prompt, input_tokens, output_tokens, thought_tokens, total_tokens, cost_usd, latency_ms)
     VALUES ($1, $2, $3, $4, 'event', $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
     RETURNING id`,
    [
      userId,
      runId,
      symbol,
      vote.side,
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
  )) as any[];
  return String(rows[0].id);
}

async function updateRunNote(userId: string, eventId: string, status: string | null, note: string) {
  await query(
    `UPDATE event_monitor_runs
     SET status = COALESCE($3, status),
         checks_count = checks_count + 1,
         last_check_at = NOW(),
         last_note = $4,
         updated_at = NOW()
     WHERE user_id = $1 AND event_id = $2`,
    [userId, eventId, status, note.slice(0, 500)]
  );
}

async function runEventMonitor(job: Job<EventMonitorJobData>) {
  const { userId, eventId } = job.data;
  const nowMs = Date.now();

  const evRows = (await query("SELECT * FROM market_events WHERE id = $1 LIMIT 1", [eventId])) as any[];
  if (evRows.length === 0) return { ok: false, reason: "event not found" };
  const ev = evRows[0];

  const runRows = (await query(
    "SELECT * FROM event_monitor_runs WHERE user_id = $1 AND event_id = $2 LIMIT 1",
    [userId, eventId]
  )) as any[];
  const run = runRows[0];
  if (!run) return { ok: false, reason: "run not initialized" };
  if (run.trade_executed || run.status === "PROPOSED" || run.status === "EXECUTED" || run.status === "SKIPPED") {
    return { ok: true, skipped: true, reason: `status=${run.status}` };
  }

  // RSS breaking headlines stay alert + auto-pause only
  if (!isEventTradableSource(ev.source)) {
    await updateRunNote(userId, eventId, "WATCHING", "RSS alert only — auto-pause active, auto-trade disabled for RSS.");
    return { ok: true, skipped: true, reason: "rss-alert-only" };
  }

  const ctx = await loadAgentContext(userId);
  if (ctx.paused) {
    await updateRunNote(userId, eventId, "PRE_PAUSE", "Kill-switch active — monitoring paused.");
    return { ok: true, skipped: true, reason: "paused" };
  }
  if (!ctx.eventMonitorEnabled) {
    await updateRunNote(userId, eventId, "PRE_PAUSE", "Event Monitor auto-trade switch is OFF (guard/pause only).");
    return { ok: true, skipped: true, reason: "monitor-disabled" };
  }

  // Cross-event lock: at most 1 event trade across overlapping active windows
  if (await hasExecutedEventInActiveWindow(userId, nowMs)) {
    await updateRunNote(userId, eventId, "SKIPPED", "Another overlapping event already executed a trade.");
    return { ok: true, skipped: true, reason: "overlapping-event-traded" };
  }

  // Respect max open positions upfront before calling Binance klines or LLM
  const posRows = (await query(
    `SELECT symbol FROM positions WHERE user_id = $1 AND status IN ('open', 'pending')`,
    [userId]
  )) as any[];
  const activeSymbols = new Set(posRows.map((p) => String(p.symbol).toUpperCase()));
  if (activeSymbols.size >= ctx.risk.maxOpenPositions) {
    await updateRunNote(
      userId,
      eventId,
      "WATCHING",
      `Max open positions reached (${activeSymbols.size}/${ctx.risk.maxOpenPositions}) — skipping check.`
    );
    return { ok: true, skipped: true, reason: "max-positions" };
  }

  // Wait for post-release settle window (60s) so we never guess blindly before the announcement
  if (!isEventPastSettle(
    { startAt: ev.start_at, preBufferMins: ev.pre_buffer_mins, postWindowMins: ev.post_window_mins, enabled: true },
    nowMs
  )) {
    await updateRunNote(userId, eventId, "PRE_PAUSE", "Waiting for event release + 60s settle before checking breakouts.");
    return { ok: true, waiting: true, reason: "pre-settle" };
  }

  const rawSymbols: string[] = Array.isArray(ev.symbols) && ev.symbols.length > 0
    ? ev.symbols.map((s: any) => String(s).toUpperCase())
    : [...DEFAULT_EVENT_SYMBOLS];
  // Exclude symbols with an existing open/pending position so events never close unrelated swing positions
  const candidates = Array.from(new Set(rawSymbols)).filter((s) => s.endsWith("USDT") && !activeSymbols.has(s));

  if (candidates.length === 0) {
    await updateRunNote(userId, eventId, "WATCHING", "All event symbols already have active positions — watching.");
    return { ok: true, skipped: true, reason: "no-free-candidates" };
  }

  const breakouts: BreakoutSignal[] = [];
  let maxSeenMove = 0;

  for (const sym of candidates) {
    try {
      const klinesRaw = ctx.binanceMode === "FUTURES"
        ? await ctx.binance.futuresKlines(sym, "1m", 15)
        : await ctx.binance.klines(sym, "1m", 15);
      const klines: SimpleKline[] = (klinesRaw || []).map((k: any[]) => ({
        openTime: Number(k[0]),
        open: Number(k[1]),
        high: Number(k[2]),
        low: Number(k[3]),
        close: Number(k[4]),
        volume: Number(k[5]),
      }));
      if (klines.length >= 4) {
        const ref = klines[Math.max(0, klines.length - 3)].open;
        const last = klines[klines.length - 1].close;
        if (ref > 0) maxSeenMove = Math.max(maxSeenMove, Math.abs(((last - ref) / ref) * 100));
      }
      const sig = detectBreakout(sym, klines);
      if (sig) breakouts.push(sig);
    } catch {
      // Skip symbol if unavailable on active market
    }
  }

  if (breakouts.length === 0) {
    await updateRunNote(
      userId,
      eventId,
      "WATCHING",
      `Checked ${candidates.length} pair(s) — max 3m move ${maxSeenMove.toFixed(2)}% (need ≥0.80% + ≥1.5× vol).`
    );
    return { ok: true, breakout: false };
  }

  // Pick the strongest momentum leader based on move magnitude × volume spike
  breakouts.sort((a, b) => Math.abs(b.movePct) * b.volumeRatio - Math.abs(a.movePct) * a.volumeRatio);
  const leader = breakouts[0];

  const marketDecision = resolveEventMarket(ctx.binanceMode, leader.direction);
  if ("skipReason" in marketDecision) {
    await updateRunNote(
      userId,
      eventId,
      "WATCHING",
      `${leader.symbol} ${leader.direction} breakout (${leader.movePct}% / ${leader.volumeRatio}x vol): ${marketDecision.skipReason}`
    );
    return { ok: true, skipped: true, reason: "market-mode-mismatch" };
  }

  const headlines = await fetchRecentNewsHeadlines(leader.symbol);
  const slTp = clampEventSlTp(undefined, undefined, leader.atrPct);
  const allocPct = clampEventAllocationPct(ctx.eventAllocationPct);

  const prompt = [
    `Event Monitor Agent — conservative post-news breakout analysis.`,
    `Event: "${ev.title}" (category=${ev.category}, impact=${ev.impact}, source=${ev.source})`,
    ev.notes ? `Context: ${ev.notes}` : "",
    `Detected breakout leader: ${leader.symbol} | direction=${leader.direction} | 3m move=${leader.movePct}% | volume spike=${leader.volumeRatio}x | price=${leader.lastClose} | 1m ATR=${leader.atrPct}%`,
    breakouts.length > 1
      ? `Other moving candidates: ${breakouts.slice(1, 4).map((b) => `${b.symbol} ${b.direction} ${b.movePct}% (${b.volumeRatio}x vol)`).join(", ")}`
      : "",
    `Proposed market: ${marketDecision.market}${marketDecision.market === "FUTURES" ? " (ISOLATED, max 2x)" : ""} | Size cap: ${allocPct}% | Suggested SL: ${slTp.slPct}%, TP: ${slTp.tpPct}%`,
    headlines.length > 0 ? `Latest headlines:\n${headlines.map((h, i) => `${i + 1}. ${h}`).join("\n")}` : "Latest headlines: none fetched.",
    `Respond ONLY in JSON { "side": "${leader.direction}"|"HOLD", "confidence": 0..1, "reasoning": "..." }.`,
    `Choose ${leader.direction} only when the move looks genuine and aligned with the event/news (confidence >= ${MIN_EVENT_CONFIDENCE}); otherwise HOLD to avoid whipsaw/fakeout.`,
  ]
    .filter(Boolean)
    .join("\n");

  const runId = randomUUID();
  const vote = await aiVote(ctx.ai, prompt, {
    defaultReason: `event monitor (${ev.title})`,
    retry: { maxRetries: 2, baseDelayMs: 1500, fallbackModel: ctx.ai.fallbackModel },
  });

  await recordEventTrace(userId, leader.symbol, vote, runId);

  if (vote.side !== leader.direction || vote.confidence < MIN_EVENT_CONFIDENCE) {
    await updateRunNote(
      userId,
      eventId,
      "WATCHING",
      `${leader.symbol} breakout filtered (${vote.side} ${vote.confidence.toFixed(2)} < ${MIN_EVENT_CONFIDENCE}): ${vote.reasoning.slice(0, 180)}`
    );
    return { ok: true, proposed: false, vote };
  }

  // Atomically claim PROPOSED status so concurrent ticks can never double-submit to Supervisor
  const claimed = (await query(
    `UPDATE event_monitor_runs
     SET status = 'PROPOSED',
         checks_count = checks_count + 1,
         last_check_at = NOW(),
         last_note = $3,
         selected_symbol = $4,
         selected_market = $5,
         selected_side = $6,
         updated_at = NOW()
     WHERE user_id = $1 AND event_id = $2
       AND trade_executed = false
       AND status IN ('PRE_PAUSE', 'WATCHING')
     RETURNING id`,
    [
      userId,
      eventId,
      `Proposed ${leader.symbol} ${vote.side} (${marketDecision.market}, ${allocPct}%, SL ${slTp.slPct}%/TP ${slTp.tpPct}%) to Supervisor.`,
      leader.symbol,
      marketDecision.market,
      vote.side,
    ]
  )) as any[];

  if (claimed.length === 0) {
    return { ok: true, skipped: true, reason: "already-claimed" };
  }

  const { superQueue } = getQueues();
  await superQueue.add(
    "event-review",
    {
      userId,
      symbol: leader.symbol,
      runId,
      source: "event",
      binanceMode: marketDecision.market,
      eventProposal: {
        eventId,
        eventTitle: String(ev.title),
        category: String(ev.category),
        side: vote.side,
        confidence: vote.confidence,
        reasoning: vote.reasoning,
        market: marketDecision.market,
        allocationPct: allocPct,
        slPct: slTp.slPct,
        tpPct: slTp.tpPct,
        movePct: leader.movePct,
        volumeRatio: leader.volumeRatio,
        headlines: headlines.slice(0, 3),
      },
    },
    {
      attempts: 1,
      removeOnComplete: { age: 3600, count: 500 },
      removeOnFail: { age: 86400, count: 500 },
    }
  );

  return { ok: true, proposed: true, symbol: leader.symbol, market: marketDecision.market, side: vote.side };
}

const worker = new Worker<EventMonitorJobData>("event-monitor", runEventMonitor, {
  connection: getWorkerConnection(),
  concurrency: 1,
});

worker.on("failed", (job, err) => {
  console.error(`[event-monitor] job ${job?.id} failed:`, err.message);
});

export { worker };
