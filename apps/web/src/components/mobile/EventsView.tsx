"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CalendarClock, Loader2, Plus, RefreshCw, ShieldAlert, Trash2, X, Zap } from "lucide-react";
import type { Palette } from "@/lib/theme";
import { apiDelete, apiGet, apiPatch, apiPost } from "@/lib/api";
import type { EventSettings, MarketEvent } from "./types";
import { InfoTip } from "./InfoTip";

interface Props {
  palette: Palette;
  onActiveChange?: (hasActive: boolean) => void;
  onRefreshDashboard?: () => void;
}

function formatEventCountdown(startIso: string, nowMs: number): string {
  const diff = new Date(startIso).getTime() - nowMs;
  if (!Number.isFinite(diff)) return "—";
  if (diff <= 0) return "Live now";
  const totalSec = Math.floor(diff / 1000);
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  if (days > 0) return `in ${days}d ${hours}h`;
  if (hours > 0) return `in ${hours}h ${mins}m`;
  return `in ${Math.max(1, mins)}m`;
}

function sourceBadgeLabel(source: string): string {
  if (source === "preset") return "PRESET";
  if (source === "binance") return "BINANCE";
  if (source === "rss") return "NEWS · ALERT";
  return "MANUAL";
}

export function EventsView({ palette, onActiveChange, onRefreshDashboard }: Props) {
  const [settings, setSettings] = useState<EventSettings>({
    eventGuardEnabled: true,
    eventMonitorEnabled: false,
    eventNotifyEnabled: true,
    eventAllocationPct: 5,
    eventPreBufferMins: 15,
    eventPostWindowMins: 30,
  });
  const [activeEvents, setActiveEvents] = useState<MarketEvent[]>([]);
  const [upcomingEvents, setUpcomingEvents] = useState<MarketEvent[]>([]);
  const [recentEvents, setRecentEvents] = useState<MarketEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshingFeeds, setRefreshingFeeds] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [msg, setMsg] = useState<{ text: string; isError?: boolean } | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [addOpen, setAddOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const [form, setForm] = useState({
    title: "",
    category: "CUSTOM",
    impact: "HIGH",
    startLocal: "",
    preBufferMins: "15",
    postWindowMins: "30",
    symbolsText: "BTCUSDT, ETHUSDT",
    notes: "",
  });

  const onActiveChangeRef = useRef(onActiveChange);
  const inFlightRef = useRef(false);

  useEffect(() => {
    onActiveChangeRef.current = onActiveChange;
  }, [onActiveChange]);

  const loadEvents = useCallback(async (silent = false) => {
    if (silent && inFlightRef.current) return;
    inFlightRef.current = true;
    if (!silent) setLoading(true);
    try {
      const res = (await apiGet("/api/events")) as any;
      if (res?.ok) {
        setSettings(res.settings);
        const active = Array.isArray(res.activeEvents) ? res.activeEvents : [];
        setActiveEvents(active);
        setUpcomingEvents(Array.isArray(res.upcomingEvents) ? res.upcomingEvents : []);
        setRecentEvents(Array.isArray(res.recentEvents) ? res.recentEvents : []);
        onActiveChangeRef.current?.(active.length > 0);
      }
    } catch (err: any) {
      if (!silent) setMsg({ text: err?.message ?? "Failed to load events", isError: true });
    } finally {
      inFlightRef.current = false;
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadEvents();
    const pollId = window.setInterval(() => {
      if (document.visibilityState === "visible") void loadEvents(true);
    }, 15_000);
    const clockId = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => {
      window.clearInterval(pollId);
      window.clearInterval(clockId);
    };
  }, [loadEvents]);

  const updateSettings = async (patch: Partial<EventSettings>) => {
    setSavingSettings(true);
    setMsg(null);
    const optimistic = { ...settings, ...patch };
    setSettings(optimistic);
    try {
      const res = (await apiPost("/api/events/settings", patch)) as any;
      if (res?.ok && res.settings) {
        setSettings((prev) => ({ ...prev, ...res.settings }));
        onRefreshDashboard?.();
      }
    } catch (err: any) {
      setMsg({ text: err?.message ?? "Could not update event settings", isError: true });
      void loadEvents(true);
    } finally {
      setSavingSettings(false);
    }
  };

  const handleToggleEvent = async (ev: MarketEvent) => {
    try {
      await apiPatch(`/api/events/${ev.id}`, { enabled: !ev.enabled });
      void loadEvents(true);
      onRefreshDashboard?.();
    } catch (err: any) {
      setMsg({ text: err?.message ?? "Could not toggle event", isError: true });
    }
  };

  const handleDeleteEvent = async (ev: MarketEvent) => {
    if (!window.confirm(`Delete "${ev.title}"?`)) return;
    try {
      await apiDelete(`/api/events/${ev.id}`);
      void loadEvents(true);
    } catch (err: any) {
      setMsg({ text: err?.message ?? "Could not delete event", isError: true });
    }
  };

  const handleRefreshFeeds = async () => {
    setRefreshingFeeds(true);
    setMsg(null);
    try {
      const res = (await apiPost("/api/events/refresh-feeds", {})) as any;
      setMsg({
        text: `Feeds checked (${res?.checked ?? 0} scanned, ${res?.inserted ?? 0} new breaking event${res?.inserted === 1 ? "" : "s"}).`,
      });
      await loadEvents(true);
    } catch (err: any) {
      setMsg({ text: err?.message ?? "Feed refresh failed", isError: true });
    } finally {
      setRefreshingFeeds(false);
    }
  };

  const handleAddEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.title.trim() || !form.startLocal) {
      setMsg({ text: "Enter both an event title and date/time.", isError: true });
      return;
    }
    setSubmitting(true);
    setMsg(null);
    try {
      const startIso = new Date(form.startLocal).toISOString();
      const symbols = form.symbolsText
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      await apiPost("/api/events", {
        title: form.title.trim(),
        category: form.category,
        impact: form.impact,
        startAt: startIso,
        preBufferMins: Math.max(0, Number(form.preBufferMins || 15)),
        postWindowMins: Math.max(5, Number(form.postWindowMins || 30)),
        symbols,
        notes: form.notes.trim() || undefined,
      });
      setAddOpen(false);
      setForm({
        title: "",
        category: "CUSTOM",
        impact: "HIGH",
        startLocal: "",
        preBufferMins: "15",
        postWindowMins: "30",
        symbolsText: "BTCUSDT, ETHUSDT",
        notes: "",
      });
      setMsg({ text: "Event scheduled." });
      await loadEvents(true);
    } catch (err: any) {
      setMsg({ text: err?.message ?? "Failed to create event", isError: true });
    } finally {
      setSubmitting(false);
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
      {/* Controls Card */}
      <div
        className="rounded-[18px] border p-3.5 space-y-3"
        style={{ backgroundColor: palette.surface, borderColor: palette.border }}
      >
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="flex items-center gap-1.5">
              <h2 className="text-[16px] font-extrabold" style={{ color: palette.text }}>
                Market Events
              </h2>
              <InfoTip
                title="Market Events"
                description="Tracks major crypto & macro catalysts (FOMC, CPI, NFP, Binance listings/delistings, and your custom events) so the bot auto-pauses risky regular entries and optionally watches post-news breakouts."
                palette={palette}
                size="md"
              />
            </div>
            <p className="text-[11px]" style={{ color: palette.textSubtle }}>
              Auto-pause &amp; conservative post-news Event Monitor
            </p>
          </div>
          <button
            type="button"
            onClick={() => setAddOpen(true)}
            className="shrink-0 inline-flex items-center gap-1 rounded-[10px] px-3 py-1.5 text-[12px] font-bold text-white active:scale-95 transition"
            style={{ backgroundColor: palette.primary }}
          >
            <Plus className="w-3.5 h-3.5" /> Add
          </button>
        </div>

        <ToggleRow
          title="Auto-Pause Normal Auto-Pick"
          desc="Pauses regular 10m cycles during HIGH-impact windows"
          info="Temporarily halts standard Auto Pick runs during high-volatility pre/post event buffers so the bot does not open risky entries right before announcements."
          checked={settings.eventGuardEnabled}
          disabled={savingSettings}
          onChange={(v) => void updateSettings({ eventGuardEnabled: v })}
          palette={palette}
          activeColor={palette.primary}
        />

        <ToggleRow
          title="Event Monitor Agent"
          desc="Watches 20s post-news breakouts, Supervisor approves"
          info="Polls Binance every ~20s after an eligible event starts (excluding RSS news). Requires >= 0.8% 3m move + >= 1.5x volume spike, Supervisor AI approval, S/R-checked LIMIT entry (no MARKET entries), 5% max balance, max 1 trade per event, and 2x ISOLATED Futures cap."
          checked={settings.eventMonitorEnabled}
          disabled={savingSettings}
          onChange={(v) => void updateSettings({ eventMonitorEnabled: v })}
          palette={palette}
          activeColor={palette.success}
        />

        <ToggleRow
          title="Event Notifications (ntfy)"
          desc="Alerts on pause window, Supervisor block, & entries"
          info="Sends push alerts when an event pause starts/ends, when Supervisor blocks an event proposal, or when an Event Monitor trade executes."
          checked={settings.eventNotifyEnabled}
          disabled={savingSettings}
          onChange={(v) => void updateSettings({ eventNotifyEnabled: v })}
          palette={palette}
          activeColor={palette.primary}
        />

        <div
          className="rounded-xl border px-3 py-2 flex items-center justify-between gap-2 text-[11px]"
          style={{ backgroundColor: palette.inputBg, borderColor: palette.border }}
        >
          <span className="flex items-center gap-1.5 flex-wrap" style={{ color: palette.textMuted }}>
            <span>
              Safety cap: <strong style={{ color: palette.text }}>{settings.eventAllocationPct}% max</strong> ·{" "}
              <strong style={{ color: palette.text }}>1 trade</strong> · Futures{" "}
              <strong style={{ color: palette.text }}>2x ISOLATED</strong>
            </span>
            <InfoTip
              title="Event Allocation Safety Cap"
              description="Hard cap on how much of your available USDT balance the Event Monitor can risk on its single allowed trade per event (1% to 5% max, no min-notional bump)."
              palette={palette}
            />
          </span>
          <select
            value={String(Math.min(5, Math.max(1, Math.round(settings.eventAllocationPct))))}
            onChange={(e) => void updateSettings({ eventAllocationPct: Number(e.target.value) })}
            className="rounded-lg border px-2 py-1 text-[11px] font-bold outline-none"
            style={{
              backgroundColor: palette.surfaceAlt,
              borderColor: palette.border,
              color: palette.text,
            }}
            aria-label="Event allocation percent cap"
          >
            {[1, 2, 3, 4, 5].map((pct) => (
              <option key={pct} value={pct}>
                {pct}%
              </option>
            ))}
          </select>
        </div>

        <p className="text-[10px] leading-snug" style={{ color: palette.textSubtle }}>
          Scheduled presets, manual events, and official Binance listings/delistings can trade when enabled. Breaking Google News RSS items only auto-pause &amp; alert.
        </p>

        {msg && (
          <div
            className="rounded-xl border px-3 py-2 text-[11px] font-semibold"
            style={{
              backgroundColor: msg.isError ? palette.dangerBg : palette.successBg,
              borderColor: msg.isError ? palette.danger : palette.success,
              color: msg.isError ? palette.danger : palette.success,
            }}
          >
            {msg.text}
          </div>
        )}
      </div>

      {/* Live Active Events */}
      {activeEvents.length > 0 && (
        <div
          className="rounded-[18px] border p-3.5 space-y-2.5"
          style={{
            backgroundColor: palette.surface,
            borderColor: palette.warning,
          }}
        >
          <div className="flex items-center gap-2">
            <span className="w-2 h-2 rounded-full animate-pulse" style={{ backgroundColor: palette.warning }} />
            <h3 className="text-[14px] font-extrabold" style={{ color: palette.warning }}>
              Live Event Window ({activeEvents.length})
            </h3>
          </div>
          {activeEvents.map((ev) => (
            <div
              key={ev.id}
              className="rounded-xl border p-3 space-y-1.5"
              style={{ backgroundColor: palette.warningBg, borderColor: palette.border }}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[13px] font-extrabold" style={{ color: palette.text }}>
                    {ev.title}
                  </div>
                  <div className="text-[10px] mt-0.5 flex items-center gap-1.5 flex-wrap" style={{ color: palette.textMuted }}>
                    <span className="font-bold">{sourceBadgeLabel(ev.source)}</span>
                    <span>·</span>
                    <span>{ev.symbols.length > 0 ? ev.symbols.join(", ") : "BTC, ETH, SOL, BNB"}</span>
                  </div>
                </div>
                <span
                  className="shrink-0 rounded-md px-2 py-0.5 text-[9px] font-extrabold"
                  style={{ backgroundColor: palette.surface, color: palette.warning }}
                >
                  {ev.run?.status ?? "ACTIVE"}
                </span>
              </div>
              {ev.run && (
                <div className="text-[11px] leading-snug" style={{ color: palette.text }}>
                  {ev.run.lastNote || "Monitoring market movement..."}
                  <span className="ml-1.5 text-[10px] font-mono" style={{ color: palette.textSubtle }}>
                    ({ev.run.checksCount} checks)
                  </span>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Upcoming Events */}
      <div
        className="rounded-[18px] border p-3.5 space-y-2.5"
        style={{ backgroundColor: palette.surface, borderColor: palette.border }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <CalendarClock className="w-4 h-4" style={{ color: palette.primary }} />
            <h3 className="text-[15px] font-extrabold" style={{ color: palette.text }}>
              Upcoming ({upcomingEvents.length})
            </h3>
          </div>
          <button
            type="button"
            disabled={refreshingFeeds}
            onClick={() => void handleRefreshFeeds()}
            className="inline-flex items-center gap-1 rounded-[9px] border px-2.5 py-1.5 text-[11px] font-semibold disabled:opacity-50"
            style={{
              backgroundColor: palette.surfaceAlt,
              borderColor: palette.border,
              color: palette.text,
            }}
          >
            <RefreshCw className={`w-3 h-3 ${refreshingFeeds ? "animate-spin" : ""}`} />
            Feeds
          </button>
        </div>

        {upcomingEvents.length === 0 ? (
          <p className="text-[12px] text-center py-4" style={{ color: palette.textSubtle }}>
            No upcoming events. Tap + Add to schedule one.
          </p>
        ) : (
          <div className="space-y-2">
            {upcomingEvents.map((ev) => (
              <div
                key={ev.id}
                className="rounded-xl border p-3 space-y-1.5"
                style={{
                  backgroundColor: palette.surfaceAlt,
                  borderColor: palette.border,
                  opacity: ev.enabled ? 1 : 0.6,
                }}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-[13px] font-extrabold" style={{ color: palette.text }}>
                        {ev.title}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 flex-wrap mt-1">
                      <span
                        className="text-[9px] font-extrabold px-1.5 py-0.5 rounded-md"
                        style={{
                          backgroundColor: ev.impact === "HIGH" ? palette.dangerBg : palette.surface,
                          color: ev.impact === "HIGH" ? palette.danger : palette.textMuted,
                        }}
                      >
                        {ev.impact}
                      </span>
                      <span
                        className="text-[9px] font-extrabold px-1.5 py-0.5 rounded-md"
                        style={{
                          backgroundColor: ev.source === "binance" ? palette.warningBg : palette.surfaceAccent,
                          color: ev.source === "binance" ? palette.warning : palette.primary,
                        }}
                      >
                        {sourceBadgeLabel(ev.source)}
                      </span>
                      <span className="text-[10px] font-mono font-bold" style={{ color: palette.primary }}>
                        {formatEventCountdown(ev.startAt, nowMs)}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {!ev.isGlobal && (
                      <button
                        type="button"
                        onClick={() => void handleDeleteEvent(ev)}
                        className="p-1.5 rounded-lg border"
                        style={{ borderColor: palette.border, color: palette.danger }}
                        aria-label="Delete manual event"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleToggleEvent(ev)}
                      className="rounded-lg border px-2 py-1 text-[10px] font-bold"
                      style={{
                        backgroundColor: ev.enabled ? palette.successBg : palette.surface,
                        borderColor: ev.enabled ? palette.success : palette.border,
                        color: ev.enabled ? palette.success : palette.textSubtle,
                      }}
                    >
                      {ev.enabled ? "ON" : "OFF"}
                    </button>
                  </div>
                </div>

                <div className="text-[11px] flex items-center justify-between gap-2" style={{ color: palette.textSubtle }}>
                  <span className="font-mono truncate">
                    {new Date(ev.startAt).toLocaleString([], {
                      month: "short",
                      day: "numeric",
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </span>
                  <span className="shrink-0">
                    -{ev.preBufferMins}m / +{ev.postWindowMins}m
                  </span>
                </div>
                {ev.symbols.length > 0 && (
                  <div className="text-[10px] truncate" style={{ color: palette.textMuted }}>
                    Coins: {ev.symbols.join(", ")}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Recent Event History */}
      {recentEvents.length > 0 && (
        <div
          className="rounded-[18px] border p-3.5 space-y-2"
          style={{ backgroundColor: palette.surface, borderColor: palette.border }}
        >
          <div className="flex items-center gap-1.5">
            <Zap className="w-4 h-4" style={{ color: palette.textSubtle }} />
            <h3 className="text-[14px] font-extrabold" style={{ color: palette.text }}>
              Recent ({recentEvents.length})
            </h3>
          </div>
          <div className="space-y-1.5">
            {recentEvents.slice(0, 8).map((ev) => (
              <div
                key={ev.id}
                className="rounded-xl border px-3 py-2 text-[11px]"
                style={{ backgroundColor: palette.surfaceAlt, borderColor: palette.border }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold truncate" style={{ color: palette.text }}>
                    {ev.title}
                  </span>
                  <span
                    className="shrink-0 text-[9px] font-extrabold px-1.5 py-0.5 rounded-md"
                    style={{
                      backgroundColor: ev.run?.tradeExecuted ? palette.successBg : palette.surface,
                      color: ev.run?.tradeExecuted ? palette.success : palette.textSubtle,
                    }}
                  >
                    {ev.run?.status ?? "ENDED"}
                  </span>
                </div>
                {ev.run?.lastNote && (
                  <div className="text-[10px] mt-0.5 truncate" style={{ color: palette.textSubtle }}>
                    {ev.run.lastNote}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* + Add Manual Event Bottom Sheet */}
      {addOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 backdrop-blur-sm p-3"
          onClick={() => setAddOpen(false)}
        >
          <form
            onSubmit={handleAddEvent}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[520px] rounded-[22px] border p-4 space-y-2.5 max-h-[85dvh] overflow-y-auto"
            style={{ backgroundColor: palette.surface, borderColor: palette.border }}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <ShieldAlert className="w-4 h-4" style={{ color: palette.primary }} />
                <h3 className="text-[16px] font-extrabold" style={{ color: palette.text }}>
                  Add Market Event
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setAddOpen(false)}
                className="p-1"
                style={{ color: palette.textSubtle }}
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <input
              type="text"
              required
              placeholder="Event title (e.g. SOL Mainnet Upgrade)"
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
              className="w-full rounded-[10px] border px-3 py-2 text-[13px] outline-none"
              style={{ backgroundColor: palette.inputBg, borderColor: palette.border, color: palette.text }}
            />

            <div className="grid grid-cols-2 gap-2">
              <select
                value={form.category}
                onChange={(e) => setForm({ ...form, category: e.target.value })}
                className="rounded-[10px] border px-2.5 py-2 text-[12px] outline-none"
                style={{ backgroundColor: palette.inputBg, borderColor: palette.border, color: palette.text }}
              >
                {["CUSTOM", "MACRO", "LISTING", "DELISTING", "UPGRADE", "REGULATORY", "OPTIONS_EXPIRY", "HACK"].map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
              <select
                value={form.impact}
                onChange={(e) => setForm({ ...form, impact: e.target.value })}
                className="rounded-[10px] border px-2.5 py-2 text-[12px] outline-none"
                style={{ backgroundColor: palette.inputBg, borderColor: palette.border, color: palette.text }}
              >
                <option value="HIGH">HIGH impact (Auto-Pause)</option>
                <option value="MEDIUM">MEDIUM impact</option>
              </select>
            </div>

            <div className="space-y-1">
              <label className="text-[10px] font-bold uppercase tracking-wider" style={{ color: palette.textSubtle }}>
                Release Date &amp; Time (your local time)
              </label>
              <input
                type="datetime-local"
                required
                value={form.startLocal}
                onChange={(e) => setForm({ ...form, startLocal: e.target.value })}
                className="w-full rounded-[10px] border px-3 py-2 text-[13px] outline-none"
                style={{ backgroundColor: palette.inputBg, borderColor: palette.border, color: palette.text }}
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="text-[10px] font-bold uppercase" style={{ color: palette.textSubtle }}>
                  Pause Before (min)
                </label>
                <input
                  type="number"
                  min={0}
                  max={120}
                  value={form.preBufferMins}
                  onChange={(e) => setForm({ ...form, preBufferMins: e.target.value })}
                  className="w-full rounded-[10px] border px-3 py-2 text-[13px] outline-none"
                  style={{ backgroundColor: palette.inputBg, borderColor: palette.border, color: palette.text }}
                />
              </div>
              <div className="space-y-1">
                <label className="text-[10px] font-bold uppercase" style={{ color: palette.textSubtle }}>
                  Watch After (min)
                </label>
                <input
                  type="number"
                  min={5}
                  max={180}
                  value={form.postWindowMins}
                  onChange={(e) => setForm({ ...form, postWindowMins: e.target.value })}
                  className="w-full rounded-[10px] border px-3 py-2 text-[13px] outline-none"
                  style={{ backgroundColor: palette.inputBg, borderColor: palette.border, color: palette.text }}
                />
              </div>
            </div>

            <input
              type="text"
              placeholder="Affected coins (comma-separated, e.g. BTCUSDT, SOLUSDT)"
              value={form.symbolsText}
              onChange={(e) => setForm({ ...form, symbolsText: e.target.value })}
              className="w-full rounded-[10px] border px-3 py-2 text-[13px] outline-none"
              style={{ backgroundColor: palette.inputBg, borderColor: palette.border, color: palette.text }}
            />

            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded-xl py-3 text-[14px] font-extrabold text-white disabled:opacity-60"
              style={{ backgroundColor: palette.primary }}
            >
              {submitting ? "Saving..." : "Save Event"}
            </button>
          </form>
        </div>
      )}
    </div>
  );
}

function ToggleRow({
  title,
  desc,
  info,
  checked,
  disabled,
  onChange,
  palette,
  activeColor,
}: {
  title: string;
  desc: string;
  info?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (v: boolean) => void;
  palette: Palette;
  activeColor: string;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0">
        <div className="flex items-center gap-1.5 text-[13px] font-bold" style={{ color: palette.text }}>
          <span>{title}</span>
          {info && <InfoTip title={title} description={info} palette={palette} />}
        </div>
        <div className="text-[10px] leading-snug" style={{ color: palette.textSubtle }}>
          {desc}
        </div>
      </div>
      <button
        type="button"
        role="switch"
        disabled={disabled}
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className="relative shrink-0 w-11 h-6 rounded-full border transition-colors disabled:opacity-60"
        style={{
          backgroundColor: checked ? activeColor : palette.surfaceAlt,
          borderColor: checked ? activeColor : palette.border,
        }}
      >
        <span
          className="block w-4 h-4 rounded-full bg-white shadow transition-transform duration-200"
          style={{ transform: checked ? "translateX(22px)" : "translateX(3px)" }}
        />
      </button>
    </div>
  );
}
