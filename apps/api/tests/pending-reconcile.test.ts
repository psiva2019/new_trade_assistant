import test from "node:test";
import assert from "node:assert/strict";
import { detectLiveFuturesFill } from "../src/agents/pending-reconcile";

test("detectLiveFuturesFill reconciles filled One-way SHORT ETHUSDT position", () => {
  const risks = [
    {
      symbol: "ETHUSDT",
      positionSide: "BOTH",
      positionAmt: "-0.015",
      entryPrice: "1529.77",
      markPrice: "1525.63",
    },
  ];
  const res = detectLiveFuturesFill(risks, "ETHUSDT", "SHORT", 0.015, 1529.77);
  assert.deepEqual(res, {
    filled: true,
    filledQty: 0.015,
    entryPrice: 1529.77,
    markPrice: 1525.63,
  });
});

test("detectLiveFuturesFill ignores opposite direction in One-way mode", () => {
  const risks = [
    {
      symbol: "ETHUSDT",
      positionSide: "BOTH",
      positionAmt: "0.015", // LONG, not SHORT
      entryPrice: "1529.77",
    },
  ];
  const res = detectLiveFuturesFill(risks, "ETHUSDT", "SHORT", 0.015, 1529.77);
  assert.equal(res.filled, false);
});

test("detectLiveFuturesFill respects Hedge Mode positionSide", () => {
  const risks = [
    { symbol: "ETHUSDT", positionSide: "LONG", positionAmt: "0.02", entryPrice: "1500" },
    { symbol: "ETHUSDT", positionSide: "SHORT", positionAmt: "-0.015", entryPrice: "1530", markPrice: "1520" },
  ];
  const res = detectLiveFuturesFill(risks, "ETHUSDT", "SHORT", 0.015, 1529.77);
  assert.equal(res.filled, true);
  assert.equal(res.entryPrice, 1530);
  assert.equal(res.filledQty, 0.015);
});

test("detectLiveFuturesFill ignores flat or tiny dust positions", () => {
  assert.equal(
    detectLiveFuturesFill(
      [{ symbol: "ETHUSDT", positionSide: "BOTH", positionAmt: "0", entryPrice: "0" }],
      "ETHUSDT",
      "SHORT",
      0.015,
      1529.77
    ).filled,
    false
  );
  assert.equal(
    detectLiveFuturesFill(
      [{ symbol: "ETHUSDT", positionSide: "BOTH", positionAmt: "-0.002", entryPrice: "1529.77" }],
      "ETHUSDT",
      "SHORT",
      0.015,
      1529.77
    ).filled,
    false
  );
});
