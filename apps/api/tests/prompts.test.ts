import test from "node:test";
import assert from "node:assert/strict";
import {
  buildScannerRulesPrompt,
  buildSentimentRulesPrompt,
  buildSuperRulesPrompt,
  buildTaRulesPrompt,
  computeRangePositionPct,
  computeTrendSummary,
  describeTradingMode,
} from "../src/agents/prompts";

test("computeRangePositionPct calculates bounded 24h range position", () => {
  assert.equal(computeRangePositionPct(100, 100, 200), 0);
  assert.equal(computeRangePositionPct(150, 100, 200), 50);
  assert.equal(computeRangePositionPct(200, 100, 200), 100);
  assert.equal(computeRangePositionPct(250, 100, 200), 100);
  assert.equal(computeRangePositionPct(50, 100, 200), 0);
  assert.equal(computeRangePositionPct(100, 100, 100), 50);
});

test("computeTrendSummary detects down, up, and sideways multi-bar trends", () => {
  const down = [100, 99, 98, 97, 96, 95, 94, 93, 92, 91, 90];
  assert.deepEqual(computeTrendSummary(down, 10), {
    changePct: -10,
    label: "down",
    barsUsed: 10,
  });

  const up = [100, 101, 102, 103, 104, 105];
  assert.deepEqual(computeTrendSummary(up, 10), {
    changePct: 5,
    label: "up",
    barsUsed: 5,
  });

  const flat = [100, 100.1, 99.9, 100.2, 100.3];
  assert.equal(computeTrendSummary(flat, 10).label, "sideways");
});

test("describeTradingMode clearly distinguishes SPOT, FUTURES, and BOTH", () => {
  assert.match(describeTradingMode("SPOT"), /SPOT only/);
  assert.match(describeTradingMode("FUTURES"), /FUTURES \(ISOLATED/);
  assert.match(describeTradingMode("BOTH"), /SELL opens Futures ISOLATED SHORT/);
});

test("all revamped prompts include mode awareness and calibrated rules", () => {
  const scannerBoth = buildScannerRulesPrompt("BOTH");
  assert.match(scannerBoth, /posInRange/);
  assert.match(scannerBoth, /SHORT setups/);

  const taBoth = buildTaRulesPrompt("BOTH");
  assert.match(taBoth, /SELL \(Futures SHORT\) rule/);
  assert.match(taBoth, /0\.60-0\.74/);
  assert.match(taBoth, /Do NOT artificially cluster clear setups at 0\.55/);

  const sentBoth = buildSentimentRulesPrompt("BOTH");
  assert.match(sentBoth, /Tie-breaker rule/);
  assert.match(sentBoth, /Extreme Fear/);
  assert.match(sentBoth, /SELL \(SHORT bias\)/);

  const superBoth = buildSuperRulesPrompt("BOTH", 0.6, false);
  assert.match(superBoth, /valid SHORT entry/);
  assert.match(superBoth, /0\.60/);

  const superCooldown = buildSuperRulesPrompt("BOTH", 0.72, true);
  assert.match(superCooldown, /post-SL cooldown/);
  assert.match(superCooldown, /0\.72/);
});
