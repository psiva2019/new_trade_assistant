import { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import type { Palette, ThemeMode } from "../theme";
import { apiGet, apiPost, apiPut, getApiUrl, setApiUrl } from "../api";

interface Props {
  palette: Palette;
  themeMode: ThemeMode;
  faceIdEnabled: boolean;
  onToggleTheme: () => void;
  onToggleFaceId: (enabled: boolean) => void;
  onSaved: () => void;
  onSignOut: () => void;
}

export function SettingsScreen({
  palette,
  themeMode,
  faceIdEnabled,
  onToggleTheme,
  onToggleFaceId,
  onSaved,
  onSignOut,
}: Props) {
  const [settings, setSettings] = useState<any>({});
  const [secrets, setSecrets] = useState({
    binanceApiKey: "",
    binanceApiSecret: "",
    binanceFuturesApiKey: "",
    binanceFuturesApiSecret: "",
    aiApiKey: "",
  });
  const [serverUrl, setServerUrl] = useState(getApiUrl());
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    apiGet("/api/settings")
      .then((data) => setSettings(data ?? {}))
      .catch((err) => Alert.alert("Load error", err?.message ?? "Failed to load settings"))
      .finally(() => setLoading(false));
  }, []);

  const togglePause = async (paused: boolean) => {
    try {
      await apiPost("/api/settings/pause", { paused });
      setSettings((s: any) => ({ ...s, paused }));
      onSaved();
    } catch (err: any) {
      Alert.alert("Kill-switch error", err?.message ?? "Could not update pause state");
    }
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await setApiUrl(serverUrl);
      await apiPut("/api/settings", {
        binanceMode: settings.binanceMode || "SPOT",
        testnet: settings.testnet !== false,
        aiBaseUrl: settings.aiBaseUrl?.trim() || undefined,
        aiModel: settings.aiModel?.trim() || undefined,
        aiFallbackModel: settings.aiFallbackModel?.trim() || undefined,
        aiTemperature: Number(settings.aiTemperature ?? 0.7),
        riskMaxAllocationPct: Number(settings.riskMaxAllocationPct ?? 10),
        riskMaxOpenPositions: Math.max(1, Math.floor(Number(settings.riskMaxOpenPositions ?? 5))),
        riskMaxLeverage: Math.max(1, Math.floor(Number(settings.riskMaxLeverage ?? 5))),
        riskDailyDrawdownKillPct: Number(settings.riskDailyDrawdownKillPct ?? 5),
        riskSlPct: Number(settings.riskSlPct ?? 2),
        riskTpPct: Number(settings.riskTpPct ?? 4),
        ntfyTopic: settings.ntfyTopic?.trim() || undefined,
        ...(secrets.binanceApiKey.trim() ? { binanceApiKey: secrets.binanceApiKey.trim() } : {}),
        ...(secrets.binanceApiSecret.trim() ? { binanceApiSecret: secrets.binanceApiSecret.trim() } : {}),
        ...(secrets.binanceFuturesApiKey.trim()
          ? { binanceFuturesApiKey: secrets.binanceFuturesApiKey.trim() }
          : {}),
        ...(secrets.binanceFuturesApiSecret.trim()
          ? { binanceFuturesApiSecret: secrets.binanceFuturesApiSecret.trim() }
          : {}),
        ...(secrets.aiApiKey.trim() ? { aiApiKey: secrets.aiApiKey.trim() } : {}),
      });
      setSecrets({
        binanceApiKey: "",
        binanceApiSecret: "",
        binanceFuturesApiKey: "",
        binanceFuturesApiSecret: "",
        aiApiKey: "",
      });
      onSaved();
      Alert.alert("Saved", "Settings updated successfully.");
    } catch (err: any) {
      Alert.alert("Save failed", err?.message ?? "Could not save settings");
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <View style={[styles.center, { backgroundColor: palette.bg }]}>
        <ActivityIndicator color={palette.primary} />
      </View>
    );
  }

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: palette.bg }}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
    >
      {/* Kill Switch & Mode */}
      <View style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]}>
        <Text style={[styles.cardTitle, { color: palette.text }]}>Trading Controls</Text>

        <View style={styles.switchRow}>
          <View style={{ flex: 1 }}>
            <Text style={{ color: palette.text, fontWeight: "700", fontSize: 14 }}>
              Pause Trading (Kill-Switch)
            </Text>
            <Text style={{ color: palette.textSubtle, fontSize: 11 }}>
              Blocks all new analysis execution &amp; auto-pick cycles
            </Text>
          </View>
          <Switch
            value={Boolean(settings.paused)}
            onValueChange={togglePause}
            trackColor={{ false: palette.surfaceAlt, true: palette.danger }}
          />
        </View>

        <View style={styles.switchRow}>
          <View style={{ flex: 1 }}>
            <Text style={{ color: palette.text, fontWeight: "700", fontSize: 14 }}>Testnet Mode</Text>
            <Text style={{ color: palette.textSubtle, fontSize: 11 }}>
              Use Binance Spot/Futures Testnet endpoints
            </Text>
          </View>
          <Switch
            value={settings.testnet !== false}
            onValueChange={(v) => setSettings({ ...settings, testnet: v })}
            trackColor={{ false: palette.surfaceAlt, true: palette.primary }}
          />
        </View>

        <Text style={[styles.tinyLabel, { color: palette.textSubtle }]}>Binance Mode</Text>
        <View style={[styles.segmented, { backgroundColor: palette.surfaceAlt, borderColor: palette.border }]}>
          {(["SPOT", "FUTURES", "BOTH"] as const).map((m) => {
            const active = (settings.binanceMode || "SPOT") === m;
            return (
              <TouchableOpacity
                key={m}
                onPress={() => setSettings({ ...settings, binanceMode: m })}
                style={[styles.segBtn, active && { backgroundColor: palette.primary }]}
              >
                <Text style={{ fontSize: 12, fontWeight: "700", color: active ? "#fff" : palette.textMuted }}>
                  {m}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
      </View>

      {/* Binance Keys */}
      <View style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]}>
        <Text style={[styles.cardTitle, { color: palette.text }]}>Binance API Keys</Text>
        <Field label="Spot API Key" value={secrets.binanceApiKey} onChange={(v) => setSecrets({ ...secrets, binanceApiKey: v })} placeholder={settings.binanceApiKey ? "Saved — blank to keep" : "Required"} palette={palette} />
        <Field label="Spot API Secret" value={secrets.binanceApiSecret} onChange={(v) => setSecrets({ ...secrets, binanceApiSecret: v })} placeholder={settings.binanceApiSecret ? "Saved — blank to keep" : "Required"} secure palette={palette} />
        <Field label="Futures API Key (Testnet separate)" value={secrets.binanceFuturesApiKey} onChange={(v) => setSecrets({ ...secrets, binanceFuturesApiKey: v })} placeholder={settings.binanceFuturesApiKey ? "Saved — blank to keep" : "Optional on Mainnet"} palette={palette} />
        <Field label="Futures API Secret (Testnet separate)" value={secrets.binanceFuturesApiSecret} onChange={(v) => setSecrets({ ...secrets, binanceFuturesApiSecret: v })} placeholder={settings.binanceFuturesApiSecret ? "Saved — blank to keep" : "Optional on Mainnet"} secure palette={palette} />
      </View>

      {/* AI Provider */}
      <View style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]}>
        <Text style={[styles.cardTitle, { color: palette.text }]}>AI Provider (Gemini / OpenAI)</Text>
        <Field label="AI Base URL" value={settings.aiBaseUrl || ""} onChange={(v) => setSettings({ ...settings, aiBaseUrl: v })} placeholder="https://generativelanguage.googleapis.com" palette={palette} />
        <Field label="Primary Model" value={settings.aiModel || ""} onChange={(v) => setSettings({ ...settings, aiModel: v })} placeholder="gemini-helium" palette={palette} />
        <Field label="Fallback Model" value={settings.aiFallbackModel || ""} onChange={(v) => setSettings({ ...settings, aiFallbackModel: v })} placeholder="gemini-3.5-flash-lite" palette={palette} />
        <Field label="AI API Key" value={secrets.aiApiKey} onChange={(v) => setSecrets({ ...secrets, aiApiKey: v })} placeholder={settings.aiApiKey ? "Saved — blank to keep" : "Enter API key"} secure palette={palette} />
      </View>

      {/* Risk Rules */}
      <View style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]}>
        <Text style={[styles.cardTitle, { color: palette.text }]}>Risk Rules</Text>
        <View style={styles.twoCol}>
          <View style={{ flex: 1 }}>
            <Field label="Max Alloc %" value={String(settings.riskMaxAllocationPct ?? 10)} onChange={(v) => setSettings({ ...settings, riskMaxAllocationPct: v })} keyboard="numeric" palette={palette} />
          </View>
          <View style={{ flex: 1 }}>
            <Field label="Max Positions" value={String(settings.riskMaxOpenPositions ?? 5)} onChange={(v) => setSettings({ ...settings, riskMaxOpenPositions: v })} keyboard="number-pad" palette={palette} />
          </View>
        </View>
        <View style={styles.twoCol}>
          <View style={{ flex: 1 }}>
            <Field label="Max Leverage" value={String(settings.riskMaxLeverage ?? 5)} onChange={(v) => setSettings({ ...settings, riskMaxLeverage: v })} keyboard="number-pad" palette={palette} />
          </View>
          <View style={{ flex: 1 }}>
            <Field label="Drawdown Kill %" value={String(settings.riskDailyDrawdownKillPct ?? 5)} onChange={(v) => setSettings({ ...settings, riskDailyDrawdownKillPct: v })} keyboard="numeric" palette={palette} />
          </View>
        </View>
        <View style={styles.twoCol}>
          <View style={{ flex: 1 }}>
            <Field label="Stop Loss %" value={String(settings.riskSlPct ?? 2)} onChange={(v) => setSettings({ ...settings, riskSlPct: v })} keyboard="numeric" palette={palette} />
          </View>
          <View style={{ flex: 1 }}>
            <Field label="Take Profit %" value={String(settings.riskTpPct ?? 4)} onChange={(v) => setSettings({ ...settings, riskTpPct: v })} keyboard="numeric" palette={palette} />
          </View>
        </View>
      </View>

      <TouchableOpacity
        onPress={handleSave}
        disabled={saving}
        style={[styles.primaryBtn, { backgroundColor: palette.primary, opacity: saving ? 0.7 : 1 }]}
      >
        <Text style={styles.primaryBtnText}>{saving ? "Saving…" : "Save Changes"}</Text>
      </TouchableOpacity>

      {/* iPhone App Preferences */}
      <View style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]}>
        <Text style={[styles.cardTitle, { color: palette.text }]}>iPhone App</Text>
        <Field label="API Server URL" value={serverUrl} onChange={setServerUrl} placeholder="https://h7nda-3000.aiccloud.online" palette={palette} />
        <View style={styles.switchRow}>
          <Text style={{ color: palette.text, fontWeight: "600", fontSize: 14 }}>Face ID Lock</Text>
          <Switch value={faceIdEnabled} onValueChange={onToggleFaceId} trackColor={{ false: palette.surfaceAlt, true: palette.primary }} />
        </View>
        <View style={styles.switchRow}>
          <Text style={{ color: palette.text, fontWeight: "600", fontSize: 14 }}>
            Theme ({themeMode === "black" ? "Black" : "Light"})
          </Text>
          <TouchableOpacity
            onPress={onToggleTheme}
            style={[styles.smallBtn, { backgroundColor: palette.surfaceAlt, borderColor: palette.border }]}
          >
            <Text style={{ color: palette.text, fontWeight: "600", fontSize: 12 }}>
              Switch to {themeMode === "black" ? "Light" : "Black"}
            </Text>
          </TouchableOpacity>
        </View>
        <Field
          label="ntfy.sh Topic (free iPhone lock-screen push)"
          value={settings.ntfyTopic || ""}
          onChange={(v) => setSettings({ ...settings, ntfyTopic: v })}
          placeholder="e.g. my-secret-binance-agent-987"
          palette={palette}
        />
        <Text style={{ fontSize: 11, color: palette.textSubtle, lineHeight: 15 }}>
          Install free ntfy app on iPhone and subscribe to this topic for instant lock-screen alerts on entries, TP/SL hits, and Auto Runs (no paid Apple Developer account needed).
        </Text>
        <TouchableOpacity
          onPress={async () => {
            try {
              const res = await apiPost("/api/settings/push-test", {});
              const parts: string[] = [];
              if (res?.saved) parts.push("in-app banner queued");
              if (res?.ntfySent) parts.push("ntfy push sent");
              else if (res?.ntfyError) parts.push(`ntfy failed (${res.ntfyError})`);
              else if (!res?.ntfyConfigured) parts.push("ntfy topic not saved yet — tap Save Changes first");
              if (res?.expoSent) parts.push("Expo push sent");
              Alert.alert("Test Sent", parts.join(" · ") || "Triggered.");
            } catch (err: any) {
              Alert.alert("Push error", err?.message ?? "Could not send test alert.");
            }
          }}
          style={[styles.smallBtn, { backgroundColor: palette.surfaceAccent, borderColor: palette.primary, alignItems: "center", paddingVertical: 10 }]}
        >
          <Text style={{ color: palette.primary, fontWeight: "700", fontSize: 13 }}>
            Send Test Notification
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          onPress={onSignOut}
          style={[styles.signOutBtn, { backgroundColor: palette.dangerBg, borderColor: palette.danger }]}
        >
          <Text style={{ color: palette.danger, fontWeight: "700", fontSize: 14 }}>Sign Out</Text>
        </TouchableOpacity>
      </View>
    </ScrollView>
  );
}

function Field({
  label,
  value,
  onChange,
  placeholder,
  secure,
  keyboard,
  palette,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  secure?: boolean;
  keyboard?: "default" | "numeric" | "number-pad";
  palette: Palette;
}) {
  return (
    <View style={{ gap: 4 }}>
      <Text style={[styles.tinyLabel, { color: palette.textSubtle }]}>{label}</Text>
      <TextInput
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={palette.textSubtle}
        secureTextEntry={secure}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType={keyboard ?? "default"}
        style={[
          styles.input,
          { backgroundColor: palette.inputBg, borderColor: palette.border, color: palette.text },
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, justifyContent: "center", alignItems: "center" },
  content: { padding: 14, gap: 12, paddingBottom: 36 },
  card: { borderRadius: 18, borderWidth: 1, padding: 14, gap: 10 },
  cardTitle: { fontSize: 16, fontWeight: "800" },
  tinyLabel: { fontSize: 10, fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.5 },
  input: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 9,
    fontSize: 13,
  },
  twoCol: { flexDirection: "row", gap: 8 },
  switchRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  segmented: { flexDirection: "row", borderWidth: 1, borderRadius: 10, padding: 3, gap: 3 },
  segBtn: { flex: 1, paddingVertical: 8, borderRadius: 8, alignItems: "center" },
  primaryBtn: { borderRadius: 14, paddingVertical: 14, alignItems: "center" },
  primaryBtnText: { color: "#fff", fontSize: 15, fontWeight: "800" },
  smallBtn: { borderWidth: 1, borderRadius: 9, paddingHorizontal: 12, paddingVertical: 6 },
  signOutBtn: { borderWidth: 1, borderRadius: 12, paddingVertical: 12, alignItems: "center", marginTop: 4 },
});
