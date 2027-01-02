import test from "node:test";
import assert from "node:assert/strict";
import {
  ASSISTANT_NAME,
  ASSISTANT_TITLE,
  buildLocalFallbackReply,
  buildNovaSystemPrompt,
  detectChatScopes,
  extractPriceSymbolsFromQuestion,
  formatSnapshotForPrompt,
  stripMarkdownForSpeech,
  type ChatSnapshot,
} from "../src/modules/chat/chat-core";

test("Ask Nova identity constants are configured", () => {
  assert.equal(ASSISTANT_NAME, "Nova");
  assert.equal(ASSISTANT_TITLE, "Ask Nova");
});

test("detectChatScopes picks diagnosis, decisions, events, notifications for 10h no-entry query", () => {
  const scopes = detectChatScopes("Why no entries in the last 10 hours?", false);
  assert.ok(scopes.includes("settings"));
  assert.ok(scopes.includes("positions"));
  assert.ok(scopes.includes("diagnosis"));
  assert.ok(scopes.includes("decisions"));
  assert.ok(scopes.includes("notifications"));
  assert.ok(scopes.includes("events"));
  assert.ok(!scopes.includes("queues"));
});

test("detectChatScopes unlocks queues scope for admins only", () => {
  const userScopes = detectChatScopes("Are any bullmq worker queues failing?", false);
  const adminScopes = detectChatScopes("Are any bullmq worker queues failing?", true);
  assert.ok(!userScopes.includes("queues"));
  assert.ok(adminScopes.includes("queues"));
});

test("detectChatScopes includes orders and reports when asked", () => {
  const scopes = detectChatScopes("Show my recent limit orders and PnL report", false);
  assert.ok(scopes.includes("orders"));
  assert.ok(scopes.includes("reports"));
  assert.ok(scopes.includes("positions"));
});

test("extractPriceSymbolsFromQuestion and prices scope handle natural coin queries", () => {
  assert.deepEqual(
    extractPriceSymbolsFromQuestion("What is the current price of BTC, ethereum, and NEARUSDT?"),
    ["NEARUSDT", "BTCUSDT", "ETHUSDT"]
  );
  const scopes = detectChatScopes("So what is the current price of a BTC", false);
  assert.ok(scopes.includes("prices"));
});

test("buildNovaSystemPrompt toggles voice reply instructions cleanly", () => {
  const textPrompt = buildNovaSystemPrompt(false);
  const voicePrompt = buildNovaSystemPrompt(true);
  assert.match(textPrompt, /You are Nova/);
  assert.match(textPrompt, /read-only/i);
  assert.match(voicePrompt, /VOICE REPLY MODE IS ON/);
  assert.match(voicePrompt, /Do NOT use markdown/);
});

test("buildLocalFallbackReply summarizes diagnosis and positions accurately", () => {
  const snap: ChatSnapshot = {
    generatedAt: "2027-01-02T00:00:00.000Z",
    scopes: ["settings", "positions", "diagnosis"],
    diagnosis: {
      verdict: "Blocked by: Trading is PAUSED",
      blockers: [
        {
          code: "PAUSED",
          severity: "critical",
          title: "Trading is PAUSED",
          detail: "Kill-Switch is ON in user_settings.",
        },
      ],
    },
    positions: {
      openCount: 1,
      pendingCount: 0,
      closedCount: 3,
      canceledCount: 1,
      includedClosedPnl: 12.5,
      excludedClosedPnl: -4.2,
      active: [{ symbol: "BTCUSDT", market: "SPOT", side: "LONG", status: "open" }],
      recentClosed: [],
    },
  };

  const textReply = buildLocalFallbackReply("Why no entries?", snap, false, "Google AI API error (400): bad request");
  assert.match(textReply, /Trading is PAUSED/);
  assert.match(textReply, /\$12\.50/);
  assert.match(textReply, /Google AI API error \(400\)/);
  assert.ok(!textReply.includes("_("));

  const voiceReply = buildLocalFallbackReply("Show my open positions", snap, true);
  assert.match(voiceReply, /1 open and 0 pending/);
  assert.ok(!voiceReply.includes("**"));
});

test("formatSnapshotForPrompt truncates oversized snapshots cleanly", () => {
  const snap: ChatSnapshot = {
    generatedAt: "2027-01-02T00:00:00.000Z",
    scopes: ["decisions"],
    decisions: Array.from({ length: 30 }, (_, i) => ({
      symbol: "BTCUSDT",
      agent: "super",
      reasoning: "x".repeat(600) + i,
    })),
  };
  const formatted = formatSnapshotForPrompt(snap, 3000);
  assert.ok(formatted.length <= 3020);
});

test("stripMarkdownForSpeech removes markdown tokens for TTS", () => {
  const cleaned = stripMarkdownForSpeech("**Nova**: Check `BTCUSDT`\n- Open: 1\n_Done_");
  assert.equal(cleaned, "Nova: Check BTCUSDT Open: 1 Done");
});
