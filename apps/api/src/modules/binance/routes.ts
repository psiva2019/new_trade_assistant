import { FastifyInstance } from "fastify";
import { BinanceClient } from "../../binance/client";
import { authenticate } from "../../middleware/auth";
import { loadAgentContext } from "../../agents/context";
import { query } from "../../db/client";
import { isFuturesIncomeExcluded, type ExcludedPositionWindow } from "./pnl-filter";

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
const pnlCache = new Map<string, { at: number; payload: any }>();
const PNL_TTL_MS = 10_000;

export function clearUserPnlCache(userId: string) {
  pnlCache.delete(userId);
}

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

      const [spotRes, futuresRes, futRiskRes] = await Promise.allSettled([
        ctx.binance.account(),
        ctx.binance.futuresBalance(),
        ctx.binance.futuresPositionRisk(),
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
        let unrealizedPnl = Number(usdt?.crossUnPnl ?? 0);
        if (futRiskRes.status === "fulfilled" && Array.isArray(futRiskRes.value)) {
          const totalUnPnl = futRiskRes.value.reduce(
            (acc, r) => acc + Number(r?.unRealizedProfit ?? 0),
            0
          );
          if (Number.isFinite(totalUnPnl)) unrealizedPnl = totalUnPnl;
        }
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

  // Authenticated: authoritative live Binance PnL (unrealized + realized + fees/funding, cached 10s)
  app.get(
    `${prefix}/binance/pnl`,
    { preHandler: [authenticate] },
    async (request, reply) => {
      const userId = (request.user as { sub: string }).sub;
      const force = (request.query as { force?: string } | undefined)?.force === "1";
      const cached = pnlCache.get(userId);
      if (!force && cached && Date.now() - cached.at < PNL_TTL_MS) {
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

      const now = Date.now();
      const ms24h = 24 * 60 * 60 * 1000;
      const ms7d = 7 * ms24h;
      const ms30d = 30 * ms24h;
      const since30d = now - ms30d;

      const dbPositions = (await query(
        `SELECT id, market, symbol, side, entry_price, exit_price, quantity, leverage, status, pnl, exclude_from_pnl, opened_at, closed_at
         FROM positions WHERE user_id = $1 ORDER BY opened_at DESC LIMIT 500`,
        [userId]
      )) as any[];
      const baselineRows = (await query(
        `SELECT pnl_baseline_at FROM user_settings WHERE user_id = $1 LIMIT 1`,
        [userId]
      )) as any[];
      const pnlBaselineIso: string | null = baselineRows[0]?.pnl_baseline_at
        ? new Date(baselineRows[0].pnl_baseline_at).toISOString()
        : null;
      const baselineMs: number | null = pnlBaselineIso ? new Date(pnlBaselineIso).getTime() : null;

      const openSpotDb = dbPositions.filter(
        (p) => p.status === "open" && (p.market ?? "SPOT") === "SPOT"
      );
      const closedSpotDb = dbPositions.filter(
        (p) => p.status === "closed" && (p.market ?? "SPOT") === "SPOT"
      );
      const closedFuturesDb = dbPositions.filter(
        (p) => p.status === "closed" && p.market === "FUTURES"
      );
      const excludedWindows: ExcludedPositionWindow[] = dbPositions
        .filter((p) => p.status === "closed" && Boolean(p.exclude_from_pnl))
        .map((p) => ({
          symbol: String(p.symbol),
          market: String(p.market ?? "SPOT"),
          openedMs: new Date(p.opened_at).getTime(),
          closedMs: p.closed_at ? new Date(p.closed_at).getTime() : 0,
          pnl: Number(p.pnl ?? 0),
        }));
      const excludedLossTotal = dbPositions
        .filter((p) => p.status === "closed" && Boolean(p.exclude_from_pnl))
        .reduce((acc, p) => acc + (Number.isFinite(Number(p.pnl)) ? Number(p.pnl) : 0), 0);

      const [spotTickersRes, futRiskRes, futIncomeRes] = await Promise.allSettled([
        openSpotDb.length > 0 ? ctx.binance.spotTickerPrice() : Promise.resolve([]),
        ctx.binance.futuresPositionRisk(),
        ctx.binance.futuresIncome({ startTime: since30d, limit: 1000 }),
      ]);

      // --- 1. Live open positions & unrealized PnL ---
      const openPositions: Array<{
        market: "SPOT" | "FUTURES";
        symbol: string;
        side: "LONG" | "SHORT";
        quantity: number;
        entryPrice: number;
        markPrice: number;
        unrealizedPnl: number;
        unrealizedPct: number;
        leverage: number;
        marginType?: string;
        liquidationPrice?: number | null;
      }> = [];

      let spotUnrealizedPnl: number | null = openSpotDb.length === 0 ? 0 : null;
      let spotError: string | null = null;
      if (openSpotDb.length > 0) {
        if (spotTickersRes.status === "fulfilled" && Array.isArray(spotTickersRes.value)) {
          const priceMap = new Map<string, number>();
          for (const item of spotTickersRes.value) {
            const pr = Number(item?.price);
            if (item?.symbol && Number.isFinite(pr) && pr > 0) priceMap.set(String(item.symbol), pr);
          }
          let sum = 0;
          for (const p of openSpotDb) {
            const entry = Number(p.entry_price);
            const qty = Number(p.quantity);
            const mark = priceMap.get(String(p.symbol)) ?? entry;
            const uPnl = (mark - entry) * qty;
            const uPct = entry > 0 ? ((mark - entry) / entry) * 100 : 0;
            sum += uPnl;
            openPositions.push({
              market: "SPOT",
              symbol: String(p.symbol),
              side: "LONG",
              quantity: qty,
              entryPrice: entry,
              markPrice: mark,
              unrealizedPnl: uPnl,
              unrealizedPct: uPct,
              leverage: 1,
            });
          }
          spotUnrealizedPnl = sum;
        } else if (spotTickersRes.status === "rejected") {
          spotError = formatWalletError(spotTickersRes.reason);
        }
      }

      let futuresUnrealizedPnl: number | null = null;
      let futuresError: string | null = null;
      if (futRiskRes.status === "fulfilled" && Array.isArray(futRiskRes.value)) {
        let sum = 0;
        for (const r of futRiskRes.value) {
          const amt = Number(r?.positionAmt ?? 0);
          if (!Number.isFinite(amt) || Math.abs(amt) === 0) continue;
          const entry = Number(r?.entryPrice ?? 0);
          const mark = Number(r?.markPrice ?? entry);
          const uPnl = Number(r?.unRealizedProfit ?? 0);
          const lev = Math.max(1, Number(r?.leverage ?? 1));
          const liq = Number(r?.liquidationPrice ?? 0);
          const notional = entry * Math.abs(amt);
          const margin = lev > 0 ? notional / lev : notional;
          const uPct = margin > 0 ? (uPnl / margin) * 100 : 0;
          if (Number.isFinite(uPnl)) sum += uPnl;
          openPositions.push({
            market: "FUTURES",
            symbol: String(r.symbol),
            side: amt >= 0 ? "LONG" : "SHORT",
            quantity: Math.abs(amt),
            entryPrice: entry,
            markPrice: mark,
            unrealizedPnl: Number.isFinite(uPnl) ? uPnl : 0,
            unrealizedPct: Number.isFinite(uPct) ? uPct : 0,
            leverage: lev,
            marginType: r?.marginType ? String(r.marginType) : undefined,
            liquidationPrice: Number.isFinite(liq) && liq > 0 ? liq : null,
          });
        }
        futuresUnrealizedPnl = sum;
      } else if (futRiskRes.status === "rejected") {
        futuresError = formatWalletError(futRiskRes.reason);
      }

      // --- 2. Futures realized PnL, commissions, and funding directly from Binance /fapi/v1/income ---
      let futRealized24h = 0;
      let futRealized7d = 0;
      let futRealized30d = 0;
      let futGrossRealized30d = 0;
      let futFees30d = 0;
      let futFunding30d = 0;
      let futTrades30d = 0;
      let usedBinanceFuturesIncome = false;

      if (futIncomeRes.status === "fulfilled" && Array.isArray(futIncomeRes.value)) {
        usedBinanceFuturesIncome = true;
        for (const item of futIncomeRes.value) {
          const asset = String(item?.asset ?? "").toUpperCase();
          if (asset && asset !== "USDT") continue;
          const type = String(item?.incomeType ?? "");
          if (type !== "REALIZED_PNL" && type !== "COMMISSION" && type !== "FUNDING_FEE") continue;
          if (isFuturesIncomeExcluded(item, baselineMs, excludedWindows)) continue;
          const amt = Number(item?.income ?? 0);
          const t = Number(item?.time ?? 0);
          if (!Number.isFinite(amt)) continue;
          if (t >= now - ms30d) {
            futRealized30d += amt;
            if (type === "REALIZED_PNL") {
              futGrossRealized30d += amt;
              futTrades30d += 1;
            } else if (type === "COMMISSION") {
              futFees30d += amt;
            } else if (type === "FUNDING_FEE") {
              futFunding30d += amt;
            }
          }
          if (t >= now - ms7d) futRealized7d += amt;
          if (t >= now - ms24h) futRealized24h += amt;
        }
      } else {
        if (futIncomeRes.status === "rejected" && !futuresError) {
          futuresError = formatWalletError(futIncomeRes.reason);
        }
        // Fallback to DB closed Futures positions
        for (const p of closedFuturesDb) {
          if (p.exclude_from_pnl) continue;
          const pnl = Number(p.pnl ?? 0);
          const t = p.closed_at ? new Date(p.closed_at).getTime() : 0;
          if (baselineMs !== null && t > 0 && t < baselineMs) continue;
          if (!Number.isFinite(pnl)) continue;
          if (t >= now - ms30d) {
            futRealized30d += pnl;
            futGrossRealized30d += pnl;
            futTrades30d += 1;
          }
          if (t >= now - ms7d) futRealized7d += pnl;
          if (t >= now - ms24h) futRealized24h += pnl;
        }
      }

      // --- 3. Spot realized PnL from Binance myTrades (for closed DB Spot symbols), fallback to DB pnl ---
      let spotRealized24h = 0;
      let spotRealized7d = 0;
      let spotRealized30d = 0;
      let spotRealizedAll = 0;
      let spotFees30d = 0;
      let usedBinanceSpotTrades = false;

      const eligibleClosedSpot = closedSpotDb.filter((p) => {
        if (p.exclude_from_pnl) return false;
        const closedMs = p.closed_at ? new Date(p.closed_at).getTime() : 0;
        if (baselineMs !== null && closedMs > 0 && closedMs < baselineMs) return false;
        return true;
      });

      if (eligibleClosedSpot.length > 0) {
        const recentClosedSpot = eligibleClosedSpot.filter((p) => {
          const closedMs = p.closed_at ? new Date(p.closed_at).getTime() : 0;
          return closedMs >= since30d;
        });
        const earliestBySymbol = new Map<string, number>();
        for (const p of recentClosedSpot) {
          const sym = String(p.symbol);
          const openedMs = Math.max(0, new Date(p.opened_at).getTime() - 60_000);
          const prev = earliestBySymbol.get(sym);
          if (prev === undefined || openedMs < prev) earliestBySymbol.set(sym, openedMs);
        }

        const tradesBySymbol = new Map<string, any[]>();
        if (earliestBySymbol.size > 0) {
          const entries = Array.from(earliestBySymbol.entries());
          const results = await Promise.allSettled(
            entries.map(([sym, startTime]) => ctx.binance.spotMyTrades(sym, 100, startTime))
          );
          results.forEach((res, idx) => {
            if (res.status === "fulfilled" && Array.isArray(res.value)) {
              tradesBySymbol.set(entries[idx][0], res.value);
              usedBinanceSpotTrades = true;
            }
          });
        }

        for (const p of eligibleClosedSpot) {
          const sym = String(p.symbol);
          const openedMs = new Date(p.opened_at).getTime();
          const closedMs = p.closed_at ? new Date(p.closed_at).getTime() : 0;
          let posPnl = Number(p.pnl ?? 0);
          let posFee = 0;

          const symTrades = tradesBySymbol.get(sym);
          if (symTrades && closedMs > 0) {
            const windowTrades = symTrades.filter((t) => {
              const tt = Number(t?.time ?? 0);
              return tt >= openedMs - 60_000 && tt <= closedMs + 60_000;
            });
            let buyQty = 0;
            let buyQuote = 0;
            let sellQty = 0;
            let sellQuote = 0;
            let feesUsdt = 0;
            for (const t of windowTrades) {
              const q = Number(t?.qty ?? 0);
              const quote = Number(t?.quoteQty ?? q * Number(t?.price ?? 0));
              if (t?.isBuyer) {
                buyQty += q;
                buyQuote += quote;
              } else {
                sellQty += q;
                sellQuote += quote;
              }
              if (String(t?.commissionAsset ?? "").toUpperCase() === "USDT") {
                const fee = Number(t?.commission ?? 0);
                if (Number.isFinite(fee)) feesUsdt += fee;
              }
            }
            if (buyQty > 0 && sellQty > 0) {
              const matchedQty = Math.min(buyQty, sellQty);
              const net =
                sellQuote * (matchedQty / sellQty) -
                buyQuote * (matchedQty / buyQty) -
                feesUsdt;
              if (Number.isFinite(net)) {
                posPnl = net;
                posFee = -feesUsdt;
              }
            }
          }

          if (!Number.isFinite(posPnl)) posPnl = 0;
          spotRealizedAll += posPnl;
          if (closedMs >= now - ms30d) {
            spotRealized30d += posPnl;
            spotFees30d += posFee;
          }
          if (closedMs >= now - ms7d) spotRealized7d += posPnl;
          if (closedMs >= now - ms24h) spotRealized24h += posPnl;
        }
      }

      const unrealizedPnl = (spotUnrealizedPnl ?? 0) + (futuresUnrealizedPnl ?? 0);
      const realized24h = futRealized24h + spotRealized24h;
      const realized7d = futRealized7d + spotRealized7d;
      const realized30d = futRealized30d + spotRealized30d;
      const totalNet30d = realized30d + unrealizedPnl;
      const hasAnyBinance =
        usedBinanceFuturesIncome ||
        usedBinanceSpotTrades ||
        futuresUnrealizedPnl !== null ||
        (openSpotDb.length > 0 && spotUnrealizedPnl !== null);

      const source: "binance" | "binance+db" | "db" =
        usedBinanceFuturesIncome && (closedSpotDb.length === 0 || usedBinanceSpotTrades)
          ? "binance"
          : hasAnyBinance
            ? "binance+db"
            : "db";

      const payload = {
        ok: hasAnyBinance || dbPositions.length > 0,
        testnet: ctx.testnet,
        binanceMode: ctx.binanceMode,
        asset: "USDT",
        source,
        unrealizedPnl,
        spotUnrealizedPnl,
        futuresUnrealizedPnl,
        realized: {
          today24h: realized24h,
          days7: realized7d,
          days30: realized30d,
          spot: {
            today24h: spotRealized24h,
            days7: spotRealized7d,
            days30: spotRealized30d,
            allTime: spotRealizedAll,
            fees30d: spotFees30d,
            fromBinance: usedBinanceSpotTrades,
          },
          futures: {
            today24h: futRealized24h,
            days7: futRealized7d,
            days30: futRealized30d,
            grossRealized30d: futGrossRealized30d,
            fees30d: futFees30d,
            funding30d: futFunding30d,
            trades30d: futTrades30d,
            fromBinance: usedBinanceFuturesIncome,
          },
        },
        totalNetPnl: totalNet30d,
        excludedLossTotal,
        pnlBaselineAt: pnlBaselineIso,
        openPositions,
        spotError,
        futuresError,
        updatedAt: new Date().toISOString(),
      };

      pnlCache.set(userId, { at: Date.now(), payload });
      return reply.send(payload);
    }
  );

  // Authenticated: reset PnL baseline so past closed losses do not impact Final PnL going forward
  app.post(
    `${prefix}/binance/pnl/reset-baseline`,
    { preHandler: [authenticate] },
    async (request, reply) => {
      const userId = (request.user as { sub: string }).sub;
      const nowIso = new Date().toISOString();
      await query(
        `UPDATE user_settings SET pnl_baseline_at = $2, updated_at = NOW() WHERE user_id = $1`,
        [userId, nowIso]
      );
      clearUserPnlCache(userId);
      return reply.send({ ok: true, pnlBaselineAt: nowIso });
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
    const q = request.query as { interval?: string; limit?: string; market?: string };
    const market = q.market?.toUpperCase() === "FUTURES" ? "FUTURES" : "SPOT";
    const interval = q.interval || "1h";
    const limit = Math.min(Math.max(Number(q.limit) || 100, 10), 250);
    const client = BinanceClient.fromEnv(testnet);
    try {
      const sym = symbol.toUpperCase();
      const raw =
        market === "FUTURES"
          ? await client.futuresKlines(sym, interval, limit)
          : await client.klines(sym, interval, limit);
      const klines = raw.map((k) => ({
        openTime: k[0],
        open: k[1],
        high: k[2],
        low: k[3],
        close: k[4],
        volume: k[5],
        closeTime: k[6],
      }));
      return reply.send({ ok: true, mode: label, market, symbol: sym, interval, klines });
    } catch (err: any) {
      return reply.status(502).send({ ok: false, mode: label, market, error: err.message });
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
