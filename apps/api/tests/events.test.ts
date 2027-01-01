import test from "node:test";
import assert from "node:assert/strict";
import {
  clampEventAllocationPct,
  clampEventLeverage,
  clampEventSlTp,
  detectBreakout,
  extractUsdtSymbolsFromText,
  isEventPastSettle,
  isEventTradableSource,
  isEventWindowActive,
  resolveEventMarket,
} from "../src/agents/events/logic";
import { build2027PresetEvents } from "../src/agents/events/presets-data";

test("clampEventAllocationPct hard-caps at 5% and floor at 1%", () => {
  assert.equal(clampEventAllocationPct(10), 5);
  assert.equal(clampEventAllocationPct(5), 5);
  assert.equal(clampEventAllocationPct(3.5), 3.5);
  assert.equal(clampEventAllocationPct(0), 1);
  assert.equal(clampEventAllocationPct("bad"), 5);
});

test("clampEventLeverage caps Futures event leverage at 2x", () => {
  assert.equal(clampEventLeverage(10), 2);
  assert.equal(clampEventLeverage(5), 2);
  assert.equal(clampEventLeverage(2), 2);
  assert.equal(clampEventLeverage(1), 1);
  assert.equal(clampEventLeverage(0), 1);
});

test("clampEventSlTp enforces safe bounds and R:R >= 1.5", () => {
  const tight = clampEventSlTp(0.2, 0.5);
  assert.equal(tight.slPct, 1);
  assert.equal(tight.tpPct, 2);

  const wide = clampEventSlTp(8, 25);
  assert.equal(wide.slPct, 4);
  assert.equal(wide.tpPct, 10);

  const lowRr = clampEventSlTp(3, 3.5);
  assert.equal(lowRr.slPct, 3);
  assert.equal(lowRr.tpPct, 4.5);
});

test("isEventWindowActive & isEventPastSettle respect pre/post buffers and 60s settle gate", () => {
  const ev = {
    startAt: "2027-01-13T13:30:00Z",
    preBufferMins: 15,
    postWindowMins: 30,
    enabled: true,
  };
  const release = new Date(ev.startAt).getTime();

  assert.equal(isEventWindowActive(ev, release - 16 * 60_000), false);
  assert.equal(isEventWindowActive(ev, release - 15 * 60_000), true);
  assert.equal(isEventPastSettle(ev, release - 5 * 60_000), false);
  assert.equal(isEventPastSettle(ev, release + 30_000), false);
  assert.equal(isEventPastSettle(ev, release + 60_000), true);
  assert.equal(isEventWindowActive(ev, release + 31 * 60_000), false);
  assert.equal(isEventWindowActive({ ...ev, enabled: false }, release + 5 * 60_000), false);
});

test("isEventTradableSource blocks Google News RSS from auto-trading", () => {
  assert.equal(isEventTradableSource("preset"), true);
  assert.equal(isEventTradableSource("manual"), true);
  assert.equal(isEventTradableSource("binance"), true);
  assert.equal(isEventTradableSource("rss"), false);
  assert.equal(isEventTradableSource(undefined), false);
});

test("detectBreakout requires >= 0.8% move and >= 1.5x volume spike", () => {
  const calm = Array.from({ length: 12 }, (_, i) => ({
    open: 100,
    high: 100.3,
    low: 99.8,
    close: 100.1 + i * 0.01,
    volume: 100,
  }));
  assert.equal(detectBreakout("BTCUSDT", calm), null);

  const bullSpike = [
    ...Array.from({ length: 9 }, () => ({ open: 100, high: 100.2, low: 99.8, close: 100, volume: 100 })),
    { open: 100, high: 100.6, low: 99.9, close: 100.5, volume: 220 },
    { open: 100.5, high: 101.2, low: 100.4, close: 101.0, volume: 260 },
    { open: 101.0, high: 101.5, low: 100.8, close: 101.3, volume: 300 },
  ];
  const sig = detectBreakout("BTCUSDT", bullSpike);
  assert.ok(sig);
  assert.equal(sig.direction, "BUY");
  assert.ok(sig.movePct >= 0.8);
  assert.ok(sig.volumeRatio >= 1.5);

  const bearNoVol = [
    ...Array.from({ length: 9 }, () => ({ open: 100, high: 100.2, low: 99.8, close: 100, volume: 100 })),
    { open: 100, high: 100.0, low: 99.3, close: 99.4, volume: 90 },
    { open: 99.4, high: 99.5, low: 98.8, close: 99.0, volume: 80 },
    { open: 99.0, high: 99.1, low: 98.5, close: 98.6, volume: 70 },
  ];
  assert.equal(detectBreakout("BTCUSDT", bearNoVol), null);
});

test("resolveEventMarket honors BOTH safety rule and SPOT-only skip", () => {
  assert.deepEqual(resolveEventMarket("SPOT", "BUY"), { market: "SPOT" });
  const spotSell = resolveEventMarket("SPOT", "SELL");
  assert.ok("skipReason" in spotSell);
  assert.deepEqual(resolveEventMarket("FUTURES", "BUY"), { market: "FUTURES" });
  assert.deepEqual(resolveEventMarket("FUTURES", "SELL"), { market: "FUTURES" });
  assert.deepEqual(resolveEventMarket("BOTH", "BUY"), { market: "SPOT" });
  assert.deepEqual(resolveEventMarket("BOTH", "SELL"), { market: "FUTURES" });
});

test("extractUsdtSymbolsFromText finds majors, parenthesized tickers, and explicit pairs", () => {
  const listing = extractUsdtSymbolsFromText("Binance Will List PepeCoin (PEPE) and DOGEUSDT");
  assert.ok(listing.includes("PEPEUSDT"));
  assert.ok(listing.includes("DOGEUSDT"));

  const macro = extractUsdtSymbolsFromText("Bitcoin and Ethereum rally after FOMC rate decision");
  assert.ok(macro.includes("BTCUSDT"));
  assert.ok(macro.includes("ETHUSDT"));
});

test("build2027PresetEvents generates unique keys and verified FOMC/CPI counts", () => {
  const presets = build2027PresetEvents();
  const keys = new Set(presets.map((p) => p.externalKey));
  assert.equal(keys.size, presets.length);
  assert.equal(presets.filter((p) => p.externalKey.startsWith("preset:fomc:")).length, 7);
  assert.equal(presets.filter((p) => p.externalKey.startsWith("preset:cpi:")).length, 12);
  assert.equal(presets.filter((p) => p.externalKey.startsWith("preset:nfp:")).length, 12);
  assert.equal(presets.filter((p) => p.externalKey.startsWith("preset:options:")).length, 12);
});
