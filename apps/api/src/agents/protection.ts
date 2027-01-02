import type { BinanceClient } from "../binance/client";
import { roundDownToStep, roundUpToStep } from "./sr";

export interface ProtectionResult {
  slPlaced: boolean;
  tpPlaced: boolean;
  slOrderId: string | null;
  tpOrderId: string | null;
  qtyUsed: number | null;
  errors: string[];
  note: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableBinanceError(err: any): boolean {
  const msg = String(err?.message ?? "");
  return (
    /-2010|insufficient balance/i.test(msg) ||
    /network error|timed? ?out|ECONNRESET|ETIMEDOUT|\(5\d\d\)|\(429\)/i.test(msg)
  );
}

/**
 * Place Spot OCO protection (TP LIMIT_MAKER + SL STOP_LOSS_LIMIT) for an open LONG position.
 * Retries with fresh account balance & ticker price to handle post-fill fee deduction and settlement lag.
 * Falls back to standalone TP LIMIT or SL STOP_LOSS_LIMIT if OCO is rejected (e.g. minNotional on slLimit).
 */
export async function placeSpotProtection(params: {
  binance: BinanceClient;
  symbol: string;
  targetQty: number;
  slPrice: number | null;
  tpPrice: number | null;
  stepSize: string;
  tickSize: string;
  minQty: number;
  minNotional: number;
}): Promise<ProtectionResult> {
  const { binance, symbol, targetQty, slPrice, tpPrice, stepSize, tickSize, minQty, minNotional } = params;
  const wantSl = slPrice !== null && Number.isFinite(slPrice) && slPrice > 0;
  const wantTp = tpPrice !== null && Number.isFinite(tpPrice) && tpPrice > 0;
  if (!wantSl && !wantTp) {
    return { slPlaced: false, tpPlaced: false, slOrderId: null, tpOrderId: null, qtyUsed: null, errors: [], note: " [SL/TP disabled]" };
  }

  const asset = symbol.endsWith("USDT") ? symbol.slice(0, -4) : symbol;
  const tickNum = Number(tickSize);
  const minTick = Number.isFinite(tickNum) && tickNum > 0 ? tickNum : 0.00000001;
  const errors: string[] = [];
  const retryDelays = [0, 700, 1500];

  for (let attempt = 0; attempt < retryDelays.length; attempt++) {
    if (retryDelays[attempt] > 0) await sleep(retryDelays[attempt]);

    // Check existing open orders so we never double-place on top of manual/existing orders
    try {
      const openOrders = await binance.spotOpenOrders(symbol);
      if (Array.isArray(openOrders) && openOrders.length > 0) {
        const hasTp = openOrders.some(
          (o) => o?.side === "SELL" && (o?.type === "LIMIT" || o?.type === "LIMIT_MAKER" || o?.type === "TAKE_PROFIT_LIMIT")
        );
        const hasSl = openOrders.some(
          (o) => o?.side === "SELL" && (o?.type === "STOP_LOSS" || o?.type === "STOP_LOSS_LIMIT")
        );
        if ((hasTp || !wantTp) && (hasSl || !wantSl)) {
          return {
            slPlaced: hasSl,
            tpPlaced: hasTp,
            slOrderId: null,
            tpOrderId: null,
            qtyUsed: null,
            errors: [],
            note: " [Existing Spot SL/TP orders detected on Binance]",
          };
        }
      }
    } catch {
      // Continue with placement attempt
    }

    // Re-read fresh free base balance (accounts for base-asset trading fee and settlement lag)
    let availQty = targetQty;
    try {
      const acc = await binance.account();
      const freeBase = Number((acc?.balances ?? []).find((b: any) => b.asset === asset)?.free ?? 0);
      if (Number.isFinite(freeBase) && freeBase > 0) {
        availQty = Math.min(targetQty, freeBase);
      } else if (attempt < retryDelays.length - 1) {
        errors.push(`attempt ${attempt + 1}: free ${asset} balance is 0 (waiting for settlement)`);
        continue;
      } else {
        // Apply 0.15% conservative fee cushion on final fallback
        availQty = targetQty * 0.9985;
      }
    } catch (err: any) {
      if (attempt === retryDelays.length - 1) {
        availQty = targetQty * 0.9985;
      } else {
        errors.push(`attempt ${attempt + 1}: balance fetch failed (${String(err?.message ?? "error").slice(0, 80)})`);
        continue;
      }
    }

    const qtyStr = roundDownToStep(availQty, stepSize);
    const qtyNum = Number(qtyStr);
    if (!Number.isFinite(qtyNum) || qtyNum <= 0 || qtyNum < minQty) {
      return {
        slPlaced: false,
        tpPlaced: false,
        slOrderId: null,
        tpOrderId: null,
        qtyUsed: qtyNum,
        errors: [`Qty ${qtyStr} below minQty ${minQty}`],
        note: ` [OCO skipped: qty ${qtyStr} below minQty ${minQty}]`,
      };
    }

    // Re-read live Spot price so OCO never fails with "Order would immediately match" / "would trigger"
    let livePrice = 0;
    try {
      const t = await binance.get<{ price: string }>("/api/v3/ticker/price", { symbol });
      livePrice = Number(t?.price ?? 0);
    } catch {
      // ignore; rely on configured prices
    }

    const tpStr = wantTp ? roundUpToStep(tpPrice!, tickSize) : "";
    const slStr = wantSl ? roundDownToStep(slPrice!, tickSize) : "";
    const slNum = Number(slStr);
    const tpNum = Number(tpStr);
    const slLimitRaw = wantSl ? Math.min(slNum * 0.997, slNum - minTick) : 0;
    const slLimitStr = wantSl ? roundDownToStep(slLimitRaw, tickSize) : "";
    const slLimitNum = Number(slLimitStr);

    const priceValidForOco =
      wantSl &&
      wantTp &&
      slLimitNum > 0 &&
      slLimitNum < slNum &&
      (livePrice <= 0 || (tpNum > livePrice * 1.0005 && slNum < livePrice * 0.9995));

    if (wantSl && wantTp && priceValidForOco && qtyNum * slLimitNum >= minNotional) {
      try {
        const oco = await binance.placeSpotOcoOrder(symbol, qtyStr, tpStr, slStr, slLimitStr);
        const listId = oco?.orderListId !== undefined ? String(oco.orderListId) : null;
        return {
          slPlaced: true,
          tpPlaced: true,
          slOrderId: listId,
          tpOrderId: listId,
          qtyUsed: qtyNum,
          errors: [],
          note: ` [OCO #${listId ?? "?"} placed: SL ${slStr} (lim ${slLimitStr}) / TP ${tpStr} qty ${qtyStr}]`,
        };
      } catch (err: any) {
        const msg = String(err?.message ?? "error").slice(0, 140);
        errors.push(`OCO attempt ${attempt + 1}: ${msg}`);
        if (attempt < retryDelays.length - 1 && isRetryableBinanceError(err)) {
          continue;
        }
        // Fall through to standalone SL/TP fallback after final OCO attempt
      }
    } else if (wantSl && wantTp) {
      if (!priceValidForOco && livePrice > 0) {
        errors.push(`Live price ${livePrice} crossed planned SL ${slStr} / TP ${tpStr}`);
      } else if (qtyNum * slLimitNum < minNotional) {
        errors.push(`SL limit notional ${(qtyNum * slLimitNum).toFixed(2)} below min ${minNotional}`);
      }
    }

    // Fallback: attempt standalone SL (STOP_LOSS_LIMIT) or TP (LIMIT) when OCO cannot be used
    let slPlaced = false;
    let tpPlaced = false;
    let slOrderId: string | null = null;
    let tpOrderId: string | null = null;
    const notes: string[] = [];

    if (wantSl && slLimitNum > 0 && slLimitNum < slNum && qtyNum * slLimitNum >= minNotional) {
      if (livePrice <= 0 || slNum < livePrice * 0.9995) {
        try {
          const slOrder = await binance.signed<any>("POST", "/api/v3/order", {
            symbol,
            side: "SELL",
            type: "STOP_LOSS_LIMIT",
            quantity: qtyStr,
            stopPrice: slStr,
            price: slLimitStr,
            timeInForce: "GTC",
          });
          slPlaced = true;
          slOrderId = slOrder?.orderId !== undefined ? String(slOrder.orderId) : null;
          notes.push(`SL ${slStr} placed (#${slOrderId ?? "?"})`);
        } catch (err: any) {
          errors.push(`Standalone SL failed: ${String(err?.message ?? "error").slice(0, 120)}`);
        }
      }
    }

    // Note: on Spot we can only lock base balance once, so only place standalone TP if SL was NOT placed
    if (!slPlaced && wantTp && qtyNum * tpNum >= minNotional) {
      if (livePrice <= 0 || tpNum > livePrice * 1.0005) {
        try {
          const tpOrder = await binance.placeOrder(symbol, "SELL", "LIMIT", qtyStr, tpStr);
          tpPlaced = true;
          tpOrderId = tpOrder?.orderId !== undefined ? String(tpOrder.orderId) : null;
          notes.push(`TP ${tpStr} placed (#${tpOrderId ?? "?"})`);
        } catch (err: any) {
          errors.push(`Standalone TP failed: ${String(err?.message ?? "error").slice(0, 120)}`);
        }
      }
    }

    if (slPlaced || tpPlaced) {
      return {
        slPlaced,
        tpPlaced,
        slOrderId,
        tpOrderId,
        qtyUsed: qtyNum,
        errors,
        note: ` [${notes.join(", ")}${errors.length > 0 ? ` | warn: ${errors[errors.length - 1]}` : ""}]`,
      };
    }

    // Don't loop further if we already tried standalone fallback
    break;
  }

  const lastErr = errors[errors.length - 1] ?? "unknown error";
  return {
    slPlaced: false,
    tpPlaced: false,
    slOrderId: null,
    tpOrderId: null,
    qtyUsed: null,
    errors,
    note: ` [SL/TP FAILED: ${lastErr}]`,
  };
}

/**
 * Place USD-M Futures protective SL (STOP_MARKET) and TP (TAKE_PROFIT_MARKET) orders.
 * - Detects Hedge Mode vs One-way Mode automatically.
 * - Validates trigger prices against live markPrice to avoid -2021 immediate trigger.
 * - Checks existing open algo/standard orders so manual orders are never duplicated.
 * - Prefers closePosition=true (auto-closes full position & auto-cancels on close),
 *   falling back to explicit quantity (+ reduceOnly in One-way mode).
 */
export async function placeFuturesProtection(params: {
  binance: BinanceClient;
  symbol: string;
  posSide: "LONG" | "SHORT";
  filledQty: number;
  slPrice: number | null;
  tpPrice: number | null;
  stepSize: string;
  tickSize: string;
}): Promise<ProtectionResult> {
  const { binance, symbol, posSide, filledQty, slPrice, tpPrice, stepSize, tickSize } = params;
  const exitSide: "BUY" | "SELL" = posSide === "LONG" ? "SELL" : "BUY";
  const wantSl = slPrice !== null && Number.isFinite(slPrice) && slPrice > 0;
  const wantTp = tpPrice !== null && Number.isFinite(tpPrice) && tpPrice > 0;
  if (!wantSl && !wantTp) {
    return { slPlaced: false, tpPlaced: false, slOrderId: null, tpOrderId: null, qtyUsed: null, errors: [], note: " [SL/TP disabled]" };
  }

  // Detect Hedge Mode (dualSidePosition)
  let hedgeMode = false;
  try {
    const mode = await binance.futuresGetPositionMode();
    hedgeMode = mode.dualSidePosition;
  } catch {
    hedgeMode = false;
  }
  const positionSide = hedgeMode ? posSide : undefined;

  // Read fresh mark price & live position size
  let markPrice = 0;
  let liveQty = filledQty;
  try {
    const risks = await binance.futuresPositionRisk(symbol);
    const live = (Array.isArray(risks) ? risks : []).find((r) => {
      if (r?.symbol !== symbol) return false;
      if (hedgeMode) return r?.positionSide === posSide;
      return true;
    });
    const mp = Number(live?.markPrice ?? 0);
    if (Number.isFinite(mp) && mp > 0) markPrice = mp;
    const amt = Math.abs(Number(live?.positionAmt ?? 0));
    if (Number.isFinite(amt) && amt > 0) liveQty = amt;
  } catch {
    // Fallback to ticker price
    try {
      const p = await binance.futuresPrice(symbol);
      markPrice = Number(p?.price ?? 0);
    } catch {
      markPrice = 0;
    }
  }

  // Check existing open conditional algo orders & regular orders so we never duplicate manual SL/TP
  let existingSlOrderId: string | null = null;
  let existingTpOrderId: string | null = null;
  try {
    const [algos, stdOrders] = await Promise.all([
      binance.futuresOpenAlgoOrders(symbol).catch(() => []),
      binance.futuresOpenOrders(symbol).catch(() => []),
    ]);
    const combined = [...(Array.isArray(algos) ? algos : []), ...(Array.isArray(stdOrders) ? stdOrders : [])];
    for (const o of combined) {
      const type = String(o?.type ?? o?.orderType ?? "").toUpperCase();
      const oSide = String(o?.side ?? "").toUpperCase();
      if (oSide !== exitSide) continue;
      const id = o?.algoId ?? o?.orderId;
      if (
        type === "STOP_MARKET" ||
        type === "STOP" ||
        type === "STOP_LOSS" ||
        type === "STOP_LOSS_LIMIT" ||
        type === "TRAILING_STOP_MARKET"
      ) {
        existingSlOrderId = id !== undefined ? String(id) : "existing";
      } else if (
        type === "TAKE_PROFIT_MARKET" ||
        type === "TAKE_PROFIT" ||
        type === "TAKE_PROFIT_LIMIT"
      ) {
        existingTpOrderId = id !== undefined ? String(id) : "existing";
      }
    }
  } catch {
    // continue
  }

  const qtyStr = roundDownToStep(liveQty, stepSize);
  const slStr = wantSl ? (posSide === "LONG" ? roundDownToStep(slPrice!, tickSize) : roundUpToStep(slPrice!, tickSize)) : "";
  const tpStr = wantTp ? (posSide === "LONG" ? roundUpToStep(tpPrice!, tickSize) : roundDownToStep(tpPrice!, tickSize)) : "";
  const slNum = Number(slStr);
  const tpNum = Number(tpStr);

  const placeLeg = async (
    legType: "STOP_MARKET" | "TAKE_PROFIT_MARKET",
    triggerStr: string,
    label: "SL" | "TP"
  ): Promise<{ ok: boolean; id: string | null; error?: string }> => {
    // Try closePosition=true first (Binance recommended: closes entire position & auto-cancels)
    try {
      const order = await binance.futuresPlaceConditionalOrder(
        symbol,
        exitSide,
        legType,
        undefined,
        triggerStr,
        "MARK_PRICE",
        { closePosition: true, positionSide }
      );
      return {
        ok: true,
        id: order?.algoId !== undefined ? String(order.algoId) : order?.orderId !== undefined ? String(order.orderId) : null,
      };
    } catch (firstErr: any) {
      const msg1 = String(firstErr?.message ?? "");
      // Never retry if trigger would immediately fire (-2021)
      if (/-2021|immediately trigger/i.test(msg1)) {
        return { ok: false, id: null, error: `${label} trigger ${triggerStr} would immediately fire vs mark ${markPrice || "?"}` };
      }
      // Fallback: explicit quantity (+ reduceOnly in One-way mode)
      try {
        const order = await binance.futuresPlaceConditionalOrder(
          symbol,
          exitSide,
          legType,
          qtyStr,
          triggerStr,
          "MARK_PRICE",
          { closePosition: false, positionSide }
        );
        return {
          ok: true,
          id: order?.algoId !== undefined ? String(order.algoId) : order?.orderId !== undefined ? String(order.orderId) : null,
        };
      } catch (secondErr: any) {
        return {
          ok: false,
          id: null,
          error: `${label} FAILED (${String(secondErr?.message ?? msg1).slice(0, 140)})`,
        };
      }
    }
  };

  let slPlaced = Boolean(existingSlOrderId);
  let tpPlaced = Boolean(existingTpOrderId);
  let slOrderId: string | null = existingSlOrderId;
  let tpOrderId: string | null = existingTpOrderId;
  const errors: string[] = [];
  const parts: string[] = [];

  if (wantSl) {
    if (existingSlOrderId) {
      parts.push(`SL already set (#${existingSlOrderId})`);
    } else {
      const slValid =
        markPrice <= 0 ||
        (posSide === "LONG" ? slNum < markPrice * 0.9995 : slNum > markPrice * 1.0005);
      if (slValid) {
        const res = await placeLeg("STOP_MARKET", slStr, "SL");
        if (res.ok) {
          slPlaced = true;
          slOrderId = res.id;
          parts.push(`SL ${slStr} placed (#${res.id ?? "?"})`);
        } else {
          errors.push(res.error ?? "SL failed");
          parts.push(res.error ?? "SL failed");
        }
      } else {
        const errMsg = `SL ${slStr} skipped (crossed mark ${markPrice})`;
        errors.push(errMsg);
        parts.push(errMsg);
      }
    }
  }

  if (wantTp) {
    if (existingTpOrderId) {
      parts.push(`TP already set (#${existingTpOrderId})`);
    } else {
      const tpValid =
        markPrice <= 0 ||
        (posSide === "LONG" ? tpNum > markPrice * 1.0005 : tpNum < markPrice * 0.9995);
      if (tpValid) {
        const res = await placeLeg("TAKE_PROFIT_MARKET", tpStr, "TP");
        if (res.ok) {
          tpPlaced = true;
          tpOrderId = res.id;
          parts.push(`TP ${tpStr} placed (#${res.id ?? "?"})`);
        } else {
          errors.push(res.error ?? "TP failed");
          parts.push(res.error ?? "TP failed");
        }
      } else {
        const errMsg = `TP ${tpStr} skipped (crossed mark ${markPrice})`;
        errors.push(errMsg);
        parts.push(errMsg);
      }
    }
  }

  return {
    slPlaced,
    tpPlaced,
    slOrderId,
    tpOrderId,
    qtyUsed: Number(qtyStr),
    errors,
    note: parts.length > 0 ? ` [${parts.join(", ")}]` : "",
  };
}
