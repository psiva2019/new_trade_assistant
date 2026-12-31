import { Worker, Job } from "bullmq";
import { query } from "../../db/client";
import { loadAgentContext } from "../context";
import { aiVote, hold, AgentVote } from "../ai";
import { getQueues, getWorkerConnection } from "../../bull/queues";

const MIN_CONFIDENCE = 0.6;

interface SuperJobData {
  userId: string;
  symbol: string;
  interval?: string;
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
  vote: AgentVote
): Promise<string> {
  const rows = (await query(
    "INSERT INTO decision_traces (user_id, symbol, side, agent, confidence, reasoning) VALUES ($1, $2, $3, 'super', $4, $5) RETURNING id",
    [userId, symbol, vote.side, vote.confidence, vote.reasoning]
  )) as any[];
  return rows[0].id as string;
}

async function runSuper(job: Job<SuperJobData>): Promise<SuperResult> {
  const { userId, symbol } = job.data;
  const ctx = await loadAgentContext(userId);

  // Global kill-switch: no analysis, no execution.
  if (ctx.paused) {
    const vote = hold("Kill-switch active (trading paused) — HOLD");
    const traceId = await recordTrace(userId, symbol, vote);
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
    vote = await aiVote(ctx.ai, prompt, {
      defaultReason: "super agent",
      retry: {
        maxRetries: 3,
        baseDelayMs: 2000,
        fallbackModel: ctx.ai.fallbackModel,
      },
    });
  }

  // Enforce minimum confidence threshold.
  if (vote.side !== "HOLD" && vote.confidence < MIN_CONFIDENCE) {
    vote = {
      side: "HOLD",
      confidence: vote.confidence,
      reasoning: `Confidence ${vote.confidence} below threshold ${MIN_CONFIDENCE} (proposed ${vote.side}) — HOLD. ${vote.reasoning}`,
    };
  }

  const traceId = await recordTrace(userId, symbol, vote);

  if (vote.side === "BUY" || vote.side === "SELL") {
    const { executionQueue } = getQueues();
    await executionQueue.add(
      "execute",
      {
        userId,
        symbol,
        side: vote.side,
        confidence: vote.confidence,
        reasoning: vote.reasoning,
        traceId,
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
