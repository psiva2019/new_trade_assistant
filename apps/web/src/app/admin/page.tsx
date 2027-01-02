"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Database,
  Layers,
  Loader2,
  Moon,
  RefreshCw,
  Shield,
  ShieldAlert,
  Stethoscope,
  Sun,
  Terminal,
  Trash2,
  Users,
} from "lucide-react";
import { apiGet, apiPatch, apiPost, removeToken } from "@/lib/api";
import { useAuth } from "@/context/AuthContext";
import { useTheme } from "@/context/ThemeContext";
import { InfoTip } from "@/components/mobile/InfoTip";

type AdminTab = "diagnose" | "overview" | "traces" | "queues" | "users";

const ADMIN_TABS: { key: AdminTab; label: string; icon: typeof Stethoscope }[] = [
  { key: "diagnose", label: "Diagnose", icon: Stethoscope },
  { key: "overview", label: "Overview", icon: Activity },
  { key: "traces", label: "Traces", icon: Terminal },
  { key: "queues", label: "Queues", icon: Layers },
  { key: "users", label: "Users", icon: Users },
];

export default function AdminPage() {
  const { user, loading: authLoading } = useAuth();
  const { isDark, palette, toggleTheme } = useTheme();

  const [checkingAccess, setCheckingAccess] = useState(true);
  const [isAdmin, setIsAdmin] = useState(false);
  const [accessReason, setAccessReason] = useState<string>("");

  const [tab, setTab] = useState<AdminTab>("diagnose");
  const [hours, setHours] = useState<number>(12);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<{ text: string; isError?: boolean } | null>(null);

  const [overview, setOverview] = useState<any>(null);
  const [diagnoses, setDiagnoses] = useState<any[]>([]);
  const [totalFailedJobs, setTotalFailedJobs] = useState<number>(0);
  const [traces, setTraces] = useState<any[]>([]);
  const [traceFilter, setTraceFilter] = useState<"all" | "executed" | "skipped" | "error">("all");
  const [traceAgent, setTraceAgent] = useState<string>("ALL");
  const [traceSymbol, setTraceSymbol] = useState<string>("");
  const [queues, setQueues] = useState<any[]>([]);
  const [usersList, setUsersList] = useState<any[]>([]);

  const checkAccess = useCallback(async () => {
    setCheckingAccess(true);
    try {
      const res = await apiGet("/api/admin/me");
      setIsAdmin(Boolean(res?.isAdmin));
      setAccessReason(String(res?.reason ?? ""));
      setError(null);
    } catch (err: any) {
      setIsAdmin(false);
      setError(err?.message ?? "Access check failed");
    } finally {
      setCheckingAccess(false);
    }
  }, []);

  const loadTabData = useCallback(
    async (targetTab: AdminTab = tab) => {
      if (!isAdmin) return;
      setRefreshing(true);
      setError(null);
      try {
        if (targetTab === "diagnose") {
          const res = await apiGet(`/api/admin/diagnose?hours=${hours}`);
          setDiagnoses(res?.diagnoses ?? []);
          setTotalFailedJobs(Number(res?.totalFailedJobs ?? 0));
        } else if (targetTab === "overview") {
          const res = await apiGet("/api/admin/overview");
          setOverview(res);
        } else if (targetTab === "traces") {
          const params = new URLSearchParams({ hours: String(hours), limit: "120" });
          if (traceAgent !== "ALL") params.set("agent", traceAgent);
          if (traceFilter !== "all") params.set("filter", traceFilter);
          if (traceSymbol.trim()) params.set("symbol", traceSymbol.trim().toUpperCase());
          const res = await apiGet(`/api/admin/traces?${params.toString()}`);
          setTraces(res?.traces ?? []);
        } else if (targetTab === "queues") {
          const res = await apiGet("/api/admin/queues");
          setQueues(res?.queues ?? []);
        } else if (targetTab === "users") {
          const res = await apiGet("/api/admin/users");
          setUsersList(res?.users ?? []);
        }
      } catch (err: any) {
        setError(err?.message ?? "Failed to load admin data");
      } finally {
        setRefreshing(false);
      }
    },
    [isAdmin, tab, hours, traceAgent, traceFilter, traceSymbol]
  );

  useEffect(() => {
    if (authLoading) return;
    if (!user) {
      removeToken();
      window.location.replace("/login");
      return;
    }
    void checkAccess();
  }, [authLoading, user, checkAccess]);

  useEffect(() => {
    if (!isAdmin) return;
    void loadTabData(tab);
  }, [isAdmin, tab, hours, traceAgent, traceFilter, loadTabData]);

  const toggleUserPause = async (userId: string, nextPaused: boolean, email: string) => {
    setActionMsg(null);
    try {
      await apiPost(`/api/admin/users/${userId}/pause`, { paused: nextPaused });
      setActionMsg({ text: `${email}: trading ${nextPaused ? "PAUSED" : "RESUMED"}.` });
      await loadTabData(tab);
    } catch (err: any) {
      setActionMsg({ text: err?.message ?? "Failed to update pause state", isError: true });
    }
  };

  const toggleUserRole = async (userId: string, nextRole: "user" | "admin", email: string) => {
    if (
      !window.confirm(
        nextRole === "admin"
          ? `Grant ADMIN access to ${email}?`
          : `Revoke ADMIN access from ${email}?`
      )
    ) {
      return;
    }
    setActionMsg(null);
    try {
      await apiPatch(`/api/admin/users/${userId}/role`, { role: nextRole });
      setActionMsg({ text: `${email} role updated to ${nextRole.toUpperCase()}.` });
      await loadTabData("users");
    } catch (err: any) {
      setActionMsg({ text: err?.message ?? "Failed to update role", isError: true });
    }
  };

  const cleanFailedQueue = async (name: string) => {
    if (!window.confirm(`Clear all failed jobs from "${name}"?`)) return;
    setActionMsg(null);
    try {
      const res = await apiPost(`/api/admin/queues/${name}/clean-failed`, {});
      setActionMsg({ text: `Cleared ${res?.removedCount ?? 0} failed job(s) from ${name}.` });
      await loadTabData("queues");
    } catch (err: any) {
      setActionMsg({ text: err?.message ?? "Failed to clean queue", isError: true });
    }
  };

  if (authLoading || checkingAccess) {
    return (
      <div
        className="min-h-[100dvh] flex flex-col items-center justify-center gap-3 text-sm"
        style={{ backgroundColor: palette.bg, color: palette.textSubtle }}
      >
        <Loader2 className="w-6 h-6 animate-spin" style={{ color: palette.primary }} />
        <span>Verifying admin permissions...</span>
      </div>
    );
  }

  if (!isAdmin) {
    return (
      <div
        className="min-h-[100dvh] flex items-center justify-center p-4"
        style={{ backgroundColor: palette.bg }}
      >
        <div
          className="w-full max-w-[420px] rounded-[20px] border p-6 text-center space-y-3"
          style={{ backgroundColor: palette.surface, borderColor: palette.danger }}
        >
          <div
            className="w-12 h-12 rounded-full mx-auto flex items-center justify-center"
            style={{ backgroundColor: palette.dangerBg, color: palette.danger }}
          >
            <ShieldAlert className="w-6 h-6" />
          </div>
          <h1 className="text-[18px] font-extrabold" style={{ color: palette.text }}>
            Admin Access Restricted
          </h1>
          <p className="text-[13px] leading-relaxed" style={{ color: palette.textMuted }}>
            This diagnostic console is restricted to authorized administrators only.
            {user?.email ? ` Signed in as ${user.email}.` : ""}
          </p>
          {error && (
            <p className="text-[11px]" style={{ color: palette.danger }}>
              {error}
            </p>
          )}
          <Link
            href="/dashboard"
            className="inline-flex items-center justify-center gap-1.5 rounded-xl px-4 py-2.5 text-[13px] font-bold text-white"
            style={{ backgroundColor: palette.primary }}
          >
            <ArrowLeft className="w-4 h-4" />
            Back to Dashboard
          </Link>
        </div>
      </div>
    );
  }

  const severityColor = (sev: string) =>
    sev === "critical" ? palette.danger : sev === "warn" ? palette.warning : palette.success;
  const severityBg = (sev: string) =>
    sev === "critical" ? palette.dangerBg : sev === "warn" ? palette.warningBg : palette.successBg;

  return (
    <div className="min-h-[100dvh]" style={{ backgroundColor: palette.bg }}>
      <div
        className="w-full max-w-[600px] mx-auto min-h-[100dvh] flex flex-col sm:border-x"
        style={{ backgroundColor: palette.bg, borderColor: palette.border }}
      >
        {/* Sticky Top Header */}
        <header
          className="sticky top-0 z-30 border-b px-3.5 py-2.5 flex items-center justify-between gap-2 pt-[max(0.625rem,env(safe-area-inset-top))]"
          style={{ backgroundColor: palette.surface, borderColor: palette.border }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <Link
              href="/dashboard"
              className="shrink-0 p-1.5 rounded-lg border transition active:scale-95"
              style={{
                backgroundColor: palette.surfaceAlt,
                borderColor: palette.border,
                color: palette.text,
              }}
              aria-label="Back to dashboard"
            >
              <ArrowLeft className="w-4 h-4" />
            </Link>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <Shield className="w-4 h-4 shrink-0" style={{ color: palette.primary }} />
                <span className="text-[15px] font-extrabold truncate" style={{ color: palette.text }}>
                  Admin Console
                </span>
                <InfoTip
                  title="Admin Access Control"
                  description={`Restricted diagnostic module (${accessReason || "admin"}). No API keys or decrypted secrets are ever returned here. Manage access under the Users tab or via ADMIN_EMAILS in server .env.`}
                  palette={palette}
                />
              </div>
              <div className="text-[10px] truncate" style={{ color: palette.textSubtle }}>
                {user?.email}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => void loadTabData(tab)}
              aria-label="Refresh"
              className="p-1.5 rounded-lg border transition active:scale-95"
              style={{
                backgroundColor: palette.surfaceAlt,
                borderColor: palette.border,
                color: palette.textMuted,
              }}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
            </button>
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={isDark ? "Switch to light theme" : "Switch to black theme"}
              className="p-1.5 rounded-lg border transition active:scale-95"
              style={{
                backgroundColor: palette.surfaceAlt,
                borderColor: palette.border,
                color: palette.text,
              }}
            >
              {isDark ? <Sun className="w-3.5 h-3.5 text-amber-400" /> : <Moon className="w-3.5 h-3.5" />}
            </button>
          </div>
        </header>

        <main className="flex-1 p-3.5 space-y-3 pb-[calc(4.75rem+env(safe-area-inset-bottom))]">
          {error && (
            <div
              className="rounded-xl border px-3 py-2 text-[12px]"
              style={{ backgroundColor: palette.dangerBg, borderColor: palette.danger, color: palette.danger }}
            >
              {error}
            </div>
          )}

          {actionMsg && (
            <div
              className="rounded-xl border px-3 py-2 text-[12px] font-semibold"
              style={{
                backgroundColor: actionMsg.isError ? palette.dangerBg : palette.successBg,
                borderColor: actionMsg.isError ? palette.danger : palette.success,
                color: actionMsg.isError ? palette.danger : palette.success,
              }}
            >
              {actionMsg.text}
            </div>
          )}

          {/* TAB 1: DIAGNOSE */}
          {tab === "diagnose" && (
            <div className="space-y-3">
              <div
                className="rounded-[18px] border p-3.5 space-y-2.5"
                style={{ backgroundColor: palette.surface, borderColor: palette.border }}
              >
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h2 className="text-[16px] font-extrabold" style={{ color: palette.text }}>
                      No-Entry Root Cause Diagnostic
                    </h2>
                    <p className="text-[11px]" style={{ color: palette.textSubtle }}>
                      Automatically checks Pause, Drawdown Kill %, Auto-Pick, Max Positions, Event Guard &amp; queues.
                    </p>
                  </div>
                </div>
                <div className="grid grid-cols-4 gap-1.5">
                  {[6, 12, 24, 72].map((h) => {
                    const active = hours === h;
                    return (
                      <button
                        key={h}
                        type="button"
                        onClick={() => setHours(h)}
                        className="py-1.5 rounded-[8px] border text-[11px] font-bold transition"
                        style={{
                          backgroundColor: active ? palette.surfaceAccent : palette.surfaceAlt,
                          borderColor: active ? palette.primary : palette.border,
                          color: active ? palette.primary : palette.textMuted,
                        }}
                      >
                        Last {h}h
                      </button>
                    );
                  })}
                </div>
                {totalFailedJobs > 0 && (
                  <div
                    className="rounded-lg px-2.5 py-1.5 text-[11px] font-semibold"
                    style={{ backgroundColor: palette.warningBg, color: palette.warning }}
                  >
                    Global queue alert: {totalFailedJobs} failed BullMQ job(s). Open Queues tab to inspect.
                  </div>
                )}
              </div>

              {diagnoses.map((d) => (
                <div
                  key={d.userId}
                  className="rounded-[18px] border p-3.5 space-y-2.5"
                  style={{ backgroundColor: palette.surface, borderColor: palette.border }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-[14px] font-extrabold truncate" style={{ color: palette.text }}>
                        {d.email}
                      </div>
                      <div className="text-[11px] mt-0.5" style={{ color: palette.textSubtle }}>
                        {d.settings.binanceMode} · {d.settings.testnet ? "Testnet" : "Mainnet"} ·{" "}
                        {d.settings.paused ? "PAUSED" : "RUNNING"}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void toggleUserPause(d.userId, !d.settings.paused, d.email)}
                      className="shrink-0 rounded-lg border px-2.5 py-1.5 text-[11px] font-bold transition active:scale-95"
                      style={{
                        backgroundColor: d.settings.paused ? palette.successBg : palette.dangerBg,
                        borderColor: d.settings.paused ? palette.success : palette.danger,
                        color: d.settings.paused ? palette.success : palette.danger,
                      }}
                    >
                      {d.settings.paused ? "Resume" : "Pause"}
                    </button>
                  </div>

                  {/* Verdict Banner */}
                  <div
                    className="rounded-xl border px-3 py-2 text-[12px] font-bold flex items-center gap-2"
                    style={{
                      backgroundColor: d.blockers.some((b: any) => b.severity === "critical")
                        ? palette.dangerBg
                        : palette.successBg,
                      borderColor: d.blockers.some((b: any) => b.severity === "critical")
                        ? palette.danger
                        : palette.success,
                      color: d.blockers.some((b: any) => b.severity === "critical")
                        ? palette.danger
                        : palette.success,
                    }}
                  >
                    {d.blockers.some((b: any) => b.severity === "critical") ? (
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                    ) : (
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                    )}
                    <span>{d.verdict}</span>
                  </div>

                  {/* Stats Row */}
                  <div className="grid grid-cols-3 gap-1.5 text-[11px]">
                    <div
                      className="rounded-lg border p-2 min-w-0"
                      style={{ backgroundColor: palette.surfaceAlt, borderColor: palette.border }}
                    >
                      <div className="text-[9px] font-bold uppercase" style={{ color: palette.textSubtle }}>
                        Slots
                      </div>
                      <div className="font-mono font-bold mt-0.5" style={{ color: palette.text }}>
                        {d.positions.open + d.positions.pending}/{d.settings.maxOpenPositions}
                      </div>
                      <div className="text-[9px]" style={{ color: palette.textSubtle }}>
                        {d.positions.open}o · {d.positions.pending}p
                      </div>
                    </div>
                    <div
                      className="rounded-lg border p-2 min-w-0"
                      style={{ backgroundColor: palette.surfaceAlt, borderColor: palette.border }}
                    >
                      <div className="text-[9px] font-bold uppercase" style={{ color: palette.textSubtle }}>
                        Traces ({hours}h)
                      </div>
                      <div className="font-mono font-bold mt-0.5" style={{ color: palette.text }}>
                        {d.traces.total}
                      </div>
                      <div className="text-[9px]" style={{ color: palette.textSubtle }}>
                        {d.traces.executed} ex · {d.traces.skipped} sk
                      </div>
                    </div>
                    <div
                      className="rounded-lg border p-2 min-w-0"
                      style={{ backgroundColor: palette.surfaceAlt, borderColor: palette.border }}
                    >
                      <div className="text-[9px] font-bold uppercase" style={{ color: palette.textSubtle }}>
                        Drawdown
                      </div>
                      <div
                        className="font-mono font-bold mt-0.5"
                        style={{ color: d.drawdown?.triggered ? palette.danger : palette.text }}
                      >
                        {d.drawdown ? `-${d.drawdown.drawdownPct.toFixed(2)}%` : "—"}
                      </div>
                      <div className="text-[9px]" style={{ color: palette.textSubtle }}>
                        kill {d.settings.drawdownKillPct}%
                      </div>
                    </div>
                  </div>

                  {/* Blockers List */}
                  {d.blockers.length > 0 && (
                    <div className="space-y-1.5">
                      {d.blockers.map((b: any) => (
                        <div
                          key={b.code}
                          className="rounded-lg border px-2.5 py-2 text-[11px]"
                          style={{
                            backgroundColor: severityBg(b.severity),
                            borderColor: severityColor(b.severity),
                          }}
                        >
                          <div className="font-extrabold" style={{ color: severityColor(b.severity) }}>
                            {b.title}
                          </div>
                          <div className="mt-0.5 leading-snug" style={{ color: palette.text }}>
                            {b.detail}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="text-[10px] flex flex-wrap gap-x-3 gap-y-1" style={{ color: palette.textSubtle }}>
                    <span>
                      Auto-Pick: <strong>{d.settings.autoPickEnabled ? `ON (${d.settings.autoPickIntervalMins}m)` : "OFF"}</strong>
                    </span>
                    <span>
                      Last run:{" "}
                      <strong>
                        {d.settings.autoPickLastRunAt
                          ? new Date(d.settings.autoPickLastRunAt).toLocaleString()
                          : "Never"}
                      </strong>
                    </span>
                    <span>
                      Keys: Spot {d.settings.hasBinanceKey ? "✓" : "✗"} · Fut {d.settings.hasFuturesKey ? "✓" : "✗"} · AI {d.settings.hasAiKey ? "✓" : "✗"}
                    </span>
                  </div>

                  {/* Recent Alerts */}
                  {Array.isArray(d.recentAlerts) && d.recentAlerts.length > 0 && (
                    <div className="border-t pt-2 space-y-1" style={{ borderColor: palette.border }}>
                      <div className="text-[10px] font-bold uppercase" style={{ color: palette.textSubtle }}>
                        Recent Alerts ({hours}h)
                      </div>
                      {d.recentAlerts.slice(0, 5).map((a: any, idx: number) => (
                        <div
                          key={idx}
                          className="text-[10px] rounded-md px-2 py-1"
                          style={{ backgroundColor: palette.surfaceAlt, color: palette.textMuted }}
                        >
                          <strong style={{ color: palette.text }}>{a.event_type}</strong> · {a.title} —{" "}
                          {String(a.body ?? "").slice(0, 110)}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* TAB 2: OVERVIEW */}
          {tab === "overview" && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2">
                <div
                  className="rounded-[14px] border p-3"
                  style={{ backgroundColor: palette.surface, borderColor: palette.border }}
                >
                  <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase" style={{ color: palette.textSubtle }}>
                    <Database className="w-3 h-3" /> Postgres DB
                  </div>
                  <div
                    className="text-[18px] font-extrabold mt-1"
                    style={{ color: overview?.health?.db?.ok ? palette.success : palette.danger }}
                  >
                    {overview?.health?.db?.ok ? "OK" : "DOWN"}
                  </div>
                </div>
                <div
                  className="rounded-[14px] border p-3"
                  style={{ backgroundColor: palette.surface, borderColor: palette.border }}
                >
                  <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase" style={{ color: palette.textSubtle }}>
                    <Layers className="w-3 h-3" /> Redis / BullMQ
                  </div>
                  <div
                    className="text-[18px] font-extrabold mt-1"
                    style={{ color: overview?.health?.redis?.ok ? palette.success : palette.danger }}
                  >
                    {overview?.health?.redis?.ok ? "OK" : "DOWN"}
                  </div>
                </div>
                <div
                  className="rounded-[14px] border p-3"
                  style={{ backgroundColor: palette.surface, borderColor: palette.border }}
                >
                  <div className="text-[10px] font-bold uppercase" style={{ color: palette.textSubtle }}>
                    Uptime
                  </div>
                  <div className="text-[18px] font-extrabold font-mono mt-1" style={{ color: palette.text }}>
                    {overview?.runtime ? `${Math.round(overview.runtime.uptimeSec / 60)}m` : "—"}
                  </div>
                  <div className="text-[10px]" style={{ color: palette.textSubtle }}>
                    {overview?.runtime?.nodeVersion ?? ""}
                  </div>
                </div>
                <div
                  className="rounded-[14px] border p-3"
                  style={{ backgroundColor: palette.surface, borderColor: palette.border }}
                >
                  <div className="text-[10px] font-bold uppercase" style={{ color: palette.textSubtle }}>
                    Memory (RSS)
                  </div>
                  <div className="text-[18px] font-extrabold font-mono mt-1" style={{ color: palette.text }}>
                    {overview?.runtime ? `${overview.runtime.rssMb} MB` : "—"}
                  </div>
                  <div className="text-[10px]" style={{ color: palette.textSubtle }}>
                    heap {overview?.runtime?.heapUsedMb ?? 0} MB
                  </div>
                </div>
              </div>

              {overview?.stats && (
                <div
                  className="rounded-[18px] border p-3.5 grid grid-cols-3 gap-2 text-center"
                  style={{ backgroundColor: palette.surface, borderColor: palette.border }}
                >
                  {[
                    ["Users", overview.stats.totalUsers],
                    ["Open Pos", overview.stats.openPositions],
                    ["Pending", overview.stats.pendingPositions],
                    ["Traces 24h", overview.stats.traces24h],
                    ["Exec 24h", overview.stats.executed24h],
                    ["Alerts 24h", overview.stats.notifications24h],
                  ].map(([label, val]) => (
                    <div
                      key={String(label)}
                      className="rounded-xl border p-2"
                      style={{ backgroundColor: palette.surfaceAlt, borderColor: palette.border }}
                    >
                      <div className="text-[9px] font-bold uppercase" style={{ color: palette.textSubtle }}>
                        {label}
                      </div>
                      <div className="text-[16px] font-extrabold font-mono mt-0.5" style={{ color: palette.text }}>
                        {val}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div
                className="rounded-[18px] border p-3.5 space-y-2"
                style={{ backgroundColor: palette.surface, borderColor: palette.border }}
              >
                <h3 className="text-[14px] font-extrabold" style={{ color: palette.text }}>
                  Queue Health Summary
                </h3>
                {(overview?.queues ?? []).map((q: any) => (
                  <div
                    key={q.name}
                    className="rounded-xl border px-3 py-2 flex items-center justify-between gap-2 text-[11px]"
                    style={{ backgroundColor: palette.surfaceAlt, borderColor: palette.border }}
                  >
                    <span className="font-bold font-mono" style={{ color: palette.text }}>
                      {q.name}
                    </span>
                    <span className="font-mono text-[10px]" style={{ color: palette.textMuted }}>
                      W:{q.counts.waiting} A:{q.counts.active} D:{q.counts.delayed}{" "}
                      <strong style={{ color: q.counts.failed > 0 ? palette.danger : palette.success }}>
                        F:{q.counts.failed}
                      </strong>
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* TAB 3: TRACES */}
          {tab === "traces" && (
            <div className="space-y-2.5">
              <div
                className="rounded-[18px] border p-3.5 space-y-2"
                style={{ backgroundColor: palette.surface, borderColor: palette.border }}
              >
                <div className="grid grid-cols-4 gap-1.5">
                  {(["all", "executed", "skipped", "error"] as const).map((f) => (
                    <button
                      key={f}
                      type="button"
                      onClick={() => setTraceFilter(f)}
                      className="py-1.5 rounded-[8px] border text-[10px] font-bold capitalize"
                      style={{
                        backgroundColor: traceFilter === f ? palette.surfaceAccent : palette.surfaceAlt,
                        borderColor: traceFilter === f ? palette.primary : palette.border,
                        color: traceFilter === f ? palette.primary : palette.textMuted,
                      }}
                    >
                      {f}
                    </button>
                  ))}
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <select
                    value={traceAgent}
                    onChange={(e) => setTraceAgent(e.target.value)}
                    className="rounded-lg border px-2.5 py-2 text-[12px] outline-none"
                    style={{ backgroundColor: palette.inputBg, borderColor: palette.border, color: palette.text }}
                  >
                    {["ALL", "scanner", "ta", "sentiment", "event", "super", "execution"].map((a) => (
                      <option key={a} value={a}>
                        Agent: {a}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    value={traceSymbol}
                    onChange={(e) => setTraceSymbol(e.target.value)}
                    placeholder="Symbol (e.g. BTCUSDT)"
                    className="rounded-lg border px-2.5 py-2 text-[12px] outline-none"
                    style={{ backgroundColor: palette.inputBg, borderColor: palette.border, color: palette.text }}
                  />
                </div>
              </div>

              {traces.length === 0 ? (
                <div className="text-center text-[13px] py-6" style={{ color: palette.textSubtle }}>
                  No decision traces match these filters in the last {hours}h.
                </div>
              ) : (
                <div className="space-y-2">
                  {traces.map((t) => (
                    <div
                      key={t.id}
                      className="rounded-xl border p-3 space-y-1"
                      style={{ backgroundColor: palette.surface, borderColor: palette.border }}
                    >
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-extrabold" style={{ color: palette.text }}>
                            {t.symbol}
                          </span>
                          <span
                            className="px-1.5 py-0.5 rounded text-[9px] font-bold"
                            style={{ backgroundColor: palette.surfaceAccent, color: palette.primary }}
                          >
                            {t.agent}
                          </span>
                          <span
                            className="font-extrabold"
                            style={{
                              color:
                                t.side === "BUY" || t.side === "LONG"
                                  ? palette.success
                                  : t.side === "SELL" || t.side === "SHORT"
                                    ? palette.danger
                                    : palette.textMuted,
                            }}
                          >
                            {t.side} ({t.confidence.toFixed(2)})
                          </span>
                        </div>
                        <span className="text-[10px] shrink-0" style={{ color: palette.textSubtle }}>
                          {new Date(t.createdAt).toLocaleTimeString()}
                        </span>
                      </div>
                      <div className="text-[11px] leading-snug break-words" style={{ color: palette.textMuted }}>
                        {t.reasoning}
                      </div>
                      <div className="text-[9px] font-mono" style={{ color: palette.textSubtle }}>
                        {t.email} {t.model ? `· ${t.model}` : ""} {t.executed ? "· EXECUTED" : ""}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* TAB 4: QUEUES */}
          {tab === "queues" && (
            <div className="space-y-2.5">
              {queues.map((q) => (
                <div
                  key={q.name}
                  className="rounded-[18px] border p-3.5 space-y-2"
                  style={{ backgroundColor: palette.surface, borderColor: palette.border }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="text-[13px] font-extrabold font-mono" style={{ color: palette.text }}>
                        {q.name}
                      </div>
                      <div className="text-[10px] font-mono mt-0.5" style={{ color: palette.textSubtle }}>
                        W:{q.counts.waiting} · A:{q.counts.active} · D:{q.counts.delayed} · C:{q.counts.completed} ·{" "}
                        <strong style={{ color: q.counts.failed > 0 ? palette.danger : palette.success }}>
                          F:{q.counts.failed}
                        </strong>
                      </div>
                    </div>
                    {q.counts.failed > 0 && (
                      <button
                        type="button"
                        onClick={() => void cleanFailedQueue(q.name)}
                        className="inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[10px] font-bold"
                        style={{
                          backgroundColor: palette.dangerBg,
                          borderColor: palette.danger,
                          color: palette.danger,
                        }}
                      >
                        <Trash2 className="w-3 h-3" /> Clear Failed
                      </button>
                    )}
                  </div>
                  {Array.isArray(q.failedJobs) && q.failedJobs.length > 0 && (
                    <div className="space-y-1.5">
                      {q.failedJobs.map((j: any) => (
                        <div
                          key={j.id}
                          className="rounded-lg border px-2.5 py-2 text-[10px] font-mono break-words"
                          style={{
                            backgroundColor: palette.dangerBg,
                            borderColor: palette.danger,
                            color: palette.text,
                          }}
                        >
                          <div className="font-bold" style={{ color: palette.danger }}>
                            #{j.id} ({j.name}) · attempts {j.attemptsMade}
                          </div>
                          <div className="mt-0.5">{j.failedReason}</div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* TAB 5: USERS */}
          {tab === "users" && (
            <div className="space-y-2.5">
              {usersList.map((u) => (
                <div
                  key={u.id}
                  className="rounded-[18px] border p-3.5 space-y-2"
                  style={{ backgroundColor: palette.surface, borderColor: palette.border }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-[13px] font-extrabold truncate" style={{ color: palette.text }}>
                          {u.email}
                        </span>
                        <span
                          className="text-[9px] font-extrabold px-1.5 py-0.5 rounded"
                          style={{
                            backgroundColor: u.role === "admin" ? palette.surfaceAccent : palette.surfaceAlt,
                            color: u.role === "admin" ? palette.primary : palette.textSubtle,
                          }}
                        >
                          {u.role.toUpperCase()}
                        </span>
                      </div>
                      <div className="text-[10px] mt-0.5" style={{ color: palette.textSubtle }}>
                        {u.binanceMode ?? "—"} · {u.testnet === false ? "Mainnet" : "Testnet"} · Active {u.activePositions} · History {u.historyPositions}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void toggleUserPause(u.id, !u.paused, u.email)}
                      className="flex-1 rounded-lg border py-1.5 text-[11px] font-bold"
                      style={{
                        backgroundColor: u.paused ? palette.successBg : palette.dangerBg,
                        borderColor: u.paused ? palette.success : palette.danger,
                        color: u.paused ? palette.success : palette.danger,
                      }}
                    >
                      {u.paused ? "Resume Trading" : "Pause Trading"}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void toggleUserRole(u.id, u.role === "admin" ? "user" : "admin", u.email)
                      }
                      className="flex-1 rounded-lg border py-1.5 text-[11px] font-bold"
                      style={{
                        backgroundColor: palette.surfaceAlt,
                        borderColor: palette.border,
                        color: palette.text,
                      }}
                    >
                      {u.role === "admin" ? "Revoke Admin" : "Make Admin"}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </main>

        {/* Bottom Admin Navigation */}
        <nav
          aria-label="Admin navigation"
          className="fixed bottom-0 left-1/2 -translate-x-1/2 w-full max-w-[600px] z-30 border-t pb-[env(safe-area-inset-bottom)]"
          style={{ backgroundColor: palette.tabBg, borderColor: palette.border }}
        >
          <div className="grid grid-cols-5 pt-2 pb-1.5">
            {ADMIN_TABS.map((t) => {
              const Icon = t.icon;
              const active = tab === t.key;
              return (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => setTab(t.key)}
                  className="flex flex-col items-center justify-center gap-0.5 py-0.5 transition active:scale-95"
                  style={{ color: active ? palette.primary : palette.textSubtle }}
                >
                  <Icon className="w-[18px] h-[18px]" strokeWidth={active ? 2.4 : 1.9} />
                  <span className={`text-[10px] ${active ? "font-extrabold" : "font-medium"}`}>
                    {t.label}
                  </span>
                </button>
              );
            })}
          </div>
        </nav>
      </div>
    </div>
  );
}
