export interface FuturesRiskRow {
  symbol?: string;
  positionSide?: string;
  positionAmt?: string | number;
  entryPrice?: string | number;
  markPrice?: string | number;
}

export interface ReconciledFill {
  filled: boolean;
  filledQty: number;
  entryPrice: number;
  markPrice: number;
}

/**
 * Pure helper to detect whether a DB-pending Futures LIMIT entry has actually filled
 * on Binance by cross-checking live /fapi/v2/positionRisk rows.
 * Handles both One-way mode (positionSide === 'BOTH' or absent, sign-checked) and
 * Hedge mode (positionSide === 'LONG' | 'SHORT').
 */
export function detectLiveFuturesFill(
  risks: FuturesRiskRow[] | null | undefined,
  symbol: string,
  side: "LONG" | "SHORT",
  expectedQty: number,
  fallbackEntryPrice: number
): ReconciledFill {
  if (!Array.isArray(risks) || risks.length === 0) {
    return { filled: false, filledQty: 0, entryPrice: fallbackEntryPrice, markPrice: 0 };
  }

  const targetSym = symbol.toUpperCase();
  const minQtyThreshold = Number.isFinite(expectedQty) && expectedQty > 0 ? expectedQty * 0.5 : 0;

  for (const r of risks) {
    if (String(r?.symbol ?? "").toUpperCase() !== targetSym) continue;
    const pSide = String(r?.positionSide ?? "BOTH").toUpperCase();
    const rawAmt = Number(r?.positionAmt ?? 0);
    if (!Number.isFinite(rawAmt) || rawAmt === 0) continue;

    if (pSide === "BOTH" || pSide === "") {
      // One-way mode: SHORT has negative positionAmt, LONG has positive positionAmt
      if (side === "SHORT" && rawAmt > 0) continue;
      if (side === "LONG" && rawAmt < 0) continue;
    } else if (pSide !== side) {
      continue;
    }

    const absAmt = Math.abs(rawAmt);
    if (minQtyThreshold > 0 && absAmt < minQtyThreshold) continue;

    const liveEntry = Number(r?.entryPrice ?? 0);
    const liveMark = Number(r?.markPrice ?? 0);
    return {
      filled: true,
      filledQty: absAmt,
      entryPrice: Number.isFinite(liveEntry) && liveEntry > 0 ? liveEntry : fallbackEntryPrice,
      markPrice: Number.isFinite(liveMark) && liveMark > 0 ? liveMark : 0,
    };
  }

  return { filled: false, filledQty: 0, entryPrice: fallbackEntryPrice, markPrice: 0 };
}
