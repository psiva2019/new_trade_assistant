import { FastifyInstance } from "fastify";
import { z } from "zod";
import { authenticate } from "../../middleware/auth";
import { query } from "../../db/client";
import { encrypt, decrypt, maskSecret } from "../../lib/encryption";
import { sendExpoPush } from "../../lib/push";
import { getActiveGuardEvent } from "../../agents/events/queries";

const SettingsSchema = z.object({
  binanceApiKey: z.string().min(1).optional(),
  binanceApiSecret: z.string().min(1).optional(),
  binanceFuturesApiKey: z.string().min(1).optional(),
  binanceFuturesApiSecret: z.string().min(1).optional(),
  binanceMode: z.enum(["SPOT", "FUTURES", "BOTH"]).default("SPOT"),
  testnet: z.boolean().default(true),
  aiBaseUrl: z.string().url().optional(),
  aiModel: z.string().optional(),
  aiFallbackModel: z.string().optional(),
  aiApiKey: z.string().optional(),
  aiTemperature: z.number().min(0).max(2).default(0.7),
  novaAiBaseUrl: z.string().url().optional().or(z.literal("")),
  novaAiModel: z.string().optional(),
  novaAiFallbackModel: z.string().optional(),
  novaAiApiKey: z.string().optional(),
  riskMaxAllocationPct: z.number().min(0).max(100).default(10),
  riskMaxOpenPositions: z.number().int().min(1).default(5),
  riskMaxLeverage: z.number().int().min(1).default(5),
  riskDailyDrawdownKillPct: z.number().min(0).max(100).default(5),
  riskSlPct: z.number().min(0).default(2),
  riskTpPct: z.number().min(0).default(4),
  autoPickEnabled: z.boolean().optional(),
  autoPickIntervalMins: z.number().int().min(1).max(1440).optional(),
  ntfyTopic: z.string().trim().max(120).optional(),
});

const AutoPickSchema = z.object({
  enabled: z.boolean().optional(),
  intervalMins: z.number().int().min(1).max(1440).optional(),
});

const PauseSchema = z.object({ paused: z.boolean() });

async function buildAutoPickStatus(userId: string) {
  const rows = (await query(
    `SELECT
       us.auto_pick_enabled,
       us.auto_pick_interval_mins,
       us.auto_pick_last_run_at,
       us.risk_max_open_positions,
       us.paused,
       us.event_guard_enabled,
       us.binance_mode,
       (
         SELECT COUNT(*)::int
         FROM positions p
         WHERE p.user_id = us.user_id AND p.status IN ('open', 'pending')
       ) AS open_positions
     FROM user_settings us
     WHERE us.user_id = $1`,
    [userId]
  )) as any[];
  if (rows.length === 0) return null;
  const s = rows[0];
  const autoPickEnabled = Boolean(s.auto_pick_enabled);
  const autoPickIntervalMins = Math.max(1, Number(s.auto_pick_interval_mins ?? 10));
  const autoPickLastRunAt = s.auto_pick_last_run_at
    ? new Date(s.auto_pick_last_run_at).toISOString()
    : null;
  const openPositions = Number(s.open_positions ?? 0);
  const maxOpenPositions = Math.max(1, Number(s.risk_max_open_positions ?? 5));
  const paused = Boolean(s.paused);
  const blockedByMaxPositions = openPositions >= maxOpenPositions;

  const eventGuardEnabled = s.event_guard_enabled !== false;
  let pausedByEventTitle: string | null = null;
  if (autoPickEnabled && !paused && eventGuardEnabled) {
    const activeEv = await getActiveGuardEvent(userId);
    if (activeEv) pausedByEventTitle = activeEv.title;
  }

  let nextRunAt: string | null = null;
  if (autoPickEnabled && !paused && !blockedByMaxPositions && !pausedByEventTitle) {
    if (autoPickLastRunAt) {
      const target = new Date(autoPickLastRunAt).getTime() + autoPickIntervalMins * 60_000;
      nextRunAt = new Date(Math.max(target, Date.now())).toISOString();
    } else {
      nextRunAt = new Date().toISOString();
    }
  }

  return {
    ok: true,
    autoPickEnabled,
    autoPickIntervalMins,
    autoPickLastRunAt,
    openPositions,
    maxOpenPositions,
    blockedByMaxPositions,
    paused,
    pausedByEventTitle,
    binanceMode: s.binance_mode,
    nextRunAt,
  };
}

function maskStored(encrypted: unknown): string | null {
  if (typeof encrypted !== "string" || encrypted.length === 0) return null;
  try {
    return maskSecret(decrypt(encrypted));
  } catch {
    return "****";
  }
}

export function settingsRoutes(app: FastifyInstance, prefix = "") {
  app.get(
    `${prefix}/settings`,
    { preHandler: [authenticate] },
    async (request, reply) => {
      const userId = (request.user as { sub: string }).sub;
      const rows = await query(
        "SELECT * FROM user_settings WHERE user_id = $1",
        [userId]
      );
      if (rows.length === 0) {
        return reply.send(null);
      }
      const s = rows[0] as any;
      return reply.send({
        id: s.id,
        binanceMode: s.binance_mode,
        testnet: s.testnet,
        aiBaseUrl: s.ai_base_url,
        aiModel: s.ai_model,
        aiFallbackModel: s.ai_fallback_model,
        aiTemperature: Number(s.ai_temperature),
        novaAiBaseUrl: s.nova_ai_base_url ?? null,
        novaAiModel: s.nova_ai_model ?? null,
        novaAiFallbackModel: s.nova_ai_fallback_model ?? null,
        riskMaxAllocationPct: Number(s.risk_max_allocation_pct),
        riskMaxOpenPositions: Number(s.risk_max_open_positions),
        riskMaxLeverage: Number(s.risk_max_leverage),
        riskDailyDrawdownKillPct: Number(s.risk_daily_drawdown_kill_pct),
        riskSlPct: Number(s.risk_sl_pct),
        riskTpPct: Number(s.risk_tp_pct),
        autoPickEnabled: Boolean(s.auto_pick_enabled),
        autoPickIntervalMins: Math.max(1, Number(s.auto_pick_interval_mins ?? 10)),
        autoPickLastRunAt: s.auto_pick_last_run_at ?? null,
        ntfyTopic: s.ntfy_topic ?? null,
        paused: s.paused,
        binanceApiKey: maskStored(s.binance_api_key_enc),
        binanceApiSecret: maskStored(s.binance_api_secret_enc),
        binanceFuturesApiKey: maskStored(s.binance_futures_api_key_enc),
        binanceFuturesApiSecret: maskStored(s.binance_futures_api_secret_enc),
        aiApiKey: maskStored(s.ai_api_key_enc),
        novaAiApiKey: maskStored(s.nova_ai_api_key_enc),
      });
    }
  );

  app.put(
    `${prefix}/settings`,
    { preHandler: [authenticate] },
    async (request, reply) => {
      const userId = (request.user as { sub: string }).sub;
      const parsed = SettingsSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: "Invalid settings", details: parsed.error.flatten() });
      }
      const data = parsed.data;

      const existingRows = (await query(
        "SELECT * FROM user_settings WHERE user_id = $1",
        [userId]
      )) as any[];
      const existing = existingRows[0];

      // Keys are write-only: omitted/blank means "keep existing".
      const keyEnc = data.binanceApiKey
        ? encrypt(data.binanceApiKey)
        : existing?.binance_api_key_enc;
      const secretEnc = data.binanceApiSecret
        ? encrypt(data.binanceApiSecret)
        : existing?.binance_api_secret_enc;
      if (!keyEnc || !secretEnc) {
        return reply.status(400).send({ error: "binanceApiKey and binanceApiSecret are required" });
      }

      const futuresKeyEnc = data.binanceFuturesApiKey
        ? encrypt(data.binanceFuturesApiKey)
        : existing?.binance_futures_api_key_enc ?? null;
      const futuresSecretEnc = data.binanceFuturesApiSecret
        ? encrypt(data.binanceFuturesApiSecret)
        : existing?.binance_futures_api_secret_enc ?? null;

      const aiKeyEnc = data.aiApiKey
        ? encrypt(data.aiApiKey)
        : existing?.ai_api_key_enc ?? null;

      const novaAiKeyEnc = data.novaAiApiKey
        ? encrypt(data.novaAiApiKey)
        : existing?.nova_ai_api_key_enc ?? null;

      const values = [
        userId,
        keyEnc,
        secretEnc,
        futuresKeyEnc,
        futuresSecretEnc,
        data.binanceMode,
        data.testnet,
        data.aiBaseUrl?.trim() || null,
        data.aiModel?.trim() || null,
        data.aiFallbackModel?.trim() || null,
        aiKeyEnc,
        data.aiTemperature,
        data.riskMaxAllocationPct,
        data.riskMaxOpenPositions,
        data.riskMaxLeverage,
        data.riskDailyDrawdownKillPct,
        data.riskSlPct,
        data.riskTpPct,
        data.autoPickEnabled ?? existing?.auto_pick_enabled ?? false,
        data.autoPickIntervalMins ?? existing?.auto_pick_interval_mins ?? 10,
        data.ntfyTopic !== undefined ? (data.ntfyTopic.trim() || null) : (existing?.ntfy_topic ?? null),
        data.novaAiBaseUrl?.trim() || null,
        data.novaAiModel?.trim() || null,
        data.novaAiFallbackModel?.trim() || null,
        novaAiKeyEnc,
      ];

      if (existing) {
        await query(
          `UPDATE user_settings SET
            binance_api_key_enc=$2, binance_api_secret_enc=$3,
            binance_futures_api_key_enc=$4, binance_futures_api_secret_enc=$5,
            binance_mode=$6, testnet=$7, ai_base_url=$8, ai_model=$9,
            ai_fallback_model=$10, ai_api_key_enc=$11, ai_temperature=$12,
            risk_max_allocation_pct=$13, risk_max_open_positions=$14,
            risk_max_leverage=$15, risk_daily_drawdown_kill_pct=$16,
            risk_sl_pct=$17, risk_tp_pct=$18,
            auto_pick_enabled=$19, auto_pick_interval_mins=$20,
            ntfy_topic=$21,
            nova_ai_base_url=$22, nova_ai_model=$23,
            nova_ai_fallback_model=$24, nova_ai_api_key_enc=$25,
            updated_at=NOW()
          WHERE user_id=$1`,
          values
        );
      } else {
        await query(
          `INSERT INTO user_settings
            (user_id, binance_api_key_enc, binance_api_secret_enc,
             binance_futures_api_key_enc, binance_futures_api_secret_enc,
             binance_mode, testnet, ai_base_url, ai_model, ai_fallback_model,
             ai_api_key_enc, ai_temperature,
             risk_max_allocation_pct, risk_max_open_positions, risk_max_leverage,
             risk_daily_drawdown_kill_pct, risk_sl_pct, risk_tp_pct,
             auto_pick_enabled, auto_pick_interval_mins, ntfy_topic,
             nova_ai_base_url, nova_ai_model, nova_ai_fallback_model, nova_ai_api_key_enc)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25)`,
          values
        );
      }

      return reply.send({ ok: true });
    }
  );

  // Auto-Pick scheduler status & quick configuration (from dashboard)
  app.get(
    `${prefix}/settings/auto-pick`,
    { preHandler: [authenticate] },
    async (request, reply) => {
      const userId = (request.user as { sub: string }).sub;
      const status = await buildAutoPickStatus(userId);
      if (!status) {
        return reply.status(400).send({ ok: false, error: "Settings not configured" });
      }
      return reply.send(status);
    }
  );

  app.post(
    `${prefix}/settings/auto-pick`,
    { preHandler: [authenticate] },
    async (request, reply) => {
      const userId = (request.user as { sub: string }).sub;
      const parsed = AutoPickSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.status(400).send({ error: "Invalid auto-pick config", details: parsed.error.flatten() });
      }
      const existingRows = (await query(
        "SELECT auto_pick_enabled, auto_pick_interval_mins FROM user_settings WHERE user_id = $1",
        [userId]
      )) as any[];
      if (existingRows.length === 0) {
        return reply.status(400).send({ error: "Settings not configured" });
      }
      const nextEnabled = parsed.data.enabled ?? Boolean(existingRows[0].auto_pick_enabled);
      const nextInterval =
        parsed.data.intervalMins ?? Math.max(1, Number(existingRows[0].auto_pick_interval_mins ?? 10));

      await query(
        `UPDATE user_settings
         SET auto_pick_enabled = $2, auto_pick_interval_mins = $3, updated_at = NOW()
         WHERE user_id = $1`,
        [userId, nextEnabled, nextInterval]
      );
      const status = await buildAutoPickStatus(userId);
      return reply.send(status);
    }
  );

  // Push notification token registration & test (for iPhone app)
  app.post(
    `${prefix}/settings/push-token`,
    { preHandler: [authenticate] },
    async (request, reply) => {
      const userId = (request.user as { sub: string }).sub;
      const parsed = z.object({ token: z.string().trim().min(10).max(255) }).safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.status(400).send({ error: "Invalid Expo push token" });
      }
      await query(
        "UPDATE user_settings SET expo_push_token = $2, updated_at = NOW() WHERE user_id = $1",
        [userId, parsed.data.token]
      );
      return reply.send({ ok: true });
    }
  );

  app.get(
    `${prefix}/notifications`,
    { preHandler: [authenticate] },
    async (request, reply) => {
      const userId = (request.user as { sub: string }).sub;
      const limitRaw = Number((request.query as any)?.limit ?? 20);
      const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(Math.floor(limitRaw), 100) : 20;
      const rows = (await query(
        `SELECT id, event_type, title, body, data, created_at
         FROM notifications
         WHERE user_id = $1
         ORDER BY created_at DESC
         LIMIT $2`,
        [userId, limit]
      )) as any[];
      return reply.send({
        notifications: rows.map((r) => ({
          id: r.id,
          eventType: r.event_type,
          title: r.title,
          body: r.body,
          data: r.data ?? {},
          createdAt: r.created_at,
        })),
      });
    }
  );

  app.post(
    `${prefix}/settings/push-test`,
    { preHandler: [authenticate] },
    async (request, reply) => {
      const userId = (request.user as { sub: string }).sub;
      const sent = await sendExpoPush(userId, {
        eventType: "TEST",
        title: "Binance Trader",
        body: "Notifications are active for Spot/Futures entries, TP/SL hits, and Auto Runs.",
        data: { type: "test" },
      });
      return reply.send({ ok: true, ...sent });
    }
  );

  // Kill-switch toggle
  app.post(
    `${prefix}/settings/pause`,
    { preHandler: [authenticate] },
    async (request, reply) => {
      const userId = (request.user as { sub: string }).sub;
      const parsed = PauseSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: "Body must be { paused: boolean }" });
      }
      const rows = (await query(
        "UPDATE user_settings SET paused = $2, updated_at = NOW() WHERE user_id = $1 RETURNING paused",
        [userId, parsed.data.paused]
      )) as any[];
      if (rows.length === 0) {
        return reply.status(400).send({ error: "Settings not configured" });
      }
      return reply.send({ ok: true, paused: rows[0].paused });
    }
  );
}
