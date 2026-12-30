import OpenAI from "openai";
import { z } from "zod";
import type { AiConfig } from "./context";

export type TradeSide = "BUY" | "SELL" | "HOLD";

export interface AgentVote {
  side: TradeSide;
  confidence: number;
  reasoning: string;
  fallback?: boolean;
}

const VoteJsonSchema = z.object({
  side: z.preprocess(
    (v) => (typeof v === "string" ? v.trim().toUpperCase() : v),
    z.enum(["BUY", "SELL", "HOLD"])
  ),
  confidence: z.coerce.number(),
  reasoning: z.string(),
});

export function hold(reason: string): AgentVote {
  return { side: "HOLD", confidence: 0, reasoning: reason, fallback: true };
}

export function clampConfidence(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.round(Math.max(0, Math.min(1, n)) * 100) / 100;
}

/**
 * Ask the configured LLM for a structured vote.
 * Any failure (missing key, timeout, invalid JSON, invalid schema) defaults to HOLD.
 */
export async function aiVote(
  ai: AiConfig,
  prompt: string,
  opts: { timeoutMs?: number; defaultReason?: string } = {}
): Promise<AgentVote> {
  const tag = opts.defaultReason ? ` [${opts.defaultReason}]` : "";
  if (!ai.apiKey) {
    return hold(`No AI API key configured — defaulting HOLD${tag}`);
  }

  const client = new OpenAI({
    baseURL: ai.baseUrl,
    apiKey: ai.apiKey,
    timeout: opts.timeoutMs ?? 20000,
    maxRetries: 0,
  });

  try {
    const completion = await client.chat.completions.create({
      model: ai.model,
      temperature: ai.temperature,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content:
            'You are a disciplined crypto trading analyst. Reply ONLY with a JSON object: {"side":"BUY"|"SELL"|"HOLD","confidence":0..1,"reasoning":"short explanation"}.',
        },
        { role: "user", content: prompt },
      ],
    });

    const content = completion.choices[0]?.message?.content ?? "";
    let json: unknown;
    try {
      json = JSON.parse(content);
    } catch {
      return hold(`AI returned invalid JSON — defaulting HOLD${tag}`);
    }

    const parsed = VoteJsonSchema.safeParse(json);
    if (!parsed.success) {
      return hold(`AI returned invalid decision format — defaulting HOLD${tag}`);
    }

    return {
      side: parsed.data.side,
      confidence: clampConfidence(parsed.data.confidence),
      reasoning: parsed.data.reasoning.trim() || "No reasoning provided",
    };
  } catch (err: any) {
    const raw = String(err?.message ?? "unknown error");
    const isTimeout = err?.name === "APIConnectionTimeoutError" || /timed? ?out|aborted/i.test(raw);
    const reason = isTimeout ? "AI request timed out" : `AI error: ${raw.slice(0, 160)}`;
    return hold(`${reason} — defaulting HOLD${tag}`);
  }
}
