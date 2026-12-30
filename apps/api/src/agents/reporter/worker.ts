import { Worker } from "bullmq";
import { query } from "../../db/client";
import { loadAgentContext } from "../context";
import { getWorkerConnection } from "../../bull/queues";

const WATCHLIST = ["BTCUSDT", "ETHUSDT", "SOLUSDT"];

/** Generates a 4h report for every user with settings configured. */
async function runReporter() {
  const users = (await query("SELECT user_id FROM user_settings")) as any[];
  const results: any[] = [];

  for (const row of users) {
    const userId = row.user_id as string;
    try {
      const ctx = await loadAgentContext(userId);
      const account = await ctx.binance.account();
      const balances: any[] = account.balances || [];
      const usdt = balances.find((b) => b.asset === "USDT");
      const balance = Number(usdt?.free ?? 0) + Number(usdt?.locked ?? 0);

      const openRows = (await query(
        "SELECT COUNT(*)::int AS n FROM positions WHERE user_id = $1 AND status = 'open'",
        [userId]
      )) as any[];
      const pnlRows = (await query(
        "SELECT COALESCE(SUM(pnl), 0) AS pnl FROM positions WHERE user_id = $1 AND status = 'closed' AND closed_at >= NOW() - INTERVAL '4 hours'",
        [userId]
      )) as any[];

      const openCount = Number(openRows[0]?.n ?? 0);
      const pnl4h = Number(pnlRows[0]?.pnl ?? 0);

      await query(
        `INSERT INTO reports (user_id, period_start, period_end, balance, pnl_4h, open_positions, watchlist)
         VALUES ($1, NOW() - INTERVAL '4 hours', NOW(), $2, $3, $4, $5)`,
        [userId, balance, pnl4h, openCount, JSON.stringify(WATCHLIST)]
      );

      results.push({ userId, balance, pnl4h, openCount, testnet: ctx.testnet });
    } catch (err: any) {
      results.push({ userId, error: err?.message ?? "unknown error" });
    }
  }

  return { ok: true, generated: results.length, results };
}

const worker = new Worker("reporter-agent", runReporter, {
  connection: getWorkerConnection(),
  concurrency: 1,
});

worker.on("failed", (job, err) => {
  console.error(`[reporter-agent] job ${job?.id} failed:`, err.message);
});

export { worker };
