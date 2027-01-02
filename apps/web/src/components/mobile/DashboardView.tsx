"use client";

import { useEffect, useMemo, useState } from "react";
import { CandlestickChart, ChevronDown, ChevronUp, Clock, Loader2, RefreshCw, Search, Trash2, X } from "lucide-react";
import type { Palette } from "@/lib/theme";
import { apiDelete, apiGet, apiPatch, apiPost } from "@/lib/api";
import { PositionChart } from "@/components/PositionChart";
import { InfoTip } from "./InfoTip";
import {
  AGENT_LABELS,
  type ActiveRun,
  type AutoPickStatus,
  type BinanceBalances,
  type BinancePnl,
  type Decision,
  type DecisionRun,
  DEFAULT_USDT_SYMBOLS,
  fmtCost,
  fmtPrice,
  fmtTokens,
  fmtUsdt,
  isDecisionError,
  isOrderTakenRun,
  isRunForClosedTrade,
  MODEL_SUGGESTIONS,
  type Position,
  type Report,
} from "./types";

function formatCountdown(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "Starting soon";
  const totalSec = Math.ceil(ms / 1000);
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) return `${hours}h ${String(mins).padStart(2, "0")}m ${String(secs).padStart(2, "0")}s`;
  if (mins > 0) return `${mins}m ${String(secs).padStart(2, "0")}s`;
  return `${secs}s`;
}

function formatRunClock(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const timeStr = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  if (sameDay) return timeStr;
  const dateStr = d.toLocaleDateString([], { month: "short", day: "numeric" });
  return `${dateStr}, ${timeStr}`;
}

interface Props {
  palette: Palette;
  decisions: Decision[];
  decisionRuns: DecisionRun[];
  positions: Position[];
  reports: Report[];
  balances: BinanceBalances | null;
  livePnl: BinancePnl | null;
  autoPickStatus: AutoPickStatus | null;
  refreshing: boolean;
  hasRunningRuns: boolean;
  onRefresh: (opts?: { silent?: boolean; forceBalances?: boolean }) => void;
  onRunQueued: (run: ActiveRun) => void;
  onClearDecisionsLocal: () => void;
  onAutoPickUpdated: (status: AutoPickStatus) => void;
}

const MODES = ["", "SPOT", "FUTURES", "BOTH"] as const;

export function DashboardView({
  palette,
  decisions,
  decisionRuns,
  positions,
  reports,
  balances,
  livePnl,
  autoPickStatus,
  refreshing,
  hasRunningRuns,
  onRefresh,
  onRunQueued,
  onClearDecisionsLocal,
  onAutoPickUpdated,
}: Props) {
  const [symbols, setSymbols] = useState<string[]>(DEFAULT_USDT_SYMBOLS);
  const [symbolsLive, setSymbolsLive] = useState(false);
  const [selectedSymbol, setSelectedSymbol] = useState("BTCUSDT");
  const [symbolModalOpen, setSymbolModalOpen] = useState(false);
  const [symbolQuery, setSymbolQuery] = useState("");
  const [selectedMode, setSelectedMode] = useState<"" | "SPOT" | "FUTURES" | "BOTH">("");
  const [modelOverride, setModelOverride] = useState("");
  const [fallbackOverride, setFallbackOverride] = useState("");
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ text: string; isError?: boolean } | null>(null);
  const [intervalInput, setIntervalInput] = useState("10");
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [selectedStep, setSelectedStep] = useState<Decision | null>(null);
  const [showPrompt, setShowPrompt] = useState(false);
  const [expandedCharts, setExpandedCharts] = useState<Record<string, boolean>>({});
  const [collapsedCards, setCollapsedCards] = useState<Record<string, boolean>>({});
  const toggleCard = (key: string) =>
    setCollapsedCards((prev) => ({ ...prev, [key]: !prev[key] }));
  const [syncingPositions, setSyncingPositions] = useState(false);
  const [syncMsg, setSyncMsg] = useState<{ text: string; isError?: boolean } | null>(null);
  const [resolvingPosId, setResolvingPosId] = useState<string | null>(null);
  const [manualCloseTarget, setManualCloseTarget] = useState<Position | null>(null);
  const [manualCloseNote, setManualCloseNote] = useState("");
  const [manualCloseBusy, setManualCloseBusy] = useState(false);
  const [slTpTarget, setSlTpTarget] = useState<Position | null>(null);
  const [slInput, setSlInput] = useState("");
  const [tpInput, setTpInput] = useState("");
  const [slTpBusy, setSlTpBusy] = useState(false);
  const [slTpErr, setSlTpErr] = useState<string | null>(null);
  const [removingRunKey, setRemovingRunKey] = useState<string | null>(null);
  const [nowTs, setNowTs] = useState(() => Date.now());

  const openSlTpModal = (pos: Position) => {
    setSlTpTarget(pos);
    setSlInput(pos.slPrice !== null && pos.slPrice !== undefined ? String(pos.slPrice) : "");
    setTpInput(pos.tpPrice !== null && pos.tpPrice !== undefined ? String(pos.tpPrice) : "");
    setSlTpErr(null);
  };

  const submitSlTp = async () => {
    if (!slTpTarget) return;
    const rawSl = slInput.trim();
    const rawTp = tpInput.trim();
    const slPrice = rawSl === "" ? null : Number(rawSl);
    const tpPrice = rawTp === "" ? null : Number(rawTp);
    if (slPrice !== null && (!Number.isFinite(slPrice) || slPrice <= 0)) {
      setSlTpErr("Enter a valid positive Stop Loss price (or leave blank to clear).");
      return;
    }
    if (tpPrice !== null && (!Number.isFinite(tpPrice) || tpPrice <= 0)) {
      setSlTpErr("Enter a valid positive Take Profit price (or leave blank to clear).");
      return;
    }
    setSlTpBusy(true);
    setSlTpErr(null);
    try {
      const res = (await apiPost(`/api/positions/${slTpTarget.id}/sl-tp`, {
        slPrice,
        tpPrice,
      })) as any;
      setSyncMsg({
        text: res?.note ?? `Updated TP/SL for ${slTpTarget.symbol}`,
        isError: Array.isArray(res?.errors) && res.errors.length > 0,
      });
      setSlTpTarget(null);
      await onRefresh({ silent: true, forceBalances: true });
    } catch (err: any) {
      setSlTpErr(err?.message ?? "Failed to update TP/SL");
    } finally {
      setSlTpBusy(false);
    }
  };

  const toggleChart = (id: string) =>
    setExpandedCharts((prev) => ({ ...prev, [id]: !prev[id] }));

  useEffect(() => {
    const isCountingDown = Boolean(
      autoPickStatus?.ok &&
        autoPickStatus.autoPickEnabled &&
        !autoPickStatus.paused &&
        !autoPickStatus.blockedByMaxPositions &&
        autoPickStatus.nextRunAt
    );
    if (!isCountingDown) return;
    setNowTs(Date.now());
    const id = window.setInterval(() => {
      setNowTs(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [
    autoPickStatus?.ok,
    autoPickStatus?.autoPickEnabled,
    autoPickStatus?.paused,
    autoPickStatus?.blockedByMaxPositions,
    autoPickStatus?.nextRunAt,
  ]);

  useEffect(() => {
    let active = true;
    apiGet("/api/binance/symbols")
      .then((res: any) => {
        if (!active || !Array.isArray(res?.symbols) || res.symbols.length === 0) return;
        setSymbols(res.symbols);
        setSymbolsLive(res.source === "binance" || res.source === "cache");
        setSelectedSymbol((prev) => (res.symbols.includes(prev) ? prev : res.symbols[0]));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (autoPickStatus?.ok && typeof autoPickStatus.autoPickIntervalMins === "number") {
      setIntervalInput(String(autoPickStatus.autoPickIntervalMins));
    }
  }, [autoPickStatus?.ok, autoPickStatus?.autoPickIntervalMins]);

  const filteredSymbols = useMemo(() => {
    const q = symbolQuery.trim().toUpperCase();
    return q ? symbols.filter((s) => s.includes(q)) : symbols;
  }, [symbols, symbolQuery]);

  const activePositions = useMemo(
    () => positions.filter((p) => p.status === "open" || p.status === "pending"),
    [positions]
  );

  const effectiveMode = selectedMode || balances?.binanceMode || "SPOT";
  const totalPnl =
    livePnl?.ok && typeof livePnl.totalNetPnl === "number"
      ? livePnl.totalNetPnl
      : positions
          .filter((p) => !p.excludeFromPnl)
          .reduce((acc, p) => acc + (Number.isFinite(p.pnl) ? p.pnl : 0), 0);

  const sideColor = (side: string) =>
    side === "BUY" || side === "LONG"
      ? palette.success
      : side === "SELL" || side === "SHORT"
        ? palette.danger
        : palette.textMuted;

  const syncPositions = async () => {
    setSyncingPositions(true);
    setSyncMsg(null);
    try {
      const res = await apiPost("/api/positions/sync", {});
      const checked = Number(res?.checked ?? 0);
      const filled = Number(res?.filled ?? 0);
      const closed = Number(res?.closed ?? 0);
      const canceled = Number(res?.canceled ?? 0);
      setSyncMsg({
        text:
          checked === 0
            ? "No active open/pending entries to check."
            : `Synced ${checked}: ${filled} filled · ${closed} closed · ${canceled} canceled`,
      });
      onRefresh({ silent: true, forceBalances: true });
    } catch (err: any) {
      setSyncMsg({ text: err?.message ?? "Status sync failed", isError: true });
    } finally {
      setSyncingPositions(false);
    }
  };

  const resolveOrphanPosition = async (pos: Position, status: "closed" | "canceled") => {
    const actionLabel = status === "canceled" ? "mark canceled" : "mark closed";
    if (!window.confirm(`${pos.symbol}: ${actionLabel} and move to History?`)) return;
    setResolvingPosId(pos.id);
    setSyncMsg(null);
    try {
      await apiPatch(`/api/positions/${pos.id}`, {
        status,
        closeReason: status === "canceled" ? "CANCELED" : "CLOSED",
      });
      setSyncMsg({ text: `${pos.symbol} moved to History (${status}).` });
      onRefresh({ silent: true, forceBalances: true });
    } catch (err: any) {
      setSyncMsg({ text: err?.message ?? "Could not update status", isError: true });
    } finally {
      setResolvingPosId(null);
    }
  };

  const openManualCloseModal = (pos: Position) => {
    setManualCloseTarget(pos);
    setManualCloseNote("");
  };

  const submitManualClose = async () => {
    if (!manualCloseTarget) return;
    const pos = manualCloseTarget;
    const note = manualCloseNote.trim();
    setManualCloseBusy(true);
    setSyncMsg(null);
    try {
      const res = await apiPost(`/api/positions/${pos.id}/close`, {
        ...(note ? { reason: note } : {}),
      });
      if (pos.status === "pending") {
        setSyncMsg({
          text: `${pos.symbol}: LIMIT order canceled manually (tracked as MANUAL_CANCEL).`,
        });
      } else {
        const pnlNum = Number(res?.pnl ?? 0);
        const exitPx = res?.exitPrice ? fmtPrice(Number(res.exitPrice)) : "—";
        const pnlText = `${pnlNum >= 0 ? "+" : ""}${pnlNum.toFixed(2)} USDT`;
        setSyncMsg({
          text: `${pos.symbol}: manually closed @ ${exitPx} (${pnlText}) — tracked in History & Inspector.`,
        });
      }
      setManualCloseTarget(null);
      setManualCloseNote("");
      onRefresh({ silent: true, forceBalances: true });
    } catch (err: any) {
      setSyncMsg({
        text: err?.message ?? "Manual override close failed",
        isError: true,
      });
    } finally {
      setManualCloseBusy(false);
    }
  };

  const triggerManual = async () => {
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = await apiPost("/api/analyze", {
        symbol: selectedSymbol,
        interval: "1h",
        ...(selectedMode ? { binanceMode: selectedMode } : {}),
        ...(modelOverride.trim() ? { model: modelOverride.trim() } : {}),
        ...(fallbackOverride.trim() ? { fallbackModel: fallbackOverride.trim() } : {}),
      });
      if (res.runId) {
        onRunQueued({
          runId: res.runId,
          symbol: res.symbol ?? selectedSymbol,
          mode: "manual",
          model: res.model ?? null,
          fallbackModel: res.fallbackModel ?? null,
          startedAt: Date.now(),
        });
      }
      setStatusMsg({
        text: `Queued ${res.symbol ?? selectedSymbol}${res.binanceMode ? ` · ${res.binanceMode}` : ""}${res.model ? ` · ${res.model}` : ""}`,
      });
      onRefresh({ silent: true });
    } catch (err: any) {
      setStatusMsg({ text: err?.message ?? "Analyze failed", isError: true });
    } finally {
      setBusy(false);
    }
  };

  const triggerAuto = async () => {
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = await apiPost("/api/analyze/auto", {
        interval: "1h",
        ...(selectedMode ? { binanceMode: selectedMode } : {}),
        ...(modelOverride.trim() ? { model: modelOverride.trim() } : {}),
        ...(fallbackOverride.trim() ? { fallbackModel: fallbackOverride.trim() } : {}),
      });
      if (res.runId) {
        onRunQueued({
          runId: res.runId,
          symbol: "AUTO PICK",
          mode: "auto",
          model: res.model ?? null,
          fallbackModel: res.fallbackModel ?? null,
          startedAt: Date.now(),
        });
      }
      setStatusMsg({
        text: `Auto Pick queued (Coin Analyser selecting USDT pair)${res.binanceMode ? ` · ${res.binanceMode}` : ""}`,
      });
      onRefresh({ silent: true });
    } catch (err: any) {
      setStatusMsg({ text: err?.message ?? "Auto Pick failed", isError: true });
    } finally {
      setBusy(false);
    }
  };

  const saveSchedule = async (enabled: boolean) => {
    const mins = Math.floor(Number(intervalInput));
    if (!Number.isFinite(mins) || mins < 1 || mins > 1440) {
      setStatusMsg({ text: "Enter an interval between 1 and 1440 minutes.", isError: true });
      return;
    }
    setSavingSchedule(true);
    try {
      const updated = (await apiPost("/api/settings/auto-pick", {
        enabled,
        intervalMins: mins,
      })) as AutoPickStatus;
      onAutoPickUpdated(updated);
    } catch (err: any) {
      setStatusMsg({ text: err?.message ?? "Could not update schedule", isError: true });
    } finally {
      setSavingSchedule(false);
    }
  };

  const confirmClearDecisions = async () => {
    if (!window.confirm("Clear all decision traces? This cannot be undone.")) return;
    try {
      await apiDelete("/api/decisions");
      onClearDecisionsLocal();
      onRefresh({ silent: true });
    } catch (err: any) {
      setStatusMsg({ text: err?.message ?? "Failed to clear decisions", isError: true });
    }
  };

  const removeDecisionRun = async (run: DecisionRun) => {
    if (!window.confirm(`Remove ${run.symbol} decision run from Recent Decisions?`)) return;
    const rawRunId = run.key.startsWith("run:") ? run.key.slice(4) : null;
    const ids = run.allSteps.map((s) => s.id).filter(Boolean);
    if (!rawRunId && ids.length === 0) return;

    setRemovingRunKey(run.key);
    try {
      await apiPost("/api/decisions/remove", rawRunId ? { runId: rawRunId } : { ids });
      onRefresh({ silent: true });
    } catch (err: any) {
      setStatusMsg({ text: err?.message ?? "Failed to remove decision run", isError: true });
    } finally {
      setRemovingRunKey(null);
    }
  };

  const visibleRuns = decisionRuns.filter(
    (r) => (r.isRunning || isOrderTakenRun(r)) && !isRunForClosedTrade(r, positions)
  );
  const chartTestnet = balances?.testnet ?? livePnl?.testnet ?? true;

  return (
    <div className="p-3.5 space-y-3">
      {/* Run Agent Analysis Card */}
      <div
        className="rounded-[18px] border p-3.5 space-y-2.5"
        style={{ backgroundColor: palette.surface, borderColor: palette.border }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <h2 className="text-[16px] font-extrabold" style={{ color: palette.text }}>
              Run Agent Analysis
            </h2>
            <InfoTip
              title="Run Agent Analysis"
              description="▶ Analyze runs TA + Sentiment + Super agents on your selected coin. ✦ Auto Pick runs the Coin Analyser first to pick the strongest liquid USDT pair automatically (skipping coins in open positions or 12h post-SL cooldown). Every new entry checks 1h Support/Resistance and places a LIMIT order (never MARKET)."
              palette={palette}
              size="md"
            />
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <span className="text-[11px]" style={{ color: palette.textSubtle }}>
              {symbols.length} USDT {symbolsLive ? "live" : "default"}
            </span>
            <button type="button" onClick={() => toggleCard("analysis")} aria-expanded={!collapsedCards.analysis} aria-label="Toggle Run Agent Analysis" className="shrink-0 p-1 rounded-lg transition active:scale-95" style={{ color: palette.textSubtle }}><ChevronDown className={`w-4 h-4 transition-transform ${collapsedCards.analysis ? "" : "rotate-180"}`} /></button>
          </div>
        </div>
        <div className={collapsedCards.analysis ? "hidden" : "space-y-2.5"}>
        <div className="grid grid-cols-[1fr_1.45fr] gap-2">
          <button
            type="button"
            onClick={() => setSymbolModalOpen(true)}
            className="rounded-[10px] border px-2.5 py-2 text-left min-w-0"
            style={{ backgroundColor: palette.inputBg, borderColor: palette.border }}
          >
            <div className="text-[9px] font-bold uppercase tracking-wider" style={{ color: palette.textSubtle }}>
              Coin (USDT)
            </div>
            <div className="text-[14px] font-bold truncate mt-0.5" style={{ color: palette.text }}>
              {selectedSymbol} ▾
            </div>
          </button>

          <div className="min-w-0">
            <div className="flex items-center gap-1 text-[9px] font-bold uppercase tracking-wider mb-1" style={{ color: palette.textSubtle }}>
              <span>Mode</span>
              <InfoTip
                title="Trading Mode Override"
                description="Def uses your Settings default.
• SPOT: BUY → Spot LONG, SELL → close Spot.
• FUT: BUY → Futures ISOLATED LONG, SELL → SHORT.
• BOTH: BUY → Spot LONG, SELL → Futures ISOLATED SHORT (only 1 order per trade)."
                palette={palette}
              />
            </div>
            <div
              className="grid grid-cols-4 rounded-[10px] border p-[2px] gap-[2px]"
              style={{ backgroundColor: palette.surfaceAlt, borderColor: palette.border }}
            >
              {MODES.map((m) => {
                const active = selectedMode === m;
                const label = m === "" ? "Def" : m === "FUTURES" ? "FUT" : m;
                return (
                  <button
                    key={m || "default"}
                    type="button"
                    onClick={() => setSelectedMode(m)}
                    className="py-2 rounded-[8px] text-[10px] font-bold transition"
                    style={{
                      backgroundColor: active ? palette.primary : "transparent",
                      color: active ? "#ffffff" : palette.textMuted,
                    }}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <p className="text-[11px] leading-snug" style={{ color: palette.textSubtle }}>
          Routing ({effectiveMode}):{" "}
          {effectiveMode === "FUTURES"
            ? "BUY → Futures LONG · SELL → Futures SHORT"
            : effectiveMode === "BOTH"
              ? "BUY → Spot LONG · SELL → Futures SHORT"
              : "BUY → Spot LONG · SELL closes Spot LONG"}
        </p>

        <div className="grid grid-cols-2 gap-2">
          <div className="min-w-0">
            <label
              className="block text-[9px] font-bold uppercase tracking-wider mb-1"
              style={{ color: palette.textSubtle }}
            >
              Model (optional)
            </label>
            <input
              type="text"
              value={modelOverride}
              onChange={(e) => setModelOverride(e.target.value)}
              placeholder="Default"
              autoCapitalize="none"
              autoCorrect="off"
              className="w-full rounded-[10px] border px-2.5 py-2 text-[13px] outline-none"
              style={{
                backgroundColor: palette.inputBg,
                borderColor: palette.border,
                color: palette.text,
              }}
            />
          </div>
          <div className="min-w-0">
            <label
              className="block text-[9px] font-bold uppercase tracking-wider mb-1"
              style={{ color: palette.textSubtle }}
            >
              Fallback (optional)
            </label>
            <input
              type="text"
              value={fallbackOverride}
              onChange={(e) => setFallbackOverride(e.target.value)}
              placeholder="Default"
              autoCapitalize="none"
              autoCorrect="off"
              className="w-full rounded-[10px] border px-2.5 py-2 text-[13px] outline-none"
              style={{
                backgroundColor: palette.inputBg,
                borderColor: palette.border,
                color: palette.text,
              }}
            />
          </div>
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
          {MODEL_SUGGESTIONS.map((m) => {
            const active = modelOverride === m;
            return (
              <button
                key={m}
                type="button"
                onClick={() => setModelOverride(active ? "" : m)}
                className="shrink-0 rounded-full border px-2.5 py-1 text-[11px] font-medium transition"
                style={{
                  backgroundColor: active ? palette.surfaceAccent : palette.surfaceAlt,
                  borderColor: active ? palette.primary : palette.border,
                  color: active ? palette.primary : palette.textMuted,
                }}
              >
                {m}
              </button>
            );
          })}
        </div>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={triggerManual}
            disabled={busy}
            className="rounded-xl py-3 text-[14px] font-bold text-white transition active:scale-[0.98] disabled:opacity-60"
            style={{ backgroundColor: palette.primary }}
          >
            {busy ? "Queueing…" : "▶ Analyze"}
          </button>
          <button
            type="button"
            onClick={triggerAuto}
            disabled={busy}
            className="rounded-xl border py-3 text-[14px] font-bold transition active:scale-[0.98] disabled:opacity-60"
            style={{
              backgroundColor: palette.surfaceAlt,
              borderColor: palette.border,
              color: palette.text,
            }}
          >
            ✦ Auto Pick
          </button>
        </div>

        {statusMsg && (
          <div
            className="text-[12px] font-semibold leading-snug"
            style={{ color: statusMsg.isError ? palette.danger : palette.success }}
          >
            {statusMsg.text}
          </div>
        )}

        {/* Auto-Pick Scheduler Strip */}
        <div className="border-t pt-2.5 space-y-2" style={{ borderColor: palette.border }}>
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <span className="text-[12px] font-bold" style={{ color: palette.text }}>
                Auto-Pick Schedule
              </span>
              <InfoTip
                title="Auto-Pick Schedule"
                description="Automatically picks a top USDT pair and runs the full agent pipeline at your chosen interval. Pauses automatically when Max Open Positions is full, during HIGH-impact Market Events, or if Drawdown Kill % triggers."
                palette={palette}
              />
            </div>
            {autoPickStatus?.ok ? (
              autoPickStatus.paused ? (
                <span className="text-[11px] font-bold" style={{ color: palette.danger }}>
                  Paused
                </span>
              ) : !autoPickStatus.autoPickEnabled ? (
                <span className="text-[11px]" style={{ color: palette.textSubtle }}>
                  Off · {autoPickStatus.openPositions ?? 0}/{autoPickStatus.maxOpenPositions ?? 5} open
                </span>
              ) : autoPickStatus.blockedByMaxPositions ? (
                <span className="text-[11px] font-bold" style={{ color: palette.warning }}>
                  Waiting ({autoPickStatus.openPositions}/{autoPickStatus.maxOpenPositions} max)
                </span>
              ) : (
                <span className="text-[11px] font-bold" style={{ color: palette.success }}>
                  Active · {autoPickStatus.autoPickIntervalMins}m · {autoPickStatus.openPositions ?? 0}/{autoPickStatus.maxOpenPositions ?? 5}
                </span>
              )
            ) : (
              <span className="text-[11px]" style={{ color: palette.textSubtle }}>
                Not configured
              </span>
            )}
          </div>

          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <span className="text-[12px]" style={{ color: palette.textMuted }}>
                Every
              </span>
              <input
                type="number"
                value={intervalInput}
                onChange={(e) => setIntervalInput(e.target.value)}
                className="w-16 rounded-lg border py-1.5 text-center text-[13px] font-bold outline-none"
                style={{
                  backgroundColor: palette.inputBg,
                  borderColor: palette.border,
                  color: palette.text,
                }}
              />
              <span className="text-[12px]" style={{ color: palette.textMuted }}>
                min
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={savingSchedule || !autoPickStatus?.ok}
                onClick={() => saveSchedule(Boolean(autoPickStatus?.autoPickEnabled))}
                className="rounded-[9px] border px-3 py-1.5 text-[12px] font-semibold disabled:opacity-50"
                style={{
                  backgroundColor: palette.surfaceAlt,
                  borderColor: palette.border,
                  color: palette.text,
                }}
              >
                Save
              </button>
              <button
                type="button"
                disabled={savingSchedule || !autoPickStatus?.ok}
                onClick={() => saveSchedule(!autoPickStatus?.autoPickEnabled)}
                className="rounded-[9px] border px-3 py-1.5 text-[12px] font-bold disabled:opacity-50"
                style={{
                  backgroundColor: autoPickStatus?.autoPickEnabled ? palette.surfaceAlt : palette.primary,
                  borderColor: autoPickStatus?.autoPickEnabled ? palette.border : palette.primary,
                  color: autoPickStatus?.autoPickEnabled ? palette.text : "#ffffff",
                }}
              >
                {autoPickStatus?.autoPickEnabled ? "Turn Off" : "Turn On"}
              </button>
            </div>
          </div>

          {autoPickStatus?.ok && (() => {
            const targetMs = autoPickStatus.nextRunAt ? new Date(autoPickStatus.nextRunAt).getTime() : null;
            const remainingMs = targetMs !== null && Number.isFinite(targetMs) ? targetMs - nowTs : null;
            const isDueSoon = remainingMs !== null && remainingMs <= 0;
            return (
              <div
                className="rounded-xl border px-3 py-2 space-y-1"
                style={{
                  backgroundColor:
                    autoPickStatus.autoPickEnabled && !autoPickStatus.paused && !autoPickStatus.blockedByMaxPositions
                      ? palette.surfaceAccent
                      : palette.inputBg,
                  borderColor: palette.border,
                }}
              >
                {autoPickStatus.paused ? (
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold" style={{ color: palette.danger }}>
                    <Clock className="w-3.5 h-3.5 shrink-0" />
                    <span>Paused — resume trading in Settings to schedule next run.</span>
                  </div>
                ) : autoPickStatus.pausedByEventTitle ? (
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold" style={{ color: palette.warning }}>
                    <Clock className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">
                      Auto-paused for event: <strong style={{ color: palette.text }}>{autoPickStatus.pausedByEventTitle}</strong>
                    </span>
                  </div>
                ) : !autoPickStatus.autoPickEnabled ? (
                  <div className="flex items-center justify-between gap-2 text-[11px]" style={{ color: palette.textSubtle }}>
                    <span className="flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5 shrink-0" />
                      <span>Schedule is off — tap Turn On to start</span>
                    </span>
                    {autoPickStatus.autoPickLastRunAt && (
                      <span className="font-mono shrink-0">Last: {formatRunClock(autoPickStatus.autoPickLastRunAt)}</span>
                    )}
                  </div>
                ) : autoPickStatus.blockedByMaxPositions ? (
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold" style={{ color: palette.warning }}>
                    <Clock className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      Waiting for a position to close ({autoPickStatus.openPositions ?? 0}/{autoPickStatus.maxOpenPositions ?? 5} open)
                    </span>
                  </div>
                ) : (
                  <>
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="flex items-center gap-1.5 min-w-0" style={{ color: palette.textMuted }}>
                        <Clock className="w-3.5 h-3.5 shrink-0" style={{ color: palette.primary }} />
                        <span className="truncate">
                          Next run:{" "}
                          <strong className="font-mono" style={{ color: palette.text }}>
                            {formatRunClock(autoPickStatus.nextRunAt)}
                          </strong>
                        </span>
                      </span>
                      <span
                        className="shrink-0 rounded-md px-2 py-0.5 font-mono text-[10px] font-extrabold"
                        style={{
                          backgroundColor: isDueSoon ? palette.successBg : palette.surface,
                          color: isDueSoon ? palette.success : palette.primary,
                          border: `1px solid ${isDueSoon ? palette.success : palette.primary}`,
                        }}
                      >
                        {remainingMs !== null ? (isDueSoon ? "Starting soon" : `in ${formatCountdown(remainingMs)}`) : "—"}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 text-[10px]" style={{ color: palette.textSubtle }}>
                      <span>
                        {autoPickStatus.autoPickLastRunAt
                          ? `Last run: ${formatRunClock(autoPickStatus.autoPickLastRunAt)}`
                          : "First run hasn't executed yet"}
                      </span>
                      {isDueSoon && <span>Scheduler checks every 1m</span>}
                    </div>
                  </>
                )}
              </div>
            );
          })()}
        </div>
        </div>
      </div>

      {/* 2x2 Summary KPIs */}
      <div className="grid grid-cols-2 gap-2">
        <div
          className="rounded-[14px] border p-3 min-w-0"
          style={{ backgroundColor: palette.surface, borderColor: palette.border }}
        >
          <div className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider" style={{ color: palette.textSubtle }}>
            <span className="truncate">Active Positions</span>
            <InfoTip
              title="Active Positions"
              description="Combined open positions and unfilled pending Limit orders across Spot and Futures."
              palette={palette}
            />
          </div>
          <div className="text-[20px] font-extrabold mt-1" style={{ color: palette.text }}>
            {activePositions.length}
          </div>
          <div className="text-[9px] mt-0.5 truncate" style={{ color: palette.textSubtle }}>
            {activePositions.filter((p) => p.status === "open").length} open ·{" "}
            {activePositions.filter((p) => p.status === "pending").length} pending
          </div>
        </div>

        <div
          className="rounded-[14px] border p-3 min-w-0"
          style={{ backgroundColor: palette.surface, borderColor: palette.border }}
        >
          <div className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider" style={{ color: palette.textSubtle }}>
            <span className="truncate">{livePnl?.ok ? "Net PnL (Binance)" : "Net PnL"}</span>
            <InfoTip
              title="Net PnL (30d + Live uPnL)"
              description="Combines live unrealized PnL of open positions plus 30-day realized Binance PnL (excluding trades marked 'Exclude from PnL' or prior to your Reset PnL baseline)."
              palette={palette}
            />
          </div>
          <div
            className="text-[20px] font-extrabold mt-1 font-mono truncate"
            style={{ color: totalPnl >= 0 ? palette.success : palette.danger }}
          >
            {totalPnl >= 0 ? "+" : ""}
            {totalPnl.toFixed(2)}
          </div>
          {livePnl?.ok && livePnl.realized && (
            <div className="text-[9px] mt-0.5 truncate" style={{ color: palette.textSubtle }}>
              24h {livePnl.realized.today24h >= 0 ? "+" : ""}
              {livePnl.realized.today24h.toFixed(2)} · uPnL {(livePnl.unrealizedPnl ?? 0) >= 0 ? "+" : ""}
              {(livePnl.unrealizedPnl ?? 0).toFixed(2)}
              {typeof livePnl.excludedLossTotal === "number" && livePnl.excludedLossTotal < 0
                ? " · loss excl."
                : ""}
            </div>
          )}
        </div>

        <div
          className="rounded-[14px] border p-3 min-w-0"
          style={{ backgroundColor: palette.surface, borderColor: palette.border }}
        >
          <div className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider" style={{ color: palette.textSubtle }}>
            <span className="truncate">Decisions</span>
            <InfoTip
              title="Agent Decisions"
              description="Total recent decision traces recorded across your analyses. Inspect HOLD/skipped runs and full prompts in the Agents tab."
              palette={palette}
            />
          </div>
          <div className="text-[20px] font-extrabold mt-1" style={{ color: palette.text }}>
            {decisions.length}
          </div>
        </div>

        <div
          className="rounded-[14px] border p-3 min-w-0"
          style={{ backgroundColor: palette.surface, borderColor: palette.border }}
        >
          <div className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider" style={{ color: palette.textSubtle }}>
            <span className="truncate">Total Avail.</span>
            <InfoTip
              title="Total Available USDT"
              description="Combined free/available USDT across Spot and Futures wallets ready for new Limit/Market entries."
              palette={palette}
            />
          </div>
          <div className="text-[20px] font-extrabold mt-1 font-mono truncate" style={{ color: palette.text }}>
            {balances?.totalAvailable != null ? balances.totalAvailable.toFixed(2) : "—"}
          </div>
        </div>
      </div>

      {/* Live Binance Balances */}
      <div
        className="rounded-[18px] border p-3.5 space-y-2.5"
        style={{ backgroundColor: palette.surface, borderColor: palette.border }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <h2 className="text-[16px] font-extrabold" style={{ color: palette.text }}>
                Binance Balance (USDT)
              </h2>
              <InfoTip
                title="Binance Balance & PnL Breakdown"
                description="Live Spot + USD-M Futures wallet balances, open unrealized PnL (uPnL), 7d/30d realized PnL, and fees/funding."
                palette={palette}
                size="md"
              />
            </div>
            {balances?.binanceMode && (
              <div className="text-[11px]" style={{ color: palette.textSubtle }}>
                {balances.binanceMode} · {balances.testnet ? "Testnet" : "Mainnet"}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => onRefresh({ silent: true, forceBalances: true })}
            className="shrink-0 flex items-center gap-1 rounded-[9px] border px-2.5 py-1.5 text-[11px] font-semibold transition active:scale-95"
            style={{
              backgroundColor: palette.surfaceAlt,
              borderColor: palette.border,
              color: palette.text,
            }}
          >
            <RefreshCw className={`w-3 h-3 ${refreshing ? "animate-spin" : ""}`} />
            Refresh
          </button>
          <button type="button" onClick={() => toggleCard("balance")} aria-expanded={!collapsedCards.balance} aria-label="Toggle Binance Balance" className="shrink-0 p-1 rounded-lg transition active:scale-95" style={{ color: palette.textSubtle }}><ChevronDown className={`w-4 h-4 transition-transform ${collapsedCards.balance ? "" : "rotate-180"}`} /></button>
        </div>
        <div className={collapsedCards.balance ? "hidden" : "space-y-2.5"}>
        <div className="grid grid-cols-2 gap-2">
          <div
            className="rounded-xl border p-2.5 min-w-0"
            style={{ backgroundColor: palette.surfaceAlt, borderColor: palette.border }}
          >
            <div className="text-[9px] font-bold uppercase tracking-wider" style={{ color: palette.textSubtle }}>
              Spot
            </div>
            <div className="text-[13px] font-bold font-mono mt-0.5 truncate" style={{ color: palette.text }}>
              {fmtUsdt(balances?.spot?.available)}
            </div>
            <div
              className="text-[10px] mt-0.5 truncate"
              style={{ color: balances?.spotError ? palette.danger : palette.textSubtle }}
            >
              {balances?.spot
                ? `Total ${balances.spot.total.toFixed(2)} · Lock ${balances.spot.locked.toFixed(2)}`
                : balances?.spotError ?? "—"}
            </div>
          </div>

          <div
            className="rounded-xl border p-2.5 min-w-0"
            style={{ backgroundColor: palette.surfaceAlt, borderColor: palette.border }}
          >
            <div className="text-[9px] font-bold uppercase tracking-wider" style={{ color: palette.textSubtle }}>
              Futures
            </div>
            <div className="text-[13px] font-bold font-mono mt-0.5 truncate" style={{ color: palette.text }}>
              {fmtUsdt(balances?.futures?.available)}
            </div>
            <div
              className="text-[10px] mt-0.5 truncate"
              style={{ color: balances?.futuresError ? palette.danger : palette.textSubtle }}
            >
              {balances?.futures
                ? `Wallet ${balances.futures.walletBalance.toFixed(2)} · uPnL ${balances.futures.unrealizedPnl >= 0 ? "+" : ""}${balances.futures.unrealizedPnl.toFixed(2)}`
                : balances?.futuresError ?? "—"}
            </div>
          </div>
        </div>

        <div
          className="rounded-xl border p-3"
          style={{ backgroundColor: palette.surfaceAccent, borderColor: palette.border }}
        >
          <div className="text-[9px] font-bold uppercase tracking-wider" style={{ color: palette.textSubtle }}>
            Total Available (Spot + Futures)
          </div>
          <div className="text-[19px] font-extrabold font-mono mt-0.5" style={{ color: palette.text }}>
            {fmtUsdt(balances?.totalAvailable)}
          </div>
          <div className="text-[11px] mt-0.5" style={{ color: palette.textMuted }}>
            Total Balance: {fmtUsdt(balances?.totalBalance)}
          </div>
        </div>

        {livePnl?.ok && livePnl.realized && (
          <div className="border-t pt-2.5 space-y-2" style={{ borderColor: palette.border }}>
            <div className="flex items-center justify-between">
              <span className="text-[9px] font-bold uppercase tracking-wider" style={{ color: palette.textSubtle }}>
                Live Binance PnL
              </span>
              <span className="text-[10px] font-bold" style={{ color: palette.success }}>
                {livePnl.source === "binance" ? "Binance Live" : livePnl.source === "binance+db" ? "Binance + DB" : "DB"}
              </span>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              <div
                className="rounded-xl border p-2 min-w-0"
                style={{ backgroundColor: palette.surfaceAlt, borderColor: palette.border }}
              >
                <div className="text-[9px] font-bold uppercase" style={{ color: palette.textSubtle }}>
                  Open uPnL
                </div>
                <div
                  className="text-[12px] font-extrabold font-mono mt-0.5 truncate"
                  style={{ color: (livePnl.unrealizedPnl ?? 0) >= 0 ? palette.success : palette.danger }}
                >
                  {(livePnl.unrealizedPnl ?? 0) >= 0 ? "+" : ""}
                  {(livePnl.unrealizedPnl ?? 0).toFixed(2)}
                </div>
              </div>
              <div
                className="rounded-xl border p-2 min-w-0"
                style={{ backgroundColor: palette.surfaceAlt, borderColor: palette.border }}
              >
                <div className="text-[9px] font-bold uppercase" style={{ color: palette.textSubtle }}>
                  7d Realized
                </div>
                <div
                  className="text-[12px] font-extrabold font-mono mt-0.5 truncate"
                  style={{ color: livePnl.realized.days7 >= 0 ? palette.success : palette.danger }}
                >
                  {livePnl.realized.days7 >= 0 ? "+" : ""}
                  {livePnl.realized.days7.toFixed(2)}
                </div>
              </div>
              <div
                className="rounded-xl border p-2 min-w-0"
                style={{ backgroundColor: palette.surfaceAlt, borderColor: palette.border }}
              >
                <div className="text-[9px] font-bold uppercase" style={{ color: palette.textSubtle }}>
                  30d Realized
                </div>
                <div
                  className="text-[12px] font-extrabold font-mono mt-0.5 truncate"
                  style={{ color: livePnl.realized.days30 >= 0 ? palette.success : palette.danger }}
                >
                  {livePnl.realized.days30 >= 0 ? "+" : ""}
                  {livePnl.realized.days30.toFixed(2)}
                </div>
              </div>
            </div>
            <div className="text-[10px]" style={{ color: palette.textSubtle }}>
              Fees+Funding (30d):{" "}
              {(
                livePnl.realized.futures.fees30d +
                livePnl.realized.futures.funding30d +
                livePnl.realized.spot.fees30d
              ).toFixed(2)}{" "}
              USDT
            </div>
          </div>
        )}
        </div>
      </div>

      {/* Recent Decisions */}
      <div
        className="rounded-[18px] border p-3.5 space-y-2.5"
        style={{ backgroundColor: palette.surface, borderColor: palette.border }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <h2 className="text-[16px] font-extrabold truncate" style={{ color: palette.text }}>
              Recent Decisions
            </h2>
            <InfoTip
              title="Recent Decisions"
              description="Shows in-flight agent pipelines and executed active trades. Tap any step pill (Coin Analyser, TA, Sentiment, Super, Exec) to inspect reasoning & prompts. Closed trades move to History."
              palette={palette}
              size="md"
            />
            {hasRunningRuns ? (
              <span
                className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold shrink-0"
                style={{ backgroundColor: palette.surfaceAccent, color: palette.primary }}
              >
                <Loader2 className="w-2.5 h-2.5 animate-spin" /> Running
              </span>
            ) : (
              <span
                className="rounded-full px-2 py-0.5 text-[10px] font-bold shrink-0"
                style={{ backgroundColor: palette.successBg, color: palette.success }}
              >
                ● Live
              </span>
            )}
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={confirmClearDecisions}
              className="text-[12px] font-semibold"
              style={{ color: palette.danger }}
            >
              Clear All
            </button>
            <button type="button" onClick={() => toggleCard("decisions")} aria-expanded={!collapsedCards.decisions} aria-label="Toggle Recent Decisions" className="shrink-0 p-1 rounded-lg transition active:scale-95" style={{ color: palette.textSubtle }}><ChevronDown className={`w-4 h-4 transition-transform ${collapsedCards.decisions ? "" : "rotate-180"}`} /></button>
          </div>
        </div>
        <div className={collapsedCards.decisions ? "hidden" : "space-y-2.5"}>
        {visibleRuns.length === 0 ? (
          <p className="text-[13px] text-center py-4" style={{ color: palette.textSubtle }}>
            No executed orders yet. Check Agents tab to inspect HOLD / skipped runs.
          </p>
        ) : (
          <div className="space-y-2.5">
            {visibleRuns.map((run) => {
              const flowAgents: string[] = [
                ...(run.isAuto || run.steps.scanner ? ["scanner"] : []),
                "ta",
                "sentiment",
                "super",
                ...(run.steps.execution || run.awaitingExecution ? ["execution"] : []),
              ];
              const superStep = run.steps.super;
              return (
                <div
                  key={run.key}
                  className="rounded-xl border p-3"
                  style={{
                    backgroundColor: run.hasError
                      ? palette.dangerBg
                      : run.isRunning
                        ? palette.surfaceAccent
                        : palette.surfaceAlt,
                    borderColor: palette.border,
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      {run.isRunning && (
                        <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" style={{ color: palette.primary }} />
                      )}
                      <span className="text-[14px] font-extrabold truncate" style={{ color: palette.text }}>
                        {run.symbol}
                      </span>
                      {run.isAuto && (
                        <span
                          className="text-[9px] font-extrabold px-1.5 py-0.5 rounded-md shrink-0"
                          style={{ backgroundColor: palette.surfaceAccent, color: palette.primary }}
                        >
                          AUTO
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-[11px]" style={{ color: palette.textSubtle }}>
                        {new Date(run.latestAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                      </span>
                      {!run.isRunning && (
                        <button
                          type="button"
                          disabled={removingRunKey === run.key}
                          onClick={() => void removeDecisionRun(run)}
                          aria-label={`Remove ${run.symbol} decision run`}
                          title="Remove this run"
                          className="p-1 rounded-md transition active:scale-90 disabled:opacity-50"
                          style={{ color: palette.danger, backgroundColor: palette.dangerBg }}
                        >
                          {removingRunKey === run.key ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="w-3.5 h-3.5" />
                          )}
                        </button>
                      )}
                    </div>
                  </div>

                  {run.models.length > 0 && (
                    <div className="text-[10px] mt-0.5 truncate" style={{ color: palette.textSubtle }}>
                      model: {run.models.join(" → ")}
                    </div>
                  )}

                  <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar mt-2 pb-0.5">
                    {flowAgents.map((agentKey, idx) => {
                      const step = run.steps[agentKey];
                      const errFlag = step ? isDecisionError(step) : false;
                      return (
                        <div key={agentKey} className="flex items-center gap-1.5 shrink-0">
                          {idx > 0 && (
                            <span className="text-[11px]" style={{ color: palette.textSubtle }}>
                              →
                            </span>
                          )}
                          {step ? (
                            <button
                              type="button"
                              onClick={() => {
                                setShowPrompt(false);
                                setSelectedStep(step);
                              }}
                              className="rounded-lg border px-2 py-1 text-left transition active:scale-95"
                              style={{
                                backgroundColor: errFlag ? palette.dangerBg : palette.surface,
                                borderColor: errFlag ? palette.danger : palette.border,
                              }}
                            >
                              <div className="text-[9px] font-bold" style={{ color: palette.textSubtle }}>
                                {AGENT_LABELS[agentKey] ?? agentKey}
                              </div>
                              <div className="flex items-center gap-1">
                                <span
                                  className="text-[11px] font-extrabold"
                                  style={{
                                    color: agentKey === "scanner" ? palette.primary : sideColor(step.side),
                                  }}
                                >
                                  {agentKey === "scanner" ? step.symbol : step.side}
                                </span>
                                <span className="text-[10px]" style={{ color: palette.textMuted }}>
                                  {step.confidence.toFixed(2)}
                                </span>
                              </div>
                            </button>
                          ) : run.isRunning ? (
                            <div
                              className="rounded-lg border px-2 py-1.5 flex items-center gap-1"
                              style={{ backgroundColor: palette.surfaceAccent, borderColor: palette.primary }}
                            >
                              <Loader2 className="w-3 h-3 animate-spin" style={{ color: palette.primary }} />
                              <span className="text-[10px] font-bold" style={{ color: palette.primary }}>
                                {AGENT_LABELS[agentKey] ?? agentKey}
                              </span>
                            </div>
                          ) : (
                            <div
                              className="rounded-lg border px-2 py-1.5 text-[10px]"
                              style={{
                                backgroundColor: palette.surface,
                                borderColor: palette.border,
                                color: palette.textSubtle,
                              }}
                            >
                              {AGENT_LABELS[agentKey] ?? agentKey}: —
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {superStep && (
                    <div className="flex items-center justify-between mt-2 text-[11px]">
                      <span style={{ color: palette.textMuted }}>
                        Final:{" "}
                        <strong style={{ color: sideColor(superStep.side) }}>
                          {superStep.side} ({superStep.confidence.toFixed(2)})
                        </strong>
                        {run.executed ? " ✅" : ""}
                      </span>
                      <span className="text-[10px] font-semibold" style={{ color: palette.primary }}>
                        Tap pill for details
                      </span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
        </div>
      </div>

      {/* Active Positions (Open & Pending Limit Entries Only — closed trades live in History) */}
      <div
        className="rounded-[18px] border p-3.5 space-y-2.5"
        style={{ backgroundColor: palette.surface, borderColor: palette.border }}
      >
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="flex items-center gap-1.5">
              <h2 className="text-[16px] font-extrabold" style={{ color: palette.text }}>
                Active Positions
              </h2>
              <InfoTip
                title="Active Positions & Check Status"
                description="Live open Spot/Futures trades and pending Limit orders waiting to fill. Tap 'Check Status' anytime to immediately sync Binance fills/SL/TP/closes, or open the foldable chart to inspect Entry, SL & TP."
                palette={palette}
                size="md"
              />
            </div>
            <p className="text-[10px]" style={{ color: palette.textSubtle }}>
              Closed TP/SL trades move automatically to History tab.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void syncPositions()}
            disabled={syncingPositions}
            className="shrink-0 inline-flex items-center gap-1 rounded-[9px] border px-2.5 py-1.5 text-[11px] font-bold transition active:scale-95 disabled:opacity-60"
            style={{
              backgroundColor: palette.surfaceAlt,
              borderColor: palette.border,
              color: palette.primary,
            }}
          >
            <RefreshCw className={`w-3 h-3 ${syncingPositions ? "animate-spin" : ""}`} />
            {syncingPositions ? "Checking…" : "Check Status"}
          </button>
          <button type="button" onClick={() => toggleCard("positions")} aria-expanded={!collapsedCards.positions} aria-label="Toggle Active Positions" className="shrink-0 p-1 rounded-lg transition active:scale-95" style={{ color: palette.textSubtle }}><ChevronDown className={`w-4 h-4 transition-transform ${collapsedCards.positions ? "" : "rotate-180"}`} /></button>
        </div>
        <div className={collapsedCards.positions ? "hidden" : "space-y-2.5"}>
        {syncMsg && (
          <div
            className="rounded-xl border px-3 py-2 text-[11px] font-medium"
            style={{
              backgroundColor: syncMsg.isError ? palette.dangerBg : palette.surfaceAccent,
              borderColor: syncMsg.isError ? palette.danger : palette.primary,
              color: syncMsg.isError ? palette.danger : palette.text,
            }}
          >
            {syncMsg.text}
          </div>
        )}

        {activePositions.length === 0 ? (
          <p className="text-[13px] text-center py-4" style={{ color: palette.textSubtle }}>
            No active open or pending positions. Closed trades are in History.
          </p>
        ) : (
          <div className="space-y-2.5">
            {activePositions.map((p) => {
              const market = p.market === "FUTURES" ? "FUTURES" : "SPOT";
              const isOpen = p.status === "open";
              const isPending = p.status === "pending";
              const displayPnl = isOpen && typeof p.unrealizedPnl === "number" ? p.unrealizedPnl : p.pnl;
              const chartOpen = Boolean(expandedCharts[p.id]);
              const filledPct =
                isPending && p.filledQty && p.quantity > 0
                  ? Math.min(100, Math.round((p.filledQty / p.quantity) * 100))
                  : 0;
              return (
                <div
                  key={p.id}
                  className="rounded-xl border overflow-hidden"
                  style={{ backgroundColor: palette.surfaceAlt, borderColor: chartOpen ? palette.primary : palette.border }}
                >
                  <div className="p-3 space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-[15px] font-extrabold" style={{ color: palette.text }}>
                            {p.symbol}
                          </span>
                          <span
                            className="text-[9px] font-extrabold px-1.5 py-0.5 rounded-md"
                            style={{
                              backgroundColor: market === "FUTURES" ? palette.surfaceAccent : palette.surface,
                              color: market === "FUTURES" ? palette.primary : palette.textMuted,
                            }}
                          >
                            {market}
                            {market === "FUTURES" && p.marginType ? ` · ${p.marginType}` : ""}
                          </span>
                          <span
                            className="text-[9px] font-extrabold px-1.5 py-0.5 rounded-md"
                            style={{
                              backgroundColor: isPending ? palette.warningBg : palette.successBg,
                              color: isPending ? palette.warning : palette.success,
                            }}
                          >
                            {isPending
                              ? `PENDING LIMIT${p.exchangeOrderStatus ? ` · ${p.exchangeOrderStatus}` : ""}${filledPct > 0 ? ` (${filledPct}%)` : ""}`
                              : p.slPlaced && p.tpPlaced
                                ? "OPEN · SL/TP ✓"
                                : "OPEN · CHECKING SL/TP"}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5 mt-0.5 text-[11px]">
                          <span className="font-bold" style={{ color: sideColor(p.side) }}>
                            {p.side} {p.leverage ?? 1}x
                          </span>
                          <span style={{ color: palette.textSubtle }}>·</span>
                          <span className="font-mono" style={{ color: palette.textSubtle }}>
                            Qty {p.quantity.toFixed(4)}
                          </span>
                        </div>
                      </div>

                      <div className="text-right shrink-0">
                        <div
                          className="text-[14px] font-extrabold font-mono"
                          style={{ color: displayPnl >= 0 ? palette.success : palette.danger }}
                        >
                          {displayPnl >= 0 ? "+" : ""}
                          {displayPnl.toFixed(2)}
                        </div>
                        <div
                          className="text-[10px] font-mono"
                          style={{
                            color:
                              isOpen && typeof p.unrealizedPct === "number"
                                ? p.unrealizedPct >= 0
                                  ? palette.success
                                  : palette.danger
                                : palette.textSubtle,
                          }}
                        >
                          {isOpen && typeof p.unrealizedPct === "number"
                            ? `${p.unrealizedPct >= 0 ? "+" : ""}${p.unrealizedPct.toFixed(2)}%`
                            : "USDT"}
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                      <div
                        className="rounded-lg border px-2.5 py-1.5 min-w-0"
                        style={{ backgroundColor: palette.surface, borderColor: palette.border }}
                      >
                        <div className="text-[9px] font-bold uppercase" style={{ color: palette.textSubtle }}>
                          {isPending ? "Limit Entry" : "Entry"}
                        </div>
                        <div className="font-mono font-bold truncate" style={{ color: palette.text }}>
                          {fmtPrice(p.entryPrice)}
                        </div>
                      </div>
                      <div
                        className="rounded-lg border px-2.5 py-1.5 min-w-0"
                        style={{ backgroundColor: palette.surface, borderColor: palette.border }}
                      >
                        <div className="text-[9px] font-bold uppercase" style={{ color: palette.textSubtle }}>
                          Mark
                        </div>
                        <div className="font-mono font-bold truncate" style={{ color: palette.text }}>
                          {fmtPrice(p.markPrice)}
                        </div>
                      </div>
                      <div
                        className="rounded-lg border px-2.5 py-1.5 min-w-0"
                        style={{ backgroundColor: palette.dangerBg, borderColor: palette.border }}
                      >
                        <div className="flex items-center justify-between text-[9px] font-bold uppercase" style={{ color: palette.danger }}>
                          <span>SL</span>
                          {isPending && p.slPrice !== null ? (
                            <span style={{ color: palette.textSubtle }}>on fill</span>
                          ) : isOpen && p.slPrice !== null ? (
                            <span style={{ color: p.slPlaced ? palette.success : palette.warning }}>
                              {p.slPlaced ? "✓" : "⚠"}
                            </span>
                          ) : null}
                        </div>
                        <div className="font-mono font-bold truncate" style={{ color: palette.text }}>
                          {fmtPrice(p.slPrice)}
                        </div>
                      </div>
                      <div
                        className="rounded-lg border px-2.5 py-1.5 min-w-0"
                        style={{ backgroundColor: palette.successBg, borderColor: palette.border }}
                      >
                        <div className="flex items-center justify-between text-[9px] font-bold uppercase" style={{ color: palette.success }}>
                          <span>TP</span>
                          {isPending && p.tpPrice !== null ? (
                            <span style={{ color: palette.textSubtle }}>on fill</span>
                          ) : isOpen && p.tpPrice !== null ? (
                            <span style={{ color: p.tpPlaced ? palette.success : palette.warning }}>
                              {p.tpPlaced ? "✓" : "⚠"}
                            </span>
                          ) : null}
                        </div>
                        <div className="font-mono font-bold truncate" style={{ color: palette.text }}>
                          {fmtPrice(p.tpPrice)}
                        </div>
                      </div>
                    </div>

                    {p.protectionError && (
                      <div
                        className="text-[10px] rounded-lg px-2.5 py-1.5 leading-snug"
                        style={{ backgroundColor: palette.warningBg, color: palette.warning }}
                      >
                        Protection note: {p.protectionError}
                      </div>
                    )}

                    <div className="flex items-center justify-between gap-2 text-[10px]" style={{ color: palette.textSubtle }}>
                      <span>Opened {new Date(p.openedAt).toLocaleString()}</span>
                      <span className="shrink-0 font-medium" style={{ color: palette.textMuted }}>
                        Auto-detects Binance close (30s)
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={() => openSlTpModal(p)}
                      className="w-full flex items-center justify-center gap-1.5 rounded-xl border py-2 text-[12px] font-bold transition active:scale-[0.99]"
                      style={{
                        backgroundColor: palette.surfaceAccent,
                        borderColor: palette.primary,
                        color: palette.primary,
                      }}
                    >
                      <span>
                        {p.slPrice === null && p.tpPrice === null ? "Add TP / SL" : "Edit TP / SL"}
                      </span>
                    </button>

                    <button
                      type="button"
                      disabled={manualCloseBusy && manualCloseTarget?.id === p.id}
                      onClick={() => openManualCloseModal(p)}
                      className="w-full flex items-center justify-center gap-1.5 rounded-xl border py-2 text-[12px] font-bold transition active:scale-[0.99] disabled:opacity-60"
                      style={{
                        backgroundColor: isPending ? palette.warningBg : palette.dangerBg,
                        borderColor: isPending ? palette.warning : palette.danger,
                        color: isPending ? palette.warning : palette.danger,
                      }}
                    >
                      <X className="w-4 h-4" />
                      <span>{isPending ? "Cancel Limit Order (Override)" : "Manual Override Close"}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => toggleChart(p.id)}
                      aria-expanded={chartOpen}
                      className="w-full flex items-center justify-center gap-1.5 rounded-xl border py-2 text-[12px] font-bold transition active:scale-[0.99]"
                      style={{
                        backgroundColor: chartOpen ? palette.primary : palette.surface,
                        borderColor: chartOpen ? palette.primary : palette.border,
                        color: chartOpen ? "#ffffff" : palette.text,
                      }}
                    >
                      <CandlestickChart className="w-4 h-4" />
                      <span>{chartOpen ? "Hide Chart" : "View Chart (Entry / TP / SL)"}</span>
                      {chartOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                    </button>
                  </div>

                  {chartOpen && <PositionChart position={p} testnet={chartTestnet} />}
                </div>
              );
            })}
          </div>
        )}
        </div>
      </div>

      {/* Interval Reports */}
      <div
        className="rounded-[18px] border p-3.5 space-y-2.5"
        style={{ backgroundColor: palette.surface, borderColor: palette.border }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <h2 className="text-[16px] font-extrabold" style={{ color: palette.text }}>
              Interval Reports
            </h2>
            <InfoTip
              title="Interval Reports"
              description="Periodic 4-hour portfolio snapshots tracking wallet balance, 4h PnL change, and open position count."
              palette={palette}
              size="md"
            />
          </div>
          <button type="button" onClick={() => toggleCard("reports")} aria-expanded={!collapsedCards.reports} aria-label="Toggle Interval Reports" className="shrink-0 p-1 rounded-lg transition active:scale-95" style={{ color: palette.textSubtle }}><ChevronDown className={`w-4 h-4 transition-transform ${collapsedCards.reports ? "" : "rotate-180"}`} /></button>
        </div>
        <div className={collapsedCards.reports ? "hidden" : "space-y-2"}>
        {reports.length === 0 ? (
          <p className="text-[13px] text-center py-4" style={{ color: palette.textSubtle }}>
            No reports yet
          </p>
        ) : (
          <div className="space-y-2">
            {reports.slice(0, 10).map((r) => (
              <div
                key={r.id}
                className="rounded-xl border p-3"
                style={{ backgroundColor: palette.surfaceAlt, borderColor: palette.border }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13px] font-bold font-mono" style={{ color: palette.text }}>
                    {r.balance.toFixed(2)} USDT
                  </span>
                  <span
                    className="text-[13px] font-bold font-mono"
                    style={{ color: r.pnl4h >= 0 ? palette.success : palette.danger }}
                  >
                    {r.pnl4h >= 0 ? "+" : ""}
                    {r.pnl4h.toFixed(2)} PnL
                  </span>
                </div>
                <div className="text-[11px] mt-1 truncate" style={{ color: palette.textSubtle }}>
                  Open {r.openPositions} · {new Date(r.createdAt).toLocaleString()}
                </div>
              </div>
            ))}
          </div>
        )}
        </div>
      </div>

      {/* Coin Picker Bottom Sheet Modal */}
      {symbolModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 backdrop-blur-sm p-3"
          onClick={() => setSymbolModalOpen(false)}
        >
          <div
            className="w-full max-w-[520px] rounded-[22px] border p-4 space-y-3 max-h-[82dvh] flex flex-col"
            style={{ backgroundColor: palette.surface, borderColor: palette.border }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-[16px] font-extrabold" style={{ color: palette.text }}>
                Select USDT Pair
              </h3>
              <button
                type="button"
                onClick={() => setSymbolModalOpen(false)}
                className="text-[13px] font-bold"
                style={{ color: palette.primary }}
              >
                Close
              </button>
            </div>
            <div className="relative">
              <Search
                className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2"
                style={{ color: palette.textSubtle }}
              />
              <input
                type="text"
                value={symbolQuery}
                onChange={(e) => setSymbolQuery(e.target.value)}
                placeholder="Search e.g. SOL, BTC, ETH…"
                autoCapitalize="characters"
                className="w-full rounded-xl border pl-9 pr-3 py-2.5 text-[14px] outline-none"
                style={{
                  backgroundColor: palette.inputBg,
                  borderColor: palette.border,
                  color: palette.text,
                }}
              />
            </div>
            <div className="overflow-y-auto flex-1 divide-y" style={{ borderColor: palette.border }}>
              {filteredSymbols.map((item) => {
                const selected = item === selectedSymbol;
                return (
                  <button
                    key={item}
                    type="button"
                    onClick={() => {
                      setSelectedSymbol(item);
                      setSymbolModalOpen(false);
                      setSymbolQuery("");
                    }}
                    className="w-full flex items-center justify-between px-3 py-3 text-left text-[14px] transition"
                    style={{
                      backgroundColor: selected ? palette.surfaceAccent : "transparent",
                      color: palette.text,
                      fontWeight: selected ? 800 : 500,
                      borderColor: palette.border,
                    }}
                  >
                    <span>{item}</span>
                    {selected && <span style={{ color: palette.primary }}>✓</span>}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Agent Step Detail Bottom Sheet Modal */}
      {selectedStep && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 backdrop-blur-sm p-3"
          onClick={() => setSelectedStep(null)}
        >
          <div
            className="w-full max-w-[520px] rounded-[22px] border p-4 space-y-2.5 max-h-[82dvh] overflow-y-auto"
            style={{ backgroundColor: palette.surface, borderColor: palette.border }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-[16px] font-extrabold" style={{ color: palette.text }}>
                  {AGENT_LABELS[selectedStep.agent] ?? selectedStep.agent}
                </h3>
                <span
                  className="text-[13px] font-extrabold"
                  style={{
                    color: selectedStep.agent === "scanner" ? palette.primary : sideColor(selectedStep.side),
                  }}
                >
                  {selectedStep.agent === "scanner" ? `PICK ${selectedStep.symbol}` : selectedStep.side}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setSelectedStep(null)}
                className="p-1 rounded-lg"
                style={{ color: palette.textSubtle }}
                aria-label="Close details"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex flex-wrap gap-1.5 text-[11px]">
              <span
                className="px-2 py-0.5 rounded-md font-semibold"
                style={{ backgroundColor: palette.surfaceAccent, color: palette.primary }}
              >
                {selectedStep.model ?? "non-LLM"}
              </span>
              <span
                className="px-2 py-0.5 rounded-md font-semibold"
                style={{ backgroundColor: palette.surfaceAlt, color: palette.textMuted }}
              >
                Conf {selectedStep.confidence.toFixed(2)}
              </span>
              {selectedStep.latencyMs != null && (
                <span
                  className="px-2 py-0.5 rounded-md font-semibold"
                  style={{ backgroundColor: palette.surfaceAlt, color: palette.textMuted }}
                >
                  {selectedStep.latencyMs}ms
                </span>
              )}
              {selectedStep.totalTokens != null && (
                <span
                  className="px-2 py-0.5 rounded-md font-semibold"
                  style={{ backgroundColor: palette.surfaceAlt, color: palette.textMuted }}
                >
                  {fmtTokens(selectedStep.totalTokens)} tok
                </span>
              )}
              {selectedStep.costUsd != null && (
                <span
                  className="px-2 py-0.5 rounded-md font-semibold"
                  style={{ backgroundColor: palette.successBg, color: palette.success }}
                >
                  {fmtCost(selectedStep.costUsd)}
                </span>
              )}
            </div>

            <div
              className="rounded-xl border p-3 text-[12px] leading-relaxed whitespace-pre-wrap break-words"
              style={{
                backgroundColor: palette.surfaceAlt,
                borderColor: palette.border,
                color: palette.text,
              }}
            >
              {selectedStep.reasoning}
            </div>

            {selectedStep.prompt && (
              <div>
                <button
                  type="button"
                  onClick={() => setShowPrompt((prev) => !prev)}
                  className="text-[12px] font-bold"
                  style={{ color: palette.primary }}
                >
                  {showPrompt ? "Hide Prompt Sent" : "View Prompt Sent"}
                </button>
                {showPrompt && (
                  <pre
                    className="mt-1.5 rounded-xl border p-3 text-[11px] leading-relaxed whitespace-pre-wrap break-words font-mono max-h-60 overflow-y-auto"
                    style={{
                      backgroundColor: palette.inputBg,
                      borderColor: palette.border,
                      color: palette.textMuted,
                    }}
                  >
                    {selectedStep.prompt}
                  </pre>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {manualCloseTarget && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-3"
          style={{ backgroundColor: "rgba(0,0,0,0.65)" }}
          onClick={() => {
            if (!manualCloseBusy) setManualCloseTarget(null);
          }}
        >
          <div
            className="w-full max-w-md rounded-2xl border p-4 space-y-3"
            style={{ backgroundColor: palette.surface, borderColor: palette.border }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-[16px] font-extrabold" style={{ color: palette.text }}>
                  {manualCloseTarget.status === "pending"
                    ? `Cancel ${manualCloseTarget.symbol} Limit Order`
                    : `Manual Override Close · ${manualCloseTarget.symbol}`}
                </h3>
                <p className="text-[12px] mt-0.5" style={{ color: palette.textMuted }}>
                  {manualCloseTarget.status === "pending"
                    ? "Cancels the pending LIMIT order on Binance and logs MANUAL_CANCEL."
                    : "Cancels Binance SL/TP orders and executes an immediate MARKET close. Tracked in History, Decision Inspector & Push Alerts."}
                </p>
              </div>
              <button
                type="button"
                disabled={manualCloseBusy}
                onClick={() => setManualCloseTarget(null)}
                className="p-1 rounded-lg"
                style={{ color: palette.textMuted }}
                aria-label="Close modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2 text-[11px]">
              <div
                className="rounded-xl border p-2"
                style={{ backgroundColor: palette.surfaceAlt, borderColor: palette.border }}
              >
                <div className="text-[9px] font-bold uppercase" style={{ color: palette.textSubtle }}>
                  Market / Side
                </div>
                <div className="font-bold mt-0.5" style={{ color: palette.text }}>
                  {(manualCloseTarget.market ?? "SPOT")} · {manualCloseTarget.side}
                </div>
              </div>
              <div
                className="rounded-xl border p-2"
                style={{ backgroundColor: palette.surfaceAlt, borderColor: palette.border }}
              >
                <div className="text-[9px] font-bold uppercase" style={{ color: palette.textSubtle }}>
                  Entry
                </div>
                <div className="font-mono font-bold mt-0.5" style={{ color: palette.text }}>
                  {fmtPrice(manualCloseTarget.entryPrice)}
                </div>
              </div>
              <div
                className="rounded-xl border p-2"
                style={{ backgroundColor: palette.surfaceAlt, borderColor: palette.border }}
              >
                <div className="text-[9px] font-bold uppercase" style={{ color: palette.textSubtle }}>
                  {manualCloseTarget.status === "pending" ? "Qty" : "Mark / PnL"}
                </div>
                <div className="font-mono font-bold mt-0.5" style={{ color: palette.text }}>
                  {manualCloseTarget.status === "pending"
                    ? manualCloseTarget.quantity.toFixed(4)
                    : `${fmtPrice(manualCloseTarget.markPrice)}`}
                </div>
              </div>
            </div>

            <div>
              <label
                htmlFor="manual-close-reason"
                className="block text-[11px] font-bold mb-1"
                style={{ color: palette.textMuted }}
              >
                Reason / Note (optional, tracked in audit log)
              </label>
              <input
                id="manual-close-reason"
                type="text"
                maxLength={240}
                value={manualCloseNote}
                onChange={(e) => setManualCloseNote(e.target.value)}
                placeholder={
                  manualCloseTarget.status === "pending"
                    ? "e.g. Setup invalidated before fill"
                    : "e.g. Taking profit early before FOMC"
                }
                disabled={manualCloseBusy}
                className="w-full rounded-xl border px-3 py-2 text-[13px] outline-none"
                style={{
                  backgroundColor: palette.inputBg,
                  borderColor: palette.border,
                  color: palette.text,
                }}
              />
            </div>

            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                disabled={manualCloseBusy}
                onClick={() => setManualCloseTarget(null)}
                className="flex-1 rounded-xl border py-2.5 text-[13px] font-bold"
                style={{
                  backgroundColor: palette.surfaceAlt,
                  borderColor: palette.border,
                  color: palette.text,
                }}
              >
                Keep Entry
              </button>
              <button
                type="button"
                disabled={manualCloseBusy}
                onClick={() => void submitManualClose()}
                className="flex-1 flex items-center justify-center gap-1.5 rounded-xl py-2.5 text-[13px] font-extrabold text-white disabled:opacity-60"
                style={{
                  backgroundColor:
                    manualCloseTarget.status === "pending" ? palette.warning : palette.danger,
                }}
              >
                {manualCloseBusy && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>
                  {manualCloseTarget.status === "pending" ? "Confirm Cancel" : "Confirm Close"}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {slTpTarget && (
        <div
          className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-black/65 backdrop-blur-sm p-3.5"
          onClick={() => {
            if (!slTpBusy) setSlTpTarget(null);
          }}
        >
          <div
            className="w-full max-w-[440px] rounded-[22px] border p-4 space-y-3 shadow-2xl"
            style={{ backgroundColor: palette.surface, borderColor: palette.border }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h3 className="text-[15px] font-extrabold truncate" style={{ color: palette.text }}>
                  {slTpTarget.slPrice === null && slTpTarget.tpPrice === null ? "Add" : "Edit"} TP / SL · {slTpTarget.symbol}
                </h3>
                <div className="text-[11px]" style={{ color: palette.textSubtle }}>
                  {slTpTarget.market} {slTpTarget.side} · {slTpTarget.status === "pending" ? "Pending Limit" : "Open"} · Entry {fmtPrice(slTpTarget.entryPrice)}
                  {slTpTarget.markPrice ? ` · Mark ${fmtPrice(slTpTarget.markPrice)}` : ""}
                </div>
              </div>
              <button
                type="button"
                disabled={slTpBusy}
                onClick={() => setSlTpTarget(null)}
                className="p-1 rounded-lg"
                style={{ color: palette.textSubtle }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div
              className="rounded-xl px-3 py-2 text-[11px] leading-snug"
              style={{
                backgroundColor: slTpTarget.status === "pending" ? palette.surfaceAccent : palette.warningBg,
                color: slTpTarget.status === "pending" ? palette.primary : palette.warning,
              }}
            >
              {slTpTarget.status === "pending"
                ? "This LIMIT order is still waiting to fill. Binance rejects reduce-only TP/SL before fill, so your levels are saved now and placed automatically once it fills."
                : "Saving will cancel existing open protection orders on Binance for this symbol and immediately place your new SL/TP orders."}
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div className="space-y-1">
                <label className="block text-[10px] font-bold uppercase tracking-wider" style={{ color: palette.danger }}>
                  Stop Loss (SL)
                </label>
                <input
                  type="number"
                  step="any"
                  inputMode="decimal"
                  value={slInput}
                  onChange={(e) => setSlInput(e.target.value)}
                  placeholder="Blank to clear"
                  className="w-full rounded-[10px] border px-3 py-2.5 text-[13px] font-mono outline-none"
                  style={{ backgroundColor: palette.inputBg, borderColor: palette.border, color: palette.text }}
                />
                <div className="flex gap-1">
                  {[2, 3].map((pct) => {
                    const entry = Number(slTpTarget.entryPrice);
                    if (!Number.isFinite(entry) || entry <= 0) return null;
                    const price = slTpTarget.side === "SHORT" ? entry * (1 + pct / 100) : entry * (1 - pct / 100);
                    return (
                      <button
                        key={pct}
                        type="button"
                        onClick={() => setSlInput(price.toFixed(entry < 1 ? 5 : entry < 20 ? 4 : 2))}
                        className="flex-1 rounded-md border py-1 text-[10px] font-bold"
                        style={{ backgroundColor: palette.dangerBg, borderColor: palette.border, color: palette.danger }}
                      >
                        {slTpTarget.side === "SHORT" ? `+${pct}%` : `-${pct}%`}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1">
                <label className="block text-[10px] font-bold uppercase tracking-wider" style={{ color: palette.success }}>
                  Take Profit (TP)
                </label>
                <input
                  type="number"
                  step="any"
                  inputMode="decimal"
                  value={tpInput}
                  onChange={(e) => setTpInput(e.target.value)}
                  placeholder="Blank to clear"
                  className="w-full rounded-[10px] border px-3 py-2.5 text-[13px] font-mono outline-none"
                  style={{ backgroundColor: palette.inputBg, borderColor: palette.border, color: palette.text }}
                />
                <div className="flex gap-1">
                  {[4, 6].map((pct) => {
                    const entry = Number(slTpTarget.entryPrice);
                    if (!Number.isFinite(entry) || entry <= 0) return null;
                    const price = slTpTarget.side === "SHORT" ? entry * (1 - pct / 100) : entry * (1 + pct / 100);
                    return (
                      <button
                        key={pct}
                        type="button"
                        onClick={() => setTpInput(price.toFixed(entry < 1 ? 5 : entry < 20 ? 4 : 2))}
                        className="flex-1 rounded-md border py-1 text-[10px] font-bold"
                        style={{ backgroundColor: palette.successBg, borderColor: palette.border, color: palette.success }}
                      >
                        {slTpTarget.side === "SHORT" ? `-${pct}%` : `+${pct}%`}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {slTpErr && (
              <div
                className="rounded-xl border px-3 py-2 text-[11.5px] font-semibold"
                style={{ backgroundColor: palette.dangerBg, borderColor: palette.danger, color: palette.danger }}
              >
                {slTpErr}
              </div>
            )}

            <div className="flex gap-2 pt-1">
              <button
                type="button"
                disabled={slTpBusy}
                onClick={() => setSlTpTarget(null)}
                className="flex-1 rounded-xl border py-2.5 text-[13px] font-bold"
                style={{ backgroundColor: palette.surfaceAlt, borderColor: palette.border, color: palette.text }}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={slTpBusy}
                onClick={() => void submitSlTp()}
                className="flex-1 flex items-center justify-center gap-1.5 rounded-xl py-2.5 text-[13px] font-extrabold text-white disabled:opacity-60"
                style={{ backgroundColor: palette.primary }}
              >
                {slTpBusy && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>{slTpTarget.status === "pending" ? "Save Planned TP/SL" : "Update on Binance"}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
