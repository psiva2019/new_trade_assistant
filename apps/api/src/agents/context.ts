import { env } from "../config/env";
import { query } from "../db/client";
import { decrypt } from "../lib/encryption";
import { BinanceClient } from "../binance/client";

export interface AiConfig {
  baseUrl?: string;
  model: string;
  fallbackModel?: string;
  apiKey?: string;
  temperature: number;
}

export interface RiskConfig {
  maxAllocationPct: number;
  maxOpenPositions: number;
  maxLeverage: number;
  dailyDrawdownKillPct: number;
  slPct: number;
  tpPct: number;
}

export interface AgentContext {
  userId: string;
  testnet: boolean;
  binanceMode: "SPOT" | "FUTURES" | "BOTH";
  paused: boolean;
  autoPickEnabled: boolean;
  autoPickIntervalMins: number;
  eventGuardEnabled: boolean;
  eventMonitorEnabled: boolean;
  eventNotifyEnabled: boolean;
  eventAllocationPct: number;
  eventPreBufferMins: number;
  eventPostWindowMins: number;
  binance: BinanceClient;
  ai: AiConfig;
  risk: RiskConfig;
}

export function decryptOrUndefined(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length === 0) return undefined;
  try {
    return decrypt(value);
  } catch {
    return undefined;
  }
}

function num(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export async function loadAgentContext(userId: string): Promise<AgentContext> {
  const rows = (await query("SELECT * FROM user_settings WHERE user_id = $1", [userId])) as any[];
  if (rows.length === 0) throw new Error(`No settings configured for user ${userId}`);
  const s = rows[0];

  const apiKey = decryptOrUndefined(s.binance_api_key_enc);
  const apiSecret = decryptOrUndefined(s.binance_api_secret_enc);
  if (!apiKey || !apiSecret) {
    throw new Error("Binance API credentials missing or cannot be decrypted");
  }

  const testnet = s.testnet !== false;
  const futuresApiKey =
    decryptOrUndefined(s.binance_futures_api_key_enc) ||
    (testnet
      ? env.BINANCE_TESTNET_FUTURES_API_KEY || env.BINANCE_FUTURES_API_KEY
      : env.BINANCE_FUTURES_API_KEY);
  const futuresApiSecret =
    decryptOrUndefined(s.binance_futures_api_secret_enc) ||
    (testnet
      ? env.BINANCE_TESTNET_FUTURES_API_SECRET || env.BINANCE_FUTURES_API_SECRET
      : env.BINANCE_FUTURES_API_SECRET);
  const aiApiKey = decryptOrUndefined(s.ai_api_key_enc) || env.AI_API_KEY;

  const baseUrl = s.ai_base_url || env.AI_BASE_URL;
  const isGoogle = Boolean(baseUrl && baseUrl.includes("generativelanguage.googleapis.com"));

  return {
    userId,
    testnet,
    binanceMode: (s.binance_mode as AgentContext["binanceMode"]) || "SPOT",
    paused: Boolean(s.paused),
    autoPickEnabled: Boolean(s.auto_pick_enabled),
    autoPickIntervalMins: Math.max(1, Math.floor(num(s.auto_pick_interval_mins, 10))),
    eventGuardEnabled: s.event_guard_enabled !== false,
    eventMonitorEnabled: Boolean(s.event_monitor_enabled),
    eventNotifyEnabled: s.event_notify_enabled !== false,
    eventAllocationPct: Math.min(5, Math.max(1, num(s.event_allocation_pct, 5))),
    eventPreBufferMins: Math.max(0, Math.floor(num(s.event_pre_buffer_mins, 15))),
    eventPostWindowMins: Math.max(5, Math.floor(num(s.event_post_window_mins, 30))),
    binance: new BinanceClient(apiKey, apiSecret, testnet, futuresApiKey, futuresApiSecret),
    ai: {
      baseUrl,
      model: s.ai_model || env.AI_MODEL || (isGoogle ? "gemini-helium" : "gpt-4o-mini"),
      fallbackModel: s.ai_fallback_model || env.AI_FALLBACK_MODEL,
      apiKey: aiApiKey,
      temperature: num(s.ai_temperature, parseFloat(env.AI_TEMPERATURE)),
    },
    risk: {
      maxAllocationPct: num(s.risk_max_allocation_pct, 10),
      maxOpenPositions: num(s.risk_max_open_positions, 5),
      maxLeverage: num(s.risk_max_leverage, 5),
      dailyDrawdownKillPct: num(s.risk_daily_drawdown_kill_pct, 5),
      slPct: num(s.risk_sl_pct, 2),
      tpPct: num(s.risk_tp_pct, 4),
    },
  };
}
