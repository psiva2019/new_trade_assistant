import assert from "node:assert/strict";
import test from "node:test";
import { detectExitReason } from "../src/agents/close-detect";

test("detectExitReason matches exact TP and SL order IDs", () => {
  const tp = detectExitReason({
    side: "LONG",
    exitPrice: 103.5,
    entryPrice: 100,
    slPrice: 98,
    tpPrice: 105,
    slOrderId: "111",
    tpOrderId: "222",
    closingOrderIds: ["222"],
    hasClosingTrades: true,
  });
  assert.equal(tp.closeReason, "TP_HIT");
  assert.equal(tp.detectedBy, "order_id");

  const sl = detectExitReason({
    side: "SHORT",
    exitPrice: 101.2,
    entryPrice: 100,
    slPrice: 102,
    tpPrice: 96,
    slOrderId: "333",
    tpOrderId: "444",
    closingOrderIds: ["333"],
    hasClosingTrades: true,
  });
  assert.equal(sl.closeReason, "SL_HIT");
  assert.equal(sl.detectedBy, "order_id");
});

test("detectExitReason uses explicit order status when available", () => {
  const tp = detectExitReason({
    side: "LONG",
    exitPrice: 104.2,
    entryPrice: 100,
    slPrice: 98,
    tpPrice: 105,
    slOrderId: "111",
    tpOrderId: "222",
    closingOrderIds: ["999"],
    tpOrderStatus: "FILLED",
    slOrderStatus: "CANCELED",
    hasClosingTrades: true,
  });
  assert.equal(tp.closeReason, "TP_HIT");
  assert.equal(tp.detectedBy, "order_status");
});

test("detectExitReason uses price proximity for OCO/algo ID mismatches", () => {
  const sl = detectExitReason({
    side: "LONG",
    exitPrice: 97.95,
    entryPrice: 100,
    slPrice: 98,
    tpPrice: 105,
    slOrderId: "oco-99",
    tpOrderId: "oco-99",
    closingOrderIds: ["55555"],
    hasClosingTrades: true,
  });
  assert.equal(sl.closeReason, "SL_HIT");
  assert.equal(sl.detectedBy, "price_proximity");
});

test("detectExitReason auto-detects manual close directly on Binance", () => {
  const manual = detectExitReason({
    side: "LONG",
    exitPrice: 101.5,
    entryPrice: 100,
    slPrice: 98,
    tpPrice: 105,
    slOrderId: "111",
    tpOrderId: "222",
    closingOrderIds: ["77777"],
    slOrderStatus: "CANCELED",
    tpOrderStatus: "CANCELED",
    hasClosingTrades: true,
  });
  assert.equal(manual.closeReason, "MANUAL_CLOSE");
  assert.equal(manual.eventType, "MANUAL_CLOSE");
  assert.equal(manual.detectedBy, "trade_mismatch");
});

test("detectExitReason falls back cleanly when no closing trades are available", () => {
  const fallbackProfit = detectExitReason({
    side: "LONG",
    exitPrice: 101,
    entryPrice: 100,
    slPrice: 98,
    tpPrice: 105,
    closingOrderIds: [],
    hasClosingTrades: false,
  });
  assert.equal(fallbackProfit.closeReason, "CLOSED");
  assert.equal(fallbackProfit.eventType, "TP_HIT");
  assert.equal(fallbackProfit.detectedBy, "pnl_fallback");
});
