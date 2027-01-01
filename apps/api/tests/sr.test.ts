import test from "node:test";
import assert from "node:assert/strict";
import {
  parseStepDecimals,
  roundDownToStep,
  roundUpToStep,
  roundPriceToTick,
  computeSupportResistance,
  computeTradePlan,
} from "../src/agents/sr";

function makeCandles(rows: Array<[high: number, low: number, close: number]>): unknown[][] {
  return rows.map(([high, low, close], i) => [
    i * 3_600_000,
    String(close),
    String(high),
    String(low),
    String(close),
    "1000",
    (i + 1) * 3_600_000,
  ]);
}

test("parseStepDecimals handles decimal and scientific notation", () => {
  assert.equal(parseStepDecimals("0.01000000"), 2);
  assert.equal(parseStepDecimals("0.001"), 3);
  assert.equal(parseStepDecimals("1.00000000"), 0);
  assert.equal(parseStepDecimals("1e-7"), 7);
  assert.equal(parseStepDecimals("5e-8"), 8);
  assert.equal(parseStepDecimals("2.5e-6"), 7);
});

test("rounding helpers handle small ticks and avoid scientific output", () => {
  assert.equal(roundDownToStep(123.456789, "0.01000000"), "123.45");
  assert.equal(roundUpToStep(123.451, "0.01000000"), "123.46");
  assert.equal(roundPriceToTick(0.0000123456, "1e-7"), "0.0000123");
  assert.equal(roundDownToStep(0.00001239, "1e-7"), "0.0000123");
  assert.equal(roundUpToStep(0.00001231, "1e-7"), "0.0000124");
});

test("computeSupportResistance finds clustered swing support and resistance", () => {
  // Build clear swing lows around 100 and swing highs around 110, current price 105
  const pattern: Array<[number, number, number]> = [];
  for (let cycle = 0; cycle < 4; cycle++) {
    pattern.push([106, 103, 104]);
    pattern.push([105, 101, 102]);
    pattern.push([103, 100, 101]); // swing low ~100
    pattern.push([105, 101.5, 104]);
    pattern.push([107, 103.5, 106]);
    pattern.push([109, 105.5, 108]);
    pattern.push([110, 106.5, 108]); // swing high ~110
    pattern.push([108, 104.5, 106]);
  }
  pattern.push([106, 104, 105]); // forming candle at 105

  const sr = computeSupportResistance(makeCandles(pattern), 105);
  assert.ok(sr.nearestSupport !== null, "expected support below price");
  assert.ok(sr.nearestResistance !== null, "expected resistance above price");
  assert.ok(sr.nearestSupport!.price >= 99.5 && sr.nearestSupport!.price <= 101.0);
  assert.ok(sr.nearestResistance!.price >= 109.0 && sr.nearestResistance!.price <= 110.5);
  assert.ok(sr.nearestSupport!.touches >= 2);
  assert.ok(sr.nearestResistance!.touches >= 2);
  assert.ok(sr.atr > 0);
});

test("computeTradePlan BUY anchors LIMIT entry above support, SL below support, TP below resistance", () => {
  const sr = {
    currentPrice: 102.0,
    atr: 0.8,
    atrPct: (0.8 / 102.0) * 100,
    nearestSupport: { price: 100.0, touches: 3, strength: 3 },
    nearestResistance: { price: 106.0, touches: 3, strength: 3 },
    supports: [{ price: 100.0, touches: 3, strength: 3 }],
    resistances: [{ price: 106.0, touches: 3, strength: 3 }],
    recentLow: 99.8,
    recentHigh: 106.5,
  };

  const plan = computeTradePlan({
    side: "BUY",
    currentPrice: 102.0,
    sr,
    risk: { slPct: 2, tpPct: 4 },
    tickSize: "0.01",
  });

  // Limit entry must be strictly below current price and near support (above 100.0)
  assert.ok(plan.entryPrice < 102.0, `entry ${plan.entryPrice} should be < 102`);
  assert.ok(plan.entryPrice > 100.0, `entry ${plan.entryPrice} should be > 100`);
  // SL strictly below support (100.0) and entry
  assert.ok(plan.slPrice < 100.0, `sl ${plan.slPrice} should be below support 100`);
  assert.ok(plan.slPrice < plan.entryPrice);
  assert.ok(plan.slLimitPrice < plan.slPrice);
  // TP strictly below resistance (106.0) and above entry
  assert.ok(plan.tpPrice > plan.entryPrice);
  assert.ok(plan.tpPrice < 106.0, `tp ${plan.tpPrice} should be below resistance 106`);
  assert.ok(plan.rrRatio > 1);
});

test("computeTradePlan SELL anchors LIMIT entry below resistance, SL above resistance, TP above support", () => {
  const sr = {
    currentPrice: 104.0,
    atr: 0.8,
    atrPct: (0.8 / 104.0) * 100,
    nearestSupport: { price: 100.0, touches: 3, strength: 3 },
    nearestResistance: { price: 106.0, touches: 3, strength: 3 },
    supports: [{ price: 100.0, touches: 3, strength: 3 }],
    resistances: [{ price: 106.0, touches: 3, strength: 3 }],
    recentLow: 99.8,
    recentHigh: 106.5,
  };

  const plan = computeTradePlan({
    side: "SELL",
    currentPrice: 104.0,
    sr,
    risk: { slPct: 2, tpPct: 4 },
    tickSize: "0.01",
  });

  // Limit short entry strictly above current price and below resistance
  assert.ok(plan.entryPrice > 104.0, `entry ${plan.entryPrice} should be > 104`);
  assert.ok(plan.entryPrice < 106.0, `entry ${plan.entryPrice} should be < 106`);
  // SL strictly above resistance and entry
  assert.ok(plan.slPrice > 106.0, `sl ${plan.slPrice} should be above resistance 106`);
  // TP strictly above support and below entry
  assert.ok(plan.tpPrice < plan.entryPrice);
  assert.ok(plan.tpPrice > 100.0, `tp ${plan.tpPrice} should be above support 100`);
});

test("computeTradePlan falls back cleanly when no S/R levels exist", () => {
  const sr = {
    currentPrice: 50.0,
    atr: 0,
    atrPct: 0,
    nearestSupport: null,
    nearestResistance: null,
    supports: [],
    resistances: [],
    recentLow: 49.0,
    recentHigh: 51.0,
  };

  const plan = computeTradePlan({
    side: "BUY",
    currentPrice: 50.0,
    sr,
    risk: { slPct: 2, tpPct: 4 },
    tickSize: "0.01",
  });

  assert.ok(plan.entryPrice < 50.0);
  assert.ok(plan.slPrice < plan.entryPrice);
  assert.ok(plan.tpPrice > plan.entryPrice);
  assert.ok(plan.slLimitPrice < plan.slPrice);
});

test("computeTradePlan enforces wick-safe SL cushion and widens SL after recent SL hit", () => {
  const sr = {
    currentPrice: 2.615,
    atr: 0.025,
    atrPct: (0.025 / 2.615) * 100, // ~0.956%
    nearestSupport: { price: 2.598, touches: 3, strength: 3 },
    nearestResistance: { price: 2.679, touches: 3, strength: 3 },
    supports: [{ price: 2.598, touches: 3, strength: 3 }],
    resistances: [{ price: 2.679, touches: 3, strength: 3 }],
    recentLow: 2.575,
    recentHigh: 2.685,
  };

  const basePlan = computeTradePlan({
    side: "BUY",
    currentPrice: 2.615,
    sr,
    risk: { slPct: 2, tpPct: 4 },
    tickSize: "0.001",
    recentSlHitsOnSymbol: 0,
  });
  const cooledPlan = computeTradePlan({
    side: "BUY",
    currentPrice: 2.615,
    sr,
    risk: { slPct: 2, tpPct: 4 },
    tickSize: "0.001",
    recentSlHitsOnSymbol: 1,
  });

  const baseSlDistPct = ((basePlan.entryPrice - basePlan.slPrice) / basePlan.entryPrice) * 100;
  const cooledSlDistPct = ((cooledPlan.entryPrice - cooledPlan.slPrice) / cooledPlan.entryPrice) * 100;
  assert.ok(baseSlDistPct >= 1.45, `expected wick-safe SL >= 1.45%, got ${baseSlDistPct.toFixed(2)}%`);
  assert.ok(cooledSlDistPct > baseSlDistPct, `expected recent-SL-hit cushion (${cooledSlDistPct.toFixed(2)}%) > base (${baseSlDistPct.toFixed(2)}%)`);
});
