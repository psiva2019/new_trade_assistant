"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import type { Palette, ThemeMode } from "@/lib/theme";
import { apiGet, apiPost, apiPut } from "@/lib/api";

interface Props {
  palette: Palette;
  themeMode: ThemeMode;
  onToggleTheme: () => void;
  onSaved: () => void;
  onSignOut: () => void;
}

export function SettingsView({
  palette,
  themeMode,
  onToggleTheme,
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
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ text: string; isError?: boolean } | null>(null);
  const [testMsg, setTestMsg] = useState<{ text: string; isError?: boolean } | null>(null);

  const [pairCode, setPairCode] = useState<string | null>(null);
  const [pairExpiresSec, setPairExpiresSec] = useState<number>(0);
  const [pairBusy, setPairBusy] = useState(false);
  const [pairError, setPairError] = useState<string | null>(null);

  useEffect(() => {
    apiGet("/api/settings")
      .then((data) => setSettings(data ?? {}))
      .catch((err) => setMsg({ text: err?.message ?? "Failed to load settings", isError: true }))
      .finally(() => setLoading(false));
  }, []);

  const togglePause = async (paused: boolean) => {
    try {
      await apiPost("/api/settings/pause", { paused });
      setSettings((s: any) => ({ ...s, paused }));
      onSaved();
    } catch (err: any) {
      setMsg({ text: err?.message ?? "Could not update pause state", isError: true });
    }
  };

  const handleSave = async () => {
    setSaving(true);
    setMsg(null);
    try {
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
        ...(settings.ntfyTopic !== undefined ? { ntfyTopic: String(settings.ntfyTopic).trim() } : {}),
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
      setMsg({ text: "Settings saved successfully." });
    } catch (err: any) {
      setMsg({ text: err?.message ?? "Save failed", isError: true });
    } finally {
      setSaving(false);
    }
  };

  const handleGeneratePairCode = async () => {
    setPairBusy(true);
    setPairError(null);
    try {
      const res = await apiPost("/api/auth/pair/create", {});
      setPairCode(String(res.code));
      setPairExpiresSec(Number(res.expiresInSec ?? 300));
    } catch (err: any) {
      setPairError(err?.message ?? "Failed to generate code");
    } finally {
      setPairBusy(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-24">
        <Loader2 className="w-6 h-6 animate-spin" style={{ color: palette.primary }} />
      </div>
    );
  }

  return (
    <div className="p-3.5 space-y-3">
      {/* Trading Controls */}
      <div
        className="rounded-[18px] border p-3.5 space-y-3"
        style={{ backgroundColor: palette.surface, borderColor: palette.border }}
      >
        <h2 className="text-[16px] font-extrabold" style={{ color: palette.text }}>
          Trading Controls
        </h2>

        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-[14px] font-bold" style={{ color: palette.text }}>
              Pause Trading (Kill-Switch)
            </div>
            <div className="text-[11px]" style={{ color: palette.textSubtle }}>
              Blocks all new analysis execution &amp; auto-pick cycles
            </div>
          </div>
          <ToggleSwitch
            checked={Boolean(settings.paused)}
            onChange={togglePause}
            activeColor={palette.danger}
            inactiveColor={palette.surfaceAlt}
          />
        </div>

        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-[14px] font-bold" style={{ color: palette.text }}>
              Testnet Mode
            </div>
            <div className="text-[11px]" style={{ color: palette.textSubtle }}>
              Use Binance Spot/Futures Testnet endpoints
            </div>
          </div>
          <ToggleSwitch
            checked={settings.testnet !== false}
            onChange={(v) => setSettings({ ...settings, testnet: v })}
            activeColor={palette.primary}
            inactiveColor={palette.surfaceAlt}
          />
        </div>

        <div className="space-y-1.5">
          <div className="text-[10px] font-bold uppercase tracking-wider" style={{ color: palette.textSubtle }}>
            Binance Mode
          </div>
          <div
            className="grid grid-cols-3 rounded-[10px] border p-[3px] gap-[3px]"
            style={{ backgroundColor: palette.surfaceAlt, borderColor: palette.border }}
          >
            {(["SPOT", "FUTURES", "BOTH"] as const).map((m) => {
              const active = (settings.binanceMode || "SPOT") === m;
              return (
                <button
                  key={m}
                  type="button"
                  onClick={() => setSettings({ ...settings, binanceMode: m })}
                  className="py-2 rounded-[8px] text-[12px] font-bold transition"
                  style={{
                    backgroundColor: active ? palette.primary : "transparent",
                    color: active ? "#ffffff" : palette.textMuted,
                  }}
                >
                  {m}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Binance API Keys */}
      <div
        className="rounded-[18px] border p-3.5 space-y-2.5"
        style={{ backgroundColor: palette.surface, borderColor: palette.border }}
      >
        <h2 className="text-[16px] font-extrabold" style={{ color: palette.text }}>
          Binance API Keys
        </h2>
        <Field
          label="Spot API Key"
          value={secrets.binanceApiKey}
          onChange={(v) => setSecrets({ ...secrets, binanceApiKey: v })}
          placeholder={settings.binanceApiKey ? "Saved — blank to keep" : "Required"}
          palette={palette}
        />
        <Field
          label="Spot API Secret"
          value={secrets.binanceApiSecret}
          onChange={(v) => setSecrets({ ...secrets, binanceApiSecret: v })}
          placeholder={settings.binanceApiSecret ? "Saved — blank to keep" : "Required"}
          secure
          palette={palette}
        />
        <Field
          label="Futures API Key (Testnet separate)"
          value={secrets.binanceFuturesApiKey}
          onChange={(v) => setSecrets({ ...secrets, binanceFuturesApiKey: v })}
          placeholder={settings.binanceFuturesApiKey ? "Saved — blank to keep" : "Optional on Mainnet"}
          palette={palette}
        />
        <Field
          label="Futures API Secret (Testnet separate)"
          value={secrets.binanceFuturesApiSecret}
          onChange={(v) => setSecrets({ ...secrets, binanceFuturesApiSecret: v })}
          placeholder={settings.binanceFuturesApiSecret ? "Saved — blank to keep" : "Optional on Mainnet"}
          secure
          palette={palette}
        />
      </div>

      {/* AI Provider */}
      <div
        className="rounded-[18px] border p-3.5 space-y-2.5"
        style={{ backgroundColor: palette.surface, borderColor: palette.border }}
      >
        <h2 className="text-[16px] font-extrabold" style={{ color: palette.text }}>
          AI Provider (Gemini / OpenAI)
        </h2>
        <Field
          label="AI Base URL"
          value={settings.aiBaseUrl || ""}
          onChange={(v) => setSettings({ ...settings, aiBaseUrl: v })}
          placeholder="https://generativelanguage.googleapis.com"
          palette={palette}
        />
        <Field
          label="Primary Model"
          value={settings.aiModel || ""}
          onChange={(v) => setSettings({ ...settings, aiModel: v })}
          placeholder="gemini-helium"
          palette={palette}
        />
        <Field
          label="Fallback Model"
          value={settings.aiFallbackModel || ""}
          onChange={(v) => setSettings({ ...settings, aiFallbackModel: v })}
          placeholder="gemini-3.5-flash-lite"
          palette={palette}
        />
        <Field
          label="AI API Key"
          value={secrets.aiApiKey}
          onChange={(v) => setSecrets({ ...secrets, aiApiKey: v })}
          placeholder={settings.aiApiKey ? "Saved — blank to keep" : "Enter API key"}
          secure
          palette={palette}
        />
      </div>

      {/* Risk Rules */}
      <div
        className="rounded-[18px] border p-3.5 space-y-2.5"
        style={{ backgroundColor: palette.surface, borderColor: palette.border }}
      >
        <h2 className="text-[16px] font-extrabold" style={{ color: palette.text }}>
          Risk Rules
        </h2>
        <div className="grid grid-cols-2 gap-2">
          <Field
            label="Max Alloc %"
            type="number"
            value={String(settings.riskMaxAllocationPct ?? 10)}
            onChange={(v) => setSettings({ ...settings, riskMaxAllocationPct: v })}
            palette={palette}
          />
          <Field
            label="Max Positions"
            type="number"
            value={String(settings.riskMaxOpenPositions ?? 5)}
            onChange={(v) => setSettings({ ...settings, riskMaxOpenPositions: v })}
            palette={palette}
          />
          <Field
            label="Max Leverage"
            type="number"
            value={String(settings.riskMaxLeverage ?? 5)}
            onChange={(v) => setSettings({ ...settings, riskMaxLeverage: v })}
            palette={palette}
          />
          <Field
            label="Drawdown Kill %"
            type="number"
            value={String(settings.riskDailyDrawdownKillPct ?? 5)}
            onChange={(v) => setSettings({ ...settings, riskDailyDrawdownKillPct: v })}
            palette={palette}
          />
          <Field
            label="Stop Loss %"
            type="number"
            value={String(settings.riskSlPct ?? 2)}
            onChange={(v) => setSettings({ ...settings, riskSlPct: v })}
            palette={palette}
          />
          <Field
            label="Take Profit %"
            type="number"
            value={String(settings.riskTpPct ?? 4)}
            onChange={(v) => setSettings({ ...settings, riskTpPct: v })}
            palette={palette}
          />
        </div>
      </div>

      {msg && (
        <div
          className="rounded-xl border px-3 py-2.5 text-[12px] font-semibold"
          style={{
            backgroundColor: msg.isError ? palette.dangerBg : palette.successBg,
            borderColor: msg.isError ? palette.danger : palette.success,
            color: msg.isError ? palette.danger : palette.success,
          }}
        >
          {msg.text}
        </div>
      )}

      <button
        type="button"
        onClick={handleSave}
        disabled={saving}
        className="w-full rounded-[14px] py-3.5 text-[15px] font-extrabold text-white transition active:scale-[0.99] disabled:opacity-60"
        style={{ backgroundColor: palette.primary }}
      >
        {saving ? "Saving…" : "Save Changes"}
      </button>

      {/* Link iPhone App */}
      <div
        className="rounded-[18px] border p-3.5 space-y-2.5"
        style={{ backgroundColor: palette.surface, borderColor: palette.border }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-[15px] font-extrabold" style={{ color: palette.text }}>
              Link iPhone App
            </h2>
            <p className="text-[11px] mt-0.5" style={{ color: palette.textSubtle }}>
              One-time 6-digit code for the native iOS app.
            </p>
          </div>
          <button
            type="button"
            disabled={pairBusy}
            onClick={handleGeneratePairCode}
            className="shrink-0 rounded-[9px] border px-3 py-2 text-[11px] font-bold transition active:scale-95 disabled:opacity-60"
            style={{
              backgroundColor: palette.surfaceAlt,
              borderColor: palette.border,
              color: palette.text,
            }}
          >
            {pairBusy ? "..." : "Generate"}
          </button>
        </div>
        {pairError && (
          <div className="text-[11px]" style={{ color: palette.danger }}>
            {pairError}
          </div>
        )}
        {pairCode && (
          <div
            className="flex items-center justify-between rounded-xl border px-3.5 py-2.5"
            style={{ backgroundColor: palette.surfaceAccent, borderColor: palette.primary }}
          >
            <div>
              <div className="text-[9px] font-bold uppercase tracking-wider" style={{ color: palette.textSubtle }}>
                Expires in {Math.round(pairExpiresSec / 60)} min
              </div>
              <div
                className="text-[22px] font-extrabold font-mono tracking-[0.3em] mt-0.5"
                style={{ color: palette.primary }}
              >
                {pairCode}
              </div>
            </div>
            <button
              type="button"
              onClick={() => navigator.clipboard?.writeText(pairCode)}
              className="text-[12px] font-bold underline"
              style={{ color: palette.primary }}
            >
              Copy
            </button>
          </div>
        )}
      </div>

      {/* App Preferences & Notifications */}
      <div
        className="rounded-[18px] border p-3.5 space-y-3"
        style={{ backgroundColor: palette.surface, borderColor: palette.border }}
      >
        <h2 className="text-[16px] font-extrabold" style={{ color: palette.text }}>
          App &amp; Notifications
        </h2>

        <div className="flex items-center justify-between gap-2">
          <span className="text-[14px] font-semibold" style={{ color: palette.text }}>
            Theme ({themeMode === "black" ? "Black" : "Light"})
          </span>
          <button
            type="button"
            onClick={onToggleTheme}
            className="rounded-[9px] border px-3 py-1.5 text-[12px] font-bold transition active:scale-95"
            style={{
              backgroundColor: palette.surfaceAlt,
              borderColor: palette.border,
              color: palette.text,
            }}
          >
            Switch to {themeMode === "black" ? "Light" : "Black"}
          </button>
        </div>

        <Field
          label="ntfy.sh Topic (free iPhone lock-screen push)"
          value={settings.ntfyTopic || ""}
          onChange={(v) => setSettings({ ...settings, ntfyTopic: v })}
          placeholder="e.g. my-secret-binance-agent-987"
          palette={palette}
        />
        <p className="text-[11px] leading-snug" style={{ color: palette.textSubtle }}>
          Install the free ntfy app on iPhone and subscribe to this topic for instant lock-screen alerts on entries, TP/SL hits, and Auto Runs.
        </p>

        <button
          type="button"
          onClick={async () => {
            setTestMsg(null);
            try {
              const res = await apiPost("/api/settings/push-test", {});
              const parts: string[] = [];
              if (res?.saved) parts.push("in-app alert queued");
              if (res?.ntfySent) parts.push("ntfy push sent");
              else if (res?.ntfyError) parts.push(`ntfy failed (${res.ntfyError})`);
              else if (!res?.ntfyConfigured) parts.push("save an ntfy topic first");
              setTestMsg({ text: parts.join(" · ") || "Triggered." });
            } catch (err: any) {
              setTestMsg({ text: err?.message ?? "Test alert failed", isError: true });
            }
          }}
          className="w-full rounded-[10px] border py-2.5 text-[13px] font-bold transition active:scale-[0.99]"
          style={{
            backgroundColor: palette.surfaceAccent,
            borderColor: palette.primary,
            color: palette.primary,
          }}
        >
          Send Test Notification
        </button>

        {testMsg && (
          <div
            className="text-[11px] font-semibold"
            style={{ color: testMsg.isError ? palette.danger : palette.success }}
          >
            {testMsg.text}
          </div>
        )}

        <button
          type="button"
          onClick={onSignOut}
          className="w-full rounded-[12px] border py-3 text-[14px] font-extrabold transition active:scale-[0.99]"
          style={{
            backgroundColor: palette.dangerBg,
            borderColor: palette.danger,
            color: palette.danger,
          }}
        >
          Sign Out
        </button>
      </div>
    </div>
  );
}

function Field({
  label,
  value,
  onChange,
  placeholder,
  secure,
  type = "text",
  palette,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  secure?: boolean;
  type?: "text" | "number";
  palette: Palette;
}) {
  return (
    <div className="space-y-1 min-w-0">
      <label
        className="block text-[10px] font-bold uppercase tracking-wider truncate"
        style={{ color: palette.textSubtle }}
      >
        {label}
      </label>
      <input
        type={secure ? "password" : type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        autoCapitalize="none"
        autoCorrect="off"
        className="w-full rounded-[10px] border px-2.5 py-2 text-[13px] outline-none focus:ring-2 focus:ring-blue-500/50"
        style={{
          backgroundColor: palette.inputBg,
          borderColor: palette.border,
          color: palette.text,
        }}
      />
    </div>
  );
}

function ToggleSwitch({
  checked,
  onChange,
  activeColor,
  inactiveColor,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  activeColor: string;
  inactiveColor: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="relative shrink-0 w-12 h-7 rounded-full border transition-colors"
      style={{
        backgroundColor: checked ? activeColor : inactiveColor,
        borderColor: checked ? activeColor : "rgba(148,163,184,0.3)",
      }}
    >
      <span
        className="block w-5 h-5 rounded-full bg-white shadow transition-transform duration-200"
        style={{
          transform: checked ? "translateX(22px)" : "translateX(3px)",
        }}
      />
    </button>
  );
}
