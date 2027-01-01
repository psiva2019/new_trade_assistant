export const DEFAULT_EVENT_SYMBOLS = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT"] as const;
export const MAX_EVENT_ALLOCATION_PCT = 5;
export const MAX_EVENT_FUTURES_LEVERAGE = 2;
export const MIN_EVENT_CONFIDENCE = 0.65;
export const EVENT_SETTLE_MS = 60_000;
export const EVENT_BREAKOUT_MOVE_PCT = 0.8;
export const EVENT_VOLUME_SPIKE_RATIO = 1.5;

export type EventSource = "preset" | "manual" | "rss" | "binance";
export type EventImpact = "HIGH" | "MEDIUM";

export interface EventWindowInput {
  startAt: Date | string;
  preBufferMins: number;
  postWindowMins: number;
  impact?: string;
  enabled?: boolean;
}

export interface SimpleKline {
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  openTime?: number;
}

export interface BreakoutSignal {
  symbol: string;
  direction: "BUY" | "SELL";
  movePct: number;
  volumeRatio: number;
  lastClose: number;
  refOpen: number;
  atrPct: number;
}

export function clampEventAllocationPct(value: unknown, fallback = MAX_EVENT_ALLOCATION_PCT): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return Math.min(MAX_EVENT_ALLOCATION_PCT, Math.max(1, fallback));
  return Math.min(MAX_EVENT_ALLOCATION_PCT, Math.max(1, n));
}

export function clampEventLeverage(userMaxLeverage: unknown): number {
  const n = Math.floor(Number(userMaxLeverage));
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(MAX_EVENT_FUTURES_LEVERAGE, n);
}

export function clampEventSlTp(
  slPct: unknown,
  tpPct: unknown,
  atrPct = 0.8
): { slPct: number; tpPct: number } {
  const baseSl = Number.isFinite(Number(slPct)) && Number(slPct) > 0 ? Number(slPct) : Math.max(1.2, atrPct * 2);
  const clampedSl = Math.min(4.0, Math.max(1.0, baseSl));

  const rawTp = Number.isFinite(Number(tpPct)) && Number(tpPct) > 0 ? Number(tpPct) : clampedSl * 2;
  const minTp = Math.max(2.0, clampedSl * 1.5);
  const clampedTp = Math.min(10.0, Math.max(minTp, rawTp));
  return {
    slPct: Number(clampedSl.toFixed(2)),
    tpPct: Number(clampedTp.toFixed(2)),
  };
}

export function getEventWindowBounds(event: EventWindowInput): { windowStartMs: number; releaseMs: number; windowEndMs: number } {
  const releaseMs = new Date(event.startAt).getTime();
  const preMs = Math.max(0, Number(event.preBufferMins ?? 15)) * 60_000;
  const postMs = Math.max(5, Number(event.postWindowMins ?? 30)) * 60_000;
  return {
    windowStartMs: releaseMs - preMs,
    releaseMs,
    windowEndMs: releaseMs + postMs,
  };
}

export function isEventWindowActive(event: EventWindowInput, nowMs: number): boolean {
  if (event.enabled === false) return false;
  const { windowStartMs, windowEndMs } = getEventWindowBounds(event);
  return nowMs >= windowStartMs && nowMs <= windowEndMs;
}

export function isEventPastSettle(event: EventWindowInput, nowMs: number, settleMs = EVENT_SETTLE_MS): boolean {
  const { releaseMs, windowEndMs } = getEventWindowBounds(event);
  return nowMs >= releaseMs + settleMs && nowMs <= windowEndMs;
}

/** Google News RSS stays alert + pause only; scheduled presets, manual events, and official Binance listings/delistings can trade. */
export function isEventTradableSource(source: string | null | undefined): boolean {
  return source === "preset" || source === "manual" || source === "binance";
}

/**
 * Deterministic conservative breakout detector on recent 1m klines.
 * Requires >= 0.8% directional move over the post-event window and >= 1.5x average trailing volume.
 */
export function detectBreakout(
  symbol: string,
  klines: SimpleKline[],
  opts?: { moveThresholdPct?: number; volumeSpikeRatio?: number }
): BreakoutSignal | null {
  if (!Array.isArray(klines) || klines.length < 6) return null;
  const valid = klines.filter(
    (k) => Number.isFinite(k.open) && Number.isFinite(k.close) && k.open > 0 && k.close > 0 && Number.isFinite(k.volume)
  );
  if (valid.length < 6) return null;

  const moveThreshold = opts?.moveThresholdPct ?? EVENT_BREAKOUT_MOVE_PCT;
  const volThreshold = opts?.volumeSpikeRatio ?? EVENT_VOLUME_SPIKE_RATIO;

  const last = valid[valid.length - 1];
  const recent = valid.slice(-3);
  const trailing = valid.slice(0, -3).slice(-10);
  if (trailing.length < 3) return null;

  const refOpen = recent[0].open;
  const movePct = ((last.close - refOpen) / refOpen) * 100;
  const absMove = Math.abs(movePct);

  const avgTrailVol = trailing.reduce((sum, k) => sum + k.volume, 0) / trailing.length;
  const avgRecentVol = recent.reduce((sum, k) => sum + k.volume, 0) / recent.length;
  const volumeRatio = avgTrailVol > 0 ? avgRecentVol / avgTrailVol : 1;

  if (absMove < moveThreshold || volumeRatio < volThreshold) {
    return null;
  }

  // Rough 1m ATR % across the recent bars for volatility-scaled SL/TP suggestions
  const ranges = valid.slice(-10).map((k) => (k.high - k.low) / Math.max(k.close, 1e-8) * 100);
  const atrPct = ranges.reduce((s, r) => s + r, 0) / Math.max(1, ranges.length);

  return {
    symbol,
    direction: movePct >= 0 ? "BUY" : "SELL",
    movePct: Number(movePct.toFixed(2)),
    volumeRatio: Number(volumeRatio.toFixed(2)),
    lastClose: last.close,
    refOpen,
    atrPct: Number(atrPct.toFixed(3)),
  };
}

/**
 * Resolve execution market safely:
 * - SPOT mode: only BUY allowed (SELL skips cleanly since Spot cannot open short).
 * - FUTURES mode: both BUY (LONG) and SELL (SHORT) go to FUTURES ISOLATED.
 * - BOTH mode: BUY stays pinned to SPOT LONG (no liquidation risk); SELL opens FUTURES SHORT (ISOLATED).
 */
export function resolveEventMarket(
  binanceMode: "SPOT" | "FUTURES" | "BOTH",
  side: "BUY" | "SELL"
): { market: "SPOT" | "FUTURES" } | { skipReason: string } {
  if (binanceMode === "SPOT") {
    if (side === "SELL") {
      return { skipReason: "Bearish SELL breakout skipped because user mode is SPOT-only (cannot open short)." };
    }
    return { market: "SPOT" };
  }
  if (binanceMode === "FUTURES") {
    return { market: "FUTURES" };
  }
  // BOTH mode safety rule: BUY -> SPOT LONG, SELL -> FUTURES SHORT
  return { market: side === "BUY" ? "SPOT" : "FUTURES" };
}

/** Extract well-formed crypto ticker symbols (e.g., "Binance Lists PEPE (PEPE)" -> ["PEPEUSDT"]). */
const TICKER_STOPWORDS = new Set([
  "USDT", "USDC", "BUSD", "USD", "EUR", "GBP", "FOMC", "CPI", "NFP", "FED", "SEC",
  "ETF", "CEO", "CTO", "IPO", "ATH", "ATL", "API", "RSS", "NEW", "THE", "AND", "FOR",
  "WITH", "FROM", "WILL", "LIST", "LISTS", "DELIST", "CRYPTO", "NEWS", "ALERT", "RATE",
  "JOBS", "DATA", "WEEK", "YEAR", "TIME", "NOW", "LIVE", "HIGH", "LOW", "BUY", "SELL",
  "LONG", "SHORT", "SPOT", "HACK", "INFO", "CORE", "SWAP", "LIVE", "USER", "OPEN",
]);

export function extractUsdtSymbolsFromText(text: string): string[] {
  const upper = String(text || "").toUpperCase();
  const out = new Set<string>();

  if (/\bBITCOIN\b|\bBTC\b/.test(upper)) out.add("BTCUSDT");
  if (/\bETHEREUM\b|\bETH\b/.test(upper)) out.add("ETHUSDT");
  if (/\bSOLANA\b|\bSOL\b/.test(upper)) out.add("SOLUSDT");
  if (/\bBNB\b/.test(upper)) out.add("BNBUSDT");
  if (/\bXRP\b|\bRIPPLE\b/.test(upper)) out.add("XRPUSDT");

  // Match explicit parentheses tickers like "Binance Will List Foo (FOO)"
  const parenRegex = /\(([A-Z0-9]{2,10})\)/g;
  let m: RegExpExecArray | null;
  while ((m = parenRegex.exec(upper)) !== null) {
    const t = m[1];
    if (!TICKER_STOPWORDS.has(t) && !/^\d+$/.test(t)) {
      out.add(`${t}USDT`);
    }
  }

  // Match explicit pairs like "DOGEUSDT"
  const pairRegex = /\b([A-Z0-9]{2,10})USDT\b/g;
  while ((m = pairRegex.exec(upper)) !== null) {
    const base = m[1];
    if (!TICKER_STOPWORDS.has(base) && !/^\d+$/.test(base)) {
      out.add(`${base}USDT`);
    }
  }

  return Array.from(out).slice(0, 6);
}
