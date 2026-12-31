import { useState } from "react";
import {
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import type { Palette } from "../theme";
import {
  AGENT_LABELS,
  type AgentPerformance,
  type DecisionRun,
  fmtCost,
  fmtTokens,
  isDecisionError,
  isOrderTakenRun,
} from "../types";

interface Props {
  palette: Palette;
  agentPerf: AgentPerformance | null;
  decisionRuns: DecisionRun[];
  refreshing: boolean;
  onRefresh: () => void;
}

const FLOW_NODES = [
  { key: "scanner", title: "Coin Analyser", badge: "AUTO ONLY", desc: "Picks best liquid USDT pair from Binance 24h tickers" },
  { key: "ta", title: "TA Agent", badge: "LLM", desc: "RSI(14), MACD, Bollinger(20,2), EMA20/50 on klines" },
  { key: "sentiment", title: "Sentiment Agent", badge: "LLM", desc: "Fear & Greed Index + Google News RSS headlines" },
  { key: "super", title: "Super Agent", badge: "LLM", desc: "Synthesizes TA + Sentiment · enforces confidence ≥ 0.60" },
  { key: "execution", title: "Execution Agent", badge: "NON-LLM", desc: "Risk gates, SPOT/FUTURES/BOTH routing & SL/TP orders" },
];

export function AgentsScreen({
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
    <ScrollView
      style={{ flex: 1, backgroundColor: palette.bg }}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={palette.primary} />
      }
    >
      {/* Telemetry KPI Grid */}
      <View style={styles.kpiGrid}>
        <View style={[styles.kpiCard, { backgroundColor: palette.surface, borderColor: palette.border }]}>
          <Text style={[styles.tinyLabel, { color: palette.textSubtle }]}>Total Tokens</Text>
          <Text style={[styles.kpiValue, { color: palette.text }]}>{fmtTokens(totals.totalTokens)}</Text>
          <Text style={{ fontSize: 10, color: palette.textSubtle, marginTop: 2 }}>
            in {fmtTokens(totals.totalInputTokens)} · out {fmtTokens(totals.totalOutputTokens)}
          </Text>
        </View>
        <View style={[styles.kpiCard, { backgroundColor: palette.surface, borderColor: palette.border }]}>
          <Text style={[styles.tinyLabel, { color: palette.textSubtle }]}>Est. Total Cost</Text>
          <Text style={[styles.kpiValue, { color: palette.success }]}>{fmtCost(totals.totalCostUsd)}</Text>
          <Text style={{ fontSize: 10, color: palette.textSubtle, marginTop: 2 }}>
            think {fmtTokens(totals.totalThoughtTokens)}
          </Text>
        </View>
        <View style={[styles.kpiCard, { backgroundColor: palette.surface, borderColor: palette.border }]}>
          <Text style={[styles.tinyLabel, { color: palette.textSubtle }]}>Analysis Runs</Text>
          <Text style={[styles.kpiValue, { color: palette.text }]}>{decisionRuns.length}</Text>
          <Text style={{ fontSize: 10, color: palette.textSubtle, marginTop: 2 }}>
            {decisionRuns.filter((r) => r.isAuto).length} auto · {decisionRuns.filter((r) => !r.isAuto).length} manual
          </Text>
        </View>
        <View style={[styles.kpiCard, { backgroundColor: palette.surface, borderColor: palette.border }]}>
          <Text style={[styles.tinyLabel, { color: palette.textSubtle }]}>Agent Calls</Text>
          <Text style={[styles.kpiValue, { color: palette.text }]}>{agentPerf?.timeline?.length ?? 0}</Text>
          <Text style={{ fontSize: 10, color: palette.textSubtle, marginTop: 2 }}>
            {Object.keys(byAgent).length} active agents
          </Text>
        </View>
      </View>

      {/* Vertical Native Pipeline Flow Diagram */}
      <View style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]}>
        <Text style={[styles.cardTitle, { color: palette.text }]}>Pipeline Flow Diagram</Text>
        <Text style={{ fontSize: 12, color: palette.textSubtle }}>
          Auto Pick starts at Coin Analyser; Manual starts directly at TA + Sentiment.
        </Text>

        <View style={styles.triggersRow}>
          <View style={[styles.triggerBox, { backgroundColor: palette.surfaceAccent, borderColor: palette.primary }]}>
            <Text style={{ fontSize: 12, fontWeight: "800", color: palette.primary }}>Auto Trigger</Text>
            <Text style={{ fontSize: 10, color: palette.textMuted }}>Auto Pick / Schedule</Text>
          </View>
          <View style={[styles.triggerBox, { backgroundColor: palette.surfaceAlt, borderColor: palette.border }]}>
            <Text style={{ fontSize: 12, fontWeight: "800", color: palette.text }}>Manual Trigger</Text>
            <Text style={{ fontSize: 10, color: palette.textMuted }}>Selected USDT pair</Text>
          </View>
        </View>

        <View style={{ alignItems: "center", gap: 6 }}>
          {FLOW_NODES.map((node, idx) => {
            const stat = byAgent[node.key];
            return (
              <View key={node.key} style={{ width: "100%", alignItems: "center" }}>
                {idx > 0 && <Text style={{ color: palette.textSubtle, fontSize: 14, marginBottom: 4 }}>↓</Text>}
                <View
                  style={[
                    styles.nodeCard,
                    {
                      backgroundColor: palette.surfaceAlt,
                      borderColor: node.key === "scanner" ? palette.primary : palette.border,
                      borderStyle: node.key === "scanner" ? "dashed" : "solid",
                    },
                  ]}
                >
                  <View style={styles.rowBetween}>
                    <Text style={{ fontSize: 14, fontWeight: "800", color: palette.text }}>{node.title}</Text>
                    <Text
                      style={[
                        styles.badge,
                        {
                          backgroundColor: node.badge === "NON-LLM" ? palette.surface : palette.surfaceAccent,
                          color: node.badge === "NON-LLM" ? palette.textMuted : palette.primary,
                        },
                      ]}
                    >
                      {node.badge}
                    </Text>
                  </View>
                  <Text style={{ fontSize: 11, color: palette.textMuted, marginTop: 3 }}>{node.desc}</Text>
                  <View style={[styles.nodeStats, { borderTopColor: palette.border }]}>
                    <Text style={{ fontSize: 11, color: palette.textSubtle }}>
                      Runs: <Text style={{ color: palette.text, fontWeight: "700" }}>{stat?.total ?? 0}</Text>
                    </Text>
                    <Text style={{ fontSize: 11, color: palette.textSubtle }}>
                      Conf: <Text style={{ color: palette.text, fontWeight: "700" }}>{stat?.total ? `${(stat.avgConf * 100).toFixed(0)}%` : "—"}</Text>
                    </Text>
                    {node.key !== "execution" && (
                      <>
                        <Text style={{ fontSize: 11, color: palette.textSubtle }}>
                          Tok: <Text style={{ color: palette.text, fontWeight: "700" }}>{fmtTokens(stat?.totalTokens ?? 0)}</Text>
                        </Text>
                        <Text style={{ fontSize: 11, color: palette.textSubtle }}>
                          Cost: <Text style={{ color: palette.success, fontWeight: "700" }}>{fmtCost(stat?.totalCostUsd ?? 0)}</Text>
                        </Text>
                        <Text style={{ fontSize: 11, color: palette.textSubtle }}>
                          Lat: <Text style={{ color: palette.text, fontWeight: "700" }}>{stat?.avgLatencyMs ? `${stat.avgLatencyMs}ms` : "—"}</Text>
                        </Text>
                      </>
                    )}
                  </View>
                </View>
              </View>
            );
          })}
        </View>
      </View>

      {/* Per-Run Agent Prompt, Token & Cost Inspector */}
      <View style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]}>
        <Text style={[styles.cardTitle, { color: palette.text }]}>Prompt, Token &amp; Cost Inspector</Text>
        <Text style={{ fontSize: 12, color: palette.textSubtle }}>
          Totals above include all runs. Filter below to inspect orders taken or review HOLD / skipped runs.
        </Text>

        <View style={{ flexDirection: "row", gap: 6 }}>
          {(
            [
              { key: "taken", label: "Orders Taken" },
              { key: "skipped", label: "HOLD / Skip" },
              { key: "all", label: "All" },
            ] as const
          ).map((opt) => (
            <TouchableOpacity
              key={opt.key}
              onPress={() => setStatusFilter(opt.key)}
              style={{
                flex: 1,
                paddingVertical: 7,
                borderRadius: 9,
                borderWidth: 1,
                alignItems: "center",
                backgroundColor: statusFilter === opt.key ? palette.surfaceAccent : palette.surfaceAlt,
                borderColor: statusFilter === opt.key ? palette.primary : palette.border,
              }}
            >
              <Text
                style={{
                  fontSize: 11,
                  fontWeight: "700",
                  color: statusFilter === opt.key ? palette.primary : palette.textMuted,
                }}
              >
                {opt.label}
              </Text>
            </TouchableOpacity>
          ))}
        </View>

        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
          {["ALL", ...availableCoins].map((coin) => (
            <TouchableOpacity
              key={coin}
              onPress={() => setCoinFilter(coin)}
              style={{
                paddingHorizontal: 10,
                paddingVertical: 4,
                borderRadius: 999,
                borderWidth: 1,
                backgroundColor: coinFilter === coin ? palette.surfaceAccent : palette.surfaceAlt,
                borderColor: coinFilter === coin ? palette.primary : palette.border,
              }}
            >
              <Text
                style={{
                  fontSize: 11,
                  fontWeight: "600",
                  color: coinFilter === coin ? palette.primary : palette.textMuted,
                }}
              >
                {coin === "ALL" ? "All Coins" : coin}
              </Text>
            </TouchableOpacity>
          ))}
        </ScrollView>

        {filteredRuns.length === 0 ? (
          <Text style={{ color: palette.textSubtle, fontSize: 13, textAlign: "center", paddingVertical: 14 }}>
            {statusFilter === "taken"
              ? "No executed orders match these filters. Tap HOLD / Skip or All to review why orders were not taken."
              : "No runs match the selected filters."}
          </Text>
        ) : (
          <View style={{ gap: 8 }}>
            {filteredRuns.map((run) => {
              const isOpen = expandedRunKey === run.key;
              const runTokens = run.allSteps.reduce((acc, s) => acc + (s.totalTokens ?? 0), 0);
              const runCost = run.allSteps.reduce((acc, s) => acc + (s.costUsd ?? 0), 0);
              const hasUsage = run.allSteps.some((s) => s.totalTokens != null);
              return (
                <View
                  key={run.key}
                  style={[styles.runBox, { backgroundColor: palette.surfaceAlt, borderColor: palette.border }]}
                >
                  <TouchableOpacity
                    onPress={() => setExpandedRunKey(isOpen ? null : run.key)}
                    style={styles.runHeader}
                  >
                    <View>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                        <Text style={{ fontSize: 14, fontWeight: "800", color: palette.text }}>{run.symbol}</Text>
                        <Text style={[styles.badge, { backgroundColor: palette.surfaceAccent, color: palette.primary }]}>
                          {run.isAuto ? "AUTO" : "MANUAL"}
                        </Text>
                      </View>
                      <Text style={{ fontSize: 11, color: palette.textSubtle, marginTop: 2 }}>
                        {new Date(run.latestAt).toLocaleString()}
                      </Text>
                    </View>
                    <View style={{ alignItems: "flex-end" }}>
                      <Text style={{ fontSize: 12, fontWeight: "700", color: palette.text }}>
                        {hasUsage ? `${fmtTokens(runTokens)} tok · ${fmtCost(runCost)}` : "—"}
                      </Text>
                      <Text style={{ fontSize: 11, color: palette.primary, marginTop: 2 }}>
                        {isOpen ? "Hide ▲" : "Inspect ▼"}
                      </Text>
                    </View>
                  </TouchableOpacity>

                  {isOpen && (
                    <View style={{ padding: 10, gap: 8, borderTopWidth: 1, borderTopColor: palette.border }}>
                      {run.allSteps.map((step) => {
                        const errFlag = isDecisionError(step);
                        const promptOpen = Boolean(openPrompts[step.id]);
                        return (
                          <View
                            key={step.id}
                            style={[
                              styles.stepCard,
                              {
                                backgroundColor: errFlag ? palette.dangerBg : palette.surface,
                                borderColor: errFlag ? palette.danger : palette.border,
                              },
                            ]}
                          >
                            <View style={styles.rowBetween}>
                              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                                <Text style={{ fontSize: 13, fontWeight: "800", color: palette.text }}>
                                  {AGENT_LABELS[step.agent] ?? step.agent}
                                </Text>
                                <Text
                                  style={{
                                    fontSize: 12,
                                    fontWeight: "800",
                                    color: step.agent === "scanner" ? palette.primary : sideColor(step.side),
                                  }}
                                >
                                  {step.agent === "scanner" ? `PICK ${step.symbol}` : step.side}
                                </Text>
                                <Text style={{ fontSize: 11, color: palette.textMuted }}>
                                  ({step.confidence.toFixed(2)})
                                </Text>
                              </View>
                              <Text style={{ fontSize: 10, color: palette.textSubtle }}>
                                {step.latencyMs != null ? `${step.latencyMs}ms` : ""}
                              </Text>
                            </View>

                            <Text style={{ fontSize: 10, color: palette.primary, fontWeight: "600", marginTop: 2 }}>
                              {step.model ?? "non-LLM"}
                            </Text>

                            {step.agent !== "execution" && (
                              <View style={styles.tokenWrap}>
                                <Text style={[styles.tokenPill, { backgroundColor: palette.surfaceAlt, color: palette.textMuted }]}>
                                  in {fmtTokens(step.inputTokens)}
                                </Text>
                                <Text style={[styles.tokenPill, { backgroundColor: palette.surfaceAlt, color: palette.textMuted }]}>
                                  out {fmtTokens(step.outputTokens)}
                                </Text>
                                <Text style={[styles.tokenPill, { backgroundColor: palette.surfaceAlt, color: palette.textMuted }]}>
                                  think {fmtTokens(step.thoughtTokens)}
                                </Text>
                                <Text style={[styles.tokenPill, { backgroundColor: palette.surfaceAccent, color: palette.primary }]}>
                                  {fmtTokens(step.totalTokens)} tok
                                </Text>
                                <Text style={[styles.tokenPill, { backgroundColor: palette.successBg, color: palette.success }]}>
                                  {fmtCost(step.costUsd)}
                                </Text>
                              </View>
                            )}

                            {step.prompt && (
                              <View style={{ marginTop: 6 }}>
                                <TouchableOpacity
                                  onPress={() =>
                                    setOpenPrompts((prev) => ({ ...prev, [step.id]: !prev[step.id] }))
                                  }
                                >
                                  <Text style={{ fontSize: 11, color: palette.primary, fontWeight: "700" }}>
                                    {promptOpen ? "Hide Prompt" : "View Prompt Sent"}
                                  </Text>
                                </TouchableOpacity>
                                {promptOpen && (
                                  <View
                                    style={[
                                      styles.promptBox,
                                      { backgroundColor: palette.inputBg, borderColor: palette.border },
                                    ]}
                                  >
                                    <Text style={{ fontSize: 11, lineHeight: 16, color: palette.textMuted }}>
                                      {step.prompt}
                                    </Text>
                                  </View>
                                )}
                              </View>
                            )}

                            <Text style={{ fontSize: 12, lineHeight: 17, color: palette.text, marginTop: 6 }}>
                              {step.reasoning}
                            </Text>
                          </View>
                        );
                      })}
                    </View>
                  )}
                </View>
              );
            })}
          </View>
        )}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 14, gap: 12, paddingBottom: 32 },
  kpiGrid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  kpiCard: { width: "48.8%", borderRadius: 14, borderWidth: 1, padding: 12 },
  tinyLabel: { fontSize: 10, fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.5 },
  kpiValue: { fontSize: 20, fontWeight: "800", marginTop: 4 },
  card: { borderRadius: 18, borderWidth: 1, padding: 14, gap: 10 },
  cardTitle: { fontSize: 16, fontWeight: "800" },
  rowBetween: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  triggersRow: { flexDirection: "row", gap: 8 },
  triggerBox: { flex: 1, borderWidth: 1, borderRadius: 12, padding: 10, alignItems: "center" },
  nodeCard: { width: "100%", borderWidth: 1, borderRadius: 14, padding: 12 },
  nodeStats: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    marginTop: 8,
    paddingTop: 8,
  },
  badge: { fontSize: 9, fontWeight: "800", paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, overflow: "hidden" },
  runBox: { borderRadius: 12, borderWidth: 1, overflow: "hidden" },
  runHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", padding: 12 },
  stepCard: { borderRadius: 10, borderWidth: 1, padding: 10 },
  tokenWrap: { flexDirection: "row", flexWrap: "wrap", gap: 5, marginTop: 6 },
  tokenPill: { fontSize: 10, fontWeight: "600", paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, overflow: "hidden" },
  promptBox: { marginTop: 5, borderRadius: 8, borderWidth: 1, padding: 8 },
});
