import { Worker, Job } from "bullmq";
import { query } from "../../db/client";
import { loadAgentContext } from "../context";
import { aiVote, hold, AgentVote } from "../ai";
import { getQueues, getWorkerConnection } from "../../bull/queues";
import { sendExpoPush } from "../../lib/push";

const MIN_CONFIDENCE = 0.6;

interface SuperJobData {
  userId: string;
  symbol: string;
  interval?: string;
  runId?: string;
  source?: "manual" | "scheduler";
  model?: string;
  fallbackModel?: string;
  binanceMode?: "SPOT" | "FUTURES" | "BOTH";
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
  const { userId, symbol, runId, source = "manual", model, fallbackModel, binanceMode } = job.data;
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
    return { ...vote, agent: "super", action: "PAUSED", queuedExecution: false, traceId };
  }

  // Results from child jobs (ta-agent, sentiment-agent)
  const childValues = (await job.getChildrenValues()) as Record<string, any>;
  const children = Object.values(childValues || {}) as Array<AgentVote & { agent?: string }>;
  const ta = children.find((c) => c?.agent === "ta") ?? null;
  const sentiment = children.find((c) => c?.agent === "sentiment") ?? null;

  let vote: AgentVote;
  if (!ta && !sentiment) {
    vote = hold("No agent inputs available — HOLD");
  } else {
    const prompt = [
      `Final trading decision for ${symbol}.`,
      `TA agent: side=${ta?.side ?? "N/A"}, confidence=${ta?.confidence ?? 0}, reasoning=${ta?.reasoning ?? "N/A"}`,
      `Sentiment agent: side=${sentiment?.side ?? "N/A"}, confidence=${sentiment?.confidence ?? 0}, reasoning=${sentiment?.reasoning ?? "N/A"}`,
      `Synthesize both signals. Choose BUY or SELL only when you are confident (>= ${MIN_CONFIDENCE}); otherwise HOLD.`,
      `Reply with JSON only.`,
    ].join("\n");
    vote = await aiVote(ai, prompt, {
      defaultReason: "super agent",
      retry: {
        maxRetries: 3,
        baseDelayMs: 2000,
        fallbackModel: ai.fallbackModel,
      },
    });
  }

  // Enforce minimum confidence threshold.
  if (vote.side !== "HOLD" && vote.confidence < MIN_CONFIDENCE) {
    vote = {
      ...vote,
      side: "HOLD",
      reasoning: `Confidence ${vote.confidence} below threshold ${MIN_CONFIDENCE} (proposed ${vote.side}) — HOLD. ${vote.reasoning}`,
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
