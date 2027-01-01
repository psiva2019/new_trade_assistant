import test from "node:test";
import assert from "node:assert/strict";
import { placeFuturesProtection, placeSpotProtection } from "../src/agents/protection";

test("placeFuturesProtection uses closePosition=true in one-way mode and checks markPrice", async () => {
  const calls: Array<{ type: string; qty: any; trigger: string; opts: any }> = [];
  const fakeBinance: any = {
    futuresGetPositionMode: async () => ({ dualSidePosition: false }),
    futuresPositionRisk: async () => [{ symbol: "BTCUSDT", markPrice: "100.0", positionAmt: "0.5" }],
    futuresOpenAlgoOrders: async () => [],
    futuresOpenOrders: async () => [],
    futuresPlaceConditionalOrder: async (
      _symbol: string,
      _side: string,
      type: string,
      quantity: string | undefined,
      triggerPrice: string,
      _wt: string,
      opts: any
    ) => {
      calls.push({ type, qty: quantity, trigger: triggerPrice, opts });
      return { algoId: type === "STOP_MARKET" ? 111 : 222 };
    },
  };

  const res = await placeFuturesProtection({
    binance: fakeBinance,
    symbol: "BTCUSDT",
    posSide: "LONG",
    filledQty: 0.5,
    slPrice: 98.0,
    tpPrice: 105.0,
    stepSize: "0.001",
    tickSize: "0.01",
  });

  assert.equal(res.slPlaced, true);
  assert.equal(res.tpPlaced, true);
  assert.equal(res.slOrderId, "111");
  assert.equal(res.tpOrderId, "222");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].qty, undefined);
  assert.equal(calls[0].opts.closePosition, true);
  assert.equal(calls[0].opts.positionSide, undefined);
});

test("placeFuturesProtection detects hedge mode and falls back from closePosition to explicit qty", async () => {
  const calls: Array<{ qty: any; opts: any }> = [];
  const fakeBinance: any = {
    futuresGetPositionMode: async () => ({ dualSidePosition: true }),
    futuresPositionRisk: async () => [
      { symbol: "ETHUSDT", positionSide: "SHORT", markPrice: "2000", positionAmt: "-0.1" },
    ],
    futuresOpenAlgoOrders: async () => [],
    futuresOpenOrders: async () => [],
    futuresPlaceConditionalOrder: async (
      _s: string,
      _side: string,
      _type: string,
      quantity: string | undefined,
      _trigger: string,
      _wt: string,
      opts: any
    ) => {
      calls.push({ qty: quantity, opts });
      if (opts?.closePosition) {
        throw new Error("Binance API error (400): -1106 Parameter closePosition not supported");
      }
      return { algoId: 999 };
    },
  };

  const res = await placeFuturesProtection({
    binance: fakeBinance,
    symbol: "ETHUSDT",
    posSide: "SHORT",
    filledQty: 0.1,
    slPrice: 2050,
    tpPrice: 1900,
    stepSize: "0.001",
    tickSize: "0.01",
  });

  assert.equal(res.slPlaced, true);
  assert.equal(res.tpPlaced, true);
  assert.equal(calls.length, 4); // 2 closePosition attempts + 2 explicit qty fallbacks
  assert.equal(calls[1].qty, "0.100");
  assert.equal(calls[1].opts.positionSide, "SHORT");
  assert.equal(calls[1].opts.closePosition, false);
});

test("placeFuturesProtection does not duplicate existing manual algo orders", async () => {
  let placed = 0;
  const fakeBinance: any = {
    futuresGetPositionMode: async () => ({ dualSidePosition: false }),
    futuresPositionRisk: async () => [{ symbol: "SOLUSDT", markPrice: "150", positionAmt: "1" }],
    futuresOpenAlgoOrders: async () => [
      { side: "SELL", type: "STOP_MARKET", algoId: 777 },
      { side: "SELL", type: "TAKE_PROFIT_MARKET", algoId: 888 },
    ],
    futuresOpenOrders: async () => [],
    futuresPlaceConditionalOrder: async () => {
      placed += 1;
      return { algoId: 1 };
    },
  };

  const res = await placeFuturesProtection({
    binance: fakeBinance,
    symbol: "SOLUSDT",
    posSide: "LONG",
    filledQty: 1,
    slPrice: 145,
    tpPrice: 160,
    stepSize: "0.01",
    tickSize: "0.01",
  });

  assert.equal(placed, 0);
  assert.equal(res.slPlaced, true);
  assert.equal(res.tpPlaced, true);
  assert.equal(res.slOrderId, "777");
  assert.equal(res.tpOrderId, "888");
});

test("placeFuturesProtection rejects trigger price that crossed markPrice", async () => {
  let placed = 0;
  const fakeBinance: any = {
    futuresGetPositionMode: async () => ({ dualSidePosition: false }),
    futuresPositionRisk: async () => [{ symbol: "BTCUSDT", markPrice: "97.0", positionAmt: "0.1" }],
    futuresOpenAlgoOrders: async () => [],
    futuresOpenOrders: async () => [],
    futuresPlaceConditionalOrder: async () => {
      placed += 1;
      return { algoId: 1 };
    },
  };

  const res = await placeFuturesProtection({
    binance: fakeBinance,
    symbol: "BTCUSDT",
    posSide: "LONG",
    filledQty: 0.1,
    slPrice: 98.0, // Already above markPrice 97.0
    tpPrice: 105.0,
    stepSize: "0.001",
    tickSize: "0.01",
  });

  assert.equal(placed, 1); // Only TP placed
  assert.equal(res.slPlaced, false);
  assert.equal(res.tpPlaced, true);
  assert.ok(res.errors.length === 1 && /crossed mark/.test(res.errors[0]));
});

test("placeSpotProtection retries on balance lag (-2010) and succeeds", async () => {
  let accCalls = 0;
  let ocoCalls = 0;
  const fakeBinance: any = {
    spotOpenOrders: async () => [],
    account: async () => {
      accCalls += 1;
      return {
        balances: [{ asset: "SOL", free: accCalls === 1 ? "0" : "0.999" }],
      };
    },
    get: async () => ({ price: "100.0" }),
    placeSpotOcoOrder: async () => {
      ocoCalls += 1;
      return { orderListId: 4242 };
    },
  };

  const res = await placeSpotProtection({
    binance: fakeBinance,
    symbol: "SOLUSDT",
    targetQty: 1.0,
    slPrice: 97.0,
    tpPrice: 106.0,
    stepSize: "0.001",
    tickSize: "0.01",
    minQty: 0.01,
    minNotional: 5,
  });

  assert.equal(accCalls, 2);
  assert.equal(ocoCalls, 1);
  assert.equal(res.slPlaced, true);
  assert.equal(res.tpPlaced, true);
  assert.equal(res.slOrderId, "4242");
});

test("placeSpotProtection detects existing manual orders and avoids duplicating", async () => {
  let ocoCalls = 0;
  const fakeBinance: any = {
    spotOpenOrders: async () => [
      { side: "SELL", type: "LIMIT_MAKER" },
      { side: "SELL", type: "STOP_LOSS_LIMIT" },
    ],
    placeSpotOcoOrder: async () => {
      ocoCalls += 1;
      return { orderListId: 1 };
    },
  };

  const res = await placeSpotProtection({
    binance: fakeBinance,
    symbol: "SOLUSDT",
    targetQty: 1.0,
    slPrice: 97.0,
    tpPrice: 106.0,
    stepSize: "0.001",
    tickSize: "0.01",
    minQty: 0.01,
    minNotional: 5,
  });

  assert.equal(ocoCalls, 0);
  assert.equal(res.slPlaced, true);
  assert.equal(res.tpPlaced, true);
});
