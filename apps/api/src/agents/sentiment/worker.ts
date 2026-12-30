import { Worker, Job } from "bullmq";
import { query } from "../../db/client";
import { loadAgentContext } from "../context";
import { aiVote, hold, AgentVote } from "../ai";
import { getWorkerConnection } from "../../bull/queues";

interface SentimentJobData {
  userId: string;
  symbol?: string;
  interval?: string;
}

interface SentimentResult extends AgentVote {
  agent: "sentiment";
  fearGreed?: { value: number; classification: string };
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

async function runSentiment(job: Job<SentimentJobData>): Promise<SentimentResult> {
  const { userId, symbol = "MARKET" } = job.data;
  const ctx = await loadAgentContext(userId);
  let vote: AgentVote;
  let fearGreed: { value: number; classification: string } | null = null;

  try {
    fearGreed = await fetchFearGreed();
    if (!fearGreed) {
      vote = hold("Crypto Fear & Greed index unavailable — HOLD");
    } else {
      const prompt = [
        `Crypto market sentiment check for ${symbol}.`,
        `Crypto Fear & Greed Index (alternative.me): value=${fearGreed.value}/100, classification="${fearGreed.classification}".`,
        `Interpret this as a short-term sentiment signal for ${symbol}. Extreme fear can mean capitulation/buy zone, extreme greed can mean overextension; moderate readings are neutral.`,
        `Give a BUY/SELL/HOLD vote with confidence 0-1 and concise reasoning.`,
      ].join("\n");
      vote = await aiVote(ctx.ai, prompt, { defaultReason: "sentiment agent" });
    }
  } catch (err: any) {
    vote = hold(`Sentiment data error (${err?.message ?? "error"}) — HOLD`);
  }

  await query(
    "INSERT INTO decision_traces (user_id, symbol, side, agent, confidence, reasoning) VALUES ($1, $2, $3, $4, $5, $6)",
    [userId, symbol, vote.side, "sentiment", vote.confidence, vote.reasoning]
  );

  return { ...vote, agent: "sentiment", fearGreed: fearGreed ?? undefined };
}

const worker = new Worker<SentimentJobData, SentimentResult>("sentiment-agent", runSentiment, {
  connection: getWorkerConnection(),
  concurrency: 2,
});

worker.on("failed", (job, err) => {
  console.error(`[sentiment-agent] job ${job?.id} failed:`, err.message);
});

export { worker };
