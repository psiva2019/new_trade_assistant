export interface SlLossLesson {
  symbol: string;
  market: string;
  side: string;
  entryPrice: number;
  exitPrice: number | null;
  slPrice: number | null;
  pnl: number;
  closeReason: string | null;
  closedAt: string | null;
  srNote: string | null;
}

export function countRecentSymbolSlHits(
  lessons: SlLossLesson[],
  symbol: string,
  nowMs = Date.now(),
  windowHours = 72
): number {
  const target = symbol.toUpperCase();
  const cutoff = nowMs - windowHours * 3600_000;
  return lessons.filter((l) => {
    if (l.symbol.toUpperCase() !== target) return false;
    const t = l.closedAt ? new Date(l.closedAt).getTime() : 0;
    return t >= cutoff;
  }).length;
}

export function hasRecentSymbolSlCooldown(
  lessons: SlLossLesson[],
  symbol: string,
  nowMs = Date.now(),
  cooldownHours = 12
): boolean {
  return countRecentSymbolSlHits(lessons, symbol, nowMs, cooldownHours) > 0;
}

export function formatLossLessonsPrompt(lessons: SlLossLesson[], targetSymbol?: string): string {
  if (!Array.isArray(lessons) || lessons.length === 0) return "";
  const symUpper = targetSymbol?.toUpperCase();
  const relevant = symUpper
    ? [
        ...lessons.filter((l) => l.symbol.toUpperCase() === symUpper),
        ...lessons.filter((l) => l.symbol.toUpperCase() !== symUpper),
      ].slice(0, 4)
    : lessons.slice(0, 4);

  const lines = relevant.map((l) => {
    const slPct =
      l.slPrice && l.entryPrice > 0
        ? (Math.abs(l.entryPrice - l.slPrice) / l.entryPrice) * 100
        : null;
    const distTag = slPct !== null ? `SL dist=${slPct.toFixed(2)}%` : "tight SL";
    const reason = l.closeReason ?? (l.pnl < 0 ? "SL_HIT" : "LOSS");
    const exitTag = l.exitPrice ? ` exit=${l.exitPrice.toFixed(4)}` : "";
    return `- ${l.symbol} (${l.market} ${l.side}) ${reason}: entry=${l.entryPrice.toFixed(4)}${exitTag}, ${distTag}, pnl=${l.pnl.toFixed(2)} USDT`;
  });

  return [
    `RECENT SL-HIT / LOSS LEARNINGS (do NOT repeat tight stop-outs inside support/resistance wicks):`,
    ...lines,
    symUpper && relevant.some((l) => l.symbol.toUpperCase() === symUpper)
      ? `CAUTION: ${symUpper} suffered a recent stop-loss sweep. Only vote BUY/SELL on strong multi-candle confirmation with room below support / above resistance (otherwise HOLD).`
      : `Prefer clean structure confirmation with adequate ATR-cushioned SL buffer rather than catching thin dips.`,
  ].join("\n");
}
