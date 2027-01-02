import { pgTable, uuid, text, boolean, integer, pgEnum, timestamp, numeric, jsonb } from "drizzle-orm/pg-core";

export const userRoleEnum = pgEnum("user_role", ["user", "admin"]);
export const binanceModeEnum = pgEnum("binance_mode", ["SPOT", "FUTURES", "BOTH"]);
export const decisionSideEnum = pgEnum("decision_side", ["BUY", "SELL", "LONG", "SHORT", "HOLD"]);
export const agentEnum = pgEnum("agent", ["scanner", "super", "ta", "sentiment", "event", "execution", "reporter"]);
export const positionStatusEnum = pgEnum("position_status", ["pending", "open", "closed", "canceled"]);
export const orderStatusEnum = pgEnum("order_status", ["NEW", "PARTIALLY_FILLED", "FILLED", "CANCELED", "REJECTED"]);

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  googleSub: text("google_sub").notNull().unique(),
  email: text("email").notNull(),
  name: text("name"),
  role: text("role").notNull().default("user"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const userSettings = pgTable("user_settings", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").references(() => users.id).notNull().unique(),
  binanceApiKeyEnc: text("binance_api_key_enc").notNull(),
  binanceApiSecretEnc: text("binance_api_secret_enc").notNull(),
  binanceFuturesApiKeyEnc: text("binance_futures_api_key_enc"),
  binanceFuturesApiSecretEnc: text("binance_futures_api_secret_enc"),
  binanceMode: binanceModeEnum("binance_mode").notNull().default("SPOT"),
  testnet: boolean("testnet").notNull().default(true),
  aiBaseUrl: text("ai_base_url"),
  aiModel: text("ai_model"),
  aiFallbackModel: text("ai_fallback_model"),
  aiApiKeyEnc: text("ai_api_key_enc"),
  aiTemperature: numeric("ai_temperature", { precision: 4, scale: 2 }).notNull().default("0.7"),
  novaAiBaseUrl: text("nova_ai_base_url"),
  novaAiModel: text("nova_ai_model"),
  novaAiFallbackModel: text("nova_ai_fallback_model"),
  novaAiApiKeyEnc: text("nova_ai_api_key_enc"),
  riskMaxAllocationPct: numeric("risk_max_allocation_pct", { precision: 5, scale: 2 }).notNull().default("10"),
  riskMaxOpenPositions: integer("risk_max_open_positions").notNull().default(5),
  riskMaxLeverage: integer("risk_max_leverage").notNull().default(5),
  riskDailyDrawdownKillPct: numeric("risk_daily_drawdown_kill_pct", { precision: 5, scale: 2 }).notNull().default("5"),
  riskSlPct: numeric("risk_sl_pct", { precision: 5, scale: 2 }).notNull().default("2"),
  riskTpPct: numeric("risk_tp_pct", { precision: 5, scale: 2 }).notNull().default("4"),
  autoPickEnabled: boolean("auto_pick_enabled").notNull().default(false),
  autoPickIntervalMins: integer("auto_pick_interval_mins").notNull().default(10),
  autoPickLastRunAt: timestamp("auto_pick_last_run_at"),
  eventGuardEnabled: boolean("event_guard_enabled").notNull().default(true),
  eventMonitorEnabled: boolean("event_monitor_enabled").notNull().default(false),
  eventNotifyEnabled: boolean("event_notify_enabled").notNull().default(true),
  eventAllocationPct: numeric("event_allocation_pct", { precision: 5, scale: 2 }).notNull().default("5"),
  eventPreBufferMins: integer("event_pre_buffer_mins").notNull().default(15),
  eventPostWindowMins: integer("event_post_window_mins").notNull().default(30),
  expoPushToken: text("expo_push_token"),
  ntfyTopic: text("ntfy_topic"),
  pnlBaselineAt: timestamp("pnl_baseline_at"),
  paused: boolean("paused").notNull().default(false),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const decisionTraces = pgTable("decision_traces", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").references(() => users.id).notNull(),
  runId: uuid("run_id"),
  symbol: text("symbol").notNull(),
  side: decisionSideEnum("side").notNull(),
  agent: agentEnum("agent").notNull(),
  confidence: numeric("confidence", { precision: 3, scale: 2 }).notNull(),
  reasoning: text("reasoning").notNull(),
  model: text("model"),
  prompt: text("prompt"),
  inputTokens: integer("input_tokens"),
  outputTokens: integer("output_tokens"),
  thoughtTokens: integer("thought_tokens"),
  totalTokens: integer("total_tokens"),
  costUsd: numeric("cost_usd", { precision: 12, scale: 8 }),
  latencyMs: integer("latency_ms"),
  executed: boolean("executed").notNull().default(false),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const positions = pgTable("positions", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").references(() => users.id).notNull(),
  symbol: text("symbol").notNull(),
  market: text("market").notNull().default("SPOT"),
  side: pgEnum("side", ["LONG", "SHORT"])("side").notNull(),
  entryPrice: numeric("entry_price", { precision: 20, scale: 8 }).notNull(),
  exitPrice: numeric("exit_price", { precision: 20, scale: 8 }),
  quantity: numeric("quantity", { precision: 20, scale: 8 }).notNull(),
  leverage: integer("leverage").notNull().default(1),
  entryOrderId: text("entry_order_id"),
  entryRunId: uuid("entry_run_id"),
  marginType: text("margin_type"),
  slPrice: numeric("sl_price", { precision: 20, scale: 8 }),
  tpPrice: numeric("tp_price", { precision: 20, scale: 8 }),
  slPlaced: boolean("sl_placed").notNull().default(false),
  tpPlaced: boolean("tp_placed").notNull().default(false),
  slOrderId: text("sl_order_id"),
  tpOrderId: text("tp_order_id"),
  protectionError: text("protection_error"),
  srNote: text("sr_note"),
  closeReason: text("close_reason"),
  excludeFromPnl: boolean("exclude_from_pnl").notNull().default(false),
  status: positionStatusEnum("status").notNull().default("open"),
  pnl: numeric("pnl", { precision: 20, scale: 8 }).notNull().default("0"),
  openedAt: timestamp("opened_at").defaultNow().notNull(),
  closedAt: timestamp("closed_at"),
});

export const orders = pgTable("orders", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").references(() => users.id).notNull(),
  exchangeOrderId: text("exchange_order_id"),
  market: text("market").notNull().default("SPOT"),
  symbol: text("symbol").notNull(),
  side: pgEnum("side", ["BUY", "SELL"])("side").notNull(),
  type: pgEnum("type", ["MARKET", "LIMIT"])("type").notNull(),
  price: numeric("price", { precision: 20, scale: 8 }),
  quantity: numeric("quantity", { precision: 20, scale: 8 }).notNull(),
  status: orderStatusEnum("status").notNull().default("NEW"),
  filledQty: numeric("filled_qty", { precision: 20, scale: 8 }).notNull().default("0"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const reports = pgTable("reports", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").references(() => users.id).notNull(),
  periodStart: timestamp("period_start").notNull(),
  periodEnd: timestamp("period_end").notNull(),
  balance: numeric("balance", { precision: 20, scale: 8 }).notNull(),
  pnl4h: numeric("pnl_4h", { precision: 20, scale: 8 }).notNull(),
  openPositions: integer("open_positions").notNull().default(0),
  watchlist: jsonb("watchlist").notNull().default([]),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const notifications = pgTable("notifications", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").references(() => users.id).notNull(),
  eventType: text("event_type").notNull(),
  title: text("title").notNull(),
  body: text("body").notNull(),
  data: jsonb("data").notNull().default({}),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const chatMessages = pgTable("chat_messages", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").references(() => users.id).notNull(),
  role: text("role").notNull(), // 'user' | 'assistant'
  content: text("content").notNull(),
  inputMode: text("input_mode").notNull().default("text"), // 'text' | 'voice'
  model: text("model"),
  sources: jsonb("sources").notNull().default([]),
  inputTokens: integer("input_tokens"),
  outputTokens: integer("output_tokens"),
  totalTokens: integer("total_tokens"),
  costUsd: numeric("cost_usd", { precision: 12, scale: 8 }),
  latencyMs: integer("latency_ms"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

