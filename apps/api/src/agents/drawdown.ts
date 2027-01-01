import { query } from "../db/client";
import type { AgentContext } from "./context";
import { sendExpoPush } from "../lib/push";
import { isFuturesIncomeExcluded, type ExcludedPositionWindow } from "../modules/binance/pnl-filter";
import { evaluateDailyDrawdown, type DrawdownCheckResult } from "./drawdown-core";

export { evaluateDailyDrawdown, type DrawdownCheckResult };

/**
 * Checks 24h non-excluded realized + open unrealized loss against the user's Drawdown Kill %.
 * If exceeded, automatically enables `paused = true` in user_settings and sends a DRAWDOWN_KILL push alert.
 */
export async function checkAndEnforceDrawdownKill(
  userId: string,
  ctx: AgentContext
): Promise<DrawdownCheckResult> {
  const killPct = Number(ctx.risk?.dailyDrawdownKillPct ?? 0);
  if (!Number.isFinite(killPct) || killPct <= 0) {
    return evaluateDailyDrawdown({
      killPct: 0,
      walletBalanceUsdt: 0,
      realized24hUsdt: 0,
      unrealizedPnlUsdt: 0,
    });
  }

  try {
    const now = Date.now();
    const since24h = now - 24 * 60 * 60 * 1000;

    const [settingsRows, closedRows, openSpotRows] = await Promise.all([
      query(
        `SELECT pnl_baseline_at FROM user_settings WHERE user_id = $1 LIMIT 1`,
        [userId]
      ) as Promise<any[]>,
      query(
        `SELECT symbol, market, pnl, exclude_from_pnl, opened_at, closed_at
         FROM positions
         WHERE user_id = $1 AND status = 'closed' AND COALESCE(closed_at, opened_at) >= NOW() - INTERVAL '24 hours'`,
        [userId]
      ) as Promise<any[]>,
      query(
        `SELECT symbol, entry_price, quantity FROM positions WHERE user_id = $1 AND status = 'open' AND COALESCE(market, 'SPOT') = 'SPOT'`,
        [userId]
      ) as Promise<any[]>,
    ]);

    const baselineIso = settingsRows[0]?.pnl_baseline_at
      ? new Date(settingsRows[0].pnl_baseline_at).toISOString()
      : null;
    const baselineMs = baselineIso ? new Date(baselineIso).getTime() : null;

    const excludedWindows: ExcludedPositionWindow[] = closedRows
      .filter((p) => Boolean(p.exclude_from_pnl))
      .map((p) => ({
        symbol: String(p.symbol),
        market: String(p.market ?? "SPOT"),
        openedMs: new Date(p.opened_at).getTime(),
        closedMs: p.closed_at ? new Date(p.closed_at).getTime() : 0,
        pnl: Number(p.pnl ?? 0),
      }));

    // Query live Spot + Futures balances and 24h Futures income
    const [spotAccRes, futBalRes, futIncomeRes, futRiskRes, spotTickersRes] = await Promise.allSettled([
      ctx.binance.account(),
      ctx.binance.futuresBalance(),
      ctx.binance.futuresIncome({ startTime: since24h, limit: 500 }),
      ctx.binance.futuresPositionRisk(),
      openSpotRows.length > 0 ? ctx.binance.spotTickerPrice() : Promise.resolve([]),
    ]);

    let walletBalanceUsdt = 0;
    if (spotAccRes.status === "fulfilled") {
      const usdt = (spotAccRes.value?.balances ?? []).find((b: any) => b.asset === "USDT");
      walletBalanceUsdt += Number(usdt?.free ?? 0) + Number(usdt?.locked ?? 0);
    }
    if (futBalRes.status === "fulfilled" && Array.isArray(futBalRes.value)) {
      const usdt = futBalRes.value.find((b: any) => b.asset === "USDT");
      const bal = Number(usdt?.balance ?? 0);
      if (Number.isFinite(bal)) walletBalanceUsdt += bal;
    }

    if (walletBalanceUsdt <= 0) {
      // Do not falsely trip if wallets could not be fetched
      return evaluateDailyDrawdown({
        killPct,
        walletBalanceUsdt: 0,
        realized24hUsdt: 0,
        unrealizedPnlUsdt: 0,
      });
    }

    let unrealizedPnlUsdt = 0;
    if (futRiskRes.status === "fulfilled" && Array.isArray(futRiskRes.value)) {
      for (const r of futRiskRes.value) {
        const up = Number(r?.unRealizedProfit ?? 0);
        if (Math.abs(Number(r?.positionAmt ?? 0)) > 0 && Number.isFinite(up)) {
          unrealizedPnlUsdt += up;
        }
      }
    }
    if (openSpotRows.length > 0 && spotTickersRes.status === "fulfilled" && Array.isArray(spotTickersRes.value)) {
      const priceMap = new Map<string, number>();
      for (const item of spotTickersRes.value) {
        const pr = Number(item?.price);
        if (item?.symbol && Number.isFinite(pr) && pr > 0) priceMap.set(String(item.symbol), pr);
      }
      for (const p of openSpotRows) {
        const mp = priceMap.get(String(p.symbol));
        if (mp && Number.isFinite(mp)) {
          unrealizedPnlUsdt += (mp - Number(p.entry_price)) * Number(p.quantity);
        }
      }
    }

    let futRealized24h = 0;
    if (futIncomeRes.status === "fulfilled" && Array.isArray(futIncomeRes.value)) {
      for (const item of futIncomeRes.value) {
        const asset = String(item?.asset ?? "").toUpperCase();
        if (asset && asset !== "USDT") continue;
        const type = String(item?.incomeType ?? "");
        if (type !== "REALIZED_PNL" && type !== "COMMISSION" && type !== "FUNDING_FEE") continue;
        if (isFuturesIncomeExcluded(item, baselineMs, excludedWindows)) continue;
        const amt = Number(item?.income ?? 0);
        const t = Number(item?.time ?? 0);
        if (Number.isFinite(amt) && t >= since24h) futRealized24h += amt;
      }
    } else {
      for (const p of closedRows) {
        if (p.market !== "FUTURES" || p.exclude_from_pnl) continue;
        const closedMs = p.closed_at ? new Date(p.closed_at).getTime() : 0;
        if (baselineMs !== null && closedMs > 0 && closedMs < baselineMs) continue;
        const val = Number(p.pnl ?? 0);
        if (Number.isFinite(val)) futRealized24h += val;
      }
    }

    let spotRealized24h = 0;
    for (const p of closedRows) {
      if ((p.market ?? "SPOT") !== "SPOT" || p.exclude_from_pnl) continue;
      const closedMs = p.closed_at ? new Date(p.closed_at).getTime() : 0;
      if (baselineMs !== null && closedMs > 0 && closedMs < baselineMs) continue;
      const val = Number(p.pnl ?? 0);
      if (Number.isFinite(val)) spotRealized24h += val;
    }

    const result = evaluateDailyDrawdown({
      killPct,
      walletBalanceUsdt,
      realized24hUsdt: futRealized24h + spotRealized24h,
      unrealizedPnlUsdt,
    });

    if (result.triggered && !ctx.paused) {
      await query(
        `UPDATE user_settings SET paused = true, updated_at = NOW() WHERE user_id = $1`,
        [userId]
      );
      await sendExpoPush(userId, {
        eventType: "DRAWDOWN_KILL",
        title: `Drawdown Kill Triggered (-${result.drawdownPct.toFixed(2)}%)`,
        body: `${result.reason}. Trading has been automatically paused.`,
        data: {
          drawdownPct: result.drawdownPct,
          killPct: result.killPct,
          loss24hUsdt: result.loss24hUsdt,
          walletBalanceUsdt: result.walletBalanceUsdt,
        },
      });
    }

    return result;
  } catch (err: any) {
    console.warn(`[drawdown] check failed cleanly for user ${userId}: ${err?.message ?? err}`);
    return evaluateDailyDrawdown({
      killPct,
      walletBalanceUsdt: 0,
      realized24hUsdt: 0,
      unrealizedPnlUsdt: 0,
    });
  }
}
