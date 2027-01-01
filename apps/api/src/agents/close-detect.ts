export type DetectedCloseReason = "TP_HIT" | "SL_HIT" | "MANUAL_CLOSE" | "CLOSED";

export type DetectedEventType = "TP_HIT" | "SL_HIT" | "MANUAL_CLOSE" | "CLOSE";

export interface CloseDetectionInput {
  side: "LONG" | "SHORT";
  exitPrice: number;
  entryPrice: number;
  slPrice: number | null;
  tpPrice: number | null;
  slOrderId?: string | null;
  tpOrderId?: string | null;
  /** Exchange orderIds from the closing trades that exited this position */
  closingOrderIds: string[];
  /** Optional explicit order status lookups for protection legs */
  slOrderStatus?: string | null;
  tpOrderStatus?: string | null;
  /** True when at least one real closing trade was observed on Binance */
  hasClosingTrades: boolean;
}

export interface CloseDetectionResult {
  closeReason: DetectedCloseReason;
  eventType: DetectedEventType;
  label: string;
  detectedBy: "order_id" | "order_status" | "price_proximity" | "trade_mismatch" | "pnl_fallback";
}

function isNear(price: number, target: number | null, tolerancePct = 0.005): boolean {
  if (target === null || !Number.isFinite(target) || target <= 0 || !Number.isFinite(price) || price <= 0) {
    return false;
  }
  return Math.abs(price - target) / target <= tolerancePct;
}

/**
 * Classifies how an open Binance position was closed — distinguishing exchange-side
 * TP/SL protection fills from manual closes placed directly on Binance.
 * Pure helper (never imports env.ts so CI tests run without env vars).
 */
export function detectExitReason(input: CloseDetectionInput): CloseDetectionResult {
  const {
    side,
    exitPrice,
    entryPrice,
    slPrice,
    tpPrice,
    slOrderId,
    tpOrderId,
    closingOrderIds,
    slOrderStatus,
    tpOrderStatus,
    hasClosingTrades,
  } = input;

  const closingSet = new Set(closingOrderIds.map((id) => String(id).trim()).filter(Boolean));
  const tpId = tpOrderId ? String(tpOrderId).trim() : "";
  const slId = slOrderId ? String(slOrderId).trim() : "";

  // 1. Exact order ID match against stored protection legs
  if (tpId && closingSet.has(tpId)) {
    return { closeReason: "TP_HIT", eventType: "TP_HIT", label: "TP HIT", detectedBy: "order_id" };
  }
  if (slId && closingSet.has(slId)) {
    return { closeReason: "SL_HIT", eventType: "SL_HIT", label: "SL HIT", detectedBy: "order_id" };
  }

  // 2. Explicit order status check (when protection leg status was fetched)
  const tpSt = (tpOrderStatus ?? "").toUpperCase();
  const slSt = (slOrderStatus ?? "").toUpperCase();
  if (tpSt === "FILLED") {
    return { closeReason: "TP_HIT", eventType: "TP_HIT", label: "TP HIT", detectedBy: "order_status" };
  }
  if (slSt === "FILLED") {
    return { closeReason: "SL_HIT", eventType: "SL_HIT", label: "SL HIT", detectedBy: "order_status" };
  }

  // 3. Price proximity to SL/TP (handles OCO list IDs or Futures algo IDs where triggered orderId differs)
  const hitTpByPrice =
    tpPrice !== null &&
    (isNear(exitPrice, tpPrice) ||
      (side === "LONG" ? exitPrice >= tpPrice : exitPrice <= tpPrice));
  const hitSlByPrice =
    slPrice !== null &&
    (isNear(exitPrice, slPrice) ||
      (side === "LONG" ? exitPrice <= slPrice : exitPrice >= slPrice));

  if (hitTpByPrice && !hitSlByPrice) {
    return { closeReason: "TP_HIT", eventType: "TP_HIT", label: "TP HIT", detectedBy: "price_proximity" };
  }
  if (hitSlByPrice && !hitTpByPrice) {
    return { closeReason: "SL_HIT", eventType: "SL_HIT", label: "SL HIT", detectedBy: "price_proximity" };
  }

  // 4. Real closing trade happened on Binance, did not match SL/TP order IDs, and did not exit at SL/TP price
  if (hasClosingTrades && closingSet.size > 0) {
    return {
      closeReason: "MANUAL_CLOSE",
      eventType: "MANUAL_CLOSE",
      label: "MANUAL CLOSE (BINANCE)",
      detectedBy: "trade_mismatch",
    };
  }

  // 5. Fallback when no trade history could be read
  const pnl = side === "SHORT" ? entryPrice - exitPrice : exitPrice - entryPrice;
  if (pnl > 0) {
    return { closeReason: "CLOSED", eventType: "TP_HIT", label: "CLOSED IN PROFIT", detectedBy: "pnl_fallback" };
  }
  if (pnl < 0) {
    return { closeReason: "CLOSED", eventType: "SL_HIT", label: "CLOSED AT LOSS", detectedBy: "pnl_fallback" };
  }
  return { closeReason: "CLOSED", eventType: "CLOSE", label: "CLOSED", detectedBy: "pnl_fallback" };
}
