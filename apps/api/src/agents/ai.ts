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

const SYSTEM_PROMPT =
  'You are a disciplined crypto trading analyst. Reply ONLY with a JSON object: {"side":"BUY"|"SELL"|"HOLD","confidence":0..1,"reasoning":"short explanation"}.';

function isGoogleAi(baseUrl: string | undefined): boolean {
  return Boolean(baseUrl && baseUrl.includes("generativelanguage.googleapis.com"));
}

async function googleAiVote(
  ai: AiConfig,
  prompt: string,
  timeoutMs: number
): Promise<{ side: TradeSide; confidence: number; reasoning: string }> {
  const baseUrl = ai.baseUrl;
  if (!baseUrl) {
    return hold("No AI base URL configured — defaulting HOLD");
  }
  const model = ai.model ?? "gemini-1.5-flash";
  const url = `${baseUrl.replace(/\/$/, "")}/v1beta/models/${model}:generateContent?key=${ai.apiKey}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              { text: `${SYSTEM_PROMPT}\n\nUser: ${prompt}` },
            ],
          },
        ],
        generationConfig: {
          temperature: ai.temperature,
          responseMimeType: "application/json",
          responseSchema: {
            type: "OBJECT",
            properties: {
              side: { type: "STRING", enum: ["BUY", "SELL", "HOLD"] },
              confidence: { type: "NUMBER" },
              reasoning: { type: "STRING" },
            },
            required: ["side", "confidence", "reasoning"],
          },
        },
      }),
      signal: controller.signal,
    });

    clearTimeout(timer);

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      const err = new Error(`Google AI API error (${res.status}): ${text.slice(0, 160)}`);
      (err as any).status = res.status;
      throw err;
    }

    const json = (await res.json()) as any;
    const text = json?.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return hold(`AI returned invalid JSON — defaulting HOLD`);
    }

    const safe = VoteJsonSchema.safeParse(parsed);
    if (!safe.success) {
      return hold(`AI returned invalid decision format — defaulting HOLD`);
    }

    return {
      side: safe.data.side,
      confidence: clampConfidence(safe.data.confidence),
      reasoning: safe.data.reasoning.trim() || "No reasoning provided",
    };
  } catch (err: any) {
    clearTimeout(timer);
    const raw = String(err?.message ?? "unknown error");
    const isTimeout = err?.name === "AbortError" || /timed? ?out|aborted/i.test(raw);
    const reason = isTimeout ? "AI request timed out" : `AI error: ${raw.slice(0, 160)}`;
    return hold(`${reason} — defaulting HOLD`);
  }
}

interface RetryOpts {
  maxRetries?: number;
  baseDelayMs?: number;
  fallbackModel?: string;
}

function isProviderOverloaded(err: any): boolean {
  const raw = String(err?.message ?? "").toLowerCase();
  return (
    err?.status === 429 ||
    /429/.test(raw) ||
    /provider.?overloaded/.test(raw) ||
    /capacity.?exhausted/.test(raw) ||
    /rate.?limit/.test(raw)
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Ask the configured LLM for a structured vote.
 * Retries with exponential backoff on 429 / provider_overloaded errors.
 * Falls back to a secondary model if configured and primary keeps failing.
 * Any failure (missing key, timeout, invalid JSON, invalid schema) defaults to HOLD.
 * Supports both OpenAI-compatible endpoints and Google's Generative Language API.
 */
export async function aiVote(
  ai: AiConfig,
  prompt: string,
  opts: { timeoutMs?: number; defaultReason?: string; retry?: RetryOpts } = {}
): Promise<AgentVote> {
  const tag = opts.defaultReason ? ` [${opts.defaultReason}]` : "";
  if (!ai.apiKey) {
    return hold(`No AI API key configured — defaulting HOLD${tag}`);
  }

  const timeoutMs = opts.timeoutMs ?? 20000;
  const maxRetries = opts.retry?.maxRetries ?? 3;
  const baseDelayMs = opts.retry?.baseDelayMs ?? 2000;
  const fallbackModel = opts.retry?.fallbackModel;

  const modelsToTry: string[] = [ai.model];
  if (fallbackModel && fallbackModel !== ai.model) {
    modelsToTry.push(fallbackModel);
  }

  let lastError: any = null;

  for (const model of modelsToTry) {
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const isLastModel = model === modelsToTry[modelsToTry.length - 1];
      const isLastAttempt = attempt === maxRetries;

      if (isGoogleAi(ai.baseUrl)) {
        try {
          const vote = await googleAiVote(ai, prompt, timeoutMs);
          return { ...vote, ...(opts.defaultReason ? { fallback: true } : {}) };
        } catch (err: any) {
          lastError = err;
          const raw = String(err?.message ?? "").toLowerCase();
          const isOverloaded = err?.status === 429 || /provider.?overloaded|capacity.?exhausted|rate.?limit/.test(raw);

          if (!isOverloaded || isLastAttempt) {
            break;
          }

          const delay = baseDelayMs * Math.pow(2, attempt);
          console.warn(`[aiVote] ${model} overloaded (attempt ${attempt + 1}/${maxRetries + 1}), retrying in ${delay}ms`);
          await sleep(delay);
          continue;
        }
      }

      const OpenAI = (await import("openai")).default;
      const client = new OpenAI({
        baseURL: ai.baseUrl,
        apiKey: ai.apiKey,
        timeout: timeoutMs,
        maxRetries: 0,
      });

      try {
        const completion = await client.chat.completions.create({
          model,
          temperature: ai.temperature,
          response_format: { type: "json_object" },
          messages: [
            {
              role: "system",
              content: SYSTEM_PROMPT,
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
        lastError = err;
        const isOverloaded = isProviderOverloaded(err);

        if (!isOverloaded || isLastAttempt) {
          break;
        }

        const delay = baseDelayMs * Math.pow(2, attempt);
        console.warn(`[aiVote] ${model} overloaded (attempt ${attempt + 1}/${maxRetries + 1}), retrying in ${delay}ms`);
        await sleep(delay);
        continue;
      }
    }
  }

  const raw = String(lastError?.message ?? "unknown error");
  const isTimeout = lastError?.name === "APIConnectionTimeoutError" || /timed? ?out|aborted/i.test(raw);
  const reason = isTimeout ? "AI request timed out" : `AI error: ${raw.slice(0, 160)}`;
  return hold(`${reason} — defaulting HOLD${tag}`);
}
