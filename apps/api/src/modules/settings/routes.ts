import { FastifyInstance } from "fastify";
import { z } from "zod";
import { authenticate } from "../../middleware/auth";
import { query } from "../../db/client";
import { encrypt, decrypt, maskSecret } from "../../lib/encryption";

const SettingsSchema = z.object({
  binanceApiKey: z.string().min(1).optional(),
  binanceApiSecret: z.string().min(1).optional(),
  binanceMode: z.enum(["SPOT", "FUTURES", "BOTH"]).default("SPOT"),
  testnet: z.boolean().default(true),
  aiBaseUrl: z.string().url().optional(),
  aiModel: z.string().optional(),
  aiApiKey: z.string().optional(),
  aiTemperature: z.number().min(0).max(2).default(0.7),
  riskMaxAllocationPct: z.number().min(0).max(100).default(10),
  riskMaxOpenPositions: z.number().int().min(1).default(5),
  riskMaxLeverage: z.number().int().min(1).default(5),
  riskDailyDrawdownKillPct: z.number().min(0).max(100).default(5),
  riskSlPct: z.number().min(0).default(2),
  riskTpPct: z.number().min(0).default(4),
});

const PauseSchema = z.object({ paused: z.boolean() });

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
        aiTemperature: Number(s.ai_temperature),
        riskMaxAllocationPct: Number(s.risk_max_allocation_pct),
        riskMaxOpenPositions: Number(s.risk_max_open_positions),
        riskMaxLeverage: Number(s.risk_max_leverage),
        riskDailyDrawdownKillPct: Number(s.risk_daily_drawdown_kill_pct),
        riskSlPct: Number(s.risk_sl_pct),
        riskTpPct: Number(s.risk_tp_pct),
        paused: s.paused,
        binanceApiKey: maskStored(s.binance_api_key_enc),
        binanceApiSecret: maskStored(s.binance_api_secret_enc),
        aiApiKey: maskStored(s.ai_api_key_enc),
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

      const aiKeyEnc = data.aiApiKey
        ? encrypt(data.aiApiKey)
        : existing?.ai_api_key_enc ?? null;

      const values = [
        userId,
        keyEnc,
        secretEnc,
        data.binanceMode,
        data.testnet,
        data.aiBaseUrl || null,
        data.aiModel || null,
        aiKeyEnc,
        data.aiTemperature,
        data.riskMaxAllocationPct,
        data.riskMaxOpenPositions,
        data.riskMaxLeverage,
        data.riskDailyDrawdownKillPct,
        data.riskSlPct,
        data.riskTpPct,
      ];

      if (existing) {
        await query(
          `UPDATE user_settings SET
            binance_api_key_enc=$2, binance_api_secret_enc=$3,
            binance_mode=$4, testnet=$5, ai_base_url=$6, ai_model=$7,
            ai_api_key_enc=$8, ai_temperature=$9,
            risk_max_allocation_pct=$10, risk_max_open_positions=$11,
            risk_max_leverage=$12, risk_daily_drawdown_kill_pct=$13,
            risk_sl_pct=$14, risk_tp_pct=$15,
            updated_at=NOW()
          WHERE user_id=$1`,
          values
        );
      } else {
        await query(
          `INSERT INTO user_settings
            (user_id, binance_api_key_enc, binance_api_secret_enc, binance_mode, testnet,
             ai_base_url, ai_model, ai_api_key_enc, ai_temperature,
             risk_max_allocation_pct, risk_max_open_positions, risk_max_leverage,
             risk_daily_drawdown_kill_pct, risk_sl_pct, risk_tp_pct)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
          values
        );
      }

      return reply.send({ ok: true });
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
