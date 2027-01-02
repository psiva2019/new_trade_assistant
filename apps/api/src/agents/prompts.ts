export type TradingMode = "SPOT" | "FUTURES" | "BOTH";

export const CONFIDENCE_RUBRIC = [
  "Confidence calibration (shared scale across TA, Sentiment, and Super):",
  "- 0.00-0.44: No edge, conflicting data, or choppy range -> HOLD.",
  "- 0.45-0.59: Weak lean or missing confirmation -> HOLD.",
  "- 0.60-0.74: Clear, aligned setup with clean room to next S/R (or clear news catalyst) -> actionable BUY or SELL.",
  "- 0.75-1.00: Strong high-conviction trend/reversal with multiple confirming signals.",
  "- Super execution threshold is >= 0.60 (>= 0.72 during a 12h post-SL cooldown). Do NOT artificially cluster clear setups at 0.55.",
].join("\n");

export function describeTradingMode(mode: TradingMode | undefined): string {
  switch (mode) {
    case "FUTURES":
      return "Trading mode: FUTURES (ISOLATED margin). Both BUY (LONG) and SELL (SHORT) are first-class actionable entries.";
    case "BOTH":
      return "Trading mode: BOTH (BUY opens Spot LONG; SELL opens Futures ISOLATED SHORT). Both directions are equally valid — do NOT default to HOLD in a clean downtrend just because you cannot BUY.";
    default:
      return "Trading mode: SPOT only (BUY opens LONG). SELL cannot open a short entry — use SELL only as a bearish warning against longs or favor HOLD when bearish.";
  }
}

/**
 * Where current price sits inside the 24h [low, high] range (0 = at 24h low, 100 = at 24h high).
 */
export function computeRangePositionPct(price: number, low: number, high: number): number {
  if (!Number.isFinite(price) || !Number.isFinite(low) || !Number.isFinite(high) || high <= low) {
    return 50;
  }
  const pct = ((price - low) / (high - low)) * 100;
  return Math.round(Math.max(0, Math.min(100, pct)) * 10) / 10;
}

/**
 * Compute multi-hour trend change from kline close prices (e.g. lookbackBars = 10 on 1h candles).
 */
export function computeTrendSummary(
  closes: number[],
  lookbackBars = 10
): { changePct: number; label: "up" | "down" | "sideways"; barsUsed: number } {
  if (!Array.isArray(closes) || closes.length < 2) {
    return { changePct: 0, label: "sideways", barsUsed: 0 };
  }
  const barsUsed = Math.min(lookbackBars, closes.length - 1);
  const start = closes[closes.length - 1 - barsUsed];
  const end = closes[closes.length - 1];
  if (!Number.isFinite(start) || !Number.isFinite(end) || start <= 0) {
    return { changePct: 0, label: "sideways", barsUsed: 0 };
  }
  const changePct = Math.round(((end - start) / start) * 10000) / 100;
  const label: "up" | "down" | "sideways" =
    changePct >= 0.8 ? "up" : changePct <= -0.8 ? "down" : "sideways";
  return { changePct, label, barsUsed };
}

export function buildScannerRulesPrompt(mode: TradingMode | undefined): string {
  const shortNote =
    mode === "FUTURES" || mode === "BOTH"
      ? "Both pullback-to-support LONG setups (posInRange 10-45%) AND rejection/breakdown SHORT setups (posInRange 55-90% with bearish/weak 24h change) are valid candidates."
      : "Prefer pullback-to-support LONG setups (posInRange 10-55%) with room below 24h high.";
  return [
    describeTradingMode(mode),
    `Selection rules: ${shortNote}`,
    `Avoid exhausted extremes (posInRange > 92% chasing vertical spikes or < 8% after a steep dump with no room to next level). Mention liquidity, 24h change, and posInRange in your reasoning.`,
  ].join("\n");
}

export function buildTaRulesPrompt(mode: TradingMode | undefined): string {
  const shortRule =
    mode === "FUTURES" || mode === "BOTH"
      ? "SELL (Futures SHORT) rule: In a confirmed multi-hour downtrend (negative 10h change, price below EMA20/50, negative MACD histogram) with room down to the next support zone, vote SELL (0.60+ when clearly aligned) rather than defaulting to HOLD. Avoid SELL directly into major support."
      : "In SPOT-only mode, if structure is clearly bearish, vote SELL (as bearish warning) or HOLD — do not force BUY against a downtrend.";
  return [
    describeTradingMode(mode),
    "BUY rule: Favor price stabilizing near support with reversal/momentum confirmation and clean room below resistance. Avoid BUY directly into strong resistance.",
    shortRule,
    CONFIDENCE_RUBRIC,
    "Reply with JSON only.",
  ].join("\n");
}

export function buildSentimentRulesPrompt(mode: TradingMode | undefined): string {
  const sellLabel = mode === "FUTURES" || mode === "BOTH" ? "SELL (SHORT bias)" : "SELL (avoid longs)";
  return [
    describeTradingMode(mode),
    "Tie-breaker rule for Fear & Greed vs. News:",
    `- Never issue a contrarian BUY solely because Fear & Greed is in Extreme Fear (<= 25) while recent headlines are actively bearish (ETF closures, outflows, liquidations, macro sell-off, regulatory hits).`,
    `- Confirmed negative headlines + Extreme Fear = bearish momentum (${sellLabel}), confidence 0.60-0.75 when multiple headlines align; HOLD 0.45-0.55 only if headlines are genuinely mixed or neutral.`,
    "- Only call a contrarian BUY on Extreme Fear when negative news has faded or a clear bullish catalyst is present.",
    "- Extreme Greed (>= 75) + euphoric/overextended news can warn of exhaustion; positive catalysts + healthy momentum = BUY.",
    CONFIDENCE_RUBRIC,
    "Reply with JSON only.",
  ].join("\n");
}

export function buildSuperRulesPrompt(
  mode: TradingMode | undefined,
  requiredConf: number,
  onSlCooldown: boolean
): string {
  const modeRule =
    mode === "FUTURES" || mode === "BOTH"
      ? "In this mode, SELL is a valid SHORT entry (Futures ISOLATED). Do NOT block a clean bearish SELL setup just because the market is falling."
      : "In SPOT-only mode, only BUY opens a new long entry; treat SELL as HOLD (do not open a new position).";
  return [
    describeTradingMode(mode),
    modeRule,
    "Synthesis rules:",
    `- When TA and Sentiment agree (both BUY or both SELL), synthesize with confidence >= ${requiredConf.toFixed(2)} if S/R room and catalyst support the trade.`,
    "- Opposite-side conflict (BUY vs SELL) -> HOLD.",
    `- If one agent is directional (>= 0.60) and the other is a mild HOLD (not an opposite-side vote), weigh the stronger evidence, multi-hour trend, and risk/reward carefully rather than auto-HOLDing.`,
    onSlCooldown
      ? `- Symbol is in 12h post-SL cooldown: require stronger conviction (>= ${requiredConf.toFixed(2)}).`
      : `- Require confidence >= ${requiredConf.toFixed(2)} to execute.`,
    CONFIDENCE_RUBRIC,
    "Reply with JSON only.",
  ].join("\n");
}
