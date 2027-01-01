export interface ExcludedPositionWindow {
  symbol: string;
  market: string;
  openedMs: number;
  closedMs: number;
  pnl: number;
}

/**
 * Determines whether a Binance Futures income entry should be excluded from Final PnL:
 * - Any entry occurring strictly before pnlBaselineMs (user PnL reset baseline)
 * - Or any REALIZED_PNL / COMMISSION entry belonging to a DB position marked `exclude_from_pnl = true`
 */
export function isFuturesIncomeExcluded(
  item: { symbol?: string; incomeType?: string; income?: unknown; time?: unknown },
  baselineMs: number | null,
  excludedWindows: ExcludedPositionWindow[]
): boolean {
  const t = Number(item?.time ?? 0);
  if (baselineMs !== null && t > 0 && t < baselineMs) return true;

  const sym = String(item?.symbol ?? "").toUpperCase();
  const type = String(item?.incomeType ?? "");
  const amt = Number(item?.income ?? 0);

  if (!sym || excludedWindows.length === 0) return false;
  if (type !== "REALIZED_PNL" && type !== "COMMISSION") return false;

  for (const win of excludedWindows) {
    if (win.symbol.toUpperCase() !== sym) continue;
    // Match close window generously around [opened - 2m, closed + 15m] (or opened + 48h if closedMs missing)
    const startMs = Math.max(0, win.openedMs - 120_000);
    const endMs = (win.closedMs > 0 ? win.closedMs : win.openedMs + 48 * 3600_000) + 900_000;
    if (t >= startMs && t <= endMs) {
      // If income is negative realized PnL or commission in that trade window, exclude it
      if (type === "COMMISSION" || amt <= 0) return true;
    }
  }
  return false;
}
