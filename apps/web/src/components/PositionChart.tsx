"use client";

import { useState, useEffect, useCallback, useMemo } from "react";
import {
  ResponsiveContainer,
  ComposedChart,
  Area,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ReferenceLine,
  ReferenceArea,
} from "recharts";
import { RefreshCw, Loader2, CandlestickChart, TrendingUp, AlertTriangle, CheckCircle2 } from "lucide-react";
import { apiGet } from "@/lib/api";
import { useTheme } from "@/context/ThemeContext";

export interface ChartPosition {
  id: string;
  market?: "SPOT" | "FUTURES";
  symbol: string;
  side: string;
  entryPrice: number;
  exitPrice?: number | null;
  markPrice?: number | null;
  quantity: number;
  leverage: number;
  marginType?: string | null;
  slPrice: number | null;
  tpPrice: number | null;
  slPlaced?: boolean;
  tpPlaced?: boolean;
  protectionError?: string | null;
  srNote?: string | null;
  closeReason?: string | null;
  status: string;
  pnl: number;
  unrealizedPnl?: number | null;
  unrealizedPct?: number | null;
  openedAt: string;
  closedAt: string | null;
}

interface RawKline {
  openTime: number;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
  closeTime: number;
}

interface CandlePoint {
  time: number;
  label: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  wickRange: [number, number];
  isUp: boolean;
}

const TIMEFRAMES = ["5m", "15m", "1h", "4h", "1d"] as const;
type Timeframe = (typeof TIMEFRAMES)[number];

function fmtPrice(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return "—";
  if (value >= 1000) return value.toFixed(2);
  if (value >= 1) return value.toFixed(4);
  if (value >= 0.01) return value.toFixed(5);
  return value.toFixed(7);
}

function fmtTimeLabel(ts: number, interval: Timeframe): string {
  const d = new Date(ts);
  if (interval === "1d") {
    return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  }
  if (interval === "4h" || interval === "1h") {
    return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  }
  return d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

/** Custom candlestick shape rendered inside Recharts Bar using its yAxis scale bounds. */
function makeCandleShape(upColor: string, downColor: string) {
  return function CandleShape(props: any) {
    const { x, y, width, height, payload } = props;
    if (!payload || typeof x !== "number" || typeof y !== "number" || typeof height !== "number") {
      return null;
    }
    const { open, high, low, close, isUp } = payload as CandlePoint;
    const range = high - low;
    const color = isUp ? upColor : downColor;
    const centerX = x + width / 2;

    if (range <= 0 || height <= 0) {
      return <line x1={x + 1} x2={x + width - 1} y1={y} y2={y} stroke={color} strokeWidth={1.5} />;
    }

    const priceToY = (p: number) => y + ((high - p) / range) * height;
    const bodyTop = priceToY(Math.max(open, close));
    const bodyBottom = priceToY(Math.min(open, close));
    const bodyHeight = Math.max(2, bodyBottom - bodyTop);
    const bodyWidth = Math.max(2, Math.min(width * 0.72, 10));

    return (
      <g>
        <line x1={centerX} x2={centerX} y1={y} y2={y + height} stroke={color} strokeWidth={1.2} />
        <rect
          x={centerX - bodyWidth / 2}
          y={bodyTop}
          width={bodyWidth}
          height={bodyHeight}
          rx={1}
          fill={color}
          fillOpacity={0.95}
          stroke={color}
          strokeWidth={0.6}
        />
      </g>
    );
  };
}

export function PositionChart({
  position,
  testnet = true,
}: {
  position: ChartPosition;
  testnet?: boolean;
}) {
  const { palette, isDark } = useTheme();
  const [interval, setInterval] = useState<Timeframe>("1h");
  const [chartStyle, setChartStyle] = useState<"candles" | "area">("candles");
  const [candles, setCandles] = useState<CandlePoint[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const market = position.market === "FUTURES" ? "FUTURES" : "SPOT";
  const isShort = position.side === "SHORT";
  const isOpen = position.status === "open";
  const isPending = position.status === "pending";

  const upColor = palette.success;
  const downColor = palette.danger;
  const entryColor = isDark ? "#60a5fa" : "#2563eb";
  const liveLineColor = isDark ? "#a5b4fc" : "#4f46e5";
  const gridColor = isDark ? "rgba(148,163,184,0.14)" : "rgba(148,163,184,0.28)";
  const axisTextColor = palette.textSubtle;
  const axisLineColor = isDark ? "rgba(148,163,184,0.22)" : "rgba(148,163,184,0.35)";
  const chartCanvasBg = isDark ? "#070b14" : "#ffffff";

  const candleShape = useMemo(() => makeCandleShape(upColor, downColor), [upColor, downColor]);

  const fetchKlines = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const mode = testnet ? "testnet" : "live";
      const limit = interval === "5m" ? 60 : 56;
      const res = (await apiGet(
        `/api/binance/klines/${encodeURIComponent(position.symbol)}?interval=${interval}&limit=${limit}&mode=${mode}&market=${market}`
      )) as { ok: boolean; klines?: RawKline[]; error?: string };
      if (!res?.ok || !Array.isArray(res.klines)) {
        throw new Error(res?.error || "Unable to load klines");
      }
      const mapped: CandlePoint[] = res.klines.map((k: RawKline) => {
        const open = Number(k.open);
        const high = Number(k.high);
        const low = Number(k.low);
        const close = Number(k.close);
        const volume = Number(k.volume);
        return {
          time: Number(k.openTime),
          label: fmtTimeLabel(Number(k.openTime), interval),
          open,
          high,
          low,
          close,
          volume,
          wickRange: [low, high],
          isUp: close >= open,
        };
      });
      setCandles(mapped);
    } catch (err: any) {
      setError(err?.message ?? "Failed to load chart data");
    } finally {
      setLoading(false);
    }
  }, [position.symbol, interval, market, testnet]);

  useEffect(() => {
    void fetchKlines();
  }, [fetchKlines]);

  const lastClose = candles.length > 0 ? candles[candles.length - 1].close : null;
  const livePrice =
    !isOpen && !isPending && typeof position.exitPrice === "number" && Number.isFinite(position.exitPrice) && position.exitPrice > 0
      ? position.exitPrice
      : typeof position.markPrice === "number" && Number.isFinite(position.markPrice) && position.markPrice > 0
        ? position.markPrice
        : lastClose;

  const yDomain = useMemo<[number, number]>(() => {
    const values: number[] = [];
    for (const c of candles) {
      if (Number.isFinite(c.low) && c.low > 0) values.push(c.low);
      if (Number.isFinite(c.high) && c.high > 0) values.push(c.high);
    }
    if (position.entryPrice > 0) values.push(position.entryPrice);
    if (position.slPrice && position.slPrice > 0) values.push(position.slPrice);
    if (position.tpPrice && position.tpPrice > 0) values.push(position.tpPrice);
    if (livePrice && livePrice > 0) values.push(livePrice);
    if (values.length === 0) return [0, 100];
    const minVal = Math.min(...values);
    const maxVal = Math.max(...values);
    const span = maxVal - minVal;
    const pad = span > 0 ? span * 0.08 : maxVal * 0.02;
    return [Math.max(0, minVal - pad), maxVal + pad];
  }, [candles, position.entryPrice, position.slPrice, position.tpPrice, livePrice]);

  const entry = position.entryPrice;
  const sl = position.slPrice;
  const tp = position.tpPrice;

  const pctFromEntry = (price: number | null | undefined) => {
    if (!price || !entry || entry <= 0) return null;
    const raw = ((price - entry) / entry) * 100;
    return isShort ? -raw : raw;
  };

  const slPct = pctFromEntry(sl);
  const tpPct = pctFromEntry(tp);
  const livePct = pctFromEntry(livePrice);

  const rrRatio =
    sl !== null && tp !== null && Math.abs(entry - sl) > 0
      ? Math.abs(tp - entry) / Math.abs(entry - sl)
      : null;

  const progress = useMemo(() => {
    if (sl === null || tp === null || sl === tp) return null;
    const span = tp - sl;
    const entryPos = Math.max(0, Math.min(100, ((entry - sl) / span) * 100));
    const currentPos =
      livePrice !== null ? Math.max(0, Math.min(100, ((livePrice - sl) / span) * 100)) : null;
    return { entryPos, currentPos };
  }, [sl, tp, entry, livePrice]);

  const tpZone: [number, number] | null =
    tp !== null ? [Math.min(entry, tp), Math.max(entry, tp)] : null;
  const slZone: [number, number] | null =
    sl !== null ? [Math.min(entry, sl), Math.max(entry, sl)] : null;

  const displayPnl =
    isOpen && typeof position.unrealizedPnl === "number" ? position.unrealizedPnl : position.pnl;

  const renderTooltip = ({ active, payload }: any) => {
    if (!active || !payload || payload.length === 0) return null;
    const d: CandlePoint | undefined = payload[0]?.payload;
    if (!d) return null;
    const deltaPct = pctFromEntry(d.close);
    return (
      <div
        className="rounded-xl px-3 py-2 text-[11px] min-w-[160px] shadow-xl border"
        style={{
          backgroundColor: isDark ? "rgba(15, 23, 42, 0.96)" : "rgba(255, 255, 255, 0.96)",
          borderColor: palette.border,
          color: palette.text,
        }}
      >
        <div
          className="font-semibold pb-1 mb-1 border-b"
          style={{ borderColor: palette.border, color: palette.text }}
        >
          {new Date(d.time).toLocaleString()}
        </div>
        <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 font-mono">
          <span style={{ color: palette.textSubtle }}>O:</span>
          <span className="text-right">{fmtPrice(d.open)}</span>
          <span style={{ color: palette.textSubtle }}>H:</span>
          <span className="text-right" style={{ color: upColor }}>{fmtPrice(d.high)}</span>
          <span style={{ color: palette.textSubtle }}>L:</span>
          <span className="text-right" style={{ color: downColor }}>{fmtPrice(d.low)}</span>
          <span style={{ color: palette.textSubtle }}>C:</span>
          <span className="text-right font-semibold" style={{ color: d.isUp ? upColor : downColor }}>
            {fmtPrice(d.close)}
          </span>
          <span style={{ color: palette.textSubtle }}>Vol:</span>
          <span className="text-right">{d.volume.toLocaleString(undefined, { maximumFractionDigits: 2 })}</span>
        </div>
        {deltaPct !== null && (
          <div
            className="mt-1.5 pt-1 border-t flex items-center justify-between"
            style={{ borderColor: palette.border }}
          >
            <span style={{ color: palette.textSubtle }}>vs Entry:</span>
            <span className="font-semibold font-mono" style={{ color: deltaPct >= 0 ? upColor : downColor }}>
              {deltaPct >= 0 ? "+" : ""}
              {deltaPct.toFixed(2)}%
            </span>
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      className="border-t p-3 space-y-2.5 min-w-0 overflow-hidden"
      style={{ backgroundColor: palette.surface, borderColor: palette.border }}
    >
      {/* Top Controls Row */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 flex-wrap">
          {rrRatio !== null && (
            <span
              className="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold border"
              style={{
                backgroundColor: palette.surfaceAlt,
                borderColor: palette.border,
                color: palette.textMuted,
              }}
            >
              R:R 1:{rrRatio.toFixed(2)}
            </span>
          )}
          <span
            className="px-2 py-0.5 rounded-full text-[10px] font-bold"
            style={{
              backgroundColor: isPending ? palette.warningBg : isOpen ? palette.surfaceAccent : palette.surfaceAlt,
              color: isPending ? palette.warning : isOpen ? palette.primary : palette.textSubtle,
            }}
          >
            {position.status.toUpperCase()}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <div
            className="inline-flex rounded-lg border p-0.5"
            style={{ backgroundColor: palette.inputBg, borderColor: palette.border }}
          >
            <button
              type="button"
              onClick={() => setChartStyle("candles")}
              className="px-2 py-1 rounded-md text-[10px] font-bold flex items-center gap-1 transition"
              style={{
                backgroundColor: chartStyle === "candles" ? palette.primary : "transparent",
                color: chartStyle === "candles" ? "#ffffff" : palette.textSubtle,
              }}
            >
              <CandlestickChart className="w-3 h-3" /> Candles
            </button>
            <button
              type="button"
              onClick={() => setChartStyle("area")}
              className="px-2 py-1 rounded-md text-[10px] font-bold flex items-center gap-1 transition"
              style={{
                backgroundColor: chartStyle === "area" ? palette.primary : "transparent",
                color: chartStyle === "area" ? "#ffffff" : palette.textSubtle,
              }}
            >
              <TrendingUp className="w-3 h-3" /> Line
            </button>
          </div>

          <button
            type="button"
            onClick={() => void fetchKlines()}
            disabled={loading}
            className="p-1.5 rounded-lg border transition disabled:opacity-50"
            style={{
              backgroundColor: palette.surfaceAlt,
              borderColor: palette.border,
              color: palette.textMuted,
            }}
            title="Refresh chart"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {/* Timeframe selector row */}
      <div
        className="grid grid-cols-5 rounded-xl border p-0.5 gap-0.5"
        style={{ backgroundColor: palette.inputBg, borderColor: palette.border }}
      >
        {TIMEFRAMES.map((tf) => {
          const active = interval === tf;
          return (
            <button
              key={tf}
              type="button"
              onClick={() => setInterval(tf)}
              className="py-1.5 rounded-lg text-[11px] font-mono font-bold transition"
              style={{
                backgroundColor: active ? palette.surfaceAccent : "transparent",
                color: active ? palette.primary : palette.textSubtle,
                borderWidth: active ? 1 : 0,
                borderColor: active ? palette.primary : "transparent",
              }}
            >
              {tf}
            </button>
          );
        })}
      </div>

      {/* Entry / TP / SL / Live 2x2 Intimation Grid */}
      <div className="grid grid-cols-2 gap-1.5 text-[11px]">
        <div
          className="rounded-xl border px-2.5 py-2"
          style={{ backgroundColor: palette.dangerBg, borderColor: isDark ? "rgba(251,113,133,0.3)" : "rgba(225,29,72,0.22)" }}
        >
          <div className="flex items-center justify-between text-[9px] font-bold uppercase tracking-wide" style={{ color: downColor }}>
            <span>Stop Loss (SL)</span>
            {isOpen && sl !== null && (
              position.slPlaced ? (
                <span className="inline-flex items-center gap-0.5" style={{ color: upColor }}>
                  <CheckCircle2 className="w-2.5 h-2.5" /> Set
                </span>
              ) : (
                <span className="inline-flex items-center gap-0.5" style={{ color: palette.warning }}>
                  <AlertTriangle className="w-2.5 h-2.5" /> Missing
                </span>
              )
            )}
          </div>
          <div className="font-mono font-bold mt-0.5 truncate" style={{ color: palette.text }}>
            {fmtPrice(sl)}
            {slPct !== null && (
              <span className="ml-1 text-[10px] font-normal" style={{ color: downColor }}>
                ({slPct >= 0 ? "+" : ""}{slPct.toFixed(1)}%)
              </span>
            )}
          </div>
        </div>

        <div
          className="rounded-xl border px-2.5 py-2"
          style={{ backgroundColor: palette.successBg, borderColor: isDark ? "rgba(52,211,153,0.3)" : "rgba(5,150,105,0.22)" }}
        >
          <div className="flex items-center justify-between text-[9px] font-bold uppercase tracking-wide" style={{ color: upColor }}>
            <span>Take Profit (TP)</span>
            {isOpen && tp !== null && (
              position.tpPlaced ? (
                <span className="inline-flex items-center gap-0.5" style={{ color: upColor }}>
                  <CheckCircle2 className="w-2.5 h-2.5" /> Set
                </span>
              ) : (
                <span className="inline-flex items-center gap-0.5" style={{ color: palette.warning }}>
                  <AlertTriangle className="w-2.5 h-2.5" /> Missing
                </span>
              )
            )}
          </div>
          <div className="font-mono font-bold mt-0.5 truncate" style={{ color: palette.text }}>
            {fmtPrice(tp)}
            {tpPct !== null && (
              <span className="ml-1 text-[10px] font-normal" style={{ color: upColor }}>
                ({tpPct >= 0 ? "+" : ""}{tpPct.toFixed(1)}%)
              </span>
            )}
          </div>
        </div>

        <div
          className="rounded-xl border px-2.5 py-2"
          style={{ backgroundColor: palette.surfaceAccent, borderColor: isDark ? "rgba(59,130,246,0.35)" : "rgba(37,99,235,0.22)" }}
        >
          <div className="text-[9px] font-bold uppercase tracking-wide" style={{ color: palette.primary }}>
            {isPending ? "Limit Entry" : "Entry Price"}
          </div>
          <div className="font-mono font-bold mt-0.5 truncate" style={{ color: palette.text }}>
            {fmtPrice(entry)}
          </div>
        </div>

        <div
          className="rounded-xl border px-2.5 py-2"
          style={{ backgroundColor: palette.surfaceAlt, borderColor: palette.border }}
        >
          <div className="text-[9px] font-bold uppercase tracking-wide" style={{ color: palette.textSubtle }}>
            {!isOpen && !isPending ? "Exit & PnL" : "Live & PnL"}
          </div>
          <div className="font-mono font-bold mt-0.5 flex items-baseline gap-1 min-w-0">
            <span className="truncate" style={{ color: palette.text }}>{fmtPrice(livePrice)}</span>
            <span
              className="text-[10px] font-semibold ml-auto shrink-0"
              style={{ color: displayPnl >= 0 ? upColor : downColor }}
            >
              {displayPnl >= 0 ? "+" : ""}{displayPnl.toFixed(2)}
            </span>
          </div>
        </div>
      </div>

      {/* SL <-> Entry <-> Live <-> TP Progress Gauge */}
      {progress && (
        <div className="px-0.5">
          <div
            className="relative h-2 rounded-full overflow-visible"
            style={{
              background: isDark
                ? "linear-gradient(90deg, rgba(251,113,133,0.45) 0%, rgba(59,130,246,0.4) 50%, rgba(52,211,153,0.45) 100%)"
                : "linear-gradient(90deg, #fecdd3 0%, #dbeafe 50%, #a7f3d0 100%)",
            }}
          >
            <div
              className="absolute top-[-3px] w-0.5 h-3.5 rounded-full"
              style={{ left: `${progress.entryPos}%`, backgroundColor: entryColor }}
              title={`Entry: ${fmtPrice(entry)}`}
            />
            {progress.currentPos !== null && (
              <div
                className="absolute top-[-4px] w-3 h-3 -ml-1.5 rounded-full border-2 shadow"
                style={{
                  left: `${progress.currentPos}%`,
                  backgroundColor: isDark ? "#f8fafc" : "#0f172a",
                  borderColor: isDark ? "#0f172a" : "#ffffff",
                }}
                title={`Current: ${fmtPrice(livePrice)}`}
              />
            )}
          </div>
          <div className="flex justify-between text-[9px] mt-1 font-mono" style={{ color: palette.textSubtle }}>
            <span>SL {fmtPrice(sl)}</span>
            <span>Entry {fmtPrice(entry)}</span>
            <span>TP {fmtPrice(tp)}</span>
          </div>
        </div>
      )}

      {/* Warnings / S/R Plan */}
      {isOpen && position.protectionError && (!position.slPlaced || !position.tpPlaced) && (
        <div
          className="rounded-xl border px-2.5 py-2 text-[11px] flex items-start gap-2"
          style={{
            backgroundColor: palette.warningBg,
            borderColor: isDark ? "rgba(251,191,36,0.35)" : "rgba(217,119,6,0.28)",
            color: palette.warning,
          }}
        >
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span className="leading-snug">
            <strong>SL/TP warning:</strong> {position.protectionError}
          </span>
        </div>
      )}
      {position.srNote && (
        <div
          className="text-[11px] rounded-xl px-2.5 py-1.5 border leading-snug"
          style={{
            backgroundColor: palette.inputBg,
            borderColor: palette.border,
            color: palette.textMuted,
          }}
        >
          <strong style={{ color: palette.text }}>S/R Plan:</strong> {position.srNote}
        </div>
      )}

      {/* Interactive Recharts Canvas */}
      <div
        className="h-[260px] w-full rounded-2xl border p-1.5 overflow-hidden"
        style={{ backgroundColor: chartCanvasBg, borderColor: palette.border }}
      >
        {loading && candles.length === 0 ? (
          <div className="h-full flex items-center justify-center gap-2 text-xs" style={{ color: palette.textSubtle }}>
            <Loader2 className="w-4 h-4 animate-spin" style={{ color: palette.primary }} />
            Loading {position.symbol} ({interval})...
          </div>
        ) : error ? (
          <div className="h-full flex flex-col items-center justify-center gap-2 text-xs" style={{ color: downColor }}>
            <span className="text-center px-3">{error}</span>
            <button
              type="button"
              onClick={() => void fetchKlines()}
              className="px-3 py-1.5 rounded-lg border font-semibold"
              style={{
                backgroundColor: palette.dangerBg,
                borderColor: palette.danger,
                color: palette.danger,
              }}
            >
              Retry
            </button>
          </div>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={candles} margin={{ top: 12, right: 6, left: 0, bottom: 2 }}>
              <defs>
                <linearGradient id={`priceGrad-${position.id}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor={palette.primary} stopOpacity={isDark ? 0.36 : 0.25} />
                  <stop offset="95%" stopColor={palette.primary} stopOpacity={0.02} />
                </linearGradient>
              </defs>

              <CartesianGrid strokeDasharray="3 3" stroke={gridColor} />

              <XAxis
                dataKey="label"
                tick={{ fontSize: 9, fill: axisTextColor }}
                minTickGap={32}
                axisLine={{ stroke: axisLineColor }}
                tickLine={false}
              />
              <YAxis
                orientation="right"
                domain={yDomain}
                tick={{ fontSize: 9, fill: axisTextColor }}
                tickFormatter={(v) => fmtPrice(Number(v))}
                width={58}
                axisLine={false}
                tickLine={false}
              />

              <Tooltip content={renderTooltip} cursor={{ stroke: palette.textSubtle, strokeDasharray: "4 4" }} />

              {tpZone && (
                <ReferenceArea
                  y1={tpZone[0]}
                  y2={tpZone[1]}
                  fill={upColor}
                  fillOpacity={isDark ? 0.14 : 0.09}
                  ifOverflow="extendDomain"
                />
              )}
              {slZone && (
                <ReferenceArea
                  y1={slZone[0]}
                  y2={slZone[1]}
                  fill={downColor}
                  fillOpacity={isDark ? 0.14 : 0.09}
                  ifOverflow="extendDomain"
                />
              )}

              {chartStyle === "candles" ? (
                <Bar
                  dataKey="wickRange"
                  shape={candleShape}
                  isAnimationActive={false}
                />
              ) : (
                <Area
                  type="monotone"
                  dataKey="close"
                  stroke={palette.primary}
                  strokeWidth={2}
                  fill={`url(#priceGrad-${position.id})`}
                  dot={false}
                  activeDot={{ r: 4, strokeWidth: 2, stroke: chartCanvasBg, fill: palette.primary }}
                  isAnimationActive={false}
                />
              )}

              {entry > 0 && (
                <ReferenceLine
                  y={entry}
                  stroke={entryColor}
                  strokeWidth={1.6}
                  strokeDasharray="5 3"
                  label={{
                    value: `ENTRY ${fmtPrice(entry)}`,
                    position: "insideTopLeft",
                    fill: entryColor,
                    fontSize: 9,
                    fontWeight: 700,
                  }}
                />
              )}

              {tp !== null && tp > 0 && (
                <ReferenceLine
                  y={tp}
                  stroke={upColor}
                  strokeWidth={1.6}
                  strokeDasharray="4 3"
                  label={{
                    value: `TP ${fmtPrice(tp)}${tpPct !== null ? ` (${tpPct >= 0 ? "+" : ""}${tpPct.toFixed(1)}%)` : ""}${isOpen ? (position.tpPlaced ? " ✓" : " ⚠") : ""}`,
                    position: "insideTopLeft",
                    fill: upColor,
                    fontSize: 9,
                    fontWeight: 700,
                  }}
                />
              )}

              {sl !== null && sl > 0 && (
                <ReferenceLine
                  y={sl}
                  stroke={downColor}
                  strokeWidth={1.6}
                  strokeDasharray="4 3"
                  label={{
                    value: `SL ${fmtPrice(sl)}${slPct !== null ? ` (${slPct >= 0 ? "+" : ""}${slPct.toFixed(1)}%)` : ""}${isOpen ? (position.slPlaced ? " ✓" : " ⚠") : ""}`,
                    position: "insideBottomLeft",
                    fill: downColor,
                    fontSize: 9,
                    fontWeight: 700,
                  }}
                />
              )}

              {livePrice !== null && livePrice > 0 && (
                <ReferenceLine
                  y={livePrice}
                  stroke={liveLineColor}
                  strokeWidth={1.1}
                  strokeDasharray="2 2"
                />
              )}
            </ComposedChart>
          </ResponsiveContainer>
        )}
      </div>
    </div>
  );
}
