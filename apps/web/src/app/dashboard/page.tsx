"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { AudioLines, CalendarClock, History, Home, LayoutGrid, Loader2, Mic, Moon, Settings as SettingsIcon, Shield, Sparkles, Sun } from "lucide-react";
import { apiGet, removeToken } from "@/lib/api";
import { useAuth } from "@/context/AuthContext";
import { useTheme } from "@/context/ThemeContext";
import { HomeView } from "@/components/mobile/HomeView";
import { DashboardView } from "@/components/mobile/DashboardView";
import { HistoryView } from "@/components/mobile/HistoryView";
import { EventsView } from "@/components/mobile/EventsView";
import { AgentsView } from "@/components/mobile/AgentsView";
import { SettingsView } from "@/components/mobile/SettingsView";
import { AskNovaSheet, type NovaBackgroundStatus } from "@/components/mobile/AskNovaSheet";
import {
  ACTIVE_RUN_TTL_MS,
  type ActiveRun,
  type AgentPerformance,
  type AutoPickStatus,
  type BinanceBalances,
  type BinancePnl,
  type Decision,
  groupDecisionsIntoRuns,
  isRunComplete,
  mergeRunsWithActive,
  type Position,
  type Report,
} from "@/components/mobile/types";

type Tab = "home" | "dashboard" | "history" | "events" | "agents" | "settings";

const TABS: { key: Tab; label: string; icon: typeof LayoutGrid }[] = [
  { key: "home", label: "Home", icon: Home },
  { key: "dashboard", label: "Trades", icon: LayoutGrid },
  { key: "history", label: "History", icon: History },
  { key: "events", label: "Events", icon: CalendarClock },
  { key: "agents", label: "Agents", icon: Sparkles },
  { key: "settings", label: "Settings", icon: SettingsIcon },
];

export default function DashboardPage() {
  const { user, loading: authLoading, signOut } = useAuth();
  const { theme, isDark, palette, toggleTheme } = useTheme();
  const [activeTab, setActiveTab] = useState<Tab>("home");
  const [hasActiveEvent, setHasActiveEvent] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [novaOpen, setNovaOpen] = useState(false);
  const [novaMinimized, setNovaMinimized] = useState(false);
  const [novaStatus, setNovaStatus] = useState<NovaBackgroundStatus>({
    sending: false,
    listening: false,
    speaking: false,
    hasUnread: false,
    elapsedSec: 0,
  });
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [positions, setPositions] = useState<Position[]>([]);
  const [reports, setReports] = useState<Report[]>([]);
  const [balances, setBalances] = useState<BinanceBalances | null>(null);
  const [livePnl, setLivePnl] = useState<BinancePnl | null>(null);
  const [autoPickStatus, setAutoPickStatus] = useState<AutoPickStatus | null>(null);
  const [agentPerf, setAgentPerf] = useState<AgentPerformance | null>(null);
  const [activeRuns, setActiveRuns] = useState<ActiveRun[]>([]);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const inFlightRef = useRef(false);

  const load = useCallback(async (opts?: { silent?: boolean; forceBalances?: boolean }) => {
    const silent = Boolean(opts?.silent);
    const forceBalances = Boolean(opts?.forceBalances);
    if (silent && inFlightRef.current) return;
    inFlightRef.current = true;
    try {
      setRefreshing(true);
      const balanceUrl = forceBalances ? "/api/binance/balances?force=1" : "/api/binance/balances";
      const pnlUrl = forceBalances ? "/api/binance/pnl?force=1" : "/api/binance/pnl";
      const [d, p, r, a, b, pnlRes, ap] = await Promise.all([
        apiGet("/api/decisions?limit=100"),
        apiGet("/api/positions?limit=100"),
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
      setAgentPerf(a?.ok ? a : null);
      setBalances(b as BinanceBalances);
      setLivePnl(pnlRes as BinancePnl);
      setAutoPickStatus(ap as AutoPickStatus);
      setHasActiveEvent(Boolean((ap as AutoPickStatus)?.pausedByEventTitle));
      setError(null);
    } catch (err: any) {
      if (!silent) setError(err?.message ?? "Failed to load dashboard");
    } finally {
      inFlightRef.current = false;
      setRefreshing(false);
    }
  }, []);

  const handleRefreshSilent = useCallback(() => {
    void load({ silent: true });
  }, [load]);

  useEffect(() => {
    if (authLoading) return;
    if (!user) {
      removeToken();
      window.location.replace("/login");
      return;
    }
    void load();
    apiGet("/api/admin/me")
      .then((res: any) => setIsAdmin(Boolean(res?.isAdmin)))
      .catch(() => setIsAdmin(false));
  }, [authLoading, user, load]);

  const decisionRuns = useMemo(
    () => mergeRunsWithActive(decisions, activeRuns, nowMs),
    [decisions, activeRuns, nowMs]
  );
  const hasRunningRuns = decisionRuns.some((r) => r.isRunning);

  useEffect(() => {
    if (activeRuns.length === 0) return;
    const grouped = new Map(groupDecisionsIntoRuns(decisions).map((r) => [r.key, r]));
    const now = Date.now();
    const stillActive = activeRuns.filter((a) => {
      if (now - a.startedAt > ACTIVE_RUN_TTL_MS) return false;
      const run = grouped.get(`run:${a.runId}`);
      return !run || !isRunComplete(run, now);
    });
    if (stillActive.length !== activeRuns.length) setActiveRuns(stillActive);
  }, [decisions, activeRuns]);

  // Adaptive polling: 1.5s while any run is in flight, else 10s when tab is visible
  useEffect(() => {
    if (authLoading || !user) return;
    const intervalMs = hasRunningRuns ? 1500 : 10000;
    const id = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      setNowMs(Date.now());
      void load({ silent: true });
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [authLoading, user, hasRunningRuns, load]);

  const handleSignOut = () => {
    signOut();
    removeToken();
    window.location.assign("/login");
  };

  if (authLoading || !user) {
    return (
      <div
        className="min-h-[100dvh] flex flex-col items-center justify-center gap-3 text-sm"
        style={{ backgroundColor: palette.bg, color: palette.textSubtle }}
      >
        <Loader2 className="w-6 h-6 animate-spin" style={{ color: palette.primary }} />
        <span>{authLoading ? "Checking session..." : "Redirecting to sign in..."}</span>
      </div>
    );
  }

  const isAuthError = Boolean(error && /invalid|expired|missing bearer|session expired/i.test(error));

  return (
    <div className="min-h-[100dvh]" style={{ backgroundColor: palette.bg }}>
      <div
        className="w-full max-w-[540px] mx-auto min-h-[100dvh] flex flex-col sm:border-x"
        style={{ backgroundColor: palette.bg, borderColor: palette.border }}
      >
        {/* Mobile-App Sticky Top Header */}
        <header
          className="sticky top-0 z-30 border-b px-3.5 py-2.5 flex items-center justify-between gap-2 pt-[max(0.625rem,env(safe-area-inset-top))]"
          style={{ backgroundColor: palette.surface, borderColor: palette.border }}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className="w-8 h-8 rounded-[9px] flex items-center justify-center text-white font-extrabold text-[11px] shrink-0"
              style={{ backgroundColor: palette.primary }}
            >
              BT
            </div>
            <div className="min-w-0">
              <div className="text-[16px] font-extrabold leading-tight truncate" style={{ color: palette.text }}>
                Binance Trader
              </div>
              <div className="text-[10px] leading-tight truncate" style={{ color: palette.textSubtle }}>
                {balances?.binanceMode ?? "SPOT"} · {balances?.testnet === false ? "Mainnet" : "Testnet"}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {isAdmin && (
              <Link
                href="/admin"
                className="inline-flex items-center gap-1 rounded-full border px-2.5 py-1.5 text-[11px] font-bold transition active:scale-95"
                style={{
                  backgroundColor: palette.surfaceAccent,
                  borderColor: palette.primary,
                  color: palette.primary,
                }}
              >
                <Shield className="w-3.5 h-3.5" />
                <span>Admin</span>
              </Link>
            )}
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={isDark ? "Switch to light theme" : "Switch to black theme"}
              className="shrink-0 inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-[12px] font-bold transition active:scale-95"
              style={{
                backgroundColor: palette.surfaceAlt,
                borderColor: palette.border,
                color: palette.text,
              }}
            >
              {isDark ? <Sun className="w-3.5 h-3.5 text-amber-400" /> : <Moon className="w-3.5 h-3.5" />}
              <span>{isDark ? "Light" : "Black"}</span>
            </button>
          </div>
        </header>

        {/* Scrollable Screen Body */}
        <main className="flex-1 pb-[calc(4.75rem+env(safe-area-inset-bottom))]">
          {error && (
            <div className="px-3.5 pt-3">
              <div
                className="rounded-xl border px-3 py-2.5 text-[12px] flex items-center justify-between gap-2"
                style={{
                  backgroundColor: palette.dangerBg,
                  borderColor: palette.danger,
                  color: palette.danger,
                }}
              >
                <span className="truncate">{error}</span>
                {isAuthError ? (
                  <button type="button" onClick={handleSignOut} className="shrink-0 underline font-bold">
                    Sign in
                  </button>
                ) : (
                  <button type="button" onClick={() => void load()} className="shrink-0 underline font-bold">
                    Retry
                  </button>
                )}
              </div>
            </div>
          )}

          {activeTab === "home" && (
            <HomeView
              palette={palette}
              testnet={balances?.testnet !== false}
              positions={positions}
              livePnl={livePnl}
              maxOpenPositions={autoPickStatus?.maxOpenPositions ?? null}
              onOpenTrades={() => setActiveTab("dashboard")}
              onAskNova={() => {
                setNovaOpen(true);
                setNovaMinimized(false);
              }}
            />
          )}

          {activeTab === "dashboard" && (
            <DashboardView
              palette={palette}
              decisions={decisions}
              decisionRuns={decisionRuns}
              positions={positions}
              reports={reports}
              balances={balances}
              livePnl={livePnl}
              autoPickStatus={autoPickStatus}
              refreshing={refreshing}
              hasRunningRuns={hasRunningRuns}
              onRefresh={load}
              onRunQueued={(run) => {
                setNowMs(run.startedAt);
                setActiveRuns((prev) => [run, ...prev.filter((r) => r.runId !== run.runId)]);
              }}
              onClearDecisionsLocal={() => {
                setDecisions([]);
                setActiveRuns([]);
              }}
              onAutoPickUpdated={(st) => setAutoPickStatus(st)}
            />
          )}

          {activeTab === "history" && (
            <HistoryView
              palette={palette}
              positions={positions}
              livePnl={livePnl}
              refreshing={refreshing}
              onRefresh={load}
            />
          )}

          {activeTab === "events" && (
            <EventsView
              palette={palette}
              onActiveChange={setHasActiveEvent}
              onRefreshDashboard={handleRefreshSilent}
            />
          )}

          {activeTab === "agents" && (
            <AgentsView
              palette={palette}
              agentPerf={agentPerf}
              decisionRuns={decisionRuns}
              refreshing={refreshing}
              onRefresh={() => void load({ silent: true })}
            />
          )}

          {activeTab === "settings" && (
            <SettingsView
              palette={palette}
              themeMode={theme}
              onToggleTheme={toggleTheme}
              onSaved={() => void load({ silent: true, forceBalances: true })}
              onSignOut={handleSignOut}
            />
          )}
        </main>

        {/* Bottom Tab Bar (6 tabs: Home / Trades / History / Events / Agents / Settings) */}
        <nav
          aria-label="Primary navigation"
          className="fixed bottom-0 left-1/2 -translate-x-1/2 w-full max-w-[540px] z-30 border-t pb-[env(safe-area-inset-bottom)]"
          style={{ backgroundColor: palette.tabBg, borderColor: palette.border }}
        >
          <div className="grid grid-cols-6 pt-2 pb-1.5">
            {TABS.map((t) => {
              const Icon = t.icon;
              const active = activeTab === t.key;
              return (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => {
                    setActiveTab(t.key);
                    window.scrollTo({ top: 0, behavior: "smooth" });
                  }}
                  className="relative flex flex-col items-center justify-center gap-0.5 py-0.5 transition active:scale-95"
                  style={{ color: active ? palette.primary : palette.textSubtle }}
                >
                  <div className="relative">
                    <Icon className="w-[18px] h-[18px]" strokeWidth={active ? 2.4 : 1.9} />
                    {t.key === "events" && hasActiveEvent && (
                      <span
                        className="absolute -top-0.5 -right-1 w-2 h-2 rounded-full animate-pulse"
                        style={{ backgroundColor: palette.warning }}
                      />
                    )}
                  </div>
                  <span className={`text-[10px] ${active ? "font-extrabold" : "font-medium"}`}>
                    {t.label}
                  </span>
                </button>
              );
            })}
          </div>
        </nav>

        {/* Floating "Ask Nova" Chat & Voice Launcher (shows live background state when minimized) */}
        {(!novaOpen || novaMinimized) && (
          <div className="fixed bottom-[calc(4.35rem+env(safe-area-inset-bottom))] left-1/2 -translate-x-1/2 w-full max-w-[540px] pointer-events-none z-30 flex justify-end px-3.5">
            <button
              type="button"
              onClick={() => {
                setNovaOpen(true);
                setNovaMinimized(false);
              }}
              aria-label="Ask Nova"
              className={`pointer-events-auto relative inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-[12px] font-extrabold text-white shadow-lg transition active:scale-95 border border-white/25 ${
                novaStatus.sending || novaStatus.speaking ? "animate-pulse" : ""
              }`}
              style={{
                background: novaStatus.sending
                  ? "linear-gradient(135deg, #d97706 0%, #7c3aed 100%)"
                  : novaStatus.hasUnread
                    ? "linear-gradient(135deg, #059669 0%, #2563eb 100%)"
                    : "linear-gradient(135deg, #2563eb 0%, #7c3aed 100%)",
              }}
            >
              {novaStatus.sending ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : novaStatus.speaking ? (
                <AudioLines className="w-3.5 h-3.5" />
              ) : (
                <Mic className="w-3.5 h-3.5" />
              )}
              <span>
                {novaStatus.sending
                  ? `Nova thinking... ${novaStatus.elapsedSec}s`
                  : novaStatus.speaking
                    ? "Nova speaking..."
                    : novaStatus.hasUnread
                      ? "Nova replied"
                      : "Ask Nova"}
              </span>
              {novaStatus.hasUnread && !novaStatus.sending && (
                <span className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-emerald-300 ring-2 ring-slate-900" />
              )}
            </button>
          </div>
        )}

        <AskNovaSheet
          open={novaOpen}
          minimized={novaMinimized}
          onMinimize={() => setNovaMinimized(true)}
          onClose={() => {
            setNovaOpen(false);
            setNovaMinimized(false);
          }}
          onStatusChange={setNovaStatus}
          palette={palette}
        />
      </div>
    </div>
  );
}