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

export interface ChartPosition {
  id: string;
  market?: "SPOT" | "FUTURES";
  symbol: string;
  side: string;
  entryPrice: number;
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
  // Bar range [low, high] so Recharts allocates proper slot width and Y scale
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
function CandleShape(props: any) {
  const { x, y, width, height, payload } = props;
  if (!payload || typeof x !== "number" || typeof y !== "number" || typeof height !== "number") {
    return null;
  }
  const { open, high, low, close, isUp } = payload as CandlePoint;
  const range = high - low;
  const color = isUp ? "#10b981" : "#f43f5e";
  const centerX = x + width / 2;

  if (range <= 0 || height <= 0) {
    return <line x1={x + 1} x2={x + width - 1} y1={y} y2={y} stroke={color} strokeWidth={1.5} />;
  }

  const priceToY = (p: number) => y + ((high - p) / range) * height;
  const bodyTop = priceToY(Math.max(open, close));
  const bodyBottom = priceToY(Math.min(open, close));
  const bodyHeight = Math.max(2, bodyBottom - bodyTop);
  const bodyWidth = Math.max(2, Math.min(width * 0.72, 12));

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
        fillOpacity={isUp ? 0.9 : 0.95}
        stroke={color}
        strokeWidth={0.6}
      />
    </g>
  );
}

export function PositionChart({
  position,
  testnet = true,
}: {
  position: ChartPosition;
  testnet?: boolean;
}) {
  const [interval, setInterval] = useState<Timeframe>("1h");
  const [chartStyle, setChartStyle] = useState<"candles" | "area">("candles");
  const [candles, setCandles] = useState<CandlePoint[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const market = position.market === "FUTURES" ? "FUTURES" : "SPOT";
  const isShort = position.side === "SHORT";
  const isOpen = position.status === "open";
  const isPending = position.status === "pending";

  const fetchKlines = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const mode = testnet ? "testnet" : "live";
      const limit = interval === "5m" ? 96 : 80;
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
    typeof position.markPrice === "number" && Number.isFinite(position.markPrice) && position.markPrice > 0
      ? position.markPrice
      : lastClose;

  // Always include entry, TP, SL, livePrice, and candle extremes inside Y domain so levels are never clipped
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

  // Distance & R:R calculations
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

  // Normalized 0..100 progress bar between SL (0%) and TP (100%)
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
      <div className="rounded-xl border border-gray-200 bg-white/95 backdrop-blur-md shadow-lg px-3 py-2 text-[11px] text-gray-700 min-w-[170px]">
        <div className="font-semibold text-gray-800 border-b border-gray-100 pb-1 mb-1">
          {new Date(d.time).toLocaleString()}
        </div>
        <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 font-mono">
          <span className="text-gray-400">O:</span>
          <span className="text-right">{fmtPrice(d.open)}</span>
          <span className="text-gray-400">H:</span>
          <span className="text-right text-emerald-600">{fmtPrice(d.high)}</span>
          <span className="text-gray-400">L:</span>
          <span className="text-right text-rose-600">{fmtPrice(d.low)}</span>
          <span className="text-gray-400">C:</span>
          <span className={`text-right font-semibold ${d.isUp ? "text-emerald-600" : "text-rose-600"}`}>
            {fmtPrice(d.close)}
          </span>
          <span className="text-gray-400">Vol:</span>
          <span className="text-right">{d.volume.toLocaleString(undefined, { maximumFractionDigits: 2 })}</span>
        </div>
        {deltaPct !== null && (
          <div className="mt-1.5 pt-1 border-t border-gray-100 flex items-center justify-between">
            <span className="text-gray-400">vs Entry:</span>
            <span className={`font-semibold font-mono ${deltaPct >= 0 ? "text-emerald-600" : "text-rose-600"}`}>
              {deltaPct >= 0 ? "+" : ""}
              {deltaPct.toFixed(2)}%
            </span>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="bg-white/70 border-t border-gray-100 p-4 space-y-3">
      {/* Header & Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-bold text-sm text-gray-800">{position.symbol}</span>
          <span
            className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border border-gray-200 ${
              market === "FUTURES" ? "bg-blue-50 text-blue-600" : "bg-gray-100 text-gray-600"
            }`}
          >
            {market}
            {market === "FUTURES" && position.marginType ? ` · ${position.marginType}` : ""}
          </span>
          <span
            className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
              isShort ? "bg-rose-50 text-rose-600" : "bg-emerald-50 text-emerald-600"
            }`}
          >
            {position.side} {position.leverage ?? 1}x
          </span>
          <span
            className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
              isPending
                ? "bg-amber-50 text-amber-700"
                : isOpen
                  ? "bg-blue-50 text-blue-600"
                  : "bg-gray-100 text-gray-500"
            }`}
          >
            {position.status.toUpperCase()}
          </span>
          {rrRatio !== null && (
            <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-gray-100 text-gray-700">
              R:R 1:{rrRatio.toFixed(2)}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* Style toggle */}
          <div className="inline-flex rounded-lg border border-gray-200 bg-gray-50 p-0.5">
            <button
              type="button"
              onClick={() => setChartStyle("candles")}
              className={`px-2 py-1 rounded-md text-[11px] font-medium flex items-center gap-1 transition ${
                chartStyle === "candles"
                  ? "bg-white text-blue-600 shadow-sm"
                  : "text-gray-500 hover:text-gray-800"
              }`}
            >
              <CandlestickChart className="w-3.5 h-3.5" /> Candles
            </button>
            <button
              type="button"
              onClick={() => setChartStyle("area")}
              className={`px-2 py-1 rounded-md text-[11px] font-medium flex items-center gap-1 transition ${
                chartStyle === "area"
                  ? "bg-white text-blue-600 shadow-sm"
                  : "text-gray-500 hover:text-gray-800"
              }`}
            >
              <TrendingUp className="w-3.5 h-3.5" /> Line
            </button>
          </div>

          {/* Timeframes */}
          <div className="inline-flex rounded-lg border border-gray-200 bg-gray-50 p-0.5">
            {TIMEFRAMES.map((tf) => (
              <button
                key={tf}
                type="button"
                onClick={() => setInterval(tf)}
                className={`px-2 py-1 rounded-md text-[11px] font-mono font-medium transition ${
                  interval === tf
                    ? "bg-white text-blue-600 shadow-sm"
                    : "text-gray-500 hover:text-gray-800"
                }`}
              >
                {tf}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => void fetchKlines()}
            disabled={loading}
            className="p-1.5 rounded-lg border border-gray-200 bg-white text-gray-600 hover:text-blue-600 transition disabled:opacity-50"
            title="Refresh chart"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {/* Entry / TP / SL Intimation Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 text-xs">
        <div className="rounded-xl border border-rose-200/70 bg-rose-50 px-3 py-2">
          <div className="flex items-center justify-between text-[10px] font-semibold uppercase text-rose-600">
            <span>Stop Loss (SL)</span>
            {isOpen && sl !== null && (
              position.slPlaced ? (
                <span className="inline-flex items-center gap-0.5 text-emerald-600">
                  <CheckCircle2 className="w-3 h-3" /> Set
                </span>
              ) : (
                <span className="inline-flex items-center gap-0.5 text-amber-600">
                  <AlertTriangle className="w-3 h-3" /> Missing
                </span>
              )
            )}
          </div>
          <div className="font-mono font-bold text-gray-800 mt-0.5">
            {fmtPrice(sl)}
            {slPct !== null && (
              <span className="ml-1.5 text-[11px] font-normal text-rose-600">
                ({slPct >= 0 ? "+" : ""}{slPct.toFixed(2)}%)
              </span>
            )}
          </div>
        </div>

        <div className="rounded-xl border border-blue-200/70 bg-blue-50 px-3 py-2">
          <div className="text-[10px] font-semibold uppercase text-blue-600">
            {isPending ? "Limit Entry (Pending)" : "Entry Price"}
          </div>
          <div className="font-mono font-bold text-gray-800 mt-0.5">{fmtPrice(entry)}</div>
        </div>

        <div className="rounded-xl border border-gray-200 bg-gray-50 px-3 py-2">
          <div className="text-[10px] font-semibold uppercase text-gray-500">
            {isOpen ? "Live Price & PnL" : "Current Price"}
          </div>
          <div className="font-mono font-bold text-gray-800 mt-0.5 flex items-baseline gap-1.5">
            <span>{fmtPrice(livePrice)}</span>
            {livePct !== null && (
              <span className={`text-[11px] font-semibold ${livePct >= 0 ? "text-emerald-600" : "text-rose-600"}`}>
                {livePct >= 0 ? "+" : ""}{livePct.toFixed(2)}%
              </span>
            )}
            <span className={`text-[10px] font-medium ml-auto ${displayPnl >= 0 ? "text-emerald-600" : "text-rose-600"}`}>
              {displayPnl >= 0 ? "+" : ""}{displayPnl.toFixed(2)} USDT
            </span>
          </div>
        </div>

        <div className="rounded-xl border border-emerald-200/70 bg-emerald-50 px-3 py-2">
          <div className="flex items-center justify-between text-[10px] font-semibold uppercase text-emerald-600">
            <span>Take Profit (TP)</span>
            {isOpen && tp !== null && (
              position.tpPlaced ? (
                <span className="inline-flex items-center gap-0.5 text-emerald-600">
                  <CheckCircle2 className="w-3 h-3" /> Set
                </span>
              ) : (
                <span className="inline-flex items-center gap-0.5 text-amber-600">
                  <AlertTriangle className="w-3 h-3" /> Missing
                </span>
              )
            )}
          </div>
          <div className="font-mono font-bold text-gray-800 mt-0.5">
            {fmtPrice(tp)}
            {tpPct !== null && (
              <span className="ml-1.5 text-[11px] font-normal text-emerald-600">
                ({tpPct >= 0 ? "+" : ""}{tpPct.toFixed(2)}%)
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Visual SL <-> Entry <-> Live <-> TP Progress Gauge */}
      {progress && (
        <div className="px-1">
          <div className="relative h-2 rounded-full bg-gradient-to-r from-rose-200 via-blue-100 to-emerald-200 overflow-visible">
            {/* Entry marker */}
            <div
              className="absolute top-[-3px] w-0.5 h-3.5 bg-blue-600 rounded-full"
              style={{ left: `${progress.entryPos}%` }}
              title={`Entry: ${fmtPrice(entry)}`}
            />
            {/* Live price marker */}
            {progress.currentPos !== null && (
              <div
                className="absolute top-[-4px] w-3 h-3 -ml-1.5 rounded-full bg-gray-900 border-2 border-white shadow"
                style={{ left: `${progress.currentPos}%` }}
                title={`Current: ${fmtPrice(livePrice)}`}
              />
            )}
          </div>
          <div className="flex justify-between text-[10px] text-gray-500 mt-1 font-mono">
            <span>SL {fmtPrice(sl)}</span>
            <span>Entry {fmtPrice(entry)}</span>
            <span>TP {fmtPrice(tp)}</span>
          </div>
        </div>
      )}

      {/* Warnings / S/R Reasoning */}
      {isOpen && position.protectionError && (!position.slPlaced || !position.tpPlaced) && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-800 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
          <span>
            <strong>Exchange SL/TP warning:</strong> {position.protectionError}
          </span>
        </div>
      )}
      {position.srNote && (
        <div className="text-[11px] text-gray-500 bg-gray-50 rounded-xl px-3 py-1.5 border border-gray-100">
          <strong className="text-gray-700">S/R Plan:</strong> {position.srNote}
        </div>
      )}

      {/* Interactive Chart Area */}
      <div className="h-[320px] w-full rounded-2xl border border-gray-200 bg-white/80 p-2">
        {loading && candles.length === 0 ? (
          <div className="h-full flex items-center justify-center gap-2 text-xs text-gray-500">
            <Loader2 className="w-4 h-4 animate-spin text-blue-600" /> Loading {position.symbol} ({interval}) chart...
          </div>
        ) : error ? (
          <div className="h-full flex flex-col items-center justify-center gap-2 text-xs text-rose-600">
            <span>{error}</span>
            <button
              type="button"
              onClick={() => void fetchKlines()}
              className="px-3 py-1 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700"
            >
              Retry
            </button>
          </div>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={candles} margin={{ top: 14, right: 86, left: 4, bottom: 4 }}>
              <defs>
                <linearGradient id={`priceGrad-${position.id}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#3b82f6" stopOpacity={0.28} />
                  <stop offset="95%" stopColor="#3b82f6" stopOpacity={0.02} />
                </linearGradient>
              </defs>

              <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.22)" />

              <XAxis
                dataKey="label"
                tick={{ fontSize: 10, fill: "#64748b" }}
                minTickGap={28}
                axisLine={{ stroke: "rgba(148,163,184,0.3)" }}
                tickLine={false}
              />
              <YAxis
                orientation="right"
                domain={yDomain}
                tick={{ fontSize: 10, fill: "#64748b" }}
                tickFormatter={(v) => fmtPrice(Number(v))}
                width={74}
                axisLine={false}
                tickLine={false}
              />

              <Tooltip content={renderTooltip} cursor={{ stroke: "#94a3b8", strokeDasharray: "4 4" }} />

              {/* Profit (TP) & Risk (SL) shaded zones */}
              {tpZone && (
                <ReferenceArea
                  y1={tpZone[0]}
                  y2={tpZone[1]}
                  fill="#10b981"
                  fillOpacity={0.09}
                  ifOverflow="extendDomain"
                />
              )}
              {slZone && (
                <ReferenceArea
                  y1={slZone[0]}
                  y2={slZone[1]}
                  fill="#f43f5e"
                  fillOpacity={0.09}
                  ifOverflow="extendDomain"
                />
              )}

              {/* Price series */}
              {chartStyle === "candles" ? (
                <Bar
                  dataKey="wickRange"
                  shape={<CandleShape />}
                  isAnimationActive={false}
                />
              ) : (
                <Area
                  type="monotone"
                  dataKey="close"
                  stroke="#3b82f6"
                  strokeWidth={2}
                  fill={`url(#priceGrad-${position.id})`}
                  dot={false}
                  activeDot={{ r: 4, strokeWidth: 2, stroke: "#fff", fill: "#3b82f6" }}
                  isAnimationActive={false}
                />
              )}

              {/* Entry, TP, SL, and Live Mark horizontal intimation lines */}
              {entry > 0 && (
                <ReferenceLine
                  y={entry}
                  stroke="#2563eb"
                  strokeWidth={1.8}
                  strokeDasharray="6 3"
                  label={{
                    value: `ENTRY ${fmtPrice(entry)}`,
                    position: "insideTopLeft",
                    fill: "#1d4ed8",
                    fontSize: 10,
                    fontWeight: 700,
                  }}
                />
              )}

              {tp !== null && tp > 0 && (
                <ReferenceLine
                  y={tp}
                  stroke="#059669"
                  strokeWidth={1.8}
                  strokeDasharray="5 3"
                  label={{
                    value: `TP ${fmtPrice(tp)}${tpPct !== null ? ` (${tpPct >= 0 ? "+" : ""}${tpPct.toFixed(1)}%)` : ""}${isOpen ? (position.tpPlaced ? " ✓" : " ⚠") : ""}`,
                    position: "insideTopLeft",
                    fill: "#047857",
                    fontSize: 10,
                    fontWeight: 700,
                  }}
                />
              )}

              {sl !== null && sl > 0 && (
                <ReferenceLine
                  y={sl}
                  stroke="#e11d48"
                  strokeWidth={1.8}
                  strokeDasharray="5 3"
                  label={{
                    value: `SL ${fmtPrice(sl)}${slPct !== null ? ` (${slPct >= 0 ? "+" : ""}${slPct.toFixed(1)}%)` : ""}${isOpen ? (position.slPlaced ? " ✓" : " ⚠") : ""}`,
                    position: "insideBottomLeft",
                    fill: "#be123c",
                    fontSize: 10,
                    fontWeight: 700,
                  }}
                />
              )}

              {livePrice !== null && livePrice > 0 && (
                <ReferenceLine
                  y={livePrice}
                  stroke="#4f46e5"
                  strokeWidth={1.2}
                  strokeDasharray="2 2"
                  label={{
                    value: `NOW ${fmtPrice(livePrice)}`,
                    position: "right",
                    fill: "#4338ca",
                    fontSize: 10,
                    fontWeight: 600,
                  }}
                />
              )}
            </ComposedChart>
          </ResponsiveContainer>
        )}
      </div>
    </div>
  );
}
