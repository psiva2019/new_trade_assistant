import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  AppState,
  SafeAreaView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { StatusBar } from "expo-status-bar";
import * as LocalAuthentication from "expo-local-authentication";
import * as Notifications from "expo-notifications";
import {
  apiGet,
  apiPost,
  clearToken,
  loadClientPrefs,
  saveFaceIdPref,
  saveThemePref,
} from "./src/api";

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

async function registerExpoPushToken() {
  try {
    const existing = await Notifications.getPermissionsAsync();
    let finalStatus = existing.status;
    if (finalStatus !== "granted") {
      const req = await Notifications.requestPermissionsAsync();
      finalStatus = req.status;
    }
    if (finalStatus !== "granted") return;
    const tokenObj = await Notifications.getExpoPushTokenAsync();
    if (tokenObj?.data) {
      await apiPost("/api/settings/push-token", { token: tokenObj.data });
    }
  } catch {
    // Push tokens are unavailable on simulators or before EAS project config; fail silently
  }
}
import { getPalette, type ThemeMode } from "./src/theme";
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
} from "./src/types";
import { LoginScreen } from "./src/screens/LoginScreen";
import { DashboardScreen } from "./src/screens/DashboardScreen";
import { AgentsScreen } from "./src/screens/AgentsScreen";
import { SettingsScreen } from "./src/screens/SettingsScreen";

type Tab = "dashboard" | "agents" | "settings";

export default function App() {
  const [booted, setBooted] = useState(false);
  const [apiUrl, setApiUrlState] = useState("https://h7nda-3000.aiccloud.online");
  const [hasToken, setHasToken] = useState(false);
  const [themeMode, setThemeMode] = useState<ThemeMode>("black");
  const [faceIdEnabled, setFaceIdEnabled] = useState(false);
  const [unlocked, setUnlocked] = useState(true);
  const [activeTab, setActiveTab] = useState<Tab>("dashboard");

  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [positions, setPositions] = useState<Position[]>([]);
  const [reports, setReports] = useState<Report[]>([]);
  const [balances, setBalances] = useState<BinanceBalances | null>(null);
  const [livePnl, setLivePnl] = useState<BinancePnl | null>(null);
  const [autoPickStatus, setAutoPickStatus] = useState<AutoPickStatus | null>(null);
  const [agentPerf, setAgentPerf] = useState<AgentPerformance | null>(null);
  const [activeRuns, setActiveRuns] = useState<ActiveRun[]>([]);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [refreshing, setRefreshing] = useState(false);
  const inFlightRef = useRef(false);
  const seenNotifIdsRef = useRef<Set<string> | null>(null);

  const palette = getPalette(themeMode);

  const promptFaceId = useCallback(async () => {
    try {
      const hasHw = await LocalAuthentication.hasHardwareAsync();
      const enrolled = await LocalAuthentication.isEnrolledAsync();
      if (!hasHw || !enrolled) {
        setUnlocked(true);
        return;
      }
      const res = await LocalAuthentication.authenticateAsync({
        promptMessage: "Unlock Binance Trader",
      });
      setUnlocked(res.success);
      if (!res.success) {
        Alert.alert("Locked", "Face ID authentication is required to open the app.");
      }
    } catch {
      setUnlocked(true);
    }
  }, []);

  useEffect(() => {
    loadClientPrefs()
      .then(async (prefs) => {
        setApiUrlState(prefs.apiUrl);
        setThemeMode(prefs.theme);
        setFaceIdEnabled(prefs.faceIdEnabled);
        setHasToken(Boolean(prefs.token));
        if (prefs.token && prefs.faceIdEnabled) {
          setUnlocked(false);
          await promptFaceId();
        }
      })
      .finally(() => setBooted(true));
  }, [promptFaceId]);

  const loadData = useCallback(async (opts?: { silent?: boolean; forceBalances?: boolean }) => {
    if (!hasToken || inFlightRef.current) return;
    inFlightRef.current = true;
    if (!opts?.silent) setRefreshing(true);
    try {
      const balUrl = opts?.forceBalances ? "/api/binance/balances?force=1" : "/api/binance/balances";
      const pnlUrl = opts?.forceBalances ? "/api/binance/pnl?force=1" : "/api/binance/pnl";
      const [d, p, r, a, b, pnlRes, ap, nf] = await Promise.all([
        apiGet("/api/decisions?limit=100"),
        apiGet("/api/positions?limit=50"),
        apiGet("/api/reports?limit=20"),
        apiGet("/api/agents/performance"),
        apiGet(balUrl).catch((err: any) => ({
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
        apiGet("/api/notifications?limit=20").catch(() => ({ notifications: [] })),
      ]);
      setDecisions(d.decisions || []);
      setPositions(p.positions || []);
      setReports(r.reports || []);
      setAgentPerf(a?.ok ? a : null);
      setBalances(b as BinanceBalances);
      setLivePnl(pnlRes as BinancePnl);
      setAutoPickStatus(ap as AutoPickStatus);

      // Fire native iOS local notification banners for newly arrived events (works on free Personal Teams)
      const incoming: Array<{ id: string; title: string; body: string }> = nf?.notifications || [];
      if (seenNotifIdsRef.current === null) {
        seenNotifIdsRef.current = new Set(incoming.map((n) => n.id));
      } else {
        for (const item of [...incoming].reverse()) {
          if (!seenNotifIdsRef.current.has(item.id)) {
            seenNotifIdsRef.current.add(item.id);
            void Notifications.scheduleNotificationAsync({
              content: {
                title: item.title,
                body: item.body,
                sound: "default",
              },
              trigger: null,
            }).catch(() => {});
          }
        }
      }
    } catch (err: any) {
      if (!opts?.silent) {
        Alert.alert("Sync error", err?.message ?? "Could not reach server");
      }
    } finally {
      inFlightRef.current = false;
      setRefreshing(false);
    }
  }, [hasToken]);

  useEffect(() => {
    if (hasToken && unlocked) {
      void loadData();
      void registerExpoPushToken();
    }
  }, [hasToken, unlocked, loadData]);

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

  useEffect(() => {
    if (!hasToken || !unlocked) return;
    const intervalMs = hasRunningRuns ? 1500 : 10000;
    const id = setInterval(() => {
      if (AppState.currentState !== "active") return;
      setNowMs(Date.now());
      void loadData({ silent: true });
    }, intervalMs);
    return () => clearInterval(id);
  }, [hasToken, unlocked, hasRunningRuns, loadData]);

  const handleToggleTheme = () => {
    const next: ThemeMode = themeMode === "black" ? "light" : "black";
    setThemeMode(next);
    void saveThemePref(next);
  };

  const handleToggleFaceId = (enabled: boolean) => {
    setFaceIdEnabled(enabled);
    void saveFaceIdPref(enabled);
  };

  const handleSignOut = async () => {
    await clearToken();
    setHasToken(false);
    setDecisions([]);
    setPositions([]);
    setReports([]);
    setBalances(null);
    setLivePnl(null);
    setAutoPickStatus(null);
    setActiveRuns([]);
  };

  if (!booted) {
    return (
      <View style={[styles.center, { backgroundColor: palette.bg }]}>
        <ActivityIndicator color={palette.primary} />
      </View>
    );
  }

  if (!hasToken) {
    return (
      <SafeAreaView style={[styles.safe, { backgroundColor: palette.bg }]}>
        <StatusBar style={themeMode === "black" ? "light" : "dark"} />
        <LoginScreen
          palette={palette}
          initialApiUrl={apiUrl}
          onAuthenticated={(url) => {
            setApiUrlState(url);
            setHasToken(true);
            setUnlocked(true);
          }}
        />
      </SafeAreaView>
    );
  }

  if (!unlocked) {
    return (
      <SafeAreaView style={[styles.center, { backgroundColor: palette.bg }]}>
        <StatusBar style={themeMode === "black" ? "light" : "dark"} />
        <Text style={{ color: palette.text, fontSize: 20, fontWeight: "800", marginBottom: 14 }}>
          Binance Trader Locked
        </Text>
        <TouchableOpacity
          onPress={promptFaceId}
          style={[styles.unlockBtn, { backgroundColor: palette.primary }]}
        >
          <Text style={{ color: "#fff", fontWeight: "700", fontSize: 15 }}>Unlock with Face ID</Text>
        </TouchableOpacity>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: palette.bg }]}>
      <StatusBar style={themeMode === "black" ? "light" : "dark"} />

      {/* Top Header */}
      <View style={[styles.header, { backgroundColor: palette.surface, borderBottomColor: palette.border }]}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View style={[styles.logoDot, { backgroundColor: palette.primary }]}>
            <Text style={{ color: "#fff", fontWeight: "800", fontSize: 11 }}>BT</Text>
          </View>
          <View>
            <Text style={{ color: palette.text, fontWeight: "800", fontSize: 16 }}>Binance Trader</Text>
            <Text style={{ color: palette.textSubtle, fontSize: 10 }}>
              {balances?.binanceMode ?? "SPOT"} · {balances?.testnet === false ? "Mainnet" : "Testnet"}
            </Text>
          </View>
        </View>
        <TouchableOpacity
          onPress={handleToggleTheme}
          style={[styles.themeBtn, { backgroundColor: palette.surfaceAlt, borderColor: palette.border }]}
        >
          <Text style={{ color: palette.text, fontSize: 12, fontWeight: "700" }}>
            {themeMode === "black" ? "☀ Light" : "☾ Black"}
          </Text>
        </TouchableOpacity>
      </View>

      {/* Active Screen */}
      <View style={{ flex: 1 }}>
        {activeTab === "dashboard" && (
          <DashboardScreen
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
            onRefresh={loadData}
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
        {activeTab === "agents" && (
          <AgentsScreen
            palette={palette}
            agentPerf={agentPerf}
            decisionRuns={decisionRuns}
            refreshing={refreshing}
            onRefresh={() => loadData({ silent: true })}
          />
        )}
        {activeTab === "settings" && (
          <SettingsScreen
            palette={palette}
            themeMode={themeMode}
            faceIdEnabled={faceIdEnabled}
            onToggleTheme={handleToggleTheme}
            onToggleFaceId={handleToggleFaceId}
            onSaved={() => loadData({ silent: true, forceBalances: true })}
            onSignOut={handleSignOut}
          />
        )}
      </View>

      {/* Bottom Tab Bar */}
      <View style={[styles.tabBar, { backgroundColor: palette.tabBg, borderTopColor: palette.border }]}>
        {(
          [
            { key: "dashboard", label: "Dashboard", icon: "▤" },
            { key: "agents", label: "Agents", icon: "✦" },
            { key: "settings", label: "Settings", icon: "⚙" },
          ] as const
        ).map((tab) => {
          const active = activeTab === tab.key;
          return (
            <TouchableOpacity
              key={tab.key}
              onPress={() => setActiveTab(tab.key)}
              style={styles.tabItem}
            >
              <Text style={{ fontSize: 16, color: active ? palette.primary : palette.textSubtle }}>
                {tab.icon}
              </Text>
              <Text
                style={{
                  fontSize: 11,
                  fontWeight: active ? "800" : "500",
                  color: active ? palette.primary : palette.textSubtle,
                  marginTop: 2,
                }}
              >
                {tab.label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  center: { flex: 1, justifyContent: "center", alignItems: "center", padding: 20 },
  unlockBtn: { borderRadius: 12, paddingHorizontal: 22, paddingVertical: 12 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 1,
  },
  logoDot: { width: 30, height: 30, borderRadius: 9, alignItems: "center", justifyContent: "center" },
  themeBtn: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 5 },
  tabBar: {
    flexDirection: "row",
    borderTopWidth: 1,
    paddingTop: 8,
    paddingBottom: 6,
  },
  tabItem: { flex: 1, alignItems: "center", justifyContent: "center" },
});
