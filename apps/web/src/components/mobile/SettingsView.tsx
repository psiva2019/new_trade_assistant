"use client";

import { useEffect, useState, type ReactNode } from "react";
import { ChevronDown, Loader2 } from "lucide-react";
import type { Palette, ThemeMode } from "@/lib/theme";
import { apiGet, apiPost, apiPut } from "@/lib/api";
import { InfoTip } from "./InfoTip";

interface Props {
  palette: Palette;
  themeMode: ThemeMode;
  onToggleTheme: () => void;
  onSaved: () => void;
  onSignOut: () => void;
}

type SectionKey = "trading" | "binance" | "ai" | "nova" | "risk" | "pair" | "prefs";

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
    novaAiApiKey: "",
  });
  const [openSections, setOpenSections] = useState<Record<SectionKey, boolean>>({
    trading: true,
    binance: false,
    ai: false,
    nova: false,
    risk: false,
    pair: false,
    prefs: false,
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

  const toggleSection = (key: SectionKey) => {
    setOpenSections((prev) => ({ ...prev, [key]: !prev[key] }));
  };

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
        novaAiBaseUrl: settings.novaAiBaseUrl?.trim() || "",
        novaAiModel: settings.novaAiModel?.trim() || undefined,
        novaAiFallbackModel: settings.novaAiFallbackModel?.trim() || undefined,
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
        ...(secrets.novaAiApiKey.trim() ? { novaAiApiKey: secrets.novaAiApiKey.trim() } : {}),
      });
      setSecrets({
        binanceApiKey: "",
        binanceApiSecret: "",
        binanceFuturesApiKey: "",
        binanceFuturesApiSecret: "",
        aiApiKey: "",
        novaAiApiKey: "",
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

  const tradingSummary = `${settings.binanceMode || "SPOT"} · ${settings.testnet !== false ? "Testnet" : "Mainnet"}${settings.paused ? " · PAUSED" : ""}`;
  const binanceSummary = settings.binanceApiKey
    ? `Spot saved${settings.binanceFuturesApiKey ? " · Futures saved" : ""}`
    : "Not configured";
  const aiSummary = settings.aiModel || (settings.aiApiKey ? "Key saved" : "Default");
  const novaSummary = settings.novaAiModel
    ? `${settings.novaAiModel} (dedicated)`
    : settings.novaAiApiKey
      ? "Dedicated key saved"
      : "Inherits main AI";
  const riskSummary = `${settings.riskMaxAllocationPct ?? 10}% · ${settings.riskMaxOpenPositions ?? 5} pos · ${settings.riskDailyDrawdownKillPct ?? 5}% kill`;
  const prefsSummary = `${themeMode === "black" ? "Black" : "Light"}${settings.ntfyTopic ? " · ntfy ON" : ""}`;

  return (
    <div className="p-3.5 space-y-2.5">
      {/* Trading Controls */}
      <CollapsibleSection
        title="Trading Controls"
        summary={tradingSummary}
        open={openSections.trading}
        onToggle={() => toggleSection("trading")}
        palette={palette}
      >
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[14px] font-bold" style={{ color: palette.text }}>
              <span>Pause Trading (Kill-Switch)</span>
              <InfoTip
                title="Pause Trading (Kill-Switch)"
                description="Stops all new Manual, Auto Pick, and Scheduler entries. Can be toggled manually or turned ON automatically if Drawdown Kill % triggers. Already-open SL/TP orders stay active on Binance."
                palette={palette}
              />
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
            <div className="flex items-center gap-1.5 text-[14px] font-bold" style={{ color: palette.text }}>
              <span>Testnet Mode</span>
              <InfoTip
                title="Testnet Mode"
                description="When ON, orders go to Binance Spot/Futures Testnet using virtual funds. Turn OFF only when you are ready to trade with real funds on Mainnet."
                palette={palette}
              />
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
          <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider" style={{ color: palette.textSubtle }}>
            <span>Binance Mode</span>
            <InfoTip
              title="Binance Mode (SPOT / FUTURES / BOTH)"
              description="• SPOT: BUY opens Spot LONG; SELL only closes existing Spot holdings.
• FUTURES: BUY opens ISOLATED LONG; SELL opens ISOLATED SHORT.
• BOTH: Opens only 1 market per trade — BUY uses Spot LONG (no liquidation), SELL uses Futures SHORT (ISOLATED)."
              palette={palette}
            />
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
      </CollapsibleSection>

      {/* Binance API Keys */}
      <CollapsibleSection
        title="Binance API Keys"
        summary={binanceSummary}
        info="Encrypted with AES-256-GCM before storing in the database. Leave blank after saving to keep your existing keys untouched."
        open={openSections.binance}
        onToggle={() => toggleSection("binance")}
        palette={palette}
      >
        <Field
          label="Spot API Key"
          info="API key for Binance Spot (or Spot Testnet). Required for balances, charts, and Spot LONG orders."
          value={secrets.binanceApiKey}
          onChange={(v) => setSecrets({ ...secrets, binanceApiKey: v })}
          placeholder={settings.binanceApiKey ? "Saved — blank to keep" : "Required"}
          palette={palette}
        />
        <Field
          label="Spot API Secret"
          info="Secret key paired with your Spot API Key. Used to sign orders and fetch private trade/PnL history."
          value={secrets.binanceApiSecret}
          onChange={(v) => setSecrets({ ...secrets, binanceApiSecret: v })}
          placeholder={settings.binanceApiSecret ? "Saved — blank to keep" : "Required"}
          secure
          palette={palette}
        />
        <Field
          label="Futures API Key (Testnet separate)"
          info="Binance Testnet uses a separate API key for Futures vs Spot. On Mainnet, leave blank if your main key already has Futures permission."
          value={secrets.binanceFuturesApiKey}
          onChange={(v) => setSecrets({ ...secrets, binanceFuturesApiKey: v })}
          placeholder={settings.binanceFuturesApiKey ? "Saved — blank to keep" : "Optional on Mainnet"}
          palette={palette}
        />
        <Field
          label="Futures API Secret (Testnet separate)"
          info="Secret key for Futures Testnet (or optional separate Futures key on Mainnet)."
          value={secrets.binanceFuturesApiSecret}
          onChange={(v) => setSecrets({ ...secrets, binanceFuturesApiSecret: v })}
          placeholder={settings.binanceFuturesApiSecret ? "Saved — blank to keep" : "Optional on Mainnet"}
          secure
          palette={palette}
        />
      </CollapsibleSection>

      {/* AI Provider (Trading Agents) */}
      <CollapsibleSection
        title="AI Provider (Trading Agents)"
        summary={aiSummary}
        info="Controls which LLM endpoint and models power the Coin Analyser, TA, Sentiment, Event, and Super agents."
        open={openSections.ai}
        onToggle={() => toggleSection("ai")}
        palette={palette}
      >
        <Field
          label="AI Base URL"
          info="API endpoint for your LLM provider (e.g. Google Gemini or OpenAI-compatible gateway URL)."
          value={settings.aiBaseUrl || ""}
          onChange={(v) => setSettings({ ...settings, aiBaseUrl: v })}
          placeholder="https://generativelanguage.googleapis.com"
          palette={palette}
        />
        <Field
          label="Primary Model"
          info="Main AI model used by all analysis agents (unless overridden per run on the Dashboard)."
          value={settings.aiModel || ""}
          onChange={(v) => setSettings({ ...settings, aiModel: v })}
          placeholder="gemini-helium"
          palette={palette}
        />
        <Field
          label="Fallback Model"
          info="Backup model automatically tried if the Primary Model times out, hits rate limits, or errors."
          value={settings.aiFallbackModel || ""}
          onChange={(v) => setSettings({ ...settings, aiFallbackModel: v })}
          placeholder="gemini-3.5-flash-lite"
          palette={palette}
        />
        <Field
          label="AI API Key"
          info="Encrypted API key for your AI provider. Blank keeps the currently saved key."
          value={secrets.aiApiKey}
          onChange={(v) => setSecrets({ ...secrets, aiApiKey: v })}
          placeholder={settings.aiApiKey ? "Saved — blank to keep" : "Enter API key"}
          secure
          palette={palette}
        />
      </CollapsibleSection>

      {/* Dedicated Ask Nova AI */}
      <CollapsibleSection
        title="Ask Nova AI (Dedicated)"
        summary={novaSummary}
        info="Optional dedicated model & API key just for Ask Nova text/voice chat. Using a fast model (like gemini-3.5-flash-lite or gpt-4o-mini) speeds up replies and prevents Load failed timeouts. Leave blank to inherit your main AI Provider."
        open={openSections.nova}
        onToggle={() => toggleSection("nova")}
        palette={palette}
      >
        <Field
          label="Nova Base URL (optional)"
          info="Leave blank to reuse the main AI Base URL above."
          value={settings.novaAiBaseUrl || ""}
          onChange={(v) => setSettings({ ...settings, novaAiBaseUrl: v })}
          placeholder="Blank = inherit main AI Base URL"
          palette={palette}
        />
        <Field
          label="Nova Primary Model"
          info="Dedicated fast model for Ask Nova chat & voice answers (e.g. gemini-3.5-flash-lite or gpt-4o-mini)."
          value={settings.novaAiModel || ""}
          onChange={(v) => setSettings({ ...settings, novaAiModel: v })}
          placeholder="gemini-3.5-flash-lite"
          palette={palette}
        />
        <Field
          label="Nova Fallback Model"
          info="Backup model for Ask Nova if the primary model times out or hits rate limits."
          value={settings.novaAiFallbackModel || ""}
          onChange={(v) => setSettings({ ...settings, novaAiFallbackModel: v })}
          placeholder="Optional fallback model"
          palette={palette}
        />
        <Field
          label="Nova API Key (optional)"
          info="Dedicated encrypted API key for Ask Nova. Leave blank to reuse your saved main AI API Key."
          value={secrets.novaAiApiKey}
          onChange={(v) => setSecrets({ ...secrets, novaAiApiKey: v })}
          placeholder={settings.novaAiApiKey ? "Saved — blank to keep" : "Blank = inherit main AI key"}
          secure
          palette={palette}
        />
      </CollapsibleSection>

      {/* Risk Rules */}
      <CollapsibleSection
        title="Risk Rules"
        summary={riskSummary}
        info="Controls position sizing, leverage caps, concurrent trades, daily drawdown auto-stop, and S/R-bounded Limit/SL/TP prices. All new entries strictly use S/R-checked LIMIT orders (never MARKET entries)."
        open={openSections.risk}
        onToggle={() => toggleSection("risk")}
        palette={palette}
      >
        <div className="grid grid-cols-2 gap-2">
          <Field
            label="Max Alloc %"
            info="Percentage of your available USDT balance used per trade (Spot notional, or Futures margin before leverage)."
            type="number"
            value={String(settings.riskMaxAllocationPct ?? 10)}
            onChange={(v) => setSettings({ ...settings, riskMaxAllocationPct: v })}
            palette={palette}
          />
          <Field
            label="Max Positions"
            info="Maximum combined open + pending positions allowed across Spot and Futures. Auto Pick skips when this limit is full."
            type="number"
            value={String(settings.riskMaxOpenPositions ?? 5)}
            onChange={(v) => setSettings({ ...settings, riskMaxOpenPositions: v })}
            palette={palette}
          />
          <Field
            label="Max Leverage"
            info="Maximum leverage for Futures trades (always placed in ISOLATED margin mode). Event trades are capped at 2x."
            type="number"
            value={String(settings.riskMaxLeverage ?? 5)}
            onChange={(v) => setSettings({ ...settings, riskMaxLeverage: v })}
            palette={palette}
          />
          <Field
            label="Drawdown Kill %"
            info="Automatic daily loss circuit-breaker (% of Spot + Futures USDT balance). When 24h non-excluded realized + open unrealized loss reaches this %, the bot automatically turns ON Pause Trading, blocks new entries, and sends a push alert (set 0 to disable)."
            type="number"
            value={String(settings.riskDailyDrawdownKillPct ?? 5)}
            onChange={(v) => setSettings({ ...settings, riskDailyDrawdownKillPct: v })}
            palette={palette}
          />
          <Field
            label="Stop Loss %"
            info="Target Stop Loss percentage. Actual SL is anchored below 1h support (or above resistance) with a wick-safe ATR buffer and extra cushion after recent SL hits."
            type="number"
            value={String(settings.riskSlPct ?? 2)}
            onChange={(v) => setSettings({ ...settings, riskSlPct: v })}
            palette={palette}
          />
          <Field
            label="Take Profit %"
            info="Target Take Profit percentage. Actual TP is anchored just inside the nearest 1h resistance (or support for shorts) when Risk:Reward >= 1.1."
            type="number"
            value={String(settings.riskTpPct ?? 4)}
            onChange={(v) => setSettings({ ...settings, riskTpPct: v })}
            palette={palette}
          />
        </div>
      </CollapsibleSection>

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
      <CollapsibleSection
        title="Link iPhone App"
        summary={pairCode ? `Code: ${pairCode}` : "6-digit pairing"}
        info="Generates a short-lived 6-digit code so you can sign into the native iOS app without typing Google credentials."
        open={openSections.pair}
        onToggle={() => toggleSection("pair")}
        palette={palette}
      >
        <div className="flex items-center justify-between gap-2">
          <p className="text-[11px]" style={{ color: palette.textSubtle }}>
            One-time 6-digit code for the native iOS app.
          </p>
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
      </CollapsibleSection>

      {/* App Preferences & Notifications */}
      <CollapsibleSection
        title="App & Notifications"
        summary={prefsSummary}
        open={openSections.prefs}
        onToggle={() => toggleSection("prefs")}
        palette={palette}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <span className="text-[14px] font-semibold" style={{ color: palette.text }}>
              Theme ({themeMode === "black" ? "Black" : "Light"})
            </span>
            <InfoTip
              title="App Theme"
              description="Switches the web app between OLED Black mode and Light mode. Saved per browser."
              palette={palette}
            />
          </div>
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
          info="Subscribe to this private topic name in the free iOS ntfy app to receive instant lock-screen alerts on Limit fills, SL/TP hits, Auto Pick runs, and Market Events."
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
      </CollapsibleSection>
    </div>
  );
}

function CollapsibleSection({
  title,
  summary,
  info,
  open,
  onToggle,
  palette,
  children,
}: {
  title: string;
  summary?: string;
  info?: string;
  open: boolean;
  onToggle: () => void;
  palette: Palette;
  children: ReactNode;
}) {
  return (
    <div
      className="rounded-[18px] border overflow-hidden"
      style={{ backgroundColor: palette.surface, borderColor: palette.border }}
    >
      <button
        type="button"
        onClick={onToggle}
        className="w-full px-3.5 py-3 flex items-center justify-between gap-2 text-left transition active:opacity-80"
      >
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 min-w-0">
            <h2 className="text-[15px] font-extrabold truncate" style={{ color: palette.text }}>
              {title}
            </h2>
            {info && <InfoTip title={title} description={info} palette={palette} />}
          </div>
          {summary && !open && (
            <div className="text-[11px] truncate mt-0.5" style={{ color: palette.textSubtle }}>
              {summary}
            </div>
          )}
        </div>
        <ChevronDown
          className={`w-4 h-4 shrink-0 transition-transform duration-200 ${open ? "rotate-180" : ""}`}
          style={{ color: palette.textSubtle }}
        />
      </button>

      {open && (
        <div
          className="px-3.5 pb-3.5 pt-1 space-y-2.5 border-t"
          style={{ borderColor: palette.border }}
        >
          {children}
        </div>
      )}
    </div>
  );
}

function Field({
  label,
  info,
  value,
  onChange,
  placeholder,
  secure,
  type = "text",
  palette,
}: {
  label: string;
  info?: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  secure?: boolean;
  type?: "text" | "number";
  palette: Palette;
}) {
  return (
    <div className="space-y-1 min-w-0">
      <div className="flex items-center gap-1 min-w-0">
        <label
          className="block text-[10px] font-bold uppercase tracking-wider truncate"
          style={{ color: palette.textSubtle }}
        >
          {label}
        </label>
        {info && <InfoTip title={label} description={info} palette={palette} />}
      </div>
      <input
        type={secure ? "password" : type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        autoCapitalize="none"
        autoCorrect="off"
        className="w-full rounded-[10px] border px-3 py-2.5 text-[13px] outline-none"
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
      className="relative w-12 h-7 rounded-full transition-colors shrink-0 border border-white/10"
      style={{ backgroundColor: checked ? activeColor : inactiveColor }}
    >
      <span
        className="absolute top-0.5 w-6 h-6 rounded-full bg-white shadow transition-transform"
        style={{ left: checked ? "calc(100% - 1.625rem)" : "0.125rem" }}
      />
    </button>
  );
}
