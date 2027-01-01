export interface Decision {
  id: string;
  runId?: string | null;
  symbol: string;
  side: string;
  agent: string;
  confidence: number;
  reasoning: string;
  model?: string | null;
  prompt?: string | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  thoughtTokens?: number | null;
  totalTokens?: number | null;
  costUsd?: number | null;
  latencyMs?: number | null;
  executed: boolean;
  createdAt: string;
  fallback?: boolean;
}

export interface ActiveRun {
  runId: string;
  symbol: string;
  mode?: "manual" | "auto";
  model?: string | null;
  fallbackModel?: string | null;
  startedAt: number;
}

export interface DecisionRun {
  key: string;
  symbol: string;
  latestAt: string;
  steps: Record<string, Decision>;
  allSteps: Decision[];
  models: string[];
  hasError: boolean;
  executed: boolean;
  isAuto?: boolean;
  isRunning?: boolean;
  awaitingExecution?: boolean;
}

export interface Position {
  id: string;
  market?: "SPOT" | "FUTURES";
  symbol: string;
  side: string;
  entryPrice: number;
  exitPrice?: number | null;
  markPrice?: number | null;
  quantity: number;
  leverage: number;
  marginType?: string | null;
  entryOrderId?: string | null;
  entryRunId?: string | null;
  exchangeOrderStatus?: string | null;
  filledQty?: number | null;
  slPrice: number | null;
  tpPrice: number | null;
  slPlaced?: boolean;
  tpPlaced?: boolean;
  protectionError?: string | null;
  srNote?: string | null;
  closeReason?: string | null;
  excludeFromPnl?: boolean;
  status: string;
  pnl: number;
  unrealizedPnl?: number | null;
  unrealizedPct?: number | null;
  pnlSource?: "binance" | "db";
  openedAt: string;
  closedAt: string | null;
}

export interface BinancePnl {
  ok: boolean;
  testnet?: boolean;
  binanceMode?: "SPOT" | "FUTURES" | "BOTH";
  asset?: string;
  source?: "binance" | "binance+db" | "db";
  unrealizedPnl?: number;
  spotUnrealizedPnl?: number | null;
  futuresUnrealizedPnl?: number | null;
  realized?: {
    today24h: number;
    days7: number;
    days30: number;
    spot: {
      today24h: number;
      days7: number;
      days30: number;
      allTime: number;
      fees30d: number;
      fromBinance: boolean;
    };
    futures: {
      today24h: number;
      days7: number;
      days30: number;
      grossRealized30d: number;
      fees30d: number;
      funding30d: number;
      trades30d: number;
      fromBinance: boolean;
    };
  };
  totalNetPnl?: number;
  excludedLossTotal?: number;
  pnlBaselineAt?: string | null;
  spotError?: string | null;
  futuresError?: string | null;
  updatedAt?: string;
  error?: string;
}

export interface Report {
  id: string;
  periodStart: string;
  periodEnd: string;
  balance: number;
  pnl4h: number;
  openPositions: number;
  watchlist: string[];
  createdAt: string;
}

export interface BinanceBalances {
  ok: boolean;
  testnet?: boolean;
  binanceMode?: "SPOT" | "FUTURES" | "BOTH";
  asset?: string;
  spot?: { available: number; locked: number; total: number } | null;
  spotError?: string | null;
  futures?: {
    available: number;
    walletBalance: number;
    unrealizedPnl: number;
    total: number;
  } | null;
  futuresError?: string | null;
  totalAvailable?: number | null;
  totalBalance?: number | null;
  updatedAt?: string;
  error?: string;
}

export interface AutoPickStatus {
  ok: boolean;
  autoPickEnabled?: boolean;
  autoPickIntervalMins?: number;
  autoPickLastRunAt?: string | null;
  openPositions?: number;
  maxOpenPositions?: number;
  blockedByMaxPositions?: boolean;
  paused?: boolean;
  pausedByEventTitle?: string | null;
  binanceMode?: "SPOT" | "FUTURES" | "BOTH";
  nextRunAt?: string | null;
  error?: string;
}

export interface EventRunStatus {
  status: string;
  checksCount: number;
  lastCheckAt: string | null;
  lastNote: string | null;
  selectedSymbol: string | null;
  selectedMarket: string | null;
  selectedSide: string | null;
  tradeExecuted: boolean;
}

export interface MarketEvent {
  id: string;
  userId: string | null;
  isGlobal: boolean;
  title: string;
  category: string;
  impact: "HIGH" | "MEDIUM" | string;
  source: "preset" | "manual" | "rss" | "binance" | string;
  symbols: string[];
  notes: string | null;
  startAt: string;
  preBufferMins: number;
  postWindowMins: number;
  enabled: boolean;
  run: EventRunStatus | null;
}

export interface EventSettings {
  eventGuardEnabled: boolean;
  eventMonitorEnabled: boolean;
  eventNotifyEnabled: boolean;
  eventAllocationPct: number;
  eventPreBufferMins: number;
  eventPostWindowMins: number;
  binanceMode?: string;
  paused?: boolean;
}

export interface AgentPerformance {
  ok: boolean;
  totals?: {
    totalTokens: number;
    totalInputTokens: number;
    totalOutputTokens: number;
    totalThoughtTokens: number;
    totalCostUsd: number;
  };
  byAgent?: Record<
    string,
    {
      total: number;
      executed: number;
      avgConf: number;
      totalTokens: number;
      totalInputTokens: number;
      totalOutputTokens: number;
      totalThoughtTokens: number;
      totalCostUsd: number;
      avgLatencyMs: number;
    }
  >;
  timeline?: Array<{
    agent: string;
    symbol: string;
    side: string;
    confidence: number;
    model?: string | null;
    totalTokens?: number | null;
    costUsd?: number | null;
    latencyMs?: number | null;
    executed: boolean;
    createdAt: string;
  }>;
}

export const DEFAULT_USDT_SYMBOLS = [
  "BTCUSDT",
  "ETHUSDT",
  "SOLUSDT",
  "BNBUSDT",
  "XRPUSDT",
  "ADAUSDT",
  "DOGEUSDT",
  "AVAXUSDT",
  "DOTUSDT",
  "LINKUSDT",
  "LTCUSDT",
  "TRXUSDT",
  "SHIBUSDT",
  "UNIUSDT",
  "ATOMUSDT",
  "NEARUSDT",
  "SUIUSDT",
  "APTUSDT",
];

export const MODEL_SUGGESTIONS = [
  "gemini-helium",
  "gemini-3.5-flash-lite",
  "gemini-4-neon",
  "gemini-4-carbon",
];

export const AGENT_FLOW_ORDER = ["scanner", "ta", "sentiment", "event", "super", "execution"] as const;

export const AGENT_LABELS: Record<string, string> = {
  scanner: "Coin Analyser",
  ta: "TA",
  sentiment: "Sentiment",
  event: "Event Monitor",
  super: "Super",
  execution: "Exec",
};

export const ACTIVE_RUN_TTL_MS = 120_000;
export const EXEC_WAIT_MS = 20_000;

export function isDecisionError(d: Decision): boolean {
  const text = (d.reasoning || "").toLowerCase();
  return (
    text.includes("error") ||
    text.includes("timeout") ||
    text.includes("unavailable") ||
    Boolean(d.fallback)
  );
}

export function isOrderTakenRun(run: DecisionRun): boolean {
  return Boolean(
    run.executed ||
      (run.steps.execution &&
        (run.steps.execution.side === "BUY" || run.steps.execution.side === "SELL"))
  );
}

export function isMonitorLifecycleDecision(d: Decision): boolean {
  if (d.agent !== "execution") return false;
  const text = (d.reasoning || "").trim();
  if (/^\[(MANUAL OVERRIDE|AUTO-DETECTED MANUAL CLOSE)\]/i.test(text)) {
    return true;
  }
  if (d.runId) return false;
  return /^\[(SPOT|FUTURES)\]/i.test(text);
}

export type RunCategory = "auto" | "manual" | "event";

export function getRunCategory(run: DecisionRun): RunCategory {
  if (run.steps.event || run.allSteps.some((s) => s.agent === "event")) {
    return "event";
  }
  if (run.isAuto || run.steps.scanner) {
    return "auto";
  }
  return "manual";
}

export function isRunForClosedTrade(run: DecisionRun, positions: Position[]): boolean {
  if (run.isRunning) return false;
  const rawRunId = run.key.startsWith("run:") ? run.key.slice(4) : null;
  if (rawRunId) {
    const matchedByRun = positions.find((p) => p.entryRunId && p.entryRunId === rawRunId);
    if (matchedByRun) {
      return matchedByRun.status === "closed" || matchedByRun.status === "canceled";
    }
  }
  // Fallback for pre-migration positions without entryRunId: match by symbol if no active position on that symbol
  // and a closed/canceled position on that symbol was opened around or after this run's timestamp.
  const hasActiveOnSymbol = positions.some(
    (p) => p.symbol === run.symbol && (p.status === "open" || p.status === "pending")
  );
  if (hasActiveOnSymbol) return false;
  const runTs = new Date(run.latestAt).getTime();
  return positions.some((p) => {
    if (p.symbol !== run.symbol) return false;
    if (p.status !== "closed" && p.status !== "canceled") return false;
    const openedTs = new Date(p.openedAt).getTime();
    return Math.abs(openedTs - runTs) <= 10 * 60_000;
  });
}

export function groupDecisionsIntoRuns(decisions: Decision[]): DecisionRun[] {
  const map = new Map<string, Decision[]>();
  for (const d of decisions) {
    if (isMonitorLifecycleDecision(d)) continue;
    const key = d.runId
      ? `run:${d.runId}`
      : `legacy:${d.symbol}:${Math.floor(new Date(d.createdAt).getTime() / 60000)}`;
    const list = map.get(key);
    if (list) list.push(d);
    else map.set(key, [d]);
  }

  const runs: DecisionRun[] = [];
  for (const [key, list] of Array.from(map.entries())) {
    const sorted = [...list].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
    const steps: Record<string, Decision> = {};
    for (const d of sorted) {
      if (!steps[d.agent]) steps[d.agent] = d;
    }
    const orderedSteps = [
      ...AGENT_FLOW_ORDER.map((a) => steps[a]).filter(Boolean),
      ...sorted.filter((d) => !AGENT_FLOW_ORDER.includes(d.agent as any)),
    ];
    const models = Array.from(
      new Set(orderedSteps.map((d) => d.model).filter((m): m is string => Boolean(m)))
    );

    runs.push({
      key,
      symbol: sorted[0].symbol,
      latestAt: sorted[0].createdAt,
      steps,
      allSteps: [...list].sort((a, b) => {
        const ai = AGENT_FLOW_ORDER.indexOf(a.agent as any);
        const bi = AGENT_FLOW_ORDER.indexOf(b.agent as any);
        if (ai !== bi) return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
        return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      }),
      models,
      hasError: list.some(isDecisionError),
      executed: list.some((d) => d.executed),
      isAuto: Boolean(steps.scanner),
    });
  }

  return runs.sort((a, b) => new Date(b.latestAt).getTime() - new Date(a.latestAt).getTime());
}

export function isRunComplete(run: DecisionRun, nowMs: number): boolean {
  const superStep = run.steps.super;
  if (!superStep) return false;
  if (superStep.side === "BUY" || superStep.side === "SELL") {
    if (run.steps.execution) return true;
    return nowMs - new Date(superStep.createdAt).getTime() > EXEC_WAIT_MS;
  }
  return true;
}

export function mergeRunsWithActive(
  decisions: Decision[],
  activeRuns: ActiveRun[],
  nowMs: number
): DecisionRun[] {
  const base = groupDecisionsIntoRuns(decisions);
  const byKey = new Map<string, DecisionRun>(base.map((r) => [r.key, r]));

  for (const active of activeRuns) {
    const key = `run:${active.runId}`;
    const existing = byKey.get(key);
    const expired = nowMs - active.startedAt > ACTIVE_RUN_TTL_MS;
    if (existing) {
      const done = isRunComplete(existing, nowMs) || expired;
      existing.isRunning = !done;
      existing.isAuto = existing.isAuto || active.mode === "auto";
      existing.awaitingExecution =
        !done &&
        Boolean(existing.steps.super) &&
        (existing.steps.super.side === "BUY" || existing.steps.super.side === "SELL") &&
        !existing.steps.execution;
      if (existing.models.length === 0 && active.model) {
        existing.models = [active.model];
      }
    } else if (!expired) {
      byKey.set(key, {
        key,
        symbol: active.mode === "auto" ? "AUTO PICK" : active.symbol,
        latestAt: new Date(active.startedAt).toISOString(),
        steps: {},
        allSteps: [],
        models: [active.model, active.fallbackModel].filter((m): m is string => Boolean(m)),
        hasError: false,
        executed: false,
        isAuto: active.mode === "auto",
        isRunning: true,
        awaitingExecution: false,
      });
    }
  }

  for (const run of Array.from(byKey.values())) {
    if (run.isRunning === undefined && !run.steps.super) {
      const age = nowMs - new Date(run.latestAt).getTime();
      if (age >= 0 && age < ACTIVE_RUN_TTL_MS) run.isRunning = true;
    }
  }

  return Array.from(byKey.values()).sort(
    (a, b) => new Date(b.latestAt).getTime() - new Date(a.latestAt).getTime()
  );
}

export function fmtUsdt(n: number | null | undefined): string {
  return typeof n === "number" && Number.isFinite(n)
    ? `${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USDT`
    : "—";
}

export function fmtCost(n: number | null | undefined): string {
  if (typeof n !== "number" || !Number.isFinite(n)) return "—";
  if (n === 0) return "$0.00";
  if (n < 0.01) return `$${n.toFixed(5)}`;
  return `$${n.toFixed(4)}`;
}

export function fmtTokens(n: number | null | undefined): string {
  return typeof n === "number" && Number.isFinite(n) ? n.toLocaleString() : "—";
}

export function fmtPrice(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return "—";
  if (value >= 1000) return value.toFixed(2);
  if (value >= 1) return value.toFixed(4);
  if (value >= 0.01) return value.toFixed(5);
  return value.toFixed(7);
}
