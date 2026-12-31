import { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Modal,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import type { Palette } from "../theme";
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
  fmtTokens,
  fmtUsdt,
  isDecisionError,
  isOrderTakenRun,
  MODEL_SUGGESTIONS,
  type Position,
  type Report,
} from "../types";
import { apiDelete, apiGet, apiPost } from "../api";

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

export function DashboardScreen({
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

  const effectiveMode = selectedMode || balances?.binanceMode || "SPOT";
  const totalPnl =
    livePnl?.ok && typeof livePnl.totalNetPnl === "number"
      ? livePnl.totalNetPnl
      : positions.reduce((acc, p) => acc + (Number.isFinite(p.pnl) ? p.pnl : 0), 0);

  const sideColor = (side: string) =>
    side === "BUY" || side === "LONG"
      ? palette.success
      : side === "SELL" || side === "SHORT"
        ? palette.danger
        : palette.textMuted;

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
      Alert.alert("Invalid interval", "Enter 1 to 1440 minutes.");
      return;
    }
    setSavingSchedule(true);
    try {
      const updated = await apiPost<AutoPickStatus>("/api/settings/auto-pick", {
        enabled,
        intervalMins: mins,
      });
      onAutoPickUpdated(updated);
    } catch (err: any) {
      Alert.alert("Schedule error", err?.message ?? "Could not update schedule");
    } finally {
      setSavingSchedule(false);
    }
  };

  const confirmClearDecisions = () => {
    Alert.alert("Clear Decisions", "Clear all decision traces? This cannot be undone.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Clear All",
        style: "destructive",
        onPress: async () => {
          try {
            await apiDelete("/api/decisions");
            onClearDecisionsLocal();
            onRefresh({ silent: true });
          } catch (err: any) {
            Alert.alert("Error", err?.message ?? "Failed to clear decisions");
          }
        },
      },
    ]);
  };

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: palette.bg }}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => onRefresh({ silent: true, forceBalances: true })}
          tintColor={palette.primary}
        />
      }
    >
      {/* Run Agent Analysis */}
      <View style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]}>
        <View style={styles.rowBetween}>
          <Text style={[styles.cardTitle, { color: palette.text }]}>Run Agent Analysis</Text>
          <Text style={{ fontSize: 11, color: palette.textSubtle }}>
            {symbols.length} USDT {symbolsLive ? "live" : "default"}
          </Text>
        </View>

        <View style={styles.twoCol}>
          <TouchableOpacity
            onPress={() => setSymbolModalOpen(true)}
            style={[styles.selectBox, { backgroundColor: palette.inputBg, borderColor: palette.border }]}
          >
            <Text style={[styles.tinyLabel, { color: palette.textSubtle }]}>Coin (USDT)</Text>
            <Text style={{ color: palette.text, fontWeight: "700", fontSize: 15 }}>
              {selectedSymbol} ▾
            </Text>
          </TouchableOpacity>
          <View style={{ flex: 1.4 }}>
            <Text style={[styles.tinyLabel, { color: palette.textSubtle, marginBottom: 4 }]}>Mode</Text>
            <View style={[styles.modeRow, { backgroundColor: palette.surfaceAlt, borderColor: palette.border }]}>
              {MODES.map((m) => {
                const active = selectedMode === m;
                const label = m === "" ? "Def" : m === "FUTURES" ? "FUT" : m;
                return (
                  <TouchableOpacity
                    key={m || "default"}
                    onPress={() => setSelectedMode(m)}
                    style={[styles.modeBtn, active && { backgroundColor: palette.primary }]}
                  >
                    <Text
                      style={{
                        fontSize: 11,
                        fontWeight: "700",
                        color: active ? "#fff" : palette.textMuted,
                      }}
                    >
                      {label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>
        </View>

        <Text style={{ fontSize: 11, color: palette.textSubtle }}>
          Routing ({effectiveMode}):{" "}
          {effectiveMode === "FUTURES"
            ? "BUY → Futures LONG · SELL → Futures SHORT"
            : effectiveMode === "BOTH"
              ? "BUY → Spot LONG · SELL → Futures SHORT"
              : "BUY → Spot LONG · SELL closes Spot LONG"}
        </Text>

        <View style={styles.twoCol}>
          <View style={{ flex: 1 }}>
            <Text style={[styles.tinyLabel, { color: palette.textSubtle, marginBottom: 4 }]}>
              Model (optional)
            </Text>
            <TextInput
              value={modelOverride}
              onChangeText={setModelOverride}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="Default"
              placeholderTextColor={palette.textSubtle}
              style={[styles.input, { backgroundColor: palette.inputBg, borderColor: palette.border, color: palette.text }]}
            />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={[styles.tinyLabel, { color: palette.textSubtle, marginBottom: 4 }]}>
              Fallback (optional)
            </Text>
            <TextInput
              value={fallbackOverride}
              onChangeText={setFallbackOverride}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="Default"
              placeholderTextColor={palette.textSubtle}
              style={[styles.input, { backgroundColor: palette.inputBg, borderColor: palette.border, color: palette.text }]}
            />
          </View>
        </View>

        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
          {MODEL_SUGGESTIONS.map((m) => (
            <TouchableOpacity
              key={m}
              onPress={() => setModelOverride(m)}
              style={[
                styles.chip,
                {
                  backgroundColor: modelOverride === m ? palette.surfaceAccent : palette.surfaceAlt,
                  borderColor: modelOverride === m ? palette.primary : palette.border,
                },
              ]}
            >
              <Text style={{ fontSize: 11, color: modelOverride === m ? palette.primary : palette.textMuted }}>
                {m}
              </Text>
            </TouchableOpacity>
          ))}
        </ScrollView>

        <View style={styles.twoCol}>
          <TouchableOpacity
            onPress={triggerManual}
            disabled={busy}
            style={[styles.actionBtn, { backgroundColor: palette.primary, opacity: busy ? 0.7 : 1 }]}
          >
            <Text style={styles.actionBtnText}>{busy ? "Queueing…" : "▶ Analyze"}</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={triggerAuto}
            disabled={busy}
            style={[
              styles.actionBtn,
              {
                backgroundColor: palette.surfaceAlt,
                borderWidth: 1,
                borderColor: palette.border,
                opacity: busy ? 0.7 : 1,
              },
            ]}
          >
            <Text style={{ color: palette.text, fontWeight: "700", fontSize: 14 }}>✦ Auto Pick</Text>
          </TouchableOpacity>
        </View>

        {statusMsg && (
          <Text style={{ fontSize: 12, color: statusMsg.isError ? palette.danger : palette.success, fontWeight: "600" }}>
            {statusMsg.text}
          </Text>
        )}

        {/* Auto-Pick Scheduler Strip */}
        <View style={[styles.divider, { borderTopColor: palette.border }]}>
          <View style={styles.rowBetween}>
            <Text style={{ fontSize: 12, fontWeight: "700", color: palette.text }}>Auto-Pick Schedule</Text>
            {autoPickStatus?.ok ? (
              autoPickStatus.paused ? (
                <Text style={{ fontSize: 11, color: palette.danger, fontWeight: "600" }}>Paused</Text>
              ) : !autoPickStatus.autoPickEnabled ? (
                <Text style={{ fontSize: 11, color: palette.textSubtle }}>
                  Off · {autoPickStatus.openPositions ?? 0}/{autoPickStatus.maxOpenPositions ?? 5} open
                </Text>
              ) : autoPickStatus.blockedByMaxPositions ? (
                <Text style={{ fontSize: 11, color: palette.warning, fontWeight: "600" }}>
                  Waiting ({autoPickStatus.openPositions}/{autoPickStatus.maxOpenPositions} max)
                </Text>
              ) : (
                <Text style={{ fontSize: 11, color: palette.success, fontWeight: "600" }}>
                  Active · {autoPickStatus.autoPickIntervalMins}m · {autoPickStatus.openPositions ?? 0}/{autoPickStatus.maxOpenPositions ?? 5}
                </Text>
              )
            ) : (
              <Text style={{ fontSize: 11, color: palette.textSubtle }}>Not configured</Text>
            )}
          </View>
          <View style={[styles.rowBetween, { marginTop: 8, gap: 8 }]}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Text style={{ fontSize: 12, color: palette.textMuted }}>Every</Text>
              <TextInput
                value={intervalInput}
                onChangeText={setIntervalInput}
                keyboardType="number-pad"
                style={[
                  styles.input,
                  {
                    width: 56,
                    textAlign: "center",
                    paddingVertical: 6,
                    backgroundColor: palette.inputBg,
                    borderColor: palette.border,
                    color: palette.text,
                  },
                ]}
              />
              <Text style={{ fontSize: 12, color: palette.textMuted }}>min</Text>
            </View>
            <View style={{ flexDirection: "row", gap: 8 }}>
              <TouchableOpacity
                disabled={savingSchedule || !autoPickStatus?.ok}
                onPress={() => saveSchedule(Boolean(autoPickStatus?.autoPickEnabled))}
                style={[styles.smallBtn, { backgroundColor: palette.surfaceAlt, borderColor: palette.border }]}
              >
                <Text style={{ fontSize: 12, fontWeight: "600", color: palette.text }}>Save</Text>
              </TouchableOpacity>
              <TouchableOpacity
                disabled={savingSchedule || !autoPickStatus?.ok}
                onPress={() => saveSchedule(!autoPickStatus?.autoPickEnabled)}
                style={[
                  styles.smallBtn,
                  {
                    backgroundColor: autoPickStatus?.autoPickEnabled ? palette.surfaceAlt : palette.primary,
                    borderColor: autoPickStatus?.autoPickEnabled ? palette.border : palette.primary,
                  },
                ]}
              >
                <Text
                  style={{
                    fontSize: 12,
                    fontWeight: "700",
                    color: autoPickStatus?.autoPickEnabled ? palette.text : "#fff",
                  }}
                >
                  {autoPickStatus?.autoPickEnabled ? "Turn Off" : "Turn On"}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </View>

      {/* 2x2 Summary KPIs */}
      <View style={styles.kpiGrid}>
        <View style={[styles.kpiCard, { backgroundColor: palette.surface, borderColor: palette.border }]}>
          <Text style={[styles.tinyLabel, { color: palette.textSubtle }]}>Open Positions</Text>
          <Text style={[styles.kpiValue, { color: palette.text }]}>{positions.filter((p) => p.status === "open").length}</Text>
        </View>
        <View style={[styles.kpiCard, { backgroundColor: palette.surface, borderColor: palette.border }]}>
          <Text style={[styles.tinyLabel, { color: palette.textSubtle }]}>
            {livePnl?.ok ? "Net PnL (Binance)" : "Net PnL"}
          </Text>
          <Text style={[styles.kpiValue, { color: totalPnl >= 0 ? palette.success : palette.danger }]}>
            {totalPnl >= 0 ? "+" : ""}
            {totalPnl.toFixed(2)}
          </Text>
          {livePnl?.ok && livePnl.realized && (
            <Text style={{ fontSize: 9, color: palette.textSubtle, marginTop: 2 }}>
              24h {livePnl.realized.today24h >= 0 ? "+" : ""}
              {livePnl.realized.today24h.toFixed(2)} · uPnL {(livePnl.unrealizedPnl ?? 0) >= 0 ? "+" : ""}
              {(livePnl.unrealizedPnl ?? 0).toFixed(2)}
            </Text>
          )}
        </View>
        <View style={[styles.kpiCard, { backgroundColor: palette.surface, borderColor: palette.border }]}>
          <Text style={[styles.tinyLabel, { color: palette.textSubtle }]}>Decisions</Text>
          <Text style={[styles.kpiValue, { color: palette.text }]}>{decisions.length}</Text>
        </View>
        <View style={[styles.kpiCard, { backgroundColor: palette.surface, borderColor: palette.border }]}>
          <Text style={[styles.tinyLabel, { color: palette.textSubtle }]}>Total Avail.</Text>
          <Text style={[styles.kpiValue, { color: palette.text }]}>
            {balances?.totalAvailable != null ? balances.totalAvailable.toFixed(2) : "—"}
          </Text>
        </View>
      </View>

      {/* Live Binance Balances */}
      <View style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]}>
        <View style={styles.rowBetween}>
          <View>
            <Text style={[styles.cardTitle, { color: palette.text }]}>Binance Balance (USDT)</Text>
            {balances?.binanceMode && (
              <Text style={{ fontSize: 11, color: palette.textSubtle }}>
                {balances.binanceMode} · {balances.testnet ? "Testnet" : "Mainnet"}
              </Text>
            )}
          </View>
          <TouchableOpacity
            onPress={() => onRefresh({ silent: true, forceBalances: true })}
            style={[styles.smallBtn, { backgroundColor: palette.surfaceAlt, borderColor: palette.border }]}
          >
            <Text style={{ fontSize: 11, fontWeight: "600", color: palette.text }}>Refresh</Text>
          </TouchableOpacity>
        </View>

        <View style={styles.balanceRow}>
          <View style={[styles.balCard, { backgroundColor: palette.surfaceAlt, borderColor: palette.border }]}>
            <Text style={[styles.tinyLabel, { color: palette.textSubtle }]}>Spot</Text>
            <Text style={{ fontSize: 14, fontWeight: "700", color: palette.text, marginTop: 2 }}>
              {fmtUsdt(balances?.spot?.available)}
            </Text>
            <Text style={{ fontSize: 10, color: balances?.spotError ? palette.danger : palette.textSubtle, marginTop: 2 }}>
              {balances?.spot
                ? `Total ${balances.spot.total.toFixed(2)} · Lock ${balances.spot.locked.toFixed(2)}`
                : balances?.spotError ?? "—"}
            </Text>
          </View>
          <View style={[styles.balCard, { backgroundColor: palette.surfaceAlt, borderColor: palette.border }]}>
            <Text style={[styles.tinyLabel, { color: palette.textSubtle }]}>Futures</Text>
            <Text style={{ fontSize: 14, fontWeight: "700", color: palette.text, marginTop: 2 }}>
              {fmtUsdt(balances?.futures?.available)}
            </Text>
            <Text style={{ fontSize: 10, color: balances?.futuresError ? palette.danger : palette.textSubtle, marginTop: 2 }}>
              {balances?.futures
                ? `Wallet ${balances.futures.walletBalance.toFixed(2)} · uPnL ${balances.futures.unrealizedPnl >= 0 ? "+" : ""}${balances.futures.unrealizedPnl.toFixed(2)}`
                : balances?.futuresError ?? "—"}
            </Text>
          </View>
        </View>
        <View style={[styles.balTotal, { backgroundColor: palette.surfaceAccent, borderColor: palette.border }]}>
          <Text style={[styles.tinyLabel, { color: palette.textSubtle }]}>Total Available (Spot + Futures)</Text>
          <Text style={{ fontSize: 18, fontWeight: "800", color: palette.text, marginTop: 2 }}>
            {fmtUsdt(balances?.totalAvailable)}
          </Text>
          <Text style={{ fontSize: 11, color: palette.textMuted, marginTop: 2 }}>
            Total Balance: {fmtUsdt(balances?.totalBalance)}
          </Text>
        </View>
        {livePnl?.ok && livePnl.realized && (
          <View style={{ marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: palette.border, gap: 6 }}>
            <View style={styles.rowBetween}>
              <Text style={[styles.tinyLabel, { color: palette.textSubtle }]}>Live Binance PnL</Text>
              <Text style={{ fontSize: 10, fontWeight: "700", color: palette.success }}>
                {livePnl.source === "binance" ? "Binance Live" : livePnl.source === "binance+db" ? "Binance + DB" : "DB"}
              </Text>
            </View>
            <View style={styles.balanceRow}>
              <View style={[styles.balCard, { backgroundColor: palette.surfaceAlt, borderColor: palette.border }]}>
                <Text style={[styles.tinyLabel, { color: palette.textSubtle }]}>Open uPnL</Text>
                <Text style={{ fontSize: 13, fontWeight: "800", color: (livePnl.unrealizedPnl ?? 0) >= 0 ? palette.success : palette.danger }}>
                  {(livePnl.unrealizedPnl ?? 0) >= 0 ? "+" : ""}
                  {(livePnl.unrealizedPnl ?? 0).toFixed(2)}
                </Text>
              </View>
              <View style={[styles.balCard, { backgroundColor: palette.surfaceAlt, borderColor: palette.border }]}>
                <Text style={[styles.tinyLabel, { color: palette.textSubtle }]}>7d Realized</Text>
                <Text style={{ fontSize: 13, fontWeight: "800", color: livePnl.realized.days7 >= 0 ? palette.success : palette.danger }}>
                  {livePnl.realized.days7 >= 0 ? "+" : ""}
                  {livePnl.realized.days7.toFixed(2)}
                </Text>
              </View>
              <View style={[styles.balCard, { backgroundColor: palette.surfaceAlt, borderColor: palette.border }]}>
                <Text style={[styles.tinyLabel, { color: palette.textSubtle }]}>30d Realized</Text>
                <Text style={{ fontSize: 13, fontWeight: "800", color: livePnl.realized.days30 >= 0 ? palette.success : palette.danger }}>
                  {livePnl.realized.days30 >= 0 ? "+" : ""}
                  {livePnl.realized.days30.toFixed(2)}
                </Text>
              </View>
            </View>
            <Text style={{ fontSize: 10, color: palette.textSubtle }}>
              Fees+Funding (30d): {(livePnl.realized.futures.fees30d + livePnl.realized.futures.funding30d + livePnl.realized.spot.fees30d).toFixed(2)} USDT
            </Text>
          </View>
        )}
      </View>

      {/* Recent Decisions (first, above Positions) */}
      <View style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]}>
        <View style={styles.rowBetween}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Text style={[styles.cardTitle, { color: palette.text }]}>Recent Decisions</Text>
            {hasRunningRuns ? (
              <View style={[styles.badge, { backgroundColor: palette.surfaceAccent }]}>
                <ActivityIndicator size="small" color={palette.primary} style={{ transform: [{ scale: 0.7 }] }} />
                <Text style={{ fontSize: 10, fontWeight: "700", color: palette.primary }}>Running</Text>
              </View>
            ) : (
              <View style={[styles.badge, { backgroundColor: palette.successBg }]}>
                <Text style={{ fontSize: 10, fontWeight: "700", color: palette.success }}>● Live</Text>
              </View>
            )}
          </View>
          <TouchableOpacity onPress={confirmClearDecisions}>
            <Text style={{ fontSize: 12, color: palette.danger, fontWeight: "600" }}>Clear All</Text>
          </TouchableOpacity>
        </View>

        {(() => {
          const visibleRuns = decisionRuns.filter((r) => r.isRunning || isOrderTakenRun(r));
          if (visibleRuns.length === 0) {
            return (
              <Text style={{ color: palette.textSubtle, fontSize: 13, textAlign: "center", paddingVertical: 16 }}>
                No executed orders yet. Check Agents tab to inspect HOLD / skipped runs.
              </Text>
            );
          }
          return (
          <View style={{ gap: 10 }}>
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
                <View
                  key={run.key}
                  style={[
                    styles.runCard,
                    {
                      backgroundColor: run.hasError
                        ? palette.dangerBg
                        : run.isRunning
                          ? palette.surfaceAccent
                          : palette.surfaceAlt,
                      borderColor: palette.border,
                    },
                  ]}
                >
                  <View style={styles.rowBetween}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                      {run.isRunning && <ActivityIndicator size="small" color={palette.primary} />}
                      <Text style={{ fontSize: 14, fontWeight: "800", color: palette.text }}>
                        {run.symbol}
                      </Text>
                      {run.isAuto && (
                        <Text style={[styles.miniTag, { backgroundColor: palette.surfaceAccent, color: palette.primary }]}>
                          AUTO
                        </Text>
                      )}
                    </View>
                    <Text style={{ fontSize: 11, color: palette.textSubtle }}>
                      {new Date(run.latestAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                    </Text>
                  </View>

                  {run.models.length > 0 && (
                    <Text style={{ fontSize: 10, color: palette.textSubtle, marginTop: 2 }}>
                      model: {run.models.join(" → ")}
                    </Text>
                  )}

                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={{ gap: 6, alignItems: "center", marginTop: 8 }}
                  >
                    {flowAgents.map((agentKey, idx) => {
                      const step = run.steps[agentKey];
                      const errFlag = step ? isDecisionError(step) : false;
                      return (
                        <View key={agentKey} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                          {idx > 0 && <Text style={{ color: palette.textSubtle, fontSize: 12 }}>→</Text>}
                          {step ? (
                            <TouchableOpacity
                              onPress={() => {
                                setShowPrompt(false);
                                setSelectedStep(step);
                              }}
                              style={[
                                styles.stepPill,
                                {
                                  backgroundColor: errFlag ? palette.dangerBg : palette.surface,
                                  borderColor: errFlag ? palette.danger : palette.border,
                                },
                              ]}
                            >
                              <Text style={{ fontSize: 10, color: palette.textSubtle, fontWeight: "600" }}>
                                {AGENT_LABELS[agentKey] ?? agentKey}
                              </Text>
                              <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                                <Text
                                  style={{
                                    fontSize: 12,
                                    fontWeight: "800",
                                    color: agentKey === "scanner" ? palette.primary : sideColor(step.side),
                                  }}
                                >
                                  {agentKey === "scanner" ? step.symbol : step.side}
                                </Text>
                                <Text style={{ fontSize: 11, color: palette.textMuted }}>
                                  {step.confidence.toFixed(2)}
                                </Text>
                              </View>
                              {step.model && (
                                <Text style={{ fontSize: 9, color: palette.textSubtle }}>{step.model}</Text>
                              )}
                            </TouchableOpacity>
                          ) : run.isRunning ? (
                            <View
                              style={[
                                styles.stepPill,
                                {
                                  backgroundColor: palette.surfaceAccent,
                                  borderColor: palette.primary,
                                  flexDirection: "row",
                                  alignItems: "center",
                                  gap: 5,
                                },
                              ]}
                            >
                              <ActivityIndicator size="small" color={palette.primary} />
                              <Text style={{ fontSize: 11, color: palette.primary, fontWeight: "600" }}>
                                {AGENT_LABELS[agentKey] ?? agentKey}
                              </Text>
                            </View>
                          ) : (
                            <View
                              style={[
                                styles.stepPill,
                                { backgroundColor: palette.surface, borderColor: palette.border },
                              ]}
                            >
                              <Text style={{ fontSize: 11, color: palette.textSubtle }}>
                                {AGENT_LABELS[agentKey] ?? agentKey}: —
                              </Text>
                            </View>
                          )}
                        </View>
                      );
                    })}
                  </ScrollView>

                  {superStep && (
                    <View style={[styles.rowBetween, { marginTop: 8 }]}>
                      <Text style={{ fontSize: 11, color: palette.textMuted }}>
                        Final:{" "}
                        <Text style={{ fontWeight: "800", color: sideColor(superStep.side) }}>
                          {superStep.side} ({superStep.confidence.toFixed(2)})
                        </Text>
                        {run.executed ? " ✅" : ""}
                      </Text>
                      <Text style={{ fontSize: 10, color: palette.primary }}>Tap any pill for details</Text>
                    </View>
                  )}
                </View>
              );
            })}
          </View>
          );
        })()}
      </View>

      {/* Positions (below Recent Decisions) */}
      <View style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]}>
        <Text style={[styles.cardTitle, { color: palette.text }]}>Positions</Text>
        {positions.length === 0 ? (
          <Text style={{ color: palette.textSubtle, fontSize: 13, textAlign: "center", paddingVertical: 12 }}>
            No open positions
          </Text>
        ) : (
          <View style={{ gap: 8 }}>
            {positions.map((p) => {
              const market = p.market === "FUTURES" ? "FUTURES" : "SPOT";
              const isOpen = p.status === "open";
              const displayPnl = isOpen && typeof p.unrealizedPnl === "number" ? p.unrealizedPnl : p.pnl;
              return (
                <View
                  key={p.id}
                  style={[styles.runCard, { backgroundColor: palette.surfaceAlt, borderColor: palette.border }]}
                >
                  <View style={styles.rowBetween}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                      <Text style={{ fontSize: 14, fontWeight: "800", color: palette.text }}>{p.symbol}</Text>
                      <Text
                        style={[
                          styles.miniTag,
                          {
                            backgroundColor: market === "FUTURES" ? palette.surfaceAccent : palette.surface,
                            color: market === "FUTURES" ? palette.primary : palette.textMuted,
                          },
                        ]}
                      >
                        {market}
                      </Text>
                      <Text style={{ fontSize: 12, fontWeight: "700", color: sideColor(p.side) }}>
                        {p.side} {p.leverage ?? 1}x
                      </Text>
                    </View>
                    <View style={{ alignItems: "flex-end" }}>
                      <Text
                        style={{
                          fontSize: 13,
                          fontWeight: "800",
                          color: displayPnl >= 0 ? palette.success : palette.danger,
                        }}
                      >
                        {displayPnl >= 0 ? "+" : ""}
                        {displayPnl.toFixed(2)}
                        {isOpen && p.pnlSource === "binance" ? " •" : ""}
                      </Text>
                      {isOpen && typeof p.unrealizedPct === "number" && (
                        <Text
                          style={{
                            fontSize: 10,
                            color: p.unrealizedPct >= 0 ? palette.success : palette.danger,
                          }}
                        >
                          {p.unrealizedPct >= 0 ? "+" : ""}
                          {p.unrealizedPct.toFixed(2)}%
                        </Text>
                      )}
                    </View>
                  </View>
                  <Text style={{ fontSize: 11, color: palette.textSubtle, marginTop: 4 }}>
                    Entry {p.entryPrice.toFixed(2)}
                    {p.markPrice != null ? ` · Mark ${p.markPrice.toFixed(2)}` : ""} · Qty {p.quantity.toFixed(6)} · {p.status}
                  </Text>
                  <Text style={{ fontSize: 11, color: palette.textSubtle, marginTop: 2 }}>
                    SL {p.slPrice !== null ? p.slPrice.toFixed(2) : "—"} · TP{" "}
                    {p.tpPrice !== null ? p.tpPrice.toFixed(2) : "—"}
                  </Text>
                </View>
              );
            })}
          </View>
        )}
      </View>

      {/* Interval Reports */}
      <View style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]}>
        <Text style={[styles.cardTitle, { color: palette.text }]}>Interval Reports</Text>
        {reports.length === 0 ? (
          <Text style={{ color: palette.textSubtle, fontSize: 13, textAlign: "center", paddingVertical: 12 }}>
            No reports yet
          </Text>
        ) : (
          <View style={{ gap: 8 }}>
            {reports.slice(0, 10).map((r) => (
              <View
                key={r.id}
                style={[styles.runCard, { backgroundColor: palette.surfaceAlt, borderColor: palette.border }]}
              >
                <View style={styles.rowBetween}>
                  <Text style={{ fontSize: 13, fontWeight: "700", color: palette.text }}>
                    {r.balance.toFixed(2)} USDT
                  </Text>
                  <Text
                    style={{
                      fontSize: 13,
                      fontWeight: "700",
                      color: r.pnl4h >= 0 ? palette.success : palette.danger,
                    }}
                  >
                    {r.pnl4h >= 0 ? "+" : ""}
                    {r.pnl4h.toFixed(2)} PnL
                  </Text>
                </View>
                <Text style={{ fontSize: 11, color: palette.textSubtle, marginTop: 3 }}>
                  Open {r.openPositions} · {new Date(r.createdAt).toLocaleString()}
                </Text>
              </View>
            ))}
          </View>
        )}
      </View>

      {/* Coin Picker Modal */}
      <Modal visible={symbolModalOpen} animationType="slide" transparent>
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalSheet, { backgroundColor: palette.surface, borderColor: palette.border }]}>
            <View style={styles.rowBetween}>
              <Text style={[styles.cardTitle, { color: palette.text }]}>Select USDT Pair</Text>
              <TouchableOpacity onPress={() => setSymbolModalOpen(false)}>
                <Text style={{ color: palette.primary, fontWeight: "700" }}>Close</Text>
              </TouchableOpacity>
            </View>
            <TextInput
              value={symbolQuery}
              onChangeText={setSymbolQuery}
              autoCapitalize="characters"
              placeholder="Search e.g. SOL, BTC, ETH…"
              placeholderTextColor={palette.textSubtle}
              style={[styles.input, { backgroundColor: palette.inputBg, borderColor: palette.border, color: palette.text }]}
            />
            <FlatList
              data={filteredSymbols}
              keyExtractor={(item) => item}
              style={{ maxHeight: 360 }}
              renderItem={({ item }) => (
                <TouchableOpacity
                  onPress={() => {
                    setSelectedSymbol(item);
                    setSymbolModalOpen(false);
                    setSymbolQuery("");
                  }}
                  style={[
                    styles.symbolRow,
                    {
                      borderBottomColor: palette.border,
                      backgroundColor: item === selectedSymbol ? palette.surfaceAccent : "transparent",
                    },
                  ]}
                >
                  <Text style={{ color: palette.text, fontWeight: item === selectedSymbol ? "800" : "500" }}>
                    {item}
                  </Text>
                  {item === selectedSymbol && <Text style={{ color: palette.primary }}>✓</Text>}
                </TouchableOpacity>
              )}
            />
          </View>
        </View>
      </Modal>

      {/* Agent Step Detail Modal */}
      <Modal visible={Boolean(selectedStep)} animationType="fade" transparent>
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalSheet, { backgroundColor: palette.surface, borderColor: palette.border }]}>
            {selectedStep && (
              <ScrollView style={{ maxHeight: 480 }} contentContainerStyle={{ gap: 10 }}>
                <View style={styles.rowBetween}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <Text style={[styles.cardTitle, { color: palette.text }]}>
                      {AGENT_LABELS[selectedStep.agent] ?? selectedStep.agent}
                    </Text>
                    <Text
                      style={{
                        fontWeight: "800",
                        color:
                          selectedStep.agent === "scanner"
                            ? palette.primary
                            : sideColor(selectedStep.side),
                      }}
                    >
                      {selectedStep.agent === "scanner"
                        ? `PICK ${selectedStep.symbol}`
                        : selectedStep.side}
                    </Text>
                  </View>
                  <TouchableOpacity onPress={() => setSelectedStep(null)}>
                    <Text style={{ color: palette.primary, fontWeight: "700" }}>Done</Text>
                  </TouchableOpacity>
                </View>

                <Text style={{ fontSize: 12, color: palette.textMuted }}>
                  {selectedStep.symbol} · Conf {selectedStep.confidence.toFixed(2)} ·{" "}
                  {new Date(selectedStep.createdAt).toLocaleString()}
                </Text>
                <Text style={{ fontSize: 12, color: palette.primary, fontWeight: "600" }}>
                  Model: {selectedStep.model ?? "none (non-LLM)"}
                  {selectedStep.latencyMs != null ? ` · ${selectedStep.latencyMs}ms` : ""}
                </Text>

                {selectedStep.agent !== "execution" && (
                  <View style={styles.tokenWrap}>
                    <Text style={[styles.tokenPill, { backgroundColor: palette.surfaceAlt, color: palette.textMuted }]}>
                      in {fmtTokens(selectedStep.inputTokens)}
                    </Text>
                    <Text style={[styles.tokenPill, { backgroundColor: palette.surfaceAlt, color: palette.textMuted }]}>
                      out {fmtTokens(selectedStep.outputTokens)}
                    </Text>
                    <Text style={[styles.tokenPill, { backgroundColor: palette.surfaceAlt, color: palette.textMuted }]}>
                      think {fmtTokens(selectedStep.thoughtTokens)}
                    </Text>
                    <Text style={[styles.tokenPill, { backgroundColor: palette.surfaceAccent, color: palette.primary }]}>
                      total {fmtTokens(selectedStep.totalTokens)}
                    </Text>
                    <Text style={[styles.tokenPill, { backgroundColor: palette.successBg, color: palette.success }]}>
                      cost {fmtCost(selectedStep.costUsd)}
                    </Text>
                  </View>
                )}

                <View style={[styles.detailBox, { backgroundColor: palette.surfaceAlt, borderColor: palette.border }]}>
                  <Text style={[styles.tinyLabel, { color: palette.textSubtle, marginBottom: 4 }]}>
                    Reasoning
                  </Text>
                  <Text style={{ fontSize: 13, lineHeight: 19, color: palette.text }}>
                    {selectedStep.reasoning}
                  </Text>
                </View>

                {selectedStep.prompt && (
                  <>
                    <TouchableOpacity onPress={() => setShowPrompt((v) => !v)}>
                      <Text style={{ fontSize: 12, color: palette.primary, fontWeight: "700" }}>
                        {showPrompt ? "Hide Prompt" : "Show Prompt Sent"}
                      </Text>
                    </TouchableOpacity>
                    {showPrompt && (
                      <View style={[styles.detailBox, { backgroundColor: palette.inputBg, borderColor: palette.border }]}>
                        <Text style={{ fontSize: 11, lineHeight: 16, color: palette.textMuted }}>
                          {selectedStep.prompt}
                        </Text>
                      </View>
                    )}
                  </>
                )}
              </ScrollView>
            )}
          </View>
        </View>
      </Modal>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 14, gap: 12, paddingBottom: 32 },
  card: { borderRadius: 18, borderWidth: 1, padding: 14, gap: 10 },
  cardTitle: { fontSize: 16, fontWeight: "800" },
  rowBetween: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  twoCol: { flexDirection: "row", gap: 8 },
  tinyLabel: { fontSize: 10, fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.5 },
  selectBox: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  modeRow: {
    flexDirection: "row",
    borderWidth: 1,
    borderRadius: 10,
    padding: 2,
    gap: 2,
  },
  modeBtn: {
    flex: 1,
    paddingVertical: 7,
    borderRadius: 8,
    alignItems: "center",
  },
  input: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 13,
  },
  chip: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  actionBtn: {
    flex: 1,
    borderRadius: 12,
    paddingVertical: 11,
    alignItems: "center",
    justifyContent: "center",
  },
  actionBtnText: { color: "#fff", fontWeight: "700", fontSize: 14 },
  divider: { borderTopWidth: 1, paddingTop: 10, marginTop: 2 },
  smallBtn: {
    borderWidth: 1,
    borderRadius: 9,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  kpiGrid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  kpiCard: {
    width: "48.8%",
    borderRadius: 14,
    borderWidth: 1,
    padding: 12,
  },
  kpiValue: { fontSize: 20, fontWeight: "800", marginTop: 4 },
  balanceRow: { flexDirection: "row", gap: 8 },
  balCard: { flex: 1, borderRadius: 12, borderWidth: 1, padding: 10 },
  balTotal: { borderRadius: 12, borderWidth: 1, padding: 12 },
  badge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
  },
  runCard: { borderRadius: 12, borderWidth: 1, padding: 10 },
  miniTag: {
    fontSize: 9,
    fontWeight: "800",
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    overflow: "hidden",
  },
  stepPill: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 5,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.65)",
    justifyContent: "center",
    padding: 18,
  },
  modalSheet: {
    borderRadius: 20,
    borderWidth: 1,
    padding: 16,
    gap: 10,
  },
  symbolRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingVertical: 12,
    paddingHorizontal: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  tokenWrap: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  tokenPill: { fontSize: 11, fontWeight: "600", paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8, overflow: "hidden" },
  detailBox: { borderRadius: 12, borderWidth: 1, padding: 10 },
});
