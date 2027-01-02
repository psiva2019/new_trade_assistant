import { Worker, Job } from "bullmq";
import { query } from "../../db/client";
import { loadAgentContext } from "../context";
import { aiVote, hold, AgentVote } from "../ai";
import { getQueues, getWorkerConnection } from "../../bull/queues";
import { sendExpoPush } from "../../lib/push";
import {
  formatLossLessonsPrompt,
  getRecentSlLessons,
  hasRecentSymbolSlCooldown,
} from "../learnings";
import { buildSuperRulesPrompt } from "../prompts";

const MIN_CONFIDENCE = 0.6;
const MIN_COOLDOWN_CONFIDENCE = 0.72;
const MIN_EVENT_CONFIDENCE = 0.65;

interface EventProposal {
  eventId: string;
  eventTitle: string;
  category: string;
  side: "BUY" | "SELL";
  confidence: number;
  reasoning: string;
  market: "SPOT" | "FUTURES";
  allocationPct: number;
  slPct: number;
  tpPct: number;
  movePct: number;
  volumeRatio: number;
  headlines?: string[];
}

interface SuperJobData {
  userId: string;
  symbol: string;
  interval?: string;
  runId?: string;
  source?: "manual" | "scheduler" | "event";
  model?: string;
  fallbackModel?: string;
  binanceMode?: "SPOT" | "FUTURES" | "BOTH";
  eventProposal?: EventProposal;
}

interface SuperResult extends AgentVote {
  agent: "super";
  action: "PROCEED" | "EXECUTE" | "PAUSED";
  queuedExecution: boolean;
  traceId: string | null;
}

async function recordTrace(
  userId: string,
  symbol: string,
  vote: AgentVote,
  runId?: string
): Promise<string> {
  const rows = (await query(
    `INSERT INTO decision_traces
      (user_id, run_id, symbol, side, agent, confidence, reasoning, model, prompt, input_tokens, output_tokens, thought_tokens, total_tokens, cost_usd, latency_ms)
     VALUES ($1, $2, $3, $4, 'super', $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING id`,
    [
      userId,
      runId ?? null,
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
  return rows[0].id as string;
}

async function runSuper(job: Job<SuperJobData>): Promise<SuperResult> {
  const { userId, symbol, runId, source = "manual", model, fallbackModel, binanceMode, eventProposal } = job.data;
  const ctx = await loadAgentContext(userId);
  const ai = {
    ...ctx.ai,
    ...(model ? { model } : {}),
    ...(fallbackModel ? { fallbackModel } : {}),
  };

  // Global kill-switch: no analysis, no execution.
  if (ctx.paused) {
    const vote = hold("Kill-switch active (trading paused) — HOLD");
    const traceId = await recordTrace(userId, symbol, vote, runId);
    if (source === "event" && eventProposal) {
      await query(
        `UPDATE event_monitor_runs SET status = 'SKIPPED', last_note = $3, updated_at = NOW() WHERE user_id = $1 AND event_id = $2`,
        [userId, eventProposal.eventId, "Supervisor blocked: kill-switch active."]
      );
    }
    return { ...vote, agent: "super", action: "PAUSED", queuedExecution: false, traceId };
  }

  // Dedicated Supervisor review branch for Event Monitor Agent proposals
  if (source === "event" && eventProposal) {
    const markEventSkipped = async (note: string) => {
      await query(
        `UPDATE event_monitor_runs SET status = 'SKIPPED', last_note = $3, updated_at = NOW() WHERE user_id = $1 AND event_id = $2 AND trade_executed = false`,
        [userId, eventProposal.eventId, note.slice(0, 500)]
      );
      void sendExpoPush(userId, {
        eventType: "EVENT_SKIPPED",
        title: `Event Blocked · ${symbol}`,
        body: `[${eventProposal.eventTitle}] ${note}`,
        data: { eventId: eventProposal.eventId, symbol, runId },
      });
    };

    const runCheck = (await query(
      `SELECT trade_executed FROM event_monitor_runs WHERE user_id = $1 AND event_id = $2 LIMIT 1`,
      [userId, eventProposal.eventId]
    )) as any[];
    if (runCheck[0]?.trade_executed) {
      const vote = hold(`Event ${eventProposal.eventTitle} already executed its 1 allowed trade — HOLD`);
      const traceId = await recordTrace(userId, symbol, vote, runId);
      return { ...vote, agent: "super", action: "PROCEED", queuedExecution: false, traceId };
    }

    const posRows = (await query(
      `SELECT symbol FROM positions WHERE user_id = $1 AND status IN ('open', 'pending')`,
      [userId]
    )) as any[];
    if (posRows.length >= ctx.risk.maxOpenPositions) {
      const reason = `Max open positions reached (${posRows.length}/${ctx.risk.maxOpenPositions})`;
      const vote = hold(`${reason} — HOLD`);
      const traceId = await recordTrace(userId, symbol, vote, runId);
      await markEventSkipped(`Supervisor blocked: ${reason}`);
      return { ...vote, agent: "super", action: "PROCEED", queuedExecution: false, traceId };
    }
    if (posRows.some((p) => String(p.symbol).toUpperCase() === symbol.toUpperCase())) {
      const reason = `Active position already exists on ${symbol}`;
      const vote = hold(`${reason} — HOLD`);
      const traceId = await recordTrace(userId, symbol, vote, runId);
      await markEventSkipped(`Supervisor blocked: ${reason}`);
      return { ...vote, agent: "super", action: "PROCEED", queuedExecution: false, traceId };
    }

    const cappedAlloc = Math.min(5, Math.max(1, Number(eventProposal.allocationPct || 5)));
    const prompt = [
      `Supervisor final risk approval for EVENT S/R LIMIT trade.`,
      `Event: "${eventProposal.eventTitle}" (${eventProposal.category})`,
      `Proposed by Event Monitor Agent: ${eventProposal.side} ${symbol} on ${eventProposal.market}${eventProposal.market === "FUTURES" ? " (ISOLATED, max 2x)" : ""}`,
      `Momentum: 3m move=${eventProposal.movePct}%, volume spike=${eventProposal.volumeRatio}x`,
      `Risk plan: S/R-checked LIMIT entry, allocation=${cappedAlloc}% (hard cap 5%), SL=${eventProposal.slPct}%, TP=${eventProposal.tpPct}%, max 1 trade per event`,
      `Event Monitor confidence=${eventProposal.confidence.toFixed(2)}, reasoning=${eventProposal.reasoning}`,
      eventProposal.headlines?.length
        ? `Headlines: ${eventProposal.headlines.join(" | ")}`
        : "",
      `Approve (${eventProposal.side}) ONLY if risk/reward and news alignment look clean (confidence >= ${MIN_EVENT_CONFIDENCE}); otherwise reply HOLD.`,
      `Reply with JSON only.`,
    ]
      .filter(Boolean)
      .join("\n");

    let vote = await aiVote(ai, prompt, {
      defaultReason: `supervisor event review (${eventProposal.eventTitle})`,
      retry: { maxRetries: 2, baseDelayMs: 1500, fallbackModel: ai.fallbackModel },
    });

    if (vote.side !== eventProposal.side || vote.confidence < MIN_EVENT_CONFIDENCE) {
      vote = {
        ...vote,
        side: "HOLD",
        reasoning: `Supervisor blocked event entry (proposed ${eventProposal.side}, got ${vote.side} ${vote.confidence.toFixed(2)} < ${MIN_EVENT_CONFIDENCE}): ${vote.reasoning}`,
      };
      const traceId = await recordTrace(userId, symbol, vote, runId);
      await markEventSkipped(vote.reasoning);
      return { ...vote, agent: "super", action: "PROCEED", queuedExecution: false, traceId };
    }

    const traceId = await recordTrace(userId, symbol, vote, runId);
    const { executionQueue } = getQueues();
    await executionQueue.add(
      "execute-event",
      {
        userId,
        runId,
        symbol,
        side: eventProposal.side,
        confidence: vote.confidence,
        reasoning: vote.reasoning,
        traceId,
        binanceMode: eventProposal.market,
        source: "event",
        orderType: "LIMIT",
        allocationPct: cappedAlloc,
        maxLeverageOverride: 2,
        slPctOverride: eventProposal.slPct,
        tpPctOverride: eventProposal.tpPct,
        eventId: eventProposal.eventId,
        eventTitle: eventProposal.eventTitle,
      },
      {
        attempts: 1,
        removeOnComplete: { age: 3600, count: 500 },
        removeOnFail: { age: 86400, count: 500 },
      }
    );
    // NOTE: execution-agent finalizes status='EXECUTED' + trade_executed=true + EVENT_ENTRY after Binance fills the order
    return { ...vote, agent: "super", action: "EXECUTE", queuedExecution: true, traceId };
  }

  // Results from child jobs (ta-agent, sentiment-agent)
  const childValues = (await job.getChildrenValues()) as Record<string, any>;
  const children = Object.values(childValues || {}) as Array<AgentVote & { agent?: string }>;
  const ta = children.find((c) => c?.agent === "ta") ?? null;
  const sentiment = children.find((c) => c?.agent === "sentiment") ?? null;

  const lessons = await getRecentSlLessons(userId);
  const lessonsBlock = formatLossLessonsPrompt(lessons, symbol);
  const onSlCooldown = hasRecentSymbolSlCooldown(lessons, symbol, Date.now(), 12);
  const requiredConf = onSlCooldown ? MIN_COOLDOWN_CONFIDENCE : MIN_CONFIDENCE;

  let vote: AgentVote;
  if (!ta && !sentiment) {
    vote = hold("No agent inputs available — HOLD");
  } else {
    const effectiveMode = binanceMode ?? ctx.binanceMode;
    const prompt = [
      `Final trading decision for ${symbol}.`,
      `TA agent: side=${ta?.side ?? "N/A"}, confidence=${ta?.confidence ?? 0}, reasoning=${ta?.reasoning ?? "N/A"}`,
      `Sentiment agent: side=${sentiment?.side ?? "N/A"}, confidence=${sentiment?.confidence ?? 0}, reasoning=${sentiment?.reasoning ?? "N/A"}`,
      lessonsBlock,
      buildSuperRulesPrompt(effectiveMode, requiredConf, onSlCooldown),
    ]
      .filter(Boolean)
      .join("\n");
    vote = await aiVote(ai, prompt, {
      defaultReason: "super agent",
      retry: {
        maxRetries: 3,
        baseDelayMs: 2000,
        fallbackModel: ai.fallbackModel,
      },
    });
  }

  // Enforce minimum confidence threshold (higher bar when symbol is in post-SL cooldown).
  if (vote.side !== "HOLD" && vote.confidence < requiredConf) {
    vote = {
      ...vote,
      side: "HOLD",
      reasoning: `Confidence ${vote.confidence} below threshold ${requiredConf.toFixed(2)}${onSlCooldown ? " (12h post-SL cooldown)" : ""} (proposed ${vote.side}) — HOLD. ${vote.reasoning}`,
    };
  }

  const traceId = await recordTrace(userId, symbol, vote, runId);

  if (source === "scheduler") {
    const modeLabel = binanceMode ?? ctx.binanceMode;
    void sendExpoPush(userId, {
      eventType: "AUTO_RUN",
      title: `Auto Run · ${symbol} → ${vote.side} (${vote.confidence.toFixed(2)})`,
      body: `[${modeLabel}] TA ${ta?.side ?? "N/A"} (${ta?.confidence ?? 0}) · Sentiment ${sentiment?.side ?? "N/A"} (${sentiment?.confidence ?? 0})${vote.model ? ` · ${vote.model}` : ""}`,
      data: { symbol, side: vote.side, confidence: vote.confidence, mode: modeLabel, runId },
    });
  }

  if (vote.side === "BUY" || vote.side === "SELL") {
    const { executionQueue } = getQueues();
    await executionQueue.add(
      "execute",
      {
        userId,
        runId,
        symbol,
        side: vote.side,
        confidence: vote.confidence,
        reasoning: vote.reasoning,
        traceId,
        ...(binanceMode ? { binanceMode } : {}),
      },
      {
        // Never auto-retry an order job — avoids duplicate orders.
        attempts: 1,
        removeOnComplete: { age: 3600, count: 500 },
        removeOnFail: { age: 86400, count: 500 },
      }
    );
    return { ...vote, agent: "super", action: "EXECUTE", queuedExecution: true, traceId };
  }

  return { ...vote, agent: "super", action: "PROCEED", queuedExecution: false, traceId };
}

const worker = new Worker<SuperJobData, SuperResult>("super-agent", runSuper, {
  connection: getWorkerConnection(),
  concurrency: 2,
});

worker.on("failed", (job, err) => {
  console.error(`[super-agent] job ${job?.id} failed:`, err.message);
});

export { worker };
