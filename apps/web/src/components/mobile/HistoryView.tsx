"use client";

import { useMemo, useState } from "react";
import {
  CandlestickChart,
  ChevronDown,
  ChevronUp,
  RefreshCw,
  RotateCcw,
} from "lucide-react";
import { apiPatch, apiPost } from "@/lib/api";
import type { Palette } from "@/lib/theme";
import { PositionChart } from "@/components/PositionChart";
import { type BinancePnl, fmtPrice, type Position } from "./types";
import { InfoTip } from "./InfoTip";

interface Props {
  palette: Palette;
  positions: Position[];
  livePnl: BinancePnl | null;
  refreshing: boolean;
  onRefresh: (opts?: { silent?: boolean; forceBalances?: boolean }) => void;
}

type MarketFilter = "ALL" | "FUTURES" | "SPOT";
type OutcomeFilter = "ALL" | "WIN" | "LOSS" | "CANCELED";

function outcomeMeta(p: Position, palette: Palette) {
  const reason = (p.closeReason ?? "").toUpperCase();
  if (p.status === "canceled" || reason === "CANCELED" || reason === "MANUAL_CANCEL") {
    return {
      label: reason === "MANUAL_CANCEL" ? "MANUAL CANCEL" : "CANCELED",
      color: reason === "MANUAL_CANCEL" ? palette.warning : palette.textSubtle,
      bg: reason === "MANUAL_CANCEL" ? palette.warningBg : palette.surface,
    };
  }
  if (reason === "MANUAL_CLOSE") {
    return {
      label: "MANUAL CLOSE",
      color: p.pnl > 0 ? palette.success : p.pnl < 0 ? palette.danger : palette.warning,
      bg: p.pnl > 0 ? palette.successBg : p.pnl < 0 ? palette.dangerBg : palette.warningBg,
    };
  }
  if (reason === "SL_HIT" || (reason !== "TP_HIT" && p.pnl < 0)) {
    return {
      label: reason === "SL_HIT" ? "SL HIT" : "LOSS",
      color: palette.danger,
      bg: palette.dangerBg,
    };
  }
  if (reason === "TP_HIT" || p.pnl > 0) {
    return {
      label: reason === "TP_HIT" ? "TP HIT" : "PROFIT",
      color: palette.success,
      bg: palette.successBg,
    };
  }
  return { label: "CLOSED", color: palette.textMuted, bg: palette.surface };
}

export function HistoryView({
  palette,
  positions,
  livePnl,
  refreshing,
  onRefresh,
}: Props) {
  const [marketFilter, setMarketFilter] = useState<MarketFilter>("ALL");
  const [outcomeFilter, setOutcomeFilter] = useState<OutcomeFilter>("ALL");
  const [expandedCharts, setExpandedCharts] = useState<Record<string, boolean>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [resettingBaseline, setResettingBaseline] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ text: string; isError?: boolean } | null>(null);

  const historyPositions = useMemo(
    () => positions.filter((p) => p.status === "closed" || p.status === "canceled"),
    [positions]
  );

  const futuresCount = useMemo(
    () => historyPositions.filter((p) => p.market === "FUTURES").length,
    [historyPositions]
  );
  const spotCount = useMemo(
    () => historyPositions.filter((p) => (p.market ?? "SPOT") === "SPOT").length,
    [historyPositions]
  );

  const filtered = useMemo(() => {
    return historyPositions.filter((p) => {
      const mkt = p.market === "FUTURES" ? "FUTURES" : "SPOT";
      if (marketFilter !== "ALL" && mkt !== marketFilter) return false;
      if (outcomeFilter === "CANCELED" && p.status !== "canceled") return false;
      if (outcomeFilter === "WIN" && (p.status === "canceled" || p.pnl <= 0)) return false;
      if (
        outcomeFilter === "LOSS" &&
        (p.status === "canceled" || (p.pnl >= 0 && p.closeReason !== "SL_HIT"))
      ) {
        return false;
      }
      return true;
    });
  }, [historyPositions, marketFilter, outcomeFilter]);

  const summary = useMemo(() => {
    const closedOnly = filtered.filter((p) => p.status === "closed");
    const wins = closedOnly.filter((p) => p.pnl > 0).length;
    const losses = closedOnly.filter((p) => p.pnl < 0 || p.closeReason === "SL_HIT").length;
    const includedPnl = closedOnly
      .filter((p) => !p.excludeFromPnl)
      .reduce((acc, p) => acc + (Number.isFinite(p.pnl) ? p.pnl : 0), 0);
    const excludedCount = closedOnly.filter((p) => p.excludeFromPnl).length;
    return {
      total: filtered.length,
      wins,
      losses,
      includedPnl,
      excludedCount,
    };
  }, [filtered]);

  const toggleChart = (id: string) =>
    setExpandedCharts((prev) => ({ ...prev, [id]: !prev[id] }));

  const toggleExcludeFromPnl = async (p: Position) => {
    setBusyId(p.id);
    setStatusMsg(null);
    try {
      const nextVal = !p.excludeFromPnl;
      await apiPatch(`/api/positions/${p.id}`, { excludeFromPnl: nextVal });
      setStatusMsg({
        text: nextVal
          ? `${p.symbol} excluded from Final PnL (kept as SL learning)`
          : `${p.symbol} restored into Final PnL`,
      });
      onRefresh({ silent: true, forceBalances: true });
    } catch (err: any) {
      setStatusMsg({ text: err?.message ?? "Failed to update PnL flag", isError: true });
    } finally {
      setBusyId(null);
    }
  };

  const resetBaseline = async () => {
    if (
      !window.confirm(
        "Set Final PnL baseline to now? All previous closed losses on Binance will no longer affect Net PnL."
      )
    ) {
      return;
    }
    setResettingBaseline(true);
    setStatusMsg(null);
    try {
      await apiPost("/api/binance/pnl/reset-baseline", {});
      setStatusMsg({ text: "Final PnL baseline reset to now." });
      onRefresh({ silent: true, forceBalances: true });
    } catch (err: any) {
      setStatusMsg({ text: err?.message ?? "Could not reset PnL baseline", isError: true });
    } finally {
      setResettingBaseline(false);
    }
  };

  const chartTestnet = livePnl?.testnet ?? true;
  const sideColor = (side: string) =>
    side === "BUY" || side === "LONG" ? palette.success : palette.danger;

  return (
    <div className="p-3.5 space-y-3">
      {/* Header & Market Separation Tabs */}
      <div
        className="rounded-[18px] border p-3.5 space-y-3"
        style={{ backgroundColor: palette.surface, borderColor: palette.border }}
      >
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-1.5">
              <h2 className="text-[16px] font-extrabold" style={{ color: palette.text }}>
                Trade History
              </h2>
              <InfoTip
                title="Trade History"
                description="Displays all closed and canceled Futures positions and Spot trades separately from active trades. Use 'Exclude / Include in PnL' on any closed trade or 'Reset PnL' above to control what counts toward Dashboard Final Net PnL."
                palette={palette}
                size="md"
              />
            </div>
            <p className="text-[11px] mt-0.5 leading-snug" style={{ color: palette.textSubtle }}>
              Closed &amp; canceled Futures positions and Spot trades separated from active trades.
            </p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={resetBaseline}
              disabled={resettingBaseline}
              className="inline-flex items-center gap-1 rounded-lg border px-2 py-1.5 text-[10px] font-bold transition active:scale-95 disabled:opacity-60"
              style={{
                backgroundColor: palette.surfaceAlt,
                borderColor: palette.border,
                color: palette.textMuted,
              }}
              title="Exclude all prior closed losses from Final PnL"
            >
              <RotateCcw className={`w-3 h-3 ${resettingBaseline ? "animate-spin" : ""}`} />
              Reset PnL
            </button>
            <button
              type="button"
              onClick={() => onRefresh({ silent: true, forceBalances: true })}
              className="p-2 rounded-lg border transition active:scale-95"
              style={{
                backgroundColor: palette.surfaceAlt,
                borderColor: palette.border,
                color: palette.textMuted,
              }}
              aria-label="Refresh history"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>

        {/* Market tabs: All / Futures Positions / Spot Trades */}
        <div className="grid grid-cols-3 gap-1.5">
          {(
            [
              { key: "ALL", label: `All (${historyPositions.length})` },
              { key: "FUTURES", label: `Futures (${futuresCount})` },
              { key: "SPOT", label: `Spot (${spotCount})` },
            ] as const
          ).map((t) => {
            const active = marketFilter === t.key;
            return (
              <button
                key={t.key}
                type="button"
                onClick={() => setMarketFilter(t.key)}
                className="py-2 rounded-[10px] border text-[11px] font-extrabold transition"
                style={{
                  backgroundColor: active ? palette.surfaceAccent : palette.surfaceAlt,
                  borderColor: active ? palette.primary : palette.border,
                  color: active ? palette.primary : palette.textMuted,
                }}
              >
                {t.label}
              </button>
            );
          })}
        </div>

        {/* Outcome Filter */}
        <div className="grid grid-cols-4 gap-1.5">
          {(
            [
              { key: "ALL", label: "All" },
              { key: "WIN", label: "TP / Win" },
              { key: "LOSS", label: "SL / Loss" },
              { key: "CANCELED", label: "Canceled" },
            ] as const
          ).map((o) => {
            const active = outcomeFilter === o.key;
            return (
              <button
                key={o.key}
                type="button"
                onClick={() => setOutcomeFilter(o.key)}
                className="py-1.5 rounded-[8px] border text-[10px] font-bold transition"
                style={{
                  backgroundColor: active ? palette.surfaceAccent : palette.surfaceAlt,
                  borderColor: active ? palette.primary : palette.border,
                  color: active ? palette.primary : palette.textMuted,
                }}
              >
                {o.label}
              </button>
            );
          })}
        </div>

        {/* Summary KPI Strip */}
        <div className="grid grid-cols-3 gap-2">
          <div
            className="rounded-xl border p-2.5 min-w-0"
            style={{ backgroundColor: palette.surfaceAlt, borderColor: palette.border }}
          >
            <div className="text-[9px] font-bold uppercase" style={{ color: palette.textSubtle }}>
              Trades
            </div>
            <div className="text-[15px] font-extrabold mt-0.5" style={{ color: palette.text }}>
              {summary.total}
            </div>
          </div>
          <div
            className="rounded-xl border p-2.5 min-w-0"
            style={{ backgroundColor: palette.surfaceAlt, borderColor: palette.border }}
          >
            <div className="text-[9px] font-bold uppercase" style={{ color: palette.textSubtle }}>
              Wins / SL
            </div>
            <div className="text-[15px] font-extrabold mt-0.5" style={{ color: palette.text }}>
              <span style={{ color: palette.success }}>{summary.wins}W</span>
              <span style={{ color: palette.textSubtle }}> / </span>
              <span style={{ color: palette.danger }}>{summary.losses}L</span>
            </div>
          </div>
          <div
            className="rounded-xl border p-2.5 min-w-0"
            style={{ backgroundColor: palette.surfaceAlt, borderColor: palette.border }}
          >
            <div className="flex items-center gap-1 text-[9px] font-bold uppercase" style={{ color: palette.textSubtle }}>
              <span className="truncate">Net (Included)</span>
              <InfoTip
                title="Net (Included)"
                description="Sum of closed PnL for the filtered trades that are NOT excluded from PnL. Pre-existing SL losses are excluded automatically so they do not pull down your active performance, while staying visible here for review."
                palette={palette}
              />
            </div>
            <div
              className="text-[14px] font-extrabold font-mono mt-0.5 truncate"
              style={{ color: summary.includedPnl >= 0 ? palette.success : palette.danger }}
            >
              {summary.includedPnl >= 0 ? "+" : ""}
              {summary.includedPnl.toFixed(2)}
            </div>
          </div>
        </div>

        {statusMsg && (
          <div
            className="rounded-xl border px-3 py-2 text-[11px] font-medium"
            style={{
              backgroundColor: statusMsg.isError ? palette.dangerBg : palette.successBg,
              borderColor: statusMsg.isError ? palette.danger : palette.success,
              color: statusMsg.isError ? palette.danger : palette.success,
            }}
          >
            {statusMsg.text}
          </div>
        )}
      </div>

      {/* History List */}
      {filtered.length === 0 ? (
        <div
          className="rounded-[18px] border p-6 text-center text-[13px]"
          style={{ backgroundColor: palette.surface, borderColor: palette.border, color: palette.textSubtle }}
        >
          No closed or canceled trades match these filters.
        </div>
      ) : (
        <div className="space-y-2.5">
          {filtered.map((p) => {
            const market = p.market === "FUTURES" ? "FUTURES" : "SPOT";
            const meta = outcomeMeta(p, palette);
            const chartOpen = Boolean(expandedCharts[p.id]);
            const exitDisplay = p.exitPrice ?? p.markPrice ?? null;
            return (
              <div
                key={p.id}
                className="rounded-[18px] border overflow-hidden"
                style={{
                  backgroundColor: palette.surface,
                  borderColor: chartOpen ? palette.primary : palette.border,
                }}
              >
                <div className="p-3.5 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-[15px] font-extrabold" style={{ color: palette.text }}>
                          {p.symbol}
                        </span>
                        <span
                          className="text-[9px] font-extrabold px-1.5 py-0.5 rounded-md"
                          style={{
                            backgroundColor: market === "FUTURES" ? palette.surfaceAccent : palette.surfaceAlt,
                            color: market === "FUTURES" ? palette.primary : palette.textMuted,
                          }}
                        >
                          {market}
                          {market === "FUTURES" && p.marginType ? ` · ${p.marginType}` : ""}
                        </span>
                        <span
                          className="text-[9px] font-extrabold px-1.5 py-0.5 rounded-md"
                          style={{ backgroundColor: meta.bg, color: meta.color }}
                        >
                          {meta.label}
                        </span>
                        {p.excludeFromPnl && (
                          <span
                            className="text-[9px] font-bold px-1.5 py-0.5 rounded-md border"
                            style={{
                              backgroundColor: palette.surfaceAlt,
                              borderColor: palette.border,
                              color: palette.textSubtle,
                            }}
                          >
                            Excluded from PnL
                          </span>
                        )}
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
                        className="text-[15px] font-extrabold font-mono"
                        style={{
                          color:
                            p.status === "canceled"
                              ? palette.textSubtle
                              : p.pnl >= 0
                                ? palette.success
                                : palette.danger,
                        }}
                      >
                        {p.status === "canceled"
                          ? "0.00"
                          : `${p.pnl >= 0 ? "+" : ""}${p.pnl.toFixed(2)}`}
                      </div>
                      <div className="text-[10px] font-mono" style={{ color: palette.textSubtle }}>
                        USDT
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                    <div
                      className="rounded-lg border px-2.5 py-1.5 min-w-0"
                      style={{ backgroundColor: palette.surfaceAlt, borderColor: palette.border }}
                    >
                      <div className="text-[9px] font-bold uppercase" style={{ color: palette.textSubtle }}>
                        Entry
                      </div>
                      <div className="font-mono font-bold truncate" style={{ color: palette.text }}>
                        {fmtPrice(p.entryPrice)}
                      </div>
                    </div>
                    <div
                      className="rounded-lg border px-2.5 py-1.5 min-w-0"
                      style={{ backgroundColor: palette.surfaceAlt, borderColor: palette.border }}
                    >
                      <div className="text-[9px] font-bold uppercase" style={{ color: palette.textSubtle }}>
                        Exit
                      </div>
                      <div className="font-mono font-bold truncate" style={{ color: palette.text }}>
                        {exitDisplay ? fmtPrice(exitDisplay) : "—"}
                      </div>
                    </div>
                    <div
                      className="rounded-lg border px-2.5 py-1.5 min-w-0"
                      style={{ backgroundColor: palette.dangerBg, borderColor: palette.border }}
                    >
                      <div className="text-[9px] font-bold uppercase" style={{ color: palette.danger }}>
                        SL
                      </div>
                      <div className="font-mono font-bold truncate" style={{ color: palette.text }}>
                        {fmtPrice(p.slPrice)}
                      </div>
                    </div>
                    <div
                      className="rounded-lg border px-2.5 py-1.5 min-w-0"
                      style={{ backgroundColor: palette.successBg, borderColor: palette.border }}
                    >
                      <div className="text-[9px] font-bold uppercase" style={{ color: palette.success }}>
                        TP
                      </div>
                      <div className="font-mono font-bold truncate" style={{ color: palette.text }}>
                        {fmtPrice(p.tpPrice)}
                      </div>
                    </div>
                  </div>

                  {p.srNote && (
                    <div
                      className="text-[11px] rounded-lg px-2.5 py-1.5 leading-snug"
                      style={{ backgroundColor: palette.surfaceAlt, color: palette.textMuted }}
                    >
                      {p.srNote}
                    </div>
                  )}

                  <div className="flex items-center justify-between gap-2 text-[10px]" style={{ color: palette.textSubtle }}>
                    <span>
                      Opened {new Date(p.openedAt).toLocaleString()}
                      {p.closedAt ? ` · Closed ${new Date(p.closedAt).toLocaleString()}` : ""}
                    </span>
                    {p.status === "closed" && (
                      <button
                        type="button"
                        disabled={busyId === p.id}
                        onClick={() => void toggleExcludeFromPnl(p)}
                        className="shrink-0 underline font-bold"
                        style={{ color: palette.primary }}
                      >
                        {p.excludeFromPnl ? "Include in PnL" : "Exclude from PnL"}
                      </button>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => toggleChart(p.id)}
                    aria-expanded={chartOpen}
                    className="w-full flex items-center justify-center gap-1.5 rounded-xl border py-2 text-[12px] font-bold transition active:scale-[0.99]"
                    style={{
                      backgroundColor: chartOpen ? palette.primary : palette.surfaceAlt,
                      borderColor: chartOpen ? palette.primary : palette.border,
                      color: chartOpen ? "#ffffff" : palette.text,
                    }}
                  >
                    <CandlestickChart className="w-4 h-4" />
                    <span>{chartOpen ? "Hide Chart" : "View Chart (Entry / Exit / SL / TP)"}</span>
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
  );
}
