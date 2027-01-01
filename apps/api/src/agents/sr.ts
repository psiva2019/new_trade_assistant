export interface SrZone {
  price: number;
  touches: number;
  strength: number;
}

export interface SupportResistanceResult {
  currentPrice: number;
  atr: number;
  atrPct: number;
  nearestSupport: SrZone | null;
  nearestResistance: SrZone | null;
  supports: SrZone[];
  resistances: SrZone[];
  recentLow: number;
  recentHigh: number;
}

export interface TradePlan {
  entryPrice: number;
  entryPriceStr: string;
  slPrice: number;
  slPriceStr: string;
  slLimitPrice: number;
  slLimitPriceStr: string;
  tpPrice: number;
  tpPriceStr: string;
  rrRatio: number;
  supportUsed: number | null;
  resistanceUsed: number | null;
  atr: number;
  usedSrEntry: boolean;
  usedSrSl: boolean;
  usedSrTp: boolean;
  reasoning: string;
}

/**
 * Parse decimal precision from a Binance stepSize/tickSize string.
 * Handles both fixed decimals ("0.00100000" -> 3) and scientific notation ("1e-7" -> 7, "2.5e-6" -> 7).
 */
export function parseStepDecimals(stepSize: string): number {
  const raw = String(stepSize ?? "").trim().toLowerCase();
  if (!raw) return 8;
  const sci = raw.match(/^(\d+)(?:\.(\d+))?e-(\d+)$/);
  if (sci) {
    const mantissaFrac = (sci[2] ?? "").replace(/0+$/, "").length;
    const exp = parseInt(sci[3], 10);
    return Math.min(Math.max(0, exp + mantissaFrac), 12);
  }
  const frac = (raw.split(".")[1] ?? "").replace(/0+$/, "");
  return Math.min(frac.length, 12);
}

/** Format a number rounded down to a step size without scientific notation. */
export function roundDownToStep(value: number, stepSize: string): string {
  const step = Number(stepSize);
  const decimals = parseStepDecimals(stepSize);
  if (!Number.isFinite(value) || value <= 0) return (0).toFixed(decimals);
  if (!Number.isFinite(step) || step <= 0) return value.toFixed(decimals);
  const n = Math.floor(value / step + 1e-12) * step;
  return Math.max(0, n).toFixed(decimals);
}

/** Format a number rounded up to a step size without scientific notation. */
export function roundUpToStep(value: number, stepSize: string): string {
  const step = Number(stepSize);
  const decimals = parseStepDecimals(stepSize);
  if (!Number.isFinite(value) || value <= 0) return (0).toFixed(decimals);
  if (!Number.isFinite(step) || step <= 0) return value.toFixed(decimals);
  const n = Math.ceil(value / step - 1e-12) * step;
  return Math.max(0, n).toFixed(decimals);
}

/** Format a price rounded to the nearest tick size without scientific notation. */
export function roundPriceToTick(value: number, tickSize: string): string {
  const tick = Number(tickSize);
  const decimals = parseStepDecimals(tickSize);
  if (!Number.isFinite(value) || value <= 0) return (0).toFixed(decimals);
  if (!Number.isFinite(tick) || tick <= 0) return value.toFixed(decimals);
  const n = Math.round(value / tick) * tick;
  return Math.max(0, n).toFixed(decimals);
}

/** Compute ATR(period) from Binance kline arrays [openTime, open, high, low, close, ...]. */
export function computeAtr(klines: unknown[][], period = 14): number {
  if (!Array.isArray(klines) || klines.length < 2) return 0;
  const trs: number[] = [];
  for (let i = 1; i < klines.length; i++) {
    const high = Number(klines[i]?.[2]);
    const low = Number(klines[i]?.[3]);
    const prevClose = Number(klines[i - 1]?.[4]);
    if (!Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(prevClose)) continue;
    const tr = Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose));
    trs.push(tr);
  }
  if (trs.length === 0) return 0;
  const slice = trs.slice(-period);
  const sum = slice.reduce((a, b) => a + b, 0);
  return sum / slice.length;
}

function clusterLevels(levels: number[], toleranceAbs: number): SrZone[] {
  if (levels.length === 0) return [];
  const sorted = [...levels].sort((a, b) => a - b);
  const clusters: Array<{ sum: number; count: number }> = [];
  for (const lvl of sorted) {
    const last = clusters[clusters.length - 1];
    if (last && Math.abs(lvl - last.sum / last.count) <= toleranceAbs) {
      last.sum += lvl;
      last.count += 1;
    } else {
      clusters.push({ sum: lvl, count: 1 });
    }
  }
  return clusters.map((c) => ({
    price: c.sum / c.count,
    touches: c.count,
    strength: c.count,
  }));
}

/**
 * Compute Support & Resistance zones from recent Binance klines using swing-high/low pivots
 * clustered within an ATR-aware tolerance band.
 */
export function computeSupportResistance(
  klines: unknown[][],
  currentPrice: number,
  lookback = 2
): SupportResistanceResult {
  const valid = (Array.isArray(klines) ? klines : [])
    .map((k) => ({
      high: Number(k?.[2]),
      low: Number(k?.[3]),
      close: Number(k?.[4]),
    }))
    .filter((k) => Number.isFinite(k.high) && Number.isFinite(k.low) && Number.isFinite(k.close));

  const price =
    Number.isFinite(currentPrice) && currentPrice > 0
      ? currentPrice
      : valid[valid.length - 1]?.close ?? 0;

  const atr = computeAtr(klines, 14);
  const atrPct = price > 0 ? (atr / price) * 100 : 0;

  const recent20 = valid.slice(-20);
  const recentLow = recent20.length > 0 ? Math.min(...recent20.map((c) => c.low)) : price;
  const recentHigh = recent20.length > 0 ? Math.max(...recent20.map((c) => c.high)) : price;

  // Exclude the last still-forming candle for pivot detection
  const closed = valid.length > lookback * 2 + 1 ? valid.slice(0, -1) : valid;
  const swingLows: number[] = [];
  const swingHighs: number[] = [];

  for (let i = lookback; i < closed.length - lookback; i++) {
    const low = closed[i].low;
    const high = closed[i].high;
    let isLow = true;
    let isHigh = true;
    for (let j = 1; j <= lookback; j++) {
      if (low > closed[i - j].low || low > closed[i + j].low) isLow = false;
      if (high < closed[i - j].high || high < closed[i + j].high) isHigh = false;
    }
    if (isLow) swingLows.push(low);
    if (isHigh) swingHighs.push(high);
  }

  const toleranceAbs = Math.max(price * 0.004, atr * 0.45);
  const allZones = clusterLevels([...swingLows, ...swingHighs], toleranceAbs);

  // Supports are strictly below current price, ordered closest first
  const supports = allZones
    .filter((z) => z.price < price * 0.999)
    .sort((a, b) => b.price - a.price);

  // Resistances are strictly above current price, ordered closest first
  const resistances = allZones
    .filter((z) => z.price > price * 1.001)
    .sort((a, b) => a.price - b.price);

  // Fallback to 20-candle extreme if no swing pivot was detected on that side
  if (supports.length === 0 && recentLow > 0 && recentLow < price * 0.999) {
    supports.push({ price: recentLow, touches: 1, strength: 1 });
  }
  if (resistances.length === 0 && recentHigh > price * 1.001) {
    resistances.push({ price: recentHigh, touches: 1, strength: 1 });
  }

  return {
    currentPrice: price,
    atr,
    atrPct,
    nearestSupport: supports[0] ?? null,
    nearestResistance: resistances[0] ?? null,
    supports: supports.slice(0, 4),
    resistances: resistances.slice(0, 4),
    recentLow,
    recentHigh,
  };
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function fmtPrice(n: number, tickSize: string): string {
  return roundPriceToTick(n, tickSize);
}

/**
 * Compute an S/R-aware LIMIT entry, Stop Loss, and Take Profit plan bounded by user risk %.
 * - BUY (LONG): LIMIT entry slightly above nearest support (pullback), SL below support, TP below resistance.
 * - SELL (SHORT): LIMIT entry slightly below nearest resistance (bounce), SL above resistance, TP above support.
 */
export function computeTradePlan(params: {
  side: "BUY" | "SELL";
  currentPrice: number;
  sr: SupportResistanceResult;
  risk: { slPct: number; tpPct: number };
  tickSize: string;
  recentSlHitsOnSymbol?: number;
}): TradePlan {
  const { side, currentPrice, sr, risk, tickSize, recentSlHitsOnSymbol = 0 } = params;
  const tickNum = Number(tickSize);
  const minTick = Number.isFinite(tickNum) && tickNum > 0 ? tickNum : currentPrice * 0.0001;
  const slPct = Math.max(0, Number(risk.slPct) || 0);
  const tpPct = Math.max(0, Number(risk.tpPct) || 0);
  const atrPct = Number.isFinite(sr.atrPct) && sr.atrPct > 0 ? sr.atrPct : 0.4;

  const entryBufferPct = clamp(atrPct * 0.2, 0.1, 0.45);
  // Extra SL buffer below support / above resistance so 1h wick sweeps do not prematurely stop us out
  const slBufferPct = clamp(atrPct * 0.55, 0.45, 1.35);
  const tpBufferPct = clamp(atrPct * 0.2, 0.15, 0.5);

  const slLearningBoost = recentSlHitsOnSymbol > 0 ? 1.25 : 1.0;
  const minSlDistPct = clamp(
    Math.max(1.35, (slPct || 2) * 0.75, atrPct * 1.6) * slLearningBoost,
    1.0,
    Math.max((slPct || 2) * 1.5, 2.5)
  );
  const maxSlDistPct = Math.max((slPct || 2) * 1.75 * slLearningBoost, (slPct || 2) + 1.25);
  const minTpDistPct = Math.max(0.6, (tpPct || 4) * 0.45);
  const maxTpDistPct = Math.max((tpPct || 4) * 2.0, (tpPct || 4) + 2.0);

  let entryRaw: number;
  let usedSrEntry = false;
  let supportUsed: number | null = sr.nearestSupport?.price ?? null;
  let resistanceUsed: number | null = sr.nearestResistance?.price ?? null;

  if (side === "BUY") {
    // Prefer a LIMIT pullback entry slightly above nearest support if it's within 0.15%..3.5% below current price
    const candSup = sr.supports.find((z) => {
      const distPct = ((currentPrice - z.price) / currentPrice) * 100;
      return distPct >= 0.15 && distPct <= 3.5;
    });
    if (candSup) {
      entryRaw = Math.min(
        candSup.price * (1 + entryBufferPct / 100),
        currentPrice - minTick
      );
      supportUsed = candSup.price;
      usedSrEntry = true;
    } else {
      // Pullback limit slightly below live price so we enter as maker instead of chasing market
      const pullbackPct = clamp(atrPct * 0.4, 0.2, 0.75);
      entryRaw = Math.min(currentPrice * (1 - pullbackPct / 100), currentPrice - minTick);
    }

    const entryPriceStr = roundDownToStep(entryRaw, tickSize);
    const entryPrice = Math.min(Number(entryPriceStr), currentPrice - minTick);
    const finalEntryStr = roundDownToStep(entryPrice, tickSize);
    const finalEntry = Number(finalEntryStr);

    // SL anchored just below support below entry
    let slRaw = finalEntry * (1 - (slPct || 2) / 100);
    let usedSrSl = false;
    const slSupport = sr.supports.find((z) => z.price < finalEntry * 0.999);
    if (slPct > 0 && slSupport) {
      const srSl = slSupport.price * (1 - slBufferPct / 100);
      const distPct = ((finalEntry - srSl) / finalEntry) * 100;
      if (distPct >= minSlDistPct && distPct <= maxSlDistPct) {
        slRaw = srSl;
        supportUsed = slSupport.price;
        usedSrSl = true;
      } else if (distPct < minSlDistPct) {
        slRaw = finalEntry * (1 - minSlDistPct / 100);
      } else if (distPct > maxSlDistPct) {
        slRaw = finalEntry * (1 - maxSlDistPct / 100);
      }
    }
    slRaw = Math.min(slRaw, finalEntry - minTick);
    const slPriceStr = roundDownToStep(slRaw, tickSize);
    const slPrice = Number(slPriceStr);
    const slLimitRaw = Math.min(slPrice * 0.997, slPrice - minTick);
    const slLimitPriceStr = roundDownToStep(slLimitRaw, tickSize);
    const slLimitPrice = Number(slLimitPriceStr);

    // TP anchored just below nearest resistance offering adequate R:R
    let tpRaw = finalEntry * (1 + (tpPct || 4) / 100);
    let usedSrTp = false;
    const slRisk = Math.max(finalEntry - slPrice, minTick);
    if (tpPct > 0) {
      const candRes = sr.resistances.find((z) => {
        if (z.price <= finalEntry * 1.001) return false;
        const srTp = z.price * (1 - tpBufferPct / 100);
        const distPct = ((srTp - finalEntry) / finalEntry) * 100;
        const rr = (srTp - finalEntry) / slRisk;
        return distPct >= minTpDistPct && distPct <= maxTpDistPct && rr >= 1.1;
      });
      if (candRes) {
        tpRaw = candRes.price * (1 - tpBufferPct / 100);
        resistanceUsed = candRes.price;
        usedSrTp = true;
      }
    }
    tpRaw = Math.max(tpRaw, finalEntry + minTick);
    const tpPriceStr = roundDownToStep(tpRaw, tickSize);
    const tpPrice = Number(tpPriceStr);

    const rrRatio = slRisk > 0 ? Math.max(0, (tpPrice - finalEntry) / slRisk) : 0;
    const noteParts = [
      usedSrEntry && supportUsed
        ? `LIMIT BUY ${finalEntryStr} near support ${fmtPrice(supportUsed, tickSize)}`
        : `LIMIT BUY ${finalEntryStr} pullback (${(((currentPrice - finalEntry) / currentPrice) * 100).toFixed(2)}% below ${fmtPrice(currentPrice, tickSize)})`,
      usedSrSl && supportUsed
        ? `SL ${slPriceStr} below S(${fmtPrice(supportUsed, tickSize)})`
        : `SL ${slPriceStr} (${(((finalEntry - slPrice) / finalEntry) * 100).toFixed(2)}%)`,
      usedSrTp && resistanceUsed
        ? `TP ${tpPriceStr} below R(${fmtPrice(resistanceUsed, tickSize)})`
        : `TP ${tpPriceStr} (${(((tpPrice - finalEntry) / finalEntry) * 100).toFixed(2)}%)`,
      `R:R ${rrRatio.toFixed(2)}`,
    ];

    return {
      entryPrice: finalEntry,
      entryPriceStr: finalEntryStr,
      slPrice,
      slPriceStr,
      slLimitPrice,
      slLimitPriceStr,
      tpPrice,
      tpPriceStr,
      rrRatio,
      supportUsed,
      resistanceUsed,
      atr: sr.atr,
      usedSrEntry,
      usedSrSl,
      usedSrTp,
      reasoning: noteParts.join(" · "),
    };
  }

  // SELL (Futures SHORT)
  const candRes = sr.resistances.find((z) => {
    const distPct = ((z.price - currentPrice) / currentPrice) * 100;
    return distPct >= 0.15 && distPct <= 3.5;
  });
  if (candRes) {
    entryRaw = Math.max(
      candRes.price * (1 - entryBufferPct / 100),
      currentPrice + minTick
    );
    resistanceUsed = candRes.price;
    usedSrEntry = true;
  } else {
    const bouncePct = clamp(atrPct * 0.4, 0.2, 0.75);
    entryRaw = Math.max(currentPrice * (1 + bouncePct / 100), currentPrice + minTick);
  }

  const finalEntryStr = roundUpToStep(entryRaw, tickSize);
  const finalEntry = Number(finalEntryStr);

  // SL anchored just above resistance above entry
  let slRaw = finalEntry * (1 + (slPct || 2) / 100);
  let usedSrSl = false;
  const slResistance = sr.resistances.find((z) => z.price > finalEntry * 1.001);
  if (slPct > 0 && slResistance) {
    const srSl = slResistance.price * (1 + slBufferPct / 100);
    const distPct = ((srSl - finalEntry) / finalEntry) * 100;
    if (distPct >= minSlDistPct && distPct <= maxSlDistPct) {
      slRaw = srSl;
      resistanceUsed = slResistance.price;
      usedSrSl = true;
    } else if (distPct < minSlDistPct) {
      slRaw = finalEntry * (1 + minSlDistPct / 100);
    } else if (distPct > maxSlDistPct) {
      slRaw = finalEntry * (1 + maxSlDistPct / 100);
    }
  }
  slRaw = Math.max(slRaw, finalEntry + minTick);
  const slPriceStr = roundUpToStep(slRaw, tickSize);
  const slPrice = Number(slPriceStr);
  const slLimitRaw = Math.max(slPrice * 1.003, slPrice + minTick);
  const slLimitPriceStr = roundUpToStep(slLimitRaw, tickSize);
  const slLimitPrice = Number(slLimitPriceStr);

  // TP anchored just above support below entry offering adequate R:R
  let tpRaw = finalEntry * (1 - (tpPct || 4) / 100);
  let usedSrTp = false;
  const slRisk = Math.max(slPrice - finalEntry, minTick);
  if (tpPct > 0) {
    const candSup = sr.supports.find((z) => {
      if (z.price >= finalEntry * 0.999) return false;
      const srTp = z.price * (1 + tpBufferPct / 100);
      const distPct = ((finalEntry - srTp) / finalEntry) * 100;
      const rr = (finalEntry - srTp) / slRisk;
      return distPct >= minTpDistPct && distPct <= maxTpDistPct && rr >= 1.1;
    });
    if (candSup) {
      tpRaw = candSup.price * (1 + tpBufferPct / 100);
      supportUsed = candSup.price;
      usedSrTp = true;
    }
  }
  tpRaw = Math.min(tpRaw, finalEntry - minTick);
  const tpPriceStr = roundUpToStep(tpRaw, tickSize);
  const tpPrice = Number(tpPriceStr);

  const rrRatio = slRisk > 0 ? Math.max(0, (finalEntry - tpPrice) / slRisk) : 0;
  const noteParts = [
    usedSrEntry && resistanceUsed
      ? `LIMIT SELL ${finalEntryStr} near resistance ${fmtPrice(resistanceUsed, tickSize)}`
      : `LIMIT SELL ${finalEntryStr} bounce (${(((finalEntry - currentPrice) / currentPrice) * 100).toFixed(2)}% above ${fmtPrice(currentPrice, tickSize)})`,
    usedSrSl && resistanceUsed
      ? `SL ${slPriceStr} above R(${fmtPrice(resistanceUsed, tickSize)})`
      : `SL ${slPriceStr} (${(((slPrice - finalEntry) / finalEntry) * 100).toFixed(2)}%)`,
    usedSrTp && supportUsed
      ? `TP ${tpPriceStr} above S(${fmtPrice(supportUsed, tickSize)})`
      : `TP ${tpPriceStr} (${(((finalEntry - tpPrice) / finalEntry) * 100).toFixed(2)}%)`,
    `R:R ${rrRatio.toFixed(2)}`,
  ];

  return {
    entryPrice: finalEntry,
    entryPriceStr: finalEntryStr,
    slPrice,
    slPriceStr,
    slLimitPrice,
    slLimitPriceStr,
    tpPrice,
    tpPriceStr,
    rrRatio,
    supportUsed,
    resistanceUsed,
    atr: sr.atr,
    usedSrEntry,
    usedSrSl,
    usedSrTp,
    reasoning: noteParts.join(" · "),
  };
}
