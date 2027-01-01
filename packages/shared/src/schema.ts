import { z } from "zod";

export const UserSchema = z.object({
  id: z.string().uuid(),
  googleSub: z.string().min(1),
  email: z.string().email(),
  name: z.string().optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export const UserSettingsSchema = z.object({
  id: z.string().uuid(),
  userId: z.string().uuid(),
  binanceApiKeyEnc: z.string().min(1),
  binanceApiSecretEnc: z.string().min(1),
  binanceFuturesApiKeyEnc: z.string().optional(),
  binanceFuturesApiSecretEnc: z.string().optional(),
  binanceMode: z.enum(["SPOT", "FUTURES", "BOTH"]),
  testnet: z.boolean().default(true),
  aiBaseUrl: z.string().url().optional(),
  aiModel: z.string().optional(),
  aiFallbackModel: z.string().optional(),
  aiApiKeyEnc: z.string().optional(),
  aiTemperature: z.number().min(0).max(2).default(0.7),
  riskMaxAllocationPct: z.number().min(0).max(100).default(10),
  riskMaxOpenPositions: z.number().int().min(1).default(5),
  riskMaxLeverage: z.number().int().min(1).default(5),
  riskDailyDrawdownKillPct: z.number().min(0).max(100).default(5),
  riskSlPct: z.number().min(0).default(2),
  riskTpPct: z.number().min(0).default(4),
  autoPickEnabled: z.boolean().default(false),
  autoPickIntervalMins: z.number().int().min(1).max(1440).default(10),
  autoPickLastRunAt: z.string().datetime().optional(),
  expoPushToken: z.string().optional(),
  paused: z.boolean().default(false),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export const DecisionTraceSchema = z.object({
  id: z.string().uuid(),
  userId: z.string().uuid(),
  runId: z.string().uuid().optional(),
  symbol: z.string(),
  side: z.enum(["BUY", "SELL", "LONG", "SHORT", "HOLD"]),
  agent: z.enum(["scanner", "super", "ta", "sentiment", "execution", "reporter"]),
  confidence: z.number().min(0).max(1),
  reasoning: z.string(),
  model: z.string().optional(),
  prompt: z.string().optional(),
  inputTokens: z.number().int().nonnegative().optional(),
  outputTokens: z.number().int().nonnegative().optional(),
  thoughtTokens: z.number().int().nonnegative().optional(),
  totalTokens: z.number().int().nonnegative().optional(),
  costUsd: z.number().nonnegative().optional(),
  latencyMs: z.number().int().nonnegative().optional(),
  executed: z.boolean().default(false),
  createdAt: z.string().datetime(),
});

export const PositionSchema = z.object({
  id: z.string().uuid(),
  userId: z.string().uuid(),
  symbol: z.string(),
  market: z.enum(["SPOT", "FUTURES"]).default("SPOT"),
  side: z.enum(["LONG", "SHORT"]),
  entryPrice: z.number().positive(),
  quantity: z.number().positive(),
  leverage: z.number().int().min(1).default(1),
  marginType: z.string().optional(),
  entryOrderId: z.string().optional(),
  slPrice: z.number().positive().optional(),
  tpPrice: z.number().positive().optional(),
  slPlaced: z.boolean().default(false),
  tpPlaced: z.boolean().default(false),
  slOrderId: z.string().optional(),
  tpOrderId: z.string().optional(),
  protectionError: z.string().optional(),
  srNote: z.string().optional(),
  status: z.enum(["pending", "open", "closed", "canceled"]).default("open"),
  pnl: z.number().default(0),
  openedAt: z.string().datetime(),
  closedAt: z.string().datetime().optional(),
});

export const OrderSchema = z.object({
  id: z.string().uuid(),
  userId: z.string().uuid(),
  exchangeOrderId: z.string().optional(),
  market: z.enum(["SPOT", "FUTURES"]).default("SPOT"),
  symbol: z.string(),
  side: z.enum(["BUY", "SELL"]),
  type: z.enum(["MARKET", "LIMIT"]),
  price: z.number().positive().optional(),
  quantity: z.number().positive(),
  status: z.enum(["NEW", "PARTIALLY_FILLED", "FILLED", "CANCELED", "REJECTED"]),
  filledQty: z.number().nonnegative().default(0),
  createdAt: z.string().datetime(),
});

export const ReportSchema = z.object({
  id: z.string().uuid(),
  userId: z.string().uuid(),
  periodStart: z.string().datetime(),
  periodEnd: z.string().datetime(),
  balance: z.number(),
  pnl4h: z.number(),
  openPositions: z.number().int().nonnegative(),
  watchlist: z.array(z.string()),
  createdAt: z.string().datetime(),
});

export type User = z.infer<typeof UserSchema>;
export type UserSettings = z.infer<typeof UserSettingsSchema>;
export type DecisionTrace = z.infer<typeof DecisionTraceSchema>;
export type Position = z.infer<typeof PositionSchema>;
export type Order = z.infer<typeof OrderSchema>;
export type Report = z.infer<typeof ReportSchema>;
