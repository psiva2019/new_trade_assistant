import { Worker } from "bullmq";
import { worker as scannerWorker } from "./scanner/worker";
import { worker as taWorker } from "./ta/worker";
import { worker as sentimentWorker } from "./sentiment/worker";
import { worker as superWorker } from "./super/worker";
import { worker as executionWorker } from "./execution/worker";
import { worker as reporterWorker } from "./reporter/worker";
import { enqueueAutoAnalysis, getQueues, closeBullMQ } from "../bull/queues";
import { query } from "../db/client";
import { monitorOpenPositions } from "./monitor";

const workers: Worker[] = [
  scannerWorker,
  taWorker,
  sentimentWorker,
  superWorker,
  executionWorker,
  reporterWorker,
];

let started = false;
let autoPickTimer: ReturnType<typeof setInterval> | null = null;
let autoPickRunning = false;
let monitorTimer: ReturnType<typeof setInterval> | null = null;
let monitorRunning = false;

/**
 * Checks every minute for users whose Auto-Pick schedule is enabled and due.
 * Skips any user who is paused or has reached risk_max_open_positions across
 * all open entries (Spot + Futures combined) until a position closes.
 */
async function runAutoPickSchedulerTick() {
  if (autoPickRunning) return;
  autoPickRunning = true;
  try {
    const users = (await query(
      `SELECT
         us.user_id,
         us.binance_mode,
         us.auto_pick_interval_mins,
         us.auto_pick_last_run_at,
         us.risk_max_open_positions,
         (
           SELECT COUNT(*)::int
           FROM positions p
           WHERE p.user_id = us.user_id AND p.status IN ('open', 'pending')
         ) AS open_positions
       FROM user_settings us
       WHERE us.auto_pick_enabled = true AND us.paused = false`
    )) as any[];

    const now = Date.now();
    for (const u of users) {
      const userId = String(u.user_id);
      const intervalMins = Math.max(1, Number(u.auto_pick_interval_mins ?? 10));
      const maxOpen = Math.max(1, Number(u.risk_max_open_positions ?? 5));
      const openPositions = Number(u.open_positions ?? 0);

      // Wait until at least one Spot or Futures position closes before running next cycle.
      if (openPositions >= maxOpen) {
        continue;
      }

      if (u.auto_pick_last_run_at) {
        const elapsedMs = now - new Date(u.auto_pick_last_run_at).getTime();
        if (elapsedMs < intervalMins * 60_000) {
          continue;
        }
      }

      await query(
        "UPDATE user_settings SET auto_pick_last_run_at = NOW(), updated_at = NOW() WHERE user_id = $1",
        [userId]
      );
      const binanceMode = (u.binance_mode as "SPOT" | "FUTURES" | "BOTH") || "SPOT";
      await enqueueAutoAnalysis(userId, "1h", { binanceMode }, "scheduler");
      console.log(
        `[auto-pick] queued cycle for user ${userId} (interval=${intervalMins}m, open=${openPositions}/${maxOpen}, mode=${binanceMode})`
      );
    }
  } catch (err: any) {
    console.error("[auto-pick] scheduler tick failed:", err?.message ?? err);
  } finally {
    autoPickRunning = false;
  }
}

export async function startWorkers() {
  if (started) return;
  started = true;

  // 4-hour reporter schedule (0 */4 * * *): 00:00, 04:00, 08:00, 12:00, 16:00, 20:00 UTC
  const { reporterQueue } = getQueues();
  await reporterQueue.add(
    "report-all",
    {},
    {
      repeat: { pattern: "0 */4 * * *" },
      jobId: "reporter-4h",
      removeOnComplete: { count: 20 },
      removeOnFail: { count: 20 },
    }
  );

  // Per-user configurable Auto-Pick scheduler (default 10m; checks every 1m)
  autoPickTimer = setInterval(() => {
    void runAutoPickSchedulerTick();
  }, 60_000);
  if (typeof autoPickTimer.unref === "function") autoPickTimer.unref();

  // Open position TP/SL fill monitor (checks every 30s)
  monitorTimer = setInterval(() => {
    if (monitorRunning) return;
    monitorRunning = true;
    void monitorOpenPositions()
      .catch((err) => console.error("[monitor] tick failed:", err?.message ?? err))
      .finally(() => {
        monitorRunning = false;
      });
  }, 30_000);
  if (typeof monitorTimer.unref === "function") monitorTimer.unref();

  console.log("[workers] started: scanner, ta, sentiment, super, execution, reporter (4h cron + auto-pick 1m + tp/sl monitor 30s)");
}

export async function stopWorkers() {
  if (autoPickTimer) {
    clearInterval(autoPickTimer);
    autoPickTimer = null;
  }
  if (monitorTimer) {
    clearInterval(monitorTimer);
    monitorTimer = null;
  }
  await Promise.allSettled(workers.map((w) => w.close()));
  await closeBullMQ();
  started = false;
}
