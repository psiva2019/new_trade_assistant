import { z } from "zod";
import type { AiConfig } from "./context";

export type TradeSide = "BUY" | "SELL" | "HOLD";

export interface AiTelemetry {
  prompt?: string;
  inputTokens?: number;
  outputTokens?: number;
  thoughtTokens?: number;
  totalTokens?: number;
  costUsd?: number;
  latencyMs?: number;
}

export interface AgentVote extends AiTelemetry {
  side: TradeSide;
  confidence: number;
  reasoning: string;
  model?: string;
  fallback?: boolean;
}

const MODEL_PRICING_PER_1M: Record<string, { input: number; output: number }> = {
  "gemini-helium": { input: 1.5, output: 7.5 },
  "gemini-3.5-flash-lite": { input: 0.3, output: 2.5 },
  "gemini-3.8-flash": { input: 1.5, output: 7.5 },
  "gemini-4-hydrogen": { input: 1.5, output: 7.5 },
  "gemini-4-neon": { input: 3.0, output: 15.0 },
  "gemini-4-carbon": { input: 4.0, output: 20.0 },
  "gpt-4o-mini": { input: 0.15, output: 0.6 },
};

export function estimateCostUsd(
  model: string | undefined,
  inputTokens: number | undefined,
  outputTokens: number | undefined,
  thoughtTokens: number | undefined,
  thoughtSeparateFromOutput: boolean
): number | undefined {
  if (!model) return undefined;
  const key = model.toLowerCase().replace(/^models\//, "");
  const rate = MODEL_PRICING_PER_1M[key];
  if (!rate) return undefined;
  const inTok = inputTokens ?? 0;
  const outTok = (outputTokens ?? 0) + (thoughtSeparateFromOutput ? (thoughtTokens ?? 0) : 0);
  const cost = (inTok / 1_000_000) * rate.input + (outTok / 1_000_000) * rate.output;
  return Math.round(cost * 1e8) / 1e8;
}

function extractGoogleUsage(json: any, model: string): AiTelemetry {
  const meta = json?.usageMetadata;
  if (!meta) return {};
  const inputTokens = Number.isFinite(Number(meta.promptTokenCount)) ? Number(meta.promptTokenCount) : undefined;
  const outputTokens = Number.isFinite(Number(meta.candidatesTokenCount)) ? Number(meta.candidatesTokenCount) : undefined;
  const thoughtTokens = Number.isFinite(Number(meta.thoughtsTokenCount)) ? Number(meta.thoughtsTokenCount) : undefined;
  const totalTokens = Number.isFinite(Number(meta.totalTokenCount))
    ? Number(meta.totalTokenCount)
    : inputTokens !== undefined || outputTokens !== undefined || thoughtTokens !== undefined
      ? (inputTokens ?? 0) + (outputTokens ?? 0) + (thoughtTokens ?? 0)
      : undefined;
  const costUsd = estimateCostUsd(model, inputTokens, outputTokens, thoughtTokens, true);
  return { inputTokens, outputTokens, thoughtTokens, totalTokens, costUsd };
}

function extractOpenAiUsage(completion: any, model: string): AiTelemetry {
  const u = completion?.usage;
  if (!u) return {};
  const inputTokens = Number.isFinite(Number(u.prompt_tokens)) ? Number(u.prompt_tokens) : undefined;
  const outputTokens = Number.isFinite(Number(u.completion_tokens)) ? Number(u.completion_tokens) : undefined;
  const thoughtTokens = Number.isFinite(Number(u.completion_tokens_details?.reasoning_tokens))
    ? Number(u.completion_tokens_details.reasoning_tokens)
    : undefined;
  const totalTokens = Number.isFinite(Number(u.total_tokens)) ? Number(u.total_tokens) : undefined;
  const costUsd = estimateCostUsd(model, inputTokens, outputTokens, thoughtTokens, false);
  return { inputTokens, outputTokens, thoughtTokens, totalTokens, costUsd };
}

const VoteJsonSchema = z.object({
  side: z.preprocess(
    (v) => (typeof v === "string" ? v.trim().toUpperCase() : v),
    z.enum(["BUY", "SELL", "HOLD"])
  ),
  confidence: z.coerce.number(),
  reasoning: z.string(),
});

export function hold(reason: string, model?: string, telemetry?: AiTelemetry): AgentVote {
  return {
    side: "HOLD",
    confidence: 0,
    reasoning: reason,
    ...(model ? { model } : {}),
    ...(telemetry ?? {}),
    fallback: true,
  };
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
  model: string,
  prompt: string,
  timeoutMs: number,
  tag: string
): Promise<AgentVote> {
  const baseUrl = ai.baseUrl;
  if (!baseUrl) {
    return hold(`No AI base URL configured — defaulting HOLD${tag}`);
  }
  const cleanBase = baseUrl.replace(/\/+$/, "").replace(/\/v1beta$/, "");
  const targetModel = model || "gemini-helium";
  const url = `${cleanBase}/v1beta/models/${targetModel}:generateContent?key=${ai.apiKey}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = Date.now();
  const fullPrompt = `${SYSTEM_PROMPT}\n\nUser: ${prompt}`;

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              { text: fullPrompt },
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

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      const err = new Error(`Google AI API error (${res.status}): ${text.slice(0, 160)}`);
      (err as any).status = res.status;
      throw err;
    }

    const json = (await res.json()) as any;
    const latencyMs = Date.now() - startedAt;
    const usage = extractGoogleUsage(json, targetModel);
    const telemetry: AiTelemetry = { ...usage, prompt: fullPrompt, latencyMs };
    const parts: any[] = json?.candidates?.[0]?.content?.parts ?? [];
    const text = parts
      .filter((p) => !p?.thought && typeof p?.text === "string")
      .map((p) => p.text)
      .join("");
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return hold(`AI returned invalid JSON — defaulting HOLD${tag}`, targetModel, telemetry);
    }

    const safe = VoteJsonSchema.safeParse(parsed);
    if (!safe.success) {
      return hold(`AI returned invalid decision format — defaulting HOLD${tag}`, targetModel, telemetry);
    }

    return {
      side: safe.data.side,
      confidence: clampConfidence(safe.data.confidence),
      reasoning: safe.data.reasoning.trim() || "No reasoning provided",
      model: targetModel,
      ...telemetry,
    };
  } finally {
    clearTimeout(timer);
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
    err?.status === 503 ||
    /\b429\b|\b503\b/.test(raw) ||
    /provider.?overloaded/.test(raw) ||
    /capacity.?exhausted/.test(raw) ||
    /rate.?limit/.test(raw) ||
    /unavailable/.test(raw)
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

  const primaryModel = ai.model?.trim() || (isGoogleAi(ai.baseUrl) ? "gemini-helium" : "gpt-4o-mini");
  const modelsToTry: string[] = [primaryModel];
  if (fallbackModel?.trim() && fallbackModel.trim() !== primaryModel) {
    modelsToTry.push(fallbackModel.trim());
  }

  let lastError: any = null;
  let lastModel: string | undefined;

  for (const model of modelsToTry) {
    lastModel = model;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const isLastAttempt = attempt === maxRetries;

      if (isGoogleAi(ai.baseUrl)) {
        try {
          return await googleAiVote(ai, model, prompt, timeoutMs, tag);
        } catch (err: any) {
          lastError = err;
          if (!isProviderOverloaded(err) || isLastAttempt) {
            break;
          }

          const delay = baseDelayMs * Math.pow(2, attempt);
          console.warn(`[aiVote] ${model} overloaded (attempt ${attempt + 1}/${maxRetries + 1}), retrying in ${delay}ms`);
          await sleep(delay);
          continue;
        }
      } else {
        const OpenAI = (await import("openai")).default;
        const client = new OpenAI({
          baseURL: ai.baseUrl,
          apiKey: ai.apiKey,
          timeout: timeoutMs,
          maxRetries: 0,
        });

        try {
          const startedAt = Date.now();
          const fullPrompt = `${SYSTEM_PROMPT}\n\nUser: ${prompt}`;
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

          const latencyMs = Date.now() - startedAt;
          const usage = extractOpenAiUsage(completion, model);
          const telemetry: AiTelemetry = { ...usage, prompt: fullPrompt, latencyMs };
          const content = completion.choices[0]?.message?.content ?? "";
          let json: unknown;
          try {
            json = JSON.parse(content);
          } catch {
            return hold(`AI returned invalid JSON — defaulting HOLD${tag}`, model, telemetry);
          }

          const parsed = VoteJsonSchema.safeParse(json);
          if (!parsed.success) {
            return hold(`AI returned invalid decision format — defaulting HOLD${tag}`, model, telemetry);
          }

          return {
            side: parsed.data.side,
            confidence: clampConfidence(parsed.data.confidence),
            reasoning: parsed.data.reasoning.trim() || "No reasoning provided",
            model,
            ...telemetry,
          };
        } catch (err: any) {
          lastError = err;
          if (!isProviderOverloaded(err) || isLastAttempt) {
            break;
          }

          const delay = baseDelayMs * Math.pow(2, attempt);
          console.warn(`[aiVote] ${model} overloaded (attempt ${attempt + 1}/${maxRetries + 1}), retrying in ${delay}ms`);
          await sleep(delay);
          continue;
        }
      }
    }
  }

  const raw = String(lastError?.message ?? "unknown error");
  const isTimeout =
    lastError?.name === "APIConnectionTimeoutError" ||
    lastError?.name === "AbortError" ||
    /timed? ?out|aborted/i.test(raw);
  const reason = isTimeout ? "AI request timed out" : `AI error: ${raw.slice(0, 160)}`;
  return hold(`${reason} — defaulting HOLD${tag}`, lastModel, { prompt: `${SYSTEM_PROMPT}\n\nUser: ${prompt}` });
}

export interface CoinPick extends AiTelemetry {
  symbol: string;
  confidence: number;
  reasoning: string;
  model?: string;
  fallback?: boolean;
}

const CoinPickSchema = z.object({
  symbol: z.preprocess(
    (v) => (typeof v === "string" ? v.trim().toUpperCase() : v),
    z.string().min(4).max(20)
  ),
  confidence: z.coerce.number(),
  reasoning: z.string(),
});

const SCANNER_SYSTEM_PROMPT =
  'You are a crypto market coin selector. Pick the single best USDT trading pair from the provided candidates for short-term analysis based on liquidity, clean room to move inside its 24h range (avoid exhausted spikes or vertical dumps), and trading mode. Reply ONLY with JSON: {"symbol":"BTCUSDT","confidence":0..1,"reasoning":"short explanation"}.';

/**
 * Ask the configured LLM to choose the best candidate USDT pair.
 * Reuses the same Google AI / OpenAI routing, retry/backoff, and fallback model logic as aiVote.
 */
export async function aiPickCoin(
  ai: AiConfig,
  candidates: string[],
  prompt: string,
  opts: { timeoutMs?: number; retry?: RetryOpts } = {}
): Promise<CoinPick> {
  const defaultSymbol = candidates[0] ?? "BTCUSDT";
  const fallbackPick = (reason: string, model?: string, telemetry?: AiTelemetry): CoinPick => ({
    symbol: defaultSymbol,
    confidence: 0,
    reasoning: reason,
    ...(model ? { model } : {}),
    ...(telemetry ?? {}),
    fallback: true,
  });

  if (candidates.length === 0) {
    return fallbackPick("No candidate coins available — defaulting to BTCUSDT");
  }
  if (!ai.apiKey) {
    return fallbackPick(`No AI API key configured — defaulting to ${defaultSymbol}`);
  }

  const allowed = new Set(candidates.map((c) => c.toUpperCase()));
  const timeoutMs = opts.timeoutMs ?? 20000;
  const maxRetries = opts.retry?.maxRetries ?? 3;
  const baseDelayMs = opts.retry?.baseDelayMs ?? 2000;
  const fallbackModel = opts.retry?.fallbackModel;

  const primaryModel = ai.model?.trim() || (isGoogleAi(ai.baseUrl) ? "gemini-helium" : "gpt-4o-mini");
  const modelsToTry: string[] = [primaryModel];
  if (fallbackModel?.trim() && fallbackModel.trim() !== primaryModel) {
    modelsToTry.push(fallbackModel.trim());
  }

  let lastError: any = null;
  let lastModel: string | undefined;

  for (const model of modelsToTry) {
    lastModel = model;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const isLastAttempt = attempt === maxRetries;

      if (isGoogleAi(ai.baseUrl)) {
        const cleanBase = (ai.baseUrl ?? "").replace(/\/+$/, "").replace(/\/v1beta$/, "");
        const url = `${cleanBase}/v1beta/models/${model}:generateContent?key=${ai.apiKey}`;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        const startedAt = Date.now();
        const fullPrompt = `${SCANNER_SYSTEM_PROMPT}\n\nUser: ${prompt}`;
        try {
          const res = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              contents: [{ parts: [{ text: fullPrompt }] }],
              generationConfig: {
                temperature: ai.temperature,
                responseMimeType: "application/json",
                responseSchema: {
                  type: "OBJECT",
                  properties: {
                    symbol: { type: "STRING", enum: candidates },
                    confidence: { type: "NUMBER" },
                    reasoning: { type: "STRING" },
                  },
                  required: ["symbol", "confidence", "reasoning"],
                },
              },
            }),
            signal: controller.signal,
          });
          if (!res.ok) {
            const text = await res.text().catch(() => "");
            const err = new Error(`Google AI API error (${res.status}): ${text.slice(0, 160)}`);
            (err as any).status = res.status;
            throw err;
          }
          const json = (await res.json()) as any;
          const latencyMs = Date.now() - startedAt;
          const usage = extractGoogleUsage(json, model);
          const telemetry: AiTelemetry = { ...usage, prompt: fullPrompt, latencyMs };
          const parts: any[] = json?.candidates?.[0]?.content?.parts ?? [];
          const text = parts
            .filter((p) => !p?.thought && typeof p?.text === "string")
            .map((p) => p.text)
            .join("");
          let parsed: unknown;
          try {
            parsed = JSON.parse(text);
          } catch {
            return fallbackPick(`AI returned invalid JSON — picked top candidate ${defaultSymbol}`, model, telemetry);
          }
          const safe = CoinPickSchema.safeParse(parsed);
          if (!safe.success || !allowed.has(safe.data.symbol)) {
            return fallbackPick(`AI returned invalid symbol — picked top candidate ${defaultSymbol}`, model, telemetry);
          }
          return {
            symbol: safe.data.symbol,
            confidence: clampConfidence(safe.data.confidence),
            reasoning: safe.data.reasoning.trim() || `Selected ${safe.data.symbol}`,
            model,
            ...telemetry,
          };
        } catch (err: any) {
          lastError = err;
          if (!isProviderOverloaded(err) || isLastAttempt) break;
          const delay = baseDelayMs * Math.pow(2, attempt);
          console.warn(`[aiPickCoin] ${model} overloaded (attempt ${attempt + 1}/${maxRetries + 1}), retrying in ${delay}ms`);
          await sleep(delay);
        } finally {
          clearTimeout(timer);
        }
      } else {
        const OpenAI = (await import("openai")).default;
        const client = new OpenAI({
          baseURL: ai.baseUrl,
          apiKey: ai.apiKey,
          timeout: timeoutMs,
          maxRetries: 0,
        });
        try {
          const startedAt = Date.now();
          const fullPrompt = `${SCANNER_SYSTEM_PROMPT}\n\nUser: ${prompt}`;
          const completion = await client.chat.completions.create({
            model,
            temperature: ai.temperature,
            response_format: { type: "json_object" },
            messages: [
              { role: "system", content: SCANNER_SYSTEM_PROMPT },
              { role: "user", content: prompt },
            ],
          });
          const latencyMs = Date.now() - startedAt;
          const usage = extractOpenAiUsage(completion, model);
          const telemetry: AiTelemetry = { ...usage, prompt: fullPrompt, latencyMs };
          const content = completion.choices[0]?.message?.content ?? "";
          let json: unknown;
          try {
            json = JSON.parse(content);
          } catch {
            return fallbackPick(`AI returned invalid JSON — picked top candidate ${defaultSymbol}`, model, telemetry);
          }
          const safe = CoinPickSchema.safeParse(json);
          if (!safe.success || !allowed.has(safe.data.symbol)) {
            return fallbackPick(`AI returned invalid symbol — picked top candidate ${defaultSymbol}`, model, telemetry);
          }
          return {
            symbol: safe.data.symbol,
            confidence: clampConfidence(safe.data.confidence),
            reasoning: safe.data.reasoning.trim() || `Selected ${safe.data.symbol}`,
            model,
            ...telemetry,
          };
        } catch (err: any) {
          lastError = err;
          if (!isProviderOverloaded(err) || isLastAttempt) break;
          const delay = baseDelayMs * Math.pow(2, attempt);
          console.warn(`[aiPickCoin] ${model} overloaded (attempt ${attempt + 1}/${maxRetries + 1}), retrying in ${delay}ms`);
          await sleep(delay);
        }
      }
    }
  }

  const raw = String(lastError?.message ?? "unknown error");
  const isTimeout =
    lastError?.name === "APIConnectionTimeoutError" ||
    lastError?.name === "AbortError" ||
    /timed? ?out|aborted/i.test(raw);
  const reason = isTimeout ? "AI request timed out" : `AI error: ${raw.slice(0, 160)}`;
  return fallbackPick(`${reason} — picked top candidate ${defaultSymbol}`, lastModel, { prompt: `${SCANNER_SYSTEM_PROMPT}\n\nUser: ${prompt}` });
}

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

export interface ChatResult extends AiTelemetry {
  text: string;
  model?: string;
  fallback?: boolean;
  error?: string;
}

/**
 * Normalize multi-turn chat history so providers with strict role alternation
 * (notably Gemini generateContent) always receive user-first, alternating turns.
 */
export function normalizeChatTurns(turns: ChatTurn[]): ChatTurn[] {
  const cleaned = turns
    .map((t) => ({ role: t.role, content: (t.content ?? "").trim() }))
    .filter((t) => t.content.length > 0);

  const merged: ChatTurn[] = [];
  for (const turn of cleaned) {
    if (merged.length === 0) {
      if (turn.role !== "user") continue; // Gemini requires starting with user
      merged.push(turn);
      continue;
    }
    const prev = merged[merged.length - 1];
    if (prev.role === turn.role) {
      prev.content = `${prev.content}\n\n${turn.content}`;
    } else {
      merged.push(turn);
    }
  }
  return merged;
}

/**
 * Multi-turn conversational AI call for Ask Nova.
 * Reuses the same Google AI / OpenAI routing, retry/backoff, and fallback model logic as aiVote.
 */
export async function aiChat(
  ai: AiConfig,
  systemPrompt: string,
  turns: ChatTurn[],
  opts: { timeoutMs?: number; retry?: RetryOpts; maxOutputTokens?: number } = {}
): Promise<ChatResult> {
  if (!ai.apiKey) {
    return { text: "", fallback: true, error: "No AI API key configured" };
  }

  const normalizedTurns = normalizeChatTurns(turns);
  if (normalizedTurns.length === 0) {
    return { text: "", fallback: true, error: "Empty prompt" };
  }

  const timeoutMs = opts.timeoutMs ?? 35000;
  const maxRetries = opts.retry?.maxRetries ?? 2;
  const baseDelayMs = opts.retry?.baseDelayMs ?? 1500;
  const fallbackModel = opts.retry?.fallbackModel;
  // Thinking models (e.g. Gemini) count thought tokens inside maxOutputTokens;
  // keep headroom generous so thought tokens never starve the visible answer.
  const maxOutputTokens = opts.maxOutputTokens ?? 4096;

  const primaryModel = ai.model?.trim() || (isGoogleAi(ai.baseUrl) ? "gemini-helium" : "gpt-4o-mini");
  const modelsToTry: string[] = [primaryModel];
  if (fallbackModel?.trim() && fallbackModel.trim() !== primaryModel) {
    modelsToTry.push(fallbackModel.trim());
  }

  let lastError: any = null;
  let lastModel: string | undefined;

  for (const model of modelsToTry) {
    lastModel = model;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const isLastAttempt = attempt === maxRetries;

      if (isGoogleAi(ai.baseUrl)) {
        const cleanBase = (ai.baseUrl ?? "").replace(/\/+$/, "").replace(/\/v1beta$/, "");
        const url = `${cleanBase}/v1beta/models/${model}:generateContent?key=${ai.apiKey}`;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        const startedAt = Date.now();
        try {
          const contents = normalizedTurns.map((t) => ({
            role: t.role === "assistant" ? "model" : "user",
            parts: [{ text: t.content }],
          }));
          const res = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: systemPrompt }] },
              contents,
              generationConfig: {
                temperature: Math.min(ai.temperature ?? 0.5, 0.7),
                maxOutputTokens: Math.max(maxOutputTokens, 2048),
              },
            }),
            signal: controller.signal,
          });
          if (!res.ok) {
            const errText = await res.text().catch(() => "");
            const err = new Error(`Google AI API error (${res.status}): ${errText.slice(0, 220)}`);
            (err as any).status = res.status;
            throw err;
          }
          const json = (await res.json()) as any;
          const latencyMs = Date.now() - startedAt;
          const usage = extractGoogleUsage(json, model);
          const candidate = json?.candidates?.[0];
          const parts: any[] = candidate?.content?.parts ?? [];
          const text = parts
            .filter((p) => !p?.thought && typeof p?.text === "string")
            .map((p) => p.text)
            .join("")
            .trim();
          if (!text) {
            const finish = candidate?.finishReason ?? json?.promptFeedback?.blockReason ?? "EMPTY";
            throw new Error(`Empty response from Google AI (${finish}, thoughtTokens=${usage.thoughtTokens ?? 0})`);
          }
          return { text, model, ...usage, latencyMs };
        } catch (err: any) {
          lastError = err;
          console.warn(
            `[aiChat] ${model} attempt ${attempt + 1}/${maxRetries + 1} failed:`,
            String(err?.message ?? err).slice(0, 220)
          );
          if (!isProviderOverloaded(err) || isLastAttempt) break;
          await sleep(baseDelayMs * Math.pow(2, attempt));
        } finally {
          clearTimeout(timer);
        }
      } else {
        const OpenAI = (await import("openai")).default;
        const client = new OpenAI({
          baseURL: ai.baseUrl,
          apiKey: ai.apiKey,
          timeout: timeoutMs,
          maxRetries: 0,
        });
        try {
          const startedAt = Date.now();
          const completion = await client.chat.completions.create({
            model,
            temperature: Math.min(ai.temperature ?? 0.5, 0.7),
            max_tokens: maxOutputTokens,
            messages: [
              { role: "system", content: systemPrompt },
              ...normalizedTurns.map((t) => ({ role: t.role, content: t.content })),
            ],
          });
          const latencyMs = Date.now() - startedAt;
          const usage = extractOpenAiUsage(completion, model);
          const text = (completion.choices[0]?.message?.content ?? "").trim();
          if (!text) {
            const finish = completion.choices[0]?.finish_reason ?? "EMPTY";
            throw new Error(`Empty response from AI provider (${finish})`);
          }
          return { text, model, ...usage, latencyMs };
        } catch (err: any) {
          lastError = err;
          console.warn(
            `[aiChat] ${model} attempt ${attempt + 1}/${maxRetries + 1} failed:`,
            String(err?.message ?? err).slice(0, 220)
          );
          if (!isProviderOverloaded(err) || isLastAttempt) break;
          await sleep(baseDelayMs * Math.pow(2, attempt));
        }
      }
    }
  }

  const raw = String(lastError?.message ?? "unknown error");
  return {
    text: "",
    model: lastModel,
    fallback: true,
    error: raw.slice(0, 180),
  };
}

