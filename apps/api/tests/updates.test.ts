import test from "node:test";
import assert from "node:assert/strict";
import {
  countRecentSymbolSlHits,
  formatLossLessonsPrompt,
  hasRecentSymbolSlCooldown,
} from "../src/agents/learnings-core";
import { isFuturesIncomeExcluded } from "../src/modules/binance/pnl-filter";
import {
  getRunCategory,
  groupDecisionsIntoRuns,
  isMonitorLifecycleDecision,
  isRunForClosedTrade,
} from "../../web/src/components/mobile/types";
import { evaluateDailyDrawdown } from "../src/agents/drawdown-core";

test("SL loss learning helpers enforce 12h cooldown and format targeted cautions", () => {
  const now = Date.parse("2027-01-01T12:00:00Z");
  const lessons = [
    {
      symbol: "NEARUSDT",
      market: "FUTURES",
      side: "LONG",
      entryPrice: 2.605,
      exitPrice: 2.578,
      slPrice: 2.578,
      pnl: -0.53,
      closeReason: "SL_HIT",
      closedAt: "2027-01-01T08:00:00Z", // 4h ago
      srNote: "LIMIT BUY 2.605",
    },
    {
      symbol: "SOLUSDT",
      market: "SPOT",
      side: "LONG",
      entryPrice: 140,
      exitPrice: 136,
      slPrice: 136,
      pnl: -1.2,
      closeReason: "SL_HIT",
      closedAt: "2026-12-30T08:00:00Z", // 52h ago
      srNote: null,
    },
  ];

  assert.equal(countRecentSymbolSlHits(lessons, "NEARUSDT", now, 72), 1);
  assert.equal(hasRecentSymbolSlCooldown(lessons, "NEARUSDT", now, 12), true);
  assert.equal(hasRecentSymbolSlCooldown(lessons, "SOLUSDT", now, 12), false);

  const prompt = formatLossLessonsPrompt(lessons, "NEARUSDT");
  assert.match(prompt, /RECENT SL-HIT \/ LOSS LEARNINGS/);
  assert.match(prompt, /NEARUSDT \(FUTURES LONG\) SL_HIT/);
  assert.match(prompt, /CAUTION: NEARUSDT suffered a recent stop-loss sweep/);
});

test("isFuturesIncomeExcluded excludes pre-baseline and excluded SL loss trades but keeps future wins", () => {
  const openedMs = Date.parse("2027-01-01T06:00:00Z");
  const closedMs = Date.parse("2027-01-01T06:30:00Z");
  const baselineMs = Date.parse("2027-01-01T05:00:00Z");
  const windows = [
    {
      symbol: "NEARUSDT",
      market: "FUTURES",
      openedMs,
      closedMs,
      pnl: -0.53,
    },
  ];

  // Pre-baseline entry -> excluded
  assert.equal(
    isFuturesIncomeExcluded(
      { symbol: "BTCUSDT", incomeType: "REALIZED_PNL", income: "-2.0", time: Date.parse("2027-01-01T04:00:00Z") },
      baselineMs,
      windows
    ),
    true
  );

  // Matching excluded SL loss + commission -> excluded
  assert.equal(
    isFuturesIncomeExcluded(
      { symbol: "NEARUSDT", incomeType: "REALIZED_PNL", income: "-0.53", time: closedMs },
      baselineMs,
      windows
    ),
    true
  );
  assert.equal(
    isFuturesIncomeExcluded(
      { symbol: "NEARUSDT", incomeType: "COMMISSION", income: "-0.02", time: closedMs },
      baselineMs,
      windows
    ),
    true
  );

  // Subsequent winning trade on another symbol or later time -> included
  assert.equal(
    isFuturesIncomeExcluded(
      { symbol: "NEARUSDT", incomeType: "REALIZED_PNL", income: "1.45", time: Date.parse("2027-01-01T10:00:00Z") },
      baselineMs,
      windows
    ),
    false
  );
});

test("Frontend decision helpers drop monitor lifecycle spam, categorize runs, and hide closed trades from Dashboard", () => {
  const monitorTrace = {
    id: "m1",
    runId: null,
    symbol: "NEARUSDT",
    side: "SELL",
    agent: "execution",
    confidence: 1,
    reasoning: "[FUTURES] SL HIT: closed LONG 18 NEARUSDT @ 2.5780 · PnL -0.53 USDT",
    executed: true,
    createdAt: "2027-01-01T06:45:00Z",
  };
  assert.equal(isMonitorLifecycleDecision(monitorTrace), true);
  assert.equal(
    isMonitorLifecycleDecision({
      ...monitorTrace,
      id: "mo1",
      runId: null,
      reasoning: "[MANUAL OVERRIDE] Closed SPOT LONG @ 72.530000 (+0.1600 USDT)",
    }),
    true
  );
  assert.equal(
    isMonitorLifecycleDecision({
      ...monitorTrace,
      id: "mo2",
      runId: "run-auto-1",
      reasoning: "[AUTO-DETECTED MANUAL CLOSE] Futures LONG closed directly on Binance",
    }),
    true
  );

  const decisions = [
    monitorTrace,
    {
      id: "s1",
      runId: "run-auto-1",
      symbol: "NEARUSDT",
      side: "BUY",
      agent: "scanner",
      confidence: 0.78,
      reasoning: "Selected NEARUSDT",
      executed: false,
      createdAt: "2027-01-01T06:15:00Z",
    },
    {
      id: "su1",
      runId: "run-auto-1",
      symbol: "NEARUSDT",
      side: "BUY",
      agent: "super",
      confidence: 0.8,
      reasoning: "Approve BUY",
      executed: true,
      createdAt: "2027-01-01T06:15:20Z",
    },
    {
      id: "ev1",
      runId: "run-evt-1",
      symbol: "BTCUSDT",
      side: "BUY",
      agent: "event",
      confidence: 0.75,
      reasoning: "Event spike",
      executed: false,
      createdAt: "2027-01-01T07:00:00Z",
    },
    {
      id: "ta2",
      runId: "run-man-1",
      symbol: "ETHUSDT",
      side: "BUY",
      agent: "ta",
      confidence: 0.82,
      reasoning: "Breakout",
      executed: true,
      createdAt: "2027-01-01T07:10:00Z",
    },
  ];

  const runs = groupDecisionsIntoRuns(decisions);
  assert.equal(runs.length, 3, "monitor trace must not appear as a separate MANUAL run");
  const byKey = new Map(runs.map((r) => [r.key, r]));
  assert.equal(getRunCategory(byKey.get("run:run-auto-1")!), "auto");
  assert.equal(getRunCategory(byKey.get("run:run-evt-1")!), "event");
  assert.equal(getRunCategory(byKey.get("run:run-man-1")!), "manual");

  const positions = [
    {
      id: "p1",
      symbol: "NEARUSDT",
      side: "LONG",
      entryPrice: 2.605,
      quantity: 18,
      leverage: 5,
      entryRunId: "run-auto-1",
      slPrice: 2.578,
      tpPrice: 2.67,
      status: "closed",
      pnl: -0.53,
      openedAt: "2027-01-01T06:15:25Z",
      closedAt: "2027-01-01T06:45:00Z",
    },
    {
      id: "p2",
      symbol: "ETHUSDT",
      side: "LONG",
      entryPrice: 3100,
      quantity: 0.1,
      leverage: 1,
      entryRunId: "run-man-1",
      slPrice: 3020,
      tpPrice: 3250,
      status: "open",
      pnl: 5.2,
      openedAt: "2027-01-01T07:10:05Z",
      closedAt: null,
    },
  ];

  assert.equal(isRunForClosedTrade(byKey.get("run:run-auto-1")!, positions), true);
  assert.equal(isRunForClosedTrade(byKey.get("run:run-man-1")!, positions), false);
});

test("evaluateDailyDrawdown triggers when 24h loss reaches Drawdown Kill % and respects disabled/safe states", () => {
  const safe = evaluateDailyDrawdown({
    killPct: 5,
    walletBalanceUsdt: 1000,
    realized24hUsdt: -30,
    unrealizedPnlUsdt: -10,
  });
  assert.equal(safe.triggered, false);
  assert.equal(safe.loss24hUsdt, 40);
  assert.equal(safe.drawdownPct, 4);

  const hit = evaluateDailyDrawdown({
    killPct: 5,
    walletBalanceUsdt: 1000,
    realized24hUsdt: -35,
    unrealizedPnlUsdt: -15,
  });
  assert.equal(hit.triggered, true);
  assert.equal(hit.loss24hUsdt, 50);
  assert.equal(hit.drawdownPct, 5);
  assert.match(hit.reason ?? "", /Drawdown Kill limit/);

  const disabled = evaluateDailyDrawdown({
    killPct: 0,
    walletBalanceUsdt: 1000,
    realized24hUsdt: -500,
    unrealizedPnlUsdt: 0,
  });
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.triggered, false);
});
