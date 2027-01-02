import { FastifyInstance } from "fastify";
import { z } from "zod";
import { authenticate } from "../../middleware/auth";
import { resolveUserAdminAccess } from "../../middleware/admin";
import { query } from "../../db/client";
import { env } from "../../config/env";
import { decryptOrUndefined, type AiConfig } from "../../agents/context";
import { aiChat, type ChatTurn } from "../../agents/ai";
import { getActiveGuardEvent } from "../../agents/events/queries";
import { getQueues } from "../../bull/queues";
import { buildNoEntryDiagnosis } from "../admin/admin-core";
import {
  ALL_QUICK_PROMPTS,
  ASSISTANT_NAME,
  ASSISTANT_TITLE,
  buildLocalFallbackReply,
  buildNovaSystemPrompt,
  detectChatScopes,
  extractPriceSymbolsFromQuestion,
  formatSnapshotForPrompt,
  type ChatScope,
  type ChatSnapshot,
  type LivePriceQuote,
} from "./chat-core";

const MessageBodySchema = z.object({
  message: z.string().trim().min(1, "Message cannot be empty").max(1500, "Message is too long"),
  inputMode: z.enum(["text", "voice"]).optional().default("text"),
  voiceReply: z.boolean().optional().default(false),
});

const ALLOWED_QUEUE_NAMES = [
  "scanner-agent",
  "ta-agent",
  "sentiment-agent",
  "super-agent",
  "execution-agent",
  "reporter-agent",
  "event-monitor",
] as const;

function getQueueByName(name: (typeof ALLOWED_QUEUE_NAMES)[number]) {
  const q = getQueues();
  switch (name) {
    case "scanner-agent":
      return q.scannerQueue;
    case "ta-agent":
      return q.taQueue;
    case "sentiment-agent":
      return q.sentimentQueue;
    case "super-agent":
      return q.superQueue;
    case "execution-agent":
      return q.executionQueue;
    case "reporter-agent":
      return q.reporterQueue;
    case "event-monitor":
      return q.eventMonitorQueue;
  }
}

function loadAiConfigFromSettings(settingsRow: any | null): AiConfig {
  const baseUrl =
    settingsRow?.nova_ai_base_url ||
    settingsRow?.ai_base_url ||
    env.AI_BASE_URL;
  const isGoogle = Boolean(baseUrl && baseUrl.includes("generativelanguage.googleapis.com"));
  const aiApiKey =
    decryptOrUndefined(settingsRow?.nova_ai_api_key_enc) ||
    decryptOrUndefined(settingsRow?.ai_api_key_enc) ||
    env.AI_API_KEY;
  const tempRaw = Number(settingsRow?.ai_temperature ?? env.AI_TEMPERATURE);
  return {
    baseUrl,
    model:
      settingsRow?.nova_ai_model ||
      settingsRow?.ai_model ||
      env.AI_MODEL ||
      (isGoogle ? "gemini-helium" : "gpt-4o-mini"),
    fallbackModel:
      settingsRow?.nova_ai_fallback_model ||
      settingsRow?.ai_fallback_model ||
      env.AI_FALLBACK_MODEL,
    apiKey: aiApiKey,
    temperature: Number.isFinite(tempRaw) ? tempRaw : 0.5,
  };
}

function sanitizeSettingsRow(s: any | null): Record<string, unknown> | null {
  if (!s) return null;
  return {
    binanceMode: s.binance_mode,
    testnet: Boolean(s.testnet),
    paused: Boolean(s.paused),
    hasBinanceKey: Boolean(s.binance_api_key_enc),
    hasFuturesKey: Boolean(s.binance_futures_api_key_enc),
    hasAiKey: Boolean(s.ai_api_key_enc || env.AI_API_KEY),
    aiModel: s.ai_model || env.AI_MODEL || null,
    autoPickEnabled: Boolean(s.auto_pick_enabled),
    autoPickIntervalMins: Number(s.auto_pick_interval_mins ?? 10),
    autoPickLastRunAt: s.auto_pick_last_run_at ?? null,
    riskMaxAllocationPct: Number(s.risk_max_allocation_pct ?? 10),
    riskMaxOpenPositions: Number(s.risk_max_open_positions ?? 5),
    riskMaxLeverage: Number(s.risk_max_leverage ?? 5),
    riskDailyDrawdownKillPct: Number(s.risk_daily_drawdown_kill_pct ?? 5),
    riskSlPct: Number(s.risk_sl_pct ?? 2),
    riskTpPct: Number(s.risk_tp_pct ?? 4),
    eventGuardEnabled: s.event_guard_enabled !== false,
    eventMonitorEnabled: Boolean(s.event_monitor_enabled),
    eventAllocationPct: Number(s.event_allocation_pct ?? 5),
  };
}

async function fetchLiveBinanceQuotes(
  symbols: string[],
  testnet: boolean
): Promise<LivePriceQuote[]> {
  const unique = Array.from(
    new Set(symbols.map((s) => s.trim().toUpperCase()).filter((s) => /^[A-Z0-9]{4,16}$/.test(s)))
  ).slice(0, 10);
  if (unique.length === 0) return [];

  const primaryBase = testnet ? env.BINANCE_TESTNET_REST_URL : env.BINANCE_REST_URL;
  const primarySource: LivePriceQuote["source"] = testnet ? "binance-testnet" : "binance-mainnet";
  const fallbackBase = env.BINANCE_REST_URL;

  const fetchOne = async (
    base: string,
    source: LivePriceQuote["source"],
    sym: string
  ): Promise<LivePriceQuote | null> => {
    try {
      const url = `${base.replace(/\/+$/, "")}/api/v3/ticker/24hr?symbol=${encodeURIComponent(sym)}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(4500) });
      if (!res.ok) return null;
      const d = (await res.json()) as any;
      const price = Number(d?.lastPrice);
      if (!Number.isFinite(price) || price <= 0) return null;
      const chg = Number(d?.priceChangePercent);
      const hi = Number(d?.highPrice);
      const lo = Number(d?.lowPrice);
      return {
        symbol: sym,
        price,
        ...(Number.isFinite(chg) ? { changePct24h: Math.round(chg * 100) / 100 } : {}),
        ...(Number.isFinite(hi) && hi > 0 ? { high24h: hi } : {}),
        ...(Number.isFinite(lo) && lo > 0 ? { low24h: lo } : {}),
        source,
      };
    } catch {
      return null;
    }
  };

  const results = await Promise.all(
    unique.map(async (sym) => {
      const first = await fetchOne(primaryBase, primarySource, sym);
      if (first) return first;
      if (testnet && fallbackBase !== primaryBase) {
        return fetchOne(fallbackBase, "binance-mainnet", sym);
      }
      return null;
    })
  );

  return results.filter((q): q is LivePriceQuote => q !== null);
}

async function buildChatSnapshot(
  userId: string,
  userEmail: string,
  isAdmin: boolean,
  scopes: ChatScope[],
  requestedSymbols: string[] = []
): Promise<{ snapshot: ChatSnapshot; settingsRow: any | null }> {
  const scopeSet = new Set(scopes);
  const settingsRows = (await query("SELECT * FROM user_settings WHERE user_id = $1 LIMIT 1", [
    userId,
  ])) as any[];
  const settingsRow = settingsRows[0] ?? null;

  const snapshot: ChatSnapshot = {
    generatedAt: new Date().toISOString(),
    userEmail,
    isAdmin,
    scopes,
    settings: sanitizeSettingsRow(settingsRow),
  };

  const tasks: Promise<void>[] = [];

  if (scopeSet.has("positions") || scopeSet.has("diagnosis")) {
    tasks.push(
      (async () => {
        const [countsRows, activeRows, closedRows] = await Promise.all([
          query(
            `SELECT
               COUNT(*) FILTER (WHERE status = 'open')::int AS open_count,
               COUNT(*) FILTER (WHERE status = 'pending')::int AS pending_count,
               COUNT(*) FILTER (WHERE status = 'closed')::int AS closed_count,
               COUNT(*) FILTER (WHERE status = 'canceled')::int AS canceled_count,
               COALESCE(SUM(pnl::numeric) FILTER (WHERE status = 'closed' AND COALESCE(exclude_from_pnl, false) = false), 0) AS included_pnl,
               COALESCE(SUM(pnl::numeric) FILTER (WHERE status = 'closed' AND COALESCE(exclude_from_pnl, false) = true), 0) AS excluded_pnl
             FROM positions
             WHERE user_id = $1`,
            [userId]
          ) as Promise<any[]>,
          query(
            `SELECT symbol, market, side, status, entry_price, quantity, leverage, margin_type,
                    sl_price, tp_price, sl_placed, tp_placed, protection_error, sr_note, pnl, opened_at
             FROM positions
             WHERE user_id = $1 AND status IN ('open', 'pending')
             ORDER BY opened_at DESC
             LIMIT 15`,
            [userId]
          ) as Promise<any[]>,
          query(
            `SELECT symbol, market, side, status, entry_price, exit_price, quantity, leverage,
                    close_reason, exclude_from_pnl, pnl, opened_at, closed_at
             FROM positions
             WHERE user_id = $1 AND status IN ('closed', 'canceled')
             ORDER BY COALESCE(closed_at, opened_at) DESC
             LIMIT 12`,
            [userId]
          ) as Promise<any[]>,
        ]);
        const c = countsRows[0] ?? {};
        snapshot.positions = {
          openCount: Number(c.open_count ?? 0),
          pendingCount: Number(c.pending_count ?? 0),
          closedCount: Number(c.closed_count ?? 0),
          canceledCount: Number(c.canceled_count ?? 0),
          includedClosedPnl: Number(c.included_pnl ?? 0),
          excludedClosedPnl: Number(c.excluded_pnl ?? 0),
          active: activeRows,
          recentClosed: closedRows,
        };
      })()
    );
  }

  if (scopeSet.has("orders")) {
    tasks.push(
      (async () => {
        snapshot.orders = (await query(
          `SELECT symbol, market, side, type, price, quantity, filled_qty, status, exchange_order_id, created_at
           FROM orders
           WHERE user_id = $1
           ORDER BY created_at DESC
           LIMIT 20`,
          [userId]
        )) as any[];
      })()
    );
  }

  if (scopeSet.has("decisions") || scopeSet.has("diagnosis")) {
    tasks.push(
      (async () => {
        snapshot.decisions = (await query(
          `SELECT run_id, symbol, agent, side, confidence, executed, model, total_tokens, cost_usd, latency_ms,
                  LEFT(reasoning, 400) AS reasoning,
                  LEFT(prompt, 1200) AS prompt_excerpt,
                  created_at
           FROM decision_traces
           WHERE user_id = $1
           ORDER BY created_at DESC
           LIMIT 20`,
          [userId]
        )) as any[];
      })()
    );
  }

  if (scopeSet.has("notifications") || scopeSet.has("diagnosis")) {
    tasks.push(
      (async () => {
        snapshot.notifications = (await query(
          `SELECT event_type, title, LEFT(body, 220) AS body, created_at
           FROM notifications
           WHERE user_id = $1
           ORDER BY created_at DESC
           LIMIT 20`,
          [userId]
        )) as any[];
      })()
    );
  }

  if (scopeSet.has("events") || scopeSet.has("diagnosis")) {
    tasks.push(
      (async () => {
        const [activeGuard, upcomingRows, runsRows] = await Promise.all([
          getActiveGuardEvent(userId).catch(() => null),
          query(
            `SELECT title, category, impact, start_at, pre_buffer_mins, post_window_mins, enabled
             FROM market_events
             WHERE (user_id IS NULL OR user_id = $1)
               AND start_at >= NOW() - INTERVAL '6 hours'
               AND start_at <= NOW() + INTERVAL '72 hours'
             ORDER BY start_at ASC
             LIMIT 10`,
            [userId]
          ).catch(() => []) as Promise<any[]>,
          query(
            `SELECT status, checks_count, last_check_at, LEFT(last_note, 160) AS last_note,
                    selected_symbol, selected_market, selected_side, trade_executed, updated_at
             FROM event_monitor_runs
             WHERE user_id = $1
             ORDER BY updated_at DESC
             LIMIT 5`,
            [userId]
          ).catch(() => []) as Promise<any[]>,
        ]);
        snapshot.events = {
          activeGuardEvent: activeGuard
            ? {
                title: (activeGuard as any).title,
                category: (activeGuard as any).category,
                impact: (activeGuard as any).impact,
                startAt: (activeGuard as any).start_at,
              }
            : null,
          upcoming: upcomingRows,
          recentRuns: runsRows,
        };
      })()
    );
  }

  if (scopeSet.has("reports")) {
    tasks.push(
      (async () => {
        snapshot.reports = (await query(
          `SELECT period_start, period_end, balance, pnl_4h, open_positions, created_at
           FROM reports
           WHERE user_id = $1
           ORDER BY created_at DESC
           LIMIT 8`,
          [userId]
        )) as any[];
      })()
    );
  }

  if (scopeSet.has("queues") && isAdmin) {
    tasks.push(
      (async () => {
        snapshot.queues = await Promise.all(
          ALLOWED_QUEUE_NAMES.map(async (name) => {
            try {
              const q = getQueueByName(name);
              const counts = await q.getJobCounts("waiting", "active", "delayed", "completed", "failed");
              return { name, ok: true, counts };
            } catch (err: any) {
              return {
                name,
                ok: false,
                counts: { waiting: 0, active: 0, delayed: 0, completed: 0, failed: 0 },
                error: String(err?.message ?? "unavailable").slice(0, 100),
              };
            }
          })
        );
      })()
    );
  }

  await Promise.all(tasks);

  if (scopeSet.has("prices")) {
    const activeSymbols = (snapshot.positions?.active ?? [])
      .map((p) => String(p.symbol ?? "").toUpperCase())
      .filter(Boolean);
    const symbolsToFetch = Array.from(
      new Set([...requestedSymbols, ...activeSymbols, "BTCUSDT", "ETHUSDT", "SOLUSDT"])
    ).slice(0, 10);
    const quotes = await fetchLiveBinanceQuotes(symbolsToFetch, settingsRow?.testnet !== false);
    snapshot.prices = {
      fetchedAt: new Date().toISOString(),
      quotes,
    };
  }

  if (scopeSet.has("diagnosis")) {
    const hours = 12;
    const recentTracesRows = (await query(
      `SELECT
         COUNT(*)::int AS total,
         COUNT(*) FILTER (WHERE executed = true)::int AS executed_count,
         COUNT(*) FILTER (WHERE side = 'HOLD')::int AS hold_count,
         COUNT(*) FILTER (WHERE executed = false AND side <> 'HOLD')::int AS skipped_count
       FROM decision_traces
       WHERE user_id = $1 AND created_at >= NOW() - INTERVAL '12 hours'`,
      [userId]
    ).catch(() => [{}])) as any[];
    const t = recentTracesRows[0] ?? {};
    const failedJobs = snapshot.queues
      ? snapshot.queues.reduce((sum, q) => sum + Number(q.counts?.failed ?? 0), 0)
      : 0;
    const drawdownAlert = (snapshot.notifications ?? []).find(
      (n) => n.event_type === "DRAWDOWN_KILL"
    );

    snapshot.diagnosis = buildNoEntryDiagnosis({
      hours,
      paused: Boolean(settingsRow?.paused),
      autoPickEnabled: Boolean(settingsRow?.auto_pick_enabled),
      autoPickIntervalMins: Number(settingsRow?.auto_pick_interval_mins ?? 10),
      autoPickLastRunAt: settingsRow?.auto_pick_last_run_at
        ? new Date(settingsRow.auto_pick_last_run_at).toISOString()
        : null,
      openCount: snapshot.positions?.openCount ?? 0,
      pendingCount: snapshot.positions?.pendingCount ?? 0,
      maxOpenPositions: Number(settingsRow?.risk_max_open_positions ?? 5),
      activeGuardEventTitle: snapshot.events?.activeGuardEvent
        ? String(snapshot.events.activeGuardEvent.title ?? "")
        : null,
      drawdownTriggered: Boolean(drawdownAlert && settingsRow?.paused),
      drawdownReason: drawdownAlert ? String(drawdownAlert.body ?? "") : null,
      hasBinanceKey: Boolean(settingsRow?.binance_api_key_enc),
      hasAiKey: Boolean(settingsRow?.ai_api_key_enc || env.AI_API_KEY),
      recentTracesTotal: Number(t.total ?? 0),
      recentExecutedCount: Number(t.executed_count ?? 0),
      recentSkippedCount: Number(t.skipped_count ?? 0),
      recentHoldCount: Number(t.hold_count ?? 0),
      recentFailedJobsCount: failedJobs,
    });
  }

  return { snapshot, settingsRow };
}

export function chatRoutes(app: FastifyInstance, prefix = "") {
  app.get(
    `${prefix}/chat/info`,
    { preHandler: [authenticate] },
    async (request, reply) => {
      const userId = (request.user as { sub: string }).sub;
      const rows = (await query(
        "SELECT ai_api_key_enc, ai_model, nova_ai_api_key_enc, nova_ai_model FROM user_settings WHERE user_id = $1 LIMIT 1",
        [userId]
      )) as any[];
      const s = rows[0] ?? null;
      const dedicatedModel = Boolean(s?.nova_ai_model || s?.nova_ai_api_key_enc);
      return reply.send({
        ok: true,
        assistantName: ASSISTANT_NAME,
        assistantTitle: ASSISTANT_TITLE,
        greeting: `Hi! I'm ${ASSISTANT_NAME}. Ask me about your positions, PnL, live prices, alerts, AI decisions, or why no entries fired.`,
        aiConfigured: Boolean(s?.nova_ai_api_key_enc || s?.ai_api_key_enc || env.AI_API_KEY),
        model: s?.nova_ai_model || s?.ai_model || env.AI_MODEL || null,
        dedicatedModel,
        quickPrompts: ALL_QUICK_PROMPTS,
      });
    }
  );

  app.get(
    `${prefix}/chat/history`,
    { preHandler: [authenticate] },
    async (request, reply) => {
      const userId = (request.user as { sub: string }).sub;
      const rawLimit = Number((request.query as { limit?: string })?.limit ?? 40);
      const limit = Number.isFinite(rawLimit) ? Math.min(100, Math.max(1, Math.floor(rawLimit))) : 40;
      const rows = (await query(
        `SELECT id, role, content, input_mode, model, sources, input_tokens, output_tokens,
                total_tokens, cost_usd, latency_ms, created_at
         FROM chat_messages
         WHERE user_id = $1
         ORDER BY created_at DESC
         LIMIT $2`,
        [userId, limit]
      )) as any[];
      return reply.send({
        ok: true,
        assistantName: ASSISTANT_NAME,
        messages: rows.reverse(),
      });
    }
  );

  app.delete(
    `${prefix}/chat/history`,
    { preHandler: [authenticate] },
    async (request, reply) => {
      const userId = (request.user as { sub: string }).sub;
      await query("DELETE FROM chat_messages WHERE user_id = $1", [userId]);
      return reply.send({ ok: true });
    }
  );

  app.post(
    `${prefix}/chat/message`,
    { preHandler: [authenticate] },
    async (request, reply) => {
      const parsed = MessageBodySchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({
          ok: false,
          error: parsed.error.issues[0]?.message ?? "Invalid message",
        });
      }

      const userId = (request.user as { sub: string }).sub;
      const { message, inputMode, voiceReply } = parsed.data;
      const access = await resolveUserAdminAccess(userId);
      const scopes = detectChatScopes(message, access.isAdmin);

      // Load recent conversation history before saving the new turn
      const historyRows = (await query(
        `SELECT role, content
         FROM chat_messages
         WHERE user_id = $1
         ORDER BY created_at DESC
         LIMIT 8`,
        [userId]
      )) as { role: string; content: string }[];

      const { snapshot, settingsRow } = await buildChatSnapshot(
        userId,
        access.email,
        access.isAdmin,
        scopes,
        extractPriceSymbolsFromQuestion(message)
      );

      // Persist user message immediately
      const userInsert = (await query(
        `INSERT INTO chat_messages (user_id, role, content, input_mode, sources)
         VALUES ($1, 'user', $2, $3, '[]'::jsonb)
         RETURNING id, role, content, input_mode, model, sources, input_tokens, output_tokens,
                   total_tokens, cost_usd, latency_ms, created_at`,
        [userId, message, inputMode]
      )) as any[];

      const systemPrompt = `${buildNovaSystemPrompt(voiceReply)}\n\nLIVE DATA SNAPSHOT:\n${formatSnapshotForPrompt(snapshot)}`;
      const turns: ChatTurn[] = [
        ...historyRows
          .reverse()
          .filter((r) => r.role === "user" || r.role === "assistant")
          .map((r) => ({ role: r.role as "user" | "assistant", content: r.content.slice(0, 1200) })),
        { role: "user", content: message },
      ];

      const aiConfig = loadAiConfigFromSettings(settingsRow);
      const aiRes = await aiChat(aiConfig, systemPrompt, turns, {
        timeoutMs: 35000,
        maxOutputTokens: voiceReply ? 2048 : 4096,
      });

      const usedFallback = Boolean(aiRes.fallback || !aiRes.text);
      const answerText = usedFallback
        ? buildLocalFallbackReply(message, snapshot, voiceReply, aiRes.error)
        : aiRes.text;

      const assistantInsert = (await query(
        `INSERT INTO chat_messages
           (user_id, role, content, input_mode, model, sources, input_tokens, output_tokens,
            total_tokens, cost_usd, latency_ms)
         VALUES ($1, 'assistant', $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10)
         RETURNING id, role, content, input_mode, model, sources, input_tokens, output_tokens,
                   total_tokens, cost_usd, latency_ms, created_at`,
        [
          userId,
          answerText,
          voiceReply ? "voice" : "text",
          usedFallback ? "live-db-summary" : aiRes.model ?? null,
          JSON.stringify(scopes),
          aiRes.inputTokens ?? null,
          aiRes.outputTokens ?? null,
          aiRes.totalTokens ?? null,
          aiRes.costUsd ?? null,
          aiRes.latencyMs ?? null,
        ]
      )) as any[];

      return reply.send({
        ok: true,
        assistantName: ASSISTANT_NAME,
        assistantTitle: ASSISTANT_TITLE,
        userMessage: userInsert[0],
        message: assistantInsert[0],
        sources: scopes,
        fallback: usedFallback,
        ...(usedFallback && aiRes.error ? { aiError: aiRes.error } : {}),
      });
    }
  );
}
