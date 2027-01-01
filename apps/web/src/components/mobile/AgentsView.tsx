"use client";

import { useState } from "react";
import { RefreshCw } from "lucide-react";
import type { Palette } from "@/lib/theme";
import {
  AGENT_LABELS,
  type AgentPerformance,
  type DecisionRun,
  fmtCost,
  fmtTokens,
  getRunCategory,
  isDecisionError,
  isOrderTakenRun,
  type RunCategory,
} from "./types";
import { InfoTip } from "./InfoTip";

interface Props {
  palette: Palette;
  agentPerf: AgentPerformance | null;
  decisionRuns: DecisionRun[];
  refreshing: boolean;
  onRefresh: () => void;
}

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
  const [categoryFilter, setCategoryFilter] = useState<"ALL" | RunCategory>("ALL");
  const [coinFilter, setCoinFilter] = useState<string>("ALL");

  const availableCoins = Array.from(new Set(decisionRuns.map((r) => r.symbol))).sort();
  const filteredRuns = decisionRuns.filter((run) => {
    const taken = isOrderTakenRun(run);
    if (statusFilter === "taken" && !taken) return false;
    if (statusFilter === "skipped" && taken) return false;
    if (categoryFilter !== "ALL" && getRunCategory(run) !== categoryFilter) return false;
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
          <div className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider" style={{ color: palette.textSubtle }}>
            <span className="truncate">Total Tokens</span>
            <InfoTip
              title="Total Tokens"
              description="Combined LLM input, output, and reasoning tokens used across Coin Analyser, TA, Sentiment, Event Monitor, and Super agents."
              palette={palette}
            />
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
          <div className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider" style={{ color: palette.textSubtle }}>
            <span className="truncate">Est. Total Cost</span>
            <InfoTip
              title="Estimated Total Cost"
              description="Approximate USD API spend calculated from model token usage across all recorded agent calls."
              palette={palette}
            />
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
          <div className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider" style={{ color: palette.textSubtle }}>
            <span className="truncate">Analysis Runs</span>
            <InfoTip
              title="Analysis Runs"
              description="Total multi-agent decision pipelines executed across Auto Pick, Manual Analyze, and Event Monitor."
              palette={palette}
            />
          </div>
          <div className="text-[20px] font-extrabold mt-1" style={{ color: palette.text }}>
            {decisionRuns.length}
          </div>
          <div className="text-[10px] mt-0.5 truncate" style={{ color: palette.textSubtle }}>
            {decisionRuns.filter((r) => getRunCategory(r) === "auto").length} auto ·{" "}
            {decisionRuns.filter((r) => getRunCategory(r) === "manual").length} manual ·{" "}
            {decisionRuns.filter((r) => getRunCategory(r) === "event").length} event
          </div>
        </div>

        <div
          className="rounded-[14px] border p-3 min-w-0"
          style={{ backgroundColor: palette.surface, borderColor: palette.border }}
        >
          <div className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider" style={{ color: palette.textSubtle }}>
            <span className="truncate">Agent Calls</span>
            <InfoTip
              title="Agent Calls"
              description="Individual agent invocations recorded (TA, Sentiment, Coin Analyser, Event Monitor, Super, and Execution)."
              palette={palette}
            />
          </div>
          <div className="text-[20px] font-extrabold mt-1" style={{ color: palette.text }}>
            {agentPerf?.timeline?.length ?? 0}
          </div>
          <div className="text-[10px] mt-0.5 truncate" style={{ color: palette.textSubtle }}>
            {Object.keys(byAgent).length} active agents
          </div>
        </div>
      </div>

      {/* Prompt, Token & Cost Inspector */}
      <div
        className="rounded-[18px] border p-3.5 space-y-2.5"
        style={{ backgroundColor: palette.surface, borderColor: palette.border }}
      >
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="flex items-center gap-1.5">
              <h2 className="text-[16px] font-extrabold" style={{ color: palette.text }}>
                Prompt, Token &amp; Cost Inspector
              </h2>
              <InfoTip
                title="Prompt, Token & Cost Inspector"
                description="Inspect full prompts sent to the AI, reasoning, model latency, and token cost per decision run. Filter by Orders Taken vs HOLD/Skip, Category (Auto Pick / Manual / Event), or Coin."
                palette={palette}
                size="md"
              />
            </div>
            <p className="text-[11px] mt-0.5 leading-snug" style={{ color: palette.textSubtle }}>
              Filter by status, category, or coin to inspect prompts and token spend.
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

        <div className="grid grid-cols-4 gap-1.5">
          {(
            [
              { key: "ALL", label: "All Types" },
              { key: "auto", label: "Auto Pick" },
              { key: "manual", label: "Manual" },
              { key: "event", label: "Event" },
            ] as const
          ).map((cat) => {
            const active = categoryFilter === cat.key;
            return (
              <button
                key={cat.key}
                type="button"
                onClick={() => setCategoryFilter(cat.key)}
                className="py-1.5 rounded-[8px] border text-[10px] font-bold transition"
                style={{
                  backgroundColor: active ? palette.surfaceAccent : palette.surfaceAlt,
                  borderColor: active ? palette.primary : palette.border,
                  color: active ? palette.primary : palette.textMuted,
                }}
              >
                {cat.label}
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
              const category = getRunCategory(run);
              const categoryLabel = category === "event" ? "EVENT" : category === "auto" ? "AUTO" : "MANUAL";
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
                          style={{
                            backgroundColor: category === "event" ? palette.warningBg : palette.surfaceAccent,
                            color: category === "event" ? palette.warning : palette.primary,
                          }}
                        >
                          {categoryLabel}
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
