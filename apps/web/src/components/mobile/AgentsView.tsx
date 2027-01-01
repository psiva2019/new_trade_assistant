"use client";

import { useEffect, useState } from "react";
import { ArrowDown, ChevronDown, ChevronUp, RefreshCw } from "lucide-react";
import type { Palette } from "@/lib/theme";
import {
  AGENT_LABELS,
  type AgentPerformance,
  type DecisionRun,
  fmtCost,
  fmtTokens,
  isDecisionError,
  isOrderTakenRun,
} from "./types";

interface Props {
  palette: Palette;
  agentPerf: AgentPerformance | null;
  decisionRuns: DecisionRun[];
  refreshing: boolean;
  onRefresh: () => void;
}

const FLOW_NODES = [
  { key: "scanner", title: "Coin Analyser", badge: "AUTO ONLY", desc: "Picks best liquid USDT pair from Binance 24h tickers" },
  { key: "ta", title: "TA Agent", badge: "LLM", desc: "RSI(14), MACD, Bollinger(20,2), EMA20/50, S/R zones & ATR(14)" },
  { key: "sentiment", title: "Sentiment Agent", badge: "LLM", desc: "Fear & Greed Index + Google News RSS headlines" },
  { key: "event", title: "Event Monitor", badge: "EVENT", desc: "20s post-news breakout check · 5% cap · max 1/event · controlled by Super" },
  { key: "super", title: "Super Agent", badge: "LLM", desc: "Synthesizes TA + Sentiment & approves/blocks Event Monitor proposals" },
  { key: "execution", title: "Execution Agent", badge: "NON-LLM", desc: "ISOLATED margin, S/R limit entries, SL/TP & risk gates" },
];

export function AgentsView({
  palette,
  agentPerf,
  decisionRuns,
  refreshing,
  onRefresh,
}: Props) {
  const [expandedRunKey, setExpandedRunKey] = useState<string | null>(null);
  const [openPrompts, setOpenPrompts] = useState<Record<string, boolean>>({});
  const [statusFilter, setStatusFilter] = useState<"taken" | "skipped" | "all">("taken");
  const [coinFilter, setCoinFilter] = useState<string>("ALL");
  const [showFlow, setShowFlow] = useState<boolean>(true);

  useEffect(() => {
    try {
      const saved = localStorage.getItem("agents_flow_expanded");
      if (saved === "0") setShowFlow(false);
    } catch {
      // ignore
    }
  }, []);

  const toggleFlow = () => {
    setShowFlow((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("agents_flow_expanded", next ? "1" : "0");
      } catch {
        // ignore
      }
      return next;
    });
  };

  const availableCoins = Array.from(new Set(decisionRuns.map((r) => r.symbol))).sort();
  const filteredRuns = decisionRuns.filter((run) => {
    const taken = isOrderTakenRun(run);
    if (statusFilter === "taken" && !taken) return false;
    if (statusFilter === "skipped" && taken) return false;
    if (coinFilter !== "ALL" && run.symbol !== coinFilter) return false;
    return true;
  });

  const totals = agentPerf?.totals ?? {
    totalTokens: 0,
    totalInputTokens: 0,
    totalOutputTokens: 0,
    totalThoughtTokens: 0,
    totalCostUsd: 0,
  };
  const byAgent = agentPerf?.byAgent ?? {};

  const sideColor = (side: string) =>
    side === "BUY" || side === "LONG"
      ? palette.success
      : side === "SELL" || side === "SHORT"
        ? palette.danger
        : palette.textMuted;

  return (
    <div className="p-3.5 space-y-3">
      {/* 2x2 Telemetry KPI Grid */}
      <div className="grid grid-cols-2 gap-2">
        <div
          className="rounded-[14px] border p-3 min-w-0"
          style={{ backgroundColor: palette.surface, borderColor: palette.border }}
        >
          <div className="text-[10px] font-bold uppercase tracking-wider" style={{ color: palette.textSubtle }}>
            Total Tokens
          </div>
          <div className="text-[20px] font-extrabold mt-1 truncate" style={{ color: palette.text }}>
            {fmtTokens(totals.totalTokens)}
          </div>
          <div className="text-[10px] mt-0.5 truncate" style={{ color: palette.textSubtle }}>
            in {fmtTokens(totals.totalInputTokens)} · out {fmtTokens(totals.totalOutputTokens)}
          </div>
        </div>

        <div
          className="rounded-[14px] border p-3 min-w-0"
          style={{ backgroundColor: palette.surface, borderColor: palette.border }}
        >
          <div className="text-[10px] font-bold uppercase tracking-wider" style={{ color: palette.textSubtle }}>
            Est. Total Cost
          </div>
          <div className="text-[20px] font-extrabold mt-1 truncate" style={{ color: palette.success }}>
            {fmtCost(totals.totalCostUsd)}
          </div>
          <div className="text-[10px] mt-0.5 truncate" style={{ color: palette.textSubtle }}>
            think {fmtTokens(totals.totalThoughtTokens)}
          </div>
        </div>

        <div
          className="rounded-[14px] border p-3 min-w-0"
          style={{ backgroundColor: palette.surface, borderColor: palette.border }}
        >
          <div className="text-[10px] font-bold uppercase tracking-wider" style={{ color: palette.textSubtle }}>
            Analysis Runs
          </div>
          <div className="text-[20px] font-extrabold mt-1" style={{ color: palette.text }}>
            {decisionRuns.length}
          </div>
          <div className="text-[10px] mt-0.5 truncate" style={{ color: palette.textSubtle }}>
            {decisionRuns.filter((r) => r.isAuto).length} auto · {decisionRuns.filter((r) => !r.isAuto).length} manual
          </div>
        </div>

        <div
          className="rounded-[14px] border p-3 min-w-0"
          style={{ backgroundColor: palette.surface, borderColor: palette.border }}
        >
          <div className="text-[10px] font-bold uppercase tracking-wider" style={{ color: palette.textSubtle }}>
            Agent Calls
          </div>
          <div className="text-[20px] font-extrabold mt-1" style={{ color: palette.text }}>
            {agentPerf?.timeline?.length ?? 0}
          </div>
          <div className="text-[10px] mt-0.5 truncate" style={{ color: palette.textSubtle }}>
            {Object.keys(byAgent).length} active agents
          </div>
        </div>
      </div>

      {/* Vertical Native Pipeline Flow Diagram (Foldable) */}
      <div
        className="rounded-[18px] border p-3.5 space-y-2.5"
        style={{ backgroundColor: palette.surface, borderColor: palette.border }}
      >
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-[16px] font-extrabold" style={{ color: palette.text }}>
              Pipeline Flow Diagram
            </h2>
            <p className="text-[11px] mt-0.5" style={{ color: palette.textSubtle }}>
              Auto starts at Coin Analyser; Manual starts at TA + Sentiment.
            </p>
          </div>
          <button
            type="button"
            onClick={toggleFlow}
            className="shrink-0 flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-bold transition active:scale-95"
            style={{
              backgroundColor: palette.surfaceAlt,
              borderColor: palette.border,
              color: palette.text,
            }}
          >
            {showFlow ? "Hide" : "Show"}
            {showFlow ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
        </div>

        {!showFlow && (
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pt-1">
            {FLOW_NODES.map((n, idx) => (
              <div key={n.key} className="flex items-center gap-1.5 shrink-0">
                {idx > 0 && <span className="text-[10px]" style={{ color: palette.textSubtle }}>→</span>}
                <span
                  className="px-2 py-1 rounded-lg border text-[10px] font-bold"
                  style={{
                    backgroundColor: palette.surfaceAlt,
                    borderColor: palette.border,
                    color: palette.textMuted,
                  }}
                >
                  {n.title} ({byAgent[n.key]?.total ?? 0})
                </span>
              </div>
            ))}
          </div>
        )}

        {showFlow && (
          <>
            <div className="grid grid-cols-2 gap-2">
              <div
                className="rounded-xl border p-2.5 text-center"
                style={{ backgroundColor: palette.surfaceAccent, borderColor: palette.primary }}
              >
                <div className="text-[12px] font-extrabold" style={{ color: palette.primary }}>
                  Auto Trigger
                </div>
                <div className="text-[10px]" style={{ color: palette.textMuted }}>
                  Auto Pick / Schedule
                </div>
              </div>
              <div
                className="rounded-xl border p-2.5 text-center"
                style={{ backgroundColor: palette.surfaceAlt, borderColor: palette.border }}
              >
                <div className="text-[12px] font-extrabold" style={{ color: palette.text }}>
                  Manual Trigger
                </div>
                <div className="text-[10px]" style={{ color: palette.textMuted }}>
                  Selected USDT pair
                </div>
              </div>
            </div>

            <div className="flex flex-col items-center gap-1.5">
              {FLOW_NODES.map((node, idx) => {
                const stat = byAgent[node.key];
                return (
                  <div key={node.key} className="w-full flex flex-col items-center">
                    {idx > 0 && (
                      <ArrowDown className="w-4 h-4 mb-1.5" style={{ color: palette.textSubtle }} />
                    )}
                    <div
                      className="w-full rounded-[14px] border p-3"
                      style={{
                        backgroundColor: palette.surfaceAlt,
                        borderColor: node.key === "scanner" ? palette.primary : palette.border,
                        borderStyle: node.key === "scanner" ? "dashed" : "solid",
                      }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[14px] font-extrabold" style={{ color: palette.text }}>
                          {node.title}
                        </span>
                        <span
                          className="text-[9px] font-extrabold px-1.5 py-0.5 rounded-md shrink-0"
                          style={{
                            backgroundColor: node.badge === "NON-LLM" ? palette.surface : palette.surfaceAccent,
                            color: node.badge === "NON-LLM" ? palette.textMuted : palette.primary,
                          }}
                        >
                          {node.badge}
                        </span>
                      </div>
                      <p className="text-[11px] mt-1 leading-snug" style={{ color: palette.textMuted }}>
                        {node.desc}
                      </p>
                      <div
                        className="flex flex-wrap gap-x-3 gap-y-1 border-t mt-2 pt-2 text-[11px]"
                        style={{ borderColor: palette.border, color: palette.textSubtle }}
                      >
                        <span>
                          Runs: <strong style={{ color: palette.text }}>{stat?.total ?? 0}</strong>
                        </span>
                        <span>
                          Conf:{" "}
                          <strong style={{ color: palette.text }}>
                            {stat?.total ? `${(stat.avgConf * 100).toFixed(0)}%` : "—"}
                          </strong>
                        </span>
                        {node.key !== "execution" && (
                          <>
                            <span>
                              Tok: <strong style={{ color: palette.text }}>{fmtTokens(stat?.totalTokens ?? 0)}</strong>
                            </span>
                            <span>
                              Cost: <strong style={{ color: palette.success }}>{fmtCost(stat?.totalCostUsd ?? 0)}</strong>
                            </span>
                            <span>
                              Lat:{" "}
                              <strong style={{ color: palette.text }}>
                                {stat?.avgLatencyMs ? `${stat.avgLatencyMs}ms` : "—"}
                              </strong>
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>

      {/* Prompt, Token & Cost Inspector */}
      <div
        className="rounded-[18px] border p-3.5 space-y-2.5"
        style={{ backgroundColor: palette.surface, borderColor: palette.border }}
      >
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 className="text-[16px] font-extrabold" style={{ color: palette.text }}>
              Prompt, Token &amp; Cost Inspector
            </h2>
            <p className="text-[11px] mt-0.5 leading-snug" style={{ color: palette.textSubtle }}>
              Filter below to inspect executed orders or review HOLD / skipped runs.
            </p>
          </div>
          <button
            type="button"
            onClick={onRefresh}
            className="shrink-0 p-2 rounded-lg border transition active:scale-95"
            style={{
              backgroundColor: palette.surfaceAlt,
              borderColor: palette.border,
              color: palette.textMuted,
            }}
            aria-label="Refresh agent data"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`} />
          </button>
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          {(
            [
              { key: "taken", label: "Orders Taken" },
              { key: "skipped", label: "HOLD / Skip" },
              { key: "all", label: "All" },
            ] as const
          ).map((opt) => {
            const active = statusFilter === opt.key;
            return (
              <button
                key={opt.key}
                type="button"
                onClick={() => setStatusFilter(opt.key)}
                className="py-2 rounded-[9px] border text-[11px] font-bold transition"
                style={{
                  backgroundColor: active ? palette.surfaceAccent : palette.surfaceAlt,
                  borderColor: active ? palette.primary : palette.border,
                  color: active ? palette.primary : palette.textMuted,
                }}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
          {["ALL", ...availableCoins].map((coin) => {
            const active = coinFilter === coin;
            return (
              <button
                key={coin}
                type="button"
                onClick={() => setCoinFilter(coin)}
                className="shrink-0 px-2.5 py-1 rounded-full border text-[11px] font-semibold transition"
                style={{
                  backgroundColor: active ? palette.surfaceAccent : palette.surfaceAlt,
                  borderColor: active ? palette.primary : palette.border,
                  color: active ? palette.primary : palette.textMuted,
                }}
              >
                {coin === "ALL" ? "All Coins" : coin}
              </button>
            );
          })}
        </div>

        {filteredRuns.length === 0 ? (
          <div className="text-[13px] text-center py-5" style={{ color: palette.textSubtle }}>
            {statusFilter === "taken"
              ? "No executed orders match these filters. Tap HOLD / Skip or All to review."
              : "No runs match the selected filters."}
          </div>
        ) : (
          <div className="space-y-2">
            {filteredRuns.map((run) => {
              const isOpen = expandedRunKey === run.key;
              const runTokens = run.allSteps.reduce((acc, s) => acc + (s.totalTokens ?? 0), 0);
              const runCost = run.allSteps.reduce((acc, s) => acc + (s.costUsd ?? 0), 0);
              const hasUsage = run.allSteps.some((s) => s.totalTokens != null);
              return (
                <div
                  key={run.key}
                  className="rounded-xl border overflow-hidden"
                  style={{ backgroundColor: palette.surfaceAlt, borderColor: palette.border }}
                >
                  <button
                    type="button"
                    onClick={() => setExpandedRunKey(isOpen ? null : run.key)}
                    className="w-full flex items-center justify-between gap-2 p-3 text-left"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-[14px] font-extrabold" style={{ color: palette.text }}>
                          {run.symbol}
                        </span>
                        <span
                          className="text-[9px] font-extrabold px-1.5 py-0.5 rounded-md"
                          style={{ backgroundColor: palette.surfaceAccent, color: palette.primary }}
                        >
                          {run.isAuto ? "AUTO" : "MANUAL"}
                        </span>
                      </div>
                      <div className="text-[11px] mt-0.5 truncate" style={{ color: palette.textSubtle }}>
                        {new Date(run.latestAt).toLocaleString()}
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <div className="text-[12px] font-bold" style={{ color: palette.text }}>
                        {hasUsage ? `${fmtTokens(runTokens)} · ${fmtCost(runCost)}` : "—"}
                      </div>
                      <div className="text-[11px] font-semibold mt-0.5" style={{ color: palette.primary }}>
                        {isOpen ? "Hide ▲" : "Inspect ▼"}
                      </div>
                    </div>
                  </button>

                  {isOpen && (
                    <div
                      className="p-2.5 space-y-2 border-t"
                      style={{ borderColor: palette.border }}
                    >
                      {run.allSteps.map((step) => {
                        const errFlag = isDecisionError(step);
                        const promptOpen = Boolean(openPrompts[step.id]);
                        return (
                          <div
                            key={step.id}
                            className="rounded-[10px] border p-2.5 space-y-1.5"
                            style={{
                              backgroundColor: errFlag ? palette.dangerBg : palette.surface,
                              borderColor: errFlag ? palette.danger : palette.border,
                            }}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="text-[13px] font-extrabold" style={{ color: palette.text }}>
                                  {AGENT_LABELS[step.agent] ?? step.agent}
                                </span>
                                <span
                                  className="text-[12px] font-extrabold"
                                  style={{
                                    color: step.agent === "scanner" ? palette.primary : sideColor(step.side),
                                  }}
                                >
                                  {step.agent === "scanner" ? `PICK ${step.symbol}` : step.side}
                                </span>
                                <span className="text-[11px]" style={{ color: palette.textMuted }}>
                                  ({step.confidence.toFixed(2)})
                                </span>
                              </div>
                              <span className="text-[10px] shrink-0" style={{ color: palette.textSubtle }}>
                                {step.latencyMs != null ? `${step.latencyMs}ms` : ""}
                              </span>
                            </div>

                            <div className="text-[10px] font-semibold" style={{ color: palette.primary }}>
                              {step.model ?? "non-LLM"}
                            </div>

                            {step.agent !== "execution" && (
                              <div className="flex flex-wrap gap-1">
                                <span
                                  className="text-[10px] font-semibold px-1.5 py-0.5 rounded-md"
                                  style={{ backgroundColor: palette.surfaceAlt, color: palette.textMuted }}
                                >
                                  in {fmtTokens(step.inputTokens)}
                                </span>
                                <span
                                  className="text-[10px] font-semibold px-1.5 py-0.5 rounded-md"
                                  style={{ backgroundColor: palette.surfaceAlt, color: palette.textMuted }}
                                >
                                  out {fmtTokens(step.outputTokens)}
                                </span>
                                <span
                                  className="text-[10px] font-semibold px-1.5 py-0.5 rounded-md"
                                  style={{ backgroundColor: palette.surfaceAlt, color: palette.textMuted }}
                                >
                                  think {fmtTokens(step.thoughtTokens)}
                                </span>
                                <span
                                  className="text-[10px] font-semibold px-1.5 py-0.5 rounded-md"
                                  style={{ backgroundColor: palette.surfaceAccent, color: palette.primary }}
                                >
                                  {fmtTokens(step.totalTokens)} tok
                                </span>
                                <span
                                  className="text-[10px] font-semibold px-1.5 py-0.5 rounded-md"
                                  style={{ backgroundColor: palette.successBg, color: palette.success }}
                                >
                                  {fmtCost(step.costUsd)}
                                </span>
                              </div>
                            )}

                            {step.prompt && (
                              <div>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setOpenPrompts((prev) => ({ ...prev, [step.id]: !prev[step.id] }))
                                  }
                                  className="text-[11px] font-bold"
                                  style={{ color: palette.primary }}
                                >
                                  {promptOpen ? "Hide Prompt" : "View Prompt Sent"}
                                </button>
                                {promptOpen && (
                                  <pre
                                    className="mt-1.5 rounded-lg border p-2 text-[11px] leading-relaxed whitespace-pre-wrap break-words font-mono max-h-60 overflow-y-auto"
                                    style={{
                                      backgroundColor: palette.inputBg,
                                      borderColor: palette.border,
                                      color: palette.textMuted,
                                    }}
                                  >
                                    {step.prompt}
                                  </pre>
                                )}
                              </div>
                            )}

                            <p
                              className="text-[12px] leading-relaxed break-words"
                              style={{ color: palette.text }}
                            >
                              {step.reasoning}
                            </p>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
