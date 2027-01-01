"use client";

import { Fragment, useState, useEffect, useCallback, useRef } from "react";
import { ArrowRight, ArrowDown, LogOut, BarChart3, Settings as SettingsIcon, ShieldAlert, RefreshCw, Play, Loader2, Sparkles, Wallet, Clock, ChevronDown, ChevronUp, CandlestickChart } from "lucide-react";
import { apiGet, apiPost, apiPut, apiDelete, getToken, removeToken } from "@/lib/api";
import { GlossyCard } from "@/components/GlossyCard";
import { GlossyButton } from "@/components/GlossyButton";
import { PositionChart } from "@/components/PositionChart";
import { useAuth } from "@/context/AuthContext";

interface Decision {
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

const fmtCost = (n: number | null | undefined) => {
  if (typeof n !== "number" || !Number.isFinite(n)) return "—";
  if (n === 0) return "$0.00";
  if (n < 0.01) return `$${n.toFixed(5)}`;
  return `$${n.toFixed(4)}`;
};

const fmtTokens = (n: number | null | undefined) =>
  typeof n === "number" && Number.isFinite(n) ? n.toLocaleString() : "—";

const DEFAULT_USDT_SYMBOLS = [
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

const MODEL_SUGGESTIONS = [
  "gemini-helium",
  "gemini-3.5-flash-lite",
  "gemini-4-neon",
  "gemini-4-carbon",
];

const AGENT_FLOW_ORDER = ["scanner", "ta", "sentiment", "super", "execution"] as const;

const AGENT_LABELS: Record<string, string> = {
  scanner: "Coin Analyser",
  ta: "TA",
  sentiment: "Sentiment",
  super: "Super",
  execution: "Exec",
};

interface ActiveRun {
  runId: string;
  symbol: string;
  mode?: "manual" | "auto";
  model?: string | null;
  fallbackModel?: string | null;
  startedAt: number;
}

const ACTIVE_RUN_TTL_MS = 120_000;
const EXEC_WAIT_MS = 20_000;

interface DecisionRun {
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

function isRunComplete(run: DecisionRun, nowMs: number): boolean {
  const superStep = run.steps.super;
  if (!superStep) return false;
  if (superStep.side === "BUY" || superStep.side === "SELL") {
    if (run.steps.execution) return true;
    const superAge = nowMs - new Date(superStep.createdAt).getTime();
    return superAge > EXEC_WAIT_MS;
  }
  return true;
}

function mergeRunsWithActive(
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

  // Also detect in-progress runs discovered via polling (e.g. after a page reload)
  for (const run of Array.from(byKey.values())) {
    if (run.isRunning === undefined && !run.steps.super) {
      const age = nowMs - new Date(run.latestAt).getTime();
      if (age >= 0 && age < ACTIVE_RUN_TTL_MS) {
        run.isRunning = true;
      }
    }
  }

  return Array.from(byKey.values()).sort(
    (a, b) => new Date(b.latestAt).getTime() - new Date(a.latestAt).getTime()
  );
}

function isDecisionError(d: Decision): boolean {
  const text = d.reasoning.toLowerCase();
  return text.includes("error") || text.includes("timeout") || text.includes("unavailable") || Boolean(d.fallback);
}

function isOrderTakenRun(run: DecisionRun): boolean {
  return Boolean(
    run.executed ||
      (run.steps.execution &&
        (run.steps.execution.side === "BUY" || run.steps.execution.side === "SELL"))
  );
}

function groupDecisionsIntoRuns(decisions: Decision[]): DecisionRun[] {
  const map = new Map<string, Decision[]>();

  for (const d of decisions) {
    const key = d.runId
      ? `run:${d.runId}`
      : `legacy:${d.symbol}:${Math.floor(new Date(d.createdAt).getTime() / 60000)}`;
    const list = map.get(key);
    if (list) list.push(d);
    else map.set(key, [d]);
  }

  const runs: DecisionRun[] = [];
  for (const [key, list] of Array.from(map.entries())) {
    // Newest first inside each run for picking the latest trace per agent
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

function formatRunSummary(run: DecisionRun): string {
  const header = `${run.symbol} @ ${new Date(run.latestAt).toLocaleString()} | models: ${run.models.join(", ") || "none"}`;
  const lines = run.allSteps.map(
    (s) =>
      `- ${AGENT_LABELS[s.agent] ?? s.agent}: ${s.agent === "scanner" ? `PICK ${s.symbol}` : s.side} (${s.confidence.toFixed(2)})${s.model ? ` [${s.model}]` : ""} — ${s.reasoning}`
  );
  return [header, ...lines].join("\n");
}

interface Position {
  id: string;
  market?: "SPOT" | "FUTURES";
  symbol: string;
  side: string;
  entryPrice: number;
  markPrice?: number | null;
  quantity: number;
  leverage: number;
  marginType?: string | null;
  entryOrderId?: string | null;
  slPrice: number | null;
  tpPrice: number | null;
  slPlaced?: boolean;
  tpPlaced?: boolean;
  protectionError?: string | null;
  srNote?: string | null;
  status: string;
  pnl: number;
  unrealizedPnl?: number | null;
  unrealizedPct?: number | null;
  pnlSource?: "binance" | "db";
  openedAt: string;
  closedAt: string | null;
}

interface BinancePnl {
  ok: boolean;
  testnet?: boolean;
  binanceMode?: string;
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
  spotError?: string | null;
  futuresError?: string | null;
  updatedAt?: string;
  error?: string;
}

interface Report {
  id: string;
  periodStart: string;
  periodEnd: string;
  balance: number;
  pnl4h: number;
  openPositions: number;
  watchlist: string[];
  createdAt: string;
}

const TABS = [
  { key: "dashboard", label: "Dashboard", icon: BarChart3 },
  { key: "settings", label: "Settings", icon: SettingsIcon },
  { key: "agents", label: "Agents", icon: ShieldAlert },
];

const pnlColor = (v: number) => (v >= 0 ? "text-emerald-600" : "text-rose-600");
const sideColor = (s: string) => (s === "BUY" ? "text-emerald-600" : s === "SELL" ? "text-rose-600" : "text-gray-600");
const statusColor = (s: string) => (s === "open" ? "text-emerald-600" : "text-gray-600");

function SummaryCard({ title, value, sub, icon: Icon, color }: { title: string; value: React.ReactNode; sub?: string; icon: any; color: string }) {
  return (
    <GlossyCard className="p-5">
      <div className="flex items-center justify-between">
        <div>
          <p className="text-xs font-medium text-gray-500 uppercase tracking-wider">{title}</p>
          <div className="text-2xl font-bold text-gray-800 mt-1">{value}</div>
          {sub && <p className="text-xs text-gray-400 mt-1">{sub}</p>}
        </div>
        <div className="w-10 h-10 rounded-2xl flex items-center justify-center text-white shadow-sm" style={{ background: color }}>
          <Icon className="w-5 h-5" />
        </div>
      </div>
    </GlossyCard>
  );
}

interface BinanceBalances {
  ok: boolean;
  testnet?: boolean;
  binanceMode?: string;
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

interface AutoPickStatus {
  ok: boolean;
  autoPickEnabled?: boolean;
  autoPickIntervalMins?: number;
  autoPickLastRunAt?: string | null;
  openPositions?: number;
  maxOpenPositions?: number;
  blockedByMaxPositions?: boolean;
  paused?: boolean;
  binanceMode?: string;
  nextRunAt?: string | null;
  error?: string;
}

const fmtUsdt = (n: number | null | undefined) =>
  typeof n === "number" && Number.isFinite(n)
    ? `${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USDT`
    : "—";

export default function DashboardPage() {
  const { user, loading: authLoading, signOut } = useAuth();
  const [activeTab, setActiveTab] = useState("dashboard");
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [positions, setPositions] = useState<Position[]>([]);
  const [reports, setReports] = useState<Report[]>([]);
  const [balances, setBalances] = useState<BinanceBalances | null>(null);
  const [livePnl, setLivePnl] = useState<BinancePnl | null>(null);
  const [autoPickStatus, setAutoPickStatus] = useState<AutoPickStatus | null>(null);
  const [agentPerf, setAgentPerf] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const inFlightRef = useRef(false);

  const load = useCallback(async (opts?: { silent?: boolean; forceBalances?: boolean }) => {
    const silent = Boolean(opts?.silent);
    const forceBalances = Boolean(opts?.forceBalances);
    if (silent && inFlightRef.current) return;
    inFlightRef.current = true;
    try {
      if (silent) setIsRefreshing(true);
      else setLoading(true);
      const balanceUrl = forceBalances ? "/api/binance/balances?force=1" : "/api/binance/balances";
      const pnlUrl = forceBalances ? "/api/binance/pnl?force=1" : "/api/binance/pnl";
      const [d, p, r, a, b, pnlRes, ap] = await Promise.all([
        apiGet("/api/decisions?limit=100"),
        apiGet("/api/positions?limit=50"),
        apiGet("/api/reports?limit=20"),
        apiGet("/api/agents/performance"),
        apiGet(balanceUrl).catch((err: any) => ({
          ok: false,
          error: err?.message ?? "Balances unavailable",
          spot: null,
          futures: null,
          totalAvailable: null,
          totalBalance: null,
        })),
        apiGet(pnlUrl).catch((err: any) => ({
          ok: false,
          error: err?.message ?? "PnL unavailable",
        })),
        apiGet("/api/settings/auto-pick").catch((err: any) => ({
          ok: false,
          error: err?.message ?? "Unavailable",
        })),
      ]);
      setDecisions(d.decisions || []);
      setPositions(p.positions || []);
      setReports(r.reports || []);
      setAgentPerf(a.ok ? a : null);
      setBalances(b as BinanceBalances);
      setLivePnl(pnlRes as BinancePnl);
      setAutoPickStatus(ap as AutoPickStatus);
      if (silent) setError(null);
    } catch (err: any) {
      if (!silent) setError(err?.message ?? "Failed to load dashboard");
    } finally {
      inFlightRef.current = false;
      if (silent) setIsRefreshing(false);
      else setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (authLoading) return;
    if (!user) {
      removeToken();
      window.location.replace("/login");
      return;
    }
    load();
  }, [authLoading, user, load]);

  const totalPnl =
    livePnl?.ok && typeof livePnl.totalNetPnl === "number"
      ? livePnl.totalNetPnl
      : positions.reduce((a, b) => a + (Number.isFinite(b.pnl) ? b.pnl : 0), 0);

  const handleSignOut = () => {
    signOut();
    removeToken();
    window.location.assign("/login");
  };

  if (authLoading || !user) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-b from-slate-50 via-indigo-50 to-blue-50">
        <div className="flex flex-col items-center gap-3 text-sm text-gray-600">
          <Loader2 className="w-6 h-6 animate-spin text-blue-600" />
          <span>{authLoading ? "Checking session..." : "Redirecting to sign in..."}</span>
        </div>
      </div>
    );
  }

  const isAuthError = Boolean(error && /invalid|expired|missing bearer|session expired/i.test(error));

  return (
    <div className="min-h-screen bg-gradient-to-b from-slate-50 via-indigo-50 to-blue-50">
      <header className="sticky top-0 z-20 bg-white/60 backdrop-blur-md border-b border-white/60">
        <div className="max-w-7xl mx-auto px-4 py-3 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-blue-500 to-indigo-600 flex items-center justify-center text-white shadow-sm">
              <BarChart3 className="w-5 h-5" />
            </div>
            <span className="font-bold text-lg md:text-xl text-gray-800 tracking-tight">Binance Trader</span>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-sm text-gray-600 hidden md:inline">{user?.email}</span>
            <GlossyButton variant="ghost" onClick={handleSignOut} className="px-3 md:px-4">
              <LogOut className="w-4 h-4 sm:mr-2" />
              <span className="hidden sm:inline">Sign out</span>
            </GlossyButton>
          </div>
        </div>
      </header>

      <div className="max-w-7xl mx-auto px-4 py-5 md:py-8 pb-24 md:pb-8">
        <div className="hidden md:flex gap-1 mb-8">
          {TABS.map((t) => {
            const Icon = t.icon;
            const active = activeTab === t.key;
            return (
              <GlossyButton
                key={t.key}
                variant={active ? "primary" : "ghost"}
                onClick={() => setActiveTab(t.key)}
                className="flex items-center gap-2 px-4 py-2.5 text-sm font-medium"
              >
                <Icon className="w-4 h-4" />
                <span className={active ? "font-semibold" : ""}>{t.label}</span>
              </GlossyButton>
            );
          })}
        </div>

        {error && (
          <div className="bg-rose-50 border border-rose-200 rounded-2xl p-4 mb-6 text-rose-700 text-sm flex items-center gap-2">
            <span>⚠️</span> {error}
            {isAuthError ? (
              <button onClick={handleSignOut} className="ml-auto underline font-semibold text-blue-600">Sign in</button>
            ) : (
              <button onClick={() => load()} className="ml-auto underline text-blue-600">Retry</button>
            )}
          </div>
        )}

        {activeTab === "dashboard" && (
          <DashboardContent
            decisions={decisions}
            setDecisions={setDecisions}
            positions={positions}
            reports={reports}
            balances={balances}
            livePnl={livePnl}
            autoPickStatus={autoPickStatus}
            setAutoPickStatus={setAutoPickStatus}
            totalPnl={totalPnl}
            loading={loading}
            isRefreshing={isRefreshing}
            onRefresh={load}
          />
        )}

        {activeTab === "settings" && <SettingsTab onRefresh={() => load()} />}

        {activeTab === "agents" && (
          <AgentsTab
            agentPerf={agentPerf}
            decisions={decisions}
            loading={loading}
            isRefreshing={isRefreshing}
            onRefresh={() => load({ silent: true })}
          />
        )}
      </div>

      {/* Mobile-only sticky bottom tab bar (does not affect desktop view) */}
      <nav
        aria-label="Primary navigation"
        className="md:hidden fixed bottom-0 inset-x-0 z-30 bg-white backdrop-blur-xl border-t border-gray-200 pb-[env(safe-area-inset-bottom)]"
      >
        <div className="grid grid-cols-3">
          {TABS.map((t) => {
            const Icon = t.icon;
            const active = activeTab === t.key;
            return (
              <button
                key={t.key}
                type="button"
                onClick={() => {
                  setActiveTab(t.key);
                  if (typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "smooth" });
                }}
                className={`flex flex-col items-center justify-center gap-1 py-2.5 text-[11px] font-medium transition ${
                  active ? "text-blue-600" : "text-gray-500"
                }`}
              >
                <Icon className={`w-5 h-5 ${active ? "stroke-[2.4]" : ""}`} />
                <span className={active ? "font-semibold" : ""}>{t.label}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}

function DashboardContent({
  decisions,
  setDecisions,
  positions,
  reports,
  balances,
  livePnl,
  autoPickStatus,
  setAutoPickStatus,
  totalPnl,
  loading,
  isRefreshing,
  onRefresh,
}: {
  decisions: Decision[];
  setDecisions: (val: Decision[]) => void;
  positions: Position[];
  reports: Report[];
  balances: BinanceBalances | null;
  livePnl: BinancePnl | null;
  autoPickStatus: AutoPickStatus | null;
  setAutoPickStatus: (val: AutoPickStatus | null) => void;
  totalPnl: number;
  loading: boolean;
  isRefreshing: boolean;
  onRefresh: (opts?: { silent?: boolean; forceBalances?: boolean }) => void;
}) {
  const [analyzeSymbol, setAnalyzeSymbol] = useState("BTCUSDT");
  const [analyzeMode, setAnalyzeMode] = useState<"" | "SPOT" | "FUTURES" | "BOTH">("");
  const [usdtSymbols, setUsdtSymbols] = useState<string[]>(DEFAULT_USDT_SYMBOLS);
  const [symbolsSource, setSymbolsSource] = useState<string>("default");
  const [analyzeModel, setAnalyzeModel] = useState("");
  const [analyzeFallbackModel, setAnalyzeFallbackModel] = useState("");
  const [analyzing, setAnalyzing] = useState(false);
  const [analyzeResult, setAnalyzeResult] = useState<string | null>(null);
  const [scheduleIntervalInput, setScheduleIntervalInput] = useState("10");
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [scheduleError, setScheduleError] = useState<string | null>(null);
  const [clearingDecisions, setClearingDecisions] = useState(false);
  const [expandedRunKey, setExpandedRunKey] = useState<string | null>(null);
  const [activeRuns, setActiveRuns] = useState<ActiveRun[]>([]);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (autoPickStatus?.ok && typeof autoPickStatus.autoPickIntervalMins === "number") {
      setScheduleIntervalInput(String(autoPickStatus.autoPickIntervalMins));
    }
  }, [autoPickStatus?.ok, autoPickStatus?.autoPickIntervalMins]);

  const handleSaveSchedule = async (nextEnabled: boolean) => {
    const parsed = Math.floor(Number(scheduleIntervalInput));
    if (!Number.isFinite(parsed) || parsed < 1 || parsed > 1440) {
      setScheduleError("Interval must be between 1 and 1440 minutes.");
      return;
    }
    setSavingSchedule(true);
    setScheduleError(null);
    try {
      const updated = await apiPost("/api/settings/auto-pick", {
        enabled: nextEnabled,
        intervalMins: parsed,
      });
      setAutoPickStatus(updated as AutoPickStatus);
      setScheduleIntervalInput(String(updated.autoPickIntervalMins ?? parsed));
    } catch (err: any) {
      setScheduleError(err?.message ?? "Failed to update Auto-Pick schedule");
    } finally {
      setSavingSchedule(false);
    }
  };

  useEffect(() => {
    let active = true;
    apiGet("/api/binance/symbols")
      .then((res: any) => {
        if (!active || !Array.isArray(res?.symbols) || res.symbols.length === 0) return;
        setUsdtSymbols(res.symbols);
        setSymbolsSource(res.source ?? "binance");
        setAnalyzeSymbol((prev) => (res.symbols.includes(prev) ? prev : res.symbols[0]));
      })
      .catch(() => {
        // Keep default major USDT pairs
      });
    return () => {
      active = false;
    };
  }, []);
  const [expandedCharts, setExpandedCharts] = useState<Record<string, boolean>>({});
  const toggleChart = (id: string) =>
    setExpandedCharts((prev) => ({ ...prev, [id]: !prev[id] }));
  const [hoverInfo, setHoverInfo] = useState<{
    symbol: string;
    label: string;
    items: Decision[];
    left: number;
    top: number;
    placeAbove: boolean;
  } | null>(null);
  const decisionRuns = mergeRunsWithActive(decisions, activeRuns, nowMs);
  const recentOrderRuns = decisionRuns.filter((r) => r.isRunning || isOrderTakenRun(r));
  const hasRunningRuns = decisionRuns.some((r) => r.isRunning);

  // Prune completed or expired optimistic active runs once backend data catches up
  useEffect(() => {
    if (activeRuns.length === 0) return;
    const grouped = new Map(groupDecisionsIntoRuns(decisions).map((r) => [r.key, r]));
    const now = Date.now();
    const stillActive = activeRuns.filter((a) => {
      if (now - a.startedAt > ACTIVE_RUN_TTL_MS) return false;
      const run = grouped.get(`run:${a.runId}`);
      return !run || !isRunComplete(run, now);
    });
    if (stillActive.length !== activeRuns.length) {
      setActiveRuns(stillActive);
    }
  }, [decisions, activeRuns]);

  // Adaptive auto-polling: every 1.5s while any agent run is in flight, else every 10s when tab is visible
  useEffect(() => {
    const intervalMs = hasRunningRuns ? 1500 : 10000;
    const id = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      setNowMs(Date.now());
      onRefresh({ silent: true });
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [hasRunningRuns, onRefresh]);

  const showHover = (
    e: React.MouseEvent<HTMLElement>,
    symbol: string,
    label: string,
    items: Decision[]
  ) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const width = 360;
    const vw = typeof window !== "undefined" ? window.innerWidth : 1200;
    const vh = typeof window !== "undefined" ? window.innerHeight : 800;
    const left = Math.max(12, Math.min(rect.left, vw - width - 12));
    const placeAbove = vh - rect.bottom < 220 && rect.top > 220;
    const top = placeAbove ? rect.top - 8 : rect.bottom + 8;
    setHoverInfo({ symbol, label, items, left, top, placeAbove });
  };

  useEffect(() => {
    if (!hoverInfo) return;
    const hide = () => setHoverInfo(null);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    return () => {
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
    };
  }, [hoverInfo]);

  const handleClearDecisions = async () => {
    if (!window.confirm("Clear all decision traces? This cannot be undone.")) return;
    setClearingDecisions(true);
    try {
      await apiDelete("/api/decisions");
      setDecisions([]);
      setActiveRuns([]);
      onRefresh({ silent: true });
    } catch (err: any) {
      setAnalyzeResult(`Failed to clear decisions: ${err?.message ?? "unknown error"}`);
    } finally {
      setClearingDecisions(false);
    }
  };

  const handleAnalyze = async () => {
    setAnalyzing(true);
    setAnalyzeResult(null);
    try {
      const model = analyzeModel.trim();
      const fallbackModel = analyzeFallbackModel.trim();
      const binanceMode = analyzeMode || undefined;
      const res = await apiPost("/api/analyze", {
        symbol: analyzeSymbol,
        interval: "1h",
        ...(binanceMode ? { binanceMode } : {}),
        ...(model ? { model } : {}),
        ...(fallbackModel ? { fallbackModel } : {}),
      });
      const modeNote = res.binanceMode ? ` · mode: ${res.binanceMode}` : "";
      const modelNote = res.model
        ? ` · model: ${res.model}${res.fallbackModel ? ` (fallback: ${res.fallbackModel})` : ""}`
        : "";
      if (res.runId) {
        const startedAt = Date.now();
        setNowMs(startedAt);
        setActiveRuns((prev) => [
          {
            runId: res.runId,
            symbol: res.symbol ?? analyzeSymbol,
            mode: "manual",
            model: res.model ?? null,
            fallbackModel: res.fallbackModel ?? null,
            startedAt,
          },
          ...prev.filter((r) => r.runId !== res.runId),
        ]);
      }
      setAnalyzeResult(`Queued manual analysis for ${res.symbol ?? analyzeSymbol}${modeNote}${modelNote} (job ${res.jobId})`);
      onRefresh({ silent: true });
    } catch (err: any) {
      const message = err?.message ?? "unknown error";
      setAnalyzeResult(
        message === "Settings not configured"
          ? "Settings not configured. Save your Binance API key and secret in Settings, then retry."
          : `Analysis failed: ${message}`
      );
    } finally {
      setAnalyzing(false);
    }
  };

  const handleAutoAnalyze = async () => {
    setAnalyzing(true);
    setAnalyzeResult(null);
    try {
      const model = analyzeModel.trim();
      const fallbackModel = analyzeFallbackModel.trim();
      const binanceMode = analyzeMode || undefined;
      const res = await apiPost("/api/analyze/auto", {
        interval: "1h",
        ...(binanceMode ? { binanceMode } : {}),
        ...(model ? { model } : {}),
        ...(fallbackModel ? { fallbackModel } : {}),
      });
      const modeNote = res.binanceMode ? ` · mode: ${res.binanceMode}` : "";
      const modelNote = res.model
        ? ` · model: ${res.model}${res.fallbackModel ? ` (fallback: ${res.fallbackModel})` : ""}`
        : "";
      if (res.runId) {
        const startedAt = Date.now();
        setNowMs(startedAt);
        setActiveRuns((prev) => [
          {
            runId: res.runId,
            symbol: "AUTO PICK",
            mode: "auto",
            model: res.model ?? null,
            fallbackModel: res.fallbackModel ?? null,
            startedAt,
          },
          ...prev.filter((r) => r.runId !== res.runId),
        ]);
      }
      setAnalyzeResult(`Queued auto analysis (Market Coin Analyser picking best USDT coin)${modeNote}${modelNote} (job ${res.jobId})`);
      onRefresh({ silent: true });
    } catch (err: any) {
      const message = err?.message ?? "unknown error";
      setAnalyzeResult(
        message === "Settings not configured"
          ? "Settings not configured. Save your Binance API key and secret in Settings, then retry."
          : `Analysis failed: ${message}`
      );
    } finally {
      setAnalyzing(false);
    }
  };

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center py-20 animate-pulse">
        <div className="w-16 h-16 rounded-full bg-blue-200 mb-4" />
        <p className="text-gray-600">Loading your dashboard...</p>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <GlossyCard className="p-6">
        <div className="space-y-4">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div className="flex items-center gap-3">
              <Play className="w-5 h-5 text-blue-600" />
              <span className="font-bold text-gray-800">Run Agent Analysis</span>
            </div>
            <span className="text-xs text-gray-400">
              {usdtSymbols.length} USDT pairs ({symbolsSource === "binance" || symbolsSource === "cache" ? "live" : "default list"}) · leave model blank to use Settings / .env
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
            <div className="md:col-span-2">
              <label className="block text-[11px] font-medium text-gray-500 uppercase mb-1">
                Coin (USDT)
              </label>
              <select
                value={analyzeSymbol}
                onChange={(e) => setAnalyzeSymbol(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-gray-200 bg-white/60 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
              >
                {usdtSymbols.map((sym) => (
                  <option key={sym} value={sym}>
                    {sym}
                  </option>
                ))}
              </select>
            </div>
            <div className="md:col-span-2">
              <label className="block text-[11px] font-medium text-gray-500 uppercase mb-1">
                Mode
              </label>
              <select
                value={analyzeMode}
                onChange={(e) => setAnalyzeMode(e.target.value as "" | "SPOT" | "FUTURES" | "BOTH")}
                className="w-full px-3 py-2 rounded-xl border border-gray-200 bg-white/60 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
              >
                <option value="">
                  Default{balances?.binanceMode ? ` (${balances.binanceMode})` : " (Settings)"}
                </option>
                <option value="SPOT">SPOT</option>
                <option value="FUTURES">FUTURES</option>
                <option value="BOTH">BOTH</option>
              </select>
            </div>
            <div className="md:col-span-3">
              <label className="block text-[11px] font-medium text-gray-500 uppercase mb-1">
                Model (optional)
              </label>
              <input
                type="text"
                list="analysis-model-suggestions"
                value={analyzeModel}
                onChange={(e) => setAnalyzeModel(e.target.value)}
                placeholder="Default (Settings / .env)"
                className="w-full px-3 py-2 rounded-xl border border-gray-200 bg-white/60 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
              />
            </div>
            <div className="md:col-span-2">
              <label className="block text-[11px] font-medium text-gray-500 uppercase mb-1">
                Fallback (optional)
              </label>
              <input
                type="text"
                list="analysis-model-suggestions"
                value={analyzeFallbackModel}
                onChange={(e) => setAnalyzeFallbackModel(e.target.value)}
                placeholder="Default"
                className="w-full px-3 py-2 rounded-xl border border-gray-200 bg-white/60 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
              />
            </div>
            <div className="md:col-span-3 flex gap-2">
              <GlossyButton onClick={handleAnalyze} disabled={analyzing} className="flex-1 justify-center px-3">
                {analyzing ? "..." : "Analyze"} <Play className="ml-1.5 w-4 h-4" />
              </GlossyButton>
              <GlossyButton
                variant="ghost"
                onClick={handleAutoAnalyze}
                disabled={analyzing}
                className="flex-1 justify-center px-3"
                title="Market Coin Analyser picks the best USDT coin automatically"
              >
                Auto Pick <Sparkles className="ml-1.5 w-4 h-4" />
              </GlossyButton>
            </div>
          </div>
          {(() => {
            const effectiveMode = analyzeMode || balances?.binanceMode || "SPOT";
            const desc =
              effectiveMode === "FUTURES"
                ? "FUTURES: BUY opens Futures LONG · SELL opens Futures SHORT (reduce-only SL/TP placed)"
                : effectiveMode === "BOTH"
                  ? "BOTH: BUY opens Spot LONG · SELL opens Futures SHORT · closes stay on same market"
                  : "SPOT: BUY opens Spot LONG · SELL closes existing Spot LONG";
            return (
              <p className="text-xs text-gray-500">
                Routing (<strong className="text-gray-700">{effectiveMode}</strong>): {desc}
              </p>
            );
          })()}
          <datalist id="analysis-model-suggestions">
            {MODEL_SUGGESTIONS.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
          {analyzeResult && (
            <p className={`text-sm ${analyzeResult.startsWith("Analysis failed") ? "text-rose-600" : "text-emerald-600"} font-medium`}>
              {analyzeResult}
            </p>
          )}
          <div className="pt-3 border-t border-gray-100/50 flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="flex items-center flex-wrap gap-2.5 text-xs">
              <span className="inline-flex items-center gap-1.5 font-semibold text-gray-700">
                <Clock className="w-3.5 h-3.5 text-blue-600" />
                Auto-Pick Schedule
              </span>
              {autoPickStatus?.ok ? (
                autoPickStatus.paused ? (
                  <span className="px-2 py-0.5 rounded-full bg-rose-50 border border-gray-200 text-rose-600 font-medium">
                    Paused (kill-switch active)
                  </span>
                ) : !autoPickStatus.autoPickEnabled ? (
                  <span className="px-2 py-0.5 rounded-full bg-gray-100 border border-gray-200 text-gray-600">
                    Off · Open {autoPickStatus.openPositions ?? 0}/{autoPickStatus.maxOpenPositions ?? 5}
                  </span>
                ) : autoPickStatus.blockedByMaxPositions ? (
                  <span className="px-2 py-0.5 rounded-full bg-rose-50 border border-gray-200 text-rose-600 font-medium">
                    Waiting — max positions reached ({autoPickStatus.openPositions}/{autoPickStatus.maxOpenPositions}) until a Spot or Futures entry closes
                  </span>
                ) : (
                  <span className="px-2 py-0.5 rounded-full bg-emerald-50 border border-gray-200 text-emerald-600 font-medium">
                    Active · every {autoPickStatus.autoPickIntervalMins}m · Open {autoPickStatus.openPositions ?? 0}/{autoPickStatus.maxOpenPositions ?? 5}
                    {autoPickStatus.nextRunAt
                      ? ` · Next ${new Date(autoPickStatus.nextRunAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
                      : ""}
                  </span>
                )
              ) : (
                <span className="text-gray-400">
                  {autoPickStatus?.error ?? "Configure Settings to enable schedule"}
                </span>
              )}
              {scheduleError && <span className="text-rose-600">{scheduleError}</span>}
            </div>
            <div className="flex items-center gap-2">
              <label className="text-[11px] text-gray-500 uppercase whitespace-nowrap">Every</label>
              <input
                type="number"
                min={1}
                max={1440}
                value={scheduleIntervalInput}
                onChange={(e) => setScheduleIntervalInput(e.target.value)}
                className="w-16 px-2 py-1 rounded-lg border border-gray-200 bg-white/60 text-xs text-center focus:ring-2 focus:ring-blue-500 outline-none"
              />
              <span className="text-xs text-gray-500">min</span>
              <GlossyButton
                variant="ghost"
                disabled={savingSchedule || !autoPickStatus?.ok}
                onClick={() => handleSaveSchedule(Boolean(autoPickStatus?.autoPickEnabled))}
                className="px-2.5 py-1 text-xs"
              >
                Save
              </GlossyButton>
              <GlossyButton
                variant={autoPickStatus?.autoPickEnabled ? "ghost" : "primary"}
                disabled={savingSchedule || !autoPickStatus?.ok}
                onClick={() => handleSaveSchedule(!autoPickStatus?.autoPickEnabled)}
                className="px-3 py-1 text-xs"
              >
                {savingSchedule
                  ? "Saving..."
                  : autoPickStatus?.autoPickEnabled
                    ? "Turn Off"
                    : "Turn On"}
              </GlossyButton>
            </div>
          </div>
        </div>
      </GlossyCard>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        <SummaryCard
          title="Open Positions"
          value={positions.filter((p) => p.status === "open").length}
          sub={`${positions.length} total tracked`}
          icon={BarChart3}
          color="bg-blue-500"
        />
        <SummaryCard
          title={livePnl?.ok ? "Net PnL (Binance)" : "Net PnL"}
          value={`${totalPnl >= 0 ? "+" : ""}${totalPnl.toFixed(2)} USDT`}
          sub={
            livePnl?.ok && livePnl.realized
              ? `24h: ${livePnl.realized.today24h >= 0 ? "+" : ""}${livePnl.realized.today24h.toFixed(2)} · uPnL: ${(livePnl.unrealizedPnl ?? 0) >= 0 ? "+" : ""}${(livePnl.unrealizedPnl ?? 0).toFixed(2)}${livePnl.testnet ? " (Testnet)" : ""}`
              : totalPnl >= 0
                ? "Profit (tracked positions)"
                : "Loss (tracked positions)"
          }
          icon={BarChart3}
          color={totalPnl >= 0 ? "bg-emerald-500" : "bg-rose-500"}
        />
        <SummaryCard title="Decisions (24h)" value={decisions.length} icon={ShieldAlert} color="bg-indigo-500" />
        <SummaryCard
          title="Total Available"
          value={
            balances?.totalAvailable != null
              ? balances.totalAvailable.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
              : (reports[0]?.balance?.toFixed(2) ?? "—")
          }
          sub={
            balances?.totalAvailable != null
              ? `USDT · Spot + Futures${balances.testnet ? " (Testnet)" : " (Live)"}`
              : "USDT (last 4h report)"
          }
          icon={Wallet}
          color="bg-purple-500"
        />
      </div>

      <GlossyCard className="p-6">
        <div className="flex items-center justify-between flex-wrap gap-2 mb-4">
          <div className="flex items-center gap-2.5">
            <Wallet className="w-5 h-5 text-blue-600" />
            <h2 className="text-lg font-bold text-gray-800">Binance Available Balance (USDT)</h2>
            {balances?.binanceMode && (
              <span className="px-2 py-0.5 rounded-full bg-blue-50 border border-gray-200 text-[11px] font-medium text-blue-600">
                {balances.binanceMode} · {balances.testnet ? "Testnet" : "Mainnet"}
              </span>
            )}
          </div>
          <div className="flex items-center gap-3">
            {balances?.updatedAt && (
              <span className="text-xs text-gray-400">
                Updated {new Date(balances.updatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
              </span>
            )}
            <GlossyButton
              variant="ghost"
              onClick={() => onRefresh({ silent: true, forceBalances: true })}
              className="px-3 py-1.5 text-xs"
            >
              <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${isRefreshing ? "animate-spin" : ""}`} />
              Refresh Balance
            </GlossyButton>
          </div>
        </div>
        {balances?.error && !balances.spot && !balances.futures ? (
          <div className="rounded-xl border border-gray-200 bg-rose-50 px-4 py-3 text-xs text-rose-700">
            {balances.error}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="rounded-2xl border border-gray-200 bg-white/60 p-4">
              <p className="text-xs font-medium text-gray-500 uppercase tracking-wider">Spot Available</p>
              <p className="text-xl font-bold text-gray-800 mt-1">{fmtUsdt(balances?.spot?.available)}</p>
              {balances?.spot ? (
                <p className="text-xs text-gray-400 mt-1">
                  Total: {fmtUsdt(balances.spot.total)} · Locked: {balances.spot.locked.toFixed(2)}
                </p>
              ) : balances?.spotError ? (
                <p className="text-xs text-rose-600 mt-1">{balances.spotError}</p>
              ) : (
                <p className="text-xs text-gray-400 mt-1">Loading…</p>
              )}
            </div>
            <div className="rounded-2xl border border-gray-200 bg-white/60 p-4">
              <p className="text-xs font-medium text-gray-500 uppercase tracking-wider">Futures Available</p>
              <p className="text-xl font-bold text-gray-800 mt-1">{fmtUsdt(balances?.futures?.available)}</p>
              {balances?.futures ? (
                <p className="text-xs text-gray-400 mt-1">
                  Wallet: {fmtUsdt(balances.futures.walletBalance)} · uPnL: {balances.futures.unrealizedPnl >= 0 ? "+" : ""}{balances.futures.unrealizedPnl.toFixed(2)}
                </p>
              ) : balances?.futuresError ? (
                <p className="text-xs text-rose-600 mt-1">{balances.futuresError}</p>
              ) : (
                <p className="text-xs text-gray-400 mt-1">Loading…</p>
              )}
            </div>
            <div className="rounded-2xl border border-gray-200 bg-blue-50 p-4">
              <p className="text-xs font-medium text-gray-500 uppercase tracking-wider">Total Available</p>
              <p className="text-xl font-bold text-gray-800 mt-1">{fmtUsdt(balances?.totalAvailable)}</p>
              <p className="text-xs text-gray-500 mt-1">
                Total Balance: {fmtUsdt(balances?.totalBalance)}
              </p>
            </div>
          </div>
        )}
        {livePnl?.ok && livePnl.realized && (
          <div className="mt-4 pt-4 border-t border-gray-200/70">
            <div className="flex items-center justify-between flex-wrap gap-2 mb-2.5">
              <p className="text-xs font-semibold text-gray-600 uppercase tracking-wider">
                Live Binance PnL Breakdown (USDT)
              </p>
              <span className="px-2 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-[10px] font-semibold text-emerald-700">
                {livePnl.source === "binance"
                  ? "Binance Live (net of fees)"
                  : livePnl.source === "binance+db"
                    ? "Binance + DB"
                    : "DB Tracked"}
                {livePnl.testnet ? " · Testnet" : " · Mainnet"}
              </span>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-5 gap-2.5 text-xs">
              <div className="rounded-xl border border-gray-200 bg-white/60 px-3 py-2">
                <p className="text-[10px] text-gray-500 uppercase">Open uPnL</p>
                <p className={`text-sm font-bold ${pnlColor(livePnl.unrealizedPnl ?? 0)}`}>
                  {(livePnl.unrealizedPnl ?? 0) >= 0 ? "+" : ""}
                  {(livePnl.unrealizedPnl ?? 0).toFixed(2)}
                </p>
                <p className="text-[10px] text-gray-400">
                  S: {(livePnl.spotUnrealizedPnl ?? 0).toFixed(2)} · F: {(livePnl.futuresUnrealizedPnl ?? 0).toFixed(2)}
                </p>
              </div>
              <div className="rounded-xl border border-gray-200 bg-white/60 px-3 py-2">
                <p className="text-[10px] text-gray-500 uppercase">24h Realized</p>
                <p className={`text-sm font-bold ${pnlColor(livePnl.realized.today24h)}`}>
                  {livePnl.realized.today24h >= 0 ? "+" : ""}
                  {livePnl.realized.today24h.toFixed(2)}
                </p>
                <p className="text-[10px] text-gray-400">
                  S: {livePnl.realized.spot.today24h.toFixed(2)} · F: {livePnl.realized.futures.today24h.toFixed(2)}
                </p>
              </div>
              <div className="rounded-xl border border-gray-200 bg-white/60 px-3 py-2">
                <p className="text-[10px] text-gray-500 uppercase">7d Realized</p>
                <p className={`text-sm font-bold ${pnlColor(livePnl.realized.days7)}`}>
                  {livePnl.realized.days7 >= 0 ? "+" : ""}
                  {livePnl.realized.days7.toFixed(2)}
                </p>
                <p className="text-[10px] text-gray-400">
                  S: {livePnl.realized.spot.days7.toFixed(2)} · F: {livePnl.realized.futures.days7.toFixed(2)}
                </p>
              </div>
              <div className="rounded-xl border border-gray-200 bg-white/60 px-3 py-2">
                <p className="text-[10px] text-gray-500 uppercase">30d Realized</p>
                <p className={`text-sm font-bold ${pnlColor(livePnl.realized.days30)}`}>
                  {livePnl.realized.days30 >= 0 ? "+" : ""}
                  {livePnl.realized.days30.toFixed(2)}
                </p>
                <p className="text-[10px] text-gray-400">
                  Fut trades: {livePnl.realized.futures.trades30d}
                </p>
              </div>
              <div className="rounded-xl border border-gray-200 bg-white/60 px-3 py-2">
                <p className="text-[10px] text-gray-500 uppercase">Fees &amp; Funding (30d)</p>
                <p className={`text-sm font-bold ${pnlColor(livePnl.realized.futures.fees30d + livePnl.realized.futures.funding30d + livePnl.realized.spot.fees30d)}`}>
                  {(livePnl.realized.futures.fees30d + livePnl.realized.futures.funding30d + livePnl.realized.spot.fees30d).toFixed(2)}
                </p>
                <p className="text-[10px] text-gray-400">
                  Fee: {(livePnl.realized.futures.fees30d + livePnl.realized.spot.fees30d).toFixed(2)} · Fund: {livePnl.realized.futures.funding30d.toFixed(2)}
                </p>
              </div>
            </div>
          </div>
        )}
      </GlossyCard>

      <div className="bg-white/60 backdrop-blur-xl rounded-3xl border border-white/60 shadow-sm overflow-hidden">
        <div className="p-6 border-b border-white/60 flex items-center justify-between gap-4 flex-wrap">
          <div>
            <div className="flex items-center gap-2.5">
              <h2 className="text-lg font-bold text-gray-800">Recent Decisions</h2>
              {hasRunningRuns ? (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-blue-50 border border-gray-200 text-[11px] font-medium text-blue-600">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  Running · auto-updating
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-emerald-50 border border-gray-200 text-[11px] font-medium text-emerald-600">
                  <span className={`w-1.5 h-1.5 rounded-full bg-emerald-500 ${isRefreshing ? "animate-ping" : ""}`} />
                  Live
                </span>
              )}
            </div>
            <p className="text-xs text-gray-500 mt-0.5">
              Showing executed orders &amp; active runs · review HOLD / skipped runs in the Agents tab
            </p>
          </div>
          <div className="flex items-center gap-2">
            <GlossyButton
              variant="ghost"
              onClick={() => onRefresh({ silent: true })}
              className="px-3 py-1.5 text-xs"
            >
              <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${isRefreshing ? "animate-spin" : ""}`} />
              Refresh
            </GlossyButton>
            <GlossyButton
              variant="ghost"
              onClick={handleClearDecisions}
              disabled={clearingDecisions}
              className="px-3 py-1.5 text-xs"
            >
              {clearingDecisions ? "Clearing..." : "Clear All"}
            </GlossyButton>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="bg-gray-50/50 border-b border-gray-100/50">
                <th className="px-4 py-2 text-xs font-medium text-gray-500 uppercase whitespace-nowrap">Date / Time</th>
                <th className="px-4 py-2 text-xs font-medium text-gray-500 uppercase whitespace-nowrap">Symbol</th>
                <th className="px-4 py-2 text-xs font-medium text-gray-500 uppercase whitespace-nowrap">Model</th>
                <th className="px-4 py-2 text-xs font-medium text-gray-500 uppercase whitespace-nowrap">Agent Flow</th>
                <th className="px-4 py-2 text-xs font-medium text-gray-500 uppercase whitespace-nowrap">Final</th>
                <th className="px-4 py-2 text-xs font-medium text-gray-500 uppercase whitespace-nowrap">Actions</th>
              </tr>
            </thead>
            <tbody>
              {recentOrderRuns.length === 0 ? (
                <tr>
                  <td colSpan={6} className="p-8 text-center text-gray-500">
                    No executed orders yet. Check the Agents tab to review HOLD / skipped analysis runs.
                  </td>
                </tr>
              ) : (
                recentOrderRuns.flatMap((run) => {
                  const isExpanded = expandedRunKey === run.key;
                  const superStep = run.steps.super;
                  const flowAgents: string[] = [
                    ...(run.isAuto || run.steps.scanner ? ["scanner"] : []),
                    "ta",
                    "sentiment",
                    "super",
                    ...(run.steps.execution || run.awaitingExecution ? ["execution"] : []),
                  ];
                  const rowKey = run.key;

                  const mainRow = (
                    <tr
                      key={rowKey}
                      onClick={() => setExpandedRunKey(isExpanded ? null : run.key)}
                      className={`border-b border-gray-100/50 cursor-pointer transition-colors hover:bg-gray-50/50 ${
                        run.hasError ? "bg-rose-50" : run.isRunning ? "bg-blue-50" : ""
                      }`}
                    >
                      <td className="px-4 py-3 text-xs text-gray-700 whitespace-nowrap align-middle">
                        {new Date(run.latestAt).toLocaleDateString()}{" "}
                        {new Date(run.latestAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                      </td>
                      <td className="px-4 py-3 text-xs font-semibold text-gray-800 whitespace-nowrap align-middle">
                        <div className="flex items-center gap-1.5">
                          {run.isRunning && <Loader2 className="w-3 h-3 animate-spin text-blue-600 shrink-0" />}
                          <span>{run.symbol}</span>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-xs align-middle">
                        {run.models.length > 0 ? (
                          <div className="flex flex-wrap gap-1">
                            {run.models.map((m) => (
                              <span
                                key={m}
                                onMouseEnter={(e) =>
                                  showHover(
                                    e,
                                    run.symbol,
                                    `Model: ${m}`,
                                    run.allSteps.filter((s) => s.model === m)
                                  )
                                }
                                onMouseLeave={() => setHoverInfo(null)}
                                className="inline-block px-2 py-0.5 rounded-full bg-blue-50 border border-gray-200 text-[11px] font-mono text-gray-700 whitespace-nowrap"
                              >
                                {m}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <span className="text-gray-400">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs align-middle">
                        <div className="flex items-center flex-nowrap gap-1.5 min-w-max">
                          {flowAgents.map((agentKey, idx) => {
                            const step = run.steps[agentKey];
                            const stepError = step ? isDecisionError(step) : false;
                            return (
                              <div key={agentKey} className="flex items-center gap-1.5">
                                {idx > 0 && <ArrowRight className="w-3 h-3 text-gray-400 shrink-0" />}
                                {step ? (
                                  <div
                                    onMouseEnter={(e) =>
                                      showHover(
                                        e,
                                        run.symbol,
                                        AGENT_LABELS[agentKey] ?? agentKey,
                                        [step]
                                      )
                                    }
                                    onMouseLeave={() => setHoverInfo(null)}
                                    className={`px-2 py-1 rounded-lg border text-[11px] leading-tight whitespace-nowrap ${
                                      stepError
                                        ? "bg-rose-50 border-gray-200"
                                        : "bg-white/60 border-gray-200"
                                    }`}
                                  >
                                    <div className="flex items-center gap-1.5">
                                      <span className="text-gray-500 font-medium">
                                        {AGENT_LABELS[agentKey] ?? agentKey}
                                      </span>
                                      {agentKey === "scanner" ? (
                                        <span className="font-semibold text-blue-600">
                                          {step.symbol}
                                        </span>
                                      ) : (
                                        <span className={`font-semibold ${sideColor(step.side)}`}>
                                          {step.side}
                                        </span>
                                      )}
                                      <span className="text-gray-500">{step.confidence.toFixed(2)}</span>
                                    </div>
                                    {step.model && (
                                      <div className="text-[10px] font-mono text-gray-400 mt-0.5">
                                        {step.model}
                                      </div>
                                    )}
                                  </div>
                                ) : run.isRunning ? (
                                  <div className="px-2 py-1 rounded-lg border border-gray-200 bg-blue-50 text-[11px] leading-tight whitespace-nowrap animate-pulse">
                                    <div className="flex items-center gap-1.5">
                                      <Loader2 className="w-3 h-3 animate-spin text-blue-600 shrink-0" />
                                      <span className="text-gray-700 font-medium">
                                        {AGENT_LABELS[agentKey] ?? agentKey}
                                      </span>
                                      <span className="text-blue-600 font-medium">
                                        {agentKey === "scanner"
                                          ? "Picking coin..."
                                          : (agentKey === "ta" || agentKey === "sentiment") && run.isAuto && !run.steps.scanner
                                            ? "Waiting..."
                                            : agentKey === "super" && (!run.steps.ta || !run.steps.sentiment)
                                              ? "Waiting..."
                                              : "Running..."}
                                      </span>
                                    </div>
                                    {agentKey !== "execution" && run.models[0] && (
                                      <div className="text-[10px] font-mono text-gray-400 mt-0.5">
                                        {run.models[0]}
                                      </div>
                                    )}
                                  </div>
                                ) : (
                                  <div className="px-2 py-1 rounded-lg border border-gray-200 bg-gray-50/50 text-[11px] text-gray-400 whitespace-nowrap">
                                    {AGENT_LABELS[agentKey] ?? agentKey}: —
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-xs whitespace-nowrap align-middle">
                        {superStep ? (
                          <div className="flex items-center gap-1.5">
                            <span className={`font-semibold ${sideColor(superStep.side)}`}>
                              {superStep.side}
                            </span>
                            <span className="text-gray-500">{superStep.confidence.toFixed(2)}</span>
                            {run.executed ? (
                              <span title="Order executed">✅</span>
                            ) : run.awaitingExecution ? (
                              <Loader2 className="w-3 h-3 animate-spin text-blue-600" />
                            ) : null}
                          </div>
                        ) : run.isRunning ? (
                          <span className="inline-flex items-center gap-1 text-blue-600 font-medium">
                            <Loader2 className="w-3 h-3 animate-spin" />
                            Pending
                          </span>
                        ) : (
                          <span className="text-gray-400">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs whitespace-nowrap align-middle">
                        <div className="flex items-center gap-2">
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              setExpandedRunKey(isExpanded ? null : run.key);
                            }}
                            className="text-blue-600 hover:text-blue-800 underline"
                          >
                            {isExpanded ? "Hide" : "Details"}
                          </button>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              navigator.clipboard.writeText(formatRunSummary(run));
                            }}
                            className="text-blue-600 hover:text-blue-800 underline"
                            title="Copy full flow summary"
                          >
                            Copy
                          </button>
                        </div>
                      </td>
                    </tr>
                  );

                  if (!isExpanded) return [mainRow];

                  const detailRow = (
                    <tr key={`${rowKey}-detail`} className="border-b border-gray-100/50 bg-gray-50/50">
                      <td colSpan={6} className="px-4 py-3">
                        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                          {run.allSteps.map((step) => {
                            const errFlag = isDecisionError(step);
                            return (
                              <div
                                key={step.id}
                                className={`rounded-xl border border-gray-200 p-3 text-xs ${
                                  errFlag ? "bg-rose-50" : "bg-white/60"
                                }`}
                              >
                                <div className="flex items-center justify-between gap-2 mb-1.5">
                                  <div className="flex items-center gap-1.5">
                                    <span className="font-semibold text-gray-800">
                                      {AGENT_LABELS[step.agent] ?? step.agent}
                                    </span>
                                    {step.agent === "scanner" ? (
                                      <span className="font-semibold text-blue-600">
                                        PICK {step.symbol}
                                      </span>
                                    ) : (
                                      <span className={`font-semibold ${sideColor(step.side)}`}>
                                        {step.side}
                                      </span>
                                    )}
                                    <span className="text-gray-500">
                                      ({step.confidence.toFixed(2)})
                                    </span>
                                    {step.executed && <span>✅</span>}
                                  </div>
                                  <button
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      navigator.clipboard.writeText(step.reasoning);
                                    }}
                                    className={`underline ${errFlag ? "text-rose-600 hover:text-rose-800" : "text-blue-600 hover:text-blue-800"}`}
                                  >
                                    {errFlag ? "Copy Error" : "Copy"}
                                  </button>
                                </div>
                                <div className="text-[11px] text-gray-500 mb-1.5 flex items-center justify-between gap-2">
                                  <span className="font-mono">
                                    model: {step.model ?? "none (non-LLM)"}
                                  </span>
                                  <span>
                                    {new Date(step.createdAt).toLocaleTimeString([], {
                                      hour: "2-digit",
                                      minute: "2-digit",
                                      second: "2-digit",
                                    })}
                                  </span>
                                </div>
                                <p className="text-gray-700 leading-relaxed whitespace-pre-wrap break-words">
                                  {step.reasoning}
                                </p>
                              </div>
                            );
                          })}
                        </div>
                      </td>
                    </tr>
                  );

                  return [mainRow, detailRow];
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {hoverInfo && (
        <div
          style={{
            position: "fixed",
            left: hoverInfo.left,
            top: hoverInfo.top,
            width: 360,
            transform: hoverInfo.placeAbove ? "translateY(-100%)" : undefined,
            zIndex: 50,
          }}
          className="pointer-events-none rounded-2xl border border-gray-200 bg-white shadow-xl p-3.5 text-xs"
        >
          <div className="flex items-center justify-between gap-2 pb-2 mb-2 border-b border-gray-100">
            <span className="font-semibold text-gray-800">{hoverInfo.symbol}</span>
            <span className="font-mono text-[11px] text-gray-500 truncate">{hoverInfo.label}</span>
          </div>
          <div className="space-y-2.5">
            {hoverInfo.items.map((item) => {
              const errFlag = isDecisionError(item);
              return (
                <div
                  key={item.id}
                  className={`rounded-xl border border-gray-200 p-2.5 ${
                    errFlag ? "bg-rose-50" : "bg-gray-50"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <div className="flex items-center gap-1.5">
                      <span className="font-semibold text-gray-800">
                        {AGENT_LABELS[item.agent] ?? item.agent}
                      </span>
                      {item.agent === "scanner" ? (
                        <span className="font-semibold text-blue-600">
                          PICK {item.symbol}
                        </span>
                      ) : (
                        <span className={`font-semibold ${sideColor(item.side)}`}>
                          {item.side}
                        </span>
                      )}
                      <span className="text-gray-500">({item.confidence.toFixed(2)})</span>
                      {item.executed && <span>✅</span>}
                    </div>
                    <span className="text-[10px] text-gray-400">
                      {new Date(item.createdAt).toLocaleTimeString([], {
                        hour: "2-digit",
                        minute: "2-digit",
                        second: "2-digit",
                      })}
                    </span>
                  </div>
                  <div className="text-[11px] font-mono text-gray-500 mb-1">
                    model: {item.model ?? "none (non-LLM)"}
                  </div>
                  <p className="text-[11px] text-gray-700 leading-relaxed whitespace-pre-wrap break-words max-h-36 overflow-hidden">
                    {item.reasoning}
                  </p>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="bg-white/60 backdrop-blur-xl rounded-3xl border border-white/60 shadow-sm overflow-hidden">
        <div className="p-6 border-b border-white/60 flex items-center justify-between">
          <h2 className="text-lg font-bold text-gray-800">Positions</h2>
          <GlossyButton variant="ghost" onClick={() => onRefresh({ silent: true })}>
            <RefreshCw className={`w-4 h-4 mr-2 ${isRefreshing ? "animate-spin" : ""}`} /> Refresh
          </GlossyButton>
        </div>
        {/* Mobile-only native card list (desktop table unchanged below) */}
        <div className="md:hidden divide-y divide-gray-100/70">
          {positions.length === 0 ? (
            <div className="p-8 text-center text-sm text-gray-500">No open positions</div>
          ) : (
            positions.map((p) => {
              const market = p.market === "FUTURES" ? "FUTURES" : "SPOT";
              const isOpen = p.status === "open";
              const displayPnl = isOpen && typeof p.unrealizedPnl === "number" ? p.unrealizedPnl : p.pnl;
              const chartOpen = Boolean(expandedCharts[p.id]);
              const chartTestnet = balances?.testnet ?? livePnl?.testnet ?? true;
              return (
                <div key={p.id} className={chartOpen ? "bg-blue-50/20" : ""}>
                  <div className="p-4 space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-bold text-gray-800 text-base">{p.symbol}</span>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border border-gray-200 ${
                              market === "FUTURES" ? "bg-blue-50 text-blue-600" : "bg-gray-100 text-gray-600"
                            }`}
                          >
                            {market}
                            {market === "FUTURES" && p.marginType ? ` · ${p.marginType}` : ""}
                          </span>
                        </div>
                        <div className="flex items-center gap-2 mt-1 text-xs">
                          <span className={`font-semibold ${sideColor(p.side === "LONG" ? "BUY" : p.side === "SHORT" ? "SELL" : p.side)}`}>
                            {p.side} {p.leverage ?? 1}x
                          </span>
                          <span className="text-gray-400">·</span>
                          <span className={`font-medium ${p.status === "pending" ? "text-amber-600" : p.status === "canceled" ? "text-gray-400" : statusColor(p.status)}`}>
                            {p.status}
                          </span>
                        </div>
                      </div>
                      <div className={`text-right ${pnlColor(displayPnl)}`}>
                        <div className="font-bold text-sm font-mono">
                          {displayPnl >= 0 ? "+" : ""}
                          {displayPnl.toFixed(2)}
                        </div>
                        <div className="text-[10px] text-gray-400">
                          USDT{isOpen && typeof p.unrealizedPct === "number" ? ` · ${p.unrealizedPct >= 0 ? "+" : ""}${p.unrealizedPct.toFixed(2)}%` : ""}
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2 text-xs">
                      <div className="rounded-xl bg-gray-50 px-3 py-2 border border-gray-100">
                        <div className="text-[10px] uppercase text-gray-400">Entry</div>
                        <div className="font-mono font-semibold text-gray-800">{p.entryPrice.toFixed(4)}</div>
                      </div>
                      <div className="rounded-xl bg-gray-50 px-3 py-2 border border-gray-100">
                        <div className="text-[10px] uppercase text-gray-400">Mark</div>
                        <div className="font-mono font-semibold text-gray-800">{p.markPrice != null ? p.markPrice.toFixed(4) : "—"}</div>
                      </div>
                      <div className="rounded-xl bg-rose-50 px-3 py-2 border border-rose-100">
                        <div className="flex items-center justify-between text-[10px] uppercase text-rose-500">
                          <span>SL</span>
                          {isOpen && p.slPrice !== null && (
                            <span className={p.slPlaced ? "text-emerald-600 font-bold" : "text-amber-600 font-bold"}>
                              {p.slPlaced ? "✓" : "⚠"}
                            </span>
                          )}
                        </div>
                        <div className="font-mono font-semibold text-gray-800">{p.slPrice !== null ? p.slPrice.toFixed(4) : "—"}</div>
                      </div>
                      <div className="rounded-xl bg-emerald-50 px-3 py-2 border border-emerald-100">
                        <div className="flex items-center justify-between text-[10px] uppercase text-emerald-600">
                          <span>TP</span>
                          {isOpen && p.tpPrice !== null && (
                            <span className={p.tpPlaced ? "text-emerald-600 font-bold" : "text-amber-600 font-bold"}>
                              {p.tpPlaced ? "✓" : "⚠"}
                            </span>
                          )}
                        </div>
                        <div className="font-mono font-semibold text-gray-800">{p.tpPrice !== null ? p.tpPrice.toFixed(4) : "—"}</div>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => toggleChart(p.id)}
                      aria-expanded={chartOpen}
                      className={`w-full flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border transition ${
                        chartOpen
                          ? "bg-blue-600 text-white border-blue-600 shadow-sm"
                          : "bg-white text-gray-700 border-gray-200"
                      }`}
                    >
                      <CandlestickChart className="w-4 h-4" />
                      <span>{chartOpen ? "Hide Chart" : "View Chart (Entry / TP / SL)"}</span>
                      {chartOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                    </button>
                  </div>

                  {chartOpen && (
                    <PositionChart position={p} testnet={chartTestnet} />
                  )}
                </div>
              );
            })
          )}
        </div>

        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left">
            <thead>
              <tr className="bg-gray-50/50 border-b border-gray-100/50">
                <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Symbol</th>
                <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Market</th>
                <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Side</th>
                <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Lev</th>
                <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Entry</th>
                <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Mark</th>
                <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Qty</th>
                <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">SL</th>
                <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">TP</th>
                <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Status</th>
                <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">PnL (USDT)</th>
                <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase text-right">Chart</th>
              </tr>
            </thead>
            <tbody>
              {positions.length === 0 ? (
                <tr>
                  <td colSpan={12} className="p-8 text-center text-gray-500">No open positions</td>
                </tr>
              ) : (
                positions.map((p) => {
                  const market = p.market === "FUTURES" ? "FUTURES" : "SPOT";
                  const isOpen = p.status === "open";
                  const displayPnl = isOpen && typeof p.unrealizedPnl === "number" ? p.unrealizedPnl : p.pnl;
                  const chartOpen = Boolean(expandedCharts[p.id]);
                  const chartTestnet = balances?.testnet ?? livePnl?.testnet ?? true;
                  return (
                    <Fragment key={p.id}>
                      <tr className={`border-b border-gray-100/50 hover:bg-gray-50/50 ${chartOpen ? "bg-blue-50/30" : ""}`}>
                        <td className="px-4 py-3 font-medium text-gray-800">{p.symbol}</td>
                        <td className="px-4 py-3 text-xs">
                          <span
                            className={`px-2 py-0.5 rounded-full border border-gray-200 font-semibold ${
                              market === "FUTURES" ? "bg-blue-50 text-blue-600" : "bg-gray-100 text-gray-600"
                            }`}
                          >
                            {market}
                          </span>
                          {market === "FUTURES" && p.marginType && (
                            <div className="mt-1 text-[10px] font-semibold text-indigo-600">{p.marginType}</div>
                          )}
                        </td>
                        <td className={`px-4 py-3 text-sm font-medium ${sideColor(p.side === "LONG" ? "BUY" : p.side === "SHORT" ? "SELL" : p.side)}`}>{p.side}</td>
                        <td className="px-4 py-3 text-xs text-gray-600">{p.leverage ?? 1}x</td>
                        <td className="px-4 py-3 text-sm text-gray-700" title={p.srNote ?? undefined}>{p.entryPrice.toFixed(4)}</td>
                        <td className="px-4 py-3 text-sm text-gray-700">
                          {p.markPrice != null ? p.markPrice.toFixed(4) : "—"}
                        </td>
                        <td className="px-4 py-3 text-sm text-gray-700">{p.quantity.toFixed(6)}</td>
                        <td className="px-4 py-3 text-sm text-gray-700" title={p.protectionError ?? undefined}>
                          {p.slPrice !== null ? (
                            <span className="inline-flex items-center gap-1">
                              {p.slPrice.toFixed(4)}
                              {isOpen && (
                                <span
                                  className={`text-[10px] font-bold ${p.slPlaced ? "text-green-600" : "text-amber-600"}`}
                                  title={p.slPlaced ? "SL active on Binance" : (p.protectionError ?? "SL not placed on Binance yet")}
                                >
                                  {p.slPlaced ? "✓" : "⚠"}
                                </span>
                              )}
                            </span>
                          ) : "—"}
                        </td>
                        <td className="px-4 py-3 text-sm text-gray-700" title={p.protectionError ?? undefined}>
                          {p.tpPrice !== null ? (
                            <span className="inline-flex items-center gap-1">
                              {p.tpPrice.toFixed(4)}
                              {isOpen && (
                                <span
                                  className={`text-[10px] font-bold ${p.tpPlaced ? "text-green-600" : "text-amber-600"}`}
                                  title={p.tpPlaced ? "TP active on Binance" : (p.protectionError ?? "TP not placed on Binance yet")}
                                >
                                  {p.tpPlaced ? "✓" : "⚠"}
                                </span>
                              )}
                            </span>
                          ) : "—"}
                        </td>
                        <td className={`px-4 py-3 text-sm font-medium ${p.status === "pending" ? "text-amber-600" : p.status === "canceled" ? "text-gray-400" : statusColor(p.status)}`}>
                          {p.status}
                        </td>
                        <td className={`px-4 py-3 text-sm font-semibold ${pnlColor(displayPnl)}`}>
                          <div>
                            {displayPnl >= 0 ? "+" : ""}
                            {displayPnl.toFixed(2)}
                            {isOpen && p.pnlSource === "binance" && (
                              <span className="ml-1 text-[10px] font-medium text-blue-600">live</span>
                            )}
                          </div>
                          {isOpen && typeof p.unrealizedPct === "number" && (
                            <div className="text-[10px] font-normal opacity-80">
                              {p.unrealizedPct >= 0 ? "+" : ""}
                              {p.unrealizedPct.toFixed(2)}%
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <button
                            type="button"
                            onClick={() => toggleChart(p.id)}
                            aria-expanded={chartOpen}
                            className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition ${
                              chartOpen
                                ? "bg-blue-600 text-white border-blue-600 shadow-sm"
                                : "bg-white text-gray-700 border-gray-200 hover:border-blue-300 hover:text-blue-600"
                            }`}
                          >
                            <CandlestickChart className="w-3.5 h-3.5" />
                            <span>Chart</span>
                            {chartOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                          </button>
                        </td>
                      </tr>
                      {chartOpen && (
                        <tr className="border-b border-gray-100/70">
                          <td colSpan={12} className="p-0">
                            <PositionChart position={p} testnet={chartTestnet} />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div className="bg-white/60 backdrop-blur-xl rounded-3xl border border-white/60 shadow-sm overflow-hidden">
        <div className="p-6 border-b border-white/60 flex items-center justify-between">
          <div>
            <h2 className="text-lg font-bold text-gray-800">Interval Reports</h2>
            <p className="text-xs text-gray-500 mt-0.5">Snapshot generated on each report interval</p>
          </div>
        </div>
        {/* Mobile-only Interval Reports cards */}
        <div className="md:hidden divide-y divide-gray-100/70">
          {reports.length === 0 ? (
            <div className="p-8 text-center text-sm text-gray-500">No reports yet</div>
          ) : (
            reports.map((r) => (
              <div key={r.id} className="p-4 space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-gray-800">{new Date(r.periodStart).toLocaleDateString()}</span>
                  <span className={`font-mono font-bold ${pnlColor(r.pnl4h)}`}>
                    {r.pnl4h >= 0 ? "+" : ""}{r.pnl4h.toFixed(2)} USDT
                  </span>
                </div>
                <div className="flex items-center justify-between text-gray-600">
                  <span>Balance: <strong className="font-mono text-gray-800">{r.balance.toFixed(2)}</strong></span>
                  <span>Open: <strong className="text-gray-800">{r.openPositions}</strong></span>
                </div>
                <div className="text-[11px] text-gray-500 truncate">
                  {r.watchlist.join(", ")} · {new Date(r.createdAt).toLocaleString()}
                </div>
              </div>
            ))
          )}
        </div>

        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left">
            <thead>
              <tr className="bg-gray-50/50 border-b border-gray-100/50">
                <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Period</th>
                <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Balance</th>
                <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Interval PnL</th>
                <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Open Pos.</th>
                <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Watchlist</th>
                <th className="px-4 py-3 text-xs font-medium text-gray-500 uppercase">Generated</th>
              </tr>
            </thead>
            <tbody>
              {reports.length === 0 ? (
                <tr>
                  <td colSpan={6} className="p-8 text-center text-gray-500">No reports yet</td>
                </tr>
              ) : (
                reports.map((r) => (
                  <tr key={r.id} className="border-b border-gray-100/50 hover:bg-gray-50/50">
                    <td className="px-4 py-3 font-medium text-gray-800">{new Date(r.periodStart).toLocaleDateString()}</td>
                    <td className="px-4 py-3 text-sm text-gray-700">{r.balance.toFixed(2)} USDT</td>
                    <td className={`px-4 py-3 text-sm font-semibold ${pnlColor(r.pnl4h)}`}>{r.pnl4h.toFixed(2)}</td>
                    <td className="px-4 py-3 text-sm text-gray-700">{r.openPositions}</td>
                    <td className="px-4 py-3 text-sm text-gray-600">{r.watchlist.join(", ")}</td>
                    <td className="px-4 py-3 text-xs text-gray-500">{new Date(r.createdAt).toLocaleString()}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function SettingsTab({ onRefresh }: { onRefresh: () => void }) {
  const [settings, setSettings] = useState<any>(null);
  const [secrets, setSecrets] = useState({
    binanceApiKey: "",
    binanceApiSecret: "",
    binanceFuturesApiKey: "",
    binanceFuturesApiSecret: "",
    aiApiKey: "",
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [pairCode, setPairCode] = useState<string | null>(null);
  const [pairExpiresSec, setPairExpiresSec] = useState<number>(0);
  const [pairBusy, setPairBusy] = useState(false);
  const [pairError, setPairError] = useState<string | null>(null);

  const handleGeneratePairCode = async () => {
    setPairBusy(true);
    setPairError(null);
    try {
      const res = await apiPost("/api/auth/pair/create", {});
      setPairCode(String(res.code));
      setPairExpiresSec(Number(res.expiresInSec ?? 300));
    } catch (err: any) {
      setPairError(err?.message ?? "Failed to generate code");
    } finally {
      setPairBusy(false);
    }
  };

  useEffect(() => {
    apiGet("/api/settings")
      .then((data) => {
        setSettings(data ?? {});
        setLoading(false);
      })
      .catch((err) => {
        setError(err.message);
        setLoading(false);
      });
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      await apiPut("/api/settings", {
        binanceMode: settings.binanceMode || "SPOT",
        testnet: settings.testnet ?? true,
        aiBaseUrl: settings.aiBaseUrl?.trim() || undefined,
        aiModel: settings.aiModel?.trim() || undefined,
        aiFallbackModel: settings.aiFallbackModel?.trim() || undefined,
        aiTemperature: settings.aiTemperature ?? 0.7,
        riskMaxAllocationPct: settings.riskMaxAllocationPct ?? 10,
        riskMaxOpenPositions: settings.riskMaxOpenPositions ?? 5,
        riskMaxLeverage: settings.riskMaxLeverage ?? 5,
        riskDailyDrawdownKillPct: settings.riskDailyDrawdownKillPct ?? 5,
        riskSlPct: settings.riskSlPct ?? 2,
        riskTpPct: settings.riskTpPct ?? 4,
        ...(settings.ntfyTopic !== undefined ? { ntfyTopic: String(settings.ntfyTopic).trim() } : {}),
        ...(secrets.binanceApiKey.trim()
          ? { binanceApiKey: secrets.binanceApiKey.trim() }
          : {}),
        ...(secrets.binanceApiSecret.trim()
          ? { binanceApiSecret: secrets.binanceApiSecret.trim() }
          : {}),
        ...(secrets.binanceFuturesApiKey.trim()
          ? { binanceFuturesApiKey: secrets.binanceFuturesApiKey.trim() }
          : {}),
        ...(secrets.binanceFuturesApiSecret.trim()
          ? { binanceFuturesApiSecret: secrets.binanceFuturesApiSecret.trim() }
          : {}),
        ...(secrets.aiApiKey.trim() ? { aiApiKey: secrets.aiApiKey.trim() } : {}),
      });
      setSaved(true);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="max-w-2xl mx-auto py-20 animate-pulse">
        <div className="w-16 h-16 rounded-full bg-blue-200 mx-auto mb-4" />
        <p className="text-center text-gray-600">Loading settings...</p>
      </div>
    );
  }

  return (
    <div className="max-w-2xl mx-auto space-y-6">
      <div className="bg-white/60 backdrop-blur-xl rounded-3xl border border-white/60 shadow-sm p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-bold text-gray-800">Link iPhone App</h2>
            <p className="text-xs text-gray-500 mt-1">
              Generate a one-time 6-digit code to sign in on your iPhone without copying a JWT token.
            </p>
          </div>
          <GlossyButton
            type="button"
            variant="ghost"
            disabled={pairBusy}
            onClick={handleGeneratePairCode}
            className="px-4 py-2 text-xs whitespace-nowrap"
          >
            {pairBusy ? "Generating..." : "Generate 6-Digit Code"}
          </GlossyButton>
        </div>
        {pairError && (
          <p className="mt-3 text-xs text-rose-600">{pairError}</p>
        )}
        {pairCode && (
          <div className="mt-4 flex items-center justify-between rounded-2xl border border-gray-200 bg-blue-50 px-5 py-3">
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-wider text-gray-500">
                Enter this code on your iPhone (expires in {Math.round(pairExpiresSec / 60)} min)
              </p>
              <p className="text-2xl font-bold font-mono tracking-[0.35em] text-blue-600 mt-1">
                {pairCode}
              </p>
            </div>
            <button
              type="button"
              onClick={() => navigator.clipboard.writeText(pairCode)}
              className="text-xs text-blue-600 hover:text-blue-800 underline"
            >
              Copy
            </button>
          </div>
        )}
      </div>

      <div className="bg-white/60 backdrop-blur-xl rounded-3xl border border-white/60 shadow-sm p-8">
        <h2 className="text-lg font-bold text-gray-800 mb-6">Settings</h2>
        <p className="text-sm text-gray-500 mb-6">
          Configure your Binance API keys and risk parameters. These are encrypted and tied to your Google account.
        </p>

        {error && (
          <div className="bg-rose-50 border border-rose-200 rounded-xl p-4 mb-6 text-rose-700 text-sm">
            {error}
          </div>
        )}
        {saved && (
          <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 mb-6 text-emerald-700 text-sm flex items-center gap-2">
            <span>✅</span> Settings saved successfully.
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-5">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            <div className="bg-white/50 rounded-xl p-4 border border-white/50">
              <label className="block text-xs font-medium text-gray-500 uppercase mb-2">Binance API Key</label>
              <input
                type="text"
                value={secrets.binanceApiKey}
                placeholder={settings.binanceApiKey ? "Saved — leave blank to keep" : "Required for first setup"}
                onChange={(e) => setSecrets({ ...secrets, binanceApiKey: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-white/60 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
              />
            </div>
            <div className="bg-white/50 rounded-xl p-4 border border-white/50">
              <label className="block text-xs font-medium text-gray-500 uppercase mb-2">Binance API Secret</label>
              <input
                type="password"
                value={secrets.binanceApiSecret}
                placeholder={settings.binanceApiSecret ? "Saved — leave blank to keep" : "Required for first setup"}
                onChange={(e) => setSecrets({ ...secrets, binanceApiSecret: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-white/60 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
              />
            </div>
            <div className="bg-white/50 rounded-xl p-4 border border-white/50">
              <label className="block text-xs font-medium text-gray-500 uppercase mb-2">
                Futures API Key (Testnet separate)
              </label>
              <input
                type="text"
                value={secrets.binanceFuturesApiKey}
                placeholder={
                  settings.binanceFuturesApiKey
                    ? "Saved — leave blank to keep"
                    : "Optional (reuses main key on Mainnet)"
                }
                onChange={(e) => setSecrets({ ...secrets, binanceFuturesApiKey: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-white/60 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
              />
            </div>
            <div className="bg-white/50 rounded-xl p-4 border border-white/50">
              <label className="block text-xs font-medium text-gray-500 uppercase mb-2">
                Futures API Secret (Testnet separate)
              </label>
              <input
                type="password"
                value={secrets.binanceFuturesApiSecret}
                placeholder={
                  settings.binanceFuturesApiSecret
                    ? "Saved — leave blank to keep"
                    : "Optional (reuses main secret on Mainnet)"
                }
                onChange={(e) => setSecrets({ ...secrets, binanceFuturesApiSecret: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-white/60 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
              />
            </div>
          </div>

          <div className="space-y-4 rounded-2xl border border-white/50 bg-white/30 p-5">
            <div>
              <h3 className="font-semibold text-gray-800">AI provider</h3>
              <p className="mt-1 text-sm text-gray-500">
                Add a provider URL, primary model, fallback model, and API key for agent decisions. Leaving these blank uses the server .env defaults. The key is encrypted; leave it blank to keep a saved key.
              </p>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-gray-500 uppercase mb-2">AI API URL</label>
                <input
                  type="url"
                  value={settings.aiBaseUrl || ""}
                  placeholder="https://generativelanguage.googleapis.com"
                  onChange={(e) => setSettings({ ...settings, aiBaseUrl: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-white/60 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-500 uppercase mb-2">AI Model</label>
                <input
                  type="text"
                  value={settings.aiModel || ""}
                  placeholder="gemini-helium"
                  onChange={(e) => setSettings({ ...settings, aiModel: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-white/60 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-500 uppercase mb-2">AI Fallback Model</label>
                <input
                  type="text"
                  value={settings.aiFallbackModel || ""}
                  placeholder="gemini-3.5-flash-lite"
                  onChange={(e) => setSettings({ ...settings, aiFallbackModel: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-white/60 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-500 uppercase mb-2">AI API Key</label>
                <input
                  type="password"
                  value={secrets.aiApiKey}
                  placeholder={settings.aiApiKey ? "Saved — leave blank to keep" : "Enter provider API key"}
                  onChange={(e) => setSecrets({ ...secrets, aiApiKey: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-white/60 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
                />
              </div>
            </div>
          </div>

          <div className="bg-white/50 rounded-xl p-4 border border-white/50">
            <label className="block text-xs font-medium text-gray-500 uppercase mb-2">Binance Mode</label>
            <select
              defaultValue={settings.binanceMode || "SPOT"}
              onChange={(e) => setSettings({ ...settings, binanceMode: e.target.value })}
              className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-white/60 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
            >
              <option value="SPOT">SPOT</option>
              <option value="FUTURES">FUTURES</option>
              <option value="BOTH">BOTH</option>
            </select>
          </div>

          <div className="flex items-center gap-3 p-4 bg-blue-50 rounded-lg border border-blue-100">
            <input
              type="checkbox"
              defaultChecked={settings.testnet !== false}
              onChange={(e) => setSettings({ ...settings, testnet: e.target.checked })}
              className="w-5 h-5 text-blue-600 rounded"
            />
            <label className="text-sm font-medium text-gray-700">
              Testnet Mode (Safe for development)
            </label>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-4 gap-4 pt-2">
            <div className="bg-white/50 rounded-xl p-4 border border-white/50">
              <label className="block text-xs font-medium text-gray-500 uppercase mb-2">Max Allocation %</label>
              <input
                type="number"
                defaultValue={settings.riskMaxAllocationPct ?? 10}
                onChange={(e) => setSettings({ ...settings, riskMaxAllocationPct: Number(e.target.value) })}
                className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-white/60 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
              />
            </div>
            <div className="bg-white/50 rounded-xl p-4 border border-white/50">
              <label className="block text-xs font-medium text-gray-500 uppercase mb-2">Max Open Positions</label>
              <input
                type="number"
                defaultValue={settings.riskMaxOpenPositions ?? 5}
                onChange={(e) => setSettings({ ...settings, riskMaxOpenPositions: Number(e.target.value) })}
                className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-white/60 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
              />
            </div>
            <div className="bg-white/50 rounded-xl p-4 border border-white/50">
              <label className="block text-xs font-medium text-gray-500 uppercase mb-2">Max Leverage (Futures)</label>
              <input
                type="number"
                min={1}
                max={20}
                defaultValue={settings.riskMaxLeverage ?? 5}
                onChange={(e) => setSettings({ ...settings, riskMaxLeverage: Number(e.target.value) })}
                className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-white/60 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
              />
            </div>
            <div className="bg-white/50 rounded-xl p-4 border border-white/50">
              <label className="block text-xs font-medium text-gray-500 uppercase mb-2">SL % / TP %</label>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="number"
                  defaultValue={settings.riskSlPct ?? 2}
                  onChange={(e) => setSettings({ ...settings, riskSlPct: Number(e.target.value) })}
                  className="px-3 py-2 rounded-lg border border-gray-200 bg-white/60 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
                />
                <input
                  type="number"
                  defaultValue={settings.riskTpPct ?? 4}
                  onChange={(e) => setSettings({ ...settings, riskTpPct: Number(e.target.value) })}
                  className="px-3 py-2 rounded-lg border border-gray-200 bg-white/60 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
                />
              </div>
            </div>
          </div>

          <div className="space-y-2 rounded-2xl border border-white/50 bg-white/30 p-5">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div>
                <h3 className="font-semibold text-gray-800">iPhone Notifications (Entries, TP/SL &amp; Auto Runs)</h3>
                <p className="mt-0.5 text-xs text-gray-500">
                  Optional free lock-screen push via ntfy.sh — subscribe to this secret topic in the iPhone ntfy app (works even on a free Apple Personal Team).
                </p>
              </div>
              <GlossyButton
                type="button"
                variant="ghost"
                onClick={async () => {
                  try {
                    const res = await apiPost("/api/settings/push-test", {});
                    setError(null);
                    setSaved(Boolean(res?.ok));
                  } catch (err: any) {
                    setError(err?.message ?? "Test alert failed");
                  }
                }}
                className="px-3 py-1.5 text-xs"
              >
                Send Test Alert
              </GlossyButton>
            </div>
            <input
              type="text"
              value={settings.ntfyTopic || ""}
              placeholder="e.g. my-secret-binance-agent-987"
              onChange={(e) => setSettings({ ...settings, ntfyTopic: e.target.value })}
              className="w-full px-3 py-2 rounded-lg border border-gray-200 bg-white/60 text-sm focus:ring-2 focus:ring-blue-500 outline-none"
            />
          </div>

          <div className="pt-4">
            <GlossyButton type="submit" disabled={saving} className="w-full">
              {saving ? "Saving..." : "Save Changes"}
            </GlossyButton>
          </div>
        </form>
      </div>
    </div>
  );
}

function AgentsTab({
  agentPerf,
  decisions,
  loading,
  isRefreshing,
  onRefresh,
}: {
  agentPerf: any;
  decisions: Decision[];
  loading: boolean;
  isRefreshing: boolean;
  onRefresh: () => void;
}) {
  const runs = groupDecisionsIntoRuns(decisions);
  const [expandedRunKey, setExpandedRunKey] = useState<string | null>(null);
  const [openPrompts, setOpenPrompts] = useState<Record<string, boolean>>({});
  const [statusFilter, setStatusFilter] = useState<"taken" | "all" | "skipped">("taken");
  const [coinFilter, setCoinFilter] = useState<string>("ALL");
  const [fromDateTime, setFromDateTime] = useState<string>("");
  const [toDateTime, setToDateTime] = useState<string>("");
  const [showFlowDiagram, setShowFlowDiagram] = useState<boolean>(false);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem("agents_flow_expanded");
      if (saved === "1") setShowFlowDiagram(true);
    } catch {
      // ignore storage errors
    }
  }, []);

  const toggleFlowDiagram = () => {
    setShowFlowDiagram((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem("agents_flow_expanded", next ? "1" : "0");
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const availableCoins = Array.from(new Set(runs.map((r) => r.symbol))).sort();
  const fromMs = fromDateTime ? new Date(fromDateTime).getTime() : null;
  const toMs = toDateTime ? new Date(toDateTime).getTime() : null;

  const filteredRuns = runs.filter((run) => {
    const taken = isOrderTakenRun(run);
    if (statusFilter === "taken" && !taken) return false;
    if (statusFilter === "skipped" && taken) return false;
    if (coinFilter !== "ALL" && run.symbol !== coinFilter) return false;
    const t = new Date(run.latestAt).getTime();
    if (fromMs !== null && Number.isFinite(fromMs) && t < fromMs) return false;
    if (toMs !== null && Number.isFinite(toMs) && t > toMs) return false;
    return true;
  });

  useEffect(() => {
    if (filteredRuns.length > 0 && !filteredRuns.some((r) => r.key === expandedRunKey)) {
      setExpandedRunKey(filteredRuns[0].key);
    }
  }, [expandedRunKey, filteredRuns]);

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center py-20 animate-pulse">
        <div className="w-16 h-16 rounded-full bg-blue-200 mb-4" />
        <p className="text-gray-600">Loading agent telemetry...</p>
      </div>
    );
  }

  const byAgent: Record<string, any> = agentPerf?.byAgent || {};
  const totals = agentPerf?.totals || {
    totalTokens: 0,
    totalInputTokens: 0,
    totalOutputTokens: 0,
    totalThoughtTokens: 0,
    totalCostUsd: 0,
  };
  const timeline = agentPerf?.timeline || [];

  const flowNodes = [
    {
      key: "scanner",
      title: "Coin Analyser",
      role: "Auto-only · picks best liquid USDT pair from Binance 24h tickers",
      badge: "Auto",
    },
    {
      key: "ta",
      title: "TA Agent",
      role: "RSI(14), MACD, Bollinger(20,2), EMA20/50, S/R zones & ATR(14)",
      badge: "LLM",
    },
    {
      key: "sentiment",
      title: "Sentiment Agent",
      role: "Crypto Fear & Greed Index + latest Google News RSS headlines",
      badge: "LLM",
    },
    {
      key: "super",
      title: "Super Agent",
      role: "Synthesizes TA + Sentiment · enforces confidence >= 0.60",
      badge: "LLM",
    },
    {
      key: "execution",
      title: "Execution Agent",
      role: "Kill-switch, mode, max positions, sizing & Binance order",
      badge: "Non-LLM",
    },
  ];

  const renderNodeCard = (node: (typeof flowNodes)[number]) => {
    const stat = byAgent[node.key] || {};
    return (
      <div
        key={node.key}
        className="rounded-2xl border border-gray-200 bg-white/60 p-3.5 text-xs shadow-sm min-w-0"
      >
        <div className="flex items-center justify-between gap-2 mb-1">
          <span className="font-bold text-gray-800 truncate">{node.title}</span>
          <span
            className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-full shrink-0 ${
              node.badge === "Auto"
                ? "bg-blue-50 text-blue-600 border border-gray-200"
                : node.badge === "Non-LLM"
                  ? "bg-gray-100 text-gray-600"
                  : "bg-emerald-50 text-emerald-600 border border-gray-200"
            }`}
          >
            {node.badge}
          </span>
        </div>
        <p className="text-[11px] text-gray-500 leading-snug mb-2.5">{node.role}</p>
        <div className="grid grid-cols-2 gap-x-2 gap-y-1 pt-2 border-t border-gray-100 text-[11px]">
          <div className="text-gray-400">
            Runs: <span className="text-gray-700 font-semibold">{stat.total ?? 0}</span>
          </div>
          <div className="text-gray-400">
            Avg conf: <span className="text-gray-700 font-semibold">{stat.total ? `${(stat.avgConf * 100).toFixed(0)}%` : "—"}</span>
          </div>
          {node.key !== "execution" && (
            <>
              <div className="text-gray-400">
                Tokens: <span className="text-gray-700 font-mono">{fmtTokens(stat.totalTokens ?? 0)}</span>
              </div>
              <div className="text-gray-400">
                Est cost: <span className="text-gray-700 font-mono">{fmtCost(stat.totalCostUsd ?? 0)}</span>
              </div>
              <div className="text-gray-400 col-span-2">
                Avg latency: <span className="text-gray-700 font-mono">{stat.avgLatencyMs ? `${stat.avgLatencyMs}ms` : "—"}</span>
              </div>
            </>
          )}
        </div>
      </div>
    );
  };

  const togglePrompt = (id: string) =>
    setOpenPrompts((prev) => ({ ...prev, [id]: !prev[id] }));

  return (
    <div className="space-y-8">
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        <SummaryCard
          title="Total Tokens"
          value={fmtTokens(totals.totalTokens)}
          sub={`In ${fmtTokens(totals.totalInputTokens)} · Out ${fmtTokens(totals.totalOutputTokens)} · Think ${fmtTokens(totals.totalThoughtTokens)}`}
          icon={BarChart3}
          color="bg-blue-500"
        />
        <SummaryCard
          title="Est. Total Cost"
          value={fmtCost(totals.totalCostUsd)}
          sub="Last 200 agent calls (USD)"
          icon={Wallet}
          color="bg-emerald-500"
        />
        <SummaryCard
          title="Analysis Runs"
          value={runs.length}
          sub={`${runs.filter((r) => r.isAuto).length} auto · ${runs.filter((r) => !r.isAuto).length} manual`}
          icon={Sparkles}
          color="bg-indigo-500"
        />
        <SummaryCard
          title="Agent Calls"
          value={timeline.length}
          sub={`${Object.keys(byAgent).length} active agent types`}
          icon={ShieldAlert}
          color="bg-purple-500"
        />
      </div>

      {/* Pipeline Flow Diagram (Toggle / Foldable) */}
      <div className="bg-white/60 backdrop-blur-xl rounded-3xl border border-white/60 shadow-sm p-6">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <button
            type="button"
            onClick={toggleFlowDiagram}
            aria-expanded={showFlowDiagram}
            className="text-left group flex items-center gap-2.5"
          >
            <div className="p-1.5 rounded-xl border border-gray-200 bg-white/80 text-gray-600 group-hover:text-blue-600 group-hover:border-blue-300 transition">
              {showFlowDiagram ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </div>
            <div>
              <h2 className="text-lg font-bold text-gray-800 group-hover:text-blue-600 transition">
                Agent Pipeline Flow Diagram
              </h2>
              <p className="text-xs text-gray-500 mt-0.5">
                How Auto Pick and Manual runs execute end-to-end with live token &amp; cost stats per node
              </p>
            </div>
          </button>
          <div className="flex items-center gap-2">
            <GlossyButton
              variant="ghost"
              onClick={toggleFlowDiagram}
              className="px-3 py-1.5 text-xs"
            >
              {showFlowDiagram ? (
                <>
                  <ChevronUp className="w-3.5 h-3.5 mr-1.5" /> Hide Diagram
                </>
              ) : (
                <>
                  <ChevronDown className="w-3.5 h-3.5 mr-1.5" /> Show Diagram
                </>
              )}
            </GlossyButton>
            <GlossyButton variant="ghost" onClick={onRefresh} className="px-3 py-1.5 text-xs">
              <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${isRefreshing ? "animate-spin" : ""}`} />
              Refresh
            </GlossyButton>
          </div>
        </div>

        {/* Compact glanceable summary strip when collapsed */}
        {!showFlowDiagram && (
          <div className="mt-4 pt-3 border-t border-gray-100/60 flex flex-wrap items-center gap-2">
            {flowNodes.map((node, idx) => {
              const stat = byAgent[node.key] || {};
              return (
                <Fragment key={node.key}>
                  <button
                    type="button"
                    onClick={toggleFlowDiagram}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-gray-200 bg-white/70 hover:border-blue-300 text-[11px] transition"
                    title={node.role}
                  >
                    <span className="font-semibold text-gray-800">{node.title}</span>
                    <span className="text-gray-400 font-mono">{stat.total ?? 0}</span>
                    {node.key !== "execution" && (stat.totalCostUsd ?? 0) > 0 && (
                      <span className="text-emerald-600 font-mono">{fmtCost(stat.totalCostUsd)}</span>
                    )}
                  </button>
                  {idx < flowNodes.length - 1 && (
                    <ArrowRight className="w-3 h-3 text-gray-400 shrink-0" />
                  )}
                </Fragment>
              );
            })}
          </div>
        )}

        {showFlowDiagram && (
          <>
            <div className="overflow-x-auto pb-2 mt-5">
              <div className="flex flex-col lg:flex-row items-stretch lg:items-center gap-3 lg:min-w-[780px]">
                {/* Triggers */}
                <div className="flex flex-col gap-2.5 w-full lg:w-44 shrink-0">
                  <div className="rounded-xl border border-gray-200 bg-blue-50 px-3 py-2 text-xs">
                    <div className="font-semibold text-blue-600">Auto Trigger</div>
                    <div className="text-[11px] text-gray-500">Auto Pick / Schedule</div>
                  </div>
                  <div className="rounded-xl border border-gray-200 bg-white/60 px-3 py-2 text-xs">
                    <div className="font-semibold text-gray-800">Manual Trigger</div>
                    <div className="text-[11px] text-gray-500">Chosen USDT coin</div>
                  </div>
                </div>

                <ArrowRight className="w-4 h-4 text-gray-400 shrink-0 self-center hidden lg:block" />
                <ArrowDown className="w-4 h-4 text-gray-400 shrink-0 self-center lg:hidden" />

                {/* Coin Analyser (Auto only) */}
                <div className="flex-1 lg:min-w-[165px]">
                  <div className="rounded-2xl border-2 border-dashed border-gray-200 p-1.5 bg-gray-50/50">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-blue-600 px-1.5 pb-1">
                      Auto only (skipped on manual)
                    </div>
                    {renderNodeCard(flowNodes[0])}
                  </div>
                </div>

                <ArrowRight className="w-4 h-4 text-gray-400 shrink-0 self-center hidden lg:block" />
                <ArrowDown className="w-4 h-4 text-gray-400 shrink-0 self-center lg:hidden" />

                {/* Parallel TA + Sentiment */}
                <div className="flex-1 flex flex-col gap-2.5 lg:min-w-[190px]">
                  {renderNodeCard(flowNodes[1])}
                  {renderNodeCard(flowNodes[2])}
                </div>

                <ArrowRight className="w-4 h-4 text-gray-400 shrink-0 self-center hidden lg:block" />
                <ArrowDown className="w-4 h-4 text-gray-400 shrink-0 self-center lg:hidden" />

                {/* Super */}
                <div className="flex-1 lg:min-w-[175px]">
                  {renderNodeCard(flowNodes[3])}
                </div>

                <ArrowRight className="w-4 h-4 text-gray-400 shrink-0 self-center hidden lg:block" />
                <ArrowDown className="w-4 h-4 text-gray-400 shrink-0 self-center lg:hidden" />

                {/* Execution */}
                <div className="flex-1 lg:min-w-[175px]">
                  {renderNodeCard(flowNodes[4])}
                </div>
              </div>
            </div>

            <div className="mt-4 pt-3 border-t border-gray-100/50 flex items-center justify-between flex-wrap gap-2 text-[11px] text-gray-500">
              <span>
                <strong className="text-gray-700">Interval Reporter:</strong> runs on schedule to snapshot balance, open positions, and interval PnL (non-LLM, zero token cost).
              </span>
              <span>
                Cost estimates use official per-1M-token rates (unknown custom models display —).
              </span>
            </div>
          </>
        )}
      </div>

      {/* Separate Filter Section for Inspector */}
      <div className="bg-white/60 backdrop-blur-xl rounded-3xl border border-white/60 shadow-sm p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <div>
            <h3 className="text-sm font-bold text-gray-800">Inspector Filters</h3>
            <p className="text-[11px] text-gray-500">
              Total tokens &amp; cost above always include all runs (executed, HOLD &amp; skipped)
            </p>
          </div>
          <div className="flex items-center gap-3 text-xs">
            <span className="text-gray-500">
              Showing <strong className="text-gray-800">{filteredRuns.length}</strong> of{" "}
              <strong className="text-gray-800">{runs.length}</strong> runs
            </span>
            {(statusFilter !== "taken" || coinFilter !== "ALL" || fromDateTime || toDateTime) && (
              <button
                type="button"
                onClick={() => {
                  setStatusFilter("taken");
                  setCoinFilter("ALL");
                  setFromDateTime("");
                  setToDateTime("");
                }}
                className="text-blue-600 hover:text-blue-800 underline"
              >
                Reset
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          <div className="md:col-span-4">
            <label className="block text-[10px] font-semibold uppercase text-gray-500 mb-1">
              Outcome
            </label>
            <div className="flex gap-1.5">
              {(
                [
                  { key: "taken", label: "Orders Taken" },
                  { key: "skipped", label: "HOLD / Skipped" },
                  { key: "all", label: "All Runs" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => setStatusFilter(opt.key)}
                  className={`flex-1 px-2.5 py-2 rounded-xl border text-xs font-semibold transition-colors whitespace-nowrap ${
                    statusFilter === opt.key
                      ? "bg-blue-50 border-gray-200 text-blue-600"
                      : "bg-white/60 border-gray-200 text-gray-600 hover:bg-gray-50/50"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
          <div className="md:col-span-2">
            <label className="block text-[10px] font-semibold uppercase text-gray-500 mb-1">
              Coin
            </label>
            <select
              value={coinFilter}
              onChange={(e) => setCoinFilter(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-gray-200 bg-white/60 text-xs focus:ring-2 focus:ring-blue-500 outline-none"
            >
              <option value="ALL">All Coins</option>
              {availableCoins.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>
          <div className="md:col-span-3">
            <label className="block text-[10px] font-semibold uppercase text-gray-500 mb-1">
              From (Date &amp; Time)
            </label>
            <input
              type="datetime-local"
              value={fromDateTime}
              onChange={(e) => setFromDateTime(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-gray-200 bg-white/60 text-xs focus:ring-2 focus:ring-blue-500 outline-none"
            />
          </div>
          <div className="md:col-span-3">
            <label className="block text-[10px] font-semibold uppercase text-gray-500 mb-1">
              To (Date &amp; Time)
            </label>
            <input
              type="datetime-local"
              value={toDateTime}
              onChange={(e) => setToDateTime(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-gray-200 bg-white/60 text-xs focus:ring-2 focus:ring-blue-500 outline-none"
            />
          </div>
        </div>
      </div>

      {/* Per-Run Agent Prompt, Token & Cost Inspector */}
      <div className="bg-white/60 backdrop-blur-xl rounded-3xl border border-white/60 shadow-sm overflow-hidden">
        <div className="p-6 border-b border-white/60 flex items-center justify-between flex-wrap gap-2">
          <div>
            <h3 className="text-lg font-bold text-gray-800">Agent Prompt, Token &amp; Cost Inspector</h3>
            <p className="text-xs text-gray-500 mt-0.5">
              Expand any run to inspect full date/time timestamp, exact prompt, model, tokens, latency, and estimated cost per agent
            </p>
          </div>
        </div>

        <div className="divide-y divide-gray-100/50">
          {filteredRuns.length === 0 ? (
            <div className="p-8 text-center text-gray-500 text-sm">
              {statusFilter === "taken"
                ? "No executed orders match these filters. Switch Outcome to HOLD / Skipped or All Runs to review why orders were not taken."
                : "No analysis runs match the selected filters."}
            </div>
          ) : (
            filteredRuns.map((run) => {
              const isOpen = expandedRunKey === run.key;
              const runTokens = run.allSteps.reduce((acc, s) => acc + (s.totalTokens ?? 0), 0);
              const runCost = run.allSteps.reduce((acc, s) => acc + (s.costUsd ?? 0), 0);
              const hasUsage = run.allSteps.some((s) => s.totalTokens != null);
              const superStep = run.steps.super;

              return (
                <div key={run.key}>
                  <button
                    type="button"
                    onClick={() => setExpandedRunKey(isOpen ? null : run.key)}
                    className={`w-full px-6 py-4 flex flex-wrap items-center justify-between gap-3 text-left transition-colors hover:bg-gray-50/50 ${
                      run.hasError ? "bg-rose-50" : ""
                    }`}
                  >
                    <div className="flex items-center flex-wrap gap-2.5">
                      <span className="font-bold text-sm text-gray-800">{run.symbol}</span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border border-gray-200 ${
                          run.isAuto ? "bg-blue-50 text-blue-600" : "bg-gray-100 text-gray-600"
                        }`}
                      >
                        {run.isAuto ? "AUTO" : "MANUAL"}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border border-gray-200 ${
                          isOrderTakenRun(run)
                            ? "bg-emerald-50 text-emerald-600"
                            : "bg-gray-100 text-gray-600"
                        }`}
                      >
                        {isOrderTakenRun(run) ? "ORDER TAKEN" : "NOT TAKEN"}
                      </span>
                      <span className="text-xs font-mono text-gray-500">
                        {new Date(run.latestAt).toLocaleString(undefined, {
                          year: "numeric",
                          month: "2-digit",
                          day: "2-digit",
                          hour: "2-digit",
                          minute: "2-digit",
                          second: "2-digit",
                        })}
                      </span>
                      {run.models.length > 0 && (
                        <span className="text-[11px] font-mono text-gray-500">
                          [{run.models.join(" → ")}]
                        </span>
                      )}
                    </div>

                    <div className="flex items-center flex-wrap gap-4 text-xs">
                      <span className="text-gray-500">
                        Tokens: <span className="font-mono font-semibold text-gray-800">{hasUsage ? fmtTokens(runTokens) : "—"}</span>
                      </span>
                      <span className="text-gray-500">
                        Cost: <span className="font-mono font-semibold text-gray-800">{hasUsage ? fmtCost(runCost) : "—"}</span>
                      </span>
                      {superStep && (
                        <span className={`font-semibold ${sideColor(superStep.side)}`}>
                          Final: {superStep.side} ({superStep.confidence.toFixed(2)})
                        </span>
                      )}
                      <span className="text-blue-600 underline text-[11px]">
                        {isOpen ? "Hide" : "Inspect"}
                      </span>
                    </div>
                  </button>

                  {isOpen && (
                    <div className="px-6 pb-6 pt-2 bg-gray-50/50 space-y-3">
                      {run.allSteps.map((step) => {
                        const errFlag = isDecisionError(step);
                        const promptOpen = Boolean(openPrompts[step.id]);
                        return (
                          <div
                            key={step.id}
                            className={`rounded-2xl border border-gray-200 p-4 text-xs ${
                              errFlag ? "bg-rose-50" : "bg-white/60"
                            }`}
                          >
                            <div className="flex items-center justify-between flex-wrap gap-2 mb-2.5">
                              <div className="flex items-center flex-wrap gap-2">
                                <span className="font-bold text-sm text-gray-800">
                                  {AGENT_LABELS[step.agent] ?? step.agent}
                                </span>
                                {step.agent === "scanner" ? (
                                  <span className="font-semibold text-blue-600">
                                    PICK {step.symbol}
                                  </span>
                                ) : (
                                  <span className={`font-semibold ${sideColor(step.side)}`}>
                                    {step.side}
                                  </span>
                                )}
                                <span className="text-gray-500">
                                  conf {step.confidence.toFixed(2)}
                                </span>
                                {step.executed && <span title="Order executed">✅</span>}
                                <span className="px-2 py-0.5 rounded-full bg-blue-50 border border-gray-200 font-mono text-[10px] text-gray-700">
                                  {step.model ?? "non-LLM"}
                                </span>
                                {step.latencyMs != null && (
                                  <span className="font-mono text-[10px] text-gray-500">
                                    {step.latencyMs}ms
                                  </span>
                                )}
                                <span className="font-mono text-[10px] text-gray-400">
                                  {new Date(step.createdAt).toLocaleString(undefined, {
                                    year: "numeric",
                                    month: "2-digit",
                                    day: "2-digit",
                                    hour: "2-digit",
                                    minute: "2-digit",
                                    second: "2-digit",
                                  })}
                                </span>
                              </div>
                              <div className="flex items-center gap-3">
                                {step.prompt && (
                                  <button
                                    type="button"
                                    onClick={() => togglePrompt(step.id)}
                                    className="text-blue-600 hover:text-blue-800 underline"
                                  >
                                    {promptOpen ? "Hide Prompt" : "View Prompt"}
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => navigator.clipboard.writeText(step.reasoning)}
                                  className={`underline ${errFlag ? "text-rose-600 hover:text-rose-800" : "text-blue-600 hover:text-blue-800"}`}
                                >
                                  {errFlag ? "Copy Error" : "Copy Response"}
                                </button>
                              </div>
                            </div>

                            {step.agent !== "execution" && (
                              <div className="flex flex-wrap gap-2 mb-3 text-[11px] font-mono">
                                <span className="px-2 py-0.5 rounded-lg bg-gray-100 text-gray-700">
                                  in: {fmtTokens(step.inputTokens)}
                                </span>
                                <span className="px-2 py-0.5 rounded-lg bg-gray-100 text-gray-700">
                                  out: {fmtTokens(step.outputTokens)}
                                </span>
                                <span className="px-2 py-0.5 rounded-lg bg-gray-100 text-gray-700">
                                  think: {fmtTokens(step.thoughtTokens)}
                                </span>
                                <span className="px-2 py-0.5 rounded-lg bg-blue-50 border border-gray-200 text-gray-800 font-semibold">
                                  total: {fmtTokens(step.totalTokens)}
                                </span>
                                <span className="px-2 py-0.5 rounded-lg bg-emerald-50 border border-gray-200 text-emerald-700 font-semibold">
                                  cost: {fmtCost(step.costUsd)}
                                </span>
                              </div>
                            )}

                            {promptOpen && step.prompt && (
                              <div className="mb-3 rounded-xl border border-gray-200 bg-gray-50 p-3">
                                <div className="flex items-center justify-between mb-1.5">
                                  <span className="text-[10px] font-semibold uppercase text-gray-500">
                                    Prompt Sent
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => navigator.clipboard.writeText(step.prompt ?? "")}
                                    className="text-[11px] text-blue-600 hover:text-blue-800 underline"
                                  >
                                    Copy Prompt
                                  </button>
                                </div>
                                <pre className="text-[11px] font-mono text-gray-700 whitespace-pre-wrap break-words max-h-60 overflow-auto">
                                  {step.prompt}
                                </pre>
                              </div>
                            )}

                            <div>
                              <span className="text-[10px] font-semibold uppercase text-gray-400">
                                Response / Reasoning
                              </span>
                              <p className="text-gray-700 leading-relaxed whitespace-pre-wrap break-words mt-1">
                                {step.reasoning}
                              </p>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>

      <div className="bg-white/60 backdrop-blur-xl rounded-3xl border border-white/60 shadow-sm p-6">
        <h3 className="text-base font-bold text-gray-800 mb-4">Decision Confidence Over Time</h3>
        <div className="h-64 w-full">
          <ConfidenceGraph timeline={timeline} />
        </div>
      </div>
    </div>
  );
}

function ConfidenceGraph({ timeline }: { timeline: any[] }) {
  const data = timeline
    .slice()
    .reverse()
    .slice(0, 20)
    .map((t) => ({
      name: new Date(t.createdAt).toLocaleDateString(undefined, { month: "short", day: "numeric" }),
      confidence: Math.round((t.confidence || 0) * 100),
    }));

  return (
    <div className="w-full h-full">
      <LineChart data={data} />
    </div>
  );
}

function LineChart({ data }: { data: { name: string; confidence: number }[] }) {
  if (data.length === 0) return <div className="h-full flex items-center justify-center text-gray-400 text-sm">No data</div>;

  const height = 260;
  const padding = 40;
  const confidences = data.map((d) => d.confidence);
  const maxConf = Math.max(...confidences, 80);
  const minConf = Math.min(...confidences, 0);

  const points = data.map((d, i) => {
    const x = padding + (i / Math.max(data.length - 1, 1)) * (300 - 2 * padding);
    const y = height - padding - ((d.confidence - minConf) / Math.max(maxConf - minConf, 1)) * (height - 2 * padding);
    return `${x},${y}`;
  }).join(" ");

  return (
    <svg viewBox={`0 0 340 ${height}`} className="w-full max-w-md mx-auto" preserveAspectRatio="none">
      <defs>
        <linearGradient id="grad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#3b82f6" stopOpacity="0.6" />
          <stop offset="100%" stopColor="#3b82f6" stopOpacity="0" />
        </linearGradient>
      </defs>
      <polyline points={points} fill="none" stroke="url(#grad)" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
      <polyline points={points} fill="none" stroke="#3b82f6" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      {data.map((d, i) => (
        <circle
          key={i}
          cx={padding + (i / Math.max(data.length - 1, 1)) * (300 - 2 * padding)}
          cy={height - padding - ((d.confidence - minConf) / Math.max(maxConf - minConf, 1)) * (height - 2 * padding)}
          r={3.5}
          fill="#3b82f6"
          stroke="white"
          strokeWidth="2"
        />
      ))}
      <text x="20" y={height - 10} fill="#94a3b8" fontSize="11">{minConf}%</text>
      <text x="20" y={padding - 10} fill="#94a3b8" fontSize="11">{maxConf}%</text>
    </svg>
  );
}