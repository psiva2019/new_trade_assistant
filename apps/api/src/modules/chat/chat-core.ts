export const ASSISTANT_NAME = "Nova";
export const ASSISTANT_TITLE = "Ask Nova";

export type ChatScope =
  | "settings"
  | "positions"
  | "prices"
  | "orders"
  | "decisions"
  | "notifications"
  | "events"
  | "reports"
  | "diagnosis"
  | "queues";

export const ALL_QUICK_PROMPTS = [
  "What is the current price of BTC and ETH?",
  "Why no entries in the last 10 hours?",
  "Show my open and pending positions",
  "Summarize my recent PnL and closed trades",
  "Any recent alerts, errors, or SL hits?",
  "What did the AI agents decide recently?",
];

const COIN_NAME_MAP: Record<string, string> = {
  bitcoin: "BTCUSDT",
  btc: "BTCUSDT",
  ethereum: "ETHUSDT",
  eth: "ETHUSDT",
  ether: "ETHUSDT",
  solana: "SOLUSDT",
  sol: "SOLUSDT",
  bnb: "BNBUSDT",
  binancecoin: "BNBUSDT",
  ripple: "XRPUSDT",
  xrp: "XRPUSDT",
  cardano: "ADAUSDT",
  ada: "ADAUSDT",
  dogecoin: "DOGEUSDT",
  doge: "DOGEUSDT",
  chainlink: "LINKUSDT",
  link: "LINKUSDT",
  avalanche: "AVAXUSDT",
  avax: "AVAXUSDT",
  litecoin: "LTCUSDT",
  ltc: "LTCUSDT",
  near: "NEARUSDT",
  zcash: "ZECUSDT",
  zec: "ZECUSDT",
  sui: "SUIUSDT",
  pepe: "PEPEUSDT",
  uni: "UNIUSDT",
  uniswap: "UNIUSDT",
  atom: "ATOMUSDT",
  trx: "TRXUSDT",
  tron: "TRXUSDT",
  ton: "TONUSDT",
  dot: "DOTUSDT",
  polkadot: "DOTUSDT",
};

/**
 * Extract USDT trading pairs mentioned in a natural-language chat question.
 */
export function extractPriceSymbolsFromQuestion(question: string): string[] {
  const found = new Set<string>();
  const upper = question.toUpperCase();

  // Explicit pairs like BTCUSDT, NEARUSDT
  const pairMatches = upper.match(/\b[A-Z0-9]{2,10}USDT\b/g) ?? [];
  for (const p of pairMatches) found.add(p);

  // Known coin names/tickers
  const tokens = question.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  for (const t of tokens) {
    const mapped = COIN_NAME_MAP[t];
    if (mapped) found.add(mapped);
  }

  return Array.from(found).slice(0, 8);
}

/**
 * Determine which DB tables / diagnostic snapshots are most relevant to the user's question.
 * Always includes core trading status ("settings", "positions") so Nova stays grounded.
 */
export function detectChatScopes(question: string, isAdmin = false): ChatScope[] {
  const q = question.toLowerCase();
  const scopes = new Set<ChatScope>(["settings", "positions"]);

  if (
    /\b(price|prices|ticker|quote|current|worth|rate|trading at|how much|live|mark|btc|bitcoin|eth|ethereum|sol|solana|bnb|xrp|doge|ada|near|zec|avax|link|pnl|unrealized|position|open)\b/.test(
      q
    ) ||
    extractPriceSymbolsFromQuestion(question).length > 0
  ) {
    scopes.add("prices");
  }

  if (/\b(no entr|why|stop|pause|block|not trad|stuck|reason|diagnos|miss|skip|10\s*h|12\s*h|today|hour|idle)\b/.test(q)) {
    scopes.add("diagnosis");
    scopes.add("decisions");
    scopes.add("notifications");
    scopes.add("events");
    if (isAdmin) scopes.add("queues");
  }

  if (/\b(order|limit|fill|cancel|pending|entry|buy|sell|price)\b/.test(q)) {
    scopes.add("orders");
  }

  if (/\b(decision|trace|agent|ta|super|scanner|sentiment|confidence|hold|vote|prompt|token|cost|model|latency|run)\b/.test(q)) {
    scopes.add("decisions");
  }

  if (/\b(alert|notif|error|warn|fail|kill|drawdown|sl\b|stop ?loss|tp\b|take ?profit|hit|log)\b/.test(q)) {
    scopes.add("notifications");
    scopes.add("diagnosis");
  }

  if (/\b(event|fomc|cpi|news|guard|macro|fed|monitor|calendar|high.?impact)\b/.test(q)) {
    scopes.add("events");
  }

  if (/\b(report|pnl|profit|loss|balance|summary|recap|history|closed|win|lose|performance)\b/.test(q)) {
    scopes.add("reports");
    scopes.add("positions");
  }

  if (isAdmin && /\b(queue|worker|bull|redis|job|system|health|server|db|database|memory|uptime|log)\b/.test(q)) {
    scopes.add("queues");
    scopes.add("diagnosis");
  }

  // Broad questions ("status", "overview", "how is it going", "check everything")
  if (scopes.size <= 2 && /\b(status|overview|check|everything|all|going|happening|update|summary|hi|hello|hey|help)\b/.test(q)) {
    scopes.add("diagnosis");
    scopes.add("decisions");
    scopes.add("notifications");
    scopes.add("events");
    scopes.add("prices");
  }

  return Array.from(scopes);
}

export interface LivePriceQuote {
  symbol: string;
  price: number;
  changePct24h?: number;
  high24h?: number;
  low24h?: number;
  source: "binance-mainnet" | "binance-testnet";
}

export interface ChatSnapshot {
  generatedAt: string;
  userEmail?: string;
  isAdmin?: boolean;
  scopes: ChatScope[];
  settings?: Record<string, unknown> | null;
  prices?: {
    fetchedAt: string;
    quotes: LivePriceQuote[];
  };
  diagnosis?: {
    verdict: string;
    blockers: { code: string; severity: string; title: string; detail: string }[];
  } | null;
  positions?: {
    openCount: number;
    pendingCount: number;
    closedCount: number;
    canceledCount: number;
    includedClosedPnl: number;
    excludedClosedPnl: number;
    active: Record<string, unknown>[];
    recentClosed: Record<string, unknown>[];
  };
  orders?: Record<string, unknown>[];
  decisions?: Record<string, unknown>[];
  notifications?: Record<string, unknown>[];
  events?: {
    activeGuardEvent: Record<string, unknown> | null;
    upcoming: Record<string, unknown>[];
    recentRuns: Record<string, unknown>[];
  };
  reports?: Record<string, unknown>[];
  queues?: {
    name: string;
    ok: boolean;
    counts: Record<string, number>;
    error?: string;
  }[];
}

export function buildNovaSystemPrompt(voiceReply = false): string {
  const voiceRules = voiceReply
    ? [
        "VOICE REPLY MODE IS ON:",
        "- Reply in 2 to 4 short, natural spoken sentences.",
        "- Do NOT use markdown formatting (no asterisks, hashtags, bullet dashes, backticks, or tables).",
        "- Spell out key numbers cleanly so text-to-speech sounds natural.",
      ].join("\n")
    : [
        "Formatting:",
        "- Be concise and mobile-friendly: short summary sentence followed by brief bullet points when listing items.",
        "- Use exact symbols, numbers, timestamps, and statuses from the live snapshot.",
      ].join("\n");

  return [
    `You are ${ASSISTANT_NAME}, the built-in voice and text assistant for Binance Multi-Agent Trade Assistant.`,
    "Your job is to inspect the live database tables, decision traces, alerts, settings, events, and diagnostics provided below and answer the user's question accurately.",
    "",
    "Strict rules:",
    "- Base EVERY claim strictly on the LIVE DATA SNAPSHOT below. Never invent prices, trades, balances, or errors.",
    "- If the snapshot lacks a detail the user asked for, say so clearly and tell them what you checked.",
    "- Never reveal, request, or guess API keys, secrets, or tokens.",
    "- You are read-only: you cannot place/cancel orders or change settings yourself; tell the user where in the app to tap if action is needed.",
    "- Remember key app rules when explaining behavior: all new entries use 1h S/R-checked LIMIT orders; Futures use ISOLATED margin; closed trades marked exclude_from_pnl=true are excluded from Final PnL but kept as SL learnings; Drawdown Kill % auto-pauses trading when 24h loss hits the threshold.",
    "",
    voiceRules,
  ].join("\n");
}

export function formatSnapshotForPrompt(snapshot: ChatSnapshot, maxChars = 18000): string {
  const json = JSON.stringify(snapshot, null, 0);
  if (json.length <= maxChars) return json;
  // Trim secondary arrays gracefully if a user has huge reasoning strings
  const compact: ChatSnapshot = {
    ...snapshot,
    decisions: snapshot.decisions?.slice(0, 12).map((d) => ({
      ...d,
      reasoning: typeof d.reasoning === "string" ? d.reasoning.slice(0, 200) : d.reasoning,
    })),
    notifications: snapshot.notifications?.slice(0, 10),
    orders: snapshot.orders?.slice(0, 10),
  };
  const compactJson = JSON.stringify(compact, null, 0);
  return compactJson.length <= maxChars ? compactJson : compactJson.slice(0, maxChars) + "...(truncated)";
}

/**
 * Deterministic fallback reply built directly from the live DB snapshot when no AI key is
 * configured or the AI provider is temporarily unavailable.
 */
export function buildLocalFallbackReply(
  question: string,
  snapshot: ChatSnapshot,
  voiceReply = false,
  reason?: string
): string {
  const lines: string[] = [];
  const q = question.toLowerCase();

  if (snapshot.prices && snapshot.prices.quotes.length > 0 && /\b(price|ticker|quote|current|worth|rate|trading at|how much|live|btc|eth|sol|bnb|xrp|doge|near)\b/.test(q)) {
    const formatted = snapshot.prices.quotes
      .slice(0, 5)
      .map((qt) => {
        const chg = typeof qt.changePct24h === "number" ? ` (${qt.changePct24h >= 0 ? "+" : ""}${qt.changePct24h.toFixed(2)}% 24h)` : "";
        return `${qt.symbol}: $${qt.price}${chg}`;
      })
      .join(voiceReply ? ", " : "\n- ");
    lines.push(voiceReply ? `Live prices: ${formatted}.` : `Live prices:\n- ${formatted}`);
  }

  if (snapshot.diagnosis) {
    lines.push(`Diagnosis: ${snapshot.diagnosis.verdict}`);
    const topBlockers = snapshot.diagnosis.blockers.slice(0, 3);
    for (const b of topBlockers) {
      lines.push(voiceReply ? `${b.title}. ${b.detail}` : `- ${b.title}: ${b.detail}`);
    }
  }

  if (snapshot.positions) {
    const p = snapshot.positions;
    lines.push(
      voiceReply
        ? `You currently have ${p.openCount} open and ${p.pendingCount} pending positions, and ${p.closedCount} closed trades.`
        : `- Positions: ${p.openCount} open, ${p.pendingCount} pending, ${p.closedCount} closed, ${p.canceledCount} canceled (Final PnL from included closed trades: $${p.includedClosedPnl.toFixed(2)}).`
    );
    if (p.active.length > 0 && /\b(position|open|pending|active|trade)\b/.test(q)) {
      const sample = p.active.slice(0, 4).map((pos) => {
        const sym = String(pos.symbol ?? "");
        const side = String(pos.side ?? "");
        const status = String(pos.status ?? "");
        const mkt = String(pos.market ?? "");
        return `${sym} ${mkt} ${side} (${status})`;
      });
      lines.push(voiceReply ? `Active items: ${sample.join(", ")}.` : `- Active: ${sample.join(", ")}`);
    }
  }

  if (snapshot.events?.activeGuardEvent) {
    const title = String(snapshot.events.activeGuardEvent.title ?? "Active event");
    lines.push(
      voiceReply
        ? `Event Guard is currently active for ${title}.`
        : `- Event Guard: ACTIVE for "${title}".`
    );
  }

  if (snapshot.notifications && snapshot.notifications.length > 0 && /\b(alert|notif|error|sl|kill|fail|warn)\b/.test(q)) {
    const latest = snapshot.notifications[0];
    lines.push(
      voiceReply
        ? `Latest alert is ${String(latest.title ?? "")}.`
        : `- Latest alert: ${String(latest.title ?? "")} — ${String(latest.body ?? "").slice(0, 120)}`
    );
  }

  if (snapshot.decisions && snapshot.decisions.length > 0 && lines.length < 4) {
    const latest = snapshot.decisions[0];
    lines.push(
      voiceReply
        ? `Most recent agent trace was ${String(latest.agent ?? "")} on ${String(latest.symbol ?? "")} returning ${String(latest.side ?? "")}.`
        : `- Latest trace: ${String(latest.agent ?? "")} · ${String(latest.symbol ?? "")} · ${String(latest.side ?? "")} (executed: ${String(latest.executed ?? false)})`
    );
  }

  if (lines.length === 0) {
    return `${ASSISTANT_NAME} checked your live data (${snapshot.scopes.join(", ")}), and no active blockers or alerts were found.`;
  }

  const safeReason = reason ? reason.replace(/\s+/g, " ").trim().slice(0, 140) : "";
  const body = voiceReply ? lines.join(" ") : lines.join("\n");
  if (voiceReply) {
    return `${body} Note: using live database summary because the AI reply failed.`;
  }
  return safeReason
    ? `${body}\n\nNote: Live DB summary shown because AI call failed: ${safeReason}`
    : `${body}\n\nNote: Live DB summary shown because the AI model was unavailable or not configured.`;
}

/**
 * Strip markdown formatting for clean speech synthesis playback on mobile/desktop.
 */
export function stripMarkdownForSpeech(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/_([^_]+)_/g, "$1")
    .replace(/^#+\s+/gm, "")
    .replace(/^[-*•]\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}
