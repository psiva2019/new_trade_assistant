"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  ExternalLink,
  Loader2,
  Newspaper,
  RefreshCw,
  Sparkles,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import { apiGet } from "@/lib/api";
import type { Palette } from "@/lib/theme";
import { FoldableCard } from "./FoldableCard";
import type { BinancePnl, Position } from "./types";

interface MarketCoin {
  id: string;
  symbol: string;
  name: string;
  image?: string;
  currentPrice: number;
  priceChange24h: number;
  marketCap?: number;
  volume?: number;
}

interface HighImpactNewsItem {
  id: string;
  title: string;
  source: string;
  url: string;
  publishedAt: string;
  impact: "HIGH" | "MEDIUM" | "INFO";
  tags?: string[];
}

interface CandlePoint {
  time: number;
  label: string;
  price: number;
  high: number;
  low: number;
}

const DEFAULT_COINS = ["BTC", "ETH", "SOL", "BNB", "XRP", "DOGE", "ADA", "AVAX", "LINK", "NEAR"];
const TIMEFRAMES = ["15m", "1h", "4h", "1d"] as const;
type Timeframe = (typeof TIMEFRAMES)[number];
const REFRESH_OPTIONS_MINS = [1, 2, 5, 10, 15] as const;
const NEWS_INTERVAL_STORAGE_KEY = "home_news_refresh_mins";

function fmtPrice(v: number | null | undefined): string {
  if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) return "—";
  if (v >= 1000) return `$${v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (v >= 1) return `$${v.toFixed(4)}`;
  if (v >= 0.01) return `$${v.toFixed(5)}`;
  return `$${v.toFixed(6)}`;
}

function fmtMarketCap(v: number | undefined): string {
  if (!Number.isFinite(Number(v)) || !v) return "";
  if (v >= 1e12) return `$${(v / 1e12).toFixed(2)}T`;
  if (v >= 1e9) return `$${(v / 1e9).toFixed(1)}B`;
  if (v >= 1e6) return `$${(v / 1e6).toFixed(0)}M`;
  return `$${v.toFixed(0)}`;
}

function fmtRelTime(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms < 0) return "just now";
  const mins = Math.floor(ms / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

function fmtCandleLabel(ts: number, tf: Timeframe): string {
  const d = new Date(ts);
  if (tf === "1d") return d.toLocaleDateString([], { month: "short", day: "numeric" });
  if (tf === "4h") return d.toLocaleDateString([], { month: "short", day: "numeric" });
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

interface HomeViewProps {
  palette: Palette;
  testnet: boolean;
  positions?: Position[];
  livePnl?: BinancePnl | null;
  maxOpenPositions?: number | null;
  onOpenTrades?: () => void;
  onAskNova?: (prompt: string) => void;
}

export function HomeView({
  palette,
  testnet,
  positions = [],
  livePnl = null,
  maxOpenPositions = null,
  onOpenTrades,
  onAskNova,
}: HomeViewProps) {
  const [selectedCoin, setSelectedCoin] = useState("BTC");
  const [timeframe, setTimeframe] = useState<Timeframe>("1h");
  const [candles, setCandles] = useState<CandlePoint[]>([]);
  const [chartLoading, setChartLoading] = useState(false);
  const [chartError, setChartError] = useState<string | null>(null);

  const [topCoins, setTopCoins] = useState<MarketCoin[]>([]);
  const [coinsLoading, setCoinsLoading] = useState(false);
  const [coinsError, setCoinsError] = useState<string | null>(null);

  const [news, setNews] = useState<HighImpactNewsItem[]>([]);
  const [newsLoading, setNewsLoading] = useState(false);
  const [newsError, setNewsError] = useState<string | null>(null);
  const [newsFetchedAt, setNewsFetchedAt] = useState<number | null>(null);
  const [refreshMins, setRefreshMins] = useState<number>(() => {
    if (typeof window === "undefined") return 5;
    const saved = Number(window.localStorage.getItem(NEWS_INTERVAL_STORAGE_KEY));
    return REFRESH_OPTIONS_MINS.includes(saved as any) ? saved : 5;
  });
  const [countdownSec, setCountdownSec] = useState<number>(300);
  const newsInFlightRef = useRef(false);

  const coinOptions = useMemo(() => {
    const list = topCoins.map((c) => c.symbol.toUpperCase());
    const merged = Array.from(new Set([...(list.length > 0 ? list : DEFAULT_COINS), selectedCoin]));
    return merged.slice(0, 12);
  }, [topCoins, selectedCoin]);

  const activeCoinInfo = useMemo(
    () => topCoins.find((c) => c.symbol.toUpperCase() === selectedCoin.toUpperCase()) ?? null,
    [topCoins, selectedCoin]
  );

  const loadTopCoins = useCallback(async () => {
    setCoinsLoading(true);
    setCoinsError(null);
    try {
      const res = (await apiGet("/api/market/coins")) as any;
      const list: MarketCoin[] = Array.isArray(res?.coins) ? res.coins.slice(0, 10) : [];
      setTopCoins(list);
    } catch (err: any) {
      setCoinsError(err?.message ?? "Could not load Top 10 coins");
    } finally {
      setCoinsLoading(false);
    }
  }, []);

  const loadChart = useCallback(
    async (coin: string, tf: Timeframe) => {
      setChartLoading(true);
      setChartError(null);
      try {
        const pair = coin.toUpperCase().endsWith("USDT") ? coin.toUpperCase() : `${coin.toUpperCase()}USDT`;
        const market = "SPOT";
        const res = (await apiGet(
          `/api/binance/klines/${pair}?market=${market}&interval=${tf}&limit=48&testnet=${testnet ? "1" : "0"}`
        )) as any;
        const raw: any[] = Array.isArray(res?.klines) ? res.klines : [];
        const pts: CandlePoint[] = raw
          .map((k) => ({
            time: Number(k.openTime),
            label: fmtCandleLabel(Number(k.openTime), tf),
            price: Number(k.close),
            high: Number(k.high),
            low: Number(k.low),
          }))
          .filter((p) => Number.isFinite(p.price) && p.price > 0);
        setCandles(pts);
      } catch (err: any) {
        setChartError(err?.message ?? "Chart unavailable");
        setCandles([]);
      } finally {
        setChartLoading(false);
      }
    },
    [testnet]
  );

  const loadNews = useCallback(async (silent = false) => {
    if (newsInFlightRef.current) return;
    newsInFlightRef.current = true;
    if (!silent) setNewsLoading(true);
    setNewsError(null);
    try {
      const res = (await apiGet("/api/market/high-impact-news")) as any;
      setNews(Array.isArray(res?.items) ? res.items : []);
      setNewsFetchedAt(Date.now());
    } catch (err: any) {
      if (!silent) setNewsError(err?.message ?? "Could not load crypto news");
    } finally {
      newsInFlightRef.current = false;
      setNewsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadTopCoins();
    void loadNews(false);
  }, [loadTopCoins, loadNews]);

  useEffect(() => {
    void loadChart(selectedCoin, timeframe);
  }, [selectedCoin, timeframe, loadChart]);

  // Save configurable news refresh interval
  const handleChangeRefreshMins = (mins: number) => {
    setRefreshMins(mins);
    setCountdownSec(mins * 60);
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem(NEWS_INTERVAL_STORAGE_KEY, String(mins));
      } catch {
        // ignore
      }
    }
  };

  // Auto-refresh high-impact news on configurable interval (default 5 min)
  useEffect(() => {
    const intervalMs = Math.max(1, refreshMins) * 60_000;
    const id = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      void loadNews(true);
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [refreshMins, loadNews]);

  // Live countdown ticker for next news refresh
  useEffect(() => {
    const id = window.setInterval(() => {
      if (!newsFetchedAt) {
        setCountdownSec(refreshMins * 60);
        return;
      }
      const nextMs = newsFetchedAt + refreshMins * 60_000;
      setCountdownSec(Math.max(0, Math.round((nextMs - Date.now()) / 1000)));
    }, 1000);
    return () => window.clearInterval(id);
  }, [newsFetchedAt, refreshMins]);

  const lastCandlePrice = candles.length > 0 ? candles[candles.length - 1].price : null;
  const firstCandlePrice = candles.length > 0 ? candles[0].price : null;
  const chartChangePct =
    lastCandlePrice && firstCandlePrice && firstCandlePrice > 0
      ? ((lastCandlePrice - firstCandlePrice) / firstCandlePrice) * 100
      : null;
  const isUp = (chartChangePct ?? activeCoinInfo?.priceChange24h ?? 0) >= 0;
  const chartColor = isUp ? palette.success : palette.danger;

  const countdownLabel = `${Math.floor(countdownSec / 60)}:${String(countdownSec % 60).padStart(2, "0")}`;

  const activePositions = useMemo(
    () => positions.filter((p) => p.status === "open" || p.status === "pending"),
    [positions]
  );
  const openCount = activePositions.filter((p) => p.status === "open").length;
  const pendingCount = activePositions.filter((p) => p.status === "pending").length;
  const spotCount = activePositions.filter((p) => (p.market ?? "SPOT") === "SPOT").length;
  const futuresCount = activePositions.filter((p) => p.market === "FUTURES").length;
  const openUpnl = typeof livePnl?.unrealizedPnl === "number" ? livePnl.unrealizedPnl : null;
  const realized24h = typeof livePnl?.realized?.today24h === "number" ? livePnl.realized.today24h : null;
  const realized7d = typeof livePnl?.realized?.days7 === "number" ? livePnl.realized.days7 : null;
  const fmtSignedUsd = (v: number | null) =>
    v === null || !Number.isFinite(v) ? "—" : `${v >= 0 ? "+" : "-"}$${Math.abs(v).toFixed(2)}`;

  return (
    <div className="p-3.5 space-y-3">
      {/* Card 0: Positions & PnL Summary */}
      <FoldableCard
        title="Positions & PnL"
        summary={`${activePositions.length} active (${spotCount} Spot · ${futuresCount} Futures) · uPnL ${fmtSignedUsd(openUpnl)}`}
        info="Quick snapshot of total active entries (open + pending LIMIT), Spot vs Futures count, live open unrealized PnL (uPnL), and 24h/7d realized PnL."
        defaultOpen
        palette={palette}
        rightSlot={
          onOpenTrades ? (
            <button
              type="button"
              onClick={onOpenTrades}
              className="rounded-full border px-2.5 py-1 text-[10px] font-bold transition active:scale-95"
              style={{
                backgroundColor: palette.surfaceAccent,
                borderColor: palette.primary,
                color: palette.primary,
              }}
            >
              Open Trades
            </button>
          ) : undefined
        }
      >
        <div className="grid grid-cols-2 gap-2">
          <div
            className="rounded-xl border p-2.5 min-w-0"
            style={{ backgroundColor: palette.surfaceAlt, borderColor: palette.border }}
          >
            <div className="text-[9.5px] font-bold uppercase tracking-wider" style={{ color: palette.textSubtle }}>
              Total Positions
            </div>
            <div className="text-[18px] font-extrabold font-mono leading-tight mt-0.5" style={{ color: palette.text }}>
              {activePositions.length}
              {maxOpenPositions ? (
                <span className="text-[11px] font-semibold ml-1" style={{ color: palette.textSubtle }}>
                  / {maxOpenPositions}
                </span>
              ) : null}
            </div>
            <div className="text-[10px] mt-0.5" style={{ color: palette.textMuted }}>
              {openCount} open · {pendingCount} pending
            </div>
          </div>

          <div
            className="rounded-xl border p-2.5 min-w-0"
            style={{ backgroundColor: palette.surfaceAlt, borderColor: palette.border }}
          >
            <div className="text-[9.5px] font-bold uppercase tracking-wider" style={{ color: palette.textSubtle }}>
              Spot Entries
            </div>
            <div className="text-[18px] font-extrabold font-mono leading-tight mt-0.5" style={{ color: palette.text }}>
              {spotCount}
            </div>
            <div className="text-[10px] mt-0.5" style={{ color: palette.textMuted }}>
              {futuresCount} Futures active
            </div>
          </div>

          <div
            className="rounded-xl border p-2.5 min-w-0"
            style={{
              backgroundColor:
                openUpnl === null
                  ? palette.surfaceAlt
                  : openUpnl >= 0
                    ? palette.successBg
                    : palette.dangerBg,
              borderColor: palette.border,
            }}
          >
            <div className="text-[9.5px] font-bold uppercase tracking-wider" style={{ color: palette.textSubtle }}>
              Open uPnL
            </div>
            <div
              className="text-[16px] font-extrabold font-mono leading-tight mt-0.5 truncate"
              style={{
                color:
                  openUpnl === null
                    ? palette.text
                    : openUpnl >= 0
                      ? palette.success
                      : palette.danger,
              }}
            >
              {fmtSignedUsd(openUpnl)}
            </div>
            <div className="text-[10px] mt-0.5" style={{ color: palette.textMuted }}>
              Live unrealized
            </div>
          </div>

          <div
            className="rounded-xl border p-2.5 min-w-0"
            style={{
              backgroundColor:
                realized24h === null
                  ? palette.surfaceAlt
                  : realized24h >= 0
                    ? palette.successBg
                    : palette.dangerBg,
              borderColor: palette.border,
            }}
          >
            <div className="text-[9.5px] font-bold uppercase tracking-wider" style={{ color: palette.textSubtle }}>
              24h Realized PnL
            </div>
            <div
              className="text-[16px] font-extrabold font-mono leading-tight mt-0.5 truncate"
              style={{
                color:
                  realized24h === null
                    ? palette.text
                    : realized24h >= 0
                      ? palette.success
                      : palette.danger,
              }}
            >
              {fmtSignedUsd(realized24h)}
            </div>
            <div className="text-[10px] mt-0.5" style={{ color: palette.textMuted }}>
              7d: {fmtSignedUsd(realized7d)}
            </div>
          </div>
        </div>
      </FoldableCard>

      {/* Card 1: Selected Coin Chart (with Dropdown) */}
      <FoldableCard
        title="Coin Chart"
        summary={`${selectedCoin}/USDT · ${timeframe}${lastCandlePrice ? ` · ${fmtPrice(lastCandlePrice)}` : ""}`}
        info="Pick any coin from the dropdown (or tap a row in Top 10 below) to inspect live Binance candles and price trend. Tap Ask Nova to analyze that coin instantly."
        defaultOpen
        palette={palette}
        rightSlot={
          onAskNova ? (
            <button
              type="button"
              onClick={() => onAskNova(`What is the current price and latest outlook for ${selectedCoin}USDT?`)}
              className="inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[10px] font-bold transition active:scale-95"
              style={{
                backgroundColor: palette.surfaceAccent,
                borderColor: palette.primary,
                color: palette.primary,
              }}
            >
              <Sparkles className="w-3 h-3" />
              <span>Ask Nova</span>
            </button>
          ) : undefined
        }
      >
        <div className="flex items-center justify-between gap-2">
          <select
            value={selectedCoin}
            onChange={(e) => setSelectedCoin(e.target.value)}
            aria-label="Select coin"
            className="rounded-xl border px-3 py-2 text-[13px] font-extrabold outline-none"
            style={{
              backgroundColor: palette.inputBg,
              borderColor: palette.border,
              color: palette.text,
            }}
          >
            {coinOptions.map((sym) => (
              <option key={sym} value={sym}>
                {sym} / USDT
              </option>
            ))}
          </select>

          <div className="text-right min-w-0">
            <div className="text-[15px] font-extrabold font-mono leading-tight" style={{ color: palette.text }}>
              {fmtPrice(lastCandlePrice ?? activeCoinInfo?.currentPrice)}
            </div>
            {(chartChangePct !== null || activeCoinInfo) && (
              <div
                className="text-[11px] font-bold inline-flex items-center gap-0.5"
                style={{ color: chartColor }}
              >
                {isUp ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}
                <span>
                  {isUp ? "+" : ""}
                  {(chartChangePct ?? activeCoinInfo?.priceChange24h ?? 0).toFixed(2)}% ({timeframe})
                </span>
              </div>
            )}
          </div>
        </div>

        {/* Timeframe Selector */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1">
            {TIMEFRAMES.map((tf) => {
              const active = timeframe === tf;
              return (
                <button
                  key={tf}
                  type="button"
                  onClick={() => setTimeframe(tf)}
                  className="px-2.5 py-1 rounded-lg border text-[11px] font-bold transition"
                  style={{
                    backgroundColor: active ? palette.primary : palette.surfaceAlt,
                    borderColor: active ? palette.primary : palette.border,
                    color: active ? "#fff" : palette.textMuted,
                  }}
                >
                  {tf}
                </button>
              );
            })}
          </div>
          <button
            type="button"
            onClick={() => void loadChart(selectedCoin, timeframe)}
            className="p-1.5 rounded-lg border transition active:scale-95"
            style={{ backgroundColor: palette.surfaceAlt, borderColor: palette.border, color: palette.textSubtle }}
            aria-label="Refresh chart"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${chartLoading ? "animate-spin" : ""}`} />
          </button>
        </div>

        {/* Interactive Chart */}
        <div className="h-[190px] w-full">
          {chartLoading && candles.length === 0 ? (
            <div className="h-full flex items-center justify-center gap-2 text-[12px]" style={{ color: palette.textSubtle }}>
              <Loader2 className="w-4 h-4 animate-spin" style={{ color: palette.primary }} />
              <span>Loading {selectedCoin} chart...</span>
            </div>
          ) : chartError ? (
            <div className="h-full flex items-center justify-center text-[12px]" style={{ color: palette.danger }}>
              {chartError}
            </div>
          ) : candles.length === 0 ? (
            <div className="h-full flex items-center justify-center text-[12px]" style={{ color: palette.textSubtle }}>
              No candle data available.
            </div>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={candles} margin={{ top: 6, right: 6, left: -12, bottom: 0 }}>
                <defs>
                  <linearGradient id="homeChartGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor={chartColor} stopOpacity={0.32} />
                    <stop offset="95%" stopColor={chartColor} stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke={palette.border} vertical={false} />
                <XAxis
                  dataKey="label"
                  tick={{ fill: palette.textSubtle, fontSize: 9 }}
                  tickLine={false}
                  axisLine={false}
                  minTickGap={26}
                />
                <YAxis
                  domain={["auto", "auto"]}
                  tick={{ fill: palette.textSubtle, fontSize: 9 }}
                  tickLine={false}
                  axisLine={false}
                  width={54}
                  tickFormatter={(v) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : String(Number(v).toFixed(v >= 1 ? 1 : 4)))}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: palette.surface,
                    borderColor: palette.border,
                    borderRadius: 12,
                    fontSize: 11,
                    color: palette.text,
                  }}
                  formatter={(value: any) => [fmtPrice(Number(value)), `${selectedCoin}/USDT`]}
                />
                <Area
                  type="monotone"
                  dataKey="price"
                  stroke={chartColor}
                  strokeWidth={2}
                  fill="url(#homeChartGrad)"
                  dot={false}
                />
              </AreaChart>
            </ResponsiveContainer>
          )}
        </div>
      </FoldableCard>

      {/* Card 2: Top 10 Crypto Market */}
      <FoldableCard
        title="Top 10 Crypto"
        summary={topCoins.length > 0 ? `${topCoins.slice(0, 3).map((c) => `${c.symbol} ${c.priceChange24h >= 0 ? "+" : ""}${c.priceChange24h.toFixed(1)}%`).join(" · ")}` : "Live prices"}
        info="Top 10 coins by market cap with live price and 24h change. Tap any row to load that coin in the chart above."
        defaultOpen
        palette={palette}
        rightSlot={
          <button
            type="button"
            onClick={() => void loadTopCoins()}
            className="p-1.5 rounded-lg border transition active:scale-95"
            style={{ backgroundColor: palette.surfaceAlt, borderColor: palette.border, color: palette.textSubtle }}
            aria-label="Refresh top 10"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${coinsLoading ? "animate-spin" : ""}`} />
          </button>
        }
      >
        {coinsLoading && topCoins.length === 0 ? (
          <div className="py-6 flex items-center justify-center gap-2 text-[12px]" style={{ color: palette.textSubtle }}>
            <Loader2 className="w-4 h-4 animate-spin" style={{ color: palette.primary }} />
            <span>Loading Top 10 coins...</span>
          </div>
        ) : coinsError ? (
          <div className="text-[12px]" style={{ color: palette.danger }}>
            {coinsError}
          </div>
        ) : (
          <div className="divide-y" style={{ borderColor: palette.border }}>
            {topCoins.map((coin, idx) => {
              const positive = coin.priceChange24h >= 0;
              const isSelected = coin.symbol.toUpperCase() === selectedCoin.toUpperCase();
              return (
                <button
                  key={coin.id}
                  type="button"
                  onClick={() => {
                    setSelectedCoin(coin.symbol.toUpperCase());
                    window.scrollTo({ top: 0, behavior: "smooth" });
                  }}
                  className="w-full py-2 flex items-center justify-between gap-2 text-left transition active:opacity-80"
                  style={{
                    backgroundColor: isSelected ? palette.surfaceAccent : "transparent",
                    borderColor: palette.border,
                    paddingLeft: isSelected ? 8 : 2,
                    paddingRight: isSelected ? 8 : 2,
                    borderRadius: isSelected ? 10 : 0,
                  }}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-[10px] font-bold w-4 text-right shrink-0" style={{ color: palette.textSubtle }}>
                      {idx + 1}
                    </span>
                    <div className="min-w-0">
                      <div className="text-[12.5px] font-extrabold truncate" style={{ color: palette.text }}>
                        {coin.symbol}{" "}
                        <span className="text-[10px] font-medium" style={{ color: palette.textSubtle }}>
                          {coin.name}
                        </span>
                      </div>
                      {coin.marketCap && (
                        <div className="text-[9.5px]" style={{ color: palette.textSubtle }}>
                          MCap {fmtMarketCap(coin.marketCap)}
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="text-[12px] font-mono font-bold" style={{ color: palette.text }}>
                      {fmtPrice(coin.currentPrice)}
                    </div>
                    <div
                      className="text-[10px] font-bold"
                      style={{ color: positive ? palette.success : palette.danger }}
                    >
                      {positive ? "+" : ""}
                      {coin.priceChange24h.toFixed(2)}%
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </FoldableCard>

      {/* Card 3: High-Impact Crypto News (Auto-refresh every 5m configurable) */}
      <FoldableCard
        title="High-Impact News"
        summary={`${news.length} headlines · refreshes every ${refreshMins}m (next ${countdownLabel})`}
        info="Live high-impact crypto headlines scored for macro/ETF/SEC/hack/liquidation keywords. Auto-refreshes every 5 minutes by default — change the interval right inside this card."
        defaultOpen
        palette={palette}
        rightSlot={
          <div className="flex items-center gap-1.5">
            <select
              value={refreshMins}
              onChange={(e) => handleChangeRefreshMins(Number(e.target.value))}
              aria-label="News refresh interval"
              className="rounded-lg border px-1.5 py-1 text-[10px] font-bold outline-none"
              style={{
                backgroundColor: palette.inputBg,
                borderColor: palette.border,
                color: palette.text,
              }}
            >
              {REFRESH_OPTIONS_MINS.map((m) => (
                <option key={m} value={m}>
                  {m}m
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => void loadNews(false)}
              className="p-1.5 rounded-lg border transition active:scale-95"
              style={{ backgroundColor: palette.surfaceAlt, borderColor: palette.border, color: palette.textSubtle }}
              aria-label="Refresh news"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${newsLoading ? "animate-spin" : ""}`} />
            </button>
          </div>
        }
      >
        <div className="flex items-center justify-between text-[10px] font-semibold" style={{ color: palette.textSubtle }}>
          <span className="inline-flex items-center gap-1">
            <Newspaper className="w-3 h-3" />
            Auto-refresh every {refreshMins}m
          </span>
          <span>Next refresh in {countdownLabel}</span>
        </div>

        {newsLoading && news.length === 0 ? (
          <div className="py-6 flex items-center justify-center gap-2 text-[12px]" style={{ color: palette.textSubtle }}>
            <Loader2 className="w-4 h-4 animate-spin" style={{ color: palette.primary }} />
            <span>Loading high-impact headlines...</span>
          </div>
        ) : newsError ? (
          <div className="text-[12px]" style={{ color: palette.danger }}>
            {newsError}
          </div>
        ) : news.length === 0 ? (
          <div className="text-[12px]" style={{ color: palette.textSubtle }}>
            No headlines returned yet. Tap refresh to retry.
          </div>
        ) : (
          <div className="space-y-2">
            {news.slice(0, 10).map((item) => {
              const isHigh = item.impact === "HIGH";
              const isMed = item.impact === "MEDIUM";
              return (
                <a
                  key={item.id}
                  href={item.url || "#"}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="block rounded-xl border p-2.5 space-y-1 transition active:scale-[0.99]"
                  style={{ backgroundColor: palette.surfaceAlt, borderColor: palette.border }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span
                        className="px-1.5 py-0.5 rounded text-[9px] font-extrabold"
                        style={{
                          backgroundColor: isHigh
                            ? palette.dangerBg
                            : isMed
                              ? palette.warningBg
                              : palette.surface,
                          color: isHigh
                            ? palette.danger
                            : isMed
                              ? palette.warning
                              : palette.textSubtle,
                        }}
                      >
                        {item.impact}
                      </span>
                      {(item.tags ?? []).map((tag) => (
                        <span
                          key={tag}
                          className="px-1.5 py-0.5 rounded text-[9px] font-bold"
                          style={{ backgroundColor: palette.surface, color: palette.textMuted }}
                        >
                          {tag}
                        </span>
                      ))}
                    </div>
                    <span className="text-[9.5px] shrink-0" style={{ color: palette.textSubtle }}>
                      {fmtRelTime(item.publishedAt)}
                    </span>
                  </div>

                  <div className="text-[12.5px] font-bold leading-snug" style={{ color: palette.text }}>
                    {item.title}
                  </div>

                  <div className="flex items-center justify-between text-[10px]" style={{ color: palette.textSubtle }}>
                    <span className="truncate">{item.source}</span>
                    {item.url && <ExternalLink className="w-3 h-3 shrink-0" />}
                  </div>
                </a>
              );
            })}
          </div>
        )}
      </FoldableCard>
    </div>
  );
}
