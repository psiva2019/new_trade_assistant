import { FastifyInstance } from "fastify";
import { BinanceClient } from "../../binance/client";
import { authenticate } from "../../middleware/auth";
import { loadAgentContext } from "../../agents/context";

const DEFAULT_USDT_SYMBOLS = [
  "BTCUSDT",
  "ETHUSDT",
  "SOLUSDT",
  "BNBUSDT",
  "XRPUSDT",
  "ADAUSDT",
  "DOGEUSDT",
  "AVAXUSDT",
  "DOTUSDT",
  "LINKUSDT",
  "LTCUSDT",
  "TRXUSDT",
  "SHIBUSDT",
  "UNIUSDT",
  "ATOMUSDT",
  "NEARUSDT",
  "SUIUSDT",
  "APTUSDT",
];

const symbolsCache = new Map<string, { at: number; symbols: string[] }>();
const SYMBOLS_TTL_MS = 10 * 60 * 1000;

function sortUsdtSymbols(symbols: string[]): string[] {
  const priority = new Map(DEFAULT_USDT_SYMBOLS.map((s, i) => [s, i]));
  return [...new Set(symbols)].sort((a, b) => {
    const pa = priority.has(a) ? priority.get(a)! : 9999;
    const pb = priority.has(b) ? priority.get(b)! : 9999;
    if (pa !== pb) return pa - pb;
    return a.localeCompare(b);
  });
}

function modeFromQuery(query: unknown): { testnet: boolean; label: "testnet" | "live" } {
  const mode = (query as { mode?: string } | undefined)?.mode?.toLowerCase();
  const testnet = mode !== "live";
  return { testnet, label: testnet ? "testnet" : "live" };
}

const balanceCache = new Map<string, { at: number; payload: any }>();
const BALANCE_TTL_MS = 10_000;

function formatWalletError(err: any): string {
  const msg = String(err?.message ?? "unavailable");
  if (/invalid api-key|permissions|-2015/i.test(msg)) {
    return "API key lacks access or is invalid for this wallet";
  }
  return msg.slice(0, 120);
}

export function binanceRoutes(app: FastifyInstance, prefix = "") {
  // Authenticated: live USDT balances for Spot, USD-M Futures, and Total (cached 10s per user)
  app.get(
    `${prefix}/binance/balances`,
    { preHandler: [authenticate] },
    async (request, reply) => {
      const userId = (request.user as { sub: string }).sub;
      const force = (request.query as { force?: string } | undefined)?.force === "1";
      const cached = balanceCache.get(userId);
      if (!force && cached && Date.now() - cached.at < BALANCE_TTL_MS) {
        return reply.send(cached.payload);
      }

      let ctx;
      try {
        ctx = await loadAgentContext(userId);
      } catch (err: any) {
        return reply.status(400).send({
          ok: false,
          error: err?.message ?? "Settings not configured",
        });
      }

      const [spotRes, futuresRes] = await Promise.allSettled([
        ctx.binance.account(),
        ctx.binance.futuresBalance(),
      ]);

      let spot: { available: number; locked: number; total: number } | null = null;
      let spotError: string | null = null;
      if (spotRes.status === "fulfilled") {
        const balances: any[] = spotRes.value?.balances || [];
        const usdt = balances.find((b) => b.asset === "USDT");
        const available = Number(usdt?.free ?? 0);
        const locked = Number(usdt?.locked ?? 0);
        spot = {
          available: Number.isFinite(available) ? available : 0,
          locked: Number.isFinite(locked) ? locked : 0,
          total: (Number.isFinite(available) ? available : 0) + (Number.isFinite(locked) ? locked : 0),
        };
      } else {
        spotError = formatWalletError(spotRes.reason);
      }

      let futures: {
        available: number;
        walletBalance: number;
        unrealizedPnl: number;
        total: number;
      } | null = null;
      let futuresError: string | null = null;
      if (futuresRes.status === "fulfilled") {
        const items: any[] = Array.isArray(futuresRes.value) ? futuresRes.value : [];
        const usdt = items.find((b) => b.asset === "USDT");
        const available = Number(usdt?.availableBalance ?? 0);
        const walletBalance = Number(usdt?.balance ?? 0);
        const unrealizedPnl = Number(usdt?.crossUnPnl ?? 0);
        const safeAvail = Number.isFinite(available) ? available : 0;
        const safeWallet = Number.isFinite(walletBalance) ? walletBalance : 0;
        const safePnl = Number.isFinite(unrealizedPnl) ? unrealizedPnl : 0;
        futures = {
          available: safeAvail,
          walletBalance: safeWallet,
          unrealizedPnl: safePnl,
          total: safeWallet + safePnl,
        };
      } else {
        futuresError = formatWalletError(futuresRes.reason);
      }

      const hasAny = spot !== null || futures !== null;
      const payload = {
        ok: hasAny,
        testnet: ctx.testnet,
        binanceMode: ctx.binanceMode,
        asset: "USDT",
        spot,
        spotError,
        futures,
        futuresError,
        totalAvailable: hasAny ? (spot?.available ?? 0) + (futures?.available ?? 0) : null,
        totalBalance: hasAny ? (spot?.total ?? 0) + (futures?.total ?? 0) : null,
        updatedAt: new Date().toISOString(),
      };

      balanceCache.set(userId, { at: Date.now(), payload });
      return reply.send(payload);
    }
  );
  // Public: list active USDT trading pairs (cached 10m, falls back to major pairs)
  app.get(`${prefix}/binance/symbols`, async (request, reply) => {
    const { testnet, label } = modeFromQuery(request.query);
    const cached = symbolsCache.get(label);
    if (cached && Date.now() - cached.at < SYMBOLS_TTL_MS) {
      return reply.send({ ok: true, mode: label, source: "cache", symbols: cached.symbols });
    }
    const client = BinanceClient.fromEnv(testnet);
    try {
      const info = (await client.exchangeInfo()) as any;
      const list = (Array.isArray(info?.symbols) ? info.symbols : [])
        .filter(
          (s: any) =>
            s?.status === "TRADING" &&
            s?.quoteAsset === "USDT" &&
            s?.isSpotTradingAllowed !== false &&
            typeof s?.symbol === "string"
        )
        .map((s: any) => s.symbol as string);
      const symbols = list.length > 0 ? sortUsdtSymbols(list) : DEFAULT_USDT_SYMBOLS;
      symbolsCache.set(label, { at: Date.now(), symbols });
      return reply.send({ ok: true, mode: label, source: "binance", symbols });
    } catch {
      return reply.send({ ok: true, mode: label, source: "fallback", symbols: DEFAULT_USDT_SYMBOLS });
    }
  });

  // Public: connectivity check + server time
  app.get(`${prefix}/binance/ping`, async (request, reply) => {
    const { testnet, label } = modeFromQuery(request.query);
    const client = BinanceClient.fromEnv(testnet);
    try {
      const time = await client.serverTime();
      return reply.send({ ok: true, mode: label, serverTime: time.serverTime, testnet });
    } catch (err: any) {
      return reply.status(502).send({ ok: false, mode: label, error: err.message });
    }
  });

  // Public: market data (no credentials needed)
  app.get(`${prefix}/binance/klines/:symbol`, async (request, reply) => {
    const { symbol } = request.params as { symbol: string };
    const { testnet, label } = modeFromQuery(request.query);
    const q = request.query as { interval?: string; limit?: string };
    const client = BinanceClient.fromEnv(testnet);
    try {
      const raw = await client.klines(symbol.toUpperCase(), q.interval || "1h", Number(q.limit) || 10);
      const klines = raw.map((k) => ({
        openTime: k[0],
        open: k[1],
        high: k[2],
        low: k[3],
        close: k[4],
        volume: k[5],
        closeTime: k[6],
      }));
      return reply.send({ ok: true, mode: label, symbol: symbol.toUpperCase(), klines });
    } catch (err: any) {
      return reply.status(502).send({ ok: false, mode: label, error: err.message });
    }
  });

  // Authenticated: account info (balances etc.)
  app.get(
    `${prefix}/binance/account`,
    { preHandler: [authenticate] },
    async (request, reply) => {
      const { testnet, label } = modeFromQuery(request.query);
      const client = BinanceClient.fromEnv(testnet);
      try {
        const acc = await client.account();
        const balances = (acc.balances || [])
          .filter((b: any) => Number(b.free) > 0 || Number(b.locked) > 0)
          .map((b: any) => ({ asset: b.asset, free: b.free, locked: b.locked }));
        return reply.send({
          ok: true,
          mode: label,
          accountType: acc.accountType,
          canTrade: acc.canTrade,
          canWithdraw: acc.canWithdraw,
          balances,
        });
      } catch (err: any) {
        return reply.status(502).send({ ok: false, mode: label, error: err.message });
      }
    }
  );
}
